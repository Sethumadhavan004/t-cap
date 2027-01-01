/**
 * The drag engine.
 *
 *  1. Magnetic: what you drag doesn't need to land exactly on a target. The nearest one that takes
 *     it, within its `magnet` radius, lights up. Let go anywhere in range and it is there.
 *  2. The drag outlives the page: its state is a module-level store and the pointer listeners sit on
 *     `window`, so it goes on when the screen under it changes.
 *
 * Keyboard: focus an object and press Space to pick it up. It goes to the nearest place that takes
 * it; an arrow moves to the next one that way, Tab goes through them all, Enter drops, Escape cancels.
 *
 * What you see: the target fills in and says what letting go would do. When it is not under the
 * pointer (magnetic, or by keyboard) a line shows which one it is. A target that could take the
 * thing but won't (a duplicate) says why, instead of silently not lighting up.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type ObjectKind =
  /** On My tools: one thing, wherever it is, and an AI tool with everything in it. */
  | 'gear' | 'aitool'
  /** On Tasks: a chat you had in one of your tools. */
  | 'chat';

/** What travels with a drag. Targets decide what it means. */
export interface Payload {
  kind: ObjectKind;
  id: string;
  label: string;
  icon?: string;
  color?: string;
  /** The tool it is dragged off. */
  origin?: string;
  /** gear: what kind of thing it is, so it looks like itself in your hand. */
  gear?: 'rule' | 'skill' | 'mcp' | 'agent' | 'prompt';
  /** Shown by the pointer when the object is over no target (e.g. "Take it out of Codex"). */
  outsideHint?: string;
}

/**
 * A target's answer for a payload: a verb ("Put it in Codex") to accept it; false when the object
 * simply doesn't go there (it stays quiet); or { refuse } when it could, but won't, and should
 * say why ("Codex has it already").
 */
export type Verdict = string | false | { refuse: string };

export interface TargetSpec {
  accepts: (p: Payload) => Verdict;
  onDrop: (p: Payload) => void;
  /** How far (px) outside its box the target still attracts. 0: only when directly over it. */
  magnet?: number;
}

interface Target extends TargetSpec {
  id: string;
  el: HTMLElement;
}

interface DragState {
  payload: Payload;
  x: number;
  y: number;
  overId: string | null;
  hint: string | null;
  keyboard: boolean;
  /** Where the line starts in keyboard mode (no pointer). */
  sourceRect?: DOMRect;
  /** The nearest few accepting targets: only these show ready marks, so the page stays calm. */
  near: string[];
  /** When nothing accepts near the pointer: the nearest target that refuses, and its reason. */
  refuseId: string | null;
  reason: string | null;
}

const START_DISTANCE = 5;
/** Once a target is chosen it keeps it until another is this much (px) closer: no flicker. */
const HYSTERESIS = 16;
const NEAR_COUNT = 6;
const NEAR_RADIUS = 320;

const verbOf = (v: Verdict) => (typeof v === 'string' ? v : null);
const reasonOf = (v: Verdict) => (v && typeof v === 'object' ? v.refuse : null);

// ───────────── store ─────────────

let state: DragState | null = null;
const listeners = new Set<() => void>();
const targets = new Map<string, Target>();
let dropOutside: (() => void) | undefined;
let nextId = 0;

function set(next: DragState | null) {
  state = next;
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** The visible part of an element: clipped by any scrolling ancestor and the viewport. */
function visibleRect(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  let { left, top, right, bottom } = r;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (/(auto|scroll|hidden)/.test(s.overflow + s.overflowY + s.overflowX)) {
      const c = p.getBoundingClientRect();
      left = Math.max(left, c.left);
      top = Math.max(top, c.top);
      right = Math.min(right, c.right);
      bottom = Math.min(bottom, c.bottom);
    }
  }
  left = Math.max(left, 0);
  top = Math.max(top, 0);
  right = Math.min(right, window.innerWidth);
  bottom = Math.min(bottom, window.innerHeight);
  return right > left && bottom > top ? { left, top, right, bottom, width: right - left, height: bottom - top } : null;
}

/**
 * Pick the target for a point. Directly over a target beats being near one; among targets the
 * point is inside, the smallest wins (so a socket inside a card beats the card); otherwise the
 * nearest one in magnet range. The current target is favoured by HYSTERESIS px. Refusing targets
 * never win; the nearest one is reported only when nothing accepts, so it can explain itself.
 */
function pick(x: number, y: number, payload: Payload, current: string | null) {
  let best: { id: string; hint: string; score: number } | null = null;
  let refuse: { id: string; reason: string; d: number } | null = null;
  const near: { id: string; d: number }[] = [];
  for (const t of targets.values()) {
    const verdict = t.accepts(payload);
    if (!verdict) continue;
    const r = visibleRect(t.el);
    if (!r) continue;
    const dx = Math.max(r.left - x, 0, x - r.right);
    const dy = Math.max(r.top - y, 0, y - r.bottom);
    const raw = Math.hypot(dx, dy);
    const magnet = t.magnet ?? 0;
    // Hysteresis only for magnetic targets: one you must be directly over lets go at its edge.
    const sticky = t.id === current && raw > 0 && magnet > 0;
    const d = sticky ? Math.max(0, raw - HYSTERESIS) : raw;
    const range = magnet + (sticky ? HYSTERESIS : 0);
    const reason = reasonOf(verdict);
    if (reason) {
      if ((raw === 0 || raw <= magnet) && (!refuse || raw < refuse.d)) refuse = { id: t.id, reason, d: raw };
      continue;
    }
    if (raw <= NEAR_RADIUS) near.push({ id: t.id, d: raw });
    let score: number;
    if (raw === 0) score = -1e9 + r.width * r.height;
    else if (d <= range) score = d;
    else continue;
    if (!best || score < best.score) best = { id: t.id, hint: verbOf(verdict)!, score };
  }
  near.sort((a, b) => a.d - b.d);
  return {
    hit: best && { id: best.id, hint: best.hint },
    near: near.slice(0, NEAR_COUNT).map((n) => n.id),
    refuse: best ? null : refuse,
  };
}

function update(x: number, y: number) {
  if (!state) return;
  const { hit, near, refuse } = pick(x, y, state.payload, state.overId);
  const overId = hit?.id ?? null;
  const refuseId = refuse?.id ?? null;
  const reason = refuse?.reason ?? null;
  const nearChanged = near.length !== state.near.length || near.some((id, i) => id !== state!.near[i]);
  if (overId !== state.overId || hit?.hint !== state.hint || x !== state.x || y !== state.y || nearChanged || refuseId !== state.refuseId || reason !== state.reason)
    set({ ...state, x, y, overId, hint: hit?.hint ?? null, near: nearChanged ? near : state.near, refuseId, reason });
}

function begin(payload: Payload, x: number, y: number, opts: { keyboard?: boolean; sourceRect?: DOMRect; onDropOutside?: () => void } = {}) {
  dropOutside = opts.onDropOutside;
  set({ payload, x, y, overId: null, hint: null, keyboard: !!opts.keyboard, sourceRect: opts.sourceRect, near: [], refuseId: null, reason: null });
  window.getSelection()?.removeAllRanges(); // the first few pixels can have begun selecting text
  document.body.classList.add('is-dragging');
  document.body.dataset.carry = payload.kind;
  if (!opts.keyboard) update(x, y);
}

function finish(drop: boolean) {
  const s = state;
  const outside = dropOutside;
  dropOutside = undefined;
  set(null);
  document.body.classList.remove('is-dragging');
  delete document.body.dataset.carry;
  if (!s || !drop) return;
  const t = s.overId ? targets.get(s.overId) : undefined;
  if (t) {
    t.onDrop(s.payload);
    settle(t.el);
  } else outside?.();
}

/** The moment something lands: it settles once. Also used when a key is accepted. */
export function settle(el: HTMLElement | null) {
  const on = el?.closest<HTMLElement>('[data-card]') ?? el;
  if (!on || reducedMotion()) return;
  on.classList.remove('settled');
  void on.offsetWidth; // restart the animation if it is already running
  on.classList.add('settled');
  setTimeout(() => on.classList.remove('settled'), 450);
}

type Way = 'next' | 'back' | 'nearest' | 'left' | 'right' | 'up' | 'down';
const centre = (r: { left: number; top: number; width: number; height: number }) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

/** Accepting targets in reading order, for dragging by keyboard. The page comes first and the header last: you picked the thing up to do something with it here. */
function keyboardTargets(payload: Payload) {
  const inHeader = (t: Target) => (t.el.closest('header') ? 1 : 0);
  return [...targets.values()]
    .filter((t) => !!verbOf(t.accepts(payload)) && visibleRect(t.el))
    .sort((a, b) => {
      const ra = a.el.getBoundingClientRect();
      const rb = b.el.getBoundingClientRect();
      return inHeader(a) - inHeader(b) || (Math.abs(ra.top - rb.top) > 8 ? ra.top - rb.top : ra.left - rb.left);
    });
}

/** Tab goes through them in order. An arrow goes to the closest one that way, as you would expect on a grid. */
function keyboardStep(way: Way) {
  if (!state) return;
  const list = keyboardTargets(state.payload);
  if (!list.length) return;
  const i = list.findIndex((t) => t.id === state!.overId);
  let t: Target | undefined;
  if (way === 'next' || way === 'back') t = list[(i + (way === 'next' ? 1 : -1) + list.length) % list.length];
  else {
    const from = i < 0 && state.sourceRect ? centre(state.sourceRect) : { x: state.x, y: state.y };
    let best = Infinity;
    for (const c of list) {
      if (c.id === state.overId || (way === 'nearest' && c.el.closest('header'))) continue;
      const to = centre(c.el.getBoundingClientRect());
      const [dx, dy] = [to.x - from.x, to.y - from.y];
      const ahead = { left: -dx, right: dx, up: -dy, down: dy, nearest: Infinity }[way];
      if (ahead < 6) continue;
      const aside = way === 'left' || way === 'right' ? Math.abs(dy) : Math.abs(dx);
      const d = way === 'nearest' ? Math.hypot(dx, dy) : ahead + aside * 2;
      if (d < best) [best, t] = [d, c];
    }
    if (!t && way === 'nearest') t = list[0];
  }
  if (!t) return;
  t.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const { x, y } = centre(t.el.getBoundingClientRect());
  const at = list.indexOf(t);
  set({ ...state, overId: t.id, hint: verbOf(t.accepts(state.payload)), x, y, near: list.slice(Math.max(0, at - 3), at + 4).map((c) => c.id), refuseId: null, reason: null });
}
const ARROWS: Record<string, Way> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

// ───────────── hooks ─────────────

/** The current drag (or null). Re-renders on every move: use in overlays, not in big lists. */
export function useDrag() {
  return useSyncExternalStore(subscribe, () => state);
}

/** Just what a component needs to restyle itself: cheap, re-renders only when it changes. */
export function useDragKind(): ObjectKind | null {
  return useSyncExternalStore(subscribe, () => state?.payload.kind ?? null);
}
/** What is in your hand. */
export function useCarried(): Payload | null {
  return useSyncExternalStore(subscribe, () => state?.payload ?? null);
}
export function useIsDragging() {
  return useSyncExternalStore(subscribe, () => !!state);
}

/** Make an element draggable. Spread the returned props onto it. */
export function useDraggable(payload: Payload, opts: { onDropOutside?: () => void; disabled?: boolean } = {}) {
  const ref = useRef({ payload, opts });
  ref.current = { payload, opts };

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || ref.current.opts.disabled) return;
    // A control inside the thing keeps its own click; a thing that is itself a button can still be picked up.
    const control = (e.target as HTMLElement).closest('button, a, input, textarea, select, [data-no-drag]');
    if (control && control !== e.currentTarget && e.currentTarget.contains(control)) return;
    const sx = e.clientX;
    const sy = e.clientY;
    let started = false;
    const move = (ev: PointerEvent) => {
      if (!started) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < START_DISTANCE) return;
        started = true;
        begin(ref.current.payload, ev.clientX, ev.clientY, { onDropOutside: ref.current.opts.onDropOutside });
      }
      ev.preventDefault();
      update(ev.clientX, ev.clientY);
    };
    const up = (ev: PointerEvent) => {
      cleanup();
      if (!started) return;
      update(ev.clientX, ev.clientY);
      finish(ev.type === 'pointerup');
      // The click that follows a drag must not also open the object.
      const block = (c: MouseEvent) => {
        c.stopPropagation();
        c.preventDefault();
      };
      window.addEventListener('click', block, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', block, { capture: true }), 0);
    };
    const key = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && started) {
        cleanup();
        finish(false);
      }
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('keydown', key);
    };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('keydown', key);
  }, []);

  const onKeyDown = useCallback((e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== ' ' || ref.current.opts.disabled || state) return;
    // Space on a button inside the thing presses that button.
    const control = (e.target as HTMLElement).closest('button, a, input');
    if (control && control !== e.currentTarget && e.currentTarget.contains(control)) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    begin(ref.current.payload, r.left + r.width / 2, r.top + r.height / 2, { keyboard: true, sourceRect: r, onDropOutside: ref.current.opts.onDropOutside });
    keyboardStep('nearest');
    const key = (ev: KeyboardEvent) => {
      if (ev.key === 'Tab') keyboardStep(ev.shiftKey ? 'back' : 'next');
      else if (ARROWS[ev.key]) keyboardStep(ARROWS[ev.key]);
      else if (ev.key === 'Enter' || ev.key === ' ') {
        window.removeEventListener('keydown', key, true);
        finish(true);
      } else if (ev.key === 'Escape') {
        window.removeEventListener('keydown', key, true);
        finish(false);
      } else return;
      ev.preventDefault();
      ev.stopPropagation();
    };
    window.addEventListener('keydown', key, true);
  }, []);

  const dragging = useSyncExternalStore(subscribe, () => !!state && state.payload.kind === payload.kind && state.payload.id === payload.id && state.payload.origin === payload.origin);
  return {
    props: {
      onPointerDown,
      onKeyDown,
      tabIndex: 0,
      role: 'button',
      'aria-roledescription': 'draggable',
      'data-drag': `${payload.kind}:${payload.id}`,
      style: { touchAction: 'none' as const },
    },
    dragging,
  };
}

/** Register a drop target. Returns a ref for its element and how it should look right now. */
export function useDropTarget<E extends HTMLElement = HTMLDivElement>(spec: TargetSpec) {
  const idRef = useRef(`t${nextId++}`);
  const elRef = useRef<E | null>(null);
  const specRef = useRef(spec);
  specRef.current = spec;

  const ref = useCallback((el: E | null) => {
    elRef.current = el;
    const id = idRef.current;
    if (el)
      targets.set(id, {
        id,
        el,
        accepts: (p) => specRef.current.accepts(p),
        onDrop: (p) => specRef.current.onDrop(p),
        get magnet() {
          return specRef.current.magnet;
        },
      });
    else targets.delete(id);
  }, []);
  useEffect(() => () => void targets.delete(idRef.current), []);

  const look = useSyncExternalStore(subscribe, () => {
    if (!state) return 'idle';
    const v = specRef.current.accepts(state.payload);
    if (!v) return 'idle';
    // A refusal shows only on the target you are approaching, not on every one at once.
    if (typeof v === 'object') return state.refuseId === idRef.current ? 'refuse' : 'idle';
    if (state.overId === idRef.current) return 'over';
    return state.near.includes(idRef.current) ? 'ready' : 'carry';
  });
  /**
   * idle: no drag, or the object doesn't go here. carry: it could go here (reveal the slot) but
   * it is far away. ready: one of the nearest few. over: let go and it lands here.
   * refuse: you are at a target that could take it but won't (it says why).
   */
  return { ref, look: look as DropLook, id: idRef.current };
}

export type DropLook = 'idle' | 'carry' | 'refuse' | 'ready' | 'over';

/** Let a scrolling region scroll when a dragged object nears its edges. */
export function useAutoScroll(ref: React.RefObject<HTMLElement | null>) {
  const dragging = useIsDragging();
  useEffect(() => {
    if (!dragging) return;
    let raf = 0;
    // Only after the pointer has rested near an edge, so passing through it on the way to
    // somewhere else doesn't scroll the region away from under you.
    let since = 0;
    const tick = (t: number) => {
      const el = ref.current;
      let dir = 0;
      if (el && state && !state.keyboard) {
        const r = el.getBoundingClientRect();
        const edge = 40;
        if (state.x >= r.left && state.x <= r.right) {
          if (state.y < r.top + edge && state.y > r.top) dir = -1;
          else if (state.y > r.bottom - edge && state.y < r.bottom) dir = 1;
        }
      }
      if (!dir) since = 0;
      else if (!since) since = t;
      else if (t - since > 300) el!.scrollTop += dir * 12;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [dragging, ref]);
}

// ───────────── overlay ─────────────

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The carried thing under the pointer, what letting go would do, and a line to where it would land
 * when that isn't under the pointer. Mount once at the root. `render` draws the carried object.
 * Positions are written straight to the DOM, once a frame, so moving never re-renders the page.
 */
export function DragLayer({ render }: { render: (p: Payload) => ReactNode }) {
  const s = useDrag();
  const line = useRef<SVGLineElement>(null);
  const say = useRef<HTMLDivElement>(null);
  const active = !!s;

  useEffect(() => {
    if (!active) return;
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const st = state;
      const el = st ? targets.get(st.overId ?? st.refuseId ?? '')?.el : undefined;
      const b = anchorFor(el, st);
      if (say.current) say.current.style.opacity = st && b ? '1' : '0';
      if (!st || !b || !el) return void line.current?.setAttribute('visibility', 'hidden');
      const a = st.keyboard && st.sourceRect ? { x: st.sourceRect.left + st.sourceRect.width / 2, y: st.sourceRect.top + st.sourceRect.height / 2 } : { x: st.x, y: st.y };
      const r = el.getBoundingClientRect();
      // A tool that takes a chat comes up, grows and says so: that is enough.
      const plain = st.payload.kind === 'chat';
      const under = !st.keyboard && st.x >= r.left && st.x <= r.right && st.y >= r.top && st.y <= r.bottom;
      if (line.current) {
        line.current.setAttribute('visibility', under || plain ? 'hidden' : 'visible');
        for (const [k, v] of Object.entries({ x1: a.x, y1: a.y, x2: b.x, y2: b.y })) line.current.setAttribute(k, String(v));
      }
      if (say.current) {
        // Beside the pointer, above what you carry, and always inside the window.
        const w = say.current.offsetWidth / 2 + 8;
        const at = st.keyboard ? b : st;
        say.current.style.left = `${Math.min(Math.max(at.x, w), window.innerWidth - w)}px`;
        say.current.style.top = `${Math.max(at.y - 34, 40)}px`;
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [active]);

  if (!s) return null;
  const dead = !s.overId && !!s.refuseId;
  const text = s.overId ? s.hint : dead ? s.reason : null;
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[100]">
      <svg className="absolute inset-0 size-full overflow-visible" aria-hidden>
        <line ref={line} stroke="var(--ink)" strokeWidth="2" visibility="hidden" />
      </svg>
      {!s.keyboard && (
        <div className="drag-ghost" style={{ transform: `translate(${s.x}px, ${s.y}px)` }}>
          {render(s.payload)}
        </div>
      )}
      {text && (
        <div ref={say} className="say" data-refuse={dead || undefined} style={{ opacity: 0 }}>
          {dead && <BanGlyph />}
          {text}
        </div>
      )}
      {!s.overId && !dead && s.payload.outsideHint && !s.keyboard && (
        <div className="say" data-quiet style={{ left: s.x, top: s.y - 26 }}>
          {s.payload.outsideHint}
        </div>
      )}
      <span className="sr-only" aria-live="polite">
        {s.hint ? `${s.hint}. Release or press Enter to drop.` : dead ? `Can't drop here: ${s.reason}` : `Carrying ${s.payload.label}`}
      </span>
    </div>,
    document.body,
  );
}

function BanGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="m5.7 5.7 12.6 12.6" />
    </svg>
  );
}

/**
 * Where the line ends: the point a target marks with [data-knot], else its centre when the pointer
 * is inside, else the edge point nearest the pointer.
 */
function anchorFor(el: HTMLElement | undefined, s: DragState | null) {
  if (!el || !s) return null;
  const j = el.querySelector<HTMLElement>('[data-knot]');
  if (j) {
    const jr = j.getBoundingClientRect();
    if (jr.width) return { x: jr.left + jr.width / 2, y: jr.top + jr.height / 2 };
  }
  const r = el.getBoundingClientRect();
  const inside = s.x >= r.left && s.x <= r.right && s.y >= r.top && s.y <= r.bottom;
  if (inside || s.keyboard) return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 28) };
  return { x: Math.min(Math.max(s.x, r.left + 6), r.right - 6), y: Math.min(Math.max(s.y, r.top + 6), r.bottom - 6) };
}
