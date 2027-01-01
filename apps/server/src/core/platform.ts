import crypto from 'node:crypto';
import path from 'node:path';
import type { StoredEvent } from '@t-cap/shared';
import { ON_DISK, Projections } from '../events/projections.js';
import { EventStore } from '../events/store.js';
import { SecretStore } from '../lib/secrets.js';
import { PROVIDER_PRESETS } from '../providers/presets.js';
import { TasksService } from '../tasks/tasks.js';
import { ToolboxService } from '../toolbox/routes.js';
import { Catalog } from './catalog.js';
import { KeepingService } from './keeping.js';

export interface PlatformOptions {
  /** Directory for events.jsonl / secrets. `null` = in-memory (tests). */
  dataDir: string | null;
  /** Connect the companies whose keys are in the environment, on an empty store. */
  seed?: boolean;
  /** Public base URL of this server. */
  publicUrl?: string;
  /** Where tools on this computer reach T-Cap. Without it: `publicUrl`. */
  localUrl?: string;
  /** Whose AI tools these are: the home folder of this computer, unless a test says otherwise. */
  home?: string;
}

/**
 * Composition root: builds every service and wires them together.
 * Nothing else should `new` these classes — that keeps dependencies explicit and testable.
 */
export class Platform {
  readonly store: EventStore;
  readonly projections = new Projections();
  readonly secrets: SecretStore;
  readonly catalog: Catalog;
  /** What each AI tool on this computer has, and moving it between them. */
  readonly toolbox: ToolboxService;
  /** The chats in every tool on this computer: opening them, and handing them on. */
  readonly tasks: TasksService;
  /** Takes the words of what was deleted out of the log. */
  readonly keeping: KeepingService;
  publicUrl: string;

  constructor(readonly opts: PlatformOptions) {
    // History goes into the projections while the log is read, once; after that they stay live.
    const apply = (e: StoredEvent) => this.projections.apply(e);
    this.store = new EventStore(opts.dataDir ? path.join(opts.dataDir, 'events.jsonl') : null, { fn: apply, ...ON_DISK });
    this.store.subscribe(apply);
    this.secrets = new SecretStore(opts.dataDir);
    this.catalog = new Catalog(this.store, this.projections, this.secrets);
    this.publicUrl = opts.publicUrl ?? 'http://localhost:4317';
    this.toolbox = new ToolboxService(this);
    this.tasks = new TasksService(this);
    this.keeping = new KeepingService(this.store, this.projections);
    if (opts.seed !== false && this.store.size === 0) for (const p of PROVIDER_PRESETS) if (p.envKey && process.env[p.envKey]) this.catalog.addProvider({ preset: p.preset });
  }

  /** What a tool shows to reach another company's model through T-Cap, which puts in the real key. */
  gatewayToken(): string {
    let t = this.secrets.get('gateway:token');
    if (!t) {
      t = `tcap_${crypto.randomBytes(24).toString('base64url')}`; // 192 random bits
      this.secrets.set('gateway:token', t);
    }
    return t;
  }

  /** With a made-up home, the programs T-Cap starts use that one too: nobody's real settings are touched. */
  homeEnv(): Record<string, string | undefined> {
    const home = this.opts.home ?? process.env.T_CAP_SYNC_HOME;
    return home ? { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: undefined, XDG_DATA_HOME: undefined, XDG_STATE_HOME: undefined, XDG_CACHE_HOME: undefined } : {};
  }

  async close(): Promise<void> {
    this.keeping.stop();
    this.toolbox.close();
    await this.tasks.close();
  }
}
