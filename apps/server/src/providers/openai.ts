import type { ChatMessage, ModelInfo, ToolCall } from '@t-cap/shared';
import { readSSE } from '../lib/sse.js';
import { type ChatChunk, type ChatRequest, type ProviderAdapter, type ProviderContext, ensureOk, reach } from './types.js';

/**
 * OpenAI Chat Completions dialect. Also used for Groq, Mistral, DeepSeek, xAI, Together,
 * OpenRouter, Ollama, LM Studio, vLLM and any "OpenAI-compatible" server.
 */
export function toOpenAIMessages(system: string | undefined, messages: ChatMessage[]) {
  const out: any[] = [];
  if (system) out.push({ role: 'system', content: system });
  for (const m of messages) {
    if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
    } else if (m.role === 'assistant' && m.toolCalls?.length) {
      out.push({
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: 'function',
          function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
        })),
      });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}

const isReasoningModel = (model: string) => /^(o\d|gpt-5)/.test(model);

export const openaiAdapter: ProviderAdapter = {
  async *chat(req: ChatRequest, ctx: ProviderContext): AsyncIterable<ChatChunk> {
    const { config, apiKey } = ctx;
    const body: Record<string, unknown> = {
      model: req.model,
      messages: toOpenAIMessages(req.system, req.messages),
      stream: true,
      stream_options: { include_usage: true },
    };
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    if (req.temperature !== undefined && !isReasoningModel(req.model)) body.temperature = req.temperature;
    if (req.maxTokens) body[config.preset === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = req.maxTokens;

    const res = await reach(config.name, `${config.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        ...(config.preset === 'openrouter' ? { 'HTTP-Referer': 'https://github.com/t-cap', 'X-Title': 'T-Cap' } : {}),
        ...config.headers,
      },
      body: JSON.stringify(body),
      signal: req.signal,
    });
    await ensureOk(res, config.name);
    if (!res.body) throw new Error('empty response body');

    let text = '';
    let stopReason = 'stop';
    // Tool calls arrive as fragments keyed by `index`; arguments are a JSON string streamed in pieces.
    const pending = new Map<number, { id: string; name: string; args: string }>();
    for await (const data of readSSE(res.body, req.signal)) {
      if (data === '[DONE]') break;
      let j: any;
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      if (j.error) throw new Error(`${config.name}: ${j.error.message ?? JSON.stringify(j.error)}`);
      if (j.usage) {
        yield { type: 'usage', usage: { inputTokens: j.usage.prompt_tokens ?? 0, outputTokens: j.usage.completion_tokens ?? 0 } };
      }
      const choice = j.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? {};
      if (delta.content) {
        text += delta.content;
        yield { type: 'text', delta: delta.content };
      }
      for (const tc of delta.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const p = pending.get(idx) ?? { id: '', name: '', args: '' };
        if (tc.id) p.id = tc.id;
        if (tc.function?.name) p.name += tc.function.name;
        if (tc.function?.arguments) p.args += tc.function.arguments;
        pending.set(idx, p);
      }
      if (choice.finish_reason) stopReason = choice.finish_reason;
    }

    const toolCalls: ToolCall[] = [];
    for (const [i, p] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
      let args: Record<string, unknown> = {};
      try {
        args = p.args ? JSON.parse(p.args) : {};
      } catch {
        args = { _raw: p.args };
      }
      const call = { id: p.id || `call_${i}_${Date.now()}`, name: p.name, args };
      toolCalls.push(call);
      yield { type: 'tool_call', call };
    }
    yield {
      type: 'done',
      stopReason: toolCalls.length ? 'tool_use' : stopReason,
      message: { role: 'assistant', content: text, ...(toolCalls.length ? { toolCalls } : {}) },
    };
  },

  async listModels({ config, apiKey }): Promise<ModelInfo[]> {
    const res = await reach(config.name, `${config.baseUrl.replace(/\/$/, '')}/models`, {
      headers: { ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}), ...config.headers },
    });
    await ensureOk(res, config.name);
    const j: any = await res.json();
    const list: any[] = j.data ?? j.models ?? [];
    return list
      .map((m) => ({
        id: m.id ?? m.name,
        name: m.name && m.name !== m.id ? m.name : undefined,
        contextWindow: m.context_length ?? m.context_window,
      }))
      .filter((m) => m.id);
  },
};
