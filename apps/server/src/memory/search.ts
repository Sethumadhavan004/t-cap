import type { Memory, MemoryHit } from '@t-cap/shared';
import { latestHandoffs, sameProject } from './handoffs.js';

/**
 * Keyword search over notes. No embeddings, no index to build or configure: for the hundreds of
 * notes one person keeps, scoring every note on each query takes well under a
 * millisecond each, and the results are explainable ("it matched these words").
 *
 * Score per query word: in the title 6, in the description 3, in the body 1 (+1 per extra
 * occurrence, up to 3). A note that matches every word gets a bonus, so "pricing decision" ranks
 * a note with both words above one that says "pricing" ten times. Ties go to the newer note.
 */
const STOP = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'do', 'for', 'from', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'we', 'what', 'when', 'where', 'which', 'who', 'why', 'with', 'you', 'our', 'about']);

export function terms(q: string): string[] {
  return [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}_-]+/u).filter((w) => w.length > 1 && !STOP.has(w)))];
}

function count(hay: string, needle: string) {
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1 && n < 4; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

/**
 * With a project, where you stopped in it comes first whatever the words, so a tool picking up the
 * work sees that before anything else.
 */
export function searchMemory(notes: Memory[], query: string, opts: { project?: string; limit?: number } = {}): MemoryHit[] {
  const words = terms(query);
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50);
  const inProject = (m: Memory) => !opts.project || !m.project || sameProject(m.project, opts.project);
  const scored = notes.filter(inProject).map((m) => {
    if (!words.length) return { m, score: 0 };
    const title = m.title.toLowerCase();
    const desc = m.description.toLowerCase();
    const body = m.body.toLowerCase();
    let score = 0;
    let matched = 0;
    for (const w of words) {
      const s = (title.includes(w) ? 6 : 0) + (desc.includes(w) ? 3 : 0) + Math.min(count(body, w), 3);
      if (s) matched++;
      score += s;
    }
    if (matched === words.length && words.length > 1) score += 4 * words.length;
    // A note scoped to the project asked about beats a note that applies everywhere.
    if (score && opts.project && sameProject(m.project, opts.project)) score += 1;
    return { m, score };
  });
  let ranked = scored.filter((x) => !words.length || x.score > 0).sort((a, b) => b.score - a.score || b.m.updatedAt.localeCompare(a.m.updatedAt));
  const lead = opts.project ? latestHandoffs(notes, opts.project)[0] : undefined;
  if (lead) ranked = [ranked.find((x) => x.m.id === lead.id) ?? { m: lead, score: 0 }, ...ranked.filter((x) => x.m.id !== lead.id)];
  return ranked.slice(0, limit).map(({ m, score }) => ({
    id: m.id,
    title: m.title,
    description: m.description,
    type: m.type,
    project: m.project,
    // Where you stopped is read from the top, whatever the words were.
    snippet: m === lead ? snippet(m, [], 500) : snippet(m, words),
    score,
    updatedAt: m.updatedAt,
    ...(m.handoff ? { handoff: true } : {}),
  }));
}

/** ~200 characters of the body around the first matching word, or its start. */
function snippet(m: Memory, words: string[], length = 200) {
  const body = m.body.replace(/^---[\s\S]*?---\s*/, '').replace(/\s+/g, ' ').trim();
  const lower = body.toLowerCase();
  const at = words.map((w) => lower.indexOf(w)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - 60);
  const s = body.slice(start, start + length);
  return (start > 0 ? '…' : '') + s + (start + length < body.length ? '…' : '');
}
