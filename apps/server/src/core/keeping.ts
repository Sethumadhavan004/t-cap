/**
 * What is deleted is gone. Everything T-Cap knows is in one log that only grows, so without this a
 * deleted note would be out of sight and still on the disk. Its words leave the log a minute later;
 * that there was a note, and when it went, stays.
 *
 * It also finishes the job for chats, posts and comparisons that were deleted in older versions of
 * T-Cap, which kept those in the same log.
 *
 * What it can't reach: backups made before.
 */
import type { StoredEvent } from '@t-cap/shared';
import type { Projections } from '../events/projections.js';
import type { EventStore } from '../events/store.js';
import { noteId } from '../lib/util.js';

const LOOK_MS = 10 * 60_000;
/** A log up to this size is rewritten in a moment. A bigger one only once a day. */
const SMALL = 100_000_000;
const ONCE_A_DAY = 20 * 3_600_000;

/** A run without its words. A fault can quote the question, so it goes too. */
const bareRun = (r: any) => ({ ...r, input: '', output: '', ...(r?.error ? { error: '' } : {}), removed: true });
const bareCase = (r: any) => ({ ...r, output: '', ...(r?.reason ? { reason: '' } : {}), ...(r?.error ? { error: '' } : {}) });
const bareNote = (d: any) => ({ entity: { ...d.entity, id: noteId(d.entity.id), title: '', description: '', body: '' }, summary: '' });

/**
 * What is left of each kind of event. Written as what stays wherever the event is mostly words. A kind
 * that isn't here keeps nothing at all.
 */
export const LEFT: Record<string, (data: any) => unknown> = {
  MemoryCreated: bareNote,
  MemoryUpdated: (d) => ({ ...bareNote(d), changes: [] }),
  MemoryDeleted: (d) => ({ ...d, id: noteId(d.id), emptied: true }),
  // From older versions.
  RunStarted: (d) => ({ run: bareRun(d.run), agent: d.agent && { id: d.agent.id, name: d.agent.name }, depth: d.depth }),
  RunMessage: (d) => ({ runId: d.runId, message: { role: d.message?.role, content: '' } }),
  ToolCalled: (d) => ({ runId: d.runId, call: { id: d.call?.id, name: d.call?.name } }),
  ToolResult: (d) => ({ runId: d.runId, id: d.id, name: d.name, content: '', isError: d.isError, ms: d.ms }),
  RunCompleted: (d) => ({ run: bareRun(d.run) }),
  RunFailed: (d) => ({ run: bareRun(d.run) }),
  RunCancelled: (d) => ({ run: bareRun(d.run) }),
  ConversationStarted: (d) => ({ ...d, title: '' }),
  ConversationRenamed: (d) => ({ ...d, title: '' }),
  ConversationSet: (d) => d,
  ConversationDeleted: (d) => ({ ...d, emptied: true }),
  PostCreated: (d) => ({ post: { ...d.post, text: '' } }),
  PostUpdated: (d) => ({ post: { ...d.post, text: '' } }),
  PostDeleted: (d) => ({ ...d, emptied: true }),
  BenchmarkStarted: (d) => ({ run: { ...d.run, results: (d.run?.results ?? []).map(bareCase), removed: true } }),
  BenchmarkCaseScored: (d) => ({ ...d, result: bareCase(d.result) }),
  BenchmarkCompleted: (d) => ({ ...d, ...(d.error ? { error: '' } : {}) }),
  BenchmarkDeleted: (d) => ({ ...d, emptied: true }),
};
const emptied = (e: StoredEvent) => (LEFT[e.type] ? LEFT[e.type](e.data) : {});

export class KeepingService {
  private timer?: NodeJS.Timeout;
  private soon?: NodeJS.Timeout;
  private last = 0;
  private busy = false;
  private problem?: string;

  constructor(
    private readonly store: EventStore,
    private readonly projections: Projections,
  ) {}

  /** From now on, look by itself. Only the server does; a test that opens the log for a moment doesn't. */
  start() {
    const look = () => void this.look();
    this.soon = setTimeout(look, 60_000).unref();
    this.timer = setInterval(look, LOOK_MS).unref();
  }
  stop() {
    clearTimeout(this.soon);
    clearInterval(this.timer);
  }

  private async look(now = Date.now()) {
    if (this.store.room().bytes > SMALL && now - this.last < ONCE_A_DAY) return;
    this.last = now;
    await this.clean().catch(() => {}); // said, and kept in `problem`
  }

  /** Takes the words out that have to go, and says how many streams. Safe to stop at any moment: the next look finds what is left. */
  async clean(): Promise<number> {
    const going = new Map(this.projections.emptying);
    if (this.busy || !going.size) return 0;
    this.busy = true;
    try {
      const { bytes, free } = this.store.room();
      const needs = bytes * 1.05 + 50_000_000;
      if (free !== undefined && free < needs) throw new Error(`the disk needs ${gb(needs)} of room for that and has ${gb(free)}`);
      // The name of an old note's stream is its title.
      if (!(await this.store.rewrite(going, emptied, (s) => (s.startsWith('memory-') ? `memory-${noteId(s.slice(7))}` : s)))) return 0;
      this.projections.emptied(going);
      this.store.append('t-cap', 'TextsRemoved', { others: going.size });
      this.problem = undefined;
      return going.size;
    } catch (err) {
      const why = `Texts that should be gone are still there: ${(err as Error).message}.`;
      if (why !== this.problem) console.error(`[t-cap] ${why} T-Cap tries again by itself.`);
      this.problem = why;
      throw err;
    } finally {
      this.busy = false;
    }
  }
}

const gb = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.ceil(n / 1e6)} MB`);
