import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { LocalToolbox } from '../src/toolbox/toolbox.js';

/**
 * The one file that is copied onto people's computers and started by their AI tools. The other
 * tests import its source; this one builds it and starts it on its own, away from node_modules.
 */
const server = path.resolve(import.meta.dirname, '..');
let dir: string;
let file: string;

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-file-')));
  const tsup = path.resolve(server, '../../node_modules/tsup/dist/cli-default.js');
  const r = spawnSync(process.execPath, [tsup, '--config', 'tsup.sync.config.ts', '--out-dir', dir], { cwd: server, encoding: 'utf8' });
  file = path.join(dir, 't-cap-sync.mjs');
  if (!fs.existsSync(file)) throw new Error(`Not built: ${r.stderr || r.stdout}`);
  fs.mkdirSync(path.join(dir, 'home/.gemini/config/skills/tidy'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'home/.gemini/config/skills/tidy/SKILL.md'), '---\nname: tidy\ndescription: Small commits\n---\n\nOne change, one commit.\n');
}, 60_000);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('the standalone file', () => {
  it('starts as a tool starts it, and answers without a T-Cap running', async () => {
    const env = { ...process.env, T_CAP_SYNC_HOME: path.join(dir, 'home'), T_CAP_CONFIG_DIR: path.join(dir, 'config'), T_CAP_SERVER: 'http://127.0.0.1:9' };
    const p = spawn(process.execPath, [file, 'mcp', '--client', 'claude-code'], { cwd: dir, env });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    const send = (id: number, method: string, params: object) => p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    send(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
    send(2, 'tools/call', { name: 'get_from_tool', arguments: { name: 'tidy', from: 'antigravity' } });
    p.stdin.end();
    const code = await new Promise((r) => p.on('close', r));
    expect(err).toBe('');
    expect(code).toBe(0);
    const lines = out.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.find((l) => l.id === 1).result.serverInfo.name).toBe('t-cap');
    expect(lines.find((l) => l.id === 2).result.content[0].text).toContain('One change, one commit.');
  });

  it('Antigravity starts it when an answer ends, with the line T-Cap wrote for it', async () => {
    const app = await createApp(new Platform({ dataDir: null }), { webDir: '/nonexistent' });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const home = path.join(dir, 'at home'); // with a space, for the shell
    const shop = path.join(home, 'shop');
    fs.mkdirSync(path.join(home, '.gemini/config'), { recursive: true });
    fs.mkdirSync(shop);
    const client = path.join(home, 't-cap-sync.mjs');
    fs.copyFileSync(file, client);
    await new LocalToolbox(home, path.join(home, '.config/t-cap'), { PATH: '' }).connect('antigravity', { command: process.execPath, args: [client, 'mcp', '--client', 'antigravity'] }, { saves: true });
    const { command } = JSON.parse(fs.readFileSync(path.join(home, '.gemini/config/hooks.json'), 'utf8'))['t-cap'].Stop[0];
    const { STARTED_BY_T_CAP: _r, ...rest } = process.env;
    const run = (server: string, input: string) =>
      new Promise<string>((resolve) => {
        const p = spawn(command, { shell: true, cwd: shop, env: { ...rest, T_CAP_SYNC_HOME: home, T_CAP_CONFIG_DIR: path.join(home, '.config/t-cap'), T_CAP_SERVER: server, NO_PROXY: '127.0.0.1' } });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        p.on('close', (code) => resolve(`${out.trim()} ${code}`));
        p.stdin.end(input);
      });
    const chat = (session: string) => JSON.stringify({ conversationId: session, workspacePaths: [shop], lastUserInput: `Work on ${session}`, terminationReason: 'ERROR', error: 'Quota reached' });
    expect(await run(url, chat('one'))).toBe('{"decision":"stop"} 0');
    expect(await run('http://127.0.0.1:9', chat('two'))).toBe('{"decision":"stop"} 0'); // T-Cap is closed
    expect(await run(url, 'nonsense')).toBe('{"decision":"stop"} 0');
    const board = (await app.inject('/api/memory/handoffs')).json();
    expect(board).toHaveLength(1);
    expect(board[0]).toMatchObject({ project: 'shop', body: 'Last asked: Work on one\n\nIt ended with an error: Quota reached.' });
    expect(fs.readdirSync(path.join(home, '.config/t-cap/waiting'))).toHaveLength(1);
    await app.close();
  });
});
