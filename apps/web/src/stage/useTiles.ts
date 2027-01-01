import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type Scene, type Spot, spots } from './layout';

/** Once round, in seconds. */
const ROUND = 110;
/** Left alone this long, they come to rest: a page nobody looks at shouldn't keep a laptop warm. */
const REST = 180_000;

const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Moves the tiles. Each one is on a spring to where it should be, so whatever changes (the screen,
 * the window, what you carry) it goes there from where it is. Written straight to the elements once
 * a frame: React isn't asked, and it stops when nothing moves.
 */
export function useTiles(n: number, scene: Scene, chosen: number, carrying: boolean) {
  const box = useRef<HTMLDivElement | null>(null);
  const els = useRef<(HTMLElement | null)[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const want = useRef({ n, scene, chosen, carrying, w: 0, h: 0 });
  Object.assign(want.current, { n, scene, chosen, carrying });
  const held = useRef(false);
  const touched = useRef(0);
  const raf = useRef(0);
  const now = useRef<(Spot & { vx: number; vy: number; vs: number })[]>([]);
  const turn = useRef({ at: 0, speed: 0 });

  const wake = useCallback(() => {
    if (raf.current) return;
    let last = performance.now();
    const frame = (t: number) => {
      const dt = Math.min((t - last) / 1000, 0.032);
      last = t;
      const { n, scene, chosen, carrying, w, h } = want.current;
      if (!w || !n) return void (raf.current = 0);
      const still = calm();
      const drifts = (scene === 'float' || scene === 'tool') && !held.current && !carrying && !still && performance.now() - touched.current < REST;
      const r = turn.current;
      r.speed += ((drifts ? 1 : 0) - r.speed) * Math.min(1, dt * 4);
      r.at += (r.speed * dt * 2 * Math.PI) / ROUND;
      let moving = drifts || r.speed > 0.004;
      spots(scene, n, w, h, r.at, chosen, carrying).forEach((to, i) => {
        // They come out of the middle, where your next task is.
        const c = (now.current[i] ??= { x: w / 2, y: h / 2, s: 0.3, vx: 0, vy: 0, vs: 0 });
        if (still) Object.assign(c, to, { vx: 0, vy: 0, vs: 0 });
        else
          for (const [k, v] of [['x', 'vx'], ['y', 'vy'], ['s', 'vs']] as const) {
            c[v] += ((to[k] - c[k]) * 110 - c[v] * 16) * dt;
            c[k] += c[v] * dt;
          }
        if (Math.abs(to.x - c.x) + Math.abs(to.y - c.y) + Math.abs(c.vx) + Math.abs(c.vy) > 0.4 || Math.abs(to.s - c.s) > 0.002) moving = true;
        const el = els.current[i];
        if (el) el.style.transform = `translate3d(${c.x.toFixed(2)}px, ${c.y.toFixed(2)}px, 0) scale(${c.s.toFixed(4)})`;
      });
      raf.current = moving ? requestAnimationFrame(frame) : 0;
    };
    raf.current = requestAnimationFrame(frame);
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const s = { w: el.clientWidth, h: el.clientHeight };
      Object.assign(want.current, s);
      setSize((was) => (was.w === s.w && was.h === s.h ? was : s));
      wake();
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const touch = () => {
      const rested = performance.now() - touched.current > REST;
      touched.current = performance.now();
      if (rested) wake();
    };
    touch();
    window.addEventListener('pointermove', touch, { passive: true });
    window.addEventListener('keydown', touch);
    return () => {
      ro.disconnect();
      window.removeEventListener('pointermove', touch);
      window.removeEventListener('keydown', touch);
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
  }, [wake]);
  useEffect(wake, [wake, n, scene, chosen, carrying]);

  /** A tile under your mouse, or with the focus, stands still. */
  const hold = useCallback(
    (on: boolean) => {
      held.current = on;
      wake();
    },
    [wake],
  );
  return { box, els, size, hold };
}
