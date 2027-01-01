import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { StoredEvent } from '@t-cap/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from '../src/core/platform.js';
import { ON_DISK } from '../src/events/projections.js';
import { EventStore } from '../src/events/store.js';

/** The log grows for ever. What it says stays on disk, and is still there, to the letter, when someone asks. */

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-grow-'));
const line = (position: number, stream: string, type: string, data: unknown) => JSON.stringify({ position, stream, type, data, time: '2026-01-02T03:04:05.000Z' });
afterEach(() => vi.restoreAllMocks());

describe('the event log on disk', () => {
  it('reads a log longer than what it takes at once, with lines of any length and any letters', () => {
    const file = path.join(tmp(), 'events.jsonl');
    const texts: string[] = [];
    // About 30 MB, in odd lengths, so that lines and letters of two to four bytes stand across every border.
    for (let i = 0; i < 1500; i++) texts.push(`${i} é中🧵"\\\n`.repeat(1 + ((i * 7919) % 1400)));
    texts.push('ü'.repeat(12_000_000)); // one line longer than all it takes at once
    texts.push('after it');
    fs.writeFileSync(file, texts.map((t, i) => `${line(i + 1, `s-${i % 7}`, i % 2 ? 'Odd' : 'Even', { t })}\n`).join(''));

    const seen: number[] = [];
    const s = new EventStore(file, { fn: (e) => seen.push((e.data as any).t.length) });
    expect(seen).toEqual(texts.map((t) => t.length));
    expect(s.size).toBe(texts.length);
    expect(s.readStream('s-3').map((e) => (e.data as any).t)).toEqual(texts.filter((_, i) => i % 7 === 3));
    expect((s.latest({ limit: 1 })[0].data as any).t).toBe('after it');
    const n = s.append('s-3', 'Odd', { t: 'new é' });
    expect(n.position).toBe(texts.length + 1);
    expect((s.readStream('s-3').at(-1)!.data as any).t).toBe('new é');
  });

  it('gives the same answers with a file and without one, live and after a restart', () => {
    const file = path.join(tmp(), 'data', 'events.jsonl');
    const disk = new EventStore(file);
    const mem = new EventStore(null);
    const live: number[] = [];
    disk.subscribe((e) => live.push(e.position));
    for (const s of [disk, mem])
      for (let i = 1; i <= 40; i++) s.append(`s-${i % 3}`, ['A', 'B', 'C', 'D'][i % 4], { i, text: `“${i}”` });
    expect(live).toHaveLength(40);
    const ask = (s: EventStore) => {
      const each: number[] = [];
      s.each((e) => each.push(e.position), { types: ['A', 'C', 'never'], after: 3, upTo: 30 });
      const caught: number[] = [];
      s.subscribe((e) => caught.push(e.position), 35, ['B'])();
      const plain = (es: (StoredEvent | undefined)[]) => es.map((e) => e && [e.position, e.stream, e.type, e.data]);
      return {
        each,
        caught,
        size: s.size,
        position: s.position,
        stream: plain(s.readStream('s-1')),
        none: plain(s.readStream('s-9')),
        after: plain(s.readAll(37)),
        last: plain(s.latest({ limit: 3 })),
        lastB: plain(s.latest({ limit: 2, type: 'B' })),
        inStream: plain(s.latest({ limit: 2, type: 'B', stream: 's-1' })),
        since: plain(s.latest({ limit: 100, after: 38 })),
        unknown: plain(s.latest({ limit: 5, type: 'never' })),
        at: plain([s.at(7), s.at(999), s.at(0)]),
        has: [s.has('s-1', 'B'), s.has('s-1', 'never'), s.has('s-9', 'B')],
      };
    };
    const want = ask(mem);
    expect(want.each).toEqual([4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30]);
    expect(want.last.map((e) => e![0])).toEqual([40, 39, 38]);
    expect(want.since.map((e) => e![0])).toEqual([40, 39]);
    expect(want.at.map((e) => e?.[0])).toEqual([7, 40, undefined]);
    expect(ask(disk)).toEqual(want);
    expect(ask(new EventStore(file))).toEqual(want);
  });

  it('a new folder has no file yet, and is only for the one who runs the server', () => {
    const file = path.join(tmp(), 'data', 'events.jsonl');
    const s = new EventStore(file);
    expect([s.size, s.position, s.readAll(), s.readStream('x'), s.latest({ limit: 5 }), s.at(1)]).toEqual([0, 0, [], [], [], undefined]);
    s.append('x', 'A', {});
    if (process.platform === 'win32') return; // no such rights there: the folder is in the person's own profile
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  });

  it('goes on after damage: what can be read is read, and what can’t is said', () => {
    const file = path.join(tmp(), 'events.jsonl');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fs.writeFileSync(
      file,
      [
        line(1, 's', 'One', {}),
        '',
        'not an event',
        '{"position":2,"stream":"s","type":"Broken","data":{"a":}',
        `${line(3, 's', 'Windows', { a: 1 })}\r`,
        ` ${line(4, 'sé"t', 'Odd', { '{"position":': 1 })}`,
        line(5, 's', 'Inside', { position: 9, x: { position: 1 } }),
        line(6, 'sé', 'Straße', {}),
        `{"position":7,"stream":"s","type":"Torn","data":{"a":"b${line(7, 's', 'Glued', {})}`,
        line(8, 's', 'Last', {}), // no newline after it
      ].join('\n'),
    );
    const seen: string[] = [];
    const s = new EventStore(file, { fn: (e) => seen.push(e.type) });
    expect(seen).toEqual(['One', 'Windows', 'Odd', 'Inside', 'Straße', 'Glued', 'Last']);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(s.readAll().map((e) => e.type)).toEqual(seen);
    expect(s.readStream('sé"t').map((e) => e.position)).toEqual([4]);
    expect([s.readStream('sé'), s.latest({ limit: 1, type: 'Straße' })].map(([e]) => e?.position)).toEqual([6, 6]);
    expect(s.append('s', 'Next', {}).position).toBe(9);
    expect(new EventStore(file).readAll().at(-1)).toMatchObject({ position: 9, type: 'Next' });
  });

  it('a write that fails half way leaves nothing behind it', () => {
    const file = path.join(tmp(), 'events.jsonl');
    const s = new EventStore(file);
    s.append('s', 'One', {});
    const real = fs.appendFileSync;
    vi.spyOn(fs, 'appendFileSync').mockImplementationOnce((f, data) => {
      real(f, (data as Buffer).subarray(0, 20));
      throw new Error('ENOSPC: no space left on device');
    });
    expect(() => s.append('s', 'Two', {})).toThrow('ENOSPC');
    expect(s.append('s', 'Three', {}).position).toBe(2);
    expect(s.readAll().map((e) => e.type)).toEqual(['One', 'Three']);
    expect(new EventStore(file).readAll().map((e) => e.type)).toEqual(['One', 'Three']);
  });

  it('leaves out of the first reading only what the lists don’t need, whatever the texts say', () => {
    const file = path.join(tmp(), 'events.jsonl');
    const nasty = 'he said ","output":"x","startedAt":"never" and \\ and \\" and a last \\';
    const run = (o: object) => ({ run: { id: 'r', agentName: nasty, harness: 'native', input: nasty, output: nasty, startedAt: '2026-01-02T00:00:00.000Z', costUsd: 1, usage: { inputTokens: 1, outputTokens: 2 }, ...o } });
    const w = new EventStore(file);
    w.append('run-r', 'RunStarted', { ...run({ output: '', status: 'running' }), agent: { id: 'a', instructions: nasty, tools: ['x'] }, system: nasty, depth: 1 });
    w.append('run-r', 'RunMessage', { runId: 'r', message: { role: 'user', content: nasty } });
    w.append('run-r', 'RunCompleted', run({ status: 'completed' }));
    const seen: StoredEvent[] = [];
    const s = new EventStore(file, { fn: (e) => seen.push(e), ...ON_DISK });
    const [started, message, done] = seen as any[];
    expect(started.data).toEqual({ ...run({ output: '', status: 'running' }), agent: { id: 'a', instructions: '', tools: ['x'] }, system: '', depth: 1 });
    expect(message).toEqual({ position: 2, stream: 'run-r', type: 'RunMessage' });
    expect(done.data).toEqual(run({ status: 'completed', output: '' }));
    expect((s.readStream('run-r')[2].data as any).run.output).toBe(nasty);
  });
});

it('a T-Cap that has just read its log knows what the one before knew', () => {
  const dataDir = tmp();
  const a = new Platform({ dataDir });
  const c = a.catalog;
  c.addProvider({ preset: 'deepseek', apiKey: 'sk-made-up' });
  const note = c.createMemory({ title: 'Uses pnpm', body: 'é '.repeat(5000) });
  c.updateMemory(note.id, { body: 'Not npm.' });
  const gone = c.createMemory({ title: 'Gone' });
  c.delete('Memory', gone.id);
  c.keepCopy('skill', { name: 'Deploy', description: 'Ships it', text: 'Run the checks.', files: [{ path: 'scripts/a.sh', text: 'echo hi' }] }, { harness: 'codex' });
  const rule = c.createRule({ name: 'Be brief', text: 'Two sentences.' });
  c.saveRules([{ id: rule.id, after: rule }], { changeId: 'move-1' });
  c.createMcpServer({ name: 'neon', transport: 'http', url: 'https://x.example', headers: { Authorization: 'Bearer made-up' } });
  const b = new Platform({ dataDir });
  expect(b.projections.entities).toEqual(a.projections.entities);
  expect(b.projections.ruleChanges).toEqual(a.projections.ruleChanges);
  expect([...b.projections.emptying]).toEqual([...a.projections.emptying]);
  expect(b.catalog.resolveModel('deepseek/x')).toMatchObject({ apiKey: 'sk-made-up' });
  expect(b.catalog.revealMcpServer(b.catalog.must('McpServer', 'neon')).headers).toEqual({ Authorization: 'Bearer made-up' });
});
