/**
 * Regression tests for what a review in December 2026 found.
 * Each one failed before its fix.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Platform } from '../src/core/platform.js';
import { EventStore } from '../src/events/store.js';
import { runCli } from '../src/lib/run.js';
import { childEnv } from '../src/lib/child-env.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-review-'));

afterEach(() => {
  delete process.env.T_CAP_TOKEN;
  delete process.env.T_CAP_CHILD_ENV;
});

describe('R2: a torn last line in the event log', () => {
  it('is moved aside so the next write survives a restart', () => {
    const dir = tmp();
    const file = path.join(dir, 'events.jsonl');
    const a = new EventStore(file);
    a.append('s', 'One', {});
    a.append('s', 'Two', {});
    fs.appendFileSync(file, '{"position":3,"stream":"s","type":"Tor'); // crash mid-write

    const afterCrash = new EventStore(file); // restart (same process, so the lock is ours)
    expect(afterCrash.size).toBe(2);
    afterCrash.append('s', 'AfterCrash', {});
    const afterRestart = new EventStore(file);
    expect(afterRestart.readAll().map((e) => e.type)).toEqual(['One', 'Two', 'AfterCrash']);
    expect(fs.readdirSync(dir).some((f) => f.startsWith('events.jsonl.torn-'))).toBe(true);
  });

  it('recovers an event that an older version glued onto a torn line', () => {
    const dir = tmp();
    const file = path.join(dir, 'events.jsonl');
    const good = (n: number, type: string) => JSON.stringify({ position: n, stream: 's', type, data: {}, time: new Date().toISOString() });
    fs.writeFileSync(file, `${good(1, 'One')}\n{"position":2,"stream":"s","ty${good(2, 'Glued')}\n${good(3, 'Three')}\n`);
    const s = new EventStore(file);
    expect(s.readAll().map((e) => e.type)).toEqual(['One', 'Glued', 'Three']);
  });

  it('readAll(after) works when positions have gaps', () => {
    const dir = tmp();
    const file = path.join(dir, 'events.jsonl');
    const ev = (n: number) => JSON.stringify({ position: n, stream: 's', type: `E${n}`, data: {}, time: '' });
    fs.writeFileSync(file, [1, 2, 5, 6].map(ev).join('\n') + '\n');
    const s = new EventStore(file);
    expect(s.readAll(2).map((e) => e.position)).toEqual([5, 6]);
    expect(s.readAll(5).map((e) => e.position)).toEqual([6]);
  });
});

describe('S1: programs T-Cap starts get only what they need', () => {
  it('drops T-Cap and provider secrets, keeps PATH and what the adapter sets', () => {
    const env = childEnv(
      { ANTHROPIC_BASE_URL: 'http://gw', ANTHROPIC_API_KEY: undefined },
      { PATH: '/bin', HOME: '/h', T_CAP_TOKEN: 'root', T_CAP_SECRET_KEY: 'k', OPENAI_API_KEY: 'sk-1', ANTHROPIC_API_KEY: 'sk-2', LC_ALL: 'C', SOMETHING: 'x' },
    );
    expect(env).toEqual({ PATH: '/bin', HOME: '/h', LC_ALL: 'C', ANTHROPIC_BASE_URL: 'http://gw' });
  });

  it('operators can pass extra names, but never T-Cap’s own', () => {
    const env = childEnv({}, { PATH: '/bin', T_CAP_CHILD_ENV: 'CLAUDE_CODE_OAUTH_TOKEN,T_CAP_TOKEN', CLAUDE_CODE_OAUTH_TOKEN: 'oauth', T_CAP_TOKEN: 'root' });
    expect(env).toEqual({ PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'oauth' });
  });

  it('a tool cannot read the server’s token', async () => {
    process.env.T_CAP_TOKEN = 'root-secret';
    const res = await runCli(process.execPath, ['-e', 'console.log(JSON.stringify(Object.keys(process.env)))'], { cwd: os.tmpdir(), timeoutMs: 30_000 });
    const keys = JSON.parse(res.stdout) as string[];
    expect(keys).not.toContain('T_CAP_TOKEN');
    expect(keys.some((k) => k.toUpperCase() === 'PATH')).toBe(true);
  });
});

describe('small security items', () => {
  it('new gateway tokens carry 192 random bits', () => {
    const p = new Platform({ dataDir: null });
    const t = p.gatewayToken();
    expect(t).toMatch(/^tcap_[A-Za-z0-9_-]{32}$/);
  });
});
