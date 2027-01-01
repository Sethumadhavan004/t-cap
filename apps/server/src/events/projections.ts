import type { Agent, McpServerConfig, Memory, Prompt, ProviderConfig, Rule, Skill, StoredEvent } from '@t-cap/shared';
import type { FirstRead } from './store.js';

/**
 * Projections = current state derived by folding the event log.
 *
 * Rule of thumb: projections never *decide* anything, they only *record* what events say.
 * Decisions (validation, defaults, ids) happen in commands *before* an event is appended.
 * That is why `apply` can't fail and replaying the log always rebuilds the same state.
 *
 * A log that an older T-Cap wrote has more kinds of events in it (chats with agents, comparisons of
 * models, teams). They are read past: nothing here needs them, and they stay where they are.
 */

export type EntityKind = 'Provider' | 'Agent' | 'Skill' | 'Prompt' | 'McpServer' | 'Memory' | 'Rule';

export interface EntityMap {
  Provider: ProviderConfig;
  Agent: Agent;
  Skill: Skill;
  Prompt: Prompt;
  McpServer: McpServerConfig;
  Memory: Memory;
  Rule: Rule;
}

/** What the server doesn't read when it starts: the texts of old chats are nearly all of an old log. */
export const ON_DISK = {
  bare: new Set(['RunMessage', 'ToolCalled', 'ToolResult']),
  empty: { RunStarted: ['instructions', 'system'], RunCompleted: ['output'], RunFailed: ['output'], RunCancelled: ['output'] },
} satisfies Omit<FirstRead, 'fn'>;

export class Projections {
  readonly entities: { [K in EntityKind]: Map<string, EntityMap[K]> } = {
    Provider: new Map(),
    Agent: new Map(),
    Skill: new Map(),
    Prompt: new Map(),
    McpServer: new Map(),
    Memory: new Map(),
    Rule: new Map(),
  };
  /** What each change to the rules replaced, by the id of the move it was part of, so one undo takes back both. */
  readonly ruleChanges = new Map<string, { id: string; before: Rule | null; after: Rule | null }[]>();
  /**
   * What was deleted and still has its words in the log (core/keeping.ts): the stream, and up to where.
   * What comes later is something new with the same name.
   */
  readonly emptying = new Map<string, number>();
  /** The answers that belong to an old chat or comparison, by its stream: they go when it goes. */
  private readonly answers = new Map<string, string[]>();

  apply(e: StoredEvent) {
    const m = /^(Provider|Agent|Skill|Prompt|McpServer|Memory|Rule)(Created|Updated|Deleted)$/.exec(e.type);
    if (m) return this.applyEntity(m[1] as EntityKind, m[2] as 'Created' | 'Updated' | 'Deleted', e);
    const d = e.data as any;
    switch (e.type) {
      case 'RunStarted':
        if (d.run?.conversationId) this.belongs(`conv-${d.run.conversationId}`, d.run.id);
        break;
      case 'BenchmarkCaseScored':
        if (d.result?.runId) this.belongs(`bench-${d.benchmarkId}`, d.result.runId);
        break;
      case 'ConversationDeleted':
      case 'BenchmarkDeleted':
      case 'PostDeleted':
        this.deleted(e);
        break;
    }
  }

  private belongs(stream: string, run: string) {
    const had = this.answers.get(stream);
    if (had) had.push(run);
    else this.answers.set(stream, [run]);
  }

  /** Out of sight now. Its words go with the next look, unless they are gone already. */
  private deleted(e: StoredEvent) {
    if ((e.data as { emptied?: boolean }).emptied) return;
    this.emptying.set(e.stream, e.position);
    for (const run of this.answers.get(e.stream) ?? []) this.emptying.set(`run-${run}`, Infinity);
  }
  /** The words of these are gone from the log. */
  emptied(streams: ReadonlyMap<string, number>) {
    for (const [s, at] of streams) if (this.emptying.get(s) === at) this.emptying.delete(s);
  }

  private applyEntity(kind: EntityKind, op: 'Created' | 'Updated' | 'Deleted', e: StoredEvent) {
    const map = this.entities[kind] as Map<string, any>;
    const d = e.data as any;
    if (kind === 'Rule' && d.changeId) {
      const id = op === 'Deleted' ? d.id : d.entity.id;
      this.ruleChanges.set(d.changeId, [...(this.ruleChanges.get(d.changeId) ?? []), { id, before: map.get(id) ?? null, after: d.entity ?? null }]);
      if (this.ruleChanges.size > 200) this.ruleChanges.delete(this.ruleChanges.keys().next().value!);
    }
    if (kind === 'Rule' && d.undoes) this.ruleChanges.delete(d.undoes);
    if (op !== 'Deleted') return void map.set(d.entity.id, d.entity);
    if (kind === 'Memory') this.deleted(e);
    map.delete(d.id);
  }
}
