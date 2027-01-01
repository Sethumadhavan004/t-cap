import { OPEN_IN, type OpenIn } from '@t-cap/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Platform } from '../core/platform.js';
import { HttpError } from '../lib/util.js';

/** The Tasks page's API. Everything here is about the computer T-Cap runs on (tasks.ts). */
export function registerTaskRoutes(app: FastifyInstance, p: Platform) {
  const t = p.tasks;
  const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const id = (v: unknown) => {
    if (typeof v !== 'string' || !v) throw new HttpError(400, 'Say which chat.');
    return v;
  };

  const where = (req: FastifyRequest): OpenIn | undefined => {
    const v = body(req).in;
    if (v !== undefined && !OPEN_IN.includes(v as OpenIn)) throw new HttpError(400, 'A chat opens in a terminal, in VS Code or in its app.');
    return v as OpenIn | undefined;
  };

  app.get('/api/tasks', async () => t.view());
  app.post('/api/tasks/resume', async (req) => t.resume(id(body(req).id), where(req)));
  app.post('/api/tasks/start', async (req) => t.start(body(req), where(req)));
  /** What a move would mean, before anything happens. */
  app.get('/api/tasks/look', async (req) => {
    const q = req.query as Record<string, unknown>;
    return t.look(id(q.id), id(q.to));
  });
  app.post('/api/tasks/move', async (req) => t.move(body(req), where(req)));
  /** What was asked and done in a chat, step by step. */
  app.get('/api/tasks/steps', async (req) => t.steps(id((req.query as Record<string, unknown>).id)));
  app.post('/api/tasks/done', async (req) => {
    const b = body(req);
    t.setDone(id(b.id), b.done !== false);
    return { ok: true };
  });

  /** May your tools read each other's chats? */
  app.post('/api/tasks/share', async (req) => {
    t.setShare(body(req).on === true);
    return { ok: true };
  });

  app.post('/api/tasks/places', async (req) => t.addPlace(body(req)));
  app.patch('/api/tasks/places/:id', async (req) => {
    await t.setPlace((req.params as { id: string }).id, body(req));
    return { ok: true };
  });
  app.delete('/api/tasks/places/:id', async (req) => {
    t.removePlace((req.params as { id: string }).id);
    return { ok: true };
  });

  // The terminal has no sign-in: the ticket is one, for one use (open-task.ts).
  app.post('/api/tasks/ticket', async (req) => t.redeem(body(req).ticket));
}
