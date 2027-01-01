import type { FastifyReply, FastifyRequest } from 'fastify';

/**
 * Server-Sent Events: a long-lived HTTP response where the server writes `data: …\n\n` frames.
 * Simpler than WebSockets for one-way streams (token deltas, live events) and it works through
 * most proxies. We hijack the reply so Fastify doesn't try to serialise a body.
 */
export function openSSE(req: FastifyRequest, reply: FastifyReply) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
    ...(req.headers.origin ? { 'access-control-allow-origin': req.headers.origin, vary: 'Origin' } : {}),
  });
  let closed = false;
  const onClose: (() => void)[] = [];
  // NB: listen on the *response*. The request's 'close' fires once its body has been read,
  // which would cancel every run immediately; the response closes when the client goes away.
  res.on('close', () => {
    closed = true;
    onClose.forEach((f) => f());
  });
  const ping = setInterval(() => !closed && res.write(': ping\n\n'), 15000);
  onClose.push(() => clearInterval(ping));
  const end = () => {
    closed = true;
    clearInterval(ping);
    if (!res.writableEnded) res.end();
  };
  return {
    send(data: unknown, event?: string) {
      if (closed) return;
      res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`);
    },
    raw(text: string) {
      if (!closed) res.write(text);
    },
    end,
    onClose(fn: () => void) {
      onClose.push(fn);
    },
    get closed() {
      return closed;
    },
  };
}
export type SSE = ReturnType<typeof openSSE>;
