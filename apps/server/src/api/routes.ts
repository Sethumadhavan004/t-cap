import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { type Me, T_CAP_VERSION } from '@t-cap/shared';
import type { Platform } from '../core/platform.js';
import { HttpError } from '../lib/util.js';
import { openSSE } from './sse.js';

/** What belongs to no screen: is T-Cap alive, what just changed, and the program the tools start. */
const SINCE = new Date().toISOString();

export function registerRoutes(app: FastifyInstance, p: Platform, stop: () => void) {
  /** Does it work? That means it can save, not only that it answers. */
  app.get('/api/health', async (_req, reply) => {
    const why = p.store.cannotSave();
    if (why) reply.status(503);
    return { ok: !why, ...(why ? { why: 'T-Cap can’t save. What it prints in its terminal says why.' } : {}), name: 't-cap', version: T_CAP_VERSION, since: SINCE };
  });

  /** `npm stop`: closes T-Cap properly, which ending its process on Windows would not. */
  app.post('/api/stop', async () => {
    setTimeout(stop, 100); // after this answer
    return { ok: true };
  });

  /** The client inside the tools asks this to see whether it reaches T-Cap. Older ones read `mode`. */
  app.get('/api/me', async (): Promise<Me> => ({ mode: 'community' }));

  app.get('/api/providers/presets', async () => p.catalog.presets());

  /** Says that something changed, so an open page can ask again. Never what: that would be notes and rules. */
  app.get('/api/events/stream', async (req, reply) => {
    const sse = openSSE(req, reply);
    sse.send({ type: 'hello', position: p.store.position });
    sse.onClose(p.store.subscribe((e) => sse.send({ position: e.position, stream: e.stream, type: e.type, time: e.time })));
  });

  /** The client as one file: `node t-cap-sync.mjs connect` on a computer that isn't this one. */
  const here = path.dirname(fileURLToPath(import.meta.url));
  app.get('/downloads/t-cap-sync.mjs', async (_req, reply) => {
    const file = [path.join(here, 't-cap-sync.mjs'), path.resolve(here, '../../dist/t-cap-sync.mjs')].find((f) => fs.existsSync(f));
    if (!file) throw new HttpError(404, 'The client is not built yet: run `npm run build`.');
    reply.header('content-type', 'text/javascript; charset=utf-8').header('content-disposition', 'attachment; filename="t-cap-sync.mjs"');
    return fs.readFileSync(file, 'utf8');
  });
}
