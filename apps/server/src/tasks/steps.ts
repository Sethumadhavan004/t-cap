/**
 * Where a chat stands: what was said last, whose turn it is, and its checkpoints.
 *
 * Few chats keep a list of steps of their own, so a checkpoint is usually something you asked for,
 * ticked when it was answered. When the tool does keep a list, and it is about what you asked last,
 * that list is better and is used instead. No model is asked: this is read, not written.
 *
 * The names of the lists were read off the real programs in December 2026: TodoWrite, and TaskCreate with TaskUpdate
 * (Claude Code), update_plan (Codex), todowrite (OpenCode), and task.md (Antigravity's app).
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ChatEnd, Checkpoint, Checkpoints } from '@t-cap/shared';
import type { Item } from './chats.js';

export type PlanStep = Pick<Checkpoint, 'text' | 'state'>;

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

/** What was written, without the signs around it, in one line. */
export function plain(s: string): string {
  return s
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/<\/?[a-zA-Z][^<>]*>/g, ' ')
    .replace(/\[(?:image|pasted text)[^\]]*\]/gi, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const paragraphs = (s: string) => s.split(/\n\s*\n/).map(plain).filter(Boolean);
const asks = (s: string | undefined) => !!s && /\?[)\]"'”’*_.\s]*$/.test(s);

/** An answer in a line or two. Its question when it ends in one, else how it begins: that is where the outcome is. */
export function gist(text: string | undefined): string | undefined {
  const all = paragraphs(text ?? '');
  const last = all.at(-1);
  if (!last) return undefined;
  if (!asks(last)) return clip(all[0], 260);
  // The question can stand at the end of a long paragraph.
  const q = last.length > 260 ? (/[^.!?]*\?[^?]*$/.exec(last)?.[0].trim() ?? last) : last;
  return clip(q, 260);
}

/** `open`: something came after the last thing it said. `asks`: it put a question in a form of its own. */
export function standing(text: string | undefined, o: { limit?: boolean; open?: boolean; asks?: boolean }): { said?: string; end: ChatEnd } {
  const last = paragraphs(text ?? '').at(-1);
  return { said: gist(text), end: o.limit ? 'limit' : o.asks ? 'question' : o.open ? 'cut' : asks(last) ? 'question' : 'answered' };
}

// ───────────── the tool's own list ─────────────

const PLANS = /^(?:todowrite|taskcreate|taskupdate|update_plan)$/i;
export const isPlan = (name: string) => PLANS.test(name);

const stateOf = (v: unknown): PlanStep['state'] => (v === 'completed' || v === 'cancelled' ? 'done' : v === 'in_progress' ? 'now' : 'open');
const word = (...v: unknown[]) => plain(String(v.find((x) => typeof x === 'string' && x.trim()) ?? ''));

/** The list as it was after these calls, or null when there is none. */
export function planSteps(calls: { name: string; input: Record<string, any>; output?: string }[]): PlanStep[] | null {
  let whole: PlanStep[] | null = null;
  /** Claude Code's newer way: one call makes a step, another changes it, by number. */
  const made = new Map<string, PlanStep>();
  for (const c of calls) {
    const list = [c.input.todos, c.input.plan].find(Array.isArray) as Record<string, any>[] | undefined;
    if (list) whole = list.map((x) => ({ text: word(x?.content, x?.step), state: stateOf(x?.status) })).filter((x) => x.text);
    else if (/^taskcreate$/i.test(c.name)) made.set(/#(\d+)/.exec(c.output ?? '')?.[1] ?? String(made.size + 1), { text: word(c.input.subject, c.input.description), state: 'open' });
    else if (/^taskupdate$/i.test(c.name)) {
      const id = String(c.input.taskId ?? '');
      const had = made.get(id);
      if (c.input.status === 'deleted') made.delete(id);
      else if (had) made.set(id, { text: word(c.input.subject, had.text), state: c.input.status ? stateOf(c.input.status) : had.state });
    }
  }
  const steps = made.size ? [...made.values()].filter((x) => x.text) : whole;
  return steps?.length ? steps : null;
}

/** Antigravity's app writes its list as a file: "- [x] done", "- [/] on it", "- [ ] to do". */
function planText(text: string): PlanStep[] {
  return [...text.matchAll(/^\s*[-*]\s*(?:`?\[([ xX/~-])\]`?)\s*(.+)$/gm)].map((m) => ({ text: plain(m[2].replace(/<!--.*?-->/g, '')), state: (/x/i.test(m[1]) ? 'done' : m[1] === ' ' ? 'open' : 'now') as PlanStep['state'] })).filter((x) => x.text);
}
export function planFile(dir: string): PlanStep[] | null {
  try {
    return planText(fs.readFileSync(path.join(dir, 'task.md'), 'utf8'));
  } catch {
    return null;
  }
}

// ───────────── checkpoints ─────────────

/** "Yes", "go on": it belongs to the step before it, and is no step of its own. */
const NOD = /^(?:(?:yes|yep|yeah|y|ok|okay|sure|please|continue|go|on|ahead|proceed|do|it|that|and|thanks|thank you|great|perfect|good|nice|try again|retry)[\s,.!]*)+$/i;
const KEEP = 30;

export function checkpoints(items: Item[], end: ChatEnd | undefined): Checkpoints {
  const asked: { text: string; files: Map<string, string>; answered: boolean }[] = [];
  const calls: { name: string; input: Record<string, any>; output?: string }[] = [];
  /** How many questions there were when the list was last touched. */
  let touched = -1;
  let file: PlanStep[] | null = null;
  for (const x of items) {
    if (x.kind === 'asked') {
      const text = x.text.startsWith('! ') ? '' : plain(x.text);
      if (!text && !x.pictures?.length) continue;
      if (asked.length && text.length < 40 && NOD.test(text)) asked.at(-1)!.answered = false;
      else asked.push({ text: clip(text || 'A picture', 140), files: new Map(), answered: false });
      continue;
    }
    const now = asked.at(-1);
    if (x.kind === 'said' && now) now.answered = true;
    if (x.kind !== 'did') continue;
    if (x.file && !x.failed) now?.files.set(path.normalize(x.file).toLowerCase(), path.basename(x.file));
    if (x.plan) {
      calls.push({ name: x.name, input: x.plan, output: x.output });
      touched = asked.length;
    }
    if (x.name === 'its own note' && x.input === 'task.md') file = planText(x.output ?? '');
  }
  const own = file && file.length > 1 ? file : planSteps(calls);
  // A list from long ago says nothing about what is going on now.
  const steps: Checkpoint[] = own && own.length > 1 && (own === file || asked.length - touched < 2) ? own : asked.map((a, i) => ({ text: a.text, state: i < asked.length - 1 || (a.answered && end !== 'cut' && end !== 'limit' && end !== 'question') ? ('done' as const) : ('now' as const), ...(a.files.size ? { files: a.files.size } : {}), ...(a.files.size && i === asked.length - 1 ? { names: [...a.files.values()].slice(0, 8) } : {}) }));
  return { steps: steps.slice(-KEEP), earlier: Math.max(0, steps.length - KEEP), own: steps === own };
}
