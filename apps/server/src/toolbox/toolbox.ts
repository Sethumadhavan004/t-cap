/**
 * What each AI tool on this computer has, and moving it from one to another.
 *
 * It writes into people's own settings folders, so the rules are strict:
 *  1. Nothing is ever lost. Whatever a move replaces or takes out is kept first, and every move
 *     can be undone, as long as nobody changed the result since.
 *  2. Only the places in tools.ts are written, under names that are safe on every system. Links
 *     are never written through: they usually lead into another tool's folder.
 *  3. A file with other people's things in it (config.toml, mcp.json) is changed by one entry,
 *     checked, and swapped in whole, so a crash can't leave half a file.
 *  4. Keys stay on this computer: tool to tool, never to a server, never into a log.
 *  5. Rules go into a file of T-Cap's own, or into a marked part of a file people write
 *     (rules.ts). Nothing outside that part is changed, and nobody is given a rule twice.
 *
 * It runs inside a T-Cap on your own computer, and inside the small standalone client, so it
 * needs nothing but Node.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { type AiTool, GEAR_KINDS, type GearCell, type GearChange, type GearItem, type GearKind, type OwnInstructions, type TakeOutPlan } from '@t-cap/shared';
import { agentFile, codexEntry, cursorEntry, editTomlServer, filePrint, fromItemFile, isOff, isText, oneLine, openCodeEntry, parseAgent, parsePrompt, parseSkill, print, promptFile, readServer, serverEntry, skillFile, slugOf, stable, toItemFile, withoutSecrets, type Parsed } from './formats.js';
import { NotJson, editJson, editList, parseJsonc } from './jsonc.js';
import { BrokenMarks, MAX_RULE, type RuleText, cleanRule, readRules, sections, withRules, wordsPrint } from './rules.js';
import { type Machine, type RulesPlace, type ToolDef, onPath, placeOf, toolDefs } from './tools.js';
import { Originals, ToolboxError, again, copyTree, dropDirs, exists, isDirectory, isFile, isLink, list, makeDirs, moveTree, mtime, read, readText, real, removePath, samePath, saidPlainly, swap, whereIs, writeWhole } from './disk.js';
import { parseFrontmatter } from '../lib/frontmatter.js';
import { isHidden } from '../lib/hide-keys.js';

const MAX_FILES = 300;
const MAX_BYTES = 8 * 1024 * 1024;
/** Moves are kept so that all of them can be turned back one day; those that were undone only for a look. */
const KEEP_CHANGES = 500;
const KEEP_UNDONE = 60;
const SKIP = new Set(['.git', 'node_modules', '__pycache__', '.DS_Store', '.venv']);
/** T-Cap's own entry among a tool's servers. */
export const SELF = 't-cap';
const WORD: Record<GearKind, string> = { rule: 'rule', skill: 'skill', agent: 'agent', prompt: 'prompt', mcp: 'tool server' };

export { ToolboxError };

/** One thing found in one tool. Everything but `at` can leave this computer. */
export interface Found {
  tool: string;
  kind: GearKind;
  slug: string;
  name: string;
  description: string;
  print: string;
  path: string;
  files: number;
  modified: string;
  through?: string;
  from?: string;
  stays?: string;
  byTcap?: true;
  /** A rule's words, as a print, to find them in someone's own instructions. */
  words?: string;
}
interface Spot extends Found {
  /** The folder (skills) or file on disk. */
  at: string;
  parsed: Parsed | null;
  server?: NonNullable<GearItem['server']>;
  /** A tool server that is in the file, but switched off there. */
  off?: boolean;
}
export interface Scan {
  tools: AiTool[];
  found: Found[];
  problems: string[];
  connected: Record<string, GearCell>;
  /** Instructions people wrote in a tool's own file, as prints: enough to see that a rule is in there, not to read them. */
  own: { tools: string[]; path: string; words: string[] }[];
}

type Before = null | { kept: string } | { link: string };
/**
 * What a change did to a settings file. While nobody touched the file since, undo turns exactly
 * that around, so it is the same to the byte. `sum` tells whether anybody did.
 */
interface Patch {
  file: string;
  at: number;
  old: string;
  now: string;
  sum: string;
  /** There was no file before. */
  made?: true;
  dirs?: string[];
}
type Part =
  | { type: 'path'; path: string; before: Before; after: string | null; dirs?: string[] }
  | { type: 'server'; tool: string; name: string; before: unknown; after: unknown; patch?: Patch }
  /** One entry in a list in a settings file: OpenCode only reads the files that stand there. */
  | { type: 'listed'; tool: string; key: string; entry: string; on: boolean; patch: Patch }
  /** T-Cap's entry among the programs a tool starts when an answer ends. */
  | { type: 'hook'; tool: string; before: unknown; after: unknown; patch: Patch }
  /** The whole file, before and after. Null: there was none. */
  | { type: 'rules'; tool: string; before: string | null; after: string | null; dirs: string[] };
/** T-Cap's own things in a tool, not something that was moved there. */
const ownPart = (p: Part) => p.type === 'rules' || p.type === 'listed' || p.type === 'hook' || (p.type === 'server' && p.name === SELF);

/** How to turn something around. */
interface Back {
  /** How to go forward again, should something later fail. */
  again?: (() => unknown)[];
  /** Where to put aside what is there now, instead of deleting it. */
  bin?: string;
  /** See writeWhole. */
  tight?: boolean;
}

/** How a tool on this computer starts T-Cap's client. */
export interface Launch {
  command: string;
  args: string[];
}

/** One line for the shell the tool starts programs with: cmd.exe on Windows, sh elsewhere. */
export function shellLine(parts: string[], platform: NodeJS.Platform = process.platform): string {
  const quoted = platform === 'win32' ? (s: string) => `"${s}"` : (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return parts.map((s) => (/^[\w.\-]+$/.test(s) ? s : quoted(s))).join(' ');
}

interface Move {
  change: GearChange;
  parts: Part[];
  /** Folders T-Cap made that couldn't go yet, because something of the person's is in them. Such a note is no move: there is nothing to undo. */
  dirs?: string[];
  undone?: true;
}

/** Something ready to be written: from a tool, or from T-Cap's library. */
interface Load {
  item: GearItem;
  raw?: string;
  files: { path: string; data: Buffer }[];
  /** Frontmatter only its first tool understands. */
  extras: string[];
  pluginOnly?: boolean;
  fromTool?: string;
}

export interface PutOptions {
  kind: GearKind;
  slug: string;
  to: string;
  /** Which tool to copy it from. Without it, the best copy that isn't in `to`. */
  from?: string;
  /** The things themselves, when they come from T-Cap's library. The first is the one asked for. */
  items?: GearItem[];
  /** Replace a different thing with the same name (it is kept, and undo brings it back). */
  replace?: boolean;
}

export class LocalToolbox {
  private machine: Machine;
  private defs?: { at: number; list: ToolDef[] };
  private prints = new Map<string, { stamp: string; print: string }>();
  private queue: Promise<unknown> = Promise.resolve();
  /** Files as they were before T-Cap's first change to them. */
  private originals: Originals;
  /** …of which these were kept during the move that is being made. */
  private firsts: string[] = [];
  /** What a scan needs from every move, so it doesn't read hundreds of files each time. */
  private known = new Map<string, { stamp: string; undone: boolean; note: boolean; change: GearChange; paths: { path: string; there: boolean }[] }>();

  constructor(
    readonly home: string,
    /** Where T-Cap keeps its own things, e.g. ~/.config/t-cap. */
    readonly configDir: string,
    env: NodeJS.ProcessEnv = process.env,
  ) {
    this.machine = { home, env };
    this.originals = new Originals(path.join(configDir, 'originals'), home);
  }

  private get moves() {
    return path.join(this.configDir, 'moves');
  }

  /** Look again at once which tools are here. */
  forget() {
    this.defs = undefined;
  }

  defsNow(): ToolDef[] {
    // Which tools are installed changes rarely, and looking means reading all of PATH.
    if (!this.defs || Date.now() - this.defs.at > 15_000) this.defs = { at: Date.now(), list: toolDefs(this.machine) };
    return this.defs.list;
  }

  private def(id: string): ToolDef {
    const t = this.defsNow().find((x) => x.id === id);
    if (!t) throw new ToolboxError(404, `There is no tool called “${id}” here`);
    return t;
  }
  /** "Claude Code", or "Claude Code (~/.claude-2)" when there are two. */
  private label(id: string) {
    const t = this.defsNow().find((x) => x.id === id);
    return t ? (t.profile && t.profile !== '~/.claude' ? `${t.name} (${t.profile})` : t.name) : id;
  }
  private show(p: string) {
    const rel = path.relative(this.home, p);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel.replace(/\\/g, '/')}` : p.replace(/\\/g, '/');
  }

  // ───────────── reading ─────────────

  scan(): Scan {
    const { spots, problems, connected } = this.look();
    return {
      tools: this.defsNow().map((t) => ({
        id: t.id,
        name: t.name,
        maker: t.maker,
        status: t.status,
        profile: t.profile,
        places: Object.fromEntries(GEAR_KINDS.map((k) => [k, k === 'rule' ? this.rulesPlace(t) : { path: `~/${placeOf(t, k)}` }])) as AiTool['places'],
      })),
      found: spots.map(({ at: _at, parsed: _p, server: _s, off: _o, ...f }) => f),
      problems,
      connected,
      own: this.instructions().map((o) => ({ tools: o.tools, path: o.path, words: [...o.sections.map(wordsPrint), wordsPrint({ name: '', text: o.sections.map((s) => s.text).join('\n') })] })),
    };
  }

  private look(): { spots: Spot[]; problems: string[]; connected: Record<string, GearCell> } {
    const spots: Spot[] = [];
    const problems: string[] = [];
    const connected: Record<string, GearCell> = {};
    const mine = this.written();
    for (const t of this.defsNow()) {
      if (t.status === 'missing') continue;
      const guard = (where: string, fn: () => void) => {
        try {
          fn();
        } catch (e) {
          problems.push(`${this.show(where)}: ${(e as Error).message.split('\n')[0]}`);
        }
      };
      const add = (s: Omit<Spot, 'tool' | 'path' | 'modified' | 'byTcap'>) => {
        // The first place a tool looks wins, as it does in the tool itself.
        // Your own copies are read before a plugin's.
        if (spots.some((x) => x.tool === t.id && x.kind === s.kind && x.slug === s.slug)) return;
        spots.push({ ...s, tool: t.id, path: this.show(s.at), modified: mtime(s.kind === 'skill' && s.parsed ? path.join(s.at, 'SKILL.md') : s.at), ...(s.kind === 'rule' || mine.has(s.at) ? { byTcap: true as const } : {}) });
      };
      const skillsIn = (dir: string, extra: Partial<Spot> = {}, prefix = '') => {
        for (const name of list(dir)) {
          if (name.startsWith('.')) continue;
          const at = path.join(dir, name);
          const file = path.join(at, 'SKILL.md');
          if (!isFile(file)) continue;
          guard(file, () => {
            const parsed = parseSkill(fs.readFileSync(file, 'utf8'), name);
            const files = this.filesIn(at);
            const stays = parsed.license && /proprietary/i.test(parsed.license) ? 'Its licence keeps it in the tool it came with' : undefined;
            add({ kind: parsed.kind, slug: slugOf(prefix + name), name: parsed.name, description: parsed.description, at, parsed, files: files.length, print: print({ ...parsed, filePrints: files.map((f) => this.printOf(at, f)) }), ...(stays ? { stays } : {}), ...extra });
          });
        }
      };
      const agentsIn = (dir: string, format: 'md' | 'toml', extra: Partial<Spot> = {}) => {
        for (const name of list(dir)) {
          if (name.startsWith('.')) continue;
          const flat = name.endsWith(`.${format}`);
          // Antigravity also takes a folder with an agent.md in it.
          const at = path.join(dir, name);
          const file = flat ? at : path.join(at, 'agent.md');
          if ((!flat && format === 'toml') || !isFile(file)) continue;
          const stem = flat ? name.slice(0, -format.length - 1) : name;
          guard(file, () => {
            const parsed = parseAgent(fs.readFileSync(file, 'utf8'), stem, format);
            add({ kind: 'agent', slug: slugOf(stem), name: parsed.name, description: parsed.description, at, parsed, files: 0, print: print(parsed), ...extra });
          });
        }
      };
      const promptsIn = (dir: string, format: 'claude' | 'cursor' | 'gemini', extra: Partial<Spot> = {}) => {
        const ext = format === 'gemini' ? '.toml' : '.md';
        for (const name of list(dir)) {
          const at = path.join(dir, name);
          if (name.startsWith('.') || !name.endsWith(ext) || !isFile(at)) continue;
          guard(at, () => {
            const parsed = parsePrompt(fs.readFileSync(at, 'utf8'), name.slice(0, -ext.length), format);
            add({ kind: 'prompt', slug: slugOf(parsed.name), name: parsed.name, description: parsed.description, at, parsed, files: 0, print: print(parsed), ...extra });
          });
        }
      };
      const serversIn = (servers: Record<string, unknown>, at: string, extra: Partial<Spot> = {}) => {
        for (const [name, entry] of Object.entries(servers)) {
          const server = readServer(entry);
          if (!server) continue;
          const off = isOff(entry);
          if (name === SELF && !extra.from) {
            if (!off) connected[t.id] = { state: 'same', path: this.show(at), byTcap: true };
            continue;
          }
          const about = server.url ? withoutSecrets(server).url! : [path.basename(server.command!), ...(withoutSecrets(server).args ?? [])].join(' ');
          // {file:…} is OpenCode's own way to take a key from a file: elsewhere it would be sent as it is.
          const stays = JSON.stringify(entry).includes('{file:') ? `It takes a key from a file, in a way only ${t.name} knows` : undefined;
          add({ kind: 'mcp', slug: slugOf(name), name, description: `${off ? 'Switched off. ' : ''}${about.slice(0, 160)}`, at, parsed: null, server, off, ...(stays ? { stays } : {}), files: 0, print: print({ kind: 'mcp', description: '', text: '', server }), ...extra });
        }
      };

      const rulesFrom = (rel: string, extra: Partial<Spot> = {}) =>
        guard(path.join(this.home, rel), () => {
          for (const r of this.rulesIn(rel).rules) {
            const about = r.text.replace(/\s+/g, ' ').slice(0, 160);
            add({ kind: 'rule', slug: r.slug, name: r.name, description: about, at: path.join(this.home, rel), parsed: { kind: 'rule', name: r.name, description: about, text: r.text, raw: '' }, files: 0, print: print({ kind: 'rule', name: r.name, description: '', text: r.text }), words: wordsPrint(r), ...extra });
          }
        });
      if (!('no' in t.rules)) {
        const r = t.rules;
        const twin = this.twin(t);
        const follows = !r.listed || this.isListed(t);
        // Undefined: settings it can't read. That is said once, with the tool servers below.
        if (follows === false)
          guard(path.join(this.home, r.file), () => {
            if (this.rulesIn(r.file).rules.length) problems.push(`${t.name} doesn’t follow your rules right now: ~/${t.mcp.file} no longer lists ${r.listed!.as} under “${r.listed!.key}”. Switch one on again here, and it does.`);
          });
        else if (follows && !this.overridden(r)) rulesFrom(r.file, twin?.isRules ? { through: `${this.label(twin.tool)}’s folder` } : {});
        else if (follows) guard(path.join(this.home, r.file), () => {
          if (this.rulesIn(r.file).rules.length) problems.push(`${t.name} doesn’t follow your rules right now: it reads ~/${r.unless} instead of ~/${r.file} while there is text in it. Empty that file to let them in.`);
        });
        if (r.also) rulesFrom(r.also.file, { through: r.also.through });
        const top = r.head ? read(path.join(this.home, r.file)) : null;
        if (top !== null && parseFrontmatter(top).data.trigger !== 'always_on') problems.push(`${t.name} skips the rules in ~/${r.file}: its first lines no longer say “trigger: always_on”. Put them back, or delete the file and switch the rules on again.`);
      }
      skillsIn(path.join(this.home, t.skills.dir));
      for (const d of t.skills.also ?? []) skillsIn(path.join(this.home, d));
      for (const d of [t.agents.dir, ...(t.agents.also ?? [])]) agentsIn(path.join(this.home, d), t.agents.format);
      if (t.prompts !== 'as-skill') for (const d of [t.prompts.dir, ...(t.prompts.also ?? [])]) promptsIn(path.join(this.home, d), t.prompts.format);
      for (const f of [t.mcp.file, ...(t.mcp.also ?? [])]) guard(path.join(this.home, f), () => serversIn(this.serversIn(t, f), path.join(this.home, f)));
      if (t.hooks && connected[t.id])
        guard(path.join(this.home, t.hooks), () => {
          connected[t.id].saves = false;
          const mine = this.hookIn(t);
          connected[t.id].saves = !!mine && mine.enabled !== false && Array.isArray(mine.Stop) && mine.Stop.length > 0;
        });
      for (const b of t.skills.borrowed ?? []) skillsIn(path.join(this.home, b.dir), { through: b.through });

      if (t.configDir) {
        const base = path.join(this.home, t.configDir);
        for (const account of list(path.join(base, 'skills', 'synced'))) skillsIn(path.join(base, 'skills', 'synced', account), { from: 'claude.ai' });
        for (const plugin of claudePlugins(base)) {
          const extra = { from: `the ${plugin.name} plugin` };
          skillsIn(path.join(plugin.dir, 'skills'), extra);
          agentsIn(path.join(plugin.dir, 'agents'), 'md', extra);
          promptsIn(path.join(plugin.dir, 'commands'), 'claude', extra);
          guard(path.join(plugin.dir, '.mcp.json'), () => {
            const text = read(path.join(plugin.dir, '.mcp.json'));
            if (!text) return;
            const j = parseJsonc(text) as any; // not JSON.parse: what that says about a mistake has a piece of the file in it
            const servers = (j.mcpServers ?? j) as Record<string, unknown>;
            for (const [name, entry] of Object.entries(servers)) serversIn({ [name]: entry }, path.join(plugin.dir, '.mcp.json'), { ...extra, ...(JSON.stringify(entry).includes('CLAUDE_PLUGIN_ROOT') ? { stays: 'It runs from inside its plugin' } : {}) });
          });
        }
      }
    }
    return { spots, problems, connected };
  }

  /** Files that belong to a skill besides SKILL.md. Links inside are left out: they could lead anywhere. */
  private filesIn(dir: string): string[] {
    const out: string[] = [];
    const walk = (rel: string) => {
      for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(r);
        else if (e.isFile() && r !== 'SKILL.md') out.push(r);
        if (out.length > MAX_FILES) return;
      }
    };
    walk('');
    return out;
  }

  private printOf(dir: string, rel: string) {
    const f = path.join(dir, rel);
    const st = fs.statSync(f);
    const stamp = `${st.size}:${st.mtimeMs}`;
    const had = this.prints.get(f);
    if (had?.stamp === stamp) return had.print;
    const p = st.size > MAX_BYTES ? `${rel}:${st.size}` : filePrint(rel, fs.readFileSync(f));
    this.prints.set(f, { stamp, print: p });
    return p;
  }

  private servers(t: ToolDef): Record<string, unknown> {
    // The first file wins where both have one with the same name.
    return Object.assign(
      {},
      ...[t.mcp.file, ...(t.mcp.also ?? [])].reverse().map((f) => {
        try {
          return this.serversIn(t, f);
        } catch (e) {
          throw new ToolboxError(409, `T-Cap left ~/${f} alone, because it can’t read it: ${(e as Error).message.split('\n')[0].replace(/\.$/, '')}. Put that right, and try again.`);
        }
      }),
    );
  }

  private serversIn(t: ToolDef, rel: string): Record<string, unknown> {
    const text = read(path.join(this.home, rel));
    if (!text?.trim()) return {};
    const o = t.mcp.format === 'toml' ? (parseToml(text) as any).mcp_servers : (parseJsonc(text) as any)?.[t.mcp.format === 'opencode' ? 'mcp' : 'mcpServers'];
    if (t.mcp.format === 'opencode') return { ...servers(o, 'enabled'), ...servers(o, 'disabled') };
    return group(o) ?? {};
  }

  /**
   * Where an entry stands in OpenCode's settings, or where a new one goes. It has two ways to
   * write them, `mcp.<name>` and since version 2 `mcp.servers.<name>`, and reads both. T-Cap
   * writes the way the file already does; a file without any gets the first, which every version reads.
   */
  private openCodePlace(t: ToolDef, name: string): { file: string; path: string[]; form: 'enabled' | 'disabled' } {
    const files = [t.mcp.file, ...(t.mcp.also ?? [])].map((file) => ({ file, mcp: (parseJsonc(read(path.join(this.home, file)) ?? '') as any)?.mcp }));
    const at = (file: string, form: 'enabled' | 'disabled') => ({ file, form, path: form === 'enabled' ? ['mcp', name] : ['mcp', 'servers', name] });
    for (const f of files) for (const form of ['disabled', 'enabled'] as const) if (Object.hasOwn(servers(f.mcp, form), name)) return at(f.file, form);
    const newer = files.some((f) => group(f.mcp?.servers) && !readServer(f.mcp.servers));
    return at(t.mcp.file, newer ? 'disabled' : 'enabled');
  }

  private find(kind: GearKind, slug: string, tool: string, spots = this.look().spots) {
    return spots.find((s) => s.kind === kind && s.slug === slug && s.tool === tool);
  }

  /** One thing in full. Keys of tool servers are hidden. */
  read(kind: GearKind, slug: string, tool: string): GearItem & { path: string; from?: string; stays?: string } {
    const s = this.find(kind, slug, tool);
    if (!s) throw new ToolboxError(404, `${this.label(tool)} has no ${WORD[kind]} called “${slug}”`);
    const l = this.load(s);
    return { ...l.item, ...(l.item.server ? { server: withoutSecrets(l.item.server) } : {}), files: l.files.map((f) => toItemFile(f.path, f.data)), path: s.path, from: s.from, stays: s.stays };
  }

  /** One thing with its keys, for T-Cap's own encrypted store on this same computer. */
  carry(kind: GearKind, slug: string, tool: string): GearItem {
    const s = this.find(kind, slug, tool);
    if (!s) throw new ToolboxError(404, `${this.label(tool)} has no ${WORD[kind]} called “${slug}”`);
    const l = this.load(s);
    return { ...l.item, ...(l.files.length ? { files: l.files.map((f) => toItemFile(f.path, f.data)) } : {}) };
  }

  private load(s: Spot): Load {
    const item: GearItem = { kind: s.kind, slug: s.slug, name: s.name, description: s.kind === 'mcp' ? '' : s.description, text: s.parsed?.text ?? '', ...(s.server ? { server: s.server } : {}) };
    const files = s.kind === 'skill' ? this.filesIn(s.at) : [];
    const loaded = files.map((f) => ({ path: f, data: fs.readFileSync(path.join(s.at, f)) }));
    checkSize(s.name, loaded);
    const known = s.kind === 'agent' && s.parsed && !s.at.endsWith('.toml') ? Object.keys(parseFrontmatter(s.parsed.raw).data).filter((k) => !['name', 'description'].includes(k)) : [];
    return { item, raw: s.parsed?.raw, files: loaded, extras: known, pluginOnly: !!s.parsed?.raw.includes('CLAUDE_PLUGIN_ROOT'), fromTool: s.tool };
  }

  // ───────────── moving ─────────────

  /** One at a time: two moves into the same file at once would lose one. */
  private inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  /** One move: all of it, or nothing. When it can't be done, it says why and what to do. */
  private async moving(make: (w: Move, notes: string[]) => Promise<Omit<GearChange, 'id' | 'at' | 'paths' | 'notes'>>): Promise<GearChange> {
    const w = this.start();
    const notes: string[] = [];
    try {
      return this.finish(w, { ...(await make(w, notes)), notes });
    } catch (e) {
      throw this.failed(e, await this.rollBack(w));
    }
  }

  private failed(e: unknown, stuck: string[]): unknown {
    const said = saidPlainly(e, (f) => this.show(f));
    if (stuck.length) return new ToolboxError(500, `${said?.message ?? `${(e as Error).message}.`} And T-Cap couldn’t put back ${stuck.join(', ')}. How it was is in ${this.show(this.configDir)}, under “originals” and “moves”.`);
    return said ? (said === e ? e : new ToolboxError(said.status, `${said.message} Nothing was changed.`)) : e;
  }

  put(o: PutOptions): Promise<GearChange> {
    return this.inTurn(async () => {
      const t = this.def(o.to);
      if (t.status === 'missing') throw new ToolboxError(409, `${t.name} isn’t on this computer`);
      const { spots } = this.look();
      let loads: Load[];
      if (o.items?.length) loads = o.items.map(fromLibrary);
      else {
        const have = spots.filter((s) => s.kind === o.kind && s.slug === o.slug && s.tool !== o.to);
        const s = o.from ? this.find(o.kind, o.slug, o.from, spots) : (have.find((x) => !x.stays && !x.from) ?? have.find((x) => !x.stays) ?? have[0]);
        if (!s) throw new ToolboxError(404, `No ${WORD[o.kind]} called “${o.slug}” was found${o.from ? ` in ${this.label(o.from)}` : ''}`);
        if (s.stays) throw new ToolboxError(409, `${s.name} can’t be copied: ${s.stays.charAt(0).toLowerCase()}${s.stays.slice(1)}.`);
        loads = [this.load(s)];
      }
      return this.moving(async (w, notes) => {
        for (const [i, l] of loads.entries()) await this.write(w, t, l, spots, i === 0 ? !!o.replace : false, i > 0, notes);
        return { action: 'put', tool: t.id, text: `${loads[0].item.name} is in ${this.label(t.id)}`, items: loads.map((l) => ({ kind: l.item.kind, slug: l.item.slug, name: l.item.name })) };
      });
    });
  }

  /** Everything one tool has and another doesn't. Nothing in the other is replaced. */
  putAll(o: { from: string; to: string; plugins?: boolean }): Promise<GearChange> {
    return this.inTurn(async () => {
      const t = this.def(o.to);
      if (t.status === 'missing') throw new ToolboxError(409, `${t.name} isn’t on this computer`);
      const { spots } = this.look();
      const todo = missingFrom(spots, o.from, o.to, !!o.plugins) as Spot[];
      if (!todo.length) throw new ToolboxError(409, `${this.label(o.to)} already has everything ${this.label(o.from)} has`);
      const n = todo.length;
      return this.moving(async (w, notes) => {
        for (const s of todo) {
          if (s.kind !== 'rule') await this.write(w, t, this.load(s), spots, false, false, notes);
          else {
            // The other things still go: a tool that can't take rules can take skills.
            const why = await this.ifItCan(w, () => this.putRule(w, t, this.load(s).item, false, notes));
            if (why && !notes.includes(why)) notes.push(why);
          }
        }
        return { action: 'put', tool: t.id, text: `${n === 1 ? todo[0].name : `${n} things from ${this.label(o.from)}`} ${n === 1 ? 'is' : 'are'} in ${this.label(o.to)}`, items: todo.map((s) => ({ kind: s.kind, slug: s.slug, name: s.name })) };
      });
    });
  }

  take(o: { kind: GearKind; slug: string; tool: string }): Promise<GearChange> {
    return this.inTurn(async () => {
      const t = this.def(o.tool);
      const { spots } = this.look();
      const s = this.find(o.kind, o.slug, o.tool, spots);
      if (o.kind === 'rule') return this.takeRule(t, o.slug, spots);
      if (!s) throw new ToolboxError(404, `${this.label(o.tool)} has no ${WORD[o.kind]} called “${o.slug}”`);
      if (s.through) throw new ToolboxError(409, `${t.name} reads this from ${s.through}. Take it out there, and it is gone from both.`);
      if (s.from) throw new ToolboxError(409, `${s.name} comes with ${s.from}. Turn it off in ${t.name} itself.`);
      return this.moving(async (w, notes) => {
        if (o.kind === 'mcp') await this.setServer(w, t, s.name, null);
        else {
          // Another tool's copy may be a link to this one: give it a copy of its own first.
          for (const other of spots) {
            if (other === s || other.through || !isLink(other.at) || !samePath(real(other.at), real(s.at)) || isLink(s.at)) continue;
            this.replace(w, other.at, (to) => copyTree(real(s.at)!, to));
            notes.push(`${this.label(other.tool)} keeps its own copy.`);
          }
          this.replace(w, s.at, null);
          for (const x of spots) if (x.through && samePath(x.at, s.at)) notes.push(`It is gone from ${this.label(x.tool)} too, which reads the same folder.`);
        }
        return { action: 'take', tool: t.id, text: `${s.name} is out of ${this.label(t.id)}`, items: [{ kind: s.kind, slug: s.slug, name: s.name }] };
      });
    });
  }

  /**
   * Plug T-Cap itself into a tool, or take it out: its memory, and "use T-Cap" from inside it.
   * `saves`: the tool also saves by itself where you stop, if it can.
   */
  connect(tool: string, launch: Launch | null, o: { saves?: boolean } = {}): Promise<GearChange> {
    return this.inTurn(async () => {
      const t = this.def(tool);
      if (t.status === 'missing') throw new ToolboxError(409, `${t.name} isn’t on this computer`);
      return this.moving(async (w, notes) => {
        await this.setServer(w, t, SELF, launch);
        if (!launch) this.setHook(w, t, null);
        else if (o.saves && t.hooks) {
          // Its memory works without this, so a settings file T-Cap can't change doesn't stop the rest.
          const why = await this.ifItCan(w, () => this.setHook(w, t, launch));
          notes.push(why ? `It won’t save by itself where you stop: ${why}` : `${t.name} now also saves by itself where you stopped in a project.`);
        }
        return { action: launch ? 'put' : 'take', tool, text: launch ? `T-Cap is connected to ${this.label(tool)}` : `T-Cap is no longer connected to ${this.label(tool)}`, items: [{ kind: 'mcp', slug: SELF, name: 'T-Cap' }] };
      });
    });
  }

  /** Only that part: does a tool that is connected save by itself where you stop? */
  saving(tool: string, launch: Launch | null): Promise<GearChange> {
    return this.inTurn(async () => {
      const t = this.def(tool);
      if (!t.hooks) throw new ToolboxError(409, `${t.name} can’t save by itself where you stop. Ask it to “save where I stopped” instead.`);
      if (launch && !this.servers(t)[SELF]) throw new ToolboxError(409, `Connect T-Cap to ${this.label(tool)} first`);
      return this.moving(async (w) => {
        this.setHook(w, t, launch);
        return { action: launch ? 'put' : 'take', tool, text: launch ? `${this.label(tool)} saves by itself where you stop` : `${this.label(tool)} no longer saves by itself where you stop`, items: [{ kind: 'mcp', slug: SELF, name: 'T-Cap' }] };
      });
    });
  }

  /** T-Cap's entry in the tool's list of programs to start, as it is now. */
  private hookIn(t: ToolDef): { enabled?: unknown; Stop?: unknown } | null {
    const all = t.hooks && (parseJsonc(readText(path.join(this.home, t.hooks)) ?? '') as Record<string, unknown> | null);
    return ((all && all[SELF]) || null) as { enabled?: unknown; Stop?: unknown } | null;
  }

  private setHook(w: Move, t: ToolDef, launch: Launch | null) {
    if (!t.hooks || (!launch && !exists(path.join(this.home, t.hooks)))) return;
    // The same client the tool starts for memory, asked for something else.
    const after = launch && { Stop: [{ type: 'command', command: shellLine([launch.command, launch.args[0], 'stopped', '--client', t.id], this.machine.platform), timeout: 20 }] };
    let before: unknown = null;
    const patch = this.edit(t.hooks, (text) => {
      before = (parseJsonc(text) as Record<string, unknown> | null)?.[SELF] ?? null;
      return stable(before) === stable(after) ? text : editJson(text, [SELF], after ?? undefined);
    });
    if (stable(before) === stable(after)) return;
    w.parts.push({ type: 'hook', tool: t.id, before, after, patch });
    w.change.paths.push(`~/${t.hooks} (${SELF})`);
  }

  /** The file or folder this gets in this tool. */
  private placeFor(t: ToolDef, item: GearItem): string {
    const asSkill = item.kind === 'skill' || (item.kind === 'prompt' && t.prompts === 'as-skill');
    const ext = asSkill ? '' : item.kind === 'agent' ? `.${t.agents.format}` : (t.prompts as { format: string }).format === 'gemini' ? '.toml' : '.md';
    return path.join(this.home, placeOf(t, item.kind as Exclude<GearKind, 'rule'>), item.slug + ext);
  }

  private async write(w: Move, t: ToolDef, l: Load, spots: Spot[], replace: boolean, optional: boolean, notes: string[]) {
    const { item } = l;
    if (!item.slug || slugOf(item.slug) !== item.slug) throw new ToolboxError(400, `“${item.name}” has no name a file can have`);
    if (item.kind === 'rule') return this.putRule(w, t, item, replace, notes);
    const there = this.find(item.kind, item.slug, t.id, spots);
    const mine = there && !there.from && !there.through ? there : undefined;
    const note = (s: string) => void (notes.includes(s) || notes.push(s));
    const samePrint = there?.print === printOfLoad(l);
    const otherKeys = item.kind === 'mcp' && there && !there.from && keysDiffer(there.server, item.server);
    if (there && samePrint && !otherKeys) {
      if (there.off && !optional) note(`${t.name} has ${item.name}, but it is switched off there. Switch it on in ${t.name}, or in ~/${t.mcp.file}.`);
      else if (!optional) note(there.through ? `${t.name} already reads it, from ${there.through}.` : there.from ? `${t.name} already has it, with ${there.from}.` : `${this.label(t.id)} already has it, and it is the same.`);
      return;
    }

    if (item.kind === 'mcp') {
      const name = mine?.name ?? item.name;
      // Shown to a program without its key, and now it comes back like that: the dots must never be written as if they were the key.
      if (isHidden(item.server)) throw new ToolboxError(409, `T-Cap keeps the key of ${item.name} and doesn’t give it to a program. Drag it into ${this.label(t.id)} on My tools: then the key goes along.`);
      if (this.servers(t)[name] && !replace) {
        throw new ToolboxError(409, otherKeys && samePrint ? `${this.label(t.id)} has ${item.name} already, with another key` : `${this.label(t.id)} has a different ${item.name} already`, { tool: t.id, path: `~/${t.mcp.file}` });
      }
      await this.setServer(w, t, name, item.server!);
      const keys = [...Object.keys(item.server!.env ?? {}), ...Object.keys(item.server!.headers ?? {})];
      const { env, headers, args, url } = item.server!;
      const unset = [...new Set([...Object.values({ ...env, ...headers }).flatMap((v) => /^\$\{(\w+)\}$/.exec(v)?.[1] ?? []), ...[...(args ?? []), url ?? ''].flatMap((v) => [...v.matchAll(/\$\{(\w+)\}/g)].map((m) => m[1]))])];
      if (unset.length) note(`It needs ${unset.join(', ')}: set ${unset.length > 1 ? 'them' : 'it'} on this computer.`);
      else if (keys.length) note(`${keys.join(', ')} came along. Keys only move between tools on this computer.`);
      return;
    }

    const asSkill = item.kind === 'skill' || (item.kind === 'prompt' && t.prompts === 'as-skill');
    const at = mine?.at ?? this.placeFor(t, item);
    if (exists(at)) {
      if (!replace) {
        if (optional) return note(`${this.label(t.id)} keeps its own ${item.name}, which is different.`);
        throw new ToolboxError(409, `${this.label(t.id)} has a different ${mine ? item.name : `thing called ${item.slug}`} already`, { tool: t.id, path: this.show(at) });
      }
    }
    if (asSkill) {
      checkSize(item.name, l.files);
      this.replace(w, at, (to) => {
        fs.mkdirSync(to, { recursive: true });
        fs.writeFileSync(path.join(to, 'SKILL.md'), skillFile(item, l.raw));
        for (const f of l.files) {
          const file = path.join(to, ...safeParts(f.path));
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, f.data);
        }
      });
      for (const other of this.defsNow()) if (other.id !== t.id && other.status === 'ready' && other.skills.borrowed?.some((b) => b.dir === t.skills.dir)) note(`${this.label(other.id)} reads the same folder, so it has it too.`);
      if (l.pluginOnly) note(`${item.name} mentions its plugin’s own folder, so parts of it may only work in Claude Code.`);
    } else {
      const from = l.fromTool ? this.defsNow().find((x) => x.id === l.fromTool) : undefined;
      const sameFormat = l.raw !== undefined && !!from && from.name === t.name;
      const text = sameFormat ? l.raw! : item.kind === 'agent' ? agentFile(item, t.agents.format, t.agents.top) : promptFile(item, (t.prompts as { format: 'claude' | 'cursor' | 'gemini' }).format);
      this.replace(w, at, (to) => {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, text);
      });
      if (!sameFormat && l.extras.length && from) note(`${item.name}’s ${from.name} settings (${l.extras.join(', ')}) stay behind: ${t.name} has its own.`);
    }
  }

  // ───────────── rules ─────────────

  /**
   * One set of rules in every tool, as one move with one undo. `every`: into each tool that is
   * ready. Otherwise only where the rule `was` is now: changed, or taken out when nothing takes
   * its place. A tool that can't take it says why in the notes, and the others still get it.
   */
  rules(o: { items?: GearItem[]; was?: string; name?: string; every?: boolean }): Promise<GearChange> {
    return this.inTurn(async () => {
      const items = (o.items ?? []).map(checkRule);
      const tools = this.defsNow().filter((t) => !('no' in t.rules) && (o.every ? t.status === 'ready' : t.status !== 'missing'));
      // A tool that reads another's file too comes after it: by then it may follow the rule already.
      tools.sort((a, b) => Number('also' in a.rules) - Number('also' in b.rules));
      return this.moving(async (w, notes) => {
        for (const t of tools) {
          const why = await this.ifItCan(w, () => {
            if (o.every) for (const i of items) this.putRule(w, t, i, false, notes, true);
            else this.setRules(w, t, (now) => (now.some((r) => r.slug === o.was) ? now.flatMap((r) => (r.slug === o.was ? items.map(asRule) : items.some((i) => i.slug === r.slug) ? [] : [r])) : now));
          });
          if (why) notes.push(`${this.label(t.id)}: ${why}`);
        }
        const got = [...new Set(w.parts.flatMap((p) => (p.type === 'rules' && (o.every || p.before !== p.after) ? [this.label(p.tool)] : [])))];
        const where = got.length > 3 ? `${got.length} tools` : got.join(', ').replace(/, ([^,]*)$/, ' and $1');
        const what = items.length > 1 ? `${items.length} rules` : (items[0]?.name ?? o.name ?? o.was ?? 'The rule');
        const text = !got.length ? what : o.every ? `${what} ${items.length > 1 ? 'are' : 'is'} in ${where}` : items.length ? `${what} is changed in ${where}` : `${what} is out of ${where}`;
        return { action: o.every || items.length ? 'put' : 'take', tool: 'all', text, items: items.length ? items.map((i) => ({ kind: 'rule' as const, slug: i.slug, name: i.name })) : [{ kind: 'rule' as const, slug: o.was ?? '', name: what }] };
      });
    });
  }

  /** What people wrote for their tools themselves, file by file. Only read when they ask, or as prints. */
  instructions(): OwnInstructions[] {
    const out: (OwnInstructions & { real: string })[] = [];
    for (const t of this.defsNow()) {
      if (t.status === 'missing') continue;
      const r = t.rules;
      const over = 'no' in r ? undefined : r.unless;
      const instead = !!over && this.overridden(r as RulesPlace);
      for (const place of t.instructions) {
        if (over && (place === over) !== instead) continue; // Codex reads one of the two
        const files = place.endsWith('/') ? list(path.join(this.home, place)).filter((f) => f.endsWith('.md')).map((f) => place + f) : [place];
        for (const rel of files) {
          if (!('no' in r) && r.head !== undefined && rel === r.file) continue; // T-Cap's own
          const file = path.join(this.home, rel);
          const real = whereIs(file);
          const had = out.find((o) => samePath(o.real, real));
          if (had) {
            if (!had.tools.includes(t.id)) had.tools.push(t.id);
            continue;
          }
          const text = isFile(file) && fs.statSync(file).size < 256 * 1024 ? read(file) : null;
          if (!text?.trim()) continue;
          // Rules for some files only, or only when asked: not something for every tool, always.
          const top = place.endsWith('/') ? parseFrontmatter(text).data : {};
          if (top.paths || (top.trigger && top.trigger !== 'always_on')) continue;
          const found = sections(text, `Rules from ${t.name}`).map((s) => {
            const refs = [...s.text.replace(/`[^`]*`/g, '').matchAll(/(?:^|\s)(@[\w~./\\-]*\.\w+)/g)].map((m) => m[1]);
            return { ...s, ...(refs.length ? { refs } : {}) };
          });
          if (found.length) out.push({ tools: [t.id], path: this.show(file), sections: found, real });
        }
      }
    }
    return out.map(({ real: _real, ...o }) => o);
  }

  private rulesPlaceOf(tool: string): RulesPlace {
    const r = this.def(tool).rules;
    if ('no' in r) throw new ToolboxError(409, `${r.no}.`);
    return r;
  }

  private overridden = (r: RulesPlace) => !!r.unless && !!read(path.join(this.home, r.unless))?.trim();

  /** The same file under two names, e.g. AGENTS.md linked to CLAUDE.md, or one profile's folder linked to another's. */
  private twin(t: ToolDef): { tool: string; file: string; isRules: boolean } | null {
    if ('no' in t.rules) return null;
    const mine = t.rules.file;
    const here = whereIs(path.join(this.home, mine));
    const base = real(this.home) ?? this.home;
    const defs = this.defsNow();
    for (const o of defs) {
      if (o.id === t.id) continue;
      const theirs = 'no' in o.rules ? undefined : o.rules.file;
      for (const f of [theirs, ...o.instructions.filter((x) => !x.endsWith('/'))])
        if (f && f !== mine && samePath(whereIs(path.join(this.home, f)), here)) {
          // Of two linked profiles, one is where T-Cap writes: the one that isn't the link, else the first.
          if (f === theirs && (samePath(here, path.join(base, mine)) || (!samePath(here, path.join(base, f)) && defs.indexOf(t) < defs.indexOf(o)))) continue;
          return { tool: o.id, file: f, isRules: f === theirs };
        }
    }
    return null;
  }

  /** Where rules go in this tool, or why it can't be given any right now. */
  private rulesPlace(t: ToolDef): { path: string } | { no: string } {
    const r = t.rules;
    if ('no' in r) return { no: r.no };
    if (this.overridden(r)) return { no: `${t.name} reads ~/${r.unless} instead of ~/${r.file} while there is text in it. Empty that file, and ${t.name} can have your rules` };
    const twin = this.twin(t);
    if (twin?.isRules) return { no: `~/${r.file} is a link to ${this.label(twin.tool)}’s. Switch the rule on there, and both follow it` };
    if (twin) return { no: `~/${r.file} and ~/${twin.file} are the same file, so a rule would reach ${this.label(twin.tool)} twice. Give ${t.name} a file of its own, and it can have your rules` };
    if (r.listed)
      try {
        this.lists(t);
      } catch (e) {
        return { no: (e as Error).message.replace(/\.$/, '') };
      }
    if (isLink(path.join(this.home, r.file)) && !real(path.join(this.home, r.file))) return { no: `~/${r.file} is a link that leads nowhere. Remove it, and ${t.name} can have your rules` };
    return { path: `~/${r.file}` };
  }

  /** A file and the rules in it. One that can't be read as text is never taken for an empty one. */
  private rulesIn(rel: string): { text: string | null; rules: RuleText[] } {
    const file = path.join(this.home, rel);
    let raw: Buffer | null = null;
    try {
      raw = fs.readFileSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new ToolboxError(409, `~/${rel} can’t be read, so T-Cap left it alone`);
    }
    if (!raw) return { text: null, rules: [] };
    if (!isText(raw)) throw new ToolboxError(409, `~/${rel} isn’t saved as plain text (UTF-8), so T-Cap left it alone. Save it as UTF-8 and try again`);
    const text = raw.toString('utf8');
    try {
      return { text, rules: readRules(text) };
    } catch (e) {
      if (!(e instanceof BrokenMarks)) throw e;
      throw new ToolboxError(409, `~/${rel} was changed by hand: ${e.message}. Take out what is left of that part, and switch your rules on again`);
    }
  }

  /** Change T-Cap's part of a tool's file, and nothing else. False when there was nothing to change. */
  private setRules(w: Move, t: ToolDef, change: (now: RuleText[]) => RuleText[]): boolean {
    const r = this.rulesPlaceOf(t.id);
    const file = path.join(this.home, r.file);
    return again(() => {
      const { text, rules } = this.rulesIn(r.file);
      const next = change(rules);
      if (r.listed) this.setListed(w, t, r.listed, next.length > 0);
      if (stable(next) === stable(rules)) return false;
      // A link stays a link: the file it leads to is emptied, not the link removed.
      const out = withRules(text, next, r.head) ?? (isLink(file) ? (r.head ?? '') : null);
      const size = (s: string | null) => Buffer.byteLength(s ?? '');
      const most = this.mostOf(t, r);
      if (most && size(out) > most && size(out) > size(text)) throw new ToolboxError(409, `${t.name} reads ${kb(most)} of instructions at most, and ~/${r.file} would be ${kb(size(out))}. Make a rule shorter, or switch one off in ${t.name}`);
      const dirs = this.save(file, text, out, r.head !== undefined);
      const had = w.parts.find((p) => p.type === 'rules' && p.tool === t.id);
      if (had?.type === 'rules') had.after = out;
      else {
        w.parts.push({ type: 'rules', tool: t.id, before: text, after: out, dirs });
        w.change.paths.push(this.show(file));
      }
      return true;
    });
  }

  /** OpenCode's settings files with the list of instructions in each. Throws when one can't be read. */
  private lists(t: ToolDef): { file: string; list: unknown[] | undefined }[] {
    const key = (t.rules as RulesPlace).listed!.key;
    return [t.mcp.file, ...(t.mcp.also ?? [])].map((file) => {
      try {
        const v = (parseJsonc(readText(path.join(this.home, file)) ?? '') as any)?.[key];
        if (v !== undefined && !Array.isArray(v)) throw new NotJson(`“${key}” isn’t a list`);
        return { file, list: v as unknown[] | undefined };
      } catch (e) {
        throw new ToolboxError(409, `T-Cap can’t read ~/${file}: ${(e as Error).message}. Put that right, and ${t.name} can have your rules`);
      }
    });
  }

  /** Undefined when the settings can't be read. */
  private isListed(t: ToolDef): boolean | undefined {
    try {
      return this.lists(t).some((f) => f.list?.includes((t.rules as RulesPlace).listed!.as));
    } catch {
      return undefined;
    }
  }

  private setListed(w: Move, t: ToolDef, l: { key: string; as: string }, on: boolean) {
    const all = this.lists(t);
    const has = all.filter((f) => f.list?.includes(l.as));
    if (on && has.length) return;
    for (const { file } of on ? [all.find((f) => f.list) ?? all[0]] : has) {
      const patch = this.edit(file, (text) => editList(text, [l.key], l.as, on));
      w.parts.push({ type: 'listed', tool: t.id, key: l.key, entry: l.as, on, patch });
      w.change.paths.push(`~/${file} (${l.key})`);
    }
  }

  /** The one way into a file that isn't T-Cap's own (`own`: this one is). A copy of it first, the first time. */
  private save(file: string, was: string | null, next: string | null, own = false): string[] {
    const first = !own && this.originals.keep(file);
    try {
      const dirs = swap(file, was, next);
      if (first) this.firsts.push(file);
      return dirs;
    } catch (e) {
      if (first) this.originals.drop(file);
      throw e;
    }
  }

  /** Change a settings file through a function of its text, and remember how to turn that around. */
  private edit(rel: string, change: (text: string) => string): Patch {
    const file = path.join(this.home, rel);
    return again(() => {
      const was = readText(file);
      let next: string;
      try {
        next = change(was ?? '');
      } catch (e) {
        if (e instanceof ToolboxError) throw e;
        throw new ToolboxError(409, `T-Cap left ~/${rel} alone: ${(e as Error).message.split('\n')[0]}. Put that right, and try again.`);
      }
      if (next === (was ?? '')) return patchOf(rel, next, next, []);
      return patchOf(rel, was, next, this.save(file, was, next));
    });
  }

  /** Back to the byte, if the file is still as the change left it. */
  private turnBack(p: Patch | undefined, o: Back = {}): boolean {
    if (!p) return false;
    const file = path.join(this.home, p.file);
    const now = read(file);
    if (now === null || sum(now) !== p.sum) return false;
    this.turn(file, now, p.made ? null : now.slice(0, p.at) + p.old + now.slice(p.at + p.now.length), p.dirs, o);
    return true;
  }
  private turn(file: string, now: string | null, then: string | null, dirs: string[] | undefined, o: Back) {
    if (then !== null || !o.bin) {
      swap(file, now, then, { dirs, tight: o.tight });
      return void o.again?.push(() => swap(file, then, now, { tight: true }));
    }
    // Put aside rather than deleted: bringing it back then needs no room on the disk.
    this.aside(file, o);
    dropDirs(dirs);
  }

  private mostOf(t: ToolDef, r: RulesPlace): number | undefined {
    if (t.id !== 'codex' || !r.limit) return r.limit;
    try {
      const own = (parseToml(read(path.join(this.home, t.mcp.file)) ?? '') as { project_doc_max_bytes?: unknown }).project_doc_max_bytes;
      return typeof own === 'number' && own > 0 ? own : r.limit;
    } catch {
      return r.limit;
    }
  }

  private putRule(w: Move, t: ToolDef, item: GearItem, replace: boolean, notes: string[], quiet = false) {
    item = checkRule(item);
    const note = (s: string) => void (notes.includes(s) || notes.push(s));
    const { spots } = this.look();
    const there = this.find('rule', item.slug, t.id, spots);
    if (there && there.print === print({ ...item, description: '' })) {
      if (!quiet) note(there.through ? `${t.name} follows it already: it reads ${there.through}.` : `${this.label(t.id)} already has it, and it is the same.`);
      return;
    }
    const own = this.ownWith(t, item);
    if (own) return note(`${this.label(t.id)} has it already, in your own ${own.path}.`);
    const place = this.rulesPlace(t);
    if ('no' in place) throw new ToolboxError(409, `${place.no}.`);
    if (there?.through) throw new ToolboxError(409, `${t.name} reads ${there.through}, which has a different “${item.name}”. Change it there.`);
    if (there && !replace) throw new ToolboxError(409, `${this.label(t.id)} has a different ${item.name} already`, { tool: t.id, path: there.path });
    this.setRules(w, t, (now) => (now.some((r) => r.slug === item.slug) ? now.map((r) => (r.slug === item.slug ? asRule(item) : r)) : [...now, asRule(item)]));
    // Whoever reads this file too has it now: once is enough.
    for (const o of this.readers(t)) this.setRules(w, o, (now) => now.filter((r) => r.slug !== item.slug));
  }

  /** Does this tool read the rules by itself, here and now? Then nobody else has to tell it. */
  readsRules(tool: string): boolean {
    const t = this.defsNow().find((x) => x.id === tool);
    if (!t || t.status === 'missing') return false;
    return !('no' in this.rulesPlace(t)) || !!this.twin(t)?.isRules;
  }

  /** Tools that read this one's rules file besides their own. */
  private readers(t: ToolDef) {
    return this.defsNow().filter((o) => o.id !== t.id && o.status !== 'missing' && !('no' in o.rules) && !('no' in t.rules) && o.rules.also?.file === t.rules.file);
  }

  private ownWith(t: ToolDef, item: { name: string; text: string }) {
    const words = wordsPrint(item);
    return this.instructions().find((o) => o.tools.includes(t.id) && (o.sections.some((s) => wordsPrint(s) === words) || wordsPrint({ name: '', text: o.sections.map((s) => s.text).join('\n') }) === words));
  }

  private takeRule(t: ToolDef, slug: string, spots: Spot[]): Promise<GearChange> {
    const s = this.find('rule', slug, t.id, spots);
    if (!s) throw new ToolboxError(404, `${this.label(t.id)} has no rule of T-Cap’s called “${slug}”. If you wrote it in one of its own files, take it out there.`);
    const without = (now: RuleText[]) => now.filter((r) => r.slug !== slug);
    const also = 'no' in t.rules ? undefined : t.rules.also;
    return this.moving(async (w, notes) => {
      if (s.through) {
        const owner = this.defsNow().find((o) => o.id !== t.id && !('no' in o.rules) && samePath(path.join(this.home, o.rules.file), s.at));
        if (!also || !owner) throw new ToolboxError(409, `${t.name} reads this from ${s.through}. Take it out there, and it is gone from both.`);
        if (owner.status !== 'missing') throw new ToolboxError(409, `${t.name} also reads ${s.through}, so it follows what ${owner.name} follows. Switch it off in ${owner.name} first, then here.`);
        this.setRules(w, owner, without); // that tool is gone, its file isn't
      } else {
        this.setRules(w, t, without);
        for (const o of this.readers(t))
          if (spots.some((x) => x.tool === o.id && x.kind === 'rule' && x.slug === slug && x.through) && o.status === 'ready') {
            this.setRules(w, o, (now) => [...without(now), { slug, name: s.name, text: s.parsed!.text }]);
            notes.push(`${this.label(o.id)} keeps it, in a file of its own.`);
          }
      }
      return { action: 'take', tool: t.id, text: `${s.name} is out of ${this.label(t.id)}`, items: [{ kind: 'rule', slug, name: s.name }] };
    });
  }

  /** The rules are as the move left them, whatever happened around them. */
  private sameRules(now: string | null, after: string | null) {
    if (now === after) return true;
    try {
      return now !== null && stable(readRules(now)) === stable(readRules(after ?? ''));
    } catch {
      return false;
    }
  }

  private restoreRules(p: Extract<Part, { type: 'rules' }>, o: Back) {
    const r = this.rulesPlaceOf(p.tool);
    const file = path.join(this.home, r.file);
    again(() => {
      const now = read(file);
      // Untouched since: back to the byte. Otherwise only T-Cap's part goes back, and what you wrote since stays.
      const back = now === p.after ? p.before : withRules(now, readRules(p.before ?? ''), r.head);
      if (back !== now) this.turn(file, now, back, p.dirs, o);
    });
  }

  // ───────────── the disk, with a way back ─────────────

  private start(): Move {
    this.firsts = [];
    const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    return { change: { id, at: new Date().toISOString(), text: '', action: 'put', tool: '', items: [], paths: [], notes: [] }, parts: [] };
  }

  /** Swap what is at a path for something new (or nothing), keeping what was there. */
  private replace(w: Move, at: string, make: ((to: string) => void) | null) {
    this.inBounds(at);
    let made: string | null = null;
    let dirs: string[] = [];
    if (make) {
      // Beside its final place, so putting it there is one step that works or doesn't.
      dirs = makeDirs(path.dirname(at));
      made = path.join(path.dirname(at), `.t-cap-${w.change.id}-${w.parts.length}`);
      try {
        make(made);
      } catch (e) {
        removePath(made);
        dropDirs(dirs);
        throw e;
      }
    }
    let before: Before = null;
    try {
      if (isLink(at)) {
        before = { link: fs.readlinkSync(at) };
        removePath(at);
      } else if (exists(at)) {
        const kept = path.join(this.moves, w.change.id, String(w.parts.length));
        fs.mkdirSync(path.dirname(kept), { recursive: true, mode: 0o700 });
        moveTree(at, kept);
        before = { kept };
      }
      if (made) moveTree(made, at);
    } catch (e) {
      if (made) removePath(made);
      if (before && !exists(at)) this.bringBack(at, before);
      dropDirs(dirs);
      throw e;
    }
    w.parts.push({ type: 'path', path: at, before, after: treePrint(at), dirs });
    w.change.paths.push(this.show(at));
  }

  /** Every path written must be inside the home folder, in a folder this file knows, and not reached through a link. */
  private inBounds(at: string) {
    const rel = path.relative(this.home, at).replace(/\\/g, '/');
    const ok = this.defsNow().some((t) => [t.skills.dir, ...(t.skills.also ?? []), t.agents.dir, ...(t.agents.also ?? []), ...(t.prompts === 'as-skill' ? [] : [t.prompts.dir, ...(t.prompts.also ?? [])])].some((d) => rel.startsWith(`${d}/`) && !rel.slice(d.length + 1).includes('/')));
    if (!ok || rel.split('/').includes('..')) throw new ToolboxError(400, `${this.show(at)} isn’t a place T-Cap writes to`);
  }

  private async setServer(w: Move, t: ToolDef, name: string, server: NonNullable<GearItem['server']> | null) {
    const mine: Extract<Part, { type: 'server' }>[] = [];
    // OpenCode can have the same name twice, in its two files or its two ways of writing. Gone means all of them.
    for (let i = 0; i < (server ? 1 : 4); i++) {
      const before = this.servers(t)[name] ?? null;
      const place = t.mcp.format === 'opencode' ? this.openCodePlace(t, name) : null;
      const rel = place?.file ?? t.mcp.file;
      const entry = !server ? null : place ? openCodeEntry(server, place.form) : t.mcp.format === 'toml' ? codexEntry(server) : t.id === 'cursor' ? cursorEntry(server) : serverEntry(server, t.mcp.format as 'claude' | 'json', t.mcp.urlKey);
      if (before && entry && stable(before) === stable(entry)) return;
      if (!before && !entry) break;
      const patch = await this.setEntry(t, name, entry);
      const after = this.servers(t)[name] ?? null;
      const part: Part = { type: 'server', tool: t.id, name, before, after, ...(patch ? { patch } : {}) };
      mine.push(part);
      w.parts.push(part);
      const said = `~/${rel} (${name})`;
      if (!w.change.paths.includes(said)) w.change.paths.push(said);
    }
    const now = this.servers(t)[name] ?? null;
    if (!!now !== !!server) throw new ToolboxError(500, `${t.name} didn’t keep the change to ~/${t.mcp.file}`);
    for (const p of mine) p.after = now;
  }

  /**
   * Another entry, or none, all of it or nothing. Claude Code's own command takes the old one out before
   * the new one goes in, and in between the disk can be full. Then the old one comes back.
   */
  private async setEntry(t: ToolDef, name: string, entry: unknown): Promise<Patch | undefined> {
    const was = this.servers(t)[name] ?? null;
    const isBack = () => {
      try {
        return stable(this.servers(t)[name] ?? null) === stable(was);
      } catch {
        return false;
      }
    };
    try {
      return await this.changeEntry(t, name, entry);
    } catch (e) {
      if (isBack()) throw e;
      await this.changeEntry(t, name, was).catch(() => {});
      if (isBack()) throw e;
      const kept = path.join(this.moves, `kept-${crypto.randomBytes(4).toString('hex')}.txt`);
      const why = `${inWords(e)} And T-Cap couldn’t put ${name} back in ~/${t.mcp.file}.`;
      try {
        fs.mkdirSync(this.moves, { recursive: true, mode: 0o700 });
        writeWhole(kept, `${JSON.stringify({ [name]: was }, null, 2)}\n`, { mode: 0o600 });
      } catch {
        throw new ToolboxError(500, why);
      }
      throw new ToolboxError(500, `${why} It is in ${this.show(kept)}, as it was.`);
    }
  }

  /** Without a patch, the tool's own command did it, or a part of it. */
  private async changeEntry(t: ToolDef, name: string, entry: unknown): Promise<Patch | undefined> {
    let asked = false;
    if (t.mcp.format === 'claude') {
      // Claude Code rewrites this file while it runs, so its own command makes the change when it can.
      const bin = /^[\w.-]+$/.test(name) ? onPath('claude', this.machine) : null;
      if (bin) {
        asked = true;
        const file = path.join(this.home, t.mcp.file);
        if (this.originals.keep(file)) this.firsts.push(file);
        const env: NodeJS.ProcessEnv = { ...this.machine.env, HOME: this.home, USERPROFILE: this.home, CLAUDE_CONFIG_DIR: path.join(this.home, t.configDir!) };
        if (t.configDir === '.claude') delete env.CLAUDE_CONFIG_DIR;
        if (this.servers(t)[name]) await run(bin, ['mcp', 'remove', '--scope', 'user', name], env);
        if (!entry && !this.servers(t)[name]) return;
        // From stdin: an entry can hold a key, and arguments are visible to every program.
        if (entry && (await run(bin, ['mcp', 'add-json', '--scope', 'user', name, '-'], env, JSON.stringify(entry))).ok && this.servers(t)[name]) return;
      }
    }
    if (t.mcp.format === 'toml') return this.edit(t.mcp.file, (text) => editTomlServer(text, name, entry as Record<string, unknown> | null));
    const at = t.mcp.format === 'opencode' ? this.openCodePlace(t, name) : { file: t.mcp.file, path: ['mcpServers', name] };
    const patch = this.edit(at.file, (text) => editJson(text, at.path, entry ?? undefined));
    return asked ? undefined : patch;
  }

  private finish(w: Move, c: Omit<GearChange, 'id' | 'at' | 'paths'>): GearChange {
    w.change = { ...w.change, ...c };
    if (!w.parts.length) return w.change;
    // A file T-Cap made has no copy: there was nothing to keep.
    const kept = this.firsts.filter((f) => this.originals.copyOf(f));
    const n = kept.length;
    // Said once for each file, the first time T-Cap changes it.
    if (n) w.change.notes = [...c.notes, n === 1 ? `T-Cap kept a copy of ${this.show(kept[0])} as it was: ${this.show(this.originals.copyOf(kept[0])!)}.` : `T-Cap kept a copy of ${n} files as they were, in ${this.show(this.originals.dir)}.`];
    this.record(w);
    try {
      this.tidy();
    } catch {
      /* another day */
    }
    return w.change;
  }

  private record(m: Move) {
    fs.mkdirSync(this.moves, { recursive: true, mode: 0o700 });
    writeWhole(path.join(this.moves, `${m.change.id}.json`), JSON.stringify(m), { mode: 0o600 });
  }

  /** Do this if the tool can take it. If not, whatever it did is turned back, and the reason comes out. */
  private async ifItCan(w: Move, fn: () => unknown): Promise<string | null> {
    const at = { parts: w.parts.length, paths: w.change.paths.length, firsts: this.firsts.length };
    try {
      await fn();
      return null;
    } catch (e) {
      const stuck = await this.rollBack(w, at);
      return inWords(stuck.length ? this.failed(e, stuck) : e);
    }
  }

  /** Turn back what this move did so far. Answers with what it couldn't. */
  private async rollBack(w: Move, to = { parts: 0, paths: 0, firsts: 0 }): Promise<string[]> {
    const stuck: string[] = [];
    for (const p of w.parts.splice(to.parts).reverse())
      try {
        await this.restore(p, { tight: true });
      } catch {
        stuck.push(this.whereIs(p));
      }
    w.change.paths.length = to.paths;
    if (stuck.length) return stuck; // what was kept is needed now
    for (const f of this.firsts.splice(to.firsts)) this.originals.drop(f);
    if (!w.parts.length) {
      fs.rmSync(path.join(this.moves, `${w.change.id}.json`), { force: true });
      fs.rmSync(path.join(this.moves, w.change.id), { recursive: true, force: true });
    }
    return stuck;
  }

  private whereIs(p: Part): string {
    if (p.type === 'path') return this.show(p.path);
    if (p.type === 'listed') return `~/${p.patch.file}`;
    if (p.type === 'hook') return `~/${p.patch.file} (${SELF})`;
    const t = this.defsNow().find((x) => x.id === p.tool);
    if (p.type === 'server') return `~/${p.patch?.file ?? t?.mcp.file ?? ''} (${p.name})`;
    return t && !('no' in t.rules) ? `~/${t.rules.file}` : this.label(p.tool);
  }

  /** Turn one part of a move around. */
  private async restore(p: Part, o: Back = {}) {
    if (p.type === 'server') {
      if (this.turnBack(p.patch, o)) return;
      const t = this.def(p.tool);
      await this.setEntry(t, p.name, p.before);
      return void o.again?.push(() => this.setEntry(t, p.name, p.after));
    }
    if (p.type === 'listed') {
      if (this.turnBack(p.patch, o)) return;
      const patch = this.edit(p.patch.file, (text) => editList(text, [p.key], p.entry, !p.on));
      return void o.again?.push(() => this.turnBack(patch, { tight: true }));
    }
    if (p.type === 'hook') {
      if (this.turnBack(p.patch, o)) return;
      const patch = this.edit(p.patch.file, (text) => editJson(text, [SELF], p.before ?? undefined));
      return void o.again?.push(() => this.turnBack(patch, { tight: true }));
    }
    if (p.type === 'rules') return this.restoreRules(p, o);
    const kept = p.before && 'kept' in p.before ? p.before.kept : null;
    if (kept && !exists(kept)) throw new ToolboxError(409, `What was at ${this.show(p.path)} before is no longer in T-Cap’s folder, so it stays as it is.`);
    if (exists(p.path)) {
      if (o.bin) this.aside(p.path, o);
      else removePath(p.path);
    }
    if (p.before) {
      this.bringBack(p.path, p.before);
      o.again?.push(() => (kept ? moveTree(p.path, kept) : removePath(p.path)));
    } else dropDirs(p.dirs);
  }

  private aside(at: string, o: Back) {
    const to = path.join(o.bin!, `aside-${crypto.randomBytes(3).toString('hex')}`);
    fs.mkdirSync(o.bin!, { recursive: true, mode: 0o700 });
    moveTree(at, to);
    o.again?.push(() => {
      fs.mkdirSync(path.dirname(at), { recursive: true });
      moveTree(to, at);
    });
  }

  /** All of these, or none: when one can't be turned around, the ones before it go forward again. */
  private async restoreAll(parts: Part[], bin: string, then: () => void = () => {}) {
    const forward: Back['again'] = [];
    try {
      for (const p of [...parts].reverse()) await this.restore(p, { again: forward, bin });
      then();
    } catch (e) {
      let stuck = false;
      for (const f of forward.reverse())
        try {
          await f();
        } catch {
          stuck = true;
        }
      throw this.failed(e, stuck ? parts.map((p) => this.whereIs(p)) : []);
    }
  }

  private bringBack(at: string, before: NonNullable<Before>) {
    fs.mkdirSync(path.dirname(at), { recursive: true });
    if ('kept' in before) return moveTree(before.kept, at);
    // A junction, because on Windows an ordinary link needs administrator rights.
    const target = path.resolve(path.dirname(at), before.link);
    fs.symlinkSync(process.platform === 'win32' ? target : before.link, at, isDirectory(target) ? 'junction' : 'file');
  }

  undo(id?: string): Promise<GearChange> {
    return this.inTurn(async () => {
      const m = id ? this.move(id) : this.changes(1).map((c) => this.move(c.id))[0];
      if (!m) throw new ToolboxError(404, 'There is nothing to undo');
      if (m.undone) throw new ToolboxError(409, 'That was undone already');
      for (const p of m.parts)
        if (!this.asLeft(p)) throw new ToolboxError(409, p.type === 'rules' ? `The rules in ${this.whereIs(p)} have changed since, so T-Cap left them as they are` : `${p.type === 'server' ? p.name : this.whereIs(p)} has changed since, so T-Cap left it as it is`);
      const bin = path.join(this.moves, m.change.id);
      await this.restoreAll(m.parts, bin, () => this.record({ ...m, undone: true }));
      fs.rmSync(bin, { recursive: true, force: true }); // what it held is back in its place
      return { ...m.change, action: 'undo', text: `Undone: ${m.change.text}`, notes: [] };
    });
  }

  /** Is this part still as the move left it? */
  private asLeft(p: Part): boolean {
    if (p.type === 'rules') return this.sameRules(read(path.join(this.home, this.rulesPlaceOf(p.tool).file)), p.after);
    if (p.type === 'listed') return true; // one line in a list: put back or taken out, whatever else is there now
    if (p.type === 'server') return stable(this.servers(this.def(p.tool))[p.name] ?? null) === stable(p.after);
    if (p.type === 'hook') return stable(this.hookIn(this.def(p.tool))) === stable(p.after);
    return treePrint(p.path) === p.after;
  }

  private move(id: string): Move | undefined {
    if (!/^[a-z0-9]+-[a-f0-9]{6}$/.test(id)) return undefined;
    try {
      return JSON.parse(read(path.join(this.moves, `${id}.json`)) ?? 'null') ?? undefined;
    } catch {
      return undefined; // damaged: it can't be undone, and mustn't stop the rest
    }
  }

  /** Every move, newest first. */
  private history() {
    const ids = list(this.moves)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.slice(0, -5))
      .sort()
      .reverse();
    return ids.flatMap((id) => {
      const st = fs.statSync(path.join(this.moves, `${id}.json`), { throwIfNoEntry: false });
      if (!st) return [];
      const stamp = `${st.size}:${st.mtimeMs}`;
      let had = this.known.get(id);
      if (had?.stamp !== stamp) {
        const m = this.move(id);
        if (!m) return [];
        had = { stamp, undone: !!m.undone, note: !!m.dirs, change: m.change, paths: m.parts.flatMap((p) => (p.type === 'path' ? [{ path: p.path, there: p.after !== null }] : [])) };
        this.known.set(id, had);
      }
      return [{ id, ...had }];
    });
  }

  /** The latest moves that can still be undone, newest first. */
  changes(limit = 20): GearChange[] {
    return this.history()
      .filter((m) => !m.undone && !m.note)
      .slice(0, limit)
      .map((m) => m.change);
  }

  /** Paths T-Cap wrote that are still there. */
  private written(): Set<string> {
    const seen = new Map<string, boolean>();
    for (const m of this.history()) if (!m.undone) for (const p of m.paths) if (!seen.has(p.path)) seen.set(p.path, p.there);
    return new Set([...seen].filter(([, there]) => there).map(([p]) => p));
  }

  private tidy() {
    let undone = 0;
    this.history().forEach(({ id, ...m }, i) => {
      if (i < KEEP_CHANGES && !(m.undone && ++undone > KEEP_UNDONE)) return;
      this.known.delete(id);
      fs.rmSync(path.join(this.moves, `${id}.json`), { force: true });
      fs.rmSync(path.join(this.moves, id), { recursive: true, force: true });
    });
  }

  // ───────────── T-Cap out of every tool ─────────────

  /** What T-Cap has in the tools right now: what would go, for the question before it does. */
  takeOutPlan(): TakeOutPlan {
    const connected: string[] = [];
    const rules = new Set<string>();
    const rulesIn: string[] = [];
    for (const t of this.defsNow()) {
      try {
        if (this.servers(t)[SELF] || this.hookIn(t)) connected.push(this.label(t.id));
      } catch {
        /* a file it can't read: said when it is tried */
      }
      try {
        const r = 'no' in t.rules ? [] : this.rulesIn(t.rules.file).rules;
        if (r.length) rulesIn.push(this.label(t.id));
        for (const x of r) rules.add(x.name);
      } catch {
        /* the same */
      }
    }
    // The oldest move at a place says how it was, the newest how it is.
    const places = new Map<string, { was: boolean; is: boolean }>();
    for (const { id, undone } of this.history())
      for (const p of (undone ? undefined : this.move(id))?.parts ?? []) {
        if (ownPart(p) || p.type === 'rules' || p.type === 'listed' || p.type === 'hook') continue;
        const at = p.type === 'path' ? this.show(p.path) : `${p.name} in ${this.label(p.tool)}`;
        places.set(at, { was: !!p.before, is: places.get(at)?.is ?? !!p.after });
      }
    const moved = [...places].flatMap(([what, p]) => (p.is || p.was ? [{ what, now: p.was ? (p.is ? ('changes back' as const) : ('comes back' as const)) : ('goes' as const) }] : []));
    return { connected, rules: [...rules], rulesIn, moved, folder: this.show(this.configDir) };
  }

  /**
   * T-Cap out of every tool. The moves are turned back, the newest first, because only that order
   * leads to the bytes there were before T-Cap; then whatever is still T-Cap's own is taken out.
   * One thing that can't go doesn't stop the others, and what stays is said with the reason.
   */
  takeOut(o: { keepMoved?: boolean } = {}): Promise<GearChange> {
    return this.inTurn(async () => {
      const w = this.start();
      const { paths } = w.change;
      const notes: string[] = [];
      const say = (s: string) => void (notes.includes(s) || notes.push(s));
      const trying = async (where: string, fn: () => unknown) => {
        try {
          await fn();
          return true;
        } catch (e) {
          const why = inWords(e);
          say(why.includes(where.replace(/ \(.*\)$/, '')) ? why : `${where}: ${why}`);
          return false;
        }
      };

      await trying('Half-written files', () => this.sweep());
      const goes = (p: Part) => !o.keepMoved || ownPart(p);
      // Folders T-Cap made. What is in them now may have come later than what they were made for.
      const made = new Set<string>();
      for (const { id } of this.history()) {
        const m = this.move(id);
        for (const d of [...(m?.dirs ?? []), ...(m?.parts ?? []).flatMap((p) => ('dirs' in p ? (p.dirs ?? []) : []))]) made.add(d);
      }
      for (const { id, undone } of this.history()) {
        const m = undone ? undefined : this.move(id);
        if (!m) continue;
        const bin = path.join(this.moves, id);
        const rest: Part[] = [];
        for (const p of [...m.parts].reverse()) {
          const where = this.whereIs(p);
          // A second Claude Code whose folder is gone: there is nothing left to take out.
          if (p.type !== 'path' && !this.defsNow().some((t) => t.id === p.tool)) continue;
          if (!goes(p)) rest.unshift(p);
          else if (
            !(await trying(where, async () => {
              if (this.asLeft(p)) {
                await this.restoreAll([p], bin);
                paths.push(where);
              } else if (!ownPart(p) && !this.isBack(p)) {
                rest.unshift(p);
                const kept = p.type === 'path' && p.before && 'kept' in p.before ? ` What was there before T-Cap is in ${this.show(p.before.kept)}.` : '';
                say(`${where} has changed since, so it stays as it is.${kept}`);
              }
            }))
          )
            rest.unshift(p);
        }
        if (rest.length < m.parts.length) await trying(this.show(this.moves), () => this.record(rest.length ? { ...m, parts: rest } : { ...m, undone: true }));
        if (!rest.length) fs.rmSync(bin, { recursive: true, force: true });
      }

      // What no move remembers: an older T-Cap put it there, or someone changed it since.
      for (const t of this.defsNow()) {
        await trying(`~/${t.mcp.file}`, async () => this.servers(t)[SELF] && (await this.setServer(w, t, SELF, null)));
        if (t.hooks) await trying(`~/${t.hooks}`, () => this.setHook(w, t, null));
        if (!('no' in t.rules)) await trying(`~/${t.rules.file}`, () => this.setRules(w, t, () => []));
      }
      for (const f of this.originals.files()) await trying(this.show(f), () => this.originals.settle(f));

      for (const d of [...made].sort((a, b) => b.length - a.length)) dropDirs([d]);
      const dirs = [...made].filter(isDirectory);
      if (dirs.length && o.keepMoved) await trying(this.show(this.moves), () => this.record({ ...w, parts: [], dirs }));
      const still = this.takeOutPlan();
      const did = [...new Set(paths)];
      const inside = [...new Set([...still.connected, ...still.rulesIn])];
      if (!notes.length && !this.changes(1).length) this.originals.startOver(this.originals.files());
      const text = inside.length ? `T-Cap is still in ${inside.join(', ')}` : !did.length && !notes.length ? 'T-Cap isn’t in any of your tools' : notes.length ? 'T-Cap is out of your tools, but some things stayed' : 'T-Cap is out of all your tools';
      if (did.length) notes.push(`Restart the tools that are open. T-Cap’s own folder, ${this.show(this.configDir)}, is still there with the copies it kept${this.changes(1).length ? ', and with what it needs to turn the rest back later.' : ': delete it when you don’t need them.'}`);
      return { ...w.change, action: 'take', tool: 'all', text, items: [], paths: did, notes };
    });
  }

  /** Files T-Cap was still writing when the computer went off. They were never in use. */
  private sweep() {
    const half = /\.t-cap-(?:[0-9a-f]{8}|[a-z0-9]+-[0-9a-f]{6}-\d+)$/;
    for (const t of this.defsNow())
      for (const d of new Set([t.skills.dir, t.agents.dir, ...(t.prompts === 'as-skill' ? [] : [t.prompts.dir]), path.posix.dirname(t.mcp.file), ...('no' in t.rules ? [] : [path.posix.dirname(t.rules.file)])]))
        for (const f of list(path.join(this.home, d))) if (half.test(f)) removePath(path.join(this.home, d, f));
  }

  /** Is it already as it was before the move? Then there is nothing to do, and nothing to say. */
  private isBack(p: Part): boolean {
    if (p.type === 'server') return stable(this.servers(this.def(p.tool))[p.name] ?? null) === stable(p.before);
    if (p.type !== 'path') return false;
    if (!p.before) return !exists(p.path);
    return 'kept' in p.before ? !exists(p.before.kept) : isLink(p.path) && fs.readlinkSync(p.path) === p.before.link;
  }
}

/** The same server with other values for its keys. A name standing for a value (`${KEY}`) is not another key. */
function keysDiffer(a?: GearItem['server'], b?: GearItem['server']) {
  const values = (s?: GearItem['server']) => ({ ...s?.env, ...s?.headers });
  const x = values(a);
  return Object.entries(values(b)).some(([k, v]) => v && !/^\$\{\w+\}$/.test(v) && x[k] !== undefined && x[k] !== v);
}

/** What `to` would get from `from`: only what it doesn't have in any version, and what may be copied. */
export function missingFrom<T extends Found>(found: T[], from: string, to: string, plugins: boolean): T[] {
  const has = new Set(found.filter((s) => s.tool === to).map((s) => `${s.kind}:${s.slug}`));
  return found.filter((s) => s.tool === from && !s.stays && !s.through && (plugins || !s.from) && !has.has(`${s.kind}:${s.slug}`));
}

// ───────────── small helpers ─────────────

const printOfLoad = (l: Load) => print({ ...l.item, filePrints: l.files.map((f) => filePrint(f.path, f.data)) });
const sum = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 32);

/** The one stretch of text that a change replaced. */
function patchOf(file: string, was: string | null, now: string, dirs: string[]): Patch {
  const old = was ?? '';
  let at = 0;
  while (at < old.length && at < now.length && old[at] === now[at]) at++;
  let end = 0;
  while (end < old.length - at && end < now.length - at && old[old.length - 1 - end] === now[now.length - 1 - end]) end++;
  return { file, at, old: old.slice(at, old.length - end), now: now.slice(at, now.length - end), sum: sum(now), ...(was === null ? { made: true as const, dirs } : {}) };
}

const group = (o: unknown): Record<string, unknown> | undefined => (o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : undefined);
/** OpenCode's tool servers in one of its two ways of writing them. */
function servers(mcp: unknown, form: 'enabled' | 'disabled'): Record<string, unknown> {
  const inner = group(group(mcp)?.servers);
  const newer = inner && !readServer(inner) ? inner : undefined;
  return Object.fromEntries(Object.entries((form === 'disabled' ? newer : group(mcp)) ?? {}).filter(([, v]) => readServer(v)));
}

const kb = (n: number) => `${Math.ceil(n / 1024)} KB`;
const asRule = (i: GearItem): RuleText => ({ slug: i.slug, name: i.name, text: i.text });
function checkRule(i: GearItem): GearItem {
  if (i.kind !== 'rule' || !i.name.trim() || !i.slug || slugOf(i.slug) !== i.slug) throw new ToolboxError(400, 'A rule needs a title');
  if (i.text.length > MAX_RULE) throw new ToolboxError(413, `“${i.name}” is too long for a rule (${MAX_RULE.toLocaleString('en')} letters at most)`);
  const c = cleanRule(i.name, i.text);
  if (c.name !== i.name || c.text !== i.text) return { ...i, ...c };
  return i;
}

/** What went wrong with one tool, as the rest of a sentence. */
function inWords(e: unknown): string {
  const m = (saidPlainly(e) ?? (e as Error)).message;
  return /[.!?]$/.test(m) ? m : `${m}.`;
}

/** What is at a path right now, as one short string; null for nothing. */
function treePrint(at: string): string | null {
  if (!exists(at)) return null;
  if (isLink(at)) return `link:${fs.readlinkSync(at)}`;
  const h = crypto.createHash('sha256');
  const walk = (f: string, rel: string) => {
    const st = fs.lstatSync(f);
    if (st.isDirectory()) for (const n of fs.readdirSync(f).sort()) walk(path.join(f, n), `${rel}/${n}`);
    else if (st.isFile()) h.update(`${rel}\0`).update(fs.readFileSync(f)).update('\0');
  };
  walk(at, '');
  return h.digest('hex');
}

/** A path inside a skill, from someone else's list of files: no way out of the folder. */
function safeParts(rel: string): string[] {
  const parts = rel.split(/[\\/]/);
  if (!parts.length || parts.some((p) => !p || p === '.' || p === '..' || /[:*?"<>|\0]/.test(p))) throw new ToolboxError(400, `“${rel}” isn’t a file name T-Cap can write`);
  return parts;
}

function checkSize(name: string, files: { data: Buffer }[]) {
  const bytes = files.reduce((n, f) => n + f.data.length, 0);
  if (files.length > MAX_FILES || bytes > MAX_BYTES) throw new ToolboxError(413, `${name} is too big to copy (${files.length} files, ${Math.round(bytes / 1024 / 1024)} MB)`);
}

function fromLibrary(item: GearItem): Load {
  return { item: { ...item, slug: slugOf(item.slug || item.name), description: oneLine(item.description), text: item.text.replace(/\r\n/g, '\n').trim() }, files: (item.files ?? []).map((f) => ({ path: f.path, data: fromItemFile(f) })), extras: [] };
}

/** Plugins that are installed for every project and turned on. */
function claudePlugins(base: string): { name: string; dir: string }[] {
  try {
    const installed = JSON.parse(read(path.join(base, 'plugins', 'installed_plugins.json')) ?? '{}').plugins ?? {};
    const on = JSON.parse(read(path.join(base, 'settings.json')) ?? '{}').enabledPlugins ?? {};
    return Object.entries(installed).flatMap(([id, v]) => {
      const at = [v].flat().find((x: any) => x?.scope === 'user' && typeof x.installPath === 'string') as { installPath: string } | undefined;
      return at && on[id] === true ? [{ name: id.split('@')[0], dir: at.installPath }] : [];
    });
  } catch {
    return [];
  }
}

function run(bin: string, args: string[], env: NodeJS.ProcessEnv, input = ''): Promise<{ ok: boolean }> {
  return new Promise((resolve) => {
    // A .cmd needs a shell on Windows. Every argument here is a fixed word or a checked name.
    const shell = /\.(cmd|bat)$/i.test(bin);
    const p = spawn(shell ? `"${bin}"` : bin, args, { env, shell, windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'], timeout: 30_000 });
    p.on('error', () => resolve({ ok: false }));
    p.on('close', (code) => resolve({ ok: code === 0 }));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}
