/**
 * Reading and writing each tool's file formats, and telling whether two copies are the same
 * thing. Pure functions: nothing here touches the disk.
 */
import crypto from 'node:crypto';
import { parse as parseToml, stringify as toToml } from 'smol-toml';
import type { GearItem, GearKind, ItemFile } from '@t-cap/shared';
import { parseFrontmatter, toFrontmatter } from '../lib/frontmatter.js';
import { hideCommand, hideValue } from '../lib/hide-keys.js';

/** Prompts carry this where your own text goes. */
const INPUT = '{{input}}';
/** What a tool without a placeholder is told instead. */
const INPUT_WORDS = '(what the user gives you with this command)';

/** Says that a SKILL.md is really an agent's or a prompt's, so it goes back to being one. */
const TAG = 't-cap';

export interface Parsed {
  /** What it is, when the file says so itself (a prompt kept as a skill). */
  kind: GearKind;
  name: string;
  description: string;
  text: string;
  /** From the frontmatter: some skills may not leave the tool they came with. */
  license?: string;
  /** The file as it is, so copying between tools with the same format loses nothing. */
  raw: string;
}

const clean = (s: unknown) => String(s ?? '').replace(/\r\n/g, '\n').trim();
export const oneLine = (s: unknown) =>
  clean(s)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ');

export function parseSkill(raw: string, folder: string): Parsed {
  const { data, body } = parseFrontmatter(raw);
  const tag = data.metadata && typeof data.metadata === 'object' ? (data.metadata as Record<string, unknown>)[TAG] : undefined;
  const kind: GearKind = tag === 'prompt' ? 'prompt' : 'skill';
  const text = clean(body);
  return { kind, name: oneLine(data.name) || folder, description: oneLine(data.description), text: kind === 'prompt' ? text.replaceAll(INPUT_WORDS, INPUT) : text, license: data.license ? oneLine(data.license) : undefined, raw };
}

export function parseAgent(raw: string, file: string, format: 'md' | 'toml'): Parsed {
  if (format === 'toml') {
    const t = parseToml(raw) as Record<string, unknown>;
    return { kind: 'agent', name: oneLine(t.name) || file, description: oneLine(t.description), text: clean(t.developer_instructions), raw };
  }
  const { data, body } = parseFrontmatter(raw);
  return { kind: 'agent', name: oneLine(data.name) || file, description: oneLine(data.description), text: clean(body), raw };
}

export function parsePrompt(raw: string, file: string, format: 'claude' | 'cursor' | 'gemini'): Parsed {
  if (format === 'gemini') {
    const t = parseToml(raw) as Record<string, unknown>;
    return { kind: 'prompt', name: file, description: oneLine(t.description), text: clean(t.prompt).replaceAll('{{args}}', INPUT), raw };
  }
  const { data, body } = parseFrontmatter(raw);
  return { kind: 'prompt', name: file, description: oneLine(data.description), text: clean(body).replaceAll('$ARGUMENTS', INPUT), raw };
}

/** A SKILL.md. When the source is already one, it goes across word for word, under its new name. */
export function skillFile(item: GearItem, raw?: string): string {
  if (raw !== undefined && item.kind === 'skill') {
    const { data } = parseFrontmatter(raw);
    // The spec wants the name to be the folder's name.
    if (!data.name || data.name === item.slug) return raw;
    return raw.replace(/(?<![\s\S])(\uFEFF?---[ \t]*\r?\n[\s\S]*?^name:[ \t]*)[^\r\n]*/m, `$1${item.slug}`);
  }
  const text = item.kind === 'prompt' ? item.text.replaceAll(INPUT, INPUT_WORDS) : item.text;
  return toFrontmatter({ name: item.slug, description: item.description || item.name, metadata: item.kind === 'prompt' ? { [TAG]: 'prompt' } : undefined }, text);
}

export function agentFile(item: GearItem, format: 'md' | 'toml', top?: Record<string, string>): string {
  const description = item.description || `Work as ${item.name}`;
  if (format === 'toml') return `${toToml({ name: item.slug, description, developer_instructions: item.text }).trim()}\n`;
  // With settings of its own, the tool names an agent after its file.
  return toFrontmatter(top ? { description, ...top } : { name: item.slug, description }, item.text);
}

export function promptFile(item: GearItem, format: 'claude' | 'cursor' | 'gemini'): string {
  const text = item.text.trim();
  if (format === 'gemini') return `${toToml({ description: item.description || item.name, prompt: text.replaceAll(INPUT, '{{args}}') }).trim()}\n`;
  if (format === 'claude') return toFrontmatter({ description: item.description || item.name }, text.replaceAll(INPUT, '$ARGUMENTS'));
  // Cursor adds what you type after the command by itself.
  return `${text.replaceAll(INPUT, '').trim()}\n`;
}

// ───────────── tool servers ─────────────

type Server = NonNullable<GearItem['server']>;
const strings = (o: unknown): Record<string, string> | undefined => {
  if (!o || typeof o !== 'object') return undefined;
  const e = Object.entries(o as Record<string, unknown>).filter(([, v]) => typeof v === 'string' || typeof v === 'number');
  return e.length ? Object.fromEntries(e.map(([k, v]) => [k, String(v)])) : undefined;
};

/**
 * "${KEY}" stands for a key set on the computer. Claude Code and Gemini CLI write it like that,
 * OpenCode "{env:KEY}" and Cursor "${env:KEY}" (their docs, 22 December 2026). Codex has
 * settings of its own for it: bearer_token_env_var, env_http_headers and env_vars.
 */
const named = (s: string) => s.replace(/\$?\{env:(\w+)\}/g, '${$1}');
const unnamed = (s: string) => s.replace(/\$\{(\w+)\}/g, '{env:$1}');
const forCursor = (s: string) => s.replace(/\$\{(\w+)\}/g, '${env:$1}');
const onlyKey = (s: string) => /^\$\{(\w+)\}$/.exec(s)?.[1];
const eachOf = (o: unknown, fn: (s: string) => string) => {
  const e = strings(o);
  return e && Object.fromEntries(Object.entries(e).map(([k, v]) => [k, fn(v)]));
};
/** Present in the file, but switched off there. */
export const isOff = (entry: any) => entry?.enabled === false || entry?.disabled === true;

/** One entry of a tool's config, in T-Cap's own words. Null when it isn't a tool server. */
export function readServer(entry: any): Server | null {
  if (!entry || typeof entry !== 'object') return null;
  // OpenCode: the command and what comes after it in one list, and `environment`.
  if (Array.isArray(entry.command)) {
    const [command, ...args] = entry.command.map(String);
    entry = { ...entry, command, args, env: entry.environment };
  }
  const url = entry.url ?? entry.serverUrl ?? entry.httpUrl;
  if (typeof url === 'string' && url) {
    const headers = {
      ...eachOf(entry.headers, named),
      ...eachOf(entry.http_headers, named),
      ...eachOf(entry.env_http_headers, (k) => `\${${k}}`),
      ...(typeof entry.bearer_token_env_var === 'string' ? { Authorization: `Bearer \${${entry.bearer_token_env_var}}` } : {}),
    };
    // Gemini CLI and Claude Code keep the older streaming kind apart from the current one.
    const sse = entry.type === 'sse' ? (true as const) : undefined;
    return { url: named(url), ...(Object.keys(headers).length ? { headers } : {}), ...(sse ? { sse } : {}) };
  }
  if (typeof entry.command !== 'string' || !entry.command) return null;
  const passed = Array.isArray(entry.env_vars) ? entry.env_vars.filter((k: unknown): k is string => typeof k === 'string') : [];
  const env = passed.length ? { ...Object.fromEntries(passed.map((k: string) => [k, `\${${k}}`])), ...eachOf(entry.env, named) } : eachOf(entry.env, named);
  return { command: named(entry.command), args: Array.isArray(entry.args) ? entry.args.map((a: unknown) => named(String(a))) : [], ...(env ? { env } : {}), ...(typeof entry.cwd === 'string' ? { cwd: entry.cwd } : {}) };
}

/** An entry for OpenCode. Its newer files say `disabled` where the older ones say `enabled`. */
export function openCodeEntry(s: Server, form: 'enabled' | 'disabled'): Record<string, unknown> {
  const on = form === 'enabled' ? { enabled: true } : {};
  if (s.url) return { type: 'remote', url: unnamed(s.url), ...on, ...(s.headers ? { headers: eachOf(s.headers, unnamed) } : {}) };
  return { type: 'local', command: [s.command!, ...(s.args ?? [])].map(unnamed), ...(s.cwd ? { cwd: s.cwd } : {}), ...on, ...(s.env ? { environment: eachOf(s.env, unnamed) } : {}) };
}

/** An entry for Cursor: the common one, with its own way to name a key. */
export const cursorEntry = (s: Server) =>
  serverEntry({ ...s, ...(s.url ? { url: forCursor(s.url) } : {}), ...(s.command ? { command: forCursor(s.command) } : {}), ...(s.args ? { args: s.args.map(forCursor) } : {}), ...(s.env ? { env: eachOf(s.env, forCursor) } : {}), ...(s.headers ? { headers: eachOf(s.headers, forCursor) } : {}) }, 'json');

/** An entry for Codex, which takes a key from the computer by its name, in a setting of its own. */
export function codexEntry(s: Server): Record<string, unknown> {
  const rest = (o: Record<string, string> | undefined, taken: (k: string, v: string) => boolean) => {
    const left = Object.entries(o ?? {}).filter(([k, v]) => !taken(k, v));
    return left.length ? Object.fromEntries(left) : undefined;
  };
  const bearer = /^Bearer \$\{(\w+)\}$/.exec(s.headers?.Authorization ?? '')?.[1];
  const byName = Object.entries(s.headers ?? {}).filter(([, v]) => onlyKey(v));
  const passed = Object.entries(s.env ?? {}).flatMap(([k, v]) => (onlyKey(v) === k ? [k] : []));
  return {
    ...serverEntry({ ...s, env: rest(s.env, (k) => passed.includes(k)), headers: rest(s.headers, (k, v) => !!onlyKey(v) || (!!bearer && k === 'Authorization')) }, 'toml'),
    ...(bearer ? { bearer_token_env_var: bearer } : {}),
    ...(byName.length ? { env_http_headers: Object.fromEntries(byName.map(([k, v]) => [k, onlyKey(v)!])) } : {}),
    ...(passed.length ? { env_vars: passed } : {}),
  };
}

export function serverEntry(s: Server, format: 'claude' | 'json' | 'toml', urlKey: 'url' | 'serverUrl' | 'httpUrl' = 'url'): Record<string, unknown> {
  if (s.url) {
    if (format === 'toml') return { url: s.url, ...(s.headers ? { http_headers: s.headers } : {}) };
    if (format === 'claude') return { type: s.sse ? 'sse' : 'http', url: s.url, ...(s.headers ? { headers: s.headers } : {}) };
    return { [s.sse && urlKey === 'httpUrl' ? 'url' : urlKey]: s.url, ...(s.headers ? { headers: s.headers } : {}) };
  }
  return { ...(format === 'claude' ? { type: 'stdio' } : {}), command: s.command, args: s.args ?? [], ...(s.env ? { env: s.env } : {}), ...(s.cwd && format !== 'claude' ? { cwd: s.cwd } : {}) };
}

/** The same server without its secrets: the names of what it needs, never the values. */
export function withoutSecrets(s: Server): Server {
  const hide = (o?: Record<string, string>) => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, hideValue(v)])) : undefined);
  return { ...hideCommand(s), ...(s.env ? { env: hide(s.env) } : {}), ...(s.headers ? { headers: hide(s.headers) } : {}) };
}

// ───────────── is it the same thing? ─────────────

const sha = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);

/** Contents, whatever the format: the same skill in two tools has the same print. */
export function print(x: { kind: GearKind; name?: string; description: string; text: string; server?: Server; filePrints?: string[] }): string {
  if (x.kind === 'rule') return sha(JSON.stringify([x.name, x.text]));
  if (x.kind === 'mcp') {
    const s = x.server!;
    // The names of its keys count, their values don't: two people's Neon is the same Neon.
    const names = (o?: Record<string, string>) => Object.keys(o ?? {}).sort();
    return sha(JSON.stringify(s.url ? [s.url, names(s.headers)] : [s.command, s.args ?? [], names(s.env)]));
  }
  // A prompt's placeholder and description don't survive every format, so they don't count.
  if (x.kind === 'prompt') return sha(x.text.replaceAll(INPUT, '').replaceAll(INPUT_WORDS, '').replace(/\s+/g, ' ').trim());
  return sha(JSON.stringify([x.description.replace(/\s+/g, ' '), x.text, [...(x.filePrints ?? [])].sort()]));
}

export const filePrint = (rel: string, content: Buffer) => `${rel}:${sha(isText(content) ? Buffer.from(content.toString('utf8').replace(/\r\n/g, '\n')) : content)}`;

/** No zero bytes and valid UTF-8: safe to keep as text. */
export function isText(b: Buffer) {
  if (b.includes(0)) return false;
  return Buffer.from(b.toString('utf8'), 'utf8').equals(b);
}
export const toItemFile = (rel: string, b: Buffer): ItemFile => (isText(b) ? { path: rel, content: b.toString('utf8') } : { path: rel, content: b.toString('base64'), base64: true });
export const fromItemFile = (f: ItemFile) => Buffer.from(f.content, f.base64 ? 'base64' : 'utf8');

/** File and folder names T-Cap writes: no dots first, no slashes, nothing a shell or Windows would trip over. */
export function slugOf(name: string): string {
  const s = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\w\s.-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|(?<![.-])[.-]+$/g, '')
    .slice(0, 64);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? `${s}-x` : s;
}

// ───────────── editing Codex's config.toml by hand ─────────────

/**
 * config.toml is a file people write and comment themselves, so it is never re-written whole.
 * One table is cut out, put in its old place or added at the end, and the result is parsed to
 * prove that nothing else changed. If that can't be proved, it isn't written. Every other line
 * stays as it is: a comment above the next table is about that one.
 */
export function editTomlServer(text: string, name: string, entry: Record<string, unknown> | null): string {
  const before = parseToml(text) as Record<string, any>;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const table = entry
    ? `${toToml({ mcp_servers: { [name]: entry } })
        .replace(/^\[mcp_servers\]\s*\n/, '')
        .trim()
        .replace(/\n/g, eol)}${eol}`
    : '';
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const quiet = (l: string | undefined) => l === undefined || /^\s*(#.*)?$/.test(l.trimEnd());
  const blank = (l: string | undefined) => l === undefined || !l.trim();
  // The stretches of lines that are this server's: its own table, and its env, headers and so on.
  const cuts: { from: number; to: number }[] = [];
  let from = -1;
  for (let i = 0; i <= lines.length; i++) {
    const header = i < lines.length ? /^\s*\[{1,2}\s*(.+?)\s*\]{1,2}\s*(#.*)?$/.exec(lines[i].trimEnd()) : null;
    const keys = header && keyPath(header[1]);
    if (!keys && i < lines.length) continue;
    const mine = !!keys && keys[0] === 'mcp_servers' && keys[1] === name;
    if (from >= 0 && !mine) {
      let to = i;
      while (to > from + 1 && quiet(lines[to - 1])) to--;
      cuts.push({ from, to });
      from = -1;
    } else if (from < 0 && mine) from = i;
  }
  const out: string[] = [];
  let at = 0;
  for (const [n, c] of cuts.entries()) {
    out.push(...lines.slice(at, c.from));
    at = c.to;
    if (table && n === 0) out.push(at < lines.length || /\n$/.test(lines[at - 1]) ? table : table.trimEnd());
    // One of the two empty lines around it goes along.
    else if (blank(lines[at]) && out.length && blank(out.at(-1))) out.pop();
  }
  out.push(...lines.slice(at));
  let next = out.join('');
  if (table && !cuts.length) next = `${next}${next && !next.endsWith('\n') ? eol : ''}${next && !blank(next.split('\n').at(-2)) ? eol : ''}${table}`;
  const want = structuredClone(before);
  if (want.mcp_servers) delete want.mcp_servers[name];
  if (entry) want.mcp_servers = { ...want.mcp_servers, [name]: entry };
  if (want.mcp_servers && !Object.keys(want.mcp_servers).length) delete want.mcp_servers;
  const got = parseToml(next) as Record<string, any>;
  if (got.mcp_servers && !Object.keys(got.mcp_servers).length) delete got.mcp_servers;
  if (stable(got) !== stable(want)) throw new Error('config.toml is written in a way T-Cap can’t edit safely, so it was left alone');
  return next;
}

/** `mcp_servers."my server".env` → ['mcp_servers', 'my server', 'env'], by asking the TOML parser. */
function keyPath(header: string): string[] | null {
  try {
    const out: string[] = [];
    let o: any = parseToml(`[${header}]\n`);
    while (o && typeof o === 'object' && Object.keys(o).length === 1) {
      const k = Object.keys(o)[0];
      out.push(k);
      o = o[k];
    }
    return out;
  } catch {
    return null;
  }
}

/** JSON with sorted keys, for comparing. */
export function stable(v: unknown): string {
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (typeof v === 'bigint') return String(v);
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
