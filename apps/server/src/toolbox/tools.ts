/**
 * The AI tools T-Cap can move things between, and where each one keeps its skills, agents,
 * prompts and tool servers. Checked against each vendor's docs on 22 December 2026:
 *
 *   Claude Code   ~/.claude/{skills,agents,commands}, ~/.claude.json            code.claude.com/docs
 *   Codex         ~/.agents/skills, ~/.codex/agents/*.toml, config.toml         learn.chatgpt.com/docs/build-skills
 *   Antigravity   ~/.gemini/config/{skills,agents}, mcp_config.json             antigravity.google/docs/customization-discovery
 *   Cursor        ~/.cursor/{skills,agents,commands}, mcp.json                  cursor.com/docs/skills
 *   Gemini CLI    ~/.gemini/{skills,agents,commands}, settings.json             geminicli.com/docs
 *   OpenCode      ~/.config/opencode/{skills,agents,commands}, opencode.json(c) opencode.ai/docs/{skills,agents,commands,mcp-servers}
 *                 (23 December; also reads ~/.claude/skills and ~/.agents/skills)
 *
 * And its rules, checked on 23 December 2026:
 *
 *   Claude Code   ~/.claude/rules/*.md, no settings at the top needed           code.claude.com/docs/en/memory
 *   Codex         ~/.codex/AGENTS.md, unless AGENTS.override.md has text;       developers.openai.com/codex/guides/agents-md
 *                 32 KiB for all its instructions (project_doc_max_bytes)
 *   Antigravity   ~/.gemini/config/rules/*.md, ignored without `trigger:` at    antigravity.google/docs/rules
 *                 the top; 24,000 bytes a file. Also reads AGENTS.md and
 *                 GEMINI.md in ~/.gemini and ~/.gemini/config
 *   Cursor        in its settings, not in a file: its staff say ~/.cursor/rules cursor.com/docs/rules, forum.cursor.com
 *                 isn't read, its help page says it is
 *   Gemini CLI    ~/.gemini/GEMINI.md                                           geminicli.com/docs
 *   OpenCode      files listed in `instructions` in opencode.json(c). Never     opencode.ai/docs/rules
 *                 its own AGENTS.md: once that exists it stops reading
 *                 ~/.claude/CLAUDE.md
 *
 * And what it starts when an answer ends, checked on 23 December 2026:
 *
 *   Antigravity   ~/.gemini/config/hooks.json, for its app, its editor and agy  antigravity.google/docs/hooks
 *
 * Runs on people's own computers (also inside the standalone client), so it only uses Node.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { GearKind } from '@t-cap/shared';

export interface ToolDef {
  id: string;
  name: string;
  maker: string;
  status: 'ready' | 'settings' | 'missing';
  profile?: string;
  /** Folders are relative to the home folder, with forward slashes. */
  skills: {
    /** Where T-Cap writes. */
    dir: string;
    /** Other folders of its own that it reads. */
    also?: string[];
    /** Folders it reads that belong to another tool. */
    borrowed?: { dir: string; through: string }[];
  };
  agents: { dir: string; format: 'md' | 'toml'; also?: string[]; /** What this tool wants at the top besides a description. */ top?: Record<string, string> };
  /** A tool without a folder for prompts gets them as skills: all of them turn a skill into a slash command. */
  prompts: { dir: string; format: 'claude' | 'cursor' | 'gemini'; also?: string[] } | 'as-skill';
  /** `also`: a second settings file it reads as well, which wins less often. */
  mcp: { file: string; format: 'claude' | 'json' | 'toml' | 'opencode'; urlKey?: 'url' | 'serverUrl' | 'httpUrl'; also?: string[] };
  rules: RulesPlace | { no: string };
  /** Where it reads which programs to start when an answer ends. T-Cap has one entry in there (memory/stopped.ts). */
  hooks?: string;
  /** Where people write instructions for it themselves. T-Cap reads these when asked to, and never changes them. A folder ends in a slash. */
  instructions: string[];
  /** Claude Code only: the profile's config folder, for plugins and for its own command. */
  configDir?: string;
}

export interface RulesPlace {
  file: string;
  /** A file of T-Cap's own starts with this. Without it, T-Cap keeps a marked part of a file that people write. */
  head?: string;
  /** The most the tool reads, in bytes. */
  limit?: number;
  /** While this file has text, the tool reads it instead. */
  unless?: string;
  /** A file of another tool that this one reads too, so a rule in there is here already. */
  also?: { file: string; through: string };
  /** The tool only reads the file when it stands in this list, in its settings file. */
  listed?: { key: string; as: string };
}

export interface Machine {
  home: string;
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

const SHARED_SKILLS = '.agents/skills';
const GEMINI_MD = '.gemini/GEMINI.md';

/**
 * OpenCode's folder, relative to the home folder: ~/.config/opencode, on Windows too, or the same
 * under XDG_CONFIG_HOME when that is somewhere in the home folder.
 */
function openCodeDir(m: Machine) {
  const x = m.env.XDG_CONFIG_HOME && path.relative(m.home, path.resolve(m.env.XDG_CONFIG_HOME)).replace(/\\/g, '/');
  return x && !x.startsWith('..') && !path.isAbsolute(x) ? `${x}/opencode` : '.config/opencode';
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Is this command on PATH? Looks, never runs it: a scan has to be instant. */
export function onPath(bin: string, m: Machine): string | null {
  const win = (m.platform ?? process.platform) === 'win32';
  const dirs = (m.env.PATH ?? m.env.Path ?? '').split(win ? ';' : ':').filter(Boolean);
  for (const d of dirs)
    for (const ext of win ? ['.exe', '.cmd', '.bat', ''] : ['']) {
      const f = path.join(d.replace(/^"|"$/g, ''), bin + ext);
      try {
        if (fs.statSync(f).isFile()) return f;
      } catch {
        /* not here */
      }
    }
  return null;
}

/** An app that isn't a command: its usual install folder. */
function app(name: string, m: Machine) {
  const p = m.platform ?? process.platform;
  if (p === 'win32') return !!m.env.LOCALAPPDATA && (isDir(path.join(m.env.LOCALAPPDATA, 'Programs', name)) || isDir(path.join(m.env.LOCALAPPDATA, 'Programs', name.toLowerCase())));
  if (p === 'darwin') return isDir(`/Applications/${name}.app`) || isDir(path.join(m.home, 'Applications', `${name}.app`));
  return false;
}

/**
 * Claude Code keeps everything in one folder, and people with two accounts have two
 * (CLAUDE_CONFIG_DIR). Each is a place of its own: a skill in one doesn't show in the other.
 */
function claudeProfiles(m: Machine): { dir: string; main: boolean }[] {
  const found = new Set<string>();
  if (isDir(path.join(m.home, '.claude'))) found.add('.claude');
  let names: string[] = [];
  try {
    names = fs.readdirSync(m.home);
  } catch {
    /* no home folder to read */
  }
  for (const n of names.sort()) if (/^\.claude-[\w.-]+$/.test(n) && isDir(path.join(m.home, n, 'projects'))) found.add(n);
  const custom = m.env.CLAUDE_CONFIG_DIR && path.relative(m.home, path.resolve(m.env.CLAUDE_CONFIG_DIR)).replace(/\\/g, '/');
  if (custom && !custom.startsWith('..') && !path.isAbsolute(custom) && isDir(path.join(m.home, custom))) found.add(custom);
  return [...found].map((dir) => ({ dir, main: dir === '.claude' }));
}

export function toolDefs(m: Machine): ToolDef[] {
  const has = (rel: string) => isDir(path.join(m.home, rel));
  const claude = (dir: string, main: boolean, status: ToolDef['status'], several: boolean): ToolDef => ({
    id: main ? 'claude-code' : `claude-code${dir.replace(/^\.claude/, '').replace(/[^\w-]/g, '-')}`,
    name: 'Claude Code',
    maker: 'anthropic',
    status,
    profile: several ? `~/${dir}` : undefined,
    skills: { dir: `${dir}/skills` },
    agents: { dir: `${dir}/agents`, format: 'md' },
    prompts: { dir: `${dir}/commands`, format: 'claude' },
    // The main profile keeps this file beside its folder, the others inside it.
    mcp: { file: main ? '.claude.json' : `${dir}/.claude.json`, format: 'claude' },
    rules: { file: `${dir}/rules/t-cap.md`, head: '' },
    instructions: [`${dir}/CLAUDE.md`, `${dir}/rules/`],
    configDir: dir,
  });
  const profiles = claudeProfiles(m);
  const claudes = profiles.length ? profiles.map((p) => claude(p.dir, p.main, 'ready', profiles.length > 1)) : [claude('.claude', true, onPath('claude', m) ? 'ready' : 'missing', false)];
  const shared = { dir: SHARED_SKILLS, through: 'the folder Codex uses' };
  const oc = openCodeDir(m);
  // It reads both, and what the .jsonc says goes before what the .json says.
  const ocFiles = [`${oc}/opencode.jsonc`, `${oc}/opencode.json`].filter((f) => fs.existsSync(path.join(m.home, f)));
  return [
    ...claudes,
    {
      id: 'codex',
      name: 'Codex',
      maker: 'openai',
      status: has('.codex') || onPath('codex', m) ? 'ready' : 'missing',
      skills: { dir: SHARED_SKILLS, also: ['.codex/skills'] },
      agents: { dir: '.codex/agents', format: 'toml' },
      prompts: 'as-skill',
      mcp: { file: '.codex/config.toml', format: 'toml' },
      rules: { file: '.codex/AGENTS.md', unless: '.codex/AGENTS.override.md', limit: 32 * 1024 },
      instructions: ['.codex/AGENTS.md', '.codex/AGENTS.override.md'],
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      maker: 'gemini',
      status: has('.gemini/config') || has('.gemini/antigravity') || app('Antigravity', m) || onPath('antigravity', m) ? 'ready' : 'missing',
      skills: { dir: '.gemini/config/skills', borrowed: [shared] },
      agents: { dir: '.gemini/config/agents', format: 'md' },
      prompts: 'as-skill',
      mcp: { file: '.gemini/config/mcp_config.json', format: 'json', urlKey: 'serverUrl' },
      hooks: '.gemini/config/hooks.json',
      // Spelled exactly like this, or Antigravity skips the file without a word.
      rules: { file: '.gemini/config/rules/t-cap.md', head: '---\ntrigger: always_on\n---\n', limit: 24_000, also: { file: GEMINI_MD, through: 'the file Gemini CLI uses' } },
      instructions: [GEMINI_MD, '.gemini/AGENTS.md', '.gemini/config/AGENTS.md', '.gemini/config/GEMINI.md', '.gemini/config/rules/'],
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      maker: 'opencode',
      status: has(oc) || onPath('opencode', m) ? 'ready' : 'missing',
      // The names without an s are from before, and still read.
      skills: { dir: `${oc}/skills`, also: [`${oc}/skill`], borrowed: [{ dir: '.claude/skills', through: 'Claude Code’s folder' }, shared] },
      // An agent from elsewhere can be picked by you and called by another agent, as in Claude Code.
      agents: { dir: `${oc}/agents`, format: 'md', also: [`${oc}/agent`], top: { mode: 'all' } },
      prompts: { dir: `${oc}/commands`, format: 'claude', also: [`${oc}/command`] },
      mcp: { file: ocFiles[0] ?? `${oc}/opencode.json`, format: 'opencode', also: ocFiles.slice(1) },
      rules: { file: `${oc}/t-cap-rules.md`, head: '', listed: { key: 'instructions', as: `~/${oc}/t-cap-rules.md` } },
      instructions: [`${oc}/AGENTS.md`],
    },
    {
      id: 'cursor',
      name: 'Cursor',
      maker: 'cursor',
      status: app('Cursor', m) || onPath('cursor', m) ? 'ready' : has('.cursor') ? 'settings' : 'missing',
      skills: { dir: '.cursor/skills', borrowed: [{ dir: '.claude/skills', through: 'Claude Code’s folder' }] },
      agents: { dir: '.cursor/agents', format: 'md' },
      prompts: { dir: '.cursor/commands', format: 'cursor' },
      mcp: { file: '.cursor/mcp.json', format: 'json', urlKey: 'url' },
      rules: { no: 'Cursor keeps rules in its own settings. Copy this one, and paste it in Cursor under Settings, Rules' },
      instructions: [],
    },
    {
      id: 'gemini-cli',
      name: 'Gemini CLI',
      maker: 'gemini',
      // Its settings folder is also Antigravity's, so only the command itself proves it is here.
      status: onPath('gemini', m) ? 'ready' : 'missing',
      skills: { dir: '.gemini/skills', borrowed: [shared] },
      agents: { dir: '.gemini/agents', format: 'md' },
      prompts: { dir: '.gemini/commands', format: 'gemini' },
      mcp: { file: '.gemini/settings.json', format: 'json', urlKey: 'httpUrl' },
      rules: { file: GEMINI_MD },
      instructions: [GEMINI_MD],
    },
  ];
}

export function placeOf(t: ToolDef, kind: Exclude<GearKind, 'rule'>): string {
  if (kind === 'skill') return t.skills.dir;
  if (kind === 'agent') return t.agents.dir;
  if (kind === 'mcp') return t.mcp.file;
  return t.prompts === 'as-skill' ? t.skills.dir : t.prompts.dir;
}
