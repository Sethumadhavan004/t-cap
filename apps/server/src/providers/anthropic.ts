import Anthropic from '@anthropic-ai/sdk';
import type { ChatMessage, ModelInfo, ToolCall } from '@t-cap/shared';
import { type ChatChunk, type ChatRequest, type ProviderAdapter, type ProviderContext, ProviderError, unreachable } from './types.js';

/**
 * Anthropic Messages API, via the official SDK.
 *
 * Things that differ from the OpenAI dialect (and why this file exists):
 *  - `system` is a top-level field, not a message.
 *  - Tool results are `tool_result` blocks inside a *user* message; parallel results must be
 *    grouped into ONE user message.
 *  - Current models think adaptively and their thinking blocks must be passed back unchanged
 *    within a tool loop. We keep the provider-native `content` array on the assistant message
 *    (`raw`) and replay it verbatim when the history is sent back to Anthropic.
 *  - Sampling params (`temperature`) are rejected by current models, so we never send them;
 *    depth is controlled with `output_config.effort` instead.
 */

const OFFICIAL = /^https:\/\/api\.anthropic\.com\/?$/;
/** Models documented to support server-side refusal fallbacks with `fallbacks: "default"`. */
const FALLBACK_MODELS = /^claude-(fable-5|opus-5|sonnet-5-5)/;

function clientFor({ config, apiKey }: ProviderContext) {
  return new Anthropic({
    ...(apiKey ? { apiKey } : {}),
    baseURL: config.baseUrl,
    defaultHeaders: config.headers,
    maxRetries: 2,
  });
}

/** The SDK says "Connection error." when nobody answers. */
const said = (err: unknown, { config }: ProviderContext) => (err instanceof Anthropic.APIConnectionError ? unreachable(config.name, config.baseUrl, err) : err);

export function toAnthropicMessages(messages: ChatMessage[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  const push = (role: 'user' | 'assistant', blocks: any[]) => {
    const last = out[out.length - 1];
    // Consecutive same-role turns are merged; this is how parallel tool results end up in one message.
    if (last && last.role === role && Array.isArray(last.content)) (last.content as any[]).push(...blocks);
    else out.push({ role, content: blocks });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      push('user', [{ type: 'tool_result', tool_use_id: m.toolCallId!, content: m.content || '(empty)', ...(m.isError ? { is_error: true } : {}) }]);
    } else if (m.role === 'assistant') {
      if (m.raw?.dialect === 'anthropic' && Array.isArray(m.raw.content)) {
        push('assistant', m.raw.content as any[]);
      } else {
        const blocks: any[] = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const c of m.toolCalls ?? []) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args ?? {} });
        if (blocks.length) push('assistant', blocks);
      }
    } else {
      push('user', [{ type: 'text', text: m.content || '(empty)' }]);
    }
  }
  return out;
}

export const anthropicAdapter: ProviderAdapter = {
  async *chat(req: ChatRequest, ctx: ProviderContext): AsyncIterable<ChatChunk> {
    const client = clientFor(ctx);
    const official = OFFICIAL.test(ctx.config.baseUrl);
    const params: Record<string, any> = {
      model: req.model,
      max_tokens: req.maxTokens ?? 32000,
      messages: toAnthropicMessages(req.messages),
    };
    if (req.system) params.system = req.system;
    if (req.tools?.length) {
      params.tools = req.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: { type: 'object', ...(t.parameters as object) },
      }));
    }

    // Server-side refusal fallback: if the model declines, the API re-runs the request on a
    // fallback model inside the same call. Only on the official endpoint (proxies may reject it).
    const useFallbacks = official && FALLBACK_MODELS.test(req.model);
    const stream = useFallbacks
      ? (client.beta.messages.stream as any)(
          { ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
          { signal: req.signal },
        )
      : client.messages.stream(params as any, { signal: req.signal });

    let final: any;
    try {
      for await (const event of stream as AsyncIterable<any>) {
        if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
          yield { type: 'text', delta: event.delta.text };
        }
      }
      final = await stream.finalMessage();
    } catch (err) {
      throw said(err, ctx);
    }

    const toolCalls: ToolCall[] = [];
    let text = '';
    for (const b of final.content ?? []) {
      if (b.type === 'text') text += b.text;
      if (b.type === 'tool_use') toolCalls.push({ id: b.id, name: b.name, args: (b.input ?? {}) as Record<string, unknown> });
    }
    if (final.stop_reason === 'refusal') {
      const d = final.stop_details;
      throw new ProviderError(`Model declined the request${d?.category ? ` (${d.category})` : ''}${d?.explanation ? `: ${d.explanation}` : ''}`);
    }
    if (final.stop_reason === 'max_tokens' && toolCalls.length) {
      throw new ProviderError('Tool input was cut off by max_tokens; raise Max tokens on the agent.');
    }
    for (const call of toolCalls) yield { type: 'tool_call', call };
    const u = final.usage ?? {};
    yield {
      type: 'usage',
      usage: {
        inputTokens: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        outputTokens: u.output_tokens ?? 0,
      },
    };
    yield {
      type: 'done',
      stopReason: final.stop_reason ?? 'end_turn',
      message: {
        role: 'assistant',
        content: text,
        ...(toolCalls.length ? { toolCalls } : {}),
        raw: { dialect: 'anthropic', content: final.content },
      },
    };
  },

  async listModels(ctx): Promise<ModelInfo[]> {
    const client = clientFor(ctx);
    const out: ModelInfo[] = [];
    try {
      for await (const m of client.models.list() as any) {
        out.push({ id: m.id, name: m.display_name, contextWindow: m.max_input_tokens });
      }
    } catch (err) {
      throw said(err, ctx);
    }
    return out;
  },
};
