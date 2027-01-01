/** Another company's model in Claude Code and OpenCode: T-Cap translates, and puts in the key. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { company } from './stand-ins/company.js';

let app: Awaited<ReturnType<typeof createApp>>;
let p: Platform;
let acme: Awaited<ReturnType<typeof company>>;

beforeAll(async () => {
  acme = await company();
  p = new Platform({ dataDir: null });
  app = await createApp(p, { webDir: '/nonexistent' });
  p.catalog.addProvider({ preset: 'custom', id: 'acme', name: 'Acme', baseUrl: acme.url, apiKey: 'sk-ACMEKEY', models: [{ id: 'big' }, { id: 'small' }] });
});
afterAll(async () => {
  await app.close();
  await acme.close();
});

const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
const frames = (body: string) => body.split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));

it('says that it works', async () => {
  expect((await app.inject('/api/health')).json()).toMatchObject({ ok: true, name: 't-cap' });
});

it('says so when it can’t save, instead of looking fine', async () => {
  const was = p.store.cannotSave;
  p.store.cannotSave = () => 'the disk is full';
  const r = await app.inject('/api/health');
  p.store.cannotSave = was;
  expect(r.statusCode).toBe(503);
  expect(r.json().ok).toBe(false);
});

describe('OpenCode', () => {
  const ask = (content: string, more = {}) => post('/v1/chat/completions', { model: 'acme/big', messages: [{ role: 'user', content }], ...more });

  it('gets an answer in one piece, and the company gets the key and the model’s own name', async () => {
    const r = await ask('hello');
    expect(r.json().choices[0].message.content).toBe('You said: hello');
    expect(r.json().usage.total_tokens).toBe(10);
    expect(acme.got.at(-1)).toMatchObject({ body: { model: 'big' }, headers: { authorization: 'Bearer sk-ACMEKEY' } });
    expect(JSON.stringify(r.headers) + r.body).not.toContain('ACMEKEY');
  });

  it('gets it word by word when it asks for that', async () => {
    const r = await ask('hello', { stream: true });
    expect(frames(r.body).map((f) => f.choices[0]?.delta?.content ?? '').join('')).toBe('You said: hello');
    expect(r.body).toContain('data: [DONE]');
  });

  it('lists the models that can answer', async () => {
    expect((await app.inject('/v1/models')).json().data.map((m: any) => m.id)).toEqual(['acme/big', 'acme/small']);
  });
});

describe('Claude Code', () => {
  const tool = { name: 'mcp__a-server-with-a-very-long-name-that-goes-on-and-on__read.the.whole.file', description: 'reads', input_schema: { type: 'object', properties: { path: { type: 'string' } } } };

  it('calls its tools by their own names, however long, and hears the result', async () => {
    const first = { role: 'user', content: 'use a tool' };
    const r = (await post('/anthropic/v1/messages', { model: 'acme/big', max_tokens: 50, tools: [tool], messages: [first] })).json();
    expect(r.stop_reason).toBe('tool_use');
    expect(r.content).toEqual([{ type: 'tool_use', id: 'call_1', name: tool.name, input: { path: 'a.txt' } }]);
    const sent = acme.got.at(-1)!.body.tools[0].function.name;
    expect(sent).toMatch(/^[\w-]{1,64}$/);

    await post('/anthropic/v1/messages', { model: 'acme/big', max_tokens: 50, tools: [tool], messages: [first, { role: 'assistant', content: r.content }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'what it says' }] }] });
    const [, call, result] = acme.got.at(-1)!.body.messages;
    expect(call.tool_calls[0].function).toEqual({ name: sent, arguments: '{"path":"a.txt"}' });
    expect(result).toMatchObject({ role: 'tool', tool_call_id: 'call_1', content: 'what it says' });
  });

  it('streams in the events it knows', async () => {
    const r = await post('/anthropic/v1/messages', { model: 'acme/big', max_tokens: 50, stream: true, messages: [{ role: 'user', content: 'hello' }] });
    const all = frames(r.body);
    expect(all.map((f) => f.type)).toEqual(['message_start', 'content_block_start', 'content_block_delta', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    expect(all.map((f) => f.delta?.text ?? '').join('')).toBe('You said: hello');
  });

  it('may say things to the model in the middle of a chat: they go with its instructions', async () => {
    await post('/anthropic/v1/messages', {
      model: 'acme/big',
      max_tokens: 50,
      system: 'You are Claude Code.',
      messages: [
        { role: 'user', content: [{ type: 'text', text: '<system-reminder>Be brief.</system-reminder>' }, { type: 'text', text: 'hi' }] },
        { role: 'system', content: [{ type: 'text', text: 'Platform: linux' }] },
      ],
    });
    const { messages } = acme.got.at(-1)!.body;
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: 'system', content: expect.stringMatching(/You are Claude Code\.[\s\S]*Platform: linux/) });
    expect(messages[1].content).toContain('Be brief.');
  });
});

it('a model nobody connected is refused, in the format the tool reads, and nobody else is asked', async () => {
  const before = acme.got.length;
  const messages = [{ role: 'user', content: 'hi' }];
  const a = await post('/v1/chat/completions', { model: 'nope/nothing', messages });
  expect([a.statusCode, a.json().error.message]).toEqual([400, expect.stringContaining('nope/nothing')]);
  const b = await post('/anthropic/v1/messages', { model: 'claude-opus-5-6', max_tokens: 5, messages });
  expect([b.statusCode, b.json().type]).toEqual([400, 'error']);
  expect(acme.got.length).toBe(before);
});

it('nothing that is said this way is written down', async () => {
  await post('/v1/chat/completions', { model: 'acme/big', messages: [{ role: 'user', content: 'a secret plan' }] });
  const log = JSON.stringify(p.store.readAll(0));
  expect(log).not.toContain('secret plan');
  expect(log).not.toContain('ACMEKEY');
});
