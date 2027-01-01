import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import Fastify from 'fastify';
import type { Platform } from '../core/platform.js';
import { HttpError } from '../lib/util.js';
import { registerMcpEndpoint } from '../mcp/memory-server.js';
import { registerMemoryRoutes } from '../memory/routes.js';
import { ProviderError } from '../providers/types.js';
import { registerTaskRoutes } from '../tasks/routes.js';
import { registerToolboxRoutes } from '../toolbox/routes.js';
import { registerGateway } from './gateway.js';
import { registerRoutes } from './routes.js';
import { corsOrigin, registerSecurity } from './security.js';

declare module 'fastify' {
  interface FastifyInstance {
    tcapRoutes: { method: string; url: string }[];
  }
}

export async function createApp(p: Platform, opts: { logger?: boolean; webDir?: string; /** What `npm stop` asks for. */ stop?: () => void } = {}) {
  const app = Fastify({ logger: opts.logger ? { level: 'info' } : false, bodyLimit: 20 * 1024 * 1024 });
  // Every route, as registered: the permission test walks this list so a new route can't ship
  // without someone deciding who may call it.
  const routes: { method: string; url: string }[] = [];
  app.decorate('tcapRoutes', routes);
  app.addHook('onRoute', (r) => {
    for (const m of [r.method].flat()) if (m !== 'HEAD') routes.push({ method: m, url: r.url });
  });
  await app.register(cors, { origin: corsOrigin(p.publicUrl) });
  registerSecurity(app, { publicUrl: p.publicUrl, gatewayToken: () => p.gatewayToken() });
  app.addHook('onClose', async () => p.close());

  app.setErrorHandler((err: any, req, reply) => {
    const status = err instanceof HttpError ? err.status : err instanceof ProviderError ? (err.status && err.status < 500 ? 400 : 502) : (err.statusCode ?? 500);
    if (status >= 500) req.log.error(err);
    const message = err.message || 'Internal error';
    // Gateway clients expect provider-shaped errors.
    if (req.url.startsWith('/anthropic/')) return reply.status(status).send({ type: 'error', error: { type: 'api_error', message } });
    if (req.url.startsWith('/v1/')) return reply.status(status).send({ error: { message, type: 'invalid_request_error' } });
    // `conflict` lets the page offer to replace what is there, instead of only saying no.
    // `ask` names the providers a key could belong to, so the page can ask which.
    reply.status(status).send({ error: message, ...(err.conflict ? { conflict: err.conflict } : {}), ...(err.ask ? { ask: err.ask } : {}) });
  });

  registerRoutes(app, p, opts.stop ?? (() => void app.close()));
  registerTaskRoutes(app, p);
  registerToolboxRoutes(app, p);
  registerMemoryRoutes(app, p);
  registerMcpEndpoint(app, p);
  registerGateway(app, p);

  // Serve the built web UI (single-page app) when present.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [opts.webDir, path.resolve(here, '../../web/dist'), path.resolve(here, '../../../web/dist'), path.resolve(process.cwd(), 'apps/web/dist')].filter(Boolean) as string[];
  const webDir = candidates.find((d) => fs.existsSync(path.join(d, 'index.html')));
  if (webDir) {
    // wildcard: files are looked up on each request, so rebuilding the UI never needs a server restart.
    await app.register(fastifyStatic, { root: webDir, wildcard: true });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/v1/') && !req.url.startsWith('/anthropic/')) return reply.sendFile('index.html');
      reply.status(404).send({ error: `Not found: ${req.method} ${req.url}` });
    });
  } else {
    app.get('/', async () => ({ name: 'T-Cap', ui: 'The page isn’t built yet: run `npm run build`, or `npm run dev` (page on :5173).' }));
  }
  return app;
}
