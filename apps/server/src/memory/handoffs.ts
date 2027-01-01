/**
 * Session handoffs ("where I stopped"), in one place. A tool saves one at the end of a session
 * (`remember` with `handoff: true`); each is kept as its own note, so the history is readable.
 * What people see is the newest handoff per project.
 */
import type { Memory, MemorySource } from '@t-cap/shared';
import type { Catalog } from '../core/catalog.js';
import { HttpError } from '../lib/util.js';
import { sha256 } from './claude-code.js';
import { scrubSecrets } from './scrub.js';
import type { Stopped } from './stopped.js';

/**
 * One project however a tool names it: "T-Cap", " t-cap ", "t-cap/" and "D:\projects\t-cap" are
 * the same folder. Tools are asked for the folder name, but some send the whole path, and Windows
 * folder names ignore case. Notes keep the name as written; only comparisons use this.
 */
export function projectKey(project: string): string {
  const parts = project.trim().split(/[\\/]+/).filter(Boolean);
  return (parts[parts.length - 1] ?? '').toLowerCase();
}

/** Same project? (Either side may be any spelling `projectKey` accepts.) */
export const sameProject = (a: string | undefined, b: string | undefined) => a !== undefined && b !== undefined && projectKey(a) === projectKey(b);

/**
 * When you stopped: the time the handoff was saved. One
 * that T-Cap saves by itself is written again after each answer, so it says when the last one was.
 */
export const stoppedAt = (m: Pick<Memory, 'createdAt'> & { source?: Pick<MemorySource, 'stoppedAt'> }) => m.source?.stoppedAt ?? m.createdAt;

/**
 * Newest handoff first. A handoff is as new as when it was saved: touching an older one later must
 * not make it "where you stopped" again. The last edit only breaks ties.
 */
type Dated = Pick<Memory, 'id' | 'createdAt' | 'updatedAt'> & { source?: Pick<MemorySource, 'stoppedAt'> };
export const newestFirst = (a: Dated, b: Dated) =>
  stoppedAt(b).localeCompare(stoppedAt(a)) || b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);

/** "Where you stopped", per project: the newest handoff of each (or of one), newest first. */
export function latestHandoffs(notes: Memory[], project?: string): Memory[] {
  const best = new Map<string, Memory>();
  for (const m of notes) {
    if (!m.handoff || !m.project || (project !== undefined && !sameProject(m.project, project))) continue;
    const k = projectKey(m.project);
    const cur = best.get(k);
    if (!cur || newestFirst(m, cur) < 0) best.set(k, m);
  }
  return [...best.values()].sort(newestFirst);
}

/**
 * A handoff a tool's chat left by itself (memory/stopped.ts). A chat has one such note, and it is
 * written again as the chat goes on. Once the person changes a word of it, it is theirs: it stays
 * as it is, and what comes after goes into a new one.
 */
export function saveStopped(c: Catalog, input: Partial<Stopped>): Memory {
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const [tool, session, project, body] = [text(input.tool, 40), text(input.session, 200), text(input.project, 200), text(input.body, 20_000)];
  if (!tool || !session || !project || !body) throw new HttpError(400, 'Send tool, session, project and body.');
  const now = new Date().toISOString();
  const said = new Date(text(input.at, 40)).getTime();
  const at = Number.isNaN(said) || said > Date.now() ? now : new Date(said).toISOString();
  const fields = {
    title: scrubSecrets(text(input.title, 200) || `Where I stopped in ${project}`).text,
    description: text(input.description, 500),
    body: scrubSecrets(body).text,
    type: 'project' as const,
    project,
  };
  const print = (m: Pick<Memory, 'title' | 'body'>) => sha256(`${m.title}\n${m.body}`);
  const source: MemorySource = { harness: tool, session, stoppedAt: at, importedHash: print(fields) };
  const had = c.list('Memory').filter((m) => m.handoff && m.source.session === session && m.source.harness === tool).sort(newestFirst)[0];
  // One that waited can arrive after a newer one.
  if (had && stoppedAt(had) >= at) return had;
  if (had && print(had) === had.source.importedHash) return c.updateMemory(had.id, { ...fields, source });
  return c.createMemory({ ...fields, handoff: true, source });
}
