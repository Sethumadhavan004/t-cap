import type { FastifyInstance } from 'fastify';
import type { Memory, MemoryCandidate } from '@t-cap/shared';
import { MEMORY_TYPES } from '@t-cap/shared';
import type { Platform } from '../core/platform.js';
import { HttpError } from '../lib/util.js';
import { claudeConfigDirs, discoverClaudeMemory, planImport, sha256 } from './claude-code.js';
import { scrubSecrets } from './scrub.js';
import { latestHandoffs, saveStopped } from './handoffs.js';
import { searchMemory } from './search.js';

const MAX_IMPORT = 1000;
const MAX_BODY = 256 * 1024;

/** Memory: notes that every tool can look up, and add to. */
export function registerMemoryRoutes(app: FastifyInstance, p: Platform) {
  const c = p.catalog;
  const all = () => c.list('Memory');
  const fits = (b: Partial<Memory>) => {
    if (typeof b.body === 'string' && b.body.length > MAX_BODY) throw new HttpError(413, 'That note is too long (256 KB at most).');
    return b;
  };
  const idOf = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get('/api/memory', async () => all().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));

  app.get('/api/memory/search', async (req) => {
    const q = req.query as { q?: string; project?: string; limit?: string };
    return searchMemory(all(), q.q ?? '', { project: q.project || undefined, limit: Number(q.limit) || undefined });
  });

  /** "Where you stopped": the newest handoff per project, newest first (`?project=` for one). */
  app.get('/api/memory/handoffs', async (req) => latestHandoffs(all(), (req.query as { project?: string }).project || undefined));

  /** Where a tool's chat stopped, from the small program the tool starts when an answer ends. */
  app.post('/api/memory/stopped', async (req) => ({ id: saveStopped(c, (req.body ?? {}) as object).id }));

  app.get('/api/memory/:id', async (req) => c.must('Memory', idOf(req)));

  app.post('/api/memory', async (req) => {
    const b = fits((req.body ?? {}) as Partial<Memory>);
    return c.createMemory({ title: String(b.title ?? ''), description: b.description, body: b.body, type: b.type, project: b.project, source: { harness: 't-cap' } });
  });

  app.patch('/api/memory/:id', async (req) => {
    // Where a note came from is history, not something to edit.
    const { source: _s, id: _i, ...patch } = fits((req.body ?? {}) as Partial<Memory>);
    return c.updateMemory(idOf(req), patch);
  });

  app.delete('/api/memory/:id', async (req) => {
    c.delete('Memory', idOf(req));
    return { ok: true };
  });

  /** What importing Claude Code's memory from this computer would do. */
  app.get('/api/memory/import/claude-code', async () => {
    const dirs = claudeConfigDirs();
    return { dirs, candidates: planImport(discoverClaudeMemory(dirs), all()) };
  });

  /**
   * Import notes. Either `{ from: 'claude-code', paths }` (re-read from this computer's disk, only
   * files discovery found) or `{ notes }` (read by the client on another one). Re-importing:
   * unchanged files are skipped, changed ones update the note unless it was edited here, in which
   * case both are kept.
   */
  app.post('/api/memory/import', async (req) => {
    const b = (req.body ?? {}) as { from?: string; paths?: string[]; notes?: MemoryCandidate[] };
    let cands: MemoryCandidate[];
    if (b.from === 'claude-code') {
      const found = discoverClaudeMemory(claudeConfigDirs());
      const want = Array.isArray(b.paths) ? new Set(b.paths.map((x) => String(x).toLowerCase())) : undefined;
      cands = want ? found.filter((x) => x.source.path && want.has(x.source.path.toLowerCase())) : found;
    } else if (Array.isArray(b.notes)) {
      if (b.notes.length > MAX_IMPORT) throw new HttpError(413, `At most ${MAX_IMPORT} notes per import.`);
      cands = b.notes.map(cleanCandidate);
    } else {
      throw new HttpError(400, 'Send { from: "claude-code" } or { notes: [...] }');
    }
    const planned = planImport(cands, all());
    const primary = (path: string) => {
      const same = all().filter((m) => m.source.path?.toLowerCase() === path.toLowerCase());
      return same.find((m) => !m.source.conflictCopy) ?? same[0];
    };
    const result = { created: 0, updated: 0, unchanged: 0, conflicts: 0, scrubbed: 0 };
    const importedAt = new Date().toISOString();
    for (const x of planned) {
      result.scrubbed += x.scrubbed ?? 0;
      const source = { ...x.source, importedAt };
      const fields = { title: x.title, description: x.description, body: x.body, type: x.type, project: x.project };
      if (x.action === 'unchanged') {
        result.unchanged++;
      } else if (x.action === 'update') {
        c.updateMemory(primary(x.source.path!).id, { ...fields, source });
        result.updated++;
      } else if (x.action === 'conflict') {
        // Edited here and changed on disk: keep both, the newer file version as its own note.
        c.createMemory({ ...fields, title: `${x.title} (newer file version)`, source: { ...source, conflictCopy: true } });
        result.conflicts++;
      } else {
        c.createMemory({ ...fields, source });
        result.created++;
      }
    }
    return result;
  });
}

/** Notes from a client: keep known fields, recompute hashes we rely on, scrub again in the catalog. */
function cleanCandidate(n: MemoryCandidate): MemoryCandidate {
  const raw = String(n?.body ?? '');
  if (raw.length > MAX_BODY) throw new HttpError(413, 'A note is too long (256 KB at most).');
  // Scrub here as well as in the catalog, so the hash we keep is of the text actually stored.
  const { text: body, removed } = scrubSecrets(raw);
  const title = String(n?.title ?? '').trim();
  if (!title) throw new HttpError(400, 'Every note needs a title.');
  const src = n?.source ?? ({} as MemoryCandidate['source']);
  return {
    title,
    description: String(n?.description ?? ''),
    body,
    type: MEMORY_TYPES.includes(n?.type) ? n.type : 'note',
    ...(n?.project ? { project: String(n.project) } : {}),
    source: {
      harness: String(src.harness || 'unknown').slice(0, 40),
      ...(src.path ? { path: String(src.path).slice(0, 1000) } : {}),
      fileHash: typeof src.fileHash === 'string' ? src.fileHash.slice(0, 128) : sha256(raw),
      importedHash: sha256(body),
    },
    ...(removed ? { scrubbed: removed } : {}),
  };
}
