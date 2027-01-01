import type { ChatMessage, ModelInfo, ProviderConfig, ToolCall, ToolDefinition, Usage } from '@t-cap/shared';

/** What the runtime asks of any model. Dialect differences stay inside the adapters. */
export interface ChatRequest {
  model: string;
  system?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}

/** The single streaming vocabulary every provider is translated into. */
export type ChatChunk =
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; call: ToolCall }
  | { type: 'usage'; usage: Usage }
  /** Always last. `message` is the fully assembled assistant turn (incl. provider-native `raw`). */
  | { type: 'done'; stopReason: string; message: ChatMessage };

export interface ProviderContext {
  config: ProviderConfig;
  apiKey?: string;
}

export interface ProviderAdapter {
  chat(req: ChatRequest, ctx: ProviderContext): AsyncIterable<ChatChunk>;
  listModels(ctx: ProviderContext): Promise<ModelInfo[]>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

/** Nobody answered: no network, a wrong address, or a program that isn't running. Says nothing about the key. */
export class Unreachable extends ProviderError {}

/** Turns "fetch failed" into who didn't answer, where, and what to look at. Anything else comes back as it was. */
export function unreachable(provider: string, address: string, err: unknown): unknown {
  const e = err as { name?: string; message?: string; cause?: any };
  if (e?.name === 'AbortError' || e?.name === 'TimeoutError') return err; // we stopped it ourselves
  let host = address;
  let local = false;
  try {
    const url = new URL(address);
    host = url.host;
    local = /^(localhost|127\.|\[::1\])/.test(url.hostname);
  } catch {
    return new Unreachable(`The address of ${provider} isn’t one: “${address}”. Remove that place under Your tools, and add it again.`);
  }
  // The reason sits one or two causes deep, depending on who made the call.
  let why = e?.cause;
  for (let i = 0; i < 3 && why && !why.code; i++) why = why.cause ?? why.errors?.[0];
  return new Unreachable(`${provider} can’t be reached at ${host}${why?.code ? ` (${why.code})` : ''}. ${local ? 'Is it running?' : 'Check the connection of the computer T-Cap runs on.'}`);
}

/** `fetch` for adapters. */
export const reach = (provider: string, url: string, init: RequestInit) =>
  fetch(url, init).catch((e) => {
    throw unreachable(provider, url, e);
  });

/** Helper for adapters: throw a readable error for non-2xx HTTP responses. */
export async function ensureOk(res: Response, provider: string) {
  if (res.ok) return;
  let detail = '';
  try {
    detail = await res.text();
    const j = JSON.parse(detail);
    detail = j.error?.message ?? j.message ?? detail;
  } catch {
    /* keep text */
  }
  const hint =
    res.status === 401 || res.status === 403
      ? ' — check its key under Your tools'
      : res.status === 404
        ? ' — check the model id / base URL'
        : res.status === 429
          ? ' — rate limited by the provider'
          : '';
  throw new ProviderError(`${provider} returned ${res.status}: ${String(detail).slice(0, 400)}${hint}`, res.status);
}
