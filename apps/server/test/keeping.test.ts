import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEFT } from '../src/core/keeping.js';
import { Platform } from '../src/core/platform.js';
import { EventStore } from '../src/events/store.js';

afterEach(() => void vi.restoreAllMocks());
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-keeping-'));
const on = (dataDir: string) => new Platform({ dataDir });
/** What anyone could read in the data folder with an editor. */
const onDisk = (dir: string) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isFile() ? fs.readFileSync(path.join(dir, f.name), 'latin1') : [])).join('\n');
const logOf = (dir: string) => fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trimEnd().split('\n');
/** A note that someone deleted. */
const forget = (p: Platform, text = 'GONE-NOTE') => {
  const { id } = p.catalog.createMemory({ title: text, body: text });
  p.catalog.delete('Memory', id);
};

describe('what someone deleted', () => {
  it('is gone from the disk, in every version of it. Everything else is as it was', async () => {
    const dir = tmp();
    const p = on(dir);
    const { id } = p.catalog.createMemory({ title: 'GONE-NOTE', body: 'GONE-BODY', type: 'project' });
    p.catalog.updateMemory(id, { body: 'GONE-BODY-2' });
    p.catalog.createMemory({ title: 'STAYS-NOTE', body: 'STAYS-BODY', type: 'project' });
    p.catalog.delete('Memory', id);
    const before = logOf(dir);
    expect(onDisk(dir)).toContain('GONE-');
    expect(await p.keeping.clean()).toBe(1);
    expect(onDisk(dir)).not.toContain('GONE-');

    // Every line is still there, with its number, kind and time. The ones that had nothing to do with it are the same, byte for byte.
    const after = logOf(dir);
    expect(after).toHaveLength(before.length + 1);
    before.forEach((line, i) => {
      const [was, is] = [JSON.parse(line), JSON.parse(after[i])];
      if (was.stream !== `memory-${id}`) return expect(after[i]).toBe(line);
      expect({ ...is, data: 0 }).toEqual({ ...was, data: 0 });
    });
    // What it knows is the same as after a new start, and there is nothing left to do.
    const p2 = on(dir);
    expect(p2.projections.entities).toEqual(p.projections.entities);
    expect(p2.catalog.list('Memory').map((m) => m.body)).toEqual(['STAYS-BODY']);
    expect([await p.keeping.clean(), await p2.keeping.clean()]).toEqual([0, 0]);
    expect(p2.store.latest({ limit: 1 })[0].type).toBe('TextsRemoved');
  });

  it('in an older T-Cap too: a chat with its answers, a post and a comparison', async () => {
    const dir = tmp();
    const p = on(dir);
    const say = (stream: string, type: string, data: object) => p.store.append(stream, type, data);
    const run = (id: string, conversationId: string | undefined, word: string) => {
      say(`run-${id}`, 'RunStarted', { run: { id, conversationId, input: word, output: '', costUsd: 2 }, agent: { id: 'a', name: 'A', instructions: word } });
      say(`run-${id}`, 'RunMessage', { runId: id, message: { role: 'user', content: word } });
      say(`run-${id}`, 'RunCompleted', { run: { id, conversationId, input: word, output: word, costUsd: 2 } });
    };
    for (const c of ['one', 'two']) say(`conv-${c}`, 'ConversationStarted', { id: c, title: c === 'one' ? 'GONE-TITLE' : 'STAYS-TITLE' });
    run('r1', 'one', 'GONE-QUESTION');
    run('r2', 'two', 'STAYS-QUESTION');
    run('r3', undefined, 'GONE-MEASURED');
    say('bench-b', 'BenchmarkCaseScored', { benchmarkId: 'b', result: { runId: 'r3', output: 'GONE-MEASURED', score: 1 } });
    say('post-p', 'PostCreated', { post: { id: 'p', text: 'GONE-POST' } });
    say('conv-one', 'ConversationDeleted', { id: 'one' });
    say('bench-b', 'BenchmarkDeleted', { id: 'b' });
    say('post-p', 'PostDeleted', { id: 'p' });
    // It was closed before it got to it, and this one opens the log.
    const next = on(dir);
    expect(await next.keeping.clean()).toBe(5);
    expect(onDisk(dir)).not.toContain('GONE-');
    expect(onDisk(dir).match(/STAYS-QUESTION/g)).toHaveLength(5);
    expect(next.store.readStream('run-r1').map((e: any) => e.data.run?.costUsd)).toEqual([2, undefined, 2]);
    expect(await on(dir).keeping.clean()).toBe(0);
  });

  it('a note from before, whose id was made of its title: that goes as well, and a new one with the same id stays', async () => {
    const dir = tmp();
    const p = on(dir);
    const note = (id: string, body: string) => ({ entity: { id, title: 'GONE title', description: '', body, type: 'project', source: { harness: 't-cap' }, createdAt: '', updatedAt: '' }, summary: 'created' });
    p.store.append('memory-mem-gone-title', 'MemoryCreated', note('mem-gone-title', 'GONE body'));
    p.store.append('memory-mem-gone-title', 'MemoryDeleted', { id: 'mem-gone-title', summary: 'deleted' });
    p.store.append('memory-mem-twice', 'MemoryCreated', note('mem-twice', 'GONE first'));
    p.store.append('memory-mem-twice', 'MemoryDeleted', { id: 'mem-twice', summary: 'deleted' });
    p.store.append('memory-mem-twice', 'MemoryCreated', { ...note('mem-twice', 'STAYS second'), entity: { ...note('mem-twice', 'STAYS second').entity, title: 'STAYS' } });
    expect(await p.keeping.clean()).toBe(2);
    expect(onDisk(dir)).not.toMatch(/gone/i);
    expect(p.catalog.list('Memory').map((m) => m.body)).toEqual(['STAYS second']);
    const live = p.store.readAll();
    const renamed = live.find((e) => e.type === 'MemoryDeleted')!.stream;
    expect(renamed).toMatch(/^memory-note_[0-9a-f]{8}$/);
    expect(p.store.readStream(renamed)).toHaveLength(2);
    const next = on(dir);
    expect(next.store.readAll()).toEqual(live);
    expect(next.catalog.list('Memory').map((m) => m.body)).toEqual(['STAYS second']);
    expect(await next.keeping.clean()).toBe(0);
  });

  it('goes on being saved while the log is rewritten, and nothing of that is lost', async () => {
    const dir = tmp();
    const p = on(dir);
    for (let i = 0; i < 3000; i++) p.store.append('notes', 'SomethingElse', { i, text: 'x'.repeat(8000) }); // 24 MB: several turns
    forget(p);
    let meanwhile = 0;
    const cleaning = p.keeping.clean();
    // At every turn it leaves to others, however slow or fast the computer is: a timer would skip some.
    let busy = true;
    const write = () => {
      if (!busy) return;
      p.store.append('notes', 'Meanwhile', { n: meanwhile++ });
      setImmediate(write);
    };
    setImmediate(write);
    await cleaning.finally(() => (busy = false));
    expect(meanwhile).toBeGreaterThan(2);
    p.store.append('notes', 'After', {});
    const live = p.store.readAll();
    expect(live.filter((e) => e.type === 'Meanwhile').map((e: any) => e.data.n)).toEqual(Array.from({ length: meanwhile }, (_, i) => i));
    expect(live.map((e) => e.position)).toEqual(live.map((_, i) => i + 1));
    expect(on(dir).store.readAll()).toEqual(live);
    expect(onDisk(dir)).not.toContain('GONE-');
  });

  it('a stop in the middle, a full disk or another T-Cap leaves the log whole, and the next look does it', async () => {
    const dir = tmp();
    const p = on(dir);
    forget(p);
    const log = path.join(dir, 'events.jsonl');
    const was = fs.readFileSync(log);
    const said = vi.spyOn(console, 'error').mockImplementation(() => {});

    const full = vi.spyOn(fs, 'fsync').mockImplementation(((_fd: number, done: (e: Error) => void) => done(new Error('ENOSPC: no space left'))) as any);
    await expect(p.keeping.clean()).rejects.toThrow('ENOSPC');
    full.mockRestore();
    const little = vi.spyOn(fs, 'statfsSync').mockReturnValue({ bavail: 100, bsize: 4096 } as any);
    await expect(p.keeping.clean()).rejects.toThrow(/needs .* of room for that and has/);
    little.mockRestore();
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('EBUSY: a backup is reading it'); });
    await expect(p.keeping.clean()).rejects.toThrow('EBUSY');
    expect(said).toHaveBeenLastCalledWith(expect.stringMatching(/still there: EBUSY/));
    rename.mockRestore();
    expect(said).toHaveBeenCalledTimes(3);
    expect(fs.readFileSync(log).equals(was)).toBe(true);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.new'))).toEqual([]);
    p.store.append('notes', 'Still', { works: true });
    expect(p.store.latest({ limit: 1 })[0].data).toEqual({ works: true });

    // Killed in the middle: a half new file lies there at the next start.
    fs.writeFileSync(`${log}.new`, 'half');
    const p2 = on(dir);
    expect(fs.existsSync(`${log}.new`)).toBe(false);
    expect(await p2.keeping.clean()).toBe(1);
    expect(onDisk(dir)).not.toContain('GONE-');
  });

  it.skipIf(process.platform === 'win32')('a log that is a link to another disk: the texts go there, the link stays, and so do its permissions', async () => {
    const [dir, elsewhere] = [tmp(), tmp()];
    const real = path.join(elsewhere, 'log');
    fs.writeFileSync(real, '', { mode: 0o640 });
    fs.chmodSync(real, 0o640);
    fs.symlinkSync(real, path.join(dir, 'events.jsonl'));
    const p = on(dir);
    forget(p);
    await p.keeping.clean();
    expect(fs.lstatSync(path.join(dir, 'events.jsonl')).isSymbolicLink()).toBe(true);
    expect(fs.readdirSync(elsewhere)).toEqual(['log']);
    expect(onDisk(elsewhere)).toContain('MemoryDeleted');
    expect(onDisk(elsewhere)).not.toContain('GONE-');
    expect(fs.statSync(real).mode & 0o777).toBe(0o640);
  });

  it('half a line that a crash left goes too when it is about that, and stays when it isn’t', async () => {
    const dir = tmp();
    const file = path.join(dir, 'events.jsonl');
    const line = (n: number, stream: string, text: string) => JSON.stringify({ position: n, stream, type: 'T', data: { text }, time: '2026-01-01T00:00:00.000Z' });
    const half = (stream: string, text: string) => `{"position":9,"stream":"${stream}","type":"T","data":{"text":"${text}`;
    fs.writeFileSync(file, [half('a', 'GONE-0'), line(1, 'a', 'GONE-1'), half('a', 'GONE-2'), line(2, 'b', 'STAYS-1'), `${half('b', 'STAYS-2')}\r`, half('a', 'GONE-3'), 'STAYS-3 no line at all', `${line(3, 'b', 'STAYS-4 ü')}\r`, half('a', 'GONE-4') + line(4, 'c', 'STAYS-5'), line(5, 'a', 'GONE-5'), ''].join('\n'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = new EventStore(file);
    const read = store.readAll();
    expect(read.map((e) => e.position)).toEqual([1, 2, 3, 4, 5]);
    expect(await store.rewrite(new Map([['a', Infinity]]), () => ({}))).toBe(true);
    const text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain('GONE');
    for (const s of ['STAYS-1', `${half('b', 'STAYS-2')}\r\n`, 'STAYS-3 no line at all\n', `${line(3, 'b', 'STAYS-4 ü')}\r\n`, line(4, 'c', 'STAYS-5')]) expect(text).toContain(s);
    expect(store.readAll()).toEqual(read.map((e) => (e.stream === 'a' ? { ...e, data: {} } : e)));
    store.append('b', 'T', { text: 'later' });
    expect(new EventStore(file).readAll()).toEqual(store.readAll());
  });
});

it('every kind of event about a note has a rule for what is left of it', () => {
  for (const k of ['MemoryCreated', 'MemoryUpdated', 'MemoryDeleted']) expect(LEFT[k]).toBeDefined();
});
