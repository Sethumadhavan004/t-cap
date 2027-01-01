/**
 * Where you stopped, saved by itself.
 *
 * Some tools start a program when an answer ends. T-Cap has them start its own small client
 * (`t-cap-sync.mjs stopped`), which reads the chat on this computer and saves what a handoff needs:
 * what was asked last, what came back, which files changed, and why it ended. No AI is involved, so
 * it also works when the tool has just run into its limit. Each chat has one such note, written
 * again after every answer. When T-Cap isn't running, the note waits on this computer.
 *
 * Antigravity, checked on 23 December 2026 with `agy` 1.6.3 (antigravity.google/docs/hooks): the
 * same hook runs in its app. What a transcript looks like isn't documented, and an older app may
 * not write one, so everything here is read with care, and without it there is still the question
 * and the task list.
 *
 * Runs on people's own computers, inside the standalone client, so it only uses Node.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { scrubSecrets } from './scrub.js';

/** What goes to T-Cap: a note about one chat. */
export interface Stopped {
  /** The tool: 'antigravity'. */
  tool: string;
  /** The tool's own id of the chat. */
  session: string;
  project: string;
  title: string;
  description: string;
  body: string;
  /** When the answer ended. */
  at: string;
}

const NAMES: Record<string, string> = { antigravity: 'Antigravity' };
/** Ends of an answer that weren't the end of the work. The others are ordinary, or the person's own doing. */
const CUT: Record<string, string> = {
  ERROR: 'It ended with an error',
  MAX_INVOCATIONS: 'It reached the most steps it takes for one answer',
  MAX_FORCED_INVOCATIONS: 'It reached the most steps it takes for one answer',
  MAX_TOKEN_BUDGET_EXCEEDED: 'It used up what it may use for one answer',
};
const WRITES = /^(?:edit|write|create|replace|multi_replace|delete|move|rename|patch|apply)/i;
const PATHS = ['Path', 'TargetFile', 'AbsolutePath', 'FilePath'];
const HEAD = 256 * 1024;
const TAIL = 8 * 1024 * 1024;

interface Step {
  source?: string;
  type?: string;
  status?: string;
  content?: string;
  tool_calls?: { name?: string; args?: Record<string, unknown> }[];
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const line = (s: string) => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S{0,40}$/, '')} …`);

/** The lines of a chat. Of a very long one: how it began, and the end. */
function stepsOf(file: string): Step[] | null {
  let text: string;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(fd);
      const part = (at: number, length: number) => {
        const b = Buffer.alloc(length);
        return b.toString('utf8', 0, fs.readSync(fd, b, 0, length, at));
      };
      text = size <= HEAD + TAIL ? part(0, size) : `${part(0, HEAD)}\n${part(size - TAIL, TAIL)}`;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  return text.split('\n').flatMap((l) => {
    try {
      const s = JSON.parse(l);
      return s && typeof s === 'object' ? [s as Step] : [];
    } catch {
      return []; // half a line, or something newer than this
    }
  });
}

/** What the person typed, without what the tool puts around it. */
function typed(content: string): string {
  const m = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(content);
  return (m ? m[1] : content.replace(/<([A-Z][A-Z_]+)>[\s\S]*?<\/\1>/g, '')).trim();
}

/** Some versions write each argument as JSON inside the JSON. */
function plain(v: unknown): unknown {
  if (typeof v !== 'string' || !/^\s*["{[]/.test(v)) return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/** A handoff the tool saved itself, with T-Cap's `remember`. */
function handoffIn(call: { name?: string; args?: Record<string, unknown> }): string | null {
  const a = call.args ?? {};
  const inner = call.name === 'call_mcp_tool' ? (plain(a.ToolName) === 'remember' ? plain(a.Arguments) : null) : /remember$/.test(call.name ?? '') ? a : null;
  const o = inner as { handoff?: unknown; title?: unknown; body?: unknown } | null;
  return o && plain(o.handoff) === true ? [str(plain(o.title)), str(plain(o.body))].filter(Boolean).join('\n\n') : null;
}

/**
 * The note about a chat, or null when there is nothing worth one: a chat outside a project, a
 * subagent, a question or two that changed nothing, or a chat whose last word was a handoff the
 * tool wrote itself. That one says it better.
 */
export function readStopped(tool: string, input: unknown, home: string, now = new Date()): Stopped | null {
  const h = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const session = str(h.conversationId);
  if (!session || (h.rootConversationId && h.rootConversationId !== session)) return null;
  const folders = (Array.isArray(h.workspacePaths) ? h.workspacePaths : []).filter((x): x is string => typeof x === 'string' && !!x);
  if (!folders.length && str(h.cwd)) folders.push(str(h.cwd));

  const steps = str(h.transcriptPath) ? stepsOf(str(h.transcriptPath)) : null;
  const asked: string[] = [];
  const files: string[] = [];
  let answer = '';
  let handoff = '';
  /** Nothing was asked since the tool saved a handoff. */
  let said = false;
  const kept = str(h.artifactDirectoryPath);
  for (const [i, s] of (steps ?? []).entries()) {
    if (s.type === 'USER_INPUT' && s.source !== 'SYSTEM') {
      const t = typed(str(s.content));
      if (!t) continue;
      asked.push(t);
      answer = '';
      said = false;
    } else if (s.type === 'PLANNER_RESPONSE') {
      // It links every file it names, with the whole path. The name is enough.
      if (str(s.content).trim()) answer = str(s.content).replace(/\[([^\]\n]+)\]\(file:\/\/[^)\n]*\)/g, '$1').trim();
      const calls = Array.isArray(s.tool_calls) ? s.tool_calls : [];
      if (!calls.length) continue;
      // What came of each call follows it, in the same order.
      const results = steps!.slice(i + 1, i + 1 + calls.length);
      for (const [n, c] of calls.entries()) {
        if (/^(?:ERROR|CANCELED)$/.test(results[n]?.status ?? '')) continue;
        const own = handoffIn(c);
        if (own !== null) {
          handoff = own;
          said = true;
        }
        if (!WRITES.test(c.name ?? '')) continue;
        const at = PATHS.map((k) => str(plain(c.args?.[k]))).find(Boolean);
        // Its plans and task lists are its own, not the project's.
        if (at && !(kept && inside(kept, at)) && !files.includes(at)) files.push(at);
      }
    }
  }
  if (said) return null;
  const last = asked.at(-1) ?? str(h.lastUserInput).trim();
  if (!last) return null;

  const folder = folders.find((f) => files.some((x) => inside(f, x))) ?? folders[0];
  // Not a project: no folder, a whole disk, or someone's home.
  if (!folder || !path.basename(folder) || path.relative(folder, home) === '') return null;
  const todo = kept ? unfinished(kept) : [];
  const cut = CUT[str(h.terminationReason)];
  if (steps && !cut && !files.length && !todo.length && !handoff && asked.length < 3) return null;

  const name = NAMES[tool] ?? tool;
  const project = path.basename(folder);
  const where = (f: string) => (inside(folder, f) ? path.relative(folder, f) : inside(home, f) ? `~/${path.relative(home, f)}` : f).replace(/\\/g, '/');
  const list = (items: string[], max: number) => [...items.slice(-max).map((x) => `- ${x}`), ...(items.length > max ? [`- and ${items.length - max} more`] : [])].join('\n');
  const before = asked.slice(0, -1);
  const parts = [
    `Last asked: ${clip(line(last), 1000)}`,
    cut ? `${cut}${line(str(h.error)) ? `: ${clip(line(str(h.error)), 300)}` : ''}.`.replace(/\.\.$/, '.') : '',
    answer ? `## What ${name} answered\n${clip(answer, 3000)}` : steps ? `${name} hadn’t answered that yet.` : '',
    files.length ? `## Files changed in this chat\n${list(files.map(where), 25)}` : '',
    todo.length ? `## Still on its task list\n${list(todo.map((x) => clip(x, 200)), 15)}` : '',
    handoff ? `## Handoff saved earlier in this chat\n${clip(handoff, 2500)}` : '',
    before.length ? `## Asked before that\n${list(before.map((x) => clip(line(x), 200)), 6)}` : '',
  ];
  const clean = (s: string) => scrubSecrets(s).text; // before it leaves this computer, or waits on it
  return {
    tool,
    session,
    project,
    title: clean(`Where I stopped in ${project}: ${clip(line(last), 90)}`).slice(0, 200),
    description: `Saved by itself after ${name}’s last answer, in the words of the chat`,
    body: clean(parts.filter(Boolean).join('\n\n')),
    at: now.toISOString(),
  };
}

function inside(dir: string, file: string): boolean {
  const rel = path.relative(dir, file);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Antigravity ticks off a task.md while it works: `[ ]` to do, `[/]` busy with it, `[x]` done. */
function unfinished(dir: string): string[] {
  for (const f of ['task.md', 'artifacts/task.md']) {
    try {
      const at = path.join(dir, f);
      if (fs.statSync(at).size > 256 * 1024) continue;
      return [...fs.readFileSync(at, 'utf8').matchAll(/^\s*[-*] \[[ /]\]\s+(.+)$/gm)].map((m) => line(m[1].replace(/<!--.*?-->/g, ''))).filter(Boolean);
    } catch {
      /* it made none */
    }
  }
  return [];
}

// ───────────── waiting for T-Cap ─────────────

interface Waiting {
  /** The T-Cap it is for. A note never goes to another one. */
  server: string;
  note: Stopped;
}
const MOST = 50;
const waitingDir = (configDir: string) => path.join(configDir, 'waiting');
const fileFor = (configDir: string, w: Waiting) => path.join(waitingDir(configDir), `${crypto.createHash('sha256').update(`${w.server}\n${w.note.tool}\n${w.note.session}`).digest('hex').slice(0, 24)}.json`);

/** Keep a note until T-Cap is there. The newest of a chat replaces the one before it. */
export function keepWaiting(configDir: string, server: string, note: Stopped): void {
  const w = { server, note };
  const at = fileFor(configDir, w);
  fs.mkdirSync(path.dirname(at), { recursive: true, mode: 0o700 });
  const tmp = `${at}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(w), { mode: 0o600 });
  fs.renameSync(tmp, at);
  const all = names(configDir).map((f) => ({ f, at: fs.statSync(f).mtimeMs })).sort((a, b) => b.at - a.at);
  for (const { f } of all.slice(MOST)) fs.rmSync(f, { force: true });
}

function names(configDir: string): string[] {
  try {
    return fs.readdirSync(waitingDir(configDir)).filter((f) => f.endsWith('.json')).map((f) => path.join(waitingDir(configDir), f));
  } catch {
    return [];
  }
}

/** Hand over what waits for this T-Cap. `send` throws when it isn't there; then the rest goes on waiting. */
export async function sendWaiting(configDir: string, isFor: (server: string) => boolean, send: (note: Stopped) => unknown): Promise<number> {
  let n = 0;
  for (const f of names(configDir)) {
    let text: string;
    let w: Waiting;
    try {
      text = fs.readFileSync(f, 'utf8');
      w = JSON.parse(text);
      if (!w.note?.session) throw new Error('not a note');
    } catch {
      fs.rmSync(f, { force: true });
      continue;
    }
    if (!isFor(w.server)) continue;
    try {
      await send(w.note);
    } catch (e) {
      // It will never be taken: a T-Cap that says no to the note itself.
      if ((e as { status?: number }).status !== 400) return n;
    }
    // A newer one may have come in its place meanwhile.
    try {
      if (fs.readFileSync(f, 'utf8') === text) fs.rmSync(f, { force: true });
    } catch {
      /* someone else handed it over */
    }
    n++;
  }
  return n;
}
