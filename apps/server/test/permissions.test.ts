/**
 * Who may call what, checked against the routes the server actually registers. A new route fails
 * here until someone writes it down, which is the moment to think about it.
 *
 * T-Cap is one person's. With a T_CAP_TOKEN, all but `open` asks for it; without one, only this
 * computer gets in, and no web page does (security.test.ts).
 */
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';

type Access =
  | 'open' // the page itself, and what says nothing about anyone
  | 'ticket' // a terminal, with its own ticket that works once
  | 'token' // you, or a tool of yours
  | 'model'; // the same, or a tool with the token it was given for models only

const ACCESS: Record<string, Access> = {
  'OPTIONS *': 'open',
  'GET /*': 'open',
  'GET /': 'open', // only when the page isn't built: says how to build it
  'GET /api/health': 'open',
  'GET /downloads/t-cap-sync.mjs': 'open', // the same file as in the repository

  'POST /api/tasks/ticket': 'ticket',

  'GET /api/me': 'token',
  'POST /api/stop': 'token',
  'GET /api/providers/presets': 'token',
  'GET /api/events/stream': 'token',

  // Your chats in every tool, and opening them.
  'GET /api/tasks': 'token',
  'GET /api/tasks/look': 'token',
  'GET /api/tasks/steps': 'token',
  'POST /api/tasks/resume': 'token',
  'POST /api/tasks/start': 'token',
  'POST /api/tasks/move': 'token',
  'POST /api/tasks/done': 'token',
  'POST /api/tasks/share': 'token',
  'POST /api/tasks/places': 'token',
  'PATCH /api/tasks/places/:id': 'token',
  'DELETE /api/tasks/places/:id': 'token',

  // What your tools have, and moving it between them.
  'GET /api/toolbox': 'token',
  'GET /api/toolbox/item': 'token',
  'GET /api/toolbox/library': 'token', // tool servers without keys
  'GET /api/toolbox/instructions': 'token',
  'GET /api/toolbox/out': 'token',
  'POST /api/toolbox/out': 'token',
  'POST /api/toolbox/put': 'token',
  'POST /api/toolbox/all': 'token',
  'POST /api/toolbox/take': 'token',
  'POST /api/toolbox/undo': 'token',
  'POST /api/toolbox/connect': 'token',
  'POST /api/toolbox/saving': 'token',
  'POST /api/toolbox/keep': 'token',
  'POST /api/toolbox/rules': 'token',
  'PUT /api/toolbox/rules/:slug': 'token',
  'DELETE /api/toolbox/rules/:slug': 'token',
  'POST /api/toolbox/waiting/:id': 'token',
  'DELETE /api/toolbox/waiting/:id': 'token',

  // Notes every tool can look up.
  'GET /api/memory': 'token',
  'GET /api/memory/:id': 'token',
  'GET /api/memory/search': 'token',
  'GET /api/memory/handoffs': 'token',
  'POST /api/memory': 'token',
  'POST /api/memory/stopped': 'token',
  'PATCH /api/memory/:id': 'token',
  'DELETE /api/memory/:id': 'token',
  'GET /api/memory/import/claude-code': 'token',
  'POST /api/memory/import': 'token',
  'GET /mcp': 'token',
  'POST /mcp': 'token',
  'DELETE /mcp': 'token',

  'GET /v1/models': 'model',
  'POST /v1/chat/completions': 'model',
  'GET /anthropic/v1/models': 'model',
  'POST /anthropic/v1/messages': 'model',
  'POST /anthropic/v1/messages/count_tokens': 'model',
};

let p: Platform;
let app: Awaited<ReturnType<typeof createApp>>;
let stopped = 0;
beforeAll(async () => {
  p = new Platform({ dataDir: null });
  app = await createApp(p, { webDir: '/nonexistent', stop: () => void stopped++ });
  await app.ready();
});
afterAll(() => app.close());
afterEach(() => void delete process.env.T_CAP_TOKEN);

it('every route says who may call it, and none is listed that isn’t there', () => {
  const there = app.tcapRoutes.map((r) => `${r.method} ${r.url}`);
  expect(there.filter((k) => !(k in ACCESS)), 'Add these to ACCESS in permissions.test.ts').toEqual([]);
  expect(Object.keys(ACCESS).filter((k) => !there.includes(k) && !['GET /', 'GET /*', 'OPTIONS *'].includes(k))).toEqual([]);
});

it('with a token set, each one asks for what it should', async () => {
  process.env.T_CAP_TOKEN = 'secret';
  const wrong: string[] = [];
  for (const [route, access] of Object.entries(ACCESS)) {
    const [method, url] = route.split(' ') as ['GET', string];
    if (url.includes('*') || access === 'open' || access === 'ticket') continue;
    const call = async (token?: string) => (await app.inject({ method, url: url.replace(/:\w+/g, 'x'), headers: token ? { authorization: `Bearer ${token}` } : {}, ...(method === 'GET' ? {} : { payload: {} }) })).statusCode;
    if ((await call()) !== 401) wrong.push(`${route} without a token`);
    if ((await call('guess')) !== 401) wrong.push(`${route} with another token`);
    const models = await call(p.gatewayToken());
    if (access === 'token' ? models !== 401 : models === 401) wrong.push(`${route} with the token for models`);
    // (The live stream never ends, so it isn't asked for here. security.test.ts does.)
    if (!url.endsWith('/stream') && (await call('secret')) === 401) wrong.push(`${route} refuses the right one`);
  }
  expect(wrong).toEqual([]);
});

it('a ticket that was never given opens nothing', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/tasks/ticket', payload: { ticket: 'x'.repeat(32) } });
  expect(r.statusCode).toBe(410);
});

it('asked to stop, it answers first and then stops, and only for who may ask', async () => {
  process.env.T_CAP_TOKEN = 'secret';
  await new Promise((r) => setTimeout(r, 150));
  const before = stopped;
  await app.inject({ method: 'POST', url: '/api/stop' });
  expect((await app.inject({ method: 'POST', url: '/api/stop', headers: { authorization: 'Bearer secret' } })).statusCode).toBe(200);
  expect(stopped).toBe(before);
  await expect.poll(() => stopped).toBe(before + 1);
});
