/** "Where I stopped": one tool saves it, and the next one starts there. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Memory } from '@t-cap/shared';
import { createApp } from '../src/api/server.js';
import { runSyncCli } from '../src/client/t-cap-sync.js';
import { Platform } from '../src/core/platform.js';
import { latestHandoffs, projectKey } from '../src/memory/handoffs.js';
import { searchMemory } from '../src/memory/search.js';

const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}T00:00:00.000Z`;
const note = (id: string, over: Partial<Memory> = {}): Memory => ({ id, title: id, description: '', body: '', type: 'project', source: { harness: 'claude-code' }, createdAt: day(1), updatedAt: day(1), ...over });
const stop = (id: string, project: string, saved: number, over: Partial<Memory> = {}) => note(id, { project, handoff: true, createdAt: day(saved), updatedAt: day(saved), ...over });
const ids = (l: { id: string }[]) => l.map((x) => x.id);

describe('the newest one in a project', () => {
  const notes = [note('deploy', { title: 'Deploy process', body: 'Deploy with the release script.', project: 'shop' }), stop('old-stop', 'shop', 10, { body: 'Was on checkout.' }), stop('new-stop', 'shop', 20, { body: 'Payment form half done.' }), stop('blog-stop', 'blog', 21)];

  it('is one for each project, the newest first', () => {
    expect(ids(latestHandoffs(notes))).toEqual(['blog-stop', 'new-stop']);
    expect(ids(latestHandoffs(notes, 'shop'))).toEqual(['new-stop']);
    expect(latestHandoffs(notes, 'nowhere')).toEqual([]);
  });
  it('is the one saved last, not the one edited last; with equal times the later edit decides', () => {
    expect(ids(latestHandoffs([stop('older', 'shop', 10, { updatedAt: day(28) }), stop('newer', 'shop', 20)]))).toEqual(['newer']);
    expect(ids(latestHandoffs([stop('b', 'shop', 10, { updatedAt: day(20) }), stop('a', 'shop', 10)]))).toEqual(['b']);
  });
  it('leads a search in its project, whatever the words, and only once', () => {
    expect(ids(searchMemory(notes, 'deploy', { project: 'shop' }))).toEqual(['new-stop', 'deploy']);
    expect(ids(searchMemory(notes, 'payment', { project: 'shop' }))).toEqual(['new-stop']);
    expect(ids(searchMemory(notes, 'deploy'))).toEqual(['deploy']); // no project: nothing is pushed in
  });
});

describe('one project, however a tool names it', () => {
  it('a full path, capitals, spaces and a slash at the end are the same folder', () => {
    for (const s of ['T-Cap', ' t-cap ', 't-cap/', 'D:\\projects\\T-Cap', '/home/me/t-cap', 'C:\\code\\t-cap\\']) expect(projectKey(s)).toBe('t-cap');
    expect(projectKey('shop')).not.toBe(projectKey('blog'));
  });
  it('so what one tool saved, another finds', () => {
    const notes = [stop('cc', 'T-Cap', 20), stop('ag', 'D:\\projects\\t-cap', 21), note('fact', { project: 't-cap', body: 'npm workspaces' }), note('elsewhere', { project: 'blog', body: 'npm workspaces' })];
    expect(ids(latestHandoffs(notes))).toEqual(['ag']);
    expect(ids(latestHandoffs(notes, 't-cap/'))).toEqual(['ag']);
    expect(ids(searchMemory(notes, 'workspaces', { project: 'T-CAP' }))).toEqual(['ag', 'fact']);
  });
});

describe('from one tool to the next', () => {
  let p: Platform;
  let app: Awaited<ReturnType<typeof createApp>>;
  let url: string;
  beforeAll(async () => {
    p = new Platform({ dataDir: null });
    app = await createApp(p, { webDir: '/nonexistent' });
    url = await app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterAll(async () => {
    app.server.closeAllConnections();
    await app.close();
  });
  const as = async <T>(tool: string, fn: (call: (name: string, args: object) => Promise<{ text: string; isError?: boolean }>, c: Client) => Promise<T>) => {
    const c = new Client({ name: 'test', version: '1.0.0' });
    await c.connect(new StreamableHTTPClientTransport(new URL('/mcp', url), { requestInit: { headers: { 'user-agent': tool } } }));
    const out = await fn(async (name, args) => {
      const r = (await c.callTool({ name, arguments: args as Record<string, unknown> })) as any;
      return { text: r.content.map((x: { text: string }) => x.text).join('\n'), isError: r.isError };
    }, c);
    await c.close();
    return out;
  };
  const claude = 'claude-code/2.1.353';
  const antigravity = 'Antigravity/1.12';

  it('Claude Code saves where it stopped, and Antigravity finds that first', async () => {
    await as(claude, async (call) => {
      await call('remember', { title: 'Uses pnpm', body: 'The shop repo uses pnpm, not npm.', type: 'project', project: 'shop' });
      expect((await call('remember', { title: 'Payment form', body: 'Halfway through the payment form.', project: 'Shop', handoff: true })).text).toMatch(/Saved where you stopped in Shop/);
      expect((await call('remember', { title: 'x', body: 'y', handoff: true })).isError).toBe(true); // in which project?
    });
    await as(antigravity, async (call) => {
      const { text } = await call('search_memory', { query: 'pnpm', project: 'shop' });
      expect(text.split('\n')[0]).toMatch(/^- Where you stopped in Shop .*claude-code/);
      expect(text).toContain('payment form');
      expect(text).toContain('Uses pnpm');
      await new Promise((r) => setTimeout(r, 5));
      await call('remember', { title: 'Card errors', body: 'Next is the receipt email.', project: 'shop', handoff: true });
      const now = (await call('search_memory', { query: 'payment', project: 'shop' })).text;
      expect(now.split('\n')[0]).toMatch(/^- Where you stopped in shop .*antigravity/);
      expect(now).toContain('receipt email');
      expect(now).toContain('payment form'); // the one before is history, and can still be found
    });
  });

  it('a tool is asked to save one when it ends', async () => {
    await as(claude, async (_, c) => expect(c.getInstructions()).toMatch(/handoff/));
  });

  it('`where` says it in a terminal, and where there is one when this project has none', async () => {
    const said: string[] = [];
    expect(await runSyncCli(['where', 'shop', '--server', url], (s) => said.push(s))).toBe(0);
    expect(said[0]).toMatch(/^Where you stopped in shop \(.* UTC, from antigravity\):$/);
    expect(said.join('\n')).toContain('receipt email');
    const none: string[] = [];
    expect(await runSyncCli(['where', 'nowhere', '--server', url], (s) => none.push(s))).toBe(1);
    expect(none[0]).toContain('No handoff saved for "nowhere"');
    expect(none[1]).toContain('shop');
  });
});
