import type { ServerResponse } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ProviderConfig } from '@t-cap/shared';

/**
 * Claude Code asking for one of Anthropic's own models: the request goes on as it came, and only the
 * key is put in. Nothing is lost on the way that a translation would lose: thinking, and the cache
 * that makes long chats cheap.
 */
const BACK = /^(retry-after|request-id|x-request-id|(anthropic|x)-ratelimit-.+)$/i;

export interface Target {
  config: ProviderConfig;
  modelId: string;
  apiKey?: string;
}

/** Send it on. False when this company doesn't speak Anthropic's language, so it has to be translated. */
export async function passThrough(t: Target, req: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  if (t.config.dialect !== 'anthropic') return false;
  // Sign-in betas belong to the caller's own account, not to this key.
  const betas = String(req.headers['anthropic-beta'] ?? '').split(',').map((b) => b.trim()).filter((b) => b && !b.startsWith('oauth-'));
  const ctrl = new AbortController();
  reply.raw.on('close', () => ctrl.abort());
  let res: Response;
  try {
    res = await fetch(`${t.config.baseUrl.replace(/\/$/, '')}/v1/messages${/[?&]beta=true/.test(req.url) ? '?beta=true' : ''}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(t.apiKey ? { 'x-api-key': t.apiKey } : {}),
        'anthropic-version': String(req.headers['anthropic-version'] ?? '2023-06-01'),
        ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}),
        ...t.config.headers,
      },
      body: JSON.stringify({ ...(req.body as object), model: t.modelId }),
      signal: ctrl.signal,
      redirect: 'error', // the key goes to this address and no other
    });
  } catch {
    if (!ctrl.signal.aborted) void reply.status(502).send({ type: 'error', error: { type: 'api_error', message: `Can’t reach ${t.config.name}` } });
    return true;
  }
  const headers: Record<string, string> = { 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-cache, no-transform' };
  res.headers.forEach((v, k) => BACK.test(k) && (headers[k] = v));
  reply.hijack();
  reply.raw.writeHead(res.status, headers);
  try {
    for await (const chunk of (res.body ?? []) as AsyncIterable<Uint8Array>) if (!reply.raw.write(chunk)) await room(reply.raw);
    reply.raw.end();
  } catch {
    reply.raw.destroy(); // cut off on the way: the tool sees that, and tries again
  }
  return true;
}

/** Until a slow reader has caught up, or is gone. */
const room = (res: ServerResponse) =>
  new Promise<void>((done) => {
    if (res.destroyed) return done(); // "close" was before
    const go = () => {
      res.off('drain', go).off('close', go);
      done();
    };
    res.on('drain', go).on('close', go);
  });
