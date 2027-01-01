import type { ChatMessage, ModelInfo, ToolCall } from '@t-cap/shared';
import { readSSE } from '../lib/sse.js';
import { type ChatChunk, type ChatRequest, type ProviderAdapter, ensureOk, reach } from './types.js';

/**
 * Google Gemini (Generative Language API, `streamGenerateContent?alt=sse`).
 * Differences: roles are `user`/`model`; tool calls are `functionCall` parts; results are
 * `functionResponse` parts; JSON Schema must be a restricted OpenAPI subset; newer models
 * attach `thoughtSignature`s to parts that must be echoed back — so we keep `raw` parts.
 */

/** Gemini rejects several JSON-Schema keywords; strip them recursively. */
export function toGeminiSchema(schema: any): any {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: any = {};
  for (const [k, v] of Object.entries(schema)) {
    if (['$schema', 'additionalProperties', 'default', '$id', '$ref', 'examples', 'const'].includes(k)) continue;
    out[k] = toGeminiSchema(v);
  }
  if (out.type === 'object' && out.properties && Object.keys(out.properties).length === 0) delete out.properties;
  return out;
}

export function toGeminiContents(messages: ChatMessage[]) {
  const out: any[] = [];
  const push = (role: 'user' | 'model', parts: any[]) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else out.push({ role, parts });
  };
  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      push('user', [{ functionResponse: { name: m.name ?? 'tool', response: { content: m.content } } }]);
    } else if (m.role === 'assistant') {
      if (m.raw?.dialect === 'gemini' && Array.isArray(m.raw.content)) push('model', m.raw.content as any[]);
      else {
        const parts: any[] = [];
        if (m.content) parts.push({ text: m.content });
        for (const c of m.toolCalls ?? []) parts.push({ functionCall: { name: c.name, args: c.args ?? {} } });
        if (parts.length) push('model', parts);
      }
    } else push('user', [{ text: m.content || ' ' }]);
  }
  return out;
}

export const geminiAdapter: ProviderAdapter = {
  async *chat(req: ChatRequest, { config, apiKey }): AsyncIterable<ChatChunk> {
    const body: any = { contents: toGeminiContents(req.messages) };
    if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };
    if (req.tools?.length) {
      body.tools = [
        {
          functionDeclarations: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: toGeminiSchema(t.parameters),
          })),
        },
      ];
    }
    const gen: any = {};
    if (req.temperature !== undefined) gen.temperature = req.temperature;
    if (req.maxTokens) gen.maxOutputTokens = req.maxTokens;
    if (Object.keys(gen).length) body.generationConfig = gen;

    const url = `${config.baseUrl.replace(/\/$/, '')}/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`;
    const res = await reach(config.name, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(apiKey ? { 'x-goog-api-key': apiKey } : {}), ...config.headers },
      body: JSON.stringify(body),
      signal: req.signal,
    });
    await ensureOk(res, config.name);
    if (!res.body) throw new Error('empty response body');

    let text = '';
    let stopReason = 'STOP';
    const toolCalls: ToolCall[] = [];
    const rawParts: any[] = [];
    let usage = { inputTokens: 0, outputTokens: 0 };
    for await (const data of readSSE(res.body, req.signal)) {
      let j: any;
      try {
        j = JSON.parse(data);
      } catch {
        continue;
      }
      if (j.error) throw new Error(`${config.name}: ${j.error.message}`);
      if (j.usageMetadata) {
        usage = { inputTokens: j.usageMetadata.promptTokenCount ?? 0, outputTokens: (j.usageMetadata.candidatesTokenCount ?? 0) + (j.usageMetadata.thoughtsTokenCount ?? 0) };
      }
      const cand = j.candidates?.[0];
      if (!cand) continue;
      if (cand.finishReason) stopReason = cand.finishReason;
      for (const part of cand.content?.parts ?? []) {
        rawParts.push(part);
        if (part.thought) continue;
        if (typeof part.text === 'string') {
          text += part.text;
          yield { type: 'text', delta: part.text };
        }
        if (part.functionCall) {
          const call = { id: `gem_${toolCalls.length}_${Date.now()}`, name: part.functionCall.name, args: part.functionCall.args ?? {} };
          toolCalls.push(call);
          yield { type: 'tool_call', call };
        }
      }
    }
    yield { type: 'usage', usage };
    yield {
      type: 'done',
      stopReason: toolCalls.length ? 'tool_use' : stopReason,
      message: { role: 'assistant', content: text, ...(toolCalls.length ? { toolCalls } : {}), raw: { dialect: 'gemini', content: rawParts } },
    };
  },

  async listModels({ config, apiKey }): Promise<ModelInfo[]> {
    const res = await reach(config.name, `${config.baseUrl.replace(/\/$/, '')}/models?pageSize=200`, {
      headers: { ...(apiKey ? { 'x-goog-api-key': apiKey } : {}) },
    });
    await ensureOk(res, config.name);
    const j: any = await res.json();
    return (j.models ?? [])
      .filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m: any) => ({ id: String(m.name).replace(/^models\//, ''), name: m.displayName, contextWindow: m.inputTokenLimit }));
  },
};
