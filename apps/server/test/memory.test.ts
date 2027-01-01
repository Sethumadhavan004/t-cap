import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Memory } from '@t-cap/shared';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { claudeConfigDirs, discoverClaudeMemory, planImport } from '../src/memory/claude-code.js';
import { REMOVED, scrubSecrets } from '../src/memory/scrub.js';
import { searchMemory } from '../src/memory/search.js';
import { work } from './work.js';

const note = (over: Partial<Memory>): Memory => ({
  id: over.id ?? 'm',
  title: '',
  description: '',
  body: '',
  type: 'note',
  source: { harness: 't-cap' },
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...over,
});

describe('secrets are removed from notes', () => {
  it('removes vendor keys, tokens, private keys and assigned secrets', () => {
    const text = [
      'anthropic sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123',
      'openai sk-proj-ABCDEFGHIJKLMNOPQRSTUV123456',
      'gemini AIzaSyA1234567890abcdefghijklmnopqrstu',
      'github ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'tcap tcap_AbCdEfGhIjKlMnOpQrStUvWxYz012345',
      'Authorization: Bearer abc123def456ghi789',
      'api_key = "q1w2e3r4t5y6u7i8o9"',
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    ].join('\n');
    const { text: out, removed } = scrubSecrets(text);
    expect(removed).toBe(8);
    for (const leak of ['sk-ant-api03', 'sk-proj-ABC', 'AIzaSy', 'ghp_abc', 'tcap_AbC', 'abc123def456', 'q1w2e3r4', 'MIIEow']) expect(out).not.toContain(leak);
    expect(out).toContain('Authorization: Bearer'.split(':')[0]);
  });

  it('leaves ordinary prose alone, and running twice changes nothing more', () => {
    const prose = 'The password reset flow needs a secret handshake; use the token budget wisely. Ask Arun about api keys.';
    expect(scrubSecrets(prose)).toEqual({ text: prose, removed: 0 });
    const once = scrubSecrets('key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123').text;
    expect(scrubSecrets(once)).toEqual({ text: once, removed: 0 });
    expect(once).toContain(REMOVED);
  });

  it('doesn’t stop the server, however odd the text is', async () => {
    const all = () => { for (const odd of ['secret' + ' '.repeat(100_000), 'password="' + '\n'.repeat(100_000), '-----BEGIN PRIVATE KEY-----'.repeat(20_000)]) expect(scrubSecrets(odd)).toEqual({ text: odd, removed: 0 }); };
    expect(await work(all)).toBeLessThan(2000);
    expect(scrubSecrets('api_key  =  "abcdef123456789"').removed).toBe(1);
  });
});

describe('search', () => {
  const notes = [
    note({ id: 'a', title: 'Pricing decision', body: 'We chose usage-based pricing in December.', updatedAt: '2026-12-01T00:00:00Z' }),
    note({ id: 'b', title: 'Random', body: 'pricing pricing pricing pricing', updatedAt: '2026-12-20T00:00:00Z' }),
    note({ id: 'c', title: 'Coding style', description: 'how I like code reviewed', body: 'Small PRs.', project: 't-cap' }),
    note({ id: 'd', title: 'Other project style', body: 'code style for another repo', project: 'other' }),
  ];
  it('ranks title matches and notes that match every word first', () => {
    expect(searchMemory(notes, 'pricing decision').map((h) => h.id)).toEqual(['a', 'b']);
  });
  it('filters to the project asked about, keeping notes that apply everywhere', () => {
    const ids = searchMemory(notes, 'style', { project: 't-cap' }).map((h) => h.id);
    expect(ids).toContain('c');
    expect(ids).not.toContain('d');
  });
  it('an empty query lists the newest notes; snippets come from the body', () => {
    expect(searchMemory(notes, '')[0].id).toBe('b');
    expect(searchMemory(notes, 'december')[0].snippet).toContain('December');
  });
});

describe('reading Claude Code memory from disk', () => {
  let home: string;
  let cfg: string;
  let projectDir: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-home-'));
    cfg = path.join(home, '.claude-2');
    projectDir = path.join(home, 'code', 'my-app');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'CLAUDE.md'), '# My app\nUse pnpm.');
    // ~/.claude: global instructions only.
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'Always explain why.');
    // CLAUDE_CONFIG_DIR: a project with auto-memory and a session log that names its folder.
    const proj = path.join(cfg, 'projects', 'C--code-my-app');
    fs.mkdirSync(path.join(proj, 'memory'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'session1.jsonl'), JSON.stringify({ type: 'user', cwd: projectDir, message: 'hi' }) + '\n');
    fs.writeFileSync(path.join(proj, 'memory', 'MEMORY.md'), '- [x](x.md)');
    fs.writeFileSync(
      path.join(proj, 'memory', 'feedback_small-prs.md'),
      '---\nname: small-prs\ndescription: Keep pull requests small\nmetadata:\n  type: feedback\n---\n\nSmall PRs. My key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123',
    );
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('reads CLAUDE_CONFIG_DIR and ~/.claude, auto-memory, and project CLAUDE.md; skips the index', () => {
    const dirs = claudeConfigDirs({ CLAUDE_CONFIG_DIR: cfg }, home);
    expect(dirs).toEqual([path.resolve(cfg), path.resolve(home, '.claude')]);
    const found = discoverClaudeMemory(dirs);
    const titles = found.map((f) => f.title);
    expect(titles).toContain('Small prs');
    expect(titles).toContain('My global instructions (.claude/CLAUDE.md)');
    expect(titles).toContain('my-app: CLAUDE.md');
    expect(titles.some((t) => /MEMORY/i.test(t))).toBe(false);
    const fb = found.find((f) => f.title === 'Small prs')!;
    expect(fb.type).toBe('feedback');
    expect(fb.project).toBe('my-app');
    expect(fb.description).toBe('Keep pull requests small');
    expect(fb.body).not.toContain('---');
    expect(fb.body).not.toContain('sk-ant-api03');
    expect(fb.scrubbed).toBe(1);
  });

  it('only finds what exists: no config folder, no notes', () => {
    expect(claudeConfigDirs({}, path.join(home, 'nobody'))).toEqual([]);
  });

  it('re-import: unchanged is skipped, a changed file updates, edited-here-and-changed keeps both, once', async () => {
    const prevHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    process.env.CLAUDE_CONFIG_DIR = cfg;
    try {
      const p = new Platform({ dataDir: null });
      const app = await createApp(p, { webDir: '/nonexistent' });
      const get = async (url: string) => (await app.inject({ method: 'GET', url })).json();
      const post = async (url: string, payload: unknown) => (await app.inject({ method: 'POST', url, payload: payload as any })).json();

      const preview = await get('/api/memory/import/claude-code');
      expect(preview.candidates.length).toBe(3);
      expect(preview.candidates.every((x: any) => x.action === 'new')).toBe(true);
      expect(await post('/api/memory/import', { from: 'claude-code' })).toEqual({ created: 3, updated: 0, unchanged: 0, conflicts: 0, scrubbed: 1 });
      expect((await post('/api/memory/import', { from: 'claude-code' })).unchanged).toBe(3);

      // The project CLAUDE.md changes on disk; nobody edited the note: it updates.
      fs.writeFileSync(path.join(projectDir, 'CLAUDE.md'), '# My app\nUse pnpm. Node 22.');
      expect((await post('/api/memory/import', { from: 'claude-code' })).updated).toBe(1);
      const mine = (await get('/api/memory')) as Memory[];
      expect(mine.find((m) => m.title === 'my-app: CLAUDE.md')!.body).toContain('Node 22');

      // Edited here, then changed on disk: both kept, and importing again doesn't add another copy.
      const g = mine.find((m) => m.title === 'My global instructions (.claude/CLAUDE.md)')!;
      await app.inject({ method: 'PATCH', url: `/api/memory/${g.id}`, payload: { body: 'Always explain why. (edited in T-Cap)' } });
      fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'Always explain why. Be brief.');
      expect((await post('/api/memory/import', { from: 'claude-code' })).conflicts).toBe(1);
      expect((await post('/api/memory/import', { from: 'claude-code' })).conflicts).toBe(0);
      const after = (await get('/api/memory')) as Memory[];
      expect(after.filter((m) => m.title.startsWith('My global instructions')).length).toBe(2);
      expect(after.find((m) => m.id === g.id)!.body).toContain('edited in T-Cap');

      // Only files discovery found can be imported by path.
      expect((await post('/api/memory/import', { from: 'claude-code', paths: [path.join(home, 'secret.txt')] })).created).toBe(0);
      await app.close();
    } finally {
      for (const [k, v] of Object.entries(prevHome)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
});

it('notes sent by the client become yours, without keys, and the same ones again change nothing', async () => {
  const p = new Platform({ dataDir: null });
  const app = await createApp(p, { webDir: '/nonexistent' });
  const send = async () => (await app.inject({ method: 'POST', url: '/api/memory/import', payload: { notes: [{ title: 'From my laptop', body: 'token tcap_AbCdEfGhIjKlMnOpQrStUvWxYz012345', type: 'feedback', source: { harness: 'claude-code', path: 'C:/x/memory/a.md' } }] } })).json();
  expect(await send()).toMatchObject({ created: 1, scrubbed: 1 });
  expect(p.catalog.list('Memory')[0].body).not.toContain('tcap_AbC');
  expect(await send()).toMatchObject({ created: 0, unchanged: 1 });
  expect((await app.inject({ method: 'POST', url: '/api/memory/import', payload: {} })).statusCode).toBe(400);
  await app.close();
});

describe('planImport', () => {
  it('a kept conflict copy counts as already imported', () => {
    const c = { title: 't', description: '', body: 'b2', type: 'note' as const, source: { harness: 'claude-code', path: '/x.md', fileHash: 'h2', importedHash: 'i2' } };
    const mine = [note({ id: 'a', source: { harness: 'claude-code', path: '/x.md', fileHash: 'h1', importedHash: 'zzz' } }), note({ id: 'b', source: { harness: 'claude-code', path: '/x.md', fileHash: 'h2', conflictCopy: true } })];
    expect(planImport([c], mine)[0].action).toBe('unchanged');
  });
});
