/**
 * The chats your tools keep on this computer.
 *
 * Every tool writes its chats down, so T-Cap can list all of them in one place and hand one on to
 * another tool. T-Cap only reads here: nothing in these folders is ever changed.
 *
 *   Claude Code   <config folder>/projects/<folder>/<id>.jsonl   code.claude.com/docs/en/sessions
 *   Codex         ~/.codex/sessions/<y>/<m>/<d>/rollout-…-<id>.jsonl, names in session_index.jsonl
 *   OpenCode      ~/.local/share/opencode/opencode.db (SQLite)
 *   Antigravity   ~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl,
 *                 names and folders in conversation_summaries.db (SQLite)
 *   its app       ~/.gemini/antigravity: the chats themselves are locked in a form of its own, but the index it
 *                 searches has all that was said, by step. The plans it wrote are files in brain/<id>.
 *
 * Only Claude's place is documented. The rest was read off the real programs on 23 December 2026
 * (Claude Code 2.x, Codex 0.172, OpenCode 1.18, agy 1.6.3, Antigravity 2.34) and may change, so everything is read
 * with care: a line or a file that looks different is left out, and never stops the list.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatEnd, PlaceTool } from '@t-cap/shared';
import { type PlanStep, isPlan, planFile, planSteps, standing } from './steps.js';

/** Where one tool keeps the chats of one account. */
export interface Keep {
  tool: PlaceTool;
  home: string;
  /** Claude Code: the account's config folder. */
  dir?: string;
  /** Chats in these folders aren't yours: T-Cap's own runs, and things that were only tried out. */
  skip?: string[];
}

export interface Found {
  session: string;
  title: string;
  asked?: string;
  folder: string;
  at: string;
  size?: number;
  /** The most it can have in mind, when the tool says so. */
  window?: number;
  limit?: string;
  /** What it said last, in a line or two, and how that left things. */
  said?: string;
  end?: ChatEnd;
  plan?: { left: number; of: number };
  /** Claude Code: the account it was last signed in with. Two accounts can share one folder of chats. */
  owner?: string;
  /** The model that answered last, by the tool's own name for it. */
  model?: string;
  /** Its first message, where T-Cap can see that it brought the chat here itself. */
  first?: string;
  /** It lives in the tool's desktop app, and only opens there. */
  app?: boolean;
}

export interface Picture {
  type: string;
  data: string;
}
export type Item =
  | { kind: 'asked' | 'said' | 'summary'; text: string; at?: string; pictures?: Picture[] }
  | { kind: 'did'; name: string; input: string; output?: string; failed?: boolean; at?: string; file?: string; pictures?: Picture[]; /** What it was told, for the tool's own list of steps. */ plan?: Record<string, any> };

export interface Full {
  items: Item[];
  /** Where begins what the tool itself still had in mind. Before it: what it had already summed up. */
  since: number;
  /** Instructions it was given from files: the project's, the person's own, and its notes about the project. */
  told?: { path: string; text: string }[];
  /** The chat's own file, for a tool that can open one. */
  file?: string;
  /** What couldn't be read, in a sentence. The next tool and the person are both told. */
  missing?: string;
}

const HEAD = 512 * 1024;
const TAIL = 384 * 1024;
/** The most chats of one place that are looked at. */
const MOST = 400;
const ID = /^[\w-]{6,80}$/;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const obj = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, any>) : {});
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const line = (s: string) => s.replace(/\s+/g, ' ').trim();
export const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);
const iso = (v: unknown) => {
  const d = new Date(v as string | number);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};
const inside = (dir: string, p: string) => {
  const rel = path.relative(dir, p);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
};

function parse(text: string): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  for (const l of text.split('\n')) {
    if (!l.startsWith('{')) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      /* half a line, or something newer than this */
    }
  }
  return out;
}

/**
 * Every line of a file, one after the other. A chat can be half a gigabyte, which is more than Node
 * can hold as one text, and most of that is lines nobody needs: `skip` says so from how they begin.
 */
async function* rows(file: string, skip?: RegExp): AsyncGenerator<Record<string, any>> {
  const f = await fs.promises.open(file, 'r');
  try {
    const chunk = Buffer.allocUnsafe(4 * 1024 * 1024);
    let rest: Buffer[] = [];
    const read = (b: Buffer) => {
      if (skip?.test(b.toString('latin1', 0, 60))) return null;
      try {
        return JSON.parse(b.toString('utf8')) as Record<string, any>;
      } catch {
        return null; // half a line, or something newer than this
      }
    };
    for (;;) {
      const { bytesRead } = await f.read(chunk, 0, chunk.length, null);
      if (!bytesRead) break;
      let from = 0;
      for (let i = chunk.indexOf(10); i >= 0 && i < bytesRead; i = chunk.indexOf(10, from)) {
        const part = chunk.subarray(from, i);
        const j = read(rest.length ? Buffer.concat([...rest, part]) : part);
        rest = [];
        from = i + 1;
        if (j) yield j;
      }
      if (from < bytesRead) rest.push(Buffer.from(chunk.subarray(from, bytesRead)));
    }
    const j = rest.length ? read(Buffer.concat(rest)) : null;
    if (j) yield j;
  } finally {
    await f.close();
  }
}

/**
 * The beginning and the end of a file. A long chat is megabytes, and a list needs neither all nor
 * much. One line can be longer than the end we look at, so look further back until there is talk in it.
 */
function ends(file: string, size: number, talk: (j: Record<string, any>) => boolean): { head: Record<string, any>[]; tail: Record<string, any>[] } {
  const fd = fs.openSync(file, 'r');
  try {
    const part = (at: number, length: number) => {
      const b = Buffer.alloc(length);
      return b.toString('utf8', 0, fs.readSync(fd, b, 0, length, at));
    };
    if (size <= HEAD + TAIL) {
      const all = parse(part(0, size));
      return { head: all, tail: all };
    }
    let tail: Record<string, any>[] = [];
    for (let n = TAIL; ; n *= 4) {
      const length = Math.min(n, size);
      tail = parse(part(size - length, length));
      if (tail.some(talk) || length === size || n > 20e6) break;
    }
    return { head: parse(part(0, HEAD)), tail };
  } finally {
    fs.closeSync(fd);
  }
}

/** A file that hasn't changed isn't read again: the page asks every few seconds. */
const known = new Map<string, { stamp: string; found: any }>();
function once<T = Found>(file: string, stat: { mtimeMs: number; size: number }, read: () => T | null): T | null {
  const stamp = `${stat.mtimeMs}:${stat.size}`;
  const had = known.get(file);
  if (had?.stamp === stamp) return had.found;
  let found: T | null = null;
  try {
    found = read();
  } catch {
    /* it can't be read: not in the list */
  }
  if (known.size > 5000) known.clear();
  known.set(file, { stamp, found });
  return found;
}

const newest = (files: string[]) =>
  files
    .flatMap((f) => {
      try {
        const stat = fs.statSync(f);
        return stat.isFile() && stat.size ? [{ f, stat }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
    .slice(0, MOST);

const names = (dir: string) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

// ───────────── SQLite ─────────────

type Row = Record<string, any>;
export const NEEDS_NODE = 'needs Node.js 22.13 or newer to be read';
/** Built into Node since 22.5. Asked for by hand, so that an older Node still starts T-Cap. */
function sqlite(file: string): { all: (sql: string, ...args: string[]) => Row[]; close: () => void } | null {
  if (!fs.existsSync(file)) return null;
  let lib: any;
  try {
    lib = (process as any).getBuiltinModule?.('node:sqlite');
  } catch {
    /* there, but switched off */
  }
  if (!lib) throw new Error(NEEDS_NODE);
  const db = new lib.DatabaseSync(file, { readOnly: true });
  return { all: (sql, ...args) => db.prepare(sql).all(...args), close: () => db.close() };
}

// ───────────── Claude Code ─────────────

/** What a person typed, without what the tool puts around it. Empty when it wasn't them. */
function typedClaude(s: string): string {
  if (/^\s*<(?:task-notification|local-command-stdout|local-command-caveat|bash-stdout)/.test(s) || /^\s*\[Request interrupted/.test(s)) return '';
  // A command you ran yourself with "!".
  const ran = /^\s*<bash-input>([\s\S]*?)<\/bash-input>/.exec(s);
  if (ran) return `! ${ran[1].trim()}`;
  const command = /<command-name>([^<]*)<\/command-name>/.exec(s);
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(s)?.[1].trim();
    return args ? `${command[1].trim()} ${args}` : '';
  }
  return s.replace(/<(system-reminder|ide_opened_file|ide_selection|local-command-caveat)>[\s\S]*?<\/\1>/g, '').trim();
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (typeof b === 'string' ? b : str(b?.text))).filter(Boolean).join('\n');
}
/** Something said while it was still busy is kept as an attachment, and so are reports of work in the background. */
const queued = (j: Row) => (j.type === 'attachment' && !j.isSidechain && obj(j.attachment).type === 'queued_command' ? obj(j.attachment) : undefined);
function askedClaude(j: Row): string {
  const q = queued(j);
  if (q) return q.commandMode === 'prompt' && !q.isMeta && (obj(q.origin).kind ?? 'human') === 'human' ? typedClaude(textOf(q.prompt)) : '';
  return j.type === 'user' && !j.isMeta && !j.isSidechain && !j.isCompactSummary ? typedClaude(textOf(obj(j.message).content)) : '';
}
const pictures = (content: unknown): Picture[] | undefined => {
  const all = (Array.isArray(content) ? content : []).filter((b) => b?.type === 'image' && b.source?.type === 'base64' && b.source.data).map((b) => ({ type: str(b.source.media_type) || 'image/png', data: str(b.source.data) }));
  return all.length ? all : undefined;
};

const left = (steps: PlanStep[] | null) => (steps && steps.length > 1 ? { left: steps.filter((s) => s.state !== 'done').length, of: steps.length } : undefined);
const claudeDir = (k: Keep) => path.join(k.home, k.dir ?? '.claude', 'projects');

function listClaude(k: Keep): Found[] {
  const base = claudeDir(k);
  const files = names(base)
    // A folder can be a link: that is how some people let two accounts share their chats.
    .filter((d) => d.isDirectory() || d.isSymbolicLink())
    .flatMap((d) => names(path.join(base, d.name)).filter((f) => f.isFile() && /^[0-9a-f-]{36}\.jsonl$/i.test(f.name)).map((f) => path.join(base, d.name, f.name)));
  return newest(files).flatMap(({ f, stat }) => {
    const found = once(f, stat, () => {
      const { head, tail } = ends(f, stat.size, (j) => j.type === 'assistant');
      const start = head.find((j) => j.cwd);
      // Started by a program, T-Cap among them, and not by a person.
      if (!start || start.isSidechain || /^sdk/.test(str(start.entrypoint))) return null;
      const asks = (tail === head ? head : [...head, ...tail]).map(askedClaude).filter((a) => a && !a.startsWith('! '));
      if (!asks.length) return null;
      const last = (type: string, key: string) => str(tail.findLast((j) => j.type === type)?.[key]) || str(head.findLast((j) => j.type === type)?.[key]);
      const talk = tail.filter((j) => (j.type === 'assistant' || j.type === 'user') && !j.isSidechain);
      const answer = talk.findLast((j) => j.type === 'assistant' && !j.isApiErrorMessage && obj(obj(j.message).usage).output_tokens !== undefined);
      const u = obj(obj(answer?.message).usage);
      const end = talk.at(-1);
      // Summed up after its last answer: smaller now than that answer says.
      const summed = tail.findLast((j) => j.type === 'system' && j.subtype === 'compact_boundary');
      const less = summed && (!answer || tail.indexOf(summed) > tail.indexOf(answer)) ? num(obj(summed.compactMetadata).postTokens) : 0;
      // A plan that is used up is a notice of its own, and the next question ends it. Anything else is an error.
      const notice = tail.findLast((j) => j.type === 'system' && j.subtype === 'informational' && /usage limit/i.test(str(j.content)));
      const waits = notice && !/limit (?:has )?reset\b/i.test(notice.content) && tail.indexOf(notice) > tail.findLastIndex((j) => askedClaude(j));
      const limited = waits ? clip(line(notice.content), 160) : end?.isApiErrorMessage && /rate_limit|billing/.test(str(end.error)) ? clip(line(textOf(obj(end.message).content)) || 'It reached its limit', 160) : undefined;
      // Where it stopped: the last thing it said, and whether anything was left hanging after it.
      const said = talk.findLast((j) => j.type === 'assistant' && !j.isApiErrorMessage && textOf(obj(j.message).content).trim());
      const calls = (j: Row | undefined) => (j?.type === 'assistant' && Array.isArray(obj(j.message).content) ? (obj(j.message).content as any[]).filter((b) => b?.type === 'tool_use') : []);
      const broke = (j: Row) => j.type === 'user' && (/^\s*\[Request interrupted/.test(textOf(obj(j.message).content)) || (Array.isArray(obj(j.message).content) && obj(j.message).content.some((b: any) => b?.type === 'tool_result')));
      // A command of its own, such as /exit, says nothing about the work.
      const act = talk.findLast((j) => j.type === 'assistant' || askedClaude(j) || broke(j));
      const asksYou = calls(act).some((b) => b.name === 'AskUserQuestion');
      const open = !!act && (act.type === 'user' || calls(act).length > 0);
      const title = last('custom-title', 'customTitle') || last('ai-title', 'aiTitle') || clip(line(asks[0]), 90);
      return {
        session: path.basename(f, '.jsonl'),
        title,
        // Its own note of it: the last question can be far back in a long answer.
        asked: clip(line(typedClaude(last('last-prompt', 'lastPrompt')) || asks.at(-1)!), 200),
        folder: str(start.cwd),
        at: iso(talk.findLast((j) => j.timestamp)?.timestamp) ?? stat.mtime.toISOString(),
        size: less || num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens) + num(u.output_tokens) || undefined,
        limit: limited,
        ...standing(said && textOf(obj(said.message).content), { limit: !!limited, open: open && !asksYou, asks: asksYou }),
        plan: left(planSteps(tail.flatMap((j) => calls(j).filter((b) => isPlan(b.name)).map((b) => ({ name: b.name, input: obj(b.input) }))))),
        owner: last('session-owner', 'accountUuid') || undefined,
        model: str(obj(answer?.message).model) || undefined,
        first: asks[0].slice(0, 2000),
      };
    });
    return found ? [found] : [];
  });
}

function fileClaude(k: Keep, session: string): string | null {
  const base = claudeDir(k);
  for (const d of names(base)) {
    const f = path.join(base, d.name, `${session}.jsonl`);
    if ((d.isDirectory() || d.isSymbolicLink()) && fs.existsSync(f)) return f;
  }
  return null;
}

const WRITES = /^(?:edit|write|multiedit|notebookedit|create|replace|multi_replace|delete|move|rename|patch|apply)/i;
const fileIn = (input: Record<string, any>) => ['file_path', 'notebook_path', 'filePath', 'path', 'Path', 'TargetFile', 'AbsolutePath', 'FilePath'].map((x) => str(input[x])).find(Boolean);
/** What a tool was told to do, as a person would write it. */
function told(input: unknown): string {
  if (typeof input === 'string') return input;
  const o = obj(input);
  const command = o.command ?? o.CommandLine ?? o.cmd;
  if (typeof command === 'string') return command;
  if (Array.isArray(command)) return command.join(' ');
  const keys = Object.keys(o);
  if (keys.length === 1 && typeof o[keys[0]] === 'string') return o[keys[0]];
  return keys.map((x) => `${x}: ${typeof o[x] === 'string' ? o[x] : JSON.stringify(o[x])}`).join('\n');
}
const did = (name: string, input: unknown, at?: string): Extract<Item, { kind: 'did' }> => ({ kind: 'did', name, input: told(input), at, file: WRITES.test(name) ? fileIn(obj(input)) : undefined, ...(isPlan(name) ? { plan: obj(input) } : {}) });

/** What Claude Code writes down for itself. Some of it is as large as everything it sent. */
const NOT_TALK = /^\{"type":"(?!user"|assistant"|system"|attachment")/;

async function readClaude(k: Keep, session: string): Promise<Full | null> {
  const file = fileClaude(k, session);
  if (!file) return null;
  const all: Row[] = [];
  for await (const j of rows(file, NOT_TALK)) if (!j.isSidechain) all.push(j);

  // Going back in a chat and asking something else leaves the first try in the file. It isn't part
  // of the chat any more: walk back from the end to see which questions are.
  const byId = new Map(all.filter((j) => j.uuid).map((j) => [j.uuid as string, j]));
  const line = new Set<string>();
  let whole = false;
  for (let at: Row | undefined = all.findLast((j) => j.uuid && (j.type === 'user' || j.type === 'assistant')); at; ) {
    if (line.has(at.uuid)) break;
    line.add(at.uuid);
    const up = at.parentUuid ?? at.logicalParentUuid;
    if (!up) whole = true;
    at = up ? byId.get(up) : undefined;
  }

  const items: Item[] = [];
  const calls = new Map<string, Extract<Item, { kind: 'did' }>>();
  let since = 0;
  let dropped = false;
  /** What it kept word for word when it summed up the rest. */
  let kept = new Set<string>();
  const told = new Map<string, string>();
  for (const j of all) {
    if (j.type === 'system' && j.subtype === 'compact_boundary') {
      const m = obj(j.compactMetadata);
      kept = new Set([...(obj(m.preservedMessages).allUuids ?? []), ...(obj(m.preservedMessages).uuids ?? [])]);
      since = items.length;
      continue;
    }
    const at = iso(j.timestamp);
    if (j.type === 'attachment') {
      const a = obj(j.attachment);
      for (const f of a.type === 'instructions' && Array.isArray(a.files) ? a.files : a.type === 'nested_memory' ? [a.content] : []) if (str(f?.path) && str(f?.content)) told.set(f.path, f.content);
      const q = queued(j);
      if (!q) continue;
      const asked = askedClaude(j);
      if (asked) {
        dropped = whole && !line.has(j.uuid);
        if (!dropped) items.push({ kind: 'asked', text: asked, at, pictures: pictures(q.prompt) });
      } else if (!dropped && textOf(q.prompt).trim()) items.push({ kind: 'did', name: 'work in the background', input: '', output: textOf(q.prompt).trim(), at });
      continue;
    }
    if (j.type !== 'user' && j.type !== 'assistant') continue;
    const m = obj(j.message);
    if (j.isCompactSummary) {
      items.push({ kind: 'summary', text: textOf(m.content), at });
      continue;
    }
    if (j.type === 'user') {
      const asked = askedClaude(j);
      if (asked) dropped = whole && !line.has(j.uuid);
      if (dropped) continue;
      if (asked) items.push({ kind: 'asked', text: asked, at, pictures: pictures(m.content) });
      else if (/^\s*<task-notification/.test(textOf(m.content))) items.push({ kind: 'did', name: 'work in the background', input: '', output: textOf(m.content).trim(), at });
      else if (/^\s*<(?:bash|local-command)-std(?:out|err)>/.test(textOf(m.content))) items.push({ kind: 'did', name: 'the terminal', input: '', output: textOf(m.content).replace(/<\/?[\w-]+-std(?:out|err)>/g, '').trim(), at });
      // What a skill says is put behind the call that loaded it.
      const by = j.isMeta && j.sourceToolUseID ? calls.get(j.sourceToolUseID) : undefined;
      if (by) by.output = [by.output, textOf(m.content)].filter(Boolean).join('\n');
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (b?.type !== 'tool_result') continue;
        const c = calls.get(b.tool_use_id);
        if (!c) continue;
        c.output = [textOf(b.content), c.output].filter(Boolean).join('\n');
        c.failed = b.is_error || undefined;
        c.pictures = pictures(b.content);
      }
    } else if (!dropped && !j.isApiErrorMessage) {
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (b?.type === 'text' && str(b.text).trim()) items.push({ kind: 'said', text: b.text.trim(), at });
        if (b?.type === 'tool_use') {
          const c = did(str(b.name), b.input, at);
          calls.set(b.id, c);
          items.push(c);
        }
      }
    }
  }
  // The last few messages before a summary often stay in mind as they were.
  if (since && kept.size) {
    const from = all.find((j) => kept.has(j.uuid) && (j.type === 'user' || j.type === 'assistant'));
    const t = iso(from?.timestamp);
    const i = t ? items.findIndex((x) => x.at === t) : -1;
    if (i >= 0 && i < since) since = i;
  }
  return { items, since, file, told: [...told].map(([path, text]) => ({ path, text })) };
}

// ───────────── Codex ─────────────

/** Codex tells itself things in the person's name: its surroundings, and the project's instructions. */
const NOT_TYPED = /^\s*(?:<(?:environment_context|user_instructions|permissions|turn_aborted|skill|INSTRUCTIONS|subagent_notification|recommended_plugins)|# AGENTS\.md instructions)/i;
const askedCodex = (j: Row) => {
  const p = obj(j.payload);
  if (j.type !== 'response_item' || p.type !== 'message' || p.role !== 'user') return '';
  return (Array.isArray(p.content) ? p.content : []).map((b: any) => str(b?.text)).filter((t: string) => t && !NOT_TYPED.test(t)).join('\n').trim();
};

function filesCodex(k: Keep): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    for (const e of names(dir)) {
      if (e.isDirectory() && depth < 4) walk(path.join(dir, e.name), depth + 1);
      else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) out.push(path.join(dir, e.name));
    }
  };
  walk(path.join(k.home, '.codex', 'sessions'), 0);
  return out;
}

function listCodex(k: Keep): Found[] {
  const called = new Map<string, string>();
  try {
    for (const j of parse(fs.readFileSync(path.join(k.home, '.codex', 'session_index.jsonl'), 'utf8'))) if (j.id && j.thread_name) called.set(j.id, j.thread_name);
  } catch {
    /* it has named none */
  }
  return newest(filesCodex(k)).flatMap(({ f, stat }) => {
    const found = once(f, stat, () => {
      const { head, tail } = ends(f, stat.size, (j) => j.type === 'response_item');
      const meta = obj(head.find((j) => j.type === 'session_meta')?.payload);
      // `exec` is a program asking, and an object is a helper that another chat started.
      if (!ID.test(str(meta.id)) || typeof meta.source !== 'string' || meta.source === 'exec') return null;
      const asks = (tail === head ? head : [...head, ...tail]).map(askedCodex).filter(Boolean);
      if (!asks.length) return null;
      const talk = tail.filter((j) => j.type === 'response_item' || obj(j.payload).type === 'turn_aborted');
      const said = talk.findLast((j) => obj(j.payload).role === 'assistant' && textOf(obj(j.payload).content).trim());
      const since = said ? talk.slice(talk.indexOf(said) + 1) : talk;
      const count = obj(obj(tail.findLast((j) => obj(j.payload).type === 'token_count' && obj(j.payload).info)?.payload).info);
      return {
        session: str(meta.id),
        title: clip(line(asks[0]), 90),
        asked: clip(line(asks.at(-1)!), 200),
        folder: str(meta.cwd),
        at: iso(tail.findLast((j) => j.timestamp)?.timestamp) ?? stat.mtime.toISOString(),
        size: num(obj(count.last_token_usage).total_tokens) || undefined,
        window: num(count.model_context_window) || undefined,
        ...standing(said && textOf(obj(said.payload).content), { open: since.some((j) => askedCodex(j) || /_call$|^turn_aborted$/.test(str(obj(j.payload).type))) }),
        plan: left(planSteps(tail.flatMap((j) => (isPlan(str(obj(j.payload).name)) ? [{ name: str(obj(j.payload).name), input: json(obj(j.payload).arguments) }] : [])))),
        model: str(obj(tail.findLast((j) => j.type === 'turn_context')?.payload).model) || undefined,
        first: asks[0].slice(0, 2000),
      };
    });
    return found ? [{ ...found, title: called.get(found.session) ?? found.title }] : [];
  });
}

async function readCodex(k: Keep, session: string): Promise<Full | null> {
  const file = filesCodex(k).find((f) => f.endsWith(`${session}.jsonl`));
  if (!file) return null;
  const items: Item[] = [];
  const calls = new Map<string, Extract<Item, { kind: 'did' }>>();
  let since = 0;
  for await (const j of rows(file)) {
    const p = obj(j.payload);
    const at = iso(j.timestamp);
    if (j.type === 'compacted') {
      since = items.length;
      if (str(p.message)) items.push({ kind: 'summary', text: p.message, at });
      continue;
    }
    if (j.type !== 'response_item') continue;
    if (p.type === 'message') {
      const asked = askedCodex(j);
      if (asked) {
        const shown = (p.content as any[]).flatMap((b) => {
          const m = /^data:([^;,]+);base64,(.+)$/s.exec(str(b?.image_url));
          return m ? [{ type: m[1], data: m[2] }] : [];
        });
        items.push({ kind: 'asked', text: asked, at, pictures: shown.length ? shown : undefined });
      } else if (p.role === 'assistant' && textOf(p.content).trim()) items.push({ kind: 'said', text: textOf(p.content).trim(), at });
    } else if (/_call$/.test(str(p.type)) && (p.call_id || p.id)) {
      let input: unknown = p.arguments ?? p.input ?? p.action;
      if (typeof input === 'string' && input.startsWith('{')) {
        try {
          input = JSON.parse(input);
        } catch {
          /* as it is */
        }
      }
      const c = did(str(p.name) || str(p.type).replace(/_call$/, ''), input, at);
      // It changes files with a patch, which names them.
      c.file ??= /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m.exec(c.input)?.[1].trim();
      calls.set(p.call_id ?? p.id, c);
      items.push(c);
    } else if (/_output$/.test(str(p.type))) {
      const c = calls.get(p.call_id);
      if (c) c.output = typeof p.output === 'string' ? p.output : textOf(p.output) || (p.output ? JSON.stringify(p.output) : '');
    }
  }
  return { items, since, file };
}

// ───────────── OpenCode ─────────────

const dbOpenCode = (k: Keep) => sqlite(path.join(k.home, '.local', 'share', 'opencode', 'opencode.db'));
const json = (s: unknown): Row => {
  try {
    return obj(JSON.parse(str(s)));
  } catch {
    return {};
  }
};

function listOpenCode(k: Keep): Found[] {
  const db = dbOpenCode(k);
  if (!db) return [];
  try {
    const rows = db.all(`select id, title, directory, time_updated from session_v2 where parent_id is null and time_archived is null order by time_updated desc limit ${MOST}`);
    return rows.flatMap((r) => {
      const asked = db.all(`select seq, data from session_message where session_id = ? and type = 'user' order by seq`, r.id);
      const asks = asked.map((x) => str(json(x.data).text)).filter((t) => t.trim());
      if (!asks.length || !ID.test(r.id)) return [];
      const last = db.all(`select id, seq, data from session_message where session_id = ? and type = 'assistant' order by seq desc limit 1`, r.id)[0];
      const answer = json(last?.data);
      const blocks = (Array.isArray(answer.content) && answer.content.length ? answer.content : last ? db.all('select data from session_part where session_id = ? and message_id = ? order by ordinal', r.id, last.id).map((x) => json(x.data)) : []) as Row[];
      const t = obj(answer.tokens);
      return [
        {
          session: r.id,
          title: str(r.title) && !/^New session/.test(r.title) ? r.title : clip(line(asks[0]), 90),
          asked: clip(line(asks.at(-1)!), 200),
          folder: str(r.directory),
          at: iso(r.time_updated) ?? new Date(0).toISOString(),
          size: num(t.input) + num(t.output) + num(obj(t.cache).read) + num(obj(t.cache).write) || undefined,
          ...standing(blocks.filter((b) => b.type === 'text').map((b) => str(b.text)).join('\n\n'), { open: !last || num(asked.at(-1)?.seq) > num(last.seq) || blocks.at(-1)?.type === 'tool' }),
          model: str(obj(answer.model).id) || undefined,
          first: asks[0].slice(0, 2000),
        },
      ];
    });
  } finally {
    db.close();
  }
}

async function readOpenCode(k: Keep, session: string): Promise<Full | null> {
  const db = dbOpenCode(k);
  if (!db) return null;
  try {
    const rows = db.all('select id, type, data from session_message where session_id = ? order by seq', session);
    if (!rows.length) return null;
    // Newer versions keep the pieces of an answer apart from it.
    const parts = new Map<string, Row[]>();
    for (const p of db.all('select message_id, data from session_part where session_id = ? order by message_id, ordinal', session)) parts.set(p.message_id, [...(parts.get(p.message_id) ?? []), json(p.data)]);
    const items: Item[] = [];
    let since = 0;
    for (const r of rows) {
      const d = json(r.data);
      const at = iso(obj(d.time).created);
      if (r.type === 'user' && str(d.text).trim()) items.push({ kind: 'asked', text: d.text.trim(), at });
      else if (r.type === 'compaction' && str(d.summary)) {
        since = items.length;
        items.push({ kind: 'summary', text: d.summary, at });
      } else if (r.type === 'assistant')
        for (const b of (Array.isArray(d.content) && d.content.length ? d.content : (parts.get(r.id) ?? [])) as Row[]) {
          if (b.type === 'text' && str(b.text).trim()) items.push({ kind: 'said', text: b.text.trim(), at });
          if (b.type === 'tool') {
            const s = obj(b.state);
            items.push({ ...did(str(b.name), s.input, at), output: textOf(s.content) || str(s.output) || str(obj(s.error).message) || undefined, failed: s.status === 'error' || undefined });
          }
        }
    }
    return { items, since };
  } finally {
    db.close();
  }
}

// ───────────── Antigravity ─────────────

const AGY = '.gemini/antigravity-cli';
const fileAgy = (k: Keep, id: string) => ['transcript_full.jsonl', 'transcript.jsonl'].map((f) => path.join(k.home, AGY, 'brain', id, '.system_generated', 'logs', f)).find((f) => fs.existsSync(f));
const askedAgy = (j: Row) => {
  if (j.type !== 'USER_INPUT' || j.source === 'SYSTEM') return '';
  const m = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(str(j.content));
  return (m ? m[1] : str(j.content).replace(/<([A-Z][A-Z_]+)>[\s\S]*?<\/\1>/g, '')).trim();
};

function listAgy(k: Keep): Found[] {
  return [...listAgyCli(k), ...listAgyApp(k)];
}

function listAgyCli(k: Keep): Found[] {
  const db = sqlite(path.join(k.home, AGY, 'conversation_summaries.db'));
  if (!db) return [];
  let rows: Row[];
  try {
    rows = db.all(`select conversation_id, title, workspace_uris, last_modified_time from conversation_summaries where parent_conversation_id = '' order by last_modified_time desc limit ${MOST}`);
  } finally {
    db.close();
  }
  return rows.flatMap((r) => {
    const f = ID.test(str(r.conversation_id)) ? fileAgy(k, r.conversation_id) : undefined;
    if (!f) return [];
    const found = once(f, fs.statSync(f), () => {
      let folder = '';
      try {
        folder = fileURLToPath(JSON.parse(r.workspace_uris)[0]);
      } catch {
        return null; // not in a project
      }
      const { head, tail } = ends(f, fs.statSync(f).size, (j) => j.type === 'PLANNER_RESPONSE');
      const asks = (tail === head ? head : [...head, ...tail]).map(askedAgy).filter(Boolean);
      if (!asks.length) return null;
      const answer = tail.findLast((j) => j.type === 'PLANNER_RESPONSE' && j.input_tokens !== undefined);
      const said = tail.findLast((j) => j.type === 'PLANNER_RESPONSE' && str(j.content).trim());
      return {
        session: r.conversation_id,
        title: clip(line(asks[0]), 90),
        asked: clip(line(asks.at(-1)!), 200),
        folder,
        at: iso(tail.findLast((j) => j.created_at)?.created_at) ?? fs.statSync(f).mtime.toISOString(),
        size: num(answer?.input_tokens) + num(answer?.cache_read_tokens) + num(answer?.output_tokens) || undefined,
        ...standing(str(said?.content), { open: !said || tail.findLastIndex((j) => askedAgy(j)) > tail.indexOf(said) || tail.findLastIndex((j) => j.type === 'PLANNER_RESPONSE' && j.tool_calls?.length) >= tail.indexOf(said) }),
        model: str(answer?.model) || undefined,
        first: asks[0].slice(0, 2000),
      };
    });
    return found ? [{ ...found, title: str(r.title) || found.title }] : [];
  });
}

async function readAgy(k: Keep, session: string): Promise<Full | null> {
  const file = fileAgy(k, session);
  if (!file) return readAgyApp(k, session);
  const items: Item[] = [];
  let waiting: Extract<Item, { kind: 'did' }>[] = [];
  for await (const j of rows(file)) {
    const at = iso(j.created_at);
    if (j.type === 'USER_INPUT') {
      const asked = askedAgy(j);
      if (asked) items.push({ kind: 'asked', text: asked, at });
      waiting = [];
    } else if (j.type === 'PLANNER_RESPONSE') {
      if (str(j.content).trim()) items.push({ kind: 'said', text: j.content.trim(), at });
      waiting = (Array.isArray(j.tool_calls) ? j.tool_calls : []).map((c: any) => did(str(c?.name), c?.args, at));
      items.push(...waiting);
    } else if (j.source === 'MODEL' && waiting.length) {
      // What came of each call follows it, in the same order.
      const c = waiting.shift()!;
      c.output = str(j.content) || str(j.error);
      c.failed = j.status === 'ERROR' || undefined;
    }
  }
  return { items, since: 0 };
}

const AGY_APP = '.gemini/antigravity';
/** One part of the app's search index: all words of one side, and at which byte each step begins. */
function steps(offsets: unknown, body: unknown): [step: number, text: string][] {
  // Kept as bytes in one version and as text in another.
  const bytes = (v: unknown) => (v instanceof Uint8Array ? Buffer.from(v) : Buffer.from(str(v)));
  const at = JSON.parse(bytes(offsets).toString('utf8') || '[]') as [number, number][];
  const b = bytes(body);
  return at.map(([step, from], i) => [step, b.toString('utf8', from, at[i + 1]?.[1] ?? b.length).trim()] as [number, string]).filter(([, t]) => t);
}

function listAgyApp(k: Keep): Found[] {
  const file = path.join(k.home, AGY_APP, 'conversation_summaries.db');
  // What is new stands in the file beside it at first.
  const stats = [file, `${file}-wal`].flatMap((f) => (fs.existsSync(f) ? [fs.statSync(f)] : []));
  if (!stats.length) return [];
  const stamp = { mtimeMs: Math.max(...stats.map((s) => s.mtimeMs)), size: stats.reduce((n, s) => n + s.size, 0) };
  const db = sqlite(file); // outside, for its reason to reach the page
  try {
    return (
      once<Found[]>(file, stamp, () => {
        const asks = new Map<string, [number, string][]>();
        /** What it said last, and at which step. */
        const last = new Map<string, [number, string]>();
        for (const r of db!.all('select conversation_id, user_step_byte_offsets, user_body, agent_step_byte_offsets, agent_body from conversations_fts where cast(chunk_index as integer) >= 0 order by conversation_id, cast(chunk_index as integer)')) {
          asks.set(r.conversation_id, [...(asks.get(r.conversation_id) ?? []), ...steps(r.user_step_byte_offsets, r.user_body)]);
          const said = steps(r.agent_step_byte_offsets, r.agent_body).at(-1);
          if (said) last.set(r.conversation_id, said);
        }
        return db!.all(`select conversation_id, title, preview, workspace_uris, last_modified_time from conversation_summaries where parent_conversation_id = '' order by last_modified_time desc limit ${MOST}`).flatMap((r) => {
          const all = asks.get(r.conversation_id) ?? [];
          const said = all.map(([, t]) => t);
          const answer = last.get(r.conversation_id);
          const at = iso(r.last_modified_time);
          if (!said.length || !at || !ID.test(str(r.conversation_id))) return [];
          try {
            const folder = fileURLToPath(JSON.parse(r.workspace_uris)[0]);
            return [{ session: r.conversation_id, title: str(r.title) || str(r.preview) || clip(line(said[0]), 90), asked: clip(line(said.at(-1)!), 200), folder, at, first: said[0].slice(0, 2000), app: true, ...standing(answer?.[1], { open: !answer || all.at(-1)![0] > answer[0] }), plan: left(planFile(path.join(k.home, AGY_APP, 'brain', r.conversation_id))) }];
          } catch {
            return []; // not in a project
          }
        });
      }) ?? []
    );
  } finally {
    db?.close();
  }
}

function readAgyApp(k: Keep, session: string): Full | null {
  const db = sqlite(path.join(k.home, AGY_APP, 'conversation_summaries.db'));
  if (!db) return null;
  try {
    const all: { step: number; item: Item }[] = [];
    for (const r of db.all('select user_step_byte_offsets u, user_body, agent_step_byte_offsets a, agent_body from conversations_fts where conversation_id = ? and cast(chunk_index as integer) >= 0 order by cast(chunk_index as integer)', session)) {
      for (const [step, text] of steps(r.u, r.user_body)) all.push({ step, item: { kind: 'asked', text } });
      for (const [step, text] of steps(r.a, r.agent_body)) all.push({ step, item: { kind: 'said', text } });
    }
    if (!all.length) return null;
    const items = all.sort((x, y) => x.step - y.step).map((x) => x.item);
    // Its plan, its list of tasks and what it says it did, as they were last.
    const own = path.join(k.home, AGY_APP, 'brain', session);
    for (const f of fs.existsSync(own) ? fs.readdirSync(own).sort() : []) {
      if (!f.endsWith('.md') || fs.statSync(path.join(own, f)).size > 1e6) continue;
      items.push({ kind: 'did', name: 'its own note', input: f, output: fs.readFileSync(path.join(own, f), 'utf8') });
    }
    return { items, since: 0, missing: 'What its commands and tools printed is not in here: Antigravity’s app keeps that in a form only it can read.' };
  } finally {
    db.close();
  }
}

// ───────────── all of them ─────────────

const TOOLS: Record<PlaceTool, { list: (k: Keep) => Found[]; read: (k: Keep, session: string) => Promise<Full | null> }> = {
  'claude-code': { list: listClaude, read: readClaude },
  codex: { list: listCodex, read: readCodex },
  opencode: { list: listOpenCode, read: readOpenCode },
  antigravity: { list: listAgy, read: readAgy },
};

/** One account's chats, newest first. Throws with a reason a person can read when there is no way to read them. */
export function listChats(k: Keep): Found[] {
  return TOOLS[k.tool]
    .list(k)
    .filter((c) => c.folder && path.isAbsolute(c.folder) && !k.skip?.some((d) => inside(d, c.folder)))
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** All of one chat, or null when it isn't there any more. */
export async function readChat(k: Keep, session: string): Promise<Full | null> {
  return ID.test(session) ? TOOLS[k.tool].read(k, session) : null;
}

/** Claude Code: the chat's own file in this account's folder, when it is there. */
export function chatFile(k: Keep, session: string): string | null {
  return k.tool === 'claude-code' && ID.test(session) ? fileClaude(k, session) : null;
}
