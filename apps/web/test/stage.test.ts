/** Where things stand on the stage: inside it, never on top of what you read, and within reach while you carry a chat. */
import type { Checkpoint, PastChat } from '@t-cap/shared';
import { describe, expect, it } from 'vitest';
import { around, wentOn } from '../src/lib/tasks';
import { NEXT, PEEK, TILE, WIDE, away, below, beside, cards, docks, spots, type Spot } from '../src/stage/layout';

// A phone, a small window next to the menu, a laptop, a large screen.
const SIZES = [[390, 660], [572, 700], [840, 620], [1340, 776], [2300, 1250]] as const;
const TURNS = Array.from({ length: 180 }, (_, i) => (i * Math.PI) / 90);
const box = (s: Spot) => ({ l: s.x - (TILE * s.s) / 2, r: s.x + (TILE * s.s) / 2, t: s.y - (TILE * s.s) / 2, b: s.y + (TILE * s.s) / 2 });
type Box = ReturnType<typeof box>;
const meet = (a: Box, b: Box) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

describe('the stage', () => {
  it.each(SIZES)('keeps the tools in sight, apart and off your next task, at %i by %i', (w, h) => {
    const card = w < WIDE ? { l: 16, r: w - 16, t: h - NEXT + 14, b: h } : { l: w / 2 - 165, r: w / 2 + 165, t: h / 2 - 105, b: h / 2 + 105 };
    for (const n of [1, 2, 5, 6])
      for (const turn of TURNS) {
        const all = spots('float', n, w, h, turn, -1, false).map(box);
        for (const [i, a] of all.entries()) {
          expect(a.l >= 0 && a.r <= w && a.t >= 0 && a.b <= h, `tool ${i} of ${n} leaves the window`).toBe(true);
          expect(meet(a, card), `tool ${i} of ${n} lies on the card at turn ${turn.toFixed(1)}`).toBe(false);
          // With one tool, or with many on a phone, they may come close.
          if (n <= 5) for (const b of all.slice(i + 1)) expect(meet(a, b), `two of ${n} tools lie on each other`).toBe(false);
        }
      }
  });

  it.each(SIZES)('makes room for the tool you open, at %i by %i', (w, h) => {
    const at = beside(w, h, 5);
    for (const turn of TURNS) {
      const all = spots('tool', 5, w, h, turn, 2, false).map(box);
      const front = all[2];
      expect(front.l >= 0 && front.t >= 0 && front.b <= h).toBe(true);
      expect(meet(front, { l: at.left, r: at.left + at.width, t: w < WIDE ? at.top : 0, b: h })).toBe(false);
      if (!docks('tool', w)) for (const i of [0, 1, 3, 4]) expect(meet(all[i], front), `tool ${i} lies on it at turn ${turn.toFixed(1)}`).toBe(false);
    }
  });

  it.each(SIZES)('shows the edge of the waiting tools, and all of them while you carry a chat, at %i by %i', (w, h) => {
    // The tool its chats hang from, clear of the buttons at the top.
    const top = box(spots('sessions', 5, w, h, 0, 1, false)[1]);
    expect(Math.round(top.b)).toBe(Math.round(below(w, h, 5)));
    if (w < WIDE) expect(top.t).toBeGreaterThan(56);
    for (const scene of ['continue', 'sessions'] as const) {
      const wait = (carrying: boolean) => spots(scene, 5, w, h, 0, scene === 'sessions' ? 1 : -1, carrying).filter((_, i) => scene === 'continue' || i !== 1).map(box);
      for (const a of wait(false)) expect(Math.round(h - a.t)).toBe(PEEK);
      for (const [i, a] of wait(true).entries()) {
        expect(a.l >= 0 && a.r <= w && a.b <= h).toBe(true);
        for (const b of wait(true).slice(i + 1)) expect(meet(a, b)).toBe(false);
      }
    }
  });

  it.each(SIZES)('has the middle card whole and a part of each side card, at %i by %i', (w, h) => {
    const c = cards(w, h);
    expect(c.width).toBeLessThanOrEqual(w - 32);
    expect(c.height).toBeLessThanOrEqual(h - 78 - PEEK);
    const reach = c.away + (c.width * c.side) / 2;
    expect(reach).toBeGreaterThan(c.width / 2);
    if (w >= WIDE) expect(reach).toBeLessThanOrEqual(w / 2);
  });

  it('goes round with three cards or more, and stops at the ends with two', () => {
    expect([0, 1, 2, 3, 4].map((i) => away(i, 0, 5))).toEqual([0, 1, 2, -2, -1]);
    expect([0, 1, 2].map((i) => away(i, 2, 3))).toEqual([1, -1, 0]);
    expect([0, 1].map((i) => away(i, 1, 2))).toEqual([-1, 0]);
  });
});

describe('the checkpoints of a chat', () => {
  const steps = (...s: Checkpoint['state'][]): Checkpoint[] => s.map((state, i) => ({ text: String(i), state }));
  const see = (r: ReturnType<typeof around>) => [r.before, r.shown.map((s) => s.text).join(''), r.after];
  it('shows the few around where it is now', () => {
    expect(see(around(steps('done', 'done', 'done', 'done', 'done', 'done', 'now'), 4))).toEqual([3, '3456', 0]);
    expect(see(around(steps('done', 'done', 'done', 'now', 'open', 'open', 'open', 'open'), 4))).toEqual([1, '1234', 3]);
    expect(see(around(steps('now', 'open'), 4))).toEqual([0, '01', 0]);
    expect(see(around(steps('done', 'done', 'done'), 2))).toEqual([1, '12', 0]);
    expect(see(around([], 4))).toEqual([0, '', 0]);
  });
});

describe('a chat that was moved', () => {
  const chat = (o: Partial<PastChat>) => ({ id: 'a', place: 'claude', folder: '/dev/shop', title: 'Fix it', at: '2027-01-01T10:00:00.000Z', ...o }) as PastChat;
  it('is known by the one that goes on, until something new is said in the first', () => {
    const went = chat({ id: 'b', place: 'codex', from: 'claude', at: '2027-01-01T10:05:00.000Z' });
    expect(wentOn([went, chat({})], chat({}))?.place).toBe('codex');
    expect(wentOn([went], chat({ at: '2027-01-01T11:00:00.000Z' }))).toBeUndefined();
    expect(wentOn([went], chat({ folder: '/dev/other' }))).toBeUndefined();
    expect(wentOn([went], went)).toBeUndefined();
  });
});
