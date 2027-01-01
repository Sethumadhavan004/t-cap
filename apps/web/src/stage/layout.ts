/**
 * Where everything on the stage stands. The tools are the same few tiles on every screen of Tasks:
 * they drift in a circle, one steps forward, or they wait below the edge until you carry a chat to
 * them. Only numbers here, so it can be tested without a screen.
 */
export type Scene = 'float' | 'tool' | 'sessions' | 'continue';
export interface Spot {
  x: number;
  y: number;
  /** Scale. */
  s: number;
}

/** The side of a tile at scale 1. */
export const TILE = 152;
/** What shows of a tile that waits below the edge. */
export const PEEK = 30;
/** From this width on, things stand side by side. The style sheet has the same number. */
export const WIDE = 720;
/** On a narrow stage your next task lies at the bottom, and the tools drift above it. */
export const NEXT = 236;
const TOP = 62;

const between = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);
/** Everything is a little smaller on a small window, and when there are many tools. */
export const fit = (w: number, h: number, n: number) => between(Math.min(w / 1000, h / 680), 0.58, 1.12) * (n > 6 ? 6 / n : 1);

export function spots(scene: Scene, n: number, w: number, h: number, turn: number, chosen: number, carrying: boolean): Spot[] {
  const b = fit(w, h, n);
  const side = TILE * b;
  const narrow = w < WIDE;
  const mid = narrow ? (TOP + h - NEXT) / 2 : h / 2;
  const rx = Math.min(w * 0.42, 480, w / 2 - side / 2 - 14);
  const ry = narrow ? Math.max(0, (h - NEXT - TOP - side) / 2) : Math.min(h * 0.39, 320, h / 2 - side / 2 - 14);
  const angle = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / n + turn;
  // Each one bobs in its own time, or they look bolted to a wheel.
  const bob = (i: number) => Math.sin(turn * 9 + i * 2.1) * 5 * b;
  const drift = (i: number): Spot => ({ x: w / 2 + Math.cos(angle(i)) * rx, y: mid + Math.sin(angle(i)) * ry + bob(i), s: b });
  // They made room for the one you opened: out at the edge, still turning.
  const aside = (i: number): Spot => ({ x: w / 2 + Math.cos(angle(i)) * w * 0.475, y: h / 2 + Math.sin(angle(i)) * h * 0.475 + bob(i), s: b * 0.8 });
  const waiting = scene === 'continue' ? n : n - 1;
  const dock = (i: number): Spot => {
    const s = Math.min(b * 0.66, (w - 32) / (waiting * (TILE + 18)));
    const step = TILE * s + 14;
    return { x: w / 2 + (i - (waiting - 1) / 2) * step, y: carrying ? h - (TILE * s) / 2 - 16 : h + (TILE * s) / 2 - PEEK, s };
  };
  return Array.from({ length: n }, (_, i) => {
    if (scene === 'float') return drift(i);
    if (scene === 'tool' && i === chosen) return stood(w, h, n);
    if (scene === 'tool' && !narrow) return aside(i);
    if (scene === 'sessions' && i === chosen) return { x: w / 2, y: below(w, h, n) - (TILE * b * 0.7) / 2, s: b * 0.7 };
    return dock(scene !== 'continue' && i > chosen ? i - 1 : i);
  });
}

/** Do the others wait below the edge? */
export const docks = (scene: Scene, w: number) => scene === 'continue' || scene === 'sessions' || (scene === 'tool' && w < WIDE);

/** The tool that stepped forward, with room for its information beside it, or below it on a phone. */
function stood(w: number, h: number, n: number): Spot {
  const s = fit(w, h, n) * (w < WIDE ? 1 : 1.3);
  return w < WIDE ? { x: w / 2, y: 64 + (TILE * s) / 2, s } : { x: w * 0.27, y: h / 2, s };
}

/** Where its information goes. */
export function beside(w: number, h: number, n: number): { left: number; top: number; width: number } {
  const t = stood(w, h, n);
  const half = (TILE * t.s) / 2;
  if (w < WIDE) return { left: 16, top: t.y + half + 18, width: w - 32 };
  const left = t.x + half + 26;
  return { left, top: h / 2, width: Math.min(460, w - left - 24) };
}

/** Where the sessions begin, below their tool. */
export const below = (w: number, h: number, n: number) => (w < WIDE ? TOP + 4 : 20) + TILE * fit(w, h, n) * 0.7;

/** Three cards: the one you are on, and one at each side. The side ones are never pushed out of the window. */
export function cards(w: number, h: number) {
  const width = Math.min(470, w - 32);
  const side = 0.86;
  return { width, height: Math.min(h - 78 - PEEK - 22 - (w < WIDE ? 40 : 0), 580), side, away: between(w / 2 - (width * side) / 2 - 16, width * 0.14, width * 0.84) };
}

/** How far a card stands from the middle: 0 is the middle, -1 and 1 the sides. It goes round. */
export function away(i: number, at: number, n: number): number {
  if (n < 3) return i - at;
  const half = Math.floor(n / 2);
  return ((((i - at + half) % n) + n) % n) - half;
}
