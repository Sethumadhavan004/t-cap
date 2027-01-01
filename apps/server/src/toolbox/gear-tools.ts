/**
 * "Use T-Cap and get the skill I have in Antigravity."
 *
 * What an AI tool can do through T-Cap, from its own chat: see what is in each tool on this
 * computer, use a skill from another one right now, and put it in for good. The same engine as
 * the page in the browser, so a move made here shows up there, and the other way round.
 *
 * It runs in the small program each AI tool launches, so it works even while T-Cap itself is not
 * running.
 */
import type { GearItem, GearKind } from '@t-cap/shared';
import { GEAR_KINDS } from '@t-cap/shared';
import { slugOf, withoutSecrets } from './formats.js';
import { type Found, LocalToolbox, ToolboxError } from './toolbox.js';

export interface GearTool {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, { type: string; description: string; enum?: string[] }>; required?: string[] };
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
}
export interface GearAnswer {
  text: string;
  isError?: boolean;
}

const WORDS: Record<GearKind, [string, string]> = { rule: ['rule', 'rules'], skill: ['skill', 'skills'], agent: ['agent', 'agents'], prompt: ['prompt', 'prompts'], mcp: ['tool server', 'tool servers (MCP)'] };
const kindArg = { type: 'string', description: 'Only this kind. mcp is a tool server.', enum: GEAR_KINDS as string[] };
const TOOL = 'claude-code, codex, antigravity, opencode, cursor or gemini-cli';

export const GEAR_TOOLS: GearTool[] = [
  {
    name: 'whats_in_my_tools',
    title: 'What is in my AI tools',
    description: `Lists the rules, skills, agents, prompts and tool servers the user has in each AI tool on this computer (Claude Code, Codex, Antigravity, OpenCode, Cursor), and in T-Cap. Use when the user asks what they have in another tool, or to find the name of something they want from it.`,
    inputSchema: { type: 'object', properties: { tool: { type: 'string', description: `Only this tool: ${TOOL}, or t-cap.` }, kind: kindArg, search: { type: 'string', description: 'Only things whose name or description has these words.' } } },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'get_from_tool',
    title: 'Use something from another tool',
    description: `Reads a skill, agent, prompt or rule the user has in another AI tool and returns its full instructions, so you can follow them now. Use for "use T-Cap and get the skill I have in Antigravity", "use my code-review skill from Claude Code", or the team's skills in T-Cap. Nothing is installed; to keep it here, use put_in_tool.`,
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: 'Its name, or part of it.' }, from: { type: 'string', description: `Where it is: ${TOOL}, or t-cap. Leave out to look everywhere.` }, kind: kindArg }, required: ['name'] },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'put_in_tool',
    title: 'Copy something into a tool',
    description: `Copies a skill, agent, prompt or tool server from one AI tool on this computer into another, so it is there from the next session on. Use when the user asks to add, copy, install or share something between their tools. Only do it when the user asked for it. Every copy can be undone with undo_last_move.`,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Its name, or part of it.' },
        to: { type: 'string', description: `Where it should go: ${TOOL}. Leave out for the tool you are running in.` },
        from: { type: 'string', description: `Where it is now: ${TOOL}, or t-cap. Leave out to look everywhere.` },
        kind: kindArg,
        replace: { type: 'boolean', description: 'true only after the user agreed to replace a different one with the same name.' },
      },
      required: ['name'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'undo_last_move',
    title: 'Undo the last move',
    description: 'Takes back the last thing T-Cap copied into, or took out of, an AI tool on this computer.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

export const GEAR_INSTRUCTIONS = `T-Cap also knows what the user has in every AI tool on this computer. When they say "use T-Cap" and name a skill, agent or prompt from another tool, call get_from_tool and follow what it returns. When they want it here for good, call put_in_tool. If unsure of the name, call whats_in_my_tools.`;

const LIBRARY = 't-cap';
/** Rules hold in every session of every tool, so no model switches one on or off (SECURITY.md). */
const RULES_ARE_THEIRS = 'Only the user switches rules on or off, on My tools in T-Cap. To propose one, call suggest_rule.';

/** The short name in what someone said. Empty when that would lose letters: レビュー2 is not “2”. */
const slugIn = (what: string) => (/[^\p{ASCII}]/u.test(what.normalize('NFKD').replace(/\p{M}/gu, '')) ? '' : slugOf(what.replace(/^\//, '')));
const isCalled = (f: Found, what: string) => {
  const w = slugIn(what);
  const bare = (s: string) => s.normalize('NFKC').trim().toLowerCase();
  return w ? f.slug === w || slugIn(f.name) === w : bare(f.name) === bare(what);
};

export class GearTools {
  constructor(
    private box: LocalToolbox,
    /** T-Cap's own library, as far as this person may see it. Empty when T-Cap can't be reached. */
    private library: () => Promise<GearItem[]>,
    /** The tool that is asking, e.g. "antigravity". */
    private client: string,
  ) {}

  static has(name: string) {
    return GEAR_TOOLS.some((t) => t.name === name);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<GearAnswer> {
    try {
      const s = (k: string) => (typeof args[k] === 'string' && (args[k] as string).trim() ? (args[k] as string).trim() : undefined);
      const kind = GEAR_KINDS.includes(args.kind as GearKind) ? (args.kind as GearKind) : undefined;
      if (name === 'whats_in_my_tools') return { text: await this.list(s('tool'), kind, s('search')) };
      if (name === 'undo_last_move') {
        // A page a model reads could ask for this too, so it can't be a way to get rid of a rule.
        if (this.box.changes(1)[0]?.items.some((i) => i.kind === 'rule')) return { text: `The last move changed the user’s rules. ${RULES_ARE_THEIRS}`, isError: true };
        return { text: (await this.box.undo()).text };
      }
      const what = s('name');
      if (!what) return { text: 'Say which one: name is needed.', isError: true };
      if (name === 'get_from_tool') return { text: await this.get(what, s('from'), kind) };
      if (name === 'put_in_tool') return { text: await this.put(what, s('from'), s('to'), kind, args.replace === true) };
      return { text: `T-Cap has no tool called ${name}`, isError: true };
    } catch (e) {
      const conflict = e instanceof ToolboxError && e.conflict;
      return { text: `${(e as Error).message}${conflict ? ` (${conflict.path}). Ask the user whether to replace it; if yes, call put_in_tool again with replace: true. The old one is kept, and undo_last_move brings it back.` : ''}`, isError: true };
    }
  }

  /** "Claude", "claude code", "anti-gravity": people don't say ids. */
  private toolId(said: string): string {
    const w = said.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (['tcap', 'library'].includes(w)) return LIBRARY;
    const defs = this.box.defsNow();
    const hit = defs.find((d) => d.id.replace(/[^a-z0-9]/g, '') === w) ?? defs.find((d) => d.name.toLowerCase().replace(/[^a-z0-9]/g, '') === w) ?? defs.find((d) => (w.length > 2 && d.name.toLowerCase().replace(/[^a-z0-9]/g, '').startsWith(w)) || w.startsWith(d.id.replace(/[^a-z0-9]/g, '')));
    if (!hit) throw new ToolboxError(404, `No tool called “${said}”. There are: ${[...defs.filter((d) => d.status !== 'missing').map((d) => d.id), LIBRARY].join(', ')}`);
    return hit.id;
  }
  private name(id: string) {
    if (id === LIBRARY) return 'T-Cap';
    const d = this.box.defsNow().find((x) => x.id === id);
    return d ? (d.profile && d.profile !== '~/.claude' ? `${d.name} (${d.profile})` : d.name) : id;
  }

  private async everything(): Promise<(Found & { item?: GearItem })[]> {
    const lib = await this.library();
    return [...this.box.scan().found, ...lib.map((item) => ({ tool: LIBRARY, kind: item.kind, slug: slugOf(item.slug), name: item.name, description: item.description, print: '', path: 'T-Cap', files: item.files?.length ?? 0, modified: '', item }))];
  }

  private async list(tool?: string, kind?: GearKind, search?: string) {
    const only = tool ? this.toolId(tool) : undefined;
    const words = (search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const all = (await this.everything()).filter((f) => (!only || f.tool === only) && (!kind || f.kind === kind) && words.every((w) => `${f.name} ${f.slug} ${f.description}`.toLowerCase().includes(w)));
    if (!all.length) return `Nothing found${only ? ` in ${this.name(only)}` : ''}${search ? ` for “${search}”` : ''}.`;
    const out: string[] = [];
    for (const id of [...new Set(all.map((f) => f.tool))]) {
      out.push(`${this.name(id)} [${id}]`);
      for (const k of GEAR_KINDS) {
        const some = all.filter((f) => f.tool === id && f.kind === k);
        if (!some.length) continue;
        out.push(`  ${WORDS[k][1]}:`);
        for (const f of some) out.push(`  - ${f.slug}${f.description ? `: ${f.description.slice(0, 140)}` : ''}${f.from ? ` (with ${f.from})` : ''}`);
      }
    }
    return out.join('\n');
  }

  /** The one thing meant, or an error that says what it could have been. */
  private async one(what: string, from?: string, kind?: GearKind, notIn?: string, toWrite = false) {
    const only = from ? this.toolId(from) : undefined;
    const all = (await this.everything()).filter((f) => (!only || f.tool === only) && (!kind || f.kind === kind) && f.tool !== notIn);
    const w = slugIn(what);
    const said = what.toLowerCase().split(/[\s-]+/).filter(Boolean);
    const says = (text: string) => said.length > 0 && said.every((x) => text.toLowerCase().includes(x));
    const byName = (test: (f: Found) => boolean) => all.filter(test);
    const hits = [byName((f) => isCalled(f, what)), byName((f) => !!w && f.slug.includes(w)), byName((f) => says(`${f.slug} ${f.name} ${f.description}`))].find((x) => x.length) ?? [];
    const kinds = [...new Set(hits.map((f) => `${f.kind}:${f.slug}`))];
    // Good enough to read something by, but nothing is written on the strength of a word in a description.
    if (toWrite && hits.length && !hits.some((f) => isCalled(f, what) || (!!w && f.slug.includes(w)) || says(`${f.slug} ${f.name}`))) throw new ToolboxError(404, `Nothing called “${what}”. The closest is ${[...new Set(hits.map((f) => f.slug))].slice(0, 5).join(', ')}: ask the user if that is the one.`);
    if (!hits.length) {
      const some = [...new Set(all.map((f) => f.slug))].slice(0, 25);
      throw new ToolboxError(404, `Nothing called “${what}”${only ? ` in ${this.name(only)}` : ''}.${some.length ? ` There is: ${some.join(', ')}` : ''}`);
    }
    if (kinds.length > 1) throw new ToolboxError(409, `“${what}” could be: ${kinds.map((k) => `${k.split(':')[1]} (${WORDS[k.split(':')[0] as GearKind][0]})`).join(', ')}. Say which.`);
    // A person's own copy before one from a plugin, and one that may be copied before one that may not.
    return hits.sort((a, b) => Number(!!a.stays) - Number(!!b.stays) || Number(!!a.from) - Number(!!b.from) || Number(!!a.through) - Number(!!b.through))[0];
  }

  private async get(what: string, from?: string, kind?: GearKind) {
    const f = await this.one(what, from, kind);
    const item = f.item ?? this.box.read(f.kind, f.slug, f.tool);
    const where = this.name(f.tool);
    if (f.stays) throw new ToolboxError(409, `${f.name} can’t be used outside ${where}: ${f.stays.charAt(0).toLowerCase()}${f.stays.slice(1)}.`);
    if (item.kind === 'mcp') return `${item.name} is a tool server in ${where}, so it has to be set up here before it can be used: put_in_tool does that. Its settings, without keys:\n${JSON.stringify(withoutSecrets(item.server ?? {}), null, 2)}`;
    const head = `The ${WORDS[item.kind][0]} “${item.name}”, from ${where}. ${item.kind === 'prompt' ? 'Do what it says, with what the user gave you in place of {{input}}.' : 'Follow it for what the user asked.'}`;
    let files = '';
    if (item.files?.length) {
      const here = 'path' in item && typeof item.path === 'string' ? item.path.replace(/^~(?=\/)/, this.box.home.replace(/\\/g, '/')) : undefined;
      files = here
        ? `\n\nIts files are in ${here}; read them when the instructions mention them: ${item.files.map((x) => x.path).join(', ')}`
        : `\n\n${item.files.filter((x) => !x.base64).map((x) => `File ${x.path}:\n${x.content.slice(0, 20_000)}`).join('\n\n').slice(0, 60_000)}`;
    }
    return `${head}\n\n---\n${item.description ? `${item.description}\n\n` : ''}${item.text}${files}`;
  }

  private async put(what: string, from: string | undefined, to: string | undefined, kind: GearKind | undefined, replace: boolean) {
    const target = to ? this.toolId(to) : this.client === 'mcp' ? undefined : this.toolId(this.client);
    if (!target || target === LIBRARY) throw new ToolboxError(400, 'Say which tool it should go to, with `to`.');
    if (kind === 'rule') throw new ToolboxError(403, RULES_ARE_THEIRS);
    const f = await this.one(what, from, kind, target, true).catch((e) => {
      // It may only be missing elsewhere because it is already here.
      if (!from && this.box.scan().found.some((x) => x.tool === target && isCalled(x, what))) throw new ToolboxError(409, `${this.name(target)} already has ${what}.`);
      throw e;
    });
    if (f.kind === 'rule') throw new ToolboxError(403, RULES_ARE_THEIRS);
    const c = await this.box.put({ kind: f.kind, slug: f.slug, to: target, replace, ...(f.item ? { items: [f.item] } : { from: f.tool }) });
    if (!c.paths.length) return c.notes.join(' ') || `${this.name(target)} already has ${f.name}.`;
    return [`${c.text}, copied from ${this.name(f.tool)}: ${c.paths.join(', ')}.`, ...c.notes, `Start a new session in ${this.name(target)} to use it.`].join(' ');
  }
}
