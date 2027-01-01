import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ChatMessage, ToolCall, ToolDefinition, Usage } from '@t-cap/shared';
import type { Platform } from '../core/platform.js';
import { HttpError, shortId, toolSafeName } from '../lib/util.js';
import type { ChatChunk } from '../providers/types.js';
import { passThrough } from './pass-through.js';
import { openSSE } from './sse.js';

/**
 * Another company's model in Claude Code or OpenCode. Those two speak Anthropic's and OpenAI's
 * language, and not every company does, so T-Cap stands in between: it translates, and puts in the key.
 * The tool itself never gets to see that key.
 *
 *   Claude Code  →  ANTHROPIC_BASE_URL=http://localhost:4317/anthropic
 *   OpenCode     →  http://localhost:4317/v1
 *
 * A model is called `provider/model`, such as `groq/openai/gpt-oss-120b`. Nothing that goes through
 * here is written down.
 */
function resolveTarget(p: Platform, model: unknown) {
  const ref = String(model ?? '');
  const providers = p.catalog.list('Provider').filter((x) => x.enabled);
  const slash = ref.indexOf('/');
  if (slash > 0 && providers.some((x) => x.id === ref.slice(0, slash))) return p.catalog.resolveModel(ref);
  const owner = providers.find((x) => x.models.some((m) => m.id === ref));
  // Never a guess: what is asked here goes to the company that was chosen, or nowhere.
  if (!owner) throw new HttpError(400, `Unknown model "${ref}". Use one of GET /v1/models.`);
  return p.catalog.resolveModel(`${owner.id}/${ref}`);
}

type Target = ReturnType<typeof resolveTarget>;
const ask = (r: Target, asked: { system?: string; messages: ChatMessage[]; tools: ToolDefinition[] }, params: { temperature?: number; maxTokens?: number }, signal: AbortSignal): AsyncIterable<ChatChunk> =>
  r.adapter.chat({ model: r.modelId, ...asked, ...params, signal }, { config: r.config, apiKey: r.apiKey });

/**
 * Clients may name tools anything (MCP tools often have long names), but providers accept only
 * [a-zA-Z0-9_-]{1,64}. Each request gets a two-way map: names are made safe on the way in
 * (definitions *and* history, so they stay consistent) and turned back on the way out, so the
 * client is only ever asked to call tools by the names it gave us.
 */
export class ToolNames {
  private toSafe = new Map<string, string>();
  private toClient = new Map<string, string>();
  safe(name: string): string {
    const known = this.toSafe.get(name);
    if (known) return known;
    let safe = name;
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {
      // A short hash keeps two long names with the same 64-char prefix apart.
      const hash = crypto.createHash('sha256').update(name).digest('hex').slice(0, 8);
      safe = `${toolSafeName(name).slice(0, 55)}_${hash}`;
    }
    this.toSafe.set(name, safe);
    this.toClient.set(safe, name);
    return safe;
  }
  client(name: string): string {
    return this.toClient.get(name) ?? name;
  }
}

// ───────────────────────── OpenAI dialect ─────────────────────────

function fromOpenAI(body: any, names: ToolNames): { system?: string; messages: ChatMessage[]; tools: ToolDefinition[] } {
  const sys: string[] = [];
  const messages: ChatMessage[] = [];
  const text = (c: any): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => p.text ?? '').join('') : '');
  for (const m of body.messages ?? []) {
    if (m.role === 'system' || m.role === 'developer') sys.push(text(m.content));
    else if (m.role === 'tool') messages.push({ role: 'tool', content: text(m.content), toolCallId: m.tool_call_id, name: m.name ? names.safe(m.name) : undefined });
    else if (m.role === 'assistant')
      messages.push({
        role: 'assistant',
        content: text(m.content),
        toolCalls: m.tool_calls?.map((t: any) => ({ id: t.id, name: names.safe(t.function.name), args: safeJson(t.function.arguments) })),
      });
    else messages.push({ role: 'user', content: text(m.content) });
  }
  const tools = (body.tools ?? [])
    .filter((t: any) => t.type === 'function')
    .map((t: any) => ({ name: names.safe(t.function.name), description: t.function.description ?? '', parameters: t.function.parameters ?? { type: 'object', properties: {} } }));
  return { system: sys.join('\n\n') || undefined, messages, tools };
}

const safeJson = (s: string) => {
  try {
    return JSON.parse(s || '{}');
  } catch {
    return {};
  }
};

// ───────────────────────── Anthropic dialect ─────────────────────────

function fromAnthropic(body: any, names: ToolNames): { system?: string; messages: ChatMessage[]; tools: ToolDefinition[] } {
  const sys: string[] = [];
  if (typeof body.system === 'string') sys.push(body.system);
  else if (Array.isArray(body.system)) sys.push(body.system.map((b: any) => b.text ?? '').join('\n'));
  const messages: ChatMessage[] = [];
  for (const m of body.messages ?? []) {
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content ?? []);
    if (m.role === 'system') {
      // Mid-conversation system messages (newer Anthropic API; Claude Code sends its environment this way).
      // Not every backend supports them in place, so they join the system prompt.
      sys.push(blocks.map((b: any) => b.text ?? '').join('\n'));
    } else if (m.role === 'assistant') {
      const calls: ToolCall[] = blocks.filter((b: any) => b.type === 'tool_use').map((b: any) => ({ id: b.id, name: names.safe(b.name), args: b.input ?? {} }));
      messages.push({ role: 'assistant', content: blocks.filter((b: any) => b.type === 'text').map((b: any) => b.text).join(''), ...(calls.length ? { toolCalls: calls } : {}) });
    } else {
      for (const b of blocks.filter((x: any) => x.type === 'tool_result')) {
        const content = typeof b.content === 'string' ? b.content : (b.content ?? []).map((c: any) => c.text ?? '').join('\n');
        messages.push({ role: 'tool', toolCallId: b.tool_use_id, content, isError: !!b.is_error });
      }
      const t = blocks.filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n');
      if (t) messages.push({ role: 'user', content: t });
    }
  }
  const tools = (body.tools ?? [])
    .filter((t: any) => t.input_schema)
    .map((t: any) => ({ name: names.safe(t.name), description: t.description ?? '', parameters: t.input_schema }));
  return { system: sys.filter(Boolean).join('\n\n') || undefined, messages, tools };
}

export function registerGateway(app: FastifyInstance, p: Platform) {
  // Authentication for /v1 and /anthropic lives in security.ts (one guard for every route).
  const modelList = () =>
    p.catalog
      .list('Provider')
      .filter((x) => x.enabled)
      .flatMap((x) => x.models.map((m) => ({ id: `${x.id}/${m.id}`, object: 'model', owned_by: x.name, created: 0 })));

  app.get('/v1/models', async () => ({ object: 'list', data: modelList() }));

  app.post('/v1/chat/completions', async (req, reply: FastifyReply) => {
    const body = req.body as any;
    const names = new ToolNames();
    const { system, messages, tools } = fromOpenAI(body, names);
    const ctrl = new AbortController();
    const id = `chatcmpl-${shortId('', 12)}`;
    const created = Math.floor(Date.now() / 1000);
    const gen = ask(resolveTarget(p, body.model), { system, messages, tools }, { temperature: body.temperature, maxTokens: body.max_tokens ?? body.max_completion_tokens }, ctrl.signal);

    if (!body.stream) {
      let done: ChatMessage | undefined;
      let usage: Usage = { inputTokens: 0, outputTokens: 0 };
      for await (const ch of gen) {
        if (ch.type === 'done') done = ch.message;
        if (ch.type === 'usage') usage = ch.usage;
      }
      return {
        id,
        object: 'chat.completion',
        created,
        model: body.model,
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: done?.content || null,
              ...(done?.toolCalls?.length ? { tool_calls: done.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: names.client(c.name), arguments: JSON.stringify(c.args) } })) } : {}),
            },
            finish_reason: done?.toolCalls?.length ? 'tool_calls' : 'stop',
          },
        ],
        usage: { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens, total_tokens: usage.inputTokens + usage.outputTokens },
      };
    }

    const sse = openSSE(req, reply);
    sse.onClose(() => ctrl.abort());
    const chunk = (delta: any, finish: string | null = null, extra: any = {}) =>
      sse.raw(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);
    chunk({ role: 'assistant', content: '' });
    let toolIndex = 0;
    let finish = 'stop';
    try {
      for await (const ch of gen) {
        if (ch.type === 'text') chunk({ content: ch.delta });
        if (ch.type === 'tool_call') {
          finish = 'tool_calls';
          chunk({ tool_calls: [{ index: toolIndex++, id: ch.call.id, type: 'function', function: { name: names.client(ch.call.name), arguments: JSON.stringify(ch.call.args) } }] });
        }
        if (ch.type === 'usage' && body.stream_options?.include_usage)
          sse.raw(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: body.model, choices: [], usage: { prompt_tokens: ch.usage.inputTokens, completion_tokens: ch.usage.outputTokens, total_tokens: ch.usage.inputTokens + ch.usage.outputTokens } })}\n\n`);
      }
      chunk({}, finish);
    } catch (err) {
      sse.raw(`data: ${JSON.stringify({ error: { message: (err as Error).message } })}\n\n`);
    }
    sse.raw('data: [DONE]\n\n');
    sse.end();
  });

  const anthropicMessages = async (req: FastifyRequest, reply: FastifyReply) => {
    const body = req.body as any;
    const target = resolveTarget(p, body.model);
    if (await passThrough(target, req, reply)) return reply;
    const names = new ToolNames();
    const { system, messages, tools } = fromAnthropic(body, names);
    const ctrl = new AbortController();
    const id = `msg_${shortId('', 16)}`;
    const gen = ask(target, { system, messages, tools }, { temperature: body.temperature, maxTokens: body.max_tokens }, ctrl.signal);

    if (!body.stream) {
      let done: ChatMessage | undefined;
      let usage: Usage = { inputTokens: 0, outputTokens: 0 };
      for await (const ch of gen) {
        if (ch.type === 'done') done = ch.message;
        if (ch.type === 'usage') usage = ch.usage;
      }
      const content: any[] = [];
      if (done?.content) content.push({ type: 'text', text: done.content });
      for (const c of done?.toolCalls ?? []) content.push({ type: 'tool_use', id: c.id, name: names.client(c.name), input: c.args });
      return {
        id,
        type: 'message',
        role: 'assistant',
        model: body.model,
        content,
        stop_reason: done?.toolCalls?.length ? 'tool_use' : 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens },
      };
    }

    const sse = openSSE(req, reply);
    sse.onClose(() => ctrl.abort());
    const ev = (type: string, data: any) => sse.raw(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    ev('message_start', { message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });
    let index = -1;
    let textOpen = false;
    let stop = 'end_turn';
    let usage: Usage = { inputTokens: 0, outputTokens: 0 };
    try {
      for await (const ch of gen) {
        if (ch.type === 'text') {
          if (!textOpen) {
            index++;
            textOpen = true;
            ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
          }
          ev('content_block_delta', { index, delta: { type: 'text_delta', text: ch.delta } });
        } else if (ch.type === 'tool_call') {
          if (textOpen) {
            ev('content_block_stop', { index });
            textOpen = false;
          }
          index++;
          stop = 'tool_use';
          ev('content_block_start', { index, content_block: { type: 'tool_use', id: ch.call.id, name: names.client(ch.call.name), input: {} } });
          ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(ch.call.args) } });
          ev('content_block_stop', { index });
        } else if (ch.type === 'usage') usage = ch.usage;
      }
      if (textOpen) ev('content_block_stop', { index });
      ev('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { input_tokens: usage.inputTokens, output_tokens: usage.outputTokens } });
      ev('message_stop', {});
    } catch (err) {
      ev('error', { error: { type: 'api_error', message: (err as Error).message } });
    }
    sse.end();
  };

  app.post('/anthropic/v1/messages', anthropicMessages);
  app.post('/anthropic/v1/messages/count_tokens', async (req) => {
    const body = req.body as any;
    return { input_tokens: Math.ceil(JSON.stringify([body.system ?? '', body.messages ?? [], body.tools ?? []]).length / 4) };
  });
  app.get('/anthropic/v1/models', async () => {
    return { data: modelList().map((m) => ({ type: 'model', id: m.id, display_name: m.id, created_at: new Date(0).toISOString() })), has_more: false };
  });
}
