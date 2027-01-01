/**
 * The small program your AI tools start to reach T-Cap. It is one file that only needs Node, and it
 * sits in T-Cap's own folder (~/.config/t-cap), so an update of T-Cap doesn't break a tool.
 *
 *   t-cap sync connect [--harness a,b] [--dry-run]     T-Cap in your tools: memory, and each other's skills
 *   t-cap sync disconnect                              out of them again
 *   t-cap sync remove [--keep-moved] [--dry-run]       everything T-Cap ever put in them
 *   t-cap sync where [<project>]                       where you stopped in a project
 *   t-cap sync memory import [--dry-run]               Claude Code's notes into T-Cap
 *
 * And for the tools themselves: `mcp` (they talk to T-Cap through it) and `stopped` (an answer ended).
 * What is in your other tools works while T-Cap is closed. Memory waits until it runs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { GearItem, Memory, MemoryCandidate } from '@t-cap/shared';
import { T_CAP_VERSION } from '@t-cap/shared';
import { claudeConfigDirs, discoverClaudeMemory } from '../memory/claude-code.js';
import { type Stopped, keepWaiting, readStopped, sendWaiting } from '../memory/stopped.js';
import { GEAR_INSTRUCTIONS, GEAR_TOOLS, GearTools } from '../toolbox/gear-tools.js';
import { writeWhole } from '../toolbox/disk.js';
import { LocalToolbox } from '../toolbox/toolbox.js';

// Read per call (not at import), so tests and wrappers can point them elsewhere.
const configDir = () => process.env.T_CAP_CONFIG_DIR ?? path.join(home(), '.config', 't-cap');
const configFile = () => path.join(configDir(), 'sync.json');
/** A stable copy of this client for the tools to launch as their MCP bridge. */
const bridgeFile = () => path.join(configDir(), 't-cap-sync.mjs');
const home = () => process.env.T_CAP_SYNC_HOME ?? os.homedir();

interface Config {
  server: string;
  token: string;
}

const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
};
const tilde = (p: string) => (p.startsWith(home() + path.sep) ? `~${p.slice(home().length)}` : p);

function flags(args: string[]) {
  const out: Record<string, string | boolean> = {};
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) rest.push(a);
    else if (a.includes('=')) out[a.slice(2, a.indexOf('='))] = a.slice(a.indexOf('=') + 1);
    else if (['dry-run', 'help', 'keep-moved'].includes(a.slice(2))) out[a.slice(2)] = true;
    else out[a.slice(2)] = args[++i] ?? '';
  }
  return { flags: out, rest };
}

const auth = (cfg: Config): Record<string, string> => (cfg.token ? { authorization: `Bearer ${cfg.token}` } : {});

async function call<T>(cfg: Config, method: string, url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(new URL(url, cfg.server), {
    method,
    headers: { ...auth(cfg), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  }).catch((err) => {
    throw new Error(`Can't reach ${cfg.server}: ${err.cause?.code ?? err.message}`);
  });
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    // A page of a proxy in between, or of something else that lives at this address.
    throw Object.assign(new Error(res.ok ? `${cfg.server} doesn’t answer the way T-Cap does. Check the address.` : `${cfg.server} answered ${res.status}`), { status: res.status });
  }
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `${res.status} ${res.statusText}`), { status: res.status });
  return data as T;
}

function config(f: Record<string, string | boolean>): Config {
  const saved = readJson<Partial<Config>>(configFile(), {});
  return {
    server: String(f.server || process.env.T_CAP_SERVER || saved.server || 'http://127.0.0.1:4317').replace(/\/+$/, ''),
    // Only when T-Cap itself was started with a T_CAP_TOKEN.
    token: String(f.token || process.env.T_CAP_SYNC_TOKEN || saved.token || ''),
  };
}

export async function runSyncCli(argv: string[], log = (s: string) => console.log(s)): Promise<number> {
  const [sub = 'help', ...rest] = argv;
  const { flags: f, rest: pos } = flags(rest);

  if (sub === 'help' || sub === '--help' || f.help) {
    log('Usage: t-cap sync connect [--harness a,b] [--dry-run] | disconnect | remove [--keep-moved] [--dry-run]');
    log('       t-cap sync where [<project>] | memory import [--dry-run] | mcp');
    return 0;
  }
  // What is in your other tools works without T-Cap running.
  if (sub === 'mcp') return bridgeMcp(config(f), process.stdin, process.stdout, String(f.client || 'mcp'), new LocalToolbox(home(), configDir()));
  if (sub === 'stopped') {
    // Whatever goes wrong here, the tool goes on as if it had asked for nothing.
    await saveWhereStopped(String(f.client || 'mcp'), process.stdin).catch(() => {});
    log('{"decision":"stop"}');
    return 0;
  }
  if (sub === 'connect' || sub === 'disconnect') return connectTools(sub === 'connect' ? config(f) : null, f, log);
  if (sub === 'remove') return removeAll(f, log);
  if (sub === 'where') return where(config(f), pos[0] || path.basename(path.resolve(String(f.dir || process.cwd()))), log);
  if (sub === 'memory') {
    if (pos[0] !== 'import') throw new Error('Usage: t-cap sync memory import [--dry-run]');
    return importMemory(config(f), !!f['dry-run'], log);
  }
  throw new Error(`Unknown command "${sub}". Try: t-cap sync help`);
}

// ───────────── memory: the MCP bridge, connect, import ─────────────

/**
 * stdio ↔ HTTP bridge. A tool launches `node t-cap-sync.mjs mcp` and speaks MCP over stdin and
 * stdout; each JSON-RPC message is POSTed to the server's /mcp with the saved sign-in, and the
 * answer is written back. The token stays in this client's own config, never in each tool's.
 * stdout carries protocol only; anything for people goes to stderr.
 */
export async function bridgeMcp(cfg: Config, input: NodeJS.ReadableStream, output: NodeJS.WritableStream, client = 'mcp', box?: LocalToolbox): Promise<number> {
  const url = new URL('/mcp', cfg.server);
  const headers = { ...auth(cfg), 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': `t-cap-bridge/${T_CAP_VERSION} (${client})` };
  const send = (msg: unknown) => output.write(JSON.stringify(msg) + '\n');
  const gear = box && new GearTools(box, () => fetchLibrary(cfg), client);
  const pending = new Set<Promise<unknown>>();
  const forward = async (line: string): Promise<void> => {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const answer = (result: unknown) => void send({ jsonrpc: '2.0', id: msg.id, result });
    if (gear && msg?.method === 'tools/call' && GearTools.has(msg.params?.name)) {
      const r = await gear.call(msg.params.name, msg.params.arguments ?? {});
      return answer({ content: [{ type: 'text', text: r.text }], ...(r.isError ? { isError: true } : {}) });
    }
    const fail = (message: string) => {
      if (msg?.id === undefined) return;
      // T-Cap is closed, or doesn't know us: memory waits, what is on this computer still works.
      if (gear && msg.method === 'initialize')
        return answer({ protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 't-cap', version: T_CAP_VERSION }, instructions: `${GEAR_INSTRUCTIONS} The user's shared memory is not available in this session (${message}); if they ask for it, tell them to start T-Cap and reopen this tool.` });
      if (gear && msg.method === 'tools/list') return answer({ tools: GEAR_TOOLS });
      if (gear && msg.method === 'ping') return answer({});
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message } });
    };
    try {
      // Where you stopped while T-Cap was closed goes first, or it couldn't be asked for.
      if (msg?.method === 'tools/call') await sendWaiting(configDir(), (s) => s === cfg.server, sendStopped(cfg)).catch(() => {});
      const res = await fetch(url, { method: 'POST', headers, body: line });
      const text = await res.text();
      if (!res.ok) {
        let why = `${res.status} ${res.statusText}`;
        try {
          why = JSON.parse(text).error ?? why;
        } catch {
          /* keep the status */
        }
        return void fail(`T-Cap: ${why}`);
      }
      if (!text.trim()) return; // a notification: nothing comes back
      if (gear && msg?.method === 'tools/list') {
        const body = (res.headers.get('content-type') ?? '').includes('text/event-stream') ? text.split(/\r?\n/).find((l) => l.startsWith('data:'))?.slice(5) : text;
        const theirs = (JSON.parse(body ?? '{}').result?.tools ?? []) as { name: string }[];
        return answer({ tools: [...theirs.filter((t) => !GearTools.has(t.name)), ...GEAR_TOOLS] });
      }
      if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
        for (const l of text.split(/\r?\n/)) if (l.startsWith('data:') && l.slice(5).trim()) output.write(l.slice(5).trim() + '\n');
      } else output.write(text.trim() + '\n');
    } catch (err) {
      fail(`Can't reach T-Cap at ${cfg.server}: ${(err as any).cause?.code ?? (err as Error).message}`);
    }
  };
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const job = forward(line).finally(() => pending.delete(job));
    pending.add(job);
  }
  await Promise.all(pending);
  return 0;
}

/** What T-Cap keeps a copy of. Quick to give up: the tools on this computer don't wait for a server. */
async function fetchLibrary(cfg: Config): Promise<GearItem[]> {
  try {
    const res = await fetch(new URL('/api/toolbox/library', cfg.server), { headers: auth(cfg), signal: AbortSignal.timeout(2500) });
    return res.ok ? ((await res.json()) as GearItem[]) : [];
  } catch {
    return [];
  }
}

/** Hand a note about a chat to T-Cap. Quick to give up: a tool waits for this. */
const sendStopped = (cfg: Config) => (note: Stopped) => call(cfg, 'POST', '/api/memory/stopped', note, AbortSignal.timeout(5000));

/**
 * `stopped`: a tool starts this when an answer ends, and says on stdin which chat it was. It never
 * tells the tool anything. Without T-Cap running, the note waits here and goes along later.
 */
export async function saveWhereStopped(client: string, input: NodeJS.ReadableStream): Promise<void> {
  if (process.env.STARTED_BY_T_CAP) return; // T-Cap started this chat itself, and has it
  const said = await Promise.race([text(input), new Promise<string>((r) => setTimeout(r, 5000, '').unref())]);
  const note = readStopped(client, JSON.parse(said), home());
  if (!note) return;
  const cfg = config({});
  try {
    await sendStopped(cfg)(note);
  } catch (e) {
    if ((e as { status?: number }).status !== 400) keepWaiting(configDir(), cfg.server, note);
    return;
  }
  await sendWaiting(configDir(), (s) => s === cfg.server, sendStopped(cfg));
}

async function text(input: NodeJS.ReadableStream): Promise<string> {
  const parts: Buffer[] = [];
  for await (const c of input) parts.push(Buffer.from(c));
  return Buffer.concat(parts).toString('utf8');
}

async function installBridge(cfg: Config): Promise<string> {
  // A developer checkout (or a test) can point at an existing bridge instead of downloading one.
  if (process.env.T_CAP_BRIDGE_FILE) return path.resolve(process.env.T_CAP_BRIDGE_FILE);
  const target = bridgeFile();
  let code: string | undefined;
  try {
    const res = await fetch(new URL('/downloads/t-cap-sync.mjs', cfg.server));
    if (res.ok) code = await res.text();
  } catch {
    /* fall back to copying this file */
  }
  if (!code && process.argv[1]?.endsWith('.mjs')) code = fs.readFileSync(process.argv[1], 'utf8');
  if (!code) throw new Error(`Couldn't get the T-Cap bridge from ${cfg.server}/downloads/t-cap-sync.mjs (build the server with npm run build).`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeWhole(target, code, { mode: 0o600 });
  return target;
}

/** Every tool gets T-Cap's entry the way My tools does it: one entry changed, kept to be turned back. */
async function connectTools(cfg: Config | null, f: Record<string, string | boolean>, log: (s: string) => void): Promise<number> {
  const on = !!cfg;
  const box = new LocalToolbox(home(), configDir());
  const all = box.defsNow();
  const wanted = f.harness ? String(f.harness).split(',').map((s) => s.trim()) : undefined;
  const unknown = (wanted ?? []).filter((h) => !all.some((t) => t.id === h));
  if (unknown.length) throw new Error(`Don't know ${unknown.join(', ')}. Known: ${all.map((t) => t.id).join(', ')}`);
  const tools = all.filter((t) => (wanted ? wanted.includes(t.id) : t.status !== 'missing'));
  const dry = !!f['dry-run'];
  if (on && !tools.length) throw new Error(`No AI tools found in ${tilde(home())}. Pick them with --harness ${all.map((t) => t.id).join(',')}`);
  log(`${dry ? 'Dry run: ' : ''}${on ? 'Connecting' : 'Disconnecting'} T-Cap memory ${on ? 'to' : 'from'} ${tools.map((t) => t.id).join(', ') || 'nothing'}`);

  const bridge = cfg && !dry ? await installBridge(cfg) : bridgeFile();
  let missed = 0;
  for (const t of tools) {
    const file = `~/${t.mcp.file}`;
    if (dry) {
      log(`  ~ ${file}`);
      continue;
    }
    try {
      const c = await box.connect(t.id, on ? { command: process.execPath, args: [bridge, 'mcp', '--client', t.id] } : null, { saves: on });
      log(c.paths.length ? `  ${on ? '+' : '−'} ${file}` : `  = ${file} (${on ? 'already connected' : 'not connected'})`);
      for (const n of c.notes) log(`    ${n}`);
    } catch (e) {
      missed++;
      log(`  ! ${(e as Error).message}`);
    }
  }
  if (on && !dry && missed < tools.length) log('Done. Restart your tools (or reload their MCP servers); then ask one "what do you know about me from T-Cap?"');
  return missed ? 2 : 0;
}

/** `remove`: T-Cap out of every tool on this computer. Needs no server: it must work when T-Cap itself is gone. */
async function removeAll(f: Record<string, string | boolean>, log: (s: string) => void): Promise<number> {
  const box = new LocalToolbox(home(), configDir());
  if (f['dry-run']) {
    const p = box.takeOutPlan();
    log('Dry run: nothing is changed.');
    if (p.connected.length) log(`  − T-Cap’s connection in ${p.connected.join(', ')}`);
    if (p.rules.length) log(`  − your rules (${p.rules.join(', ')}) in ${p.rulesIn.join(', ')}. They stay in T-Cap.`);
    for (const m of f['keep-moved'] ? [] : p.moved) log(`  ${m.now === 'goes' ? '−' : m.now === 'comes back' ? '+' : '~'} ${m.what} ${m.now}`);
    if (!p.connected.length && !p.rules.length && !p.moved.length) log('  T-Cap isn’t in any of your tools.');
    return 0;
  }
  const c = await box.takeOut({ keepMoved: !!f['keep-moved'] });
  for (const p of c.paths) log(`  − ${p}`);
  log(`${c.text}.`);
  for (const n of c.notes) log(n);
  return /^T-Cap is still in/.test(c.text) ? 2 : 0;
}

async function importMemory(cfg: Config, dry: boolean, log: (s: string) => void): Promise<number> {
  const dirs = claudeConfigDirs(process.env, home());
  if (!dirs.length) throw new Error(`No Claude Code folder found (looked for CLAUDE_CONFIG_DIR and ${tilde(path.join(home(), '.claude'))}).`);
  const notes = discoverClaudeMemory(dirs);
  const scrubbed = notes.reduce((n, x) => n + (x.scrubbed ?? 0), 0);
  log(`Found ${notes.length} note${notes.length === 1 ? '' : 's'} in ${dirs.map(tilde).join(' and ')}${scrubbed ? ` (${scrubbed} secret${scrubbed === 1 ? '' : 's'} removed)` : ''}.`);
  if (dry || !notes.length) return 0;
  const total = { created: 0, updated: 0, unchanged: 0, conflicts: 0 };
  // In batches, so one request stays small.
  for (let i = 0; i < notes.length; i += 100) {
    const r = await call<typeof total>(cfg, 'POST', '/api/memory/import', { notes: notes.slice(i, i + 100) as MemoryCandidate[] });
    for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += r[k] ?? 0;
  }
  log(`Imported: ${total.created} new, ${total.updated} updated, ${total.unchanged} unchanged${total.conflicts ? `, ${total.conflicts} kept alongside your edits` : ''}.`);
  return 0;
}

/**
 * `where`: the handoff a tool saved for this project ("where I stopped"), for tools without MCP and
 * for people. Exit 0 when there is one, 1 when there isn't (then it lists the projects with one).
 */
async function where(cfg: Config, project: string, log: (s: string) => void): Promise<number> {
  const [note] = await call<Memory[]>(cfg, 'GET', `/api/memory/handoffs?${new URLSearchParams({ project })}`);
  if (note) {
    const from = note.source.harness && note.source.harness !== 't-cap' ? `, from ${note.source.harness}` : '';
    log(`Where you stopped in ${project} (${(note.source.stoppedAt ?? note.createdAt).slice(0, 16).replace('T', ' ')} UTC${from}):`);
    log('');
    log(note.body.trim());
    return 0;
  }
  const all = await call<Memory[]>(cfg, 'GET', '/api/memory/handoffs');
  log(`No handoff saved for "${project}" yet. Ask your AI tool to "save a handoff" when you stop.`);
  if (all.length) log(`Projects with one: ${all.map((m) => m.project).join(', ')}. Run: t-cap sync where <project>`);
  return 1;
}

// Standalone entry: `node t-cap-sync.mjs …`
if (process.argv[1] && /t-cap-sync\.m?js$/.test(process.argv[1])) {
  // Where this file runs alone there is no `t-cap` command, so what it tells people to run is this file.
  const file = /\s/.test(process.argv[1]) ? `"${process.argv[1]}"` : process.argv[1];
  const runnable = (s: string) => s.replace(/\bt-cap sync\b/g, `node ${file}`);
  runSyncCli(process.argv.slice(2), (s) => console.log(runnable(s))).then(
    (code) => process.exit(code),
    (err) => {
      console.error(runnable(err.message));
      process.exit(1);
    },
  );
}
