import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GearRow, Toolbox } from '@t-cap/shared';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { bridgeMcp } from '../src/client/t-cap-sync.js';
import { LocalToolbox } from '../src/toolbox/toolbox.js';

let home: string;
let app: FastifyInstance;
let p: Platform;
const at = (...s: string[]) => path.join(home, ...s);
const put = (rel: string, text: string) => (fs.mkdirSync(path.dirname(at(rel)), { recursive: true }), fs.writeFileSync(at(rel), text));
const skill = (name: string, body: string) => `---\nname: ${name}\ndescription: ${name} things\n---\n\n${body}\n`;
const until = async <T>(fn: () => T | Promise<T>, what: string): Promise<NonNullable<T>> => {
  for (let i = 0; i < 1000; i++) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Waited 30 s for ${what}`);
};
const ask = async (method: string, url: string, payload?: unknown): Promise<{ status: number; body: any }> => {
  const r = await app.inject({ method: method as any, url, ...(payload !== undefined ? { payload: payload as any } : {}) });
  return { status: r.statusCode, body: r.json() };
};
/** A copy T-Cap keeps, of something from a tool that isn't here any more. */
const kept = (kind: 'skill' | 'agent', name: string, text: string) => p.catalog.keepCopy(kind, { name, description: 'mine', text }, { harness: 'codex' });
const row = (t: Toolbox, key: string) => t.rows.find((r) => r.key === key) as GearRow;

beforeEach(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-api-')));
  put('.claude/skills/deploy/SKILL.md', skill('deploy', 'Run the checks, then ship.'));
  put('.claude.json', JSON.stringify({ mcpServers: { neon: { type: 'http', url: 'https://mcp.neon.tech', headers: { Authorization: 'Bearer very-secret-value' } } } }));
  put('.gemini/config/skills/tidy/SKILL.md', skill('tidy', 'Small commits. The key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123.'));
  fs.mkdirSync(at('.codex'));
  // No `claude` command in these tests: files are edited directly, and the real one is never started.
  process.env.T_CAP_TEST_PATH = process.env.PATH;
  process.env.PATH = '';
  p = new Platform({ dataDir: null, home });
  app = await createApp(p, { webDir: '/nonexistent' });
});
afterEach(async () => {
  process.env.PATH = process.env.T_CAP_TEST_PATH;
  delete process.env.T_CAP_TEST_PATH;
  await app.close();
  fs.rmSync(home, { recursive: true, force: true });
});

describe('on your own computer', () => {
  it('shows every tool and what it has in one table, without keys', async () => {
    const { body } = await ask('GET', '/api/toolbox');
    expect(body.tools.filter((t: any) => t.status === 'ready').map((t: any) => t.id)).toEqual(['claude-code', 'codex', 'antigravity']);
    expect(row(body, 'skill:deploy').cells).toEqual({ 'claude-code': { state: 'same', path: '~/.claude/skills/deploy' } });
    expect(JSON.stringify(body)).not.toContain('very-secret-value');
    expect(JSON.stringify((await ask('GET', '/api/toolbox/item?kind=mcp&slug=neon&tool=claude-code')).body)).not.toContain('very-secret-value');
  });

  it('puts, undoes, and writes it in the history without keys', async () => {
    const c = (await ask('POST', '/api/toolbox/put', { kind: 'mcp', slug: 'neon', to: 'antigravity' })).body;
    expect(JSON.parse(fs.readFileSync(at('.gemini/config/mcp_config.json'), 'utf8')).mcpServers.neon.headers.Authorization).toBe('Bearer very-secret-value');
    expect(row((await ask('GET', '/api/toolbox')).body, 'mcp:neon').cells.antigravity).toBeDefined();
    const log = JSON.stringify(p.store.readAll());
    expect(log).toContain('neon is in Antigravity');
    expect(log).not.toContain('very-secret-value');
    expect((await ask('POST', '/api/toolbox/undo', { id: c.id })).status).toBe(200);
    expect(row((await ask('GET', '/api/toolbox')).body, 'mcp:neon').cells.antigravity).toBeUndefined();
  });

  it('something else with the same name is a 409 that says where, and T-Cap’s own things go out too', async () => {
    const id = kept('skill', 'Tidy', 'Mine.');
    expect(row((await ask('GET', '/api/toolbox')).body, 'skill:tidy')).toMatchObject({ library: { id }, cells: { antigravity: { state: 'differs' } } });
    const no = await ask('POST', '/api/toolbox/put', { kind: 'skill', slug: 'tidy', to: 'antigravity' });
    expect(no).toMatchObject({ status: 409, body: { conflict: { tool: 'antigravity', path: '~/.gemini/config/skills/tidy' } } });
    expect((await ask('POST', '/api/toolbox/put', { kind: 'skill', slug: 'tidy', to: 'antigravity', replace: true })).status).toBe(200);
    expect(row((await ask('GET', '/api/toolbox')).body, 'skill:tidy').cells.antigravity.state).toBe('same');
  });

  it('an agent an older T-Cap made brings its skills', async () => {
    const id = kept('skill', 'House rules', 'Be kind.');
    const agent = p.catalog.must('Agent', kept('agent', 'Pair', 'You pair.'));
    p.store.append('agent-pair', 'AgentUpdated', { entity: { ...agent, skills: [id] } });
    const c = (await ask('POST', '/api/toolbox/put', { kind: 'agent', slug: 'pair', to: 'claude-code' })).body;
    expect(c.items.map((i: any) => i.slug)).toEqual(['pair', 'house-rules']);
    expect(fs.existsSync(at('.claude/agents/pair.md')) && fs.existsSync(at('.claude/skills/house-rules/SKILL.md'))).toBe(true);
  });

  it('keeping a tool’s skill in T-Cap takes keys out of it', async () => {
    const k = (await ask('POST', '/api/toolbox/keep', { kind: 'skill', slug: 'tidy', tool: 'antigravity' })).body;
    expect(k.notes.join()).toMatch(/key/);
    expect(p.catalog.get('Skill', k.id)!.instructions).not.toContain('sk-ant');
    expect((await ask('POST', '/api/toolbox/keep', { kind: 'skill', slug: 'tidy', tool: 'antigravity' })).body.id).toBe(k.id);
    // The copy can go again, and what the tool has stays.
    expect((await ask('POST', '/api/toolbox/keep', { kind: 'skill', slug: 'tidy', on: false })).status).toBe(200);
    expect(row((await ask('GET', '/api/toolbox')).body, 'skill:tidy')).toMatchObject({ cells: { antigravity: { state: 'same' } } });
    expect(row((await ask('GET', '/api/toolbox')).body, 'skill:tidy').library).toBeUndefined();
  });

  it('a move made by another process, like Antigravity’s, reaches the event stream', async () => {
    await ask('GET', '/api/toolbox');
    await new LocalToolbox(home, at('.config/t-cap'), { PATH: '' }).put({ kind: 'skill', slug: 'deploy', to: 'antigravity' });
    await until(() => p.store.readAll().find((e) => e.type === 'ToolboxChanged'), 'the event');
    expect(p.store.readAll().filter((e) => e.type === 'ToolboxChanged')).toHaveLength(1);
  });

  it('a new T-Cap also renews the program your tools start, where that is in use', async () => {
    const built = at('built.mjs');
    fs.writeFileSync(built, 'new');
    p.toolbox['client'] = () => built;
    await p.toolbox.wake();
    expect(fs.existsSync(at('.config/t-cap/t-cap-sync.mjs'))).toBe(false); // nothing is connected
    put('.config/t-cap/t-cap-sync.mjs', 'old');
    await p.toolbox.wake();
    expect(fs.readFileSync(at('.config/t-cap/t-cap-sync.mjs'), 'utf8')).toBe('new');
  });

  it('a test, or a server without a data folder, never looks at the real home folder', async () => {
    const q = new Platform({ dataDir: null });
    expect(q.toolbox.local()).toBeNull();
    q.toolbox.close();
  });
});

describe('asked from inside an AI tool', () => {
  /** What Antigravity sends and gets, through the program it launches. */
  const session = async (client: string, server: string, calls: { method: string; params?: unknown }[]) => {
    const input = new PassThrough();
    const output = new PassThrough();
    let out = '';
    output.on('data', (d) => (out += d));
    const done = bridgeMcp({ server, token: '' }, input, output, client, new LocalToolbox(home, at('.config/t-cap'), { PATH: '' }));
    for (const [i, c] of calls.entries()) {
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: i + 1, ...c })}\n`);
      await until(() => out.includes(`"id":${i + 1}`), `answer ${i + 1}`); // one after the other, as a model does
    }
    input.end();
    await done;
    const lines = out.trim().split('\n').map((l) => JSON.parse(l));
    return calls.map((_, i) => lines.find((l) => l.id === i + 1));
  };
  const call = (name: string, args: object = {}) => ({ method: 'tools/call', params: { name, arguments: args } });
  const init = { method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } } };
  const said = (r: any) => r.result.content[0].text as string;

  it('“use T-Cap and get the skill I have in Claude Code”, then keep it here, then change my mind', async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
    const url = `http://127.0.0.1:${(app.server.address() as any).port}`;
    const [hello, tools, list, got, kept, again, undone] = await session('antigravity', url, [
      init,
      { method: 'tools/list' },
      call('whats_in_my_tools', { tool: 'Claude' }),
      call('get_from_tool', { name: 'deploy', from: 'claude code' }),
      call('put_in_tool', { name: 'deploy' }),
      call('put_in_tool', { name: 'deploy' }),
      call('undo_last_move'),
    ]);
    expect(hello.result.instructions).toContain('get_from_tool');
    expect(tools.result.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(['search_memory', 'remember', 'whats_in_my_tools', 'get_from_tool', 'put_in_tool', 'undo_last_move']));
    expect(new Set(tools.result.tools.map((t: any) => t.name)).size).toBe(tools.result.tools.length);
    expect(said(list)).toContain('- deploy: deploy things');
    expect(said(list)).not.toContain('very-secret-value');
    expect(said(got)).toContain('Run the checks, then ship.');
    expect(said(kept)).toContain('~/.gemini/config/skills/deploy');
    expect(said(again)).toMatch(/already has/);
    expect(said(undone)).toContain('Undone');
    expect(fs.existsSync(at('.gemini/config/skills/deploy'))).toBe(false);
  });

  it('finds what T-Cap keeps too, asks before replacing, and says what a vague name could be', async () => {
    kept('skill', 'House style', 'Short sentences.');
    put('.claude/skills/tidy/SKILL.md', skill('tidy', 'Another way.'));
    put('.claude/skills/deploy-web/SKILL.md', skill('deploy-web', 'x'));
    await app.listen({ port: 0, host: '127.0.0.1' });
    const url = `http://127.0.0.1:${(app.server.address() as any).port}`;
    const [lib, clash, vague, none, server] = await session('antigravity', url, [
      call('get_from_tool', { name: 'house style' }),
      call('put_in_tool', { name: 'tidy', from: 'claude' }),
      call('get_from_tool', { name: 'depl' }),
      call('get_from_tool', { name: 'nope', from: 'codex' }),
      call('get_from_tool', { name: 'neon' }),
    ]);
    expect(said(lib)).toContain('Short sentences.');
    expect(clash.result.isError).toBe(true);
    expect(said(clash)).toContain('replace: true');
    expect(said(vague)).toMatch(/could be: deploy.*deploy-web/);
    expect(said(none)).toContain('Nothing called “nope” in Codex');
    expect(said(server)).toContain('put_in_tool');
    expect(said(server)).not.toContain('very-secret-value');
  });

  it('works while T-Cap is closed', async () => {
    const [hello, tools, got, memory] = await session('codex', 'http://127.0.0.1:9', [init, { method: 'tools/list' }, call('get_from_tool', { name: 'deploy' }), call('search_memory', { query: 'x' })]);
    expect(hello.result.serverInfo.name).toBe('t-cap');
    expect(tools.result.tools).toHaveLength(4);
    expect(said(got)).toContain('Run the checks');
    expect(memory.error.message).toContain('Can’t reach'.replace('’', "'"));
  });
});
