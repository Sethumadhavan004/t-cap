import { describe, expect, it } from 'vitest';
import type { PastChat, Place } from '@t-cap/shared';
import { beside } from '../src/lib/beside';
import { dayOf, findChats, placePaint, tokens, ways } from '../src/lib/tasks';

const chat = (id: string, more: Partial<PastChat> = {}) => ({ id, place: 'claude-code', title: 'Fix the basket', folder: '/dev/shop', project: 'shop', at: '2026-12-24T10:00:00', ...more }) as PastChat;
const place = (id: string, maker: string) => ({ id, name: id, maker }) as Place;

describe('the list of chats', () => {
  it('finds a chat by any words in its title, its last question or its folder', () => {
    const all = [chat('a', { asked: 'Round it like the bank' }), chat('b', { title: 'Archive page', folder: '/dev/blog' }), chat('c', { place: 'codex' })];
    const ids = (...f: [string, string | null, string | null]) => findChats(all, ...f).map((c) => c.id);
    expect(ids('', null, null)).toEqual(['a', 'b', 'c']);
    expect(ids('BANK basket', null, null)).toEqual(['a']);
    expect(ids('blog', null, null)).toEqual(['b']);
    expect(ids('basket', 'codex', null)).toEqual(['c']);
    expect(ids('', null, '/dev/shop')).toEqual(['a', 'c']);
    expect(ids('bank archive', null, null)).toEqual([]);
  });
  it('puts a chat under the day it was, by the calendar and not by 24 hours', () => {
    const now = new Date('2026-12-24T00:20:00').getTime();
    expect(dayOf('2026-12-24T00:01:00', now)).toBe('Today');
    expect(dayOf('2026-12-23T23:50:00', now)).toBe('Yesterday');
    expect(dayOf('2026-12-20T12:00:00', now)).toBe('This past week');
    expect(dayOf('2026-12-01T12:00:00', now)).toBe('This past month');
    expect(dayOf('2026-10-01T12:00:00', now)).toBe('Older');
  });
  it('says how long a chat is in a few letters', () => {
    expect([0, 999, 1000, 61_010, 313_000, 999_499, 999_500, 1_250_000].map(tokens)).toEqual(['0', '999', '1k', '61k', '313k', '999k', '1M', '1.3M']);
  });
  it('gives two accounts of one tool two colours', () => {
    const all = [place('claude-code', 'anthropic'), place('claude-code-2', 'anthropic'), place('codex', 'openai')];
    expect(new Set(all.map((p) => placePaint(p, all).background)).size).toBe(3);
  });
});

describe('where a chat can open', () => {
  const ids = (c: Partial<PastChat>, view: Parameters<typeof ways>[1]) => ways(chat('a', c), view).map((w) => w.id);
  it('offers what this computer has, and what you took last first', () => {
    expect(ids({}, {})).toEqual(['terminal']);
    expect(ids({ inApp: 'Claude app' }, { vscode: { helper: true } })).toEqual(['terminal', 'vscode', 'app']);
    expect(ids({ inApp: 'Claude app' }, { vscode: { helper: true }, last: 'app' })).toEqual(['app', 'terminal', 'vscode']);
    // What you took last isn't there for this one.
    expect(ids({}, { vscode: { helper: true }, last: 'app' })).toEqual(['terminal', 'vscode']);
  });
  it('asks nothing for a chat that is in a desktop app', () => {
    expect(ids({ app: 'Antigravity' as never }, { vscode: { helper: true } })).toEqual([]);
  });
  it('says what happens the first time, and never again', () => {
    expect(ways(chat('a'), { vscode: { helper: false } })[1].note).toMatch(/helper/);
    expect(ways(chat('a'), { vscode: { helper: true } })[1].note).toBeUndefined();
  });
});

describe('a list that a button opens', () => {
  const button = (left: number, top: number) => ({ left, right: left + 108, top, bottom: top + 40 });
  const small = { width: 467, height: 744 };
  const list = { width: 290, height: 170 };
  it('stays in the window, whatever side it was asked to open on', () => {
    expect(beside(button(20, 300), list, small, {})).toEqual({ up: false, right: false });
    expect(beside(button(20, 300), list, small, { right: true })).toEqual({ up: false, right: false });
    expect(beside(button(340, 300), list, small, {})).toEqual({ up: false, right: true });
    expect(beside(button(20, 600), list, small, {}).up).toBe(true);
    expect(beside(button(20, 60), list, small, { up: true }).up).toBe(false);
  });
});
