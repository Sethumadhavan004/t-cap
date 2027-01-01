import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The page's live line, with a made-up browser and server. */
type Line = { say(text: string): void; end(): void; auth?: string; url: string };
let lines: Line[];
let answer: 'ok' | 'away' | 401;
let looks: (() => void)[];
let store: Record<string, string>;
let win: EventTarget & typeof globalThis;
beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  [lines, answer, looks, store] = [[], 'ok', [], { 'tcap.token': 'tcap_one' }];
  win = Object.assign(new EventTarget(), { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) }) as never;
  vi.stubGlobal('window', win);
  vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => void (store[k] = v) });
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: (_: string, f: () => void) => looks.push(f) });
  vi.stubGlobal('BroadcastChannel', undefined);
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const line = { url, auth: (init.headers as Record<string, string>).authorization } as Line;
    lines.push(line);
    if (answer === 'away') throw new TypeError('fetch failed');
    if (answer === 401) return new Response('{}', { status: 401 });
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        line.say = (t) => c.enqueue(new TextEncoder().encode(t));
        line.end = () => c.close();
        init.signal!.addEventListener('abort', () => c.error(new DOMException('stopped', 'AbortError')));
      },
    });
    return new Response(body, { status: 200 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function listening() {
  const { subscribeLive } = await import('../../web/src/lib/live.js');
  const heard: string[] = [];
  subscribeLive((m) => heard.push(m.kind === 'event' ? m.event.type : m.kind === 'status' ? (m.connected ? 'on' : 'off') : m.kind));
  await vi.advanceTimersByTimeAsync(1);
  return heard;
}

it('says who it is in a header, never in the address, and again when the token changes', async () => {
  const heard = await listening();
  lines[0].say('data: {"type":"hello"}\n\ndata: {"type":"NoteAd');
  lines[0].say('ded"}\n\n: ping\n\n');
  await vi.advanceTimersByTimeAsync(1);
  expect(heard).toEqual(['off', 'on', 'resync', 'NoteAdded']);
  store['tcap.token'] = 'tcap_two';
  win.dispatchEvent(new Event('tcap:token'));
  await vi.advanceTimersByTimeAsync(1);
  expect(lines.map((l) => [l.url, l.auth])).toEqual([['/api/events/stream', 'Bearer tcap_one'], ['/api/events/stream', 'Bearer tcap_two']]);
  expect(heard.slice(4)).toEqual(['on', 'resync']); // the old line was ours to end: no "off" in between
});

it('comes back by itself, ever more slowly, and at once when someone looks', async () => {
  const heard = await listening();
  answer = 'away';
  lines[0].end();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(heard.at(-1)).toBe('off');
  const tries = lines.length;
  expect(tries).toBeGreaterThan(5);
  expect(tries).toBeLessThan(10);
  answer = 'ok';
  looks[0]();
  await vi.advanceTimersByTimeAsync(1);
  expect(lines.length).toBe(tries + 1);
  expect(heard.slice(-2)).toEqual(['on', 'resync']);
});

it('a line that has gone quiet is a dead one', async () => {
  await listening();
  for (let i = 0; i < 8; i++) {
    lines[0].say(': ping\n\n');
    await vi.advanceTimersByTimeAsync(15_000);
  }
  looks[0]();
  await vi.advanceTimersByTimeAsync(1000);
  expect(lines.length).toBe(1); // two minutes, with a sign of life every 15 seconds
  await vi.advanceTimersByTimeAsync(46_000);
  expect(lines.length).toBe(2);
  await vi.advanceTimersByTimeAsync(25_000);
  looks[0]();
  await vi.advanceTimersByTimeAsync(600);
  expect(lines.length).toBe(3); // someone looks, and it has been quiet for too long already
});

it('doesn’t knock again with a token that was refused', async () => {
  answer = 401;
  const heard = await listening();
  await vi.advanceTimersByTimeAsync(120_000);
  looks[0]();
  await vi.advanceTimersByTimeAsync(1000);
  expect(lines.length).toBe(1);
  expect(heard).toEqual(['off', 'off']);
  answer = 'ok';
  win.dispatchEvent(new Event('tcap:token'));
  await vi.advanceTimersByTimeAsync(1);
  expect(heard.slice(2)).toEqual(['on', 'resync']);
});
