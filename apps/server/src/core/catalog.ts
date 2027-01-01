import type {
  GearItem,
  ItemFile,
  McpServerConfig,
  Memory,
  MemoryType,
  ModelInfo,
  ProviderConfig,
  ProviderView,
  Rule,
  Skill,
} from '@t-cap/shared';
import { MEMORY_TYPES, parseModelRef } from '@t-cap/shared';
import { scrubSecrets } from '../memory/scrub.js';
import type { EventStore } from '../events/store.js';
import type { EntityKind, EntityMap, Projections } from '../events/projections.js';
import { hideCommand, isHidden } from '../lib/hide-keys.js';
import { SecretStore } from '../lib/secrets.js';
import { MAX_RULE, cleanRule } from '../toolbox/rules.js';

export const SECRET_MASK = '••••';
import { HttpError, diffKeys, now, shortId, uniqueSlug } from '../lib/util.js';
import { mergeModels } from './quick-connect.js';
import { ADAPTERS } from '../providers/index.js';
import { PROVIDER_PRESETS, presetById } from '../providers/presets.js';

/** A skill's files live in the event log, so they have to stay small, and their names have to be safe on every computer they reach. */
const MAX_SKILL_FILES = 60;
const MAX_SKILL_BYTES = 1024 * 1024;
function cleanFiles(files: ItemFile[]): ItemFile[] {
  const out = files.map((f) => ({ path: String(f?.path ?? '').replace(/\\/g, '/'), content: String(f?.content ?? ''), ...(f?.base64 ? { base64: true as const } : {}) }));
  for (const f of out) if (!f.path || f.path.length > 200 || f.path.split('/').some((x) => !x || x === '.' || x === '..') || /[:*?"<>|\0]/.test(f.path)) throw new HttpError(400, `“${f.path}” isn’t a file name a skill can have`);
  if (out.length > MAX_SKILL_FILES || out.reduce((n, f) => n + f.content.length, 0) > MAX_SKILL_BYTES) throw new HttpError(413, 'This skill’s files are too big to keep in T-Cap (60 files and 1 MB at most). It can still go from tool to tool.');
  return out;
}

export const streamOf = (kind: EntityKind, id: string) => `${kind.toLowerCase()}-${id}`;

/**
 * Commands: the *only* code that writes entity events.
 * Pattern for each: load current state from projections → validate → decide → append event.
 */
export class Catalog {
  constructor(
    private store: EventStore,
    private p: Projections,
    readonly secrets: SecretStore,
  ) {}

  // ───────────── generic ─────────────
  list<K extends EntityKind>(kind: K): EntityMap[K][] {
    return [...this.p.entities[kind].values()] as EntityMap[K][];
  }
  get<K extends EntityKind>(kind: K, id: string): EntityMap[K] | undefined {
    return this.p.entities[kind].get(id) as EntityMap[K] | undefined;
  }
  must<K extends EntityKind>(kind: K, id: string): EntityMap[K] {
    const e = this.get(kind, id);
    if (!e) throw new HttpError(404, `${kind} "${id}" not found`);
    return e;
  }
  private created<K extends EntityKind>(kind: K, entity: EntityMap[K]) {
    this.store.append(streamOf(kind, entity.id), `${kind}Created`, { entity, summary: `created` });
    return entity;
  }
  private updated<K extends EntityKind>(kind: K, before: EntityMap[K], after: EntityMap[K]) {
    const changes = diffKeys(before as any, after as any, ['updatedAt']);
    if (!changes.length) return before;
    // The history says what changed. A key in a command isn't for the history.
    const said = (x: EntityMap[K]): any => (kind === 'McpServer' ? hideCommand(x as McpServerConfig) : x);
    const [was, is] = [said(before), said(after)];
    const summary = changes
      .map((k) => {
        const a = was[k];
        const b = is[k];
        if (typeof a === 'string' || typeof b === 'string' || a == null || b == null) {
          const s = (v: unknown) => (v == null || v === '' ? '∅' : String(v).length > 40 ? String(v).slice(0, 40) + '…' : String(v));
          return `${k}: ${s(a)} → ${s(b)}`;
        }
        if (Array.isArray(a) && Array.isArray(b)) {
          const added = b.filter((x) => !a.includes(x));
          const removed = a.filter((x) => !b.includes(x));
          return `${k}: ${[...added.map((x) => '+' + x), ...removed.map((x) => '−' + x)].join(' ') || 'reordered'}`;
        }
        return `${k} changed`;
      })
      .join('; ');
    this.store.append(streamOf(kind, after.id), `${kind}Updated`, { entity: after, changes, summary });
    return after;
  }
  delete(kind: EntityKind, id: string) {
    this.must(kind, id);
    this.store.append(streamOf(kind, id), `${kind}Deleted`, { id, summary: 'deleted' });
    if (kind === 'McpServer') for (const f of ['env', 'headers'] as const) this.secrets.delete(`mcp:${id}:${f}`);
    if (kind === 'Provider') this.secrets.delete(`provider:${id}:headers`);
  }

  // ───────────── credentials inside configs ─────────────
  // MCP env vars and HTTP headers routinely hold tokens (GITHUB_TOKEN, Authorization: Bearer …).
  // Their values live in the encrypted SecretStore; events and API views only ever carry the
  // names with a placeholder. A client may send the placeholder back to mean "keep this value".

  /** Store real values, return the masked map that goes into the event. */
  private seal(scope: 'mcp' | 'provider', id: string, field: 'env' | 'headers', values: Record<string, string> | undefined, previous?: Record<string, string>) {
    const key = `${scope}:${id}:${field}`;
    if (!values || !Object.keys(values).length) {
      this.secrets.delete(key);
      return undefined;
    }
    const old = this.reveal(scope, id, field, previous) ?? {};
    const real = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v === SECRET_MASK ? (old[k] ?? '') : String(v)]));
    this.secrets.set(key, JSON.stringify(real));
    return Object.fromEntries(Object.keys(real).map((k) => [k, SECRET_MASK]));
  }

  private reveal(scope: 'mcp' | 'provider', id: string, field: 'env' | 'headers', stored?: Record<string, string>) {
    const raw = this.secrets.get(`${scope}:${id}:${field}`);
    if (raw) return JSON.parse(raw) as Record<string, string>;
    // Configs saved before values were sealed still hold them inline.
    return stored && Object.values(stored).some((v) => v !== SECRET_MASK) ? stored : undefined;
  }

  /** The config with real env/header values, for actually connecting. Never return this from the API. */
  revealMcpServer(cfg: McpServerConfig): McpServerConfig {
    return { ...cfg, env: this.reveal('mcp', cfg.id, 'env', cfg.env), headers: this.reveal('mcp', cfg.id, 'headers', cfg.headers) };
  }

  // ───────────── providers ─────────────
  presets() {
    return PROVIDER_PRESETS.map((p) => ({ ...p, connected: this.list('Provider').some((c) => c.preset === p.preset) }));
  }

  providerView(cfg: ProviderConfig): ProviderView {
    const preset = presetById(cfg.preset);
    const stored = this.secrets.has(`provider:${cfg.id}`);
    const env = !!(preset?.envKey && process.env[preset.envKey]);
    return { ...cfg, hasKey: stored || env, keySource: stored ? 'stored' : env ? 'env' : 'none', needsKey: preset?.needsKey ?? false };
  }

  addProvider(input: { preset: string; id?: string; name?: string; baseUrl?: string; apiKey?: string; models?: ModelInfo[]; headers?: Record<string, string> }) {
    const preset = presetById(input.preset);
    if (!preset) throw new HttpError(400, `Unknown provider preset "${input.preset}"`);
    const id = input.id ? input.id.toLowerCase().replace(/[^a-z0-9-]/g, '-') : uniqueSlug(preset.preset, (s) => !!this.get('Provider', s));
    if (this.get('Provider', id)) throw new HttpError(409, `Provider "${id}" already exists`);
    const t = now();
    const cfg: ProviderConfig = {
      id,
      preset: preset.preset,
      name: input.name || preset.name,
      dialect: preset.dialect,
      baseUrl: input.baseUrl || preset.baseUrl,
      enabled: true,
      models: input.models?.length ? input.models : preset.models,
      headers: this.seal('provider', id, 'headers', input.headers),
      color: preset.color,
      createdAt: t,
      updatedAt: t,
    };
    if (input.apiKey) this.setProviderKey(id, input.apiKey, false);
    return this.created('Provider', cfg);
  }

  updateProvider(id: string, patch: Partial<ProviderConfig> & { apiKey?: string }) {
    const before = this.must('Provider', id);
    const { apiKey, ...rest } = patch;
    if (apiKey !== undefined) this.setProviderKey(id, apiKey);
    const after: ProviderConfig = {
      ...before,
      ...pick(rest, ['name', 'baseUrl', 'enabled', 'models', 'color']),
      ...(rest.headers !== undefined ? { headers: this.seal('provider', id, 'headers', rest.headers, before.headers) } : {}),
      id: before.id,
      updatedAt: now(),
    };
    return this.updated('Provider', before, after);
  }

  setProviderKey(id: string, key: string, audit = true) {
    if (key) this.secrets.set(`provider:${id}`, key.trim());
    else this.secrets.delete(`provider:${id}`);
    // Audit trail without the secret itself.
    if (audit) this.store.append(`provider-${id}`, 'ProviderKeyChanged', { id, hasKey: !!key });
  }

  /** Everything needed to call a model: config + key + adapter + pricing. */
  resolveModel(ref: string) {
    const { providerId, modelId } = parseModelRef(ref);
    const stored = this.get('Provider', providerId);
    const config = stored && { ...stored, headers: this.reveal('provider', stored.id, 'headers', stored.headers) };
    if (!config) throw new HttpError(400, `Provider "${providerId}" is not connected (model ${ref}). Add its key again under Your tools.`);
    if (!config.enabled) throw new HttpError(400, `Provider "${config.name}" is disabled`);
    const preset = presetById(config.preset);
    const apiKey = this.secrets.get(`provider:${config.id}`) ?? (preset?.envKey ? process.env[preset.envKey] : undefined);
    if (preset?.needsKey && !apiKey && config.dialect !== 'anthropic') {
      throw new HttpError(400, `No API key for ${config.name}. Add one under Your tools.`);
    }
    const info = config.models.find((m) => m.id === modelId) ?? preset?.models.find((m) => m.id === modelId);
    return { config, apiKey, modelId, info, adapter: ADAPTERS[config.dialect] };
  }

  async refreshModels(id: string) {
    this.must('Provider', id);
    const { config: cfg, apiKey, adapter } = this.resolveModel(`${id}/x`);
    const live = await adapter.listModels({ config: cfg, apiKey });
    if (!live.length) return cfg;
    // Ours first, in their order; then the ones the provider added.
    const known = new Map([...(presetById(cfg.preset)?.models ?? []), ...cfg.models].map((m) => [m.id, m]));
    const models = mergeModels([...known.values()], live);
    return this.updateProvider(id, { models });
  }

  // ───────────── what T-Cap keeps a copy of ─────────────
  /** A skill, an agent or a prompt from one of the tools. A tool server has keys in it: see createMcpServer. */
  keepCopy(kind: 'skill' | 'agent' | 'prompt', item: Pick<GearItem, 'name' | 'description' | 'text' | 'files'>, source: Skill['source']): string {
    const name = item.name.trim();
    if (!name) throw new HttpError(400, 'It needs a name');
    const t = now();
    const entity = { name, description: item.description, source, createdAt: t, updatedAt: t };
    if (kind === 'skill') return this.created('Skill', { id: uniqueSlug(name, (s) => !!this.get('Skill', s)), ...entity, instructions: item.text, ...(item.files?.length ? { files: cleanFiles(item.files) } : {}) }).id;
    if (kind === 'agent') return this.created('Agent', { id: uniqueSlug(name, (s) => !!this.get('Agent', s)), ...entity, instructions: item.text, skills: [] }).id;
    return this.created('Prompt', { id: uniqueSlug(name, (s) => !!this.get('Prompt', s)), ...entity, body: item.text }).id;
  }

  // ───────────── rules ─────────────
  /** Text made safe here, the one place rules are written: no keys, nothing you can't see (toolbox/rules.ts). */
  private ruleWords(name: unknown, text: unknown) {
    if (String(text ?? '').length > MAX_RULE) throw new HttpError(413, `A rule can have ${MAX_RULE.toLocaleString('en')} letters at most. Split it in two.`);
    const r = cleanRule(scrubSecrets(String(name ?? '')).text, scrubSecrets(String(text ?? '')).text);
    if (!r.name) throw new HttpError(400, 'A rule needs a title');
    return r;
  }
  createRule(input: { name: string; text: string; waiting?: Rule['waiting']; source?: Rule['source'] }): Rule {
    const t = now();
    const words = this.ruleWords(input.name, input.text);
    return { id: shortId('rule_', 8), ...words, ...(input.waiting ? { waiting: input.waiting } : {}), ...(input.source ? { source: input.source } : {}), createdAt: t, updatedAt: t };
  }
  editedRule(id: string, patch: { name?: string; text?: string }): Rule {
    const { waiting: _w, ...before } = this.must('Rule', id);
    return { ...before, ...this.ruleWords(patch.name ?? before.name, patch.text ?? before.text), updatedAt: now() };
  }
  /** Rules are saved after they reached the tools, under the same id, so one undo takes back both. */
  saveRules(rules: { id: string; after: Rule | null }[], extra: { changeId?: string; undoes?: string } = {}) {
    for (const { id, after } of rules) {
      const had = this.get('Rule', id);
      // The summary shows in the log: what happened, never what the rule says.
      if (after) this.store.append(streamOf('Rule', id), had ? 'RuleUpdated' : 'RuleCreated', { entity: after, ...extra, summary: had ? 'changed' : after.waiting ? 'suggested' : 'created' });
      else if (had) this.store.append(streamOf('Rule', id), 'RuleDeleted', { id, ...extra, summary: 'deleted' });
    }
  }

  // ───────────── MCP servers ─────────────
  private assertWhole(s: Partial<McpServerConfig>) {
    if (isHidden([s.command, s.args, s.url])) throw new HttpError(400, `There are dots where a key was. Write the key there, or better the name of a variable, like \${MY_KEY}.`);
  }
  /** Says what is wrong with it, before anything is made. */
  checkMcpServer(input: Partial<McpServerConfig>) {
    if (typeof input.name !== 'string' || !input.name.trim()) throw new HttpError(400, 'MCP server needs a name');
    this.assertWhole(input);
    if (input.transport === 'stdio' && !input.command) throw new HttpError(400, 'stdio MCP server needs a command');
    if (input.transport === 'http' && !input.url) throw new HttpError(400, 'http MCP server needs a url');
  }
  createMcpServer(input: Omit<McpServerConfig, 'id' | 'createdAt' | 'updatedAt' | 'enabled'> & { enabled?: boolean; id?: string }) {
    this.checkMcpServer(input);
    const t = now();
    const id = uniqueSlug(input.id ?? input.name, (s) => !!this.get('McpServer', s));
    return this.created('McpServer', {
      ...input,
      id,
      env: this.seal('mcp', id, 'env', input.env),
      headers: this.seal('mcp', id, 'headers', input.headers),
      name: input.name.trim(),
      enabled: input.enabled ?? true,
      createdAt: t,
      updatedAt: t,
    });
  }
  // ───────────── memory ─────────────
  /** Secrets are removed from the text here, the one place notes are written, so no path can skip it. */
  createMemory(input: Partial<Omit<Memory, 'id' | 'createdAt' | 'updatedAt'>> & { title: string }): Memory {
    const title = String(input.title ?? '').trim().slice(0, 200);
    if (!title) throw new HttpError(400, 'A memory needs a title');
    const t = now();
    return this.created('Memory', {
      id: shortId('note_', 8), // not made of the title: the id stays when the words go
      title: scrubSecrets(title).text,
      description: scrubSecrets(String(input.description ?? '').slice(0, 500)).text,
      body: scrubSecrets(String(input.body ?? '')).text,
      type: memoryType(input.type),
      ...(input.project ? { project: String(input.project).slice(0, 200) } : {}),
      source: { harness: 't-cap', ...input.source },
      ...(input.handoff ? { handoff: true } : {}),
      createdAt: t,
      updatedAt: t,
    });
  }
  updateMemory(id: string, patch: Partial<Memory>) {
    const before = this.must('Memory', id);
    const p = pick(patch, ['title', 'description', 'body', 'type', 'project', 'source']);
    for (const k of ['title', 'description', 'body'] as const) if (p[k] !== undefined) p[k] = scrubSecrets(String(p[k])).text;
    if (p.type !== undefined) p.type = memoryType(p.type);
    if (p.title !== undefined && !p.title.trim()) throw new HttpError(400, 'A memory needs a title');
    return this.updated('Memory', before, { ...before, ...p, updatedAt: now() });
  }
}

function pick<T extends object, K extends keyof T>(o: T, keys: K[]): Partial<Pick<T, K>> {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

function memoryType(t: unknown): MemoryType {
  return MEMORY_TYPES.includes(t as MemoryType) ? (t as MemoryType) : 'note';
}
