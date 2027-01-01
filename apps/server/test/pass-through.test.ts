/** A tool talks its company's own format to T-Cap, and T-Cap only puts in the key. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';

interface Got {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}
let got: Got[];
let answer: (req: http.IncomingMessage, res: http.ServerResponse) => void;
let company: http.Server;
let base: string;
let app: FastifyInstance;
let p: Platform;

const listen = async (s: http.Server) => {
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};
beforeEach(async () => {
  got = [];
  company = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    got.push({ url: req.url!, headers: req.headers, body: JSON.parse(body || 'null') });
    answer(req, res);
  });
  base = await listen(company);
  p = new Platform({ dataDir: null });
  app = await createApp(p, { webDir: '/nonexistent' });
  p.catalog.addProvider({ preset: 'anthropic', baseUrl: base, apiKey: 'sk-ant-REALKEY', models: [{ id: 'claude-sonnet-5-6', name: 'Sonnet' }] } as any);
  p.catalog.addProvider({ preset: 'openai', baseUrl: `${base}/v1`, apiKey: 'sk-REALKEY2', models: [{ id: 'gpt-x', name: 'X' }] } as any);
});
afterEach(async () => {
  app.server.closeAllConnections(); // fetch opens one ahead of time
  await app.close();
  company.closeAllConnections();
  await new Promise((r) => company.close(r));
});

const sse = (events: any[]) => (_: unknown, res: http.ServerResponse) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_1', 'set-cookie': 'a=b' });
  res.end(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
};
const json = (status: number, body: unknown, headers = {}) => (_: unknown, res: http.ServerResponse) => {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};
const post = (url: string, payload: any, headers: Record<string, string> = {}) => app.inject({ method: 'POST', url, payload, headers });

/** As Claude Code sends it, shortened: with things a translation would lose. */
const claude = {
  model: 'anthropic/claude-sonnet-5-6',
  max_tokens: 100,
  stream: true,
  thinking: { type: 'adaptive' },
  system: [{ type: 'text', text: 'You are Claude Code.', cache_control: { type: 'ephemeral' } }],
  messages: [
    { role: 'user', content: 'Fix it' },
    { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: 'SIG' }, { type: 'tool_use', id: 't1', name: 'Read', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'NOTE: the user’s note' }] },
  ],
};
const claudeSays = [
  { type: 'message_start', message: { id: 'm', usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 1 } } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'secret thought' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Do' } },
  { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ne é' } },
  { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't2', name: 'Edit', input: {} } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
  { type: 'message_stop' },
];

describe('Claude’s own models, for Claude Code', () => {
  it('everything goes on as it came, with the key put in and the caller’s own left out', async () => {
    answer = sse(claudeSays);
    const r = await post('/anthropic/v1/messages?beta=true', claude, { 'x-api-key': 'tcap_callers', 'anthropic-version': '2023-06-01', 'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20,context-1m', cookie: 'x=y' });
    expect(got).toHaveLength(1);
    expect(got[0].url).toBe('/v1/messages?beta=true');
    expect(got[0].body).toEqual({ ...claude, model: 'claude-sonnet-5-6' });
    expect(got[0].headers).toMatchObject({ 'x-api-key': 'sk-ant-REALKEY', 'anthropic-version': '2023-06-01', 'anthropic-beta': 'claude-code-20250219,context-1m' });
    expect(got[0].headers.cookie).toBeUndefined();
    expect(got[0].headers.authorization).toBeUndefined();
    // And back, letter for letter.
    expect(r.body).toBe(claudeSays.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
    expect(r.headers['request-id']).toBe('req_1');
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(JSON.stringify(r.headers) + r.body).not.toContain('REALKEY');
  });

  it('a limit arrives as the limit it is, with when to try again', async () => {
    answer = json(429, { type: 'error', error: { type: 'rate_limit_error', message: 'Slow down' } }, { 'retry-after': '30' });
    const r = await post('/anthropic/v1/messages', claude);
    expect(r.statusCode).toBe(429);
    expect(r.headers['retry-after']).toBe('30');
    expect(r.json().error.message).toBe('Slow down');
  });

  it('in one piece, and an error in the middle of a stream', async () => {
    answer = json(200, { type: 'message', content: [{ type: 'text', text: 'Hi' }], usage: { input_tokens: 3, output_tokens: 2 } });
    expect((await post('/anthropic/v1/messages', { ...claude, stream: false })).json().content[0].text).toBe('Hi');
    answer = sse([claudeSays[0], { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]);
    expect((await post('/anthropic/v1/messages', claude)).body).toContain('Overloaded');
  });

  it('nothing of it is written down', async () => {
    answer = sse(claudeSays);
    await post('/anthropic/v1/messages', claude);
    expect(JSON.stringify(p.store.readAll(0))).not.toMatch(/NOTE: the user|Done é|Fix it|REALKEY/);
  });

  it('the key never follows to another address', async () => {
    const seen: http.IncomingHttpHeaders[] = [];
    const other = http.createServer((req, res) => (seen.push(req.headers), res.end('{}')));
    const to = await listen(other);
    answer = (_, res) => (res.writeHead(307, { location: `${to}/v1/messages` }), res.end());
    const r = await post('/anthropic/v1/messages', claude);
    expect(r.statusCode).toBe(502);
    expect(r.body).not.toContain('REALKEY');
    expect(seen).toEqual([]);
    other.closeAllConnections();
    await new Promise((d) => other.close(d));
  });

  it('nobody there is said in words, in the format the tool reads', async () => {
    p.catalog.updateProvider('anthropic', { baseUrl: 'http://127.0.0.1:1' });
    const r = await post('/anthropic/v1/messages', claude);
    expect(r.statusCode).toBe(502);
    expect(r.json()).toMatchObject({ type: 'error', error: { message: expect.stringMatching(/^Can’t reach /) } });
  });

  it('a call that is given up is given up at the company too', async () => {
    let closed: () => void;
    const end = new Promise<void>((r) => (closed = r));
    answer = (_, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify(claudeSays[0])}\n\n`);
      res.on('close', () => closed());
    };
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const ctrl = new AbortController();
    const res = await fetch(`${url}/anthropic/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claude), signal: ctrl.signal });
    await res.body!.getReader().read();
    ctrl.abort();
    await end;
  });

  const ask = async () => {
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    return fetch(`${url}/anthropic/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(claude) });
  };

  it('another company’s model is translated, and the key for Claude goes only to Claude’s company', async () => {
    answer = sse([]);
    await post('/anthropic/v1/messages', { ...claude, model: 'openai/gpt-x' });
    expect(got.map((g) => g.url)).toEqual(['/v1/chat/completions']);
    expect(got[0].headers.authorization).toBe('Bearer sk-REALKEY2');
    expect(JSON.stringify(got)).not.toContain('sk-ant-REALKEY');
  });

  it('a long answer to a slow reader leaves nothing behind for every piece', async () => {
    const warned: Error[] = [];
    const hear = (w: Error) => warned.push(w);
    process.on('warning', hear);
    const piece = `data: ${JSON.stringify({ type: 'ping', pad: 'x'.repeat(200_000) })}\n\n`;
    answer = async (_, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < 40; i++) if (!res.write(piece)) await new Promise((r) => res.once('drain', r));
      res.end();
    };
    const res = await ask();
    let size = 0;
    for await (const c of res.body as any) size += c.length;
    await new Promise((r) => setTimeout(r, 20));
    process.off('warning', hear);
    expect(size).toBe(40 * piece.length);
    expect(warned.map((w) => w.message)).toEqual([]);
  });
});
