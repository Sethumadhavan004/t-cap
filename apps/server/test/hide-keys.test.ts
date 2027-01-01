/** A key can stand in a server's command or address, too. There it must go nowhere either. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { hideArgs, hideKeys } from '../src/lib/hide-keys.js';
import { GearTools } from '../src/toolbox/gear-tools.js';
import { LocalToolbox } from '../src/toolbox/toolbox.js';
import { work } from './work.js';

/** The ways people write a key where it doesn't belong. Every made-up one has MADEUP in it. */
const TELLING: string[][] = [
  ['mcp-remote', 'https://x.example/mcp', '--header', 'Authorization: Bearer MADEUP1'],
  ['mcp-remote', 'https://x.example/mcp', '--header', 'Authorization:Bearer MADEUP1'],
  ['x', '--header=X-Api-Key: MADEUP1'],
  ['x', '-H', 'X-Api-Key:MADEUP1'],
  ['run', '-i', '-e', 'GITHUB_PERSONAL_ACCESS_TOKEN=MADEUP1', 'ghcr.io/x/server'],
  ['run', '--env=API_KEY=MADEUP1', 'img'],
  ['server-postgres', 'postgresql://me:MADEUP1@db.example:5432/x'],
  ['server-postgres', 'postgresql://me:MADEUP1/with#odd@db.example/x'],
  ['mcp-remote', 'https://x.example/mcp?profile=a&api_key=MADEUP1&b=1'],
  ['x', '--api-key', 'MADEUP1'],
  ['x', '--token=MADEUP1,with;odd'],
  ['x', '--auth', 'MADEUP1'],
  ['x', '--pat', 'MADEUP1'],
  ['x', '-u', 'me:MADEUP1'],
  ['-c', 'API_KEY=MADEUP1 npx some-server --stdio'],
  ['-c', 'npx some-server --access-token MADEUP1 --stdio'],
  ['x', '--config', '{"apiKey":"MADEUP1 and more","region":"eu"}'],
  ['x', 'Server=db;User=me;Password=MADEUP1;Encrypt=true'],
];
/** What must stay readable. */
const FINE: string[][] = [
  ['-y', '@modelcontextprotocol/server-filesystem', '/home/me/projects/my-app'],
  ['-y', '@acme/secret-manager-mcp@1.2.3', '--port', '8080'],
  ['mcp-remote', 'https://mcp.example/v1/mcp?profile=work', '--header', 'Authorization: Bearer ${MY_KEY}'],
  ['run', '-i', '--rm', '-e', 'GITHUB_TOKEN', 'ghcr.io/x/token-tool:latest'],
  ['server-postgres', 'postgresql://${DB_USER}:${DB_PASSWORD}@db.example/x'],
  ['server-postgres', 'postgresql://me:${DB_PASSWORD}@db.example/x', '-u', 'me:${DB_PASSWORD}'],
  ['--api-key', '${MY_KEY}', '--max-tokens', '4096', '--token-url', 'https://login.example/token', '--key-file', '~/keys/a.pem'],
  ['git+https://github.com/acme/server.git', '--author', 'Ann', '--auth-type', 'oauth'],
];

describe('finding a key', () => {
  it('hides it however it is written, and keeps the rest', () => {
    for (const args of TELLING) {
      const shown = hideArgs(args).join(' ');
      expect(shown, args.join(' ')).not.toMatch(/MADEUP|with|odd|and more/);
      expect(shown, args.join(' ')).toContain('••••');
    }
    expect(hideArgs(TELLING[8])).toEqual(['mcp-remote', 'https://x.example/mcp?profile=a&api_key=••••&b=1']);
    expect(hideArgs(TELLING[17])).toEqual(['x', 'Server=db;User=me;Password=••••;Encrypt=true']);
  });
  it('leaves alone what is no key, and the name of a variable', () => {
    for (const args of FINE) {
      expect(hideArgs(args)).toEqual(args);
    }
  });
  it('hides what might be one', () => {
    const url = 'https://mcp.example/s/a1b2c3d4e5f6a7b8c9d0e1f2/mcp';
    expect(hideKeys(url)).toBe('https://mcp.example/s/••••/mcp');
    expect(hideArgs(['run', '-e', 'LOGIN=hunter', 'img'])).toEqual(['run', '-e', 'LOGIN=••••', 'img']);
  });
  it('is quick with any text, however long and odd', async () => {
    const n = 200_000;
    const odd = ['a'.repeat(n), 'a.'.repeat(n), 'a-'.repeat(n), `x://a?${'?'.repeat(n)}`, `x://a?${';a'.repeat(n)}`, `x://${'a:'.repeat(n)}`, `key${' '.repeat(n)}`, `a="b='`.repeat(n), `\${x}${'!'.repeat(n)}a`, 'key='.repeat(n)];
    expect(await work(() => odd.forEach((v) => hideArgs([v, '--token', v, '-H', `A: ${v}`, '-u', `a:${v}`])))).toBeLessThan(5000);
  });
});

describe('where it could go', () => {
  let home: string;
  let app: FastifyInstance;
  let p: Platform;
  const before = process.env.PATH;
  const at = (...s: string[]) => path.join(home, ...s);
  const as =
    (token?: string) =>
    async (method: string, url: string, payload?: unknown): Promise<{ status: number; body: any }> => {
      const r = await app.inject({ method: method as any, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload !== undefined ? { payload: payload as any } : {}) });
      return { status: r.statusCode, body: r.json() };
    };
  beforeEach(async () => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-keys-')));
    fs.mkdirSync(at('.codex'));
    fs.mkdirSync(at('.claude'));
    fs.writeFileSync(at('.claude.json'), JSON.stringify({ mcpServers: { db: { command: 'npx', args: ['server-postgres', 'postgresql://me:MADEUP1@db.example/x'] } } }));
    process.env.PATH = '';
    p = new Platform({ dataDir: null, home });
    app = await createApp(p, { webDir: '/nonexistent' });
  });
  afterEach(async () => {
    process.env.PATH = before;
    await app.close();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it('on your own computer: not on the page, not to a model, but along with a move you make', async () => {
    const page = JSON.stringify((await as()('GET', '/api/toolbox')).body);
    expect(page).toContain('npx server-postgres postgresql://••••@db.example/x');
    expect(page).not.toContain('MADEUP');
    const box = new LocalToolbox(home, at('.config/t-cap'));
    const model = new GearTools(box, async () => [], 'codex');
    for (const said of [await model.call('whats_in_my_tools'), await model.call('get_from_tool', { name: 'db' })]) {
      expect(said.text).toContain('postgresql://••••@db.example/x');
      expect(said.text).not.toContain('MADEUP');
    }
    expect((await as()('POST', '/api/toolbox/put', { kind: 'mcp', slug: 'db', to: 'codex' })).body).toMatchObject({ text: 'db is in Codex' });
    expect(fs.readFileSync(at('.codex/config.toml'), 'utf8')).toContain('postgresql://me:MADEUP1@db.example/x');
  });

  it('the dots are never written into a tool as if they were the key', async () => {
    p.catalog.createMcpServer({ name: 'mail', transport: 'stdio', command: 'npx', args: ['mail-server'], env: { MAIL_KEY: 'MADEUP5' } });
    const lib = (await as()('GET', '/api/toolbox/library')).body;
    const model = new GearTools(new LocalToolbox(home, at('.config/t-cap')), async () => lib, 'codex');
    const r = await model.call('put_in_tool', { name: 'mail', from: 't-cap' });
    expect(r).toMatchObject({ isError: true, text: expect.stringMatching(/T-Cap keeps the key of mail.*My tools/) });
    expect(fs.existsSync(at('.codex/config.toml'))).toBe(false);
    // Nor into T-Cap, when it is sent what was shown.
    expect(() => p.catalog.createMcpServer({ name: 'pg', transport: 'stdio', command: 'npx', args: ['x', '--token=••••'] })).toThrow(/dots where a key was/);
  });

});
