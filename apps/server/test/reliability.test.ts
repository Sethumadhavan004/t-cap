import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from '../src/core/platform.js';
import { ToolNames } from '../src/api/gateway.js';
import { type StartOf, acquireLock, startOfProcess } from '../src/events/lock.js';
import { EventStore } from '../src/events/store.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-rel-'));
afterEach(() => vi.restoreAllMocks());

describe('one writer per data folder', () => {
  it('refuses a folder another live process holds, and takes over a stale lock', async () => {
    const dir = tmp();
    const file = path.join(dir, 'events.jsonl');
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)']);
    try {
      fs.writeFileSync(`${file}.lock`, String(other.pid));
      expect(() => new EventStore(file)).toThrow(/in use by another T-Cap process/);
    } finally {
      other.kill();
    }
    await new Promise((r) => other.once('exit', r));
    // The owner is gone now: its lock is stale and the store opens.
    expect(() => new EventStore(file)).not.toThrow();
    expect(fs.readFileSync(`${file}.lock`, 'utf8')).toBe(String(process.pid));
  });

  /** Another program that runs for a while, and its number. */
  const someProgram = async (then: (pid: number) => void) => {
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)']);
    try {
      await new Promise((r) => other.once('spawn', r));
      then(other.pid!);
    } finally {
      other.kill();
    }
  };

  // With the real answer of the system it runs on: CI does this on Windows too.
  it('a number that now belongs to another program doesn’t stop it; the same program does', async () => {
    const dir = tmp();
    const file = path.join(dir, 'events.jsonl');
    await someProgram((pid) => {
      const start = startOfProcess(pid);
      expect(start).toBeTruthy();
      fs.writeFileSync(`${file}.lock`, String(pid));
      fs.writeFileSync(`${file}.lock.who`, JSON.stringify({ pid, start }));
      expect(() => new EventStore(file)).toThrow(/in use by another T-Cap process/);
      // Yesterday's T-Cap had this number. (On Linux: before the computer started again.)
      fs.writeFileSync(`${file}.lock.who`, JSON.stringify({ pid, start: start!.includes(':') ? `yesterday:${start!.split(':')[1]}` : String(Number(start) - 86_400_000) }));
      expect(() => new EventStore(file)).not.toThrow();
      expect(fs.readFileSync(`${file}.lock`, 'utf8')).toBe(String(process.pid));
    });
  });

  // `docker compose run … restore` beside a running server: both are process 1, in two containers.
  it('a T-Cap in another container has the same number: it counts as running while it touches its lock', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const elsewhere = () => {
      const lock = path.join(tmp(), 'x.lock');
      fs.writeFileSync(lock, String(process.pid));
      fs.writeFileSync(`${lock}.who`, JSON.stringify({ pid: process.pid, start: 'boot:1', host: 'another-container', id: 'its-name' }));
      return lock;
    };
    const dead = elsewhere();
    expect(() => acquireLock(dead, undefined, 400)).not.toThrow();
    expect(JSON.parse(fs.readFileSync(`${dead}.who`, 'utf8'))).toMatchObject({ pid: process.pid, host: os.hostname() });

    const alive = elsewhere();
    const other = spawn(process.execPath, ['-e', `setInterval(() => { const n = new Date(); require('fs').utimesSync(${JSON.stringify(alive)}, n, n); }, 50)`]);
    try {
      const was = fs.statSync(alive).mtimeMs;
      for (let i = 0; i < 200 && fs.statSync(alive).mtimeMs === was; i++) await new Promise((r) => setTimeout(r, 25));
      expect(() => acquireLock(alive, undefined, 5000)).toThrow(/in use by a T-Cap in another container/);
      expect(JSON.parse(fs.readFileSync(`${alive}.who`, 'utf8')).id).toBe('its-name');
    } finally {
      other.kill();
    }
  });

  it('shows that it is alive, and stops writing when another with the same number has the lock', async () => {
    const file = path.join(tmp(), 'events.jsonl');
    const s = new EventStore(file);
    s.append('s', 'One', {});
    const long = new Date(Date.now() - 60_000);
    fs.utimesSync(`${file}.lock`, long, long);
    for (let i = 0; i < 100 && fs.statSync(`${file}.lock`).mtimeMs < Date.now() - 30_000; i++) await new Promise((r) => setTimeout(r, 100));
    expect(fs.statSync(`${file}.lock`).mtimeMs).toBeGreaterThan(Date.now() - 30_000);
    const who = JSON.parse(fs.readFileSync(`${file}.lock.who`, 'utf8'));
    fs.writeFileSync(`${file}.lock.who`, JSON.stringify({ ...who, host: 'another-container', id: 'its-name' }));
    expect(() => s.append('s', 'Two', {})).toThrow(/has taken over .* stopped writing/);
    fs.utimesSync(`${file}.lock`, long, long);
    await new Promise((r) => setTimeout(r, 3500));
    expect(fs.statSync(`${file}.lock`).mtimeMs).toBeLessThan(Date.now() - 30_000); // nor does it say that it is alive any more
  });

  it('a lock of an older T-Cap: only its age tells, and when in doubt it is held', async () => {
    await someProgram((pid) => {
      const at = (startOf: StartOf, days: number) => {
        const lock = path.join(tmp(), 'x.lock');
        fs.writeFileSync(lock, String(pid));
        const when = new Date(Date.now() - days * 86_400_000);
        fs.utimesSync(lock, when, when);
        return () => acquireLock(lock, startOf);
      };
      expect(at(() => String(Date.now()), 1)).not.toThrow(); // the program is younger than the lock
      expect(at(() => String(Date.now() - 2 * 86_400_000), 1)).toThrow(/in use/); // it was there before it
      expect(at(() => null, 1)).toThrow(/in use/); // can't tell
      expect(at(() => 'boot:123', 1)).toThrow(/in use/); // nothing to compare it with
    });
  });

  it('two writers never end up in one log, even if the lock was taken away wrongly', () => {
    const file = path.join(tmp(), 'events.jsonl');
    const s = new EventStore(file);
    s.append('a', 'X', {});
    fs.writeFileSync(`${file}.lock`, '999999');
    const before = fs.readFileSync(file, 'utf8');
    expect(() => s.append('a', 'Y', {})).toThrow(/Another T-Cap \(process 999999\) has taken over/);
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
    expect(s.size).toBe(1);
    // Someone deleted the file while T-Cap ran: it is simply put back.
    fs.rmSync(`${file}.lock`);
    s.append('a', 'Z', {});
    expect(fs.readFileSync(`${file}.lock`, 'utf8')).toBe(String(process.pid));
  });

  it('of many that start at once with an old lock in the way, one gets it', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'x.lock'), '999999999');
    const code = `import { acquireLock } from ${JSON.stringify(pathToFileURL(path.resolve(import.meta.dirname, '../src/events/lock.ts')).href)}; try { acquireLock(${JSON.stringify(path.join(dir, 'x.lock'))}); console.log('got it'); setTimeout(() => {}, 2500); } catch { console.log('no'); }`;
    const said = await Promise.all(Array.from({ length: 5 }, () => new Promise<string>((r) => { let o = ''; const c = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code]); c.stdout.on('data', (d) => (o += d)); c.on('close', () => r(o.trim())); })));
    expect(said.sort()).toEqual(['got it', 'no', 'no', 'no', 'no']);
  });
});

describe('gateway tool names', () => {
  const long = 'mcp__a_very_long_server_name_for_testing__and_an_even_longer_tool_name_here';
  it('maps long or odd names to safe ones and back, without collisions', () => {
    const n = new ToolNames();
    const a = n.safe(long);
    const b = n.safe(`${long}_v2`);
    const c = n.safe('read.file');
    for (const s of [a, b, c]) expect(s).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(a).not.toBe(b);
    expect([n.client(a), n.client(b), n.client(c)]).toEqual([long, `${long}_v2`, 'read.file']);
    expect(n.safe('calculator')).toBe('calculator');
  });

});
