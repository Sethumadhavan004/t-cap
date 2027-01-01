import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Agent, GearChange, GearItem, GearKind, McpServerConfig, OwnInstructions, Prompt, Rule, Skill, Toolbox } from '@t-cap/shared';
import { GEAR_KINDS } from '@t-cap/shared';
import type { Platform } from '../core/platform.js';
import { HttpError, shortId } from '../lib/util.js';
import { saveStopped } from '../memory/handoffs.js';
import { scrubSecrets } from '../memory/scrub.js';
import { sendWaiting } from '../memory/stopped.js';
import { slugOf, withoutSecrets } from './formats.js';
import { type LibraryGear, rowsOf } from './rows.js';
import { ruleSlug, visibleText, wordsPrint } from './rules.js';
import { LocalToolbox } from './toolbox.js';

/** The home folder this server may look at: its own computer's, and never a real one from a test. */
function homeOf(p: Platform): string | null {
  return p.opts.home ?? process.env.T_CAP_SYNC_HOME ?? (p.opts.dataDir ? os.homedir() : null);
}

const ENTITY = { skill: 'Skill', agent: 'Agent', prompt: 'Prompt', mcp: 'McpServer' } as const;

/** The share layer's API: what each AI tool on this computer has, and moving it between them. */
export class ToolboxService {
  private made?: LocalToolbox | null;
  private watcher?: fs.FSWatcher;
  /** Moves already in the event log. The rest were made by an AI tool, in its own process. */
  private told = new Set<string>();

  constructor(private p: Platform) {}

  /** This computer's tools, or null when nobody said which home to look at (a store in memory, in tests). */
  local(): LocalToolbox | null {
    if (this.made === undefined) {
      const home = homeOf(this.p);
      this.made = home ? new LocalToolbox(home, process.env.T_CAP_CONFIG_DIR ?? path.join(home, '.config', 't-cap')) : null;
      if (this.made) this.watch(this.made);
    }
    return this.made;
  }
  get box(): LocalToolbox {
    const box = this.local();
    if (!box) throw new HttpError(409, 'This T-Cap has no computer to look at.');
    return box;
  }

  /** A move made from inside Claude Code or Antigravity shows on the page as it happens. */
  private watch(box: LocalToolbox) {
    const dir = path.join(box.configDir, 'moves');
    try {
      for (const c of box.changes(Infinity)) this.told.add(`put:${c.id}`);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      let soon: NodeJS.Timeout | undefined;
      this.watcher = fs.watch(dir, () => {
        clearTimeout(soon);
        soon = setTimeout(() => {
          for (const c of box.changes(5).reverse()) this.tell(c);
        }, 60);
        soon.unref?.();
      });
      this.watcher.unref?.();
      this.watcher.on('error', () => this.watcher?.close());
    } catch {
      /* no live updates: the page still refreshes when you come back to it */
    }
  }

  /** What the box just did, for the page and for undo. */
  async did(change: Promise<GearChange>): Promise<GearChange> {
    const c = await change;
    this.tell(c);
    return c;
  }

  private tell(c: GearChange) {
    const key = `${c.action === 'undo' ? 'undo' : 'put'}:${c.id}`;
    if (this.told.has(key) || !c.paths.length) return;
    this.told.add(key);
    this.p.store.append('toolbox', 'ToolboxChanged', { changeId: c.id, action: c.action, tool: c.tool, items: c.items, summary: c.text });
  }

  /** When T-Cap starts: where you stopped in a tool while it was closed, and its own client as new as it is. */
  async wake(): Promise<void> {
    const box = this.local();
    if (!box) return;
    const at = path.join(box.configDir, 't-cap-sync.mjs');
    const from = this.client();
    if (from && fs.existsSync(at) && !fs.readFileSync(at).equals(fs.readFileSync(from))) fs.copyFileSync(from, at);
    await sendWaiting(box.configDir, (server) => server === this.p.publicUrl, (note) => saveStopped(this.p.catalog, note));
  }

  private client(): string | undefined {
    const here = path.dirname(fileURLToPath(import.meta.url));
    return [path.join(here, 't-cap-sync.mjs'), path.resolve(here, '../../dist/t-cap-sync.mjs')].find((f) => fs.existsSync(f));
  }

  /** How a tool on this computer starts T-Cap: a copy of the client in T-Cap's own folder, so an update of T-Cap doesn't break it. */
  launch(tool: string) {
    const { configDir } = this.box;
    const from = this.client();
    const at = path.join(configDir, 't-cap-sync.mjs');
    if (!from) throw new HttpError(409, 'T-Cap’s client isn’t built yet: run `npm run build`.');
    fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
    fs.copyFileSync(from, at);
    // Tell it where T-Cap is, unless it was told about one on another computer.
    const cfg = path.join(configDir, 'sync.json');
    let server = '';
    try {
      server = JSON.parse(fs.readFileSync(cfg, 'utf8')).server ?? '';
    } catch {
      /* not told yet */
    }
    if (!server || /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(server)) fs.writeFileSync(cfg, `${JSON.stringify({ server: this.p.publicUrl, token: process.env.T_CAP_TOKEN ?? '' }, null, 2)}\n`, { mode: 0o600 });
    return { command: process.execPath, args: [at, 'mcp', '--client', tool] };
  }

  // ───────────── T-Cap's own copies ─────────────

  /** What T-Cap itself holds: your rules, and what you kept a copy of. */
  library(): LibraryGear[] {
    const { catalog: c } = this.p;
    return [
      ...this.rules().flatMap((r) => (r.waiting ? [] : [{ id: r.id, item: ruleGear(r) }])),
      ...c.list('Skill').map((s) => ({ id: s.id, item: skillGear(s) })),
      ...c.list('Agent').map((a) => ({ id: a.id, item: agentGear(a) })),
      ...c.list('Prompt').map((x) => ({ id: x.id, item: promptGear(x) })),
      ...c.list('McpServer').map((m) => ({ id: m.id, item: serverGear(c.revealMcpServer(m)) })),
    ].filter((l) => l.item.slug);
  }
  private find = (kind: GearKind, slug: string) => this.library().find((l) => l.item.kind === kind && slugOf(l.item.slug) === slug);

  /** From T-Cap to a tool. An agent brings the skills it was built with. */
  itemsFor(kind: GearKind, slug: string): GearItem[] | null {
    const hit = this.find(kind, slug);
    if (!hit) return null;
    const skills = new Set(kind === 'agent' ? this.p.catalog.get('Agent', hit.id)?.skills : []);
    return [hit, ...this.library().filter((l) => l.item.kind === 'skill' && skills.has(l.id))].map((l) => l.item);
  }

  /** From a tool into T-Cap, so it stays when the tool goes. Keys in the text are taken out; a tool server's are kept encrypted. */
  keep(o: { kind: GearKind; slug: string; tool?: string }): { id: string; notes: string[] } {
    const c = this.p.catalog;
    const had = this.find(o.kind, o.slug);
    if (had) return { id: had.id, notes: [] };
    const { found } = this.box.scan();
    const from = o.tool ?? found.find((f) => f.kind === o.kind && f.slug === o.slug && !f.stays)?.tool;
    const f = found.find((x) => x.tool === from && x.kind === o.kind && x.slug === o.slug);
    if (!from || !f) throw new HttpError(404, `Nothing called “${o.slug}” was found`);
    if (f.stays) throw new HttpError(409, `${f.name} can’t be copied: ${f.stays.charAt(0).toLowerCase()}${f.stays.slice(1)}.`);
    const item = this.box.carry(o.kind, o.slug, from);
    const source = { harness: from, importedAt: new Date().toISOString() };
    if (o.kind === 'rule') {
      const rule = c.createRule({ name: item.name, text: item.text, source });
      c.saveRules([{ id: rule.id, after: rule }]);
      return { id: rule.id, notes: [] };
    }
    if (o.kind === 'mcp') {
      const s = item.server!;
      return { id: c.createMcpServer({ name: item.name, transport: s.url ? 'http' : 'stdio', url: s.url, headers: s.headers, command: s.command, args: s.args, env: s.env, source }).id, notes: [] };
    }
    let removed = 0;
    const clean = (s: string) => {
      const r = scrubSecrets(s);
      removed += r.removed;
      return r.text;
    };
    const id = c.keepCopy(o.kind, { name: item.name, description: clean(item.description), text: clean(item.text), files: item.files?.map((x) => (x.base64 ? x : { ...x, content: clean(x.content) })) }, source);
    return { id, notes: removed ? [`${removed === 1 ? 'Something that looked like a key was' : `${removed} things that looked like keys were`} taken out of T-Cap’s copy.`] : [] };
  }

  /** T-Cap's copy goes. What the tools have stays as it is. */
  drop(kind: GearKind, slug: string): { id?: string; notes: string[] } {
    const had = kind === 'rule' ? undefined : this.find(kind, slug);
    if (had) this.p.catalog.delete(ENTITY[kind as keyof typeof ENTITY], had.id);
    return { id: had?.id, notes: [] };
  }

  // ───────────── rules ─────────────

  private turn: Promise<unknown> = Promise.resolve();
  /** One change to the rules at a time: T-Cap's own copy and the tools' files have to agree. */
  private inTurn<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.turn.then(fn, fn);
    this.turn = run.catch(() => {});
    return run;
  }

  /** Your rules, the waiting ones too. */
  private rules = () => this.p.catalog.list('Rule');

  /** Do it in the tools first, and keep it here only when that worked. One undo takes back both. */
  private async change(move: Parameters<LocalToolbox['rules']>[0], save: { id: string; after: Rule | null }[], alone: string): Promise<GearChange> {
    let c = await this.did(this.box.rules(move));
    // Nothing in a tool changed, but T-Cap's own copy does: that can be undone too.
    if (!c.paths.length) c = { id: shortId('only_', 8), at: new Date().toISOString(), text: alone, action: move.items ? 'put' : 'take', tool: 't-cap', items: (move.items ?? []).map((i) => ({ kind: i.kind, slug: i.slug, name: i.name })), paths: ['T-Cap'], notes: c.notes };
    this.p.catalog.saveRules(save, { changeId: c.id });
    return c;
  }

  /** Is this title taken, in T-Cap or in a tool? */
  private taken(slug: string) {
    return this.library().some((l) => l.item.kind === 'rule' && l.item.slug === slug) || this.box.scan().found.some((f) => f.kind === 'rule' && f.slug === slug);
  }

  private lost = (texts: { name?: unknown; text?: unknown }[]) => (texts.some((t) => scrubSecrets(`${t.name ?? ''}\n${t.text ?? ''}`).removed) ? ['Something that looked like a key was taken out. Rules go to every tool, so keys don’t belong in them.'] : []);

  /** New rules: into every tool that is ready. */
  addRules(input: { name: string; text: string }[]): Promise<GearChange> {
    return this.inTurn(async () => {
      if (!input.length || input.length > 50) throw new HttpError(400, 'Send between 1 and 50 rules');
      const made = input.map((i) => this.p.catalog.createRule(i));
      const slugs = made.map((r) => ruleSlug(r.name));
      for (const [i, r] of made.entries()) if (slugs.indexOf(slugs[i]) !== i || this.taken(slugs[i])) throw new HttpError(409, `You already have a rule called “${r.name}”. Change that one, or give this one another title.`);
      const c = await this.change({ items: made.map(ruleGear), every: true }, made.map((r) => ({ id: r.id, after: r })), made.length > 1 ? `${made.length} rules are in T-Cap` : `${made[0].name} is in T-Cap`);
      return { ...c, notes: [...c.notes, ...this.lost(input)] };
    });
  }

  /** Change what a rule says, or what it is called, everywhere it is switched on. */
  editRule(slug: string, patch: { name?: string; text?: string }): Promise<GearChange> {
    return this.inTurn(async () => {
      const had = this.rules().find((r) => !r.waiting && ruleSlug(r.name) === slug);
      if (!had && !this.taken(slug)) throw new HttpError(404, `There is no rule called “${slug}”`);
      const after = had ? this.p.catalog.editedRule(had.id, patch) : this.p.catalog.createRule({ name: patch.name ?? '', text: patch.text ?? '' });
      const next = ruleSlug(after.name);
      if (next !== slug && this.taken(next)) throw new HttpError(409, `You already have a rule called “${after.name}”. Give this one another title.`);
      const c = await this.change({ items: [ruleGear(after)], was: slug }, [{ id: after.id, after }], `${after.name} is changed`);
      return { ...c, notes: [...c.notes, ...this.lost([patch])] };
    });
  }

  removeRule(slug: string): Promise<GearChange> {
    return this.inTurn(async () => {
      const had = this.rules().find((r) => !r.waiting && ruleSlug(r.name) === slug);
      const found = this.box.scan().found.find((f) => f.kind === 'rule' && f.slug === slug);
      if (!had && !found) throw new HttpError(404, `There is no rule called “${slug}”`);
      const name = had?.name ?? found!.name;
      return this.change({ was: slug, name }, had ? [{ id: had.id, after: null }] : [], `${name} is deleted`);
    });
  }

  /**
   * A model would like a rule. It is written down and nothing more: a rule changes every tool for
   * good, and a web page could have talked the model into it, so only the person makes it one.
   */
  suggestRule(s: { title: string; text: string; why?: string }, from: string): Rule {
    if (s.text.length > 4000) throw new HttpError(413, 'A suggested rule can have 4,000 letters at most');
    const mine = this.rules();
    const rule = this.p.catalog.createRule({ name: s.title, text: s.text.replace(/\n\s*\n\s*\n/g, '\n\n'), waiting: { from, ...(s.why ? { why: visibleText(scrubSecrets(s.why).text).replace(/\s+/g, ' ').slice(0, 300) } : {}) } });
    // In some tools @path pulls a whole file into every session. Looked for in the words as they are
    // kept: before that, a character you can't see could sit between the @ and the path.
    if (/@(?=[~./\\]|[\w-]+[./\\:])/.test(`${rule.name}\n${rule.text}`)) throw new HttpError(400, 'Write the rule itself, without @. In some tools that opens a file.');
    const same = mine.find((r) => ruleSlug(r.name) === ruleSlug(rule.name) && r.text === rule.text);
    if (same) throw new HttpError(409, same.waiting ? 'This was suggested already, and waits for the user' : 'The user has this rule already');
    if (mine.filter((r) => r.waiting).length >= 20) throw new HttpError(429, 'There are 20 suggested rules waiting already. The user has to look at those first.');
    this.p.catalog.saveRules([{ id: rule.id, after: rule }]);
    return rule;
  }

  /** What waits for a yes, and the rule it would change if that has the same title. */
  waiting(): Toolbox['waiting'] {
    const all = this.rules();
    return all.filter((r) => r.waiting).map((r) => {
      const had = all.find((x) => !x.waiting && ruleSlug(x.name) === ruleSlug(r.name));
      return { ...r, ...(had ? { changes: had.text } : {}) };
    });
  }

  private mustWait(id: string): Rule {
    const r = this.rules().find((x) => x.id === id && x.waiting);
    if (!r) throw new HttpError(404, 'That suggestion isn’t waiting any more');
    return r;
  }

  /** Yes to a suggestion, in the words the person saw (and may have changed), not in whatever it says by now. */
  acceptRule(id: string, words: { name: string; text: string }): Promise<GearChange> {
    return this.inTurn(async () => {
      const w = this.mustWait(id);
      const after = this.p.catalog.editedRule(w.id, words);
      const slug = ruleSlug(after.name);
      const had = this.rules().find((r) => !r.waiting && ruleSlug(r.name) === slug);
      // The same title as a rule you have: it changes that one, where that one is switched on.
      if (had) return this.change({ items: [ruleGear(after)], was: slug }, [{ id: had.id, after: { ...had, name: after.name, text: after.text, updatedAt: after.updatedAt } }, { id: w.id, after: null }], `${after.name} is changed`);
      if (this.taken(slug)) throw new HttpError(409, `One of your tools has a rule called “${after.name}” already. Give this one another title.`);
      return this.change({ items: [ruleGear(after)], every: true }, [{ id: w.id, after }], `${after.name} is in T-Cap`);
    });
  }

  dismissRule(id: string): GearChange {
    const w = this.mustWait(id);
    const c: GearChange = { id: shortId('only_', 8), at: new Date().toISOString(), text: `${w.name} was not added`, action: 'take', tool: 't-cap', items: [{ kind: 'rule', slug: ruleSlug(w.name), name: w.name }], paths: ['T-Cap'], notes: [] };
    this.p.catalog.saveRules([{ id: w.id, after: null }], { changeId: c.id });
    return c;
  }

  /** What people wrote in their tools' own files, and which parts of it are rules already. */
  instructions(): OwnInstructions[] {
    const own = this.box.instructions();
    const have = new Set(this.library().filter((l) => l.item.kind === 'rule').map((l) => wordsPrint(l.item)));
    return own.map((o) => ({ ...o, sections: o.sections.map((s) => ({ ...s, ...(have.has(wordsPrint(s)) ? { already: true as const } : {}) })) }));
  }

  undo(id: string): Promise<GearChange> {
    return this.inTurn(async () => {
      const kept = this.p.projections.ruleChanges.get(id);
      if (kept?.some((k) => (this.p.catalog.get('Rule', k.id)?.updatedAt ?? null) !== (k.after?.updatedAt ?? null))) throw new HttpError(409, 'That rule has changed since, so T-Cap left it as it is');
      let c: GearChange;
      if (id.startsWith('only_')) {
        if (!kept) throw new HttpError(409, 'That was undone already');
        const name = (kept[0].before ?? kept[0].after)?.name ?? 'The rule';
        c = { id, at: new Date().toISOString(), text: `Undone: ${name}`, action: 'undo', tool: 't-cap', items: [], paths: ['T-Cap'], notes: [] };
      } else c = await this.did(this.box.undo(id));
      if (kept) this.p.catalog.saveRules([...kept].reverse().map((k) => ({ id: k.id, after: k.before })), { undoes: id });
      return c;
    });
  }

  close() {
    this.watcher?.close();
  }
}

const ruleGear = (r: Rule): GearItem => ({ kind: 'rule', slug: ruleSlug(r.name), name: r.name, description: r.text.replace(/\s+/g, ' ').slice(0, 160), text: r.text });
const skillGear = (s: Skill): GearItem => ({ kind: 'skill', slug: slugOf(s.name), name: s.name, description: (s.description || s.name).trim(), text: s.instructions.trim(), ...(s.files?.length ? { files: s.files } : {}) });
const agentGear = (a: Agent): GearItem => ({ kind: 'agent', slug: slugOf(a.name), name: a.name, description: (a.description || `Work as ${a.name}`).trim(), text: (a.instructions || a.description || a.name).trim() });
const promptGear = (x: Prompt): GearItem => ({ kind: 'prompt', slug: slugOf(x.name), name: x.name, description: (x.description || x.name).trim(), text: x.body.trim() });
/** With its keys: it only goes from here to a tool on the same computer. */
const serverGear = (m: McpServerConfig): GearItem => ({ kind: 'mcp', slug: slugOf(m.name), name: m.name, description: '', text: '', server: m.transport === 'http' ? { url: m.url, headers: m.headers } : { command: m.command, args: m.args ?? [], env: m.env } });

export function registerToolboxRoutes(app: FastifyInstance, p: Platform) {
  const s = p.toolbox;

  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const pick = (b: Record<string, unknown>) => {
    const kind = b.kind as GearKind;
    const slug = str(b.slug);
    if (!GEAR_KINDS.includes(kind) || !slug) throw new HttpError(400, 'Say which thing: kind and slug');
    return { kind, slug };
  };
  const need = (v: unknown, what: string) => {
    const x = str(v);
    if (!x) throw new HttpError(400, `${what} is needed`);
    return x;
  };
  const body = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>;

  app.get('/api/toolbox', async (): Promise<Toolbox> => {
    const scan = s.box.scan();
    return { tools: scan.tools, rows: rowsOf(scan.found, s.library(), scan.own), problems: scan.problems, connected: scan.connected, waiting: s.waiting() };
  });

  /** One thing in full, from a tool or (`tool=t-cap`) from T-Cap. Never with keys. */
  app.get('/api/toolbox/item', async (req) => {
    const q = req.query as Record<string, unknown>;
    const { kind, slug } = pick(q);
    const tool = need(q.tool, 'tool');
    if (tool !== 't-cap') return s.box.read(kind, slug, tool);
    const item = s.itemsFor(kind, slug)?.[0];
    if (!item) throw new HttpError(404, `T-Cap has no ${kind} called “${slug}”`);
    return { ...item, ...(item.server ? { server: withoutSecrets(item.server) } : {}), path: 'T-Cap' };
  });

  /** T-Cap's copies, for the program inside your AI tools. Tool servers come without their keys. */
  app.get('/api/toolbox/library', async () => s.library().map((l) => ({ ...l.item, ...(l.item.server ? { server: withoutSecrets(l.item.server) } : {}) })));

  app.post('/api/toolbox/put', async (req) => {
    const b = body(req);
    const what = pick(b);
    const from = str(b.from);
    const to = need(b.to, 'to');
    // From a named tool, else from T-Cap's copy, else from whichever tool has it.
    const items = from && from !== 't-cap' ? null : s.itemsFor(what.kind, what.slug);
    if (from === 't-cap' && !items) throw new HttpError(404, `T-Cap has no ${what.kind} called “${what.slug}”`);
    return s.did(s.box.put({ ...what, to, replace: b.replace === true, ...(items ? { items } : { from }) }));
  });
  app.post('/api/toolbox/all', async (req) => {
    const b = body(req);
    return s.did(s.box.putAll({ from: need(b.from, 'from'), to: need(b.to, 'to'), plugins: b.plugins === true }));
  });
  app.post('/api/toolbox/take', async (req) => s.did(s.box.take({ ...pick(body(req)), tool: need(body(req).tool, 'tool') })));
  app.post('/api/toolbox/undo', async (req) => s.undo(need(body(req).id, 'id')));
  // T-Cap out of every tool: first what would go, then, when you say so, it does.
  app.get('/api/toolbox/out', async () => s.box.takeOutPlan());
  app.post('/api/toolbox/out', async (req) => s.did(s.box.takeOut({ keepMoved: body(req).keepMoved === true })));
  // A connected tool also saves by itself where you stop, if it can.
  app.post('/api/toolbox/connect', async (req) => {
    const tool = need(body(req).tool, 'tool');
    return s.did(s.box.connect(tool, body(req).on !== false ? s.launch(tool) : null, { saves: true }));
  });
  app.post('/api/toolbox/saving', async (req) => {
    const tool = need(body(req).tool, 'tool');
    return s.did(s.box.saving(tool, body(req).on !== false ? s.launch(tool) : null));
  });

  // Rules: written once, in every tool.
  const words = (v: unknown) => {
    const r = (v ?? {}) as Record<string, unknown>;
    if (typeof r.name !== 'string' || !r.name.trim()) throw new HttpError(400, 'A rule needs a title');
    return { name: r.name, text: typeof r.text === 'string' ? r.text : '' };
  };
  const param = (req: FastifyRequest, k: string) => String((req.params as Record<string, unknown>)[k] ?? '');
  app.post('/api/toolbox/rules', async (req) => {
    const list = body(req).rules;
    if (!Array.isArray(list)) throw new HttpError(400, 'Send the rules as a list');
    return s.addRules(list.map(words));
  });
  app.put('/api/toolbox/rules/:slug', async (req) => s.editRule(param(req, 'slug'), words(body(req))));
  app.delete('/api/toolbox/rules/:slug', async (req) => s.removeRule(param(req, 'slug')));
  app.post('/api/toolbox/waiting/:id', async (req) => s.acceptRule(param(req, 'id'), words(body(req))));
  app.delete('/api/toolbox/waiting/:id', async (req) => s.dismissRule(param(req, 'id')));
  app.get('/api/toolbox/instructions', async () => ({ own: s.instructions() }));

  /** T-Cap's own copy of something, or (`on: false`) not any more. */
  app.post('/api/toolbox/keep', async (req) => {
    const b = body(req);
    const what = pick(b);
    return b.on === false ? s.drop(what.kind, what.slug) : s.keep({ ...what, tool: str(b.tool) });
  });
}
