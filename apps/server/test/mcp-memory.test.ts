import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { parseJsonc } from '../src/toolbox/jsonc.js';
import { bridgeMcp, runSyncCli } from '../src/client/t-cap-sync.js';

/** On a real port: the MCP client speaks HTTP, not inject. */
let p: Platform;
let app: Awaited<ReturnType<typeof createApp>>;
let url: string;

beforeAll(async () => {
  p = new Platform({ dataDir: null });
  app = await createApp(p, { webDir: '/nonexistent' });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address() as { port: number };
  url = `http://127.0.0.1:${addr.port}`;
});
afterAll(async () => {
  // The sync client's fetch (undici) can keep a socket open; on Windows CI that stalled close().
  app.server.closeAllConnections();
  await app.close();
});

async function mcpAs(ua = 'claude-code/2.1.353') {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', url), { requestInit: { headers: { 'user-agent': ua } } }));
  return client;
}
/** What a tool hears from the small program it starts. */
async function bridge(at: { server: string; token: string }, messages: object[]) {
  const [input, output] = [new PassThrough(), new PassThrough()];
  let out = '';
  output.on('data', (d) => (out += d));
  const done = bridgeMcp(at, input, output);
  input.end(messages.map((m) => `${JSON.stringify(m)}\n`).join(''));
  await done;
  return out.trim().split('\n').map((l) => JSON.parse(l));
}
const textOf = (r: any) => (r.content as { text: string }[]).map((c) => c.text).join('\n');

describe('T-Cap as an MCP server', () => {
  it('offers the memory tools and tells the model when to use them', async () => {
    const c = await mcpAs();
    const tools = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(['read_memory', 'remember', 'search_memory', 'suggest_rule']);
    expect(c.getInstructions()).toContain('At the start of a task');
    await c.close();
  });

  it('remember in one tool, find it from another; the note is labelled with the tool that wrote it', async () => {
    const claude = await mcpAs('claude-code/2.1.353');
    const saved = textOf(await claude.callTool({ name: 'remember', arguments: { title: 'Prefers small pull requests', body: 'Keep PRs under 300 lines; explain why in the description.', type: 'feedback' } }));
    expect(saved).toMatch(/Saved "Prefers small pull requests"/);
    await claude.close();

    const antigravity = await mcpAs('Antigravity/1.12');
    const found = textOf(await antigravity.callTool({ name: 'search_memory', arguments: { query: 'pull requests' } }));
    expect(found).toContain('Prefers small pull requests');
    const id = /\[id: ([^\]]+)\]/.exec(found)![1];
    expect(textOf(await antigravity.callTool({ name: 'read_memory', arguments: { id } }))).toContain('under 300 lines');
    await antigravity.close();
    expect(p.catalog.get('Memory', id)!.source.harness).toBe('claude-code');
  });

  it('a key never gets stored', async () => {
    const c = await mcpAs();
    await c.callTool({ name: 'remember', arguments: { title: 'Staging access', body: 'Use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123 for staging.' } });
    expect(p.catalog.list('Memory').find((m) => m.title === 'Staging access')!.body).not.toContain('sk-ant-api03');
    const r: any = await c.callTool({ name: 'read_memory', arguments: { id: 'note_nope' } });
    expect(r.isError).toBe(true);
    await c.close();
  });

  it('with a token set it asks for that; GET is not a stream here', async () => {
    const ask = (authorization?: string) => fetch(`${url}/mcp`, { method: 'POST', headers: { ...(authorization ? { authorization } : {}), 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' });
    process.env.T_CAP_TOKEN = 'secret';
    try {
      expect((await ask()).status).toBe(401);
      expect((await ask('Bearer nope')).status).toBe(401);
      expect((await ask('Bearer secret')).status).toBe(200);
      const said = await bridge({ server: url, token: 'wrong' }, [{ jsonrpc: '2.0', id: 7, method: 'tools/list' }]);
      expect(said).toMatchObject([{ id: 7, error: { message: expect.stringMatching(/T-Cap: .*token/i) } }]); // not silence
    } finally {
      delete process.env.T_CAP_TOKEN;
    }
    expect((await fetch(`${url}/mcp`)).status).toBe(405);
  });
});

describe('the stdio bridge tools launch', () => {
  it('relays JSON-RPC both ways, with the saved sign-in and the tool’s name', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let out = '';
    output.on('data', (d) => (out += d));
    const done = bridgeMcp({ server: url, token: '' }, input, output, 'cursor');
    const send = (m: unknown) => input.write(JSON.stringify(m) + '\n');
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cursor', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'remember', arguments: { title: 'Bridge note', body: 'via cursor' } } });
    input.write('not json\n');
    input.end();
    await done;
    const lines = out.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.find((l) => l.id === 1)?.result?.serverInfo?.name).toBe('t-cap');
    expect(lines.find((l) => l.id === 2)?.result?.content?.[0]?.text).toContain('Saved "Bridge note"');
    expect(lines.some((l) => l.error?.code === -32700)).toBe(true);
    expect(p.catalog.list('Memory').find((m) => m.title === 'Bridge note')!.source.harness).toBe('cursor');
  });
});

describe('the commands: connect, disconnect and memory import', () => {
  it('adds one "t-cap" entry to each JSON-config tool, keeps everything else, and takes it out again', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-connect-'));
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-cfg-'));
    const prev = { T_CAP_SYNC_HOME: process.env.T_CAP_SYNC_HOME, T_CAP_CONFIG_DIR: process.env.T_CAP_CONFIG_DIR, T_CAP_BRIDGE_FILE: process.env.T_CAP_BRIDGE_FILE };
    process.env.T_CAP_SYNC_HOME = home;
    process.env.T_CAP_CONFIG_DIR = cfgDir;
    process.env.T_CAP_BRIDGE_FILE = path.join(cfgDir, 'bridge.mjs');
    try {
      fs.mkdirSync(path.join(home, '.cursor'), { recursive: true });
      fs.writeFileSync(path.join(home, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'gh-mcp' } } }));
      fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
      fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { Neon: { serverUrl: 'https://x' } } }));
      const oc = path.join(home, '.config', 'opencode', 'opencode.jsonc');
      const mine = '{\n  // my model\n  "model": "anthropic/claude",\n  "mcp": {\n    "neon": { "type": "remote", "url": "https://x", "enabled": true }\n  }\n}\n';
      fs.mkdirSync(path.dirname(oc), { recursive: true });
      fs.writeFileSync(oc, mine);
      const logs: string[] = [];
      const log = (s: string) => logs.push(s);
      // --harness keeps the test away from the real claude/codex CLIs on this machine.
      expect(await runSyncCli(['connect', '--harness', 'cursor,antigravity,opencode', '--server', url], log)).toBe(0);
      const cursor = JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8'));
      expect(Object.keys(cursor.mcpServers).sort()).toEqual(['github', 't-cap']);
      expect(cursor.mcpServers['t-cap'].args).toEqual([process.env.T_CAP_BRIDGE_FILE, 'mcp', '--client', 'cursor']);
      const ag = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8'));
      expect(Object.keys(ag.mcpServers).sort()).toEqual(['Neon', 't-cap']);
      expect(ag.mcpServers['t-cap'].args.at(-1)).toBe('antigravity');
      expect(fs.readFileSync(oc, 'utf8')).toContain('// my model');
      expect((parseJsonc(fs.readFileSync(oc, 'utf8')) as any).mcp['t-cap']).toMatchObject({ type: 'local', command: [process.execPath, process.env.T_CAP_BRIDGE_FILE, 'mcp', '--client', 'opencode'] });
      // Twice is the same as once.
      expect(await runSyncCli(['connect', '--harness', 'cursor,antigravity,opencode', '--server', url], log)).toBe(0);
      expect(logs.some((l) => l.includes('already connected'))).toBe(true);

      expect(await runSyncCli(['disconnect', '--harness', 'cursor,antigravity,opencode', '--server', url], log)).toBe(0);
      expect(Object.keys(JSON.parse(fs.readFileSync(path.join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers)).toEqual(['github']);
      expect(Object.keys(JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'), 'utf8')).mcpServers)).toEqual(['Neon']);
      expect(fs.readFileSync(oc, 'utf8')).toBe(mine);
    } finally {
      for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(cfgDir, { recursive: true, force: true });
    }
  });

  it('memory import reads this machine’s Claude Code memory and sends it', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-mem-'));
    const prev = { T_CAP_SYNC_HOME: process.env.T_CAP_SYNC_HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
    process.env.T_CAP_SYNC_HOME = home;
    delete process.env.CLAUDE_CONFIG_DIR;
    try {
      const mem = path.join(home, '.claude', 'projects', 'C--app', 'memory');
      fs.mkdirSync(mem, { recursive: true });
      fs.writeFileSync(path.join(mem, 'user_role.md'), '---\nname: role\ndescription: who I am\nmetadata:\n  type: user\n---\nBackend engineer, likes Go.');
      const logs: string[] = [];
      expect(await runSyncCli(['memory', 'import', '--server', url], (s) => logs.push(s))).toBe(0);
      expect(logs.join('\n')).toContain('Imported: 1 new');
      expect(p.catalog.list('Memory').map((m) => m.title)).toContain('Role');
    } finally {
      for (const [k, v] of Object.entries(prev)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
