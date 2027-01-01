/**
 * Tasks: every chat you have in every tool, in one list. Open one again, hand it on to another
 * tool or account, or start a new one.
 *
 * A place is a tool with an account, and sometimes another company's model. The ones on this
 * computer are found by themselves, so there is nothing to set up before the page is useful.
 *
 * It only works where the chats are: on the person's own computer.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Checkpoints, type KnownFolder, type MoveLook, OPEN_IN, type OpenIn, type Opened, type PastChat, type Place, type PlaceTool, type TasksView } from '@t-cap/shared';
import { parse as parseToml } from 'smol-toml';
import type { Platform } from '../core/platform.js';
import { connectWithKey } from '../core/quick-connect.js';
import { findProgram } from '../lib/program.js';
import { runCli, versionOf } from '../lib/run.js';
import { HttpError, truncate } from '../lib/util.js';
import { PROVIDER_PRESETS, presetById } from '../providers/presets.js';
import { sameProject } from '../memory/handoffs.js';
import { scrubSecrets } from '../memory/scrub.js';
import type { LocalToolbox } from '../toolbox/toolbox.js';
import { type Apps, atLeastVersion, lookForApps, openLink } from './apps.js';
import { broughtBy, carry, sizes } from './carry.js';
import { type Found, type Keep, chatFile, clip, listChats, readChat } from './chats.js';
import { atLimit, nextUp } from './next.js';
import type { Ticket } from './open-task.js';
import { checkpoints } from './steps.js';
import { type Window, openAntigravity, openTerminal } from './terminal.js';
import { type Code, hasHelper, openInCode } from './vscode.js';
import type { Note } from './vscode-note.js';

const TOOL: Record<PlaceTool, { name: string; bin: string; maker: string; get: string }> = {
  'claude-code': { name: 'Claude Code', bin: 'claude', maker: 'anthropic', get: 'Install Claude Code first, then type "claude" once in a terminal to sign in.' },
  codex: { name: 'Codex', bin: 'codex', maker: 'openai', get: 'Install the Codex command line first, then type "codex login" in a terminal.' },
  antigravity: { name: 'Antigravity', bin: 'agy', maker: 'gemini', get: 'The Antigravity app is here, but T-Cap opens chats with its command line, agy. Install that, then type "agy login" in a terminal.' },
  opencode: { name: 'OpenCode', bin: 'opencode', maker: 'opencode', get: 'Install OpenCode first, then type "opencode" once in a terminal.' },
};
/** Tools that can be pointed at another company's model. Codex only talks to OpenAI's, Antigravity to Google's. */
const OPEN: PlaceTool[] = ['claude-code', 'opencode'];

/** From this size on, T-Cap asks whether to compact a chat before it moves. In tokens. */
export const ASK_AT = 250_000;
/** `claude --desktop` opens a chat in the Claude app from this version on. */
const CLAUDE_DESKTOP = '2.1.285';
const NOW = 120_000;
const MOST = 600;

interface Added {
  id: string;
  tool: PlaceTool;
  /** T-Cap's own id of the provider, which has the key. The key itself is never in this file. */
  provider: string;
  model: string;
}
interface Settings {
  /** Who was signed in to each Claude account last time, so names don't change a few seconds after the start. */
  who?: Record<string, Who>;
  places: Record<string, { name?: string; on?: boolean; work?: boolean }>;
  added: Added[];
  /** Chats you said are done, and when something was last said in them then. */
  done: Record<string, string>;
  /** Where a chat was opened last, so that is the first choice the next time. */
  last?: OpenIn;
  /** Your tools may look up and read each other's chats, when you ask them to. Off until you say so. */
  share?: boolean;
}
interface Who {
  stamp: string;
  email?: string;
  plan?: string;
  /** Signed in with a plan, not with a key. */
  login?: boolean;
}
interface Known extends Place {
  keep: Keep;
  /** Claude Code: the account's config folder, when it isn't the usual one. */
  account?: string;
  /** Claude Code: the id of the account that is signed in. Never leaves this process. */
  owner?: string;
  by?: Added;
}

interface Listed {
  place: Known;
  c: Found;
  /** Where its file is, which can be another account's folder. */
  keep: Keep;
}

/** Something new starts in a terminal, here or in VS Code: an app can only go on with what is there. */
const inTerminal = (where?: OpenIn) => (where === 'app' ? 'terminal' : where);

function builtLauncher(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const f = [path.join(here, 't-cap-open.mjs'), path.resolve(here, '../../dist/t-cap-open.mjs')].find((x) => fs.existsSync(x));
  if (!f) throw new HttpError(409, 'T-Cap isn’t built yet: run `npm run build`, then start it again.');
  return f;
}

export class TasksService {
  private tickets = new Map<string, { t: Ticket; until: number }>();
  /** Who is signed in to each Claude account, as `claude auth status` says. */
  private accounts = new Map<string, Who>();
  /** Tests look at what would be opened instead. */
  window: (w: Window) => Promise<boolean> = openTerminal;
  app: () => Promise<boolean> = openAntigravity;
  link: (to: string) => Promise<boolean> = openLink;
  code: (c: Code, configDir: string, n: Note) => Promise<'open' | 'waits' | 'failed'> = openInCode;
  /** Somebody else's home, as tests have, has no apps. */
  findApps: () => Promise<Apps> = () => (this.p.opts.home ? Promise.resolve({}) : lookForApps());
  /** The program a terminal runs for T-Cap (open-task.ts). */
  launcher: () => string = builtLauncher;

  constructor(private p: Platform) {}

  private stop = new AbortController();
  private busy = new Set<Promise<unknown>>();
  /** What still runs in the background ends, so nothing holds on to the folders it was in. */
  async close(): Promise<void> {
    this.stop.abort();
    await Promise.allSettled(this.busy);
  }

  private box = (): LocalToolbox => this.p.toolbox.box;

  // ───────────── places ─────────────

  private settingsFile = () => path.join(this.box().configDir, 'places.json');
  private settings(): Settings {
    try {
      const s = JSON.parse(fs.readFileSync(this.settingsFile(), 'utf8'));
      if (!this.accounts.size && s.who && typeof s.who === 'object') for (const [d, w] of Object.entries(s.who)) this.accounts.set(d, w as Who);
      return { share: s.share === true || undefined, who: s.who, places: s.places && typeof s.places === 'object' ? s.places : {}, last: OPEN_IN.includes(s.last) ? s.last : undefined, added: Array.isArray(s.added) ? s.added.filter((a: Added) => OPEN.includes(a?.tool) && a.id && a.provider && a.model) : [], done: s.done && typeof s.done === 'object' ? s.done : {} };
    } catch {
      return { places: {}, added: [], done: {} };
    }
  }
  private save(s: Settings) {
    const file = this.settingsFile();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  /** Folders whose chats aren't the person's: T-Cap's own runs, and the system's folder for trying things. */
  private skip(): string[] {
    const real = (d: string) => {
      try {
        return fs.realpathSync.native(d);
      } catch {
        return d;
      }
    };
    const data = this.p.opts.dataDir ? [path.resolve(this.p.opts.dataDir)] : [];
    return this.p.opts.home || process.env.T_CAP_SYNC_HOME ? data : [...new Set([os.tmpdir(), real(os.tmpdir()), ...data])];
  }

  private known(): Known[] {
    const box = this.box();
    const s = this.settings();
    const skip = this.skip();
    const out: Known[] = [];
    const missing = new Map<PlaceTool, string | undefined>();
    const why = (tool: PlaceTool) => {
      if (!missing.has(tool)) {
        let found: unknown;
        try {
          found = findProgram(TOOL[tool].bin);
        } catch {
          /* it is there, but T-Cap can't tell how to start it */
        }
        missing.set(tool, found ? undefined : TOOL[tool].get);
      }
      return missing.get(tool);
    };
    const put = (id: string, k: Omit<Known, 'id' | 'on' | 'work' | 'missing'> & { missing?: string }) => {
      const set = s.places[id] ?? {};
      out.push({ ...k, id, name: set.name || k.name, on: set.on ?? true, work: !!set.work, missing: k.missing ?? why(k.tool) });
    };

    const defs = box.defsNow().filter((d) => d.status === 'ready');
    const claudes = defs.filter((d) => d.configDir);
    claudes.forEach((d, i) => {
      const main = d.configDir === '.claude';
      const who = this.accounts.get(d.configDir!);
      const plan = who?.plan ? ` ${who.plan[0].toUpperCase()}${who.plan.slice(1)}` : '';
      // Two accounts on the same plan still need two names.
      const same = claudes.some((x) => x !== d && this.accounts.get(x.configDir!)?.plan === who?.plan);
      put(d.id, { tool: 'claude-code', name: claudes.length === 1 ? 'Claude Code' : plan && !same ? `Claude${plan}` : `Claude${i ? ` ${i + 1}` : ''}`, detail: who?.email ?? (claudes.length > 1 ? `~/${d.configDir}` : undefined), maker: 'anthropic', added: false, keep: { tool: 'claude-code', home: box.home, dir: d.configDir, skip }, account: main ? undefined : path.join(box.home, d.configDir!), owner: this.owner(box.home, d.configDir!) });
    });
    for (const tool of ['codex', 'antigravity', 'opencode'] as const) if (defs.some((d) => d.id === tool)) put(tool, { tool, name: TOOL[tool].name, maker: TOOL[tool].maker, added: false, keep: { tool, home: box.home, skip } });
    for (const a of s.added) {
      const provider = this.p.catalog.get('Provider', a.provider);
      const maker = provider?.name ?? a.provider;
      put(a.id, { tool: a.tool, name: `${TOOL[a.tool].name} on ${maker}`, detail: provider?.models.find((m) => m.id === a.model)?.name ?? a.model, maker: provider?.preset ?? a.provider, added: true, model: a.model, by: a, missing: provider?.enabled ? undefined : `${maker} isn’t connected any more. Remove this one, and add it again with a key.`, keep: { tool: a.tool, home: box.home, dir: a.tool === 'claude-code' ? '.claude' : undefined, skip } });
    }
    return out;
  }

  private place(id: string): Known {
    const k = this.known().find((x) => x.id === id);
    if (!k) throw new HttpError(404, 'That tool isn’t on this computer any more.');
    return k;
  }

  /** Ask each Claude account who it is, in the background: two accounts are hard to tell apart by a folder's name. */
  private who(places: Known[]) {
    for (const k of places) {
      if (k.tool !== 'claude-code' || k.by || k.missing || !k.keep.dir) continue;
      const dir = k.keep.dir;
      let stamp = '';
      try {
        stamp = String(fs.statSync(path.join(k.keep.home, dir, '.credentials.json')).size);
      } catch {
        /* not signed in, or a Mac, which keeps it elsewhere */
      }
      if (this.accounts.get(dir)?.stamp === stamp) continue;
      this.accounts.set(dir, { ...this.accounts.get(dir), stamp });
      const env = { ...this.p.homeEnv(), CLAUDE_CONFIG_DIR: k.account };
      const asked = runCli('claude', ['auth', 'status'], { cwd: k.keep.home, env, signal: this.stop.signal, timeoutMs: 15_000 })
        .then((r) => {
          const j = JSON.parse(r.stdout);
          const text = (v: unknown) => (typeof v === 'string' && v.length < 200 ? v : undefined);
          this.accounts.set(dir, { stamp, email: text(j.email), plan: text(j.subscriptionType), login: j.loggedIn === true && j.authMethod === 'claude.ai' });
          this.save({ ...this.settings(), who: Object.fromEntries(this.accounts) });
        })
        .catch(() => {})
        .finally(() => this.busy.delete(asked));
      this.busy.add(asked);
    }
  }

  async setPlace(id: string, patch: { name?: unknown; on?: unknown; work?: unknown; model?: unknown }): Promise<void> {
    const k = this.place(id);
    const s = this.settings();
    const now = { ...s.places[id] };
    if (patch.name !== undefined) {
      if (typeof patch.name !== 'string' || patch.name.length > 60) throw new HttpError(400, 'A name is at most 60 characters.');
      now.name = patch.name.replace(/\s+/g, ' ').trim() || undefined;
    }
    if (patch.on !== undefined) now.on = !!patch.on;
    if (patch.work !== undefined) now.work = !!patch.work;
    if (patch.model !== undefined) {
      const a = s.added.find((x) => x.id === id);
      if (!a) throw new HttpError(400, `${k.name} picks its own model.`);
      if (!this.p.catalog.get('Provider', a.provider)?.models.some((m) => m.id === patch.model)) throw new HttpError(400, 'That model isn’t one of theirs.');
      a.model = String(patch.model);
    }
    s.places[id] = now;
    this.save(s);
  }

  /** Another company's model in Claude Code or OpenCode, or a second Claude account. */
  async addPlace(b: { tool?: unknown; preset?: unknown; key?: unknown; model?: unknown; account?: unknown }): Promise<{ id: string }> {
    const box = this.box();
    if (b.account !== undefined) {
      const slug = String(b.account).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
      if (!slug) throw new HttpError(400, 'Give the account a name, such as work.');
      const dir = `.claude-${slug}`;
      if (fs.existsSync(path.join(box.home, dir))) throw new HttpError(409, `There is an account called ${slug} already.`);
      // Claude Code fills it when you sign in. This folder is how T-Cap finds it again.
      fs.mkdirSync(path.join(box.home, dir, 'projects'), { recursive: true, mode: 0o700 });
      box.forget();
      const id = box.defsNow().find((d) => d.configDir === dir)?.id;
      if (!id) throw new HttpError(500, 'T-Cap made the account’s folder but can’t find it.');
      await this.setPlace(id, { name: `Claude ${String(b.account).trim()}`.slice(0, 60) });
      return { id };
    }
    const tool = b.tool as PlaceTool;
    if (!OPEN.includes(tool)) throw new HttpError(400, 'Another company’s model works in Claude Code and in OpenCode.');
    const preset = presetById(String(b.preset ?? ''));
    if (!preset || !preset.needsKey) throw new HttpError(400, 'Choose whose model should answer.');
    const key = typeof b.key === 'string' ? b.key.trim() : '';
    if (key) await connectWithKey(this.p.catalog, key, preset.preset);
    const provider = this.p.catalog.list('Provider').find((x) => x.preset === preset.preset && x.enabled);
    if (!provider || !this.p.catalog.providerView(provider).hasKey) throw new HttpError(400, `Paste your ${preset.name} key first.`);
    const model = b.model ? String(b.model) : (provider.models[0]?.id ?? '');
    if (!provider.models.some((m) => m.id === model)) throw new HttpError(400, `${preset.name} has no model called “${clip(model, 40)}”.`);
    const s = this.settings();
    const id = `${tool}-${preset.preset}`;
    s.added = [...s.added.filter((a) => a.id !== id), { id, tool, provider: provider.id, model }];
    s.places[id] = { ...s.places[id], on: true };
    this.save(s);
    return { id };
  }

  /** Only what was added by hand. The key stays connected in T-Cap, and the chats stay in the tool. */
  removePlace(id: string): void {
    const s = this.settings();
    if (!s.added.some((a) => a.id === id)) throw new HttpError(400, 'T-Cap found this one on your computer. Switch it off to hide it.');
    s.added = s.added.filter((a) => a.id !== id);
    delete s.places[id];
    this.save(s);
  }

  // ───────────── the list ─────────────

  /** The id of the account a config folder is signed in with. Claude Code keeps it in .claude.json: next to the folder for the usual one, inside it for others. */
  private ids = new Map<string, { stamp: string; id?: string }>();
  private owner(home: string, dir: string): string | undefined {
    const file = dir === '.claude' ? path.join(home, '.claude.json') : path.join(home, dir, '.claude.json');
    try {
      const s = fs.statSync(file);
      const stamp = `${s.mtimeMs}:${s.size}`;
      const had = this.ids.get(file);
      if (had?.stamp === stamp) return had.id;
      const id = JSON.parse(fs.readFileSync(file, 'utf8')).oauthAccount?.accountUuid;
      this.ids.set(file, { stamp, id: typeof id === 'string' ? id : undefined });
      return typeof id === 'string' ? id : undefined;
    } catch {
      return this.ids.get(file)?.id; // being written just now
    }
  }

  /** Which place a chat belongs to: Claude Code on another company's model keeps its chats among your own. */
  private home(k: Known, all: Known[], c: Found): Known {
    const model = c.model?.replace(/\[\w+\]$/, '');
    if (!model) return k;
    const other = all.find((x) => x.by && x.tool === k.tool && x.keep.dir === k.keep.dir && [x.by.model, `${x.by.provider}/${x.by.model}`].includes(model));
    return other ?? k;
  }

  private chatsOf(all: Known[], notes: string[] = []): Listed[] {
    const out: Listed[] = [];
    /** Two Claude accounts can share their chats. Each chat is listed once, with the account it belongs to. */
    const seen = new Map<string, Listed>();
    for (const k of all) {
      if (k.by) continue; // among those of the tool itself
      if (!k.on && !all.some((x) => x.on && x.tool === k.tool)) continue;
      try {
        for (const c of listChats(k.keep)) {
          const had = k.tool === 'claude-code' ? seen.get(c.session) : undefined;
          const mine = !!c.owner && c.owner === k.owner;
          if (had && !mine) continue;
          const x = { place: this.home(k, all, c), c, keep: k.keep };
          if (had) Object.assign(had, x);
          else {
            out.push(x);
            seen.set(c.session, x);
          }
        }
      } catch (e) {
        notes.push(`${k.name}: its chat list ${(e as Error).message}.`);
      }
    }
    return out.filter((x) => x.place.on);
  }

  private shown({ place, c, keep }: Listed): PastChat {
    const brought = broughtBy(this.box().configDir, c.first);
    const title = brought?.title ?? c.title;
    // Only when it says more than the title does.
    const asked = c.asked && !c.first?.replace(/\s+/g, ' ').trim().startsWith(c.asked.replace(/…$/, '')) ? c.asked : undefined;
    return {
      id: `${place.id}:${c.session}`,
      place: place.id,
      title: clip(title.replace(/\s+/g, ' ').trim(), 140),
      folder: c.folder,
      project: path.basename(c.folder) || c.folder,
      at: c.at,
      asked: asked && asked !== title ? asked : undefined,
      size: c.size,
      limit: c.limit,
      said: c.said,
      end: c.end,
      plan: c.plan,
      now: Date.now() - Date.parse(c.at) < NOW || undefined,
      from: brought?.from,
      app: c.app,
      inApp: this.inApp({ place, c, keep }),
      gone: !fs.existsSync(c.folder) || undefined,
    };
  }

  async view(): Promise<TasksView> {
    const { code } = await this.apps();
    const places = this.known();
    this.who(places);
    const notes: string[] = [];
    const chats = this.chatsOf(places, notes)
      .map((x) => this.shown(x))
      .sort((a, b) => b.at.localeCompare(a.at));
    const folders = new Map<string, string>();
    for (const c of chats) if (!folders.has(c.folder) && folders.size < 60 && fs.existsSync(c.folder)) folders.set(c.folder, c.project);
    for (const f of this.folders()) if (!folders.has(f.path)) folders.set(f.path, f.name);
    const tired = atLimit(chats);
    const settings = this.settings();
    return {
      places: places.map(({ keep: _keep, account: _account, owner: _owner, by: _by, ...x }) => ({ ...x, limit: tired.has(x.id) ? chats.find((c) => c.place === x.id)?.limit : undefined })),
      chats: chats.slice(0, MOST),
      next: nextUp(chats.slice(0, MOST), places, settings.done),
      folders: [...folders].map(([p, name]) => ({ path: p, name })),
      notes,
      vscode: code && { helper: hasHelper(code) },
      last: settings.last,
      share: !!settings.share,
      makers: PROVIDER_PRESETS.filter((x) => x.needsKey).map((x) => ({ preset: x.preset, name: x.name, keyUrl: x.keyUrl, connected: this.p.catalog.list('Provider').some((v) => v.preset === x.preset && v.enabled && this.p.catalog.providerView(v).hasKey) })),
    };
  }

  /** Project folders the tools know, the newest first. */
  private folders(): KnownFolder[] {
    const { home } = this.box();
    const known: string[] = [];
    const read = (rel: string, take: (text: string) => string[]) => {
      try {
        known.push(...take(fs.readFileSync(path.join(home, rel), 'utf8')));
      } catch {
        /* that tool isn't used here, or its file can't be read */
      }
    };
    read('.claude.json', (t) => Object.keys(JSON.parse(t).projects ?? {}));
    read('.codex/config.toml', (t) => Object.keys((parseToml(t) as { projects?: object }).projects ?? {}));
    const touched = (p: string) => {
      try {
        const s = fs.statSync(p);
        return s.isDirectory() ? s.mtimeMs : 0;
      } catch {
        return 0;
      }
    };
    const skip = this.skip().map((d) => path.resolve(d) + path.sep);
    return [...new Set(known.filter((f) => path.isAbsolute(f)).map((f) => path.resolve(f)))]
      .filter((f) => !this.tooMuch(f) && !skip.some((d) => f.startsWith(d)))
      .map((f) => ({ f, t: touched(f) }))
      .filter((x) => x.t)
      .sort((a, b) => b.t - a.t)
      .slice(0, 40)
      .map(({ f }) => ({ path: f, name: path.basename(f) }));
  }

  /** A project folder that is there, and is one project: not everything someone has. */
  private folder(given: string): string {
    const typed = given.trim().replace(/^"(.*)"$/, '$1');
    const at = typed === '~' || /^~[\\/]/.test(typed) ? path.join(this.box().home, typed.slice(1)) : typed;
    if (!path.isAbsolute(at)) throw new HttpError(400, 'Give the whole path of the folder, from the start. For example ~/projects/my-app.');
    let real: string;
    try {
      real = fs.realpathSync.native(at);
      if (!fs.statSync(real).isDirectory()) throw new Error();
    } catch {
      throw new HttpError(400, `There is no folder at ${truncate(typed, 200)}.`);
    }
    if (this.tooMuch(real)) throw new HttpError(400, 'Pick one project’s folder. That one holds everything you have.');
    return path.resolve(at);
  }

  /** The home folder, or anything above it. */
  private tooMuch(real: string) {
    let home = path.resolve(this.box().home);
    try {
      home = fs.realpathSync.native(home);
    } catch {
      /* a home that isn't there holds nothing */
    }
    return path.parse(real).root === real || home === real || home.startsWith(real + path.sep);
  }

  private chat(id: string): Listed & { all: Listed[] } {
    const all = this.chatsOf(this.known().map((k) => ({ ...k, on: true })));
    const x = all.find((y) => `${y.place.id}:${y.c.session}` === id);
    if (!x) throw new HttpError(404, 'That chat isn’t there any more. It may have been deleted in the tool.');
    return { ...x, all };
  }

  // ───────────── checkpoints ─────────────

  private stepped = new Map<string, { stamp: string; until: number; c: Checkpoints }>();
  /** One after the other: a page asks for several at once, and a chat can be half a gigabyte. */
  private reading: Promise<unknown> = Promise.resolve();

  async steps(id: string): Promise<Checkpoints> {
    const { c, keep } = this.chat(id);
    const stamp = `${c.at}:${c.size}:${c.end}`;
    const read = async () => {
      const had = this.stepped.get(id);
      // One that is being written to changes all the time. A long one is read again only now and then.
      if (had && (had.stamp === stamp || Date.now() < had.until)) return had.c;
      const from = Date.now();
      const chat = await readChat(keep, c.session);
      if (!chat) throw new HttpError(404, 'That chat isn’t there any more.');
      const now = checkpoints(chat.items, c.end);
      if (this.stepped.size > 200) this.stepped.clear();
      this.stepped.set(id, { stamp, until: Date.now() + (Date.now() - from) * 20, c: now });
      return now;
    };
    const mine = this.reading.then(read, read);
    this.reading = mine.catch(() => {});
    return mine;
  }

  /** Done: it isn't offered any more, until something new is said in it. The chat itself stays as it is. */
  setDone(id: string, done: boolean): void {
    const { c } = this.chat(id);
    const s = this.settings();
    const { [id]: _was, ...rest } = s.done;
    // The newest thousand are enough: an old chat isn't offered anyway.
    s.done = Object.fromEntries(Object.entries(done ? { ...rest, [id]: c.at } : rest).slice(-1000));
    this.save(s);
  }

  // ───────────── opening ─────────────

  private seen?: { at: number; apps: Promise<Apps> };
  /** The apps on this computer. Looked for again now and then, while the page gets what was found before. */
  private apps(): Promise<Apps> {
    const had = this.seen;
    if (had && Date.now() - had.at < 60_000) return had.apps;
    const now = this.findApps().catch((): Apps => ({}));
    this.seen = { at: Date.now(), apps: now };
    void now.then((a) => (this.here = a));
    return had ? had.apps : now;
  }
  private here: Apps = {};

  /** The desktop app that can open this chat too. The Claude app knows one folder, and only its own models. */
  private inApp({ place, c, keep }: Listed): string | undefined {
    if (c.app || place.by) return undefined;
    if (place.tool === 'claude-code') return this.here.claude && keep.dir === '.claude' ? 'Claude app' : undefined;
    return place.tool === 'codex' && this.here.codex ? 'Codex app' : undefined;
  }

  private ready(k: Known) {
    if (k.missing) throw new HttpError(409, k.missing);
  }

  /** What a place needs around it: whose account, and whose model. */
  private env(k: Known): { env: Ticket['env']; args: string[] } {
    const env: Ticket['env'] = {};
    const home = this.p.homeEnv();
    for (const [n, v] of Object.entries(home)) env[n] = v ?? null;
    if (home.HOME) env.CODEX_HOME = path.join(home.HOME, '.codex');
    if (k.tool === 'claude-code') env.CLAUDE_CONFIG_DIR = k.account ?? null;
    if (!k.by) {
      // Signed in with a plan: a key that happens to be around would be used, and paid for, instead.
      if (k.tool === 'claude-code' && this.accounts.get(k.keep.dir!)?.login) for (const n of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL']) env[n] = null;
      return { env, args: [] };
    }
    const { config, apiKey, modelId } = this.p.catalog.resolveModel(`${k.by.provider}/${k.by.model}`);
    const here = this.address();
    const preset = presetById(config.preset);
    if (k.tool === 'claude-code') {
      // Straight to the company when it speaks Claude Code's language, else through T-Cap, which translates.
      const direct = !!preset?.anthropicUrl && !!apiKey;
      const ref = direct ? modelId : `${config.id}/${modelId}`;
      const main = direct && preset?.claudeCode?.long?.includes(modelId) ? `${ref}[1m]` : ref;
      const small = direct ? (preset?.claudeCode?.small ?? ref) : ref;
      Object.assign(env, {
        ANTHROPIC_BASE_URL: direct ? preset!.anthropicUrl! : `${here}/anthropic`,
        ANTHROPIC_AUTH_TOKEN: direct ? apiKey! : this.p.gatewayToken(),
        ANTHROPIC_API_KEY: null,
        ANTHROPIC_MODEL: main,
        ANTHROPIC_DEFAULT_OPUS_MODEL: main,
        ANTHROPIC_DEFAULT_SONNET_MODEL: main,
        ANTHROPIC_DEFAULT_HAIKU_MODEL: small,
        CLAUDE_CODE_SUBAGENT_MODEL: small,
        ...(main.endsWith('[1m]') && preset?.claudeCode?.compactAt ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(preset.claudeCode.compactAt) } : {}),
      });
      return { env, args: [] };
    }
    const direct = config.dialect === 'openai' && !!apiKey;
    const ref = direct ? modelId : `${config.id}/${modelId}`;
    env.TCAP_PLACE_KEY = direct ? apiKey! : this.p.gatewayToken();
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ provider: { tcap: { npm: '@ai-sdk/openai-compatible', name: config.name, options: { baseURL: direct ? config.baseUrl : `${here}/v1`, apiKey: '{env:TCAP_PLACE_KEY}' }, models: { [ref]: { name: ref } } } }, model: `tcap/${ref}` });
    return { env, args: [] };
  }

  private address(): string {
    return (this.p.opts.localUrl ?? this.p.publicUrl).replace(/\/+$/, '');
  }

  private async open(k: Known, folder: string, args: string[], title: string, o: { env?: Ticket['env']; where?: OpenIn } = {}): Promise<Opened> {
    this.ready(k);
    if (!fs.existsSync(folder)) throw new HttpError(409, `The folder ${folder} isn’t there any more, and a chat can only go on in its folder.`);
    const program = findProgram(TOOL[k.tool].bin)!;
    const around = this.env(k);
    const ticket = crypto.randomBytes(24).toString('base64url');
    const name = `${k.name}: ${title}`.replace(/\s+/g, ' ');
    for (const [id, t] of this.tickets) if (t.until < Date.now()) this.tickets.delete(id);
    const t = { t: { file: program.file, args: [...program.args, ...around.args, ...args], cwd: folder, env: { ...around.env, ...o.env }, title: clip(name, 80) }, until: Date.now() + 60_000 };
    const run = { title: name, cwd: folder, file: process.execPath, args: [this.launcher(), this.address(), ticket] };
    this.tickets.set(ticket, t);
    if (o.where === 'vscode') {
      const { code } = await this.apps();
      if (!code) throw new HttpError(409, 'VS Code isn’t on this computer any more. Pick Terminal.');
      // It can take a while: VS Code starts, and asks about a folder it doesn't know.
      t.until = Date.now() + 600_000;
      const how = await this.code(code, this.box().configDir, { folder, title: clip(name, 60), file: run.file, args: run.args, until: t.until }).catch((e: Error) => {
        throw new HttpError(409, e.message);
      });
      if (how === 'failed') throw new HttpError(409, 'VS Code didn’t open. Pick Terminal.');
      this.remember('vscode');
      return { opened: true, ...(how === 'waits' ? { note: 'VS Code may ask first whether you trust this folder. The chat starts after that.' } : {}) };
    }
    if (await this.window(run)) {
      this.remember(o.where);
      return { opened: true };
    }
    // No terminal to open: the same line does it in one the person opens, for ten minutes.
    t.until = Date.now() + 600_000;
    return { opened: false, command: `${process.platform === 'win32' ? '& ' : ''}"${run.file}" "${run.args[0]}" ${run.args[1]} ${ticket}` };
  }

  private remember(where: OpenIn | undefined) {
    const s = this.settings();
    if (where && s.last !== where) this.save({ ...s, last: where });
  }

  /** Once, and only while it is fresh. */
  redeem(ticket: unknown): Ticket {
    const t = typeof ticket === 'string' ? this.tickets.get(ticket) : undefined;
    if (typeof ticket === 'string') this.tickets.delete(ticket);
    if (!t || t.until < Date.now()) throw new HttpError(410, 'This was open for too long, or was used already. Click the chat in T-Cap again.');
    return t.t;
  }

  async resume(id: string, where?: OpenIn): Promise<Opened> {
    await this.apps();
    const { place, c, keep } = this.chat(id);
    const { title, inApp } = this.shown({ place, c, keep });
    if (c.app) {
      const there = `This chat is there as “${title}”.`;
      if (await this.app()) return { opened: true, note: there };
      throw new HttpError(409, `Open the Antigravity app yourself. ${there}`);
    }
    if (where === 'app') {
      if (!inApp) throw new HttpError(409, 'This chat can’t open in an app. Pick Terminal.');
      if (place.tool === 'codex') {
        if (!(await this.link(`codex://threads/${c.session}`))) throw new HttpError(409, 'The Codex app didn’t open. Pick Terminal.');
        this.remember('app');
        return { opened: true };
      }
      this.ready(place);
      const version = await versionOf('claude', this.stop.signal);
      if (!atLeastVersion(version, CLAUDE_DESKTOP)) throw new HttpError(409, 'Your Claude Code is too old to open the app. Type "claude update" in a terminal, then try again.');
      // Claude Code itself hands the chat to the app, and it only does that in a terminal.
      return { ...(await this.open(place, c.folder, ['--desktop', '--resume', c.session], title, { where, env: { CLAUDE_CONFIG_DIR: null } })) };
    }
    // By its number when the account can find it itself, by its file when it lies in another account's folder.
    const file = place.tool === 'claude-code' && keep.dir !== place.keep.dir && !chatFile(place.keep, c.session) ? chatFile(keep, c.session) : null;
    const args = { 'claude-code': ['--resume', file ?? c.session], codex: ['resume', c.session], opencode: ['--session', c.session], antigravity: ['--conversation', c.session] }[place.tool];
    return this.open(place, c.folder, args, title, { where });
  }

  /** The arguments that start a new chat with this said first. `read`: a folder it may read without asking. */
  private begin(k: Known, text: string, title?: string, read?: string): { args: string[]; env: Ticket['env'] } {
    // A space in front, or a single word would be taken for a command and a dash for an option.
    const say = text ? [/^-|^\S+$/.test(text) ? ` ${text}` : text] : [];
    switch (k.tool) {
      case 'claude-code':
        // --add-dir takes every word up to the next option, so the name goes in between.
        return { args: [...(read ? ['--add-dir', read] : []), ...(title ? [`--name=${title}`] : []), ...say], env: {} };
      case 'codex':
        return { args: say, env: {} };
      case 'antigravity':
        return { args: [...(read ? ['--add-dir', read] : []), ...(say.length ? ['--prompt-interactive', ...say] : [])], env: {} };
      case 'opencode': {
        const had = this.env(k).env.OPENCODE_CONFIG_CONTENT;
        const config = { ...(had ? JSON.parse(had) : {}), ...(read ? { permission: { external_directory: { [`${read.replace(/\\/g, '/')}/**`]: 'allow', [path.join(read, '**')]: 'allow' } } } : {}) };
        return { args: say.length ? ['--prompt', ...say] : [], env: Object.keys(config).length ? { OPENCODE_CONFIG_CONTENT: JSON.stringify(config) } : {} };
      }
    }
  }

  async start(b: { place?: unknown; folder?: unknown; text?: unknown }, where?: OpenIn): Promise<Opened> {
    const k = this.place(String(b.place ?? ''));
    if (typeof b.folder !== 'string' || !b.folder.trim()) throw new HttpError(400, 'Pick the project’s folder.');
    const folder = this.folder(b.folder);
    const text = typeof b.text === 'string' ? b.text.trim() : '';
    if (text.length > 20_000) throw new HttpError(400, 'That is too long to start with. Put it in a file in the project, and ask the tool to read it.');
    const { args, env } = this.begin(k, text);
    return this.open(k, folder, args, text ? clip(text.split('\n')[0], 50) : 'new chat', { env, where: inTerminal(where) });
  }

  // ───────────── moving ─────────────

  /** The one that was looked at last: people look, then move. */
  private sized?: { key: string; s: ReturnType<typeof sizes> };

  private route(id: string, to: string) {
    const { place, c, keep, all } = this.chat(id);
    const next = this.place(to);
    if (next.id === place.id) throw new HttpError(400, 'It is there already.');
    // Claude Code opens another account's chat itself, from its file, and makes a copy to go on with.
    const same = place.tool === 'claude-code' && next.tool === 'claude-code' && !place.by && !next.by;
    // The most Codex can have in mind, as it last said itself.
    const window = Math.max(0, ...all.filter((x) => x.place.tool === next.tool && !next.by).map((x) => x.c.window ?? 0)) || undefined;
    return { place, c, keep, next, same, window };
  }

  async look(id: string, to: string): Promise<MoveLook> {
    const { place, c, keep, next, same, window } = this.route(id, to);
    const key = `${c.session}:${c.at}:${c.size}`;
    let s = this.sized?.key === key ? this.sized.s : undefined;
    if (!s) {
      const chat = await readChat(keep, c.session);
      if (!chat) throw new HttpError(404, 'That chat isn’t there any more.');
      s = sizes(chat, place.name);
      this.sized = { key, s };
    }
    // What the tool itself says is the number the person knows. It counts its own instructions and its
    // thinking too: those go along to another account of the same tool, and stay behind otherwise.
    const said = c.size ?? s.all;
    const size = same ? said : s.all;
    const limit = window ? Math.min(ASK_AT, Math.round(window * 0.6)) : ASK_AT;
    return { how: same ? 'same-chat' : 'files', said, size, limit: said > ASK_AT ? ASK_AT : limit, big: said > ASK_AT || size > limit, fits: !window || size < window * 0.85, compact: Math.min(s.compact, size), leavesWork: place.work && !next.work };
  }

  // ───────────── a tool asks for another one's chat ─────────────

  setShare(on: boolean): void {
    const s = this.settings();
    s.share = on || undefined;
    this.save(s);
  }

  /** What tools may have: nothing until you said yes, and never what belongs to a company account. */
  private shareable(): Listed[] {
    if (!this.settings().share) throw new HttpError(403, 'The user hasn’t allowed this yet. Tell them: in T-Cap, open “Your tools” and tick “My tools may read each other’s chats”. Then ask again.');
    return this.chatsOf(this.known())
      .filter((x) => !x.place.work)
      .sort((a, b) => b.c.at.localeCompare(a.c.at));
  }

  find(query = '', project = '', most = 12): { id: string; tool: string; title: string; asked?: string; folder: string; at: string; now?: boolean }[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const out = [];
    for (const x of this.shareable()) {
      const c = this.shown(x);
      if (project && !sameProject(c.project, project) && !sameProject(c.folder, project)) continue;
      const all = `${c.title} ${c.asked ?? ''} ${c.folder} ${x.place.name}`.toLowerCase();
      if (!words.every((w) => all.includes(w))) continue;
      // Titles are made from what was typed, and a key can have been typed.
      out.push({ id: c.id, tool: x.place.name, title: scrubSecrets(c.title).text, asked: c.asked && scrubSecrets(c.asked).text, folder: c.folder, at: c.at, now: c.now });
      if (out.length >= most) break;
    }
    return out;
  }

  /** The whole chat, laid down where the tool that asks can read it. */
  async handOver(id: string): Promise<string> {
    const x = this.shareable().find((y) => `${y.place.id}:${y.c.session}` === id);
    if (!x) throw new HttpError(404, 'There is no such chat that tools may read. Look for it with find_chats. Chats of a company account can only be moved by the user, in T-Cap.');
    const chat = await readChat(x.keep, x.c.session);
    if (!chat) throw new HttpError(404, 'That chat isn’t there any more.');
    const title = scrubSecrets(this.shown(x).title).text;
    const from = x.place.name;
    const c = carry(this.box().configDir, chat, { from, title, folder: x.c.folder }, sizes(chat, from).all > ASK_AT, true);
    return [c.prompt, chat.missing].filter(Boolean).join(' ');
  }

  async move(b: { id?: unknown; to?: unknown; compact?: unknown; sure?: unknown }, want?: OpenIn): Promise<Opened> {
    const where = inTerminal(want);
    const { place, c, keep, next, same } = this.route(String(b.id ?? ''), String(b.to ?? ''));
    this.ready(next);
    if (place.work && !next.work && b.sure !== true) throw new HttpError(409, `This is company work. Moving it to ${next.name} sends it outside the company’s account.`);
    const title = this.shown({ place, c, keep }).title;
    const file = same && !b.compact ? chatFile(keep, c.session) : null;
    if (file) return this.open(next, c.folder, ['--resume', file, '--fork-session'], title, { where });
    const chat = await readChat(keep, c.session);
    if (!chat) throw new HttpError(404, 'That chat isn’t there any more.');
    if (!fs.existsSync(c.folder)) throw new HttpError(409, `The folder ${c.folder} isn’t there any more, and a chat can only go on in its folder.`);
    const carried = carry(this.box().configDir, chat, { from: place.name, title, folder: c.folder }, !!b.compact);
    const { args, env } = this.begin(next, carried.prompt, title.replace(/[^\p{L}\p{N} .,'-]/gu, ' ').trim().slice(0, 80) || 'Moved chat', carried.dir);
    const opened = await this.open(next, c.folder, args, title, { env, where });
    const left = carried.secrets ? `${carried.secrets === 1 ? 'Something that looked like a key was' : `${carried.secrets} things that looked like keys were`} left out of what moved.` : '';
    return { ...opened, note: [opened.note, chat.missing, left].filter(Boolean).join(' ') || undefined };
  }
}
