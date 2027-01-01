import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { AiTool, GearChange, GearItem, GearKind, GearRow, OwnInstructions, Toolbox } from '@t-cap/shared';
import { useToast } from '../components/ui';
import { ApiError, api, unheard } from './api';
import { makerPaint, type Paint } from './makers';
import { during, record, undoChange, type Change } from './undo';

/**
 * Your AI tools and what is in them (server: toolbox/). The page draws it, and every move on it
 * goes through `useMoves`, so each one has the same undo, the same toast and the same way of
 * asking before it replaces something.
 */

/** T-Cap itself: the last column. */
export const HOME = 't-cap';

export const KIND: Record<GearKind, { one: string; many: string }> = {
  rule: { one: 'rule', many: 'Rules' },
  skill: { one: 'skill', many: 'Skills' },
  mcp: { one: 'tool server', many: 'Tool servers' },
  agent: { one: 'agent', many: 'Agents' },
  prompt: { one: 'prompt', many: 'Prompts' },
};

export const useToolbox = () => useQuery({ queryKey: ['toolbox'], queryFn: () => api.get<Toolbox>('/api/toolbox'), refetchOnWindowFocus: 'always', refetchInterval: 30_000 });
export const useGearItem = (row: GearRow | undefined, tool: string | undefined) =>
  useQuery({
    queryKey: ['toolbox', 'item', row?.key, tool],
    queryFn: () => api.get<GearItem & { path: string; from?: string; stays?: string }>(`/api/toolbox/item?kind=${row!.kind}&slug=${encodeURIComponent(row!.slug)}&tool=${encodeURIComponent(tool!)}`),
    enabled: !!row && !!tool,
    retry: false,
  });

/** What you wrote in your tools' own rules files. Only read when you ask. */
export const useInstructions = (on: boolean) => useQuery({ queryKey: ['toolbox', 'instructions'], queryFn: () => api.get<{ own: OwnInstructions[] }>('/api/toolbox/instructions').then((r) => r.own), enabled: on, retry: false });

/** "Claude Code", or "Claude Code (~/.claude-2)" for a second profile. */
export const toolLabel = (t: AiTool) => (t.profile && t.profile !== '~/.claude' ? `${t.name} (${t.profile})` : t.name);

/** A tool has its maker's colour. A second profile of the same tool gets the next step of it. */
export function toolPaint(t: AiTool, tools: AiTool[]): Paint {
  const base = makerPaint(t.maker);
  const i = tools.filter((x) => x.maker === t.maker && x.status !== 'missing').indexOf(t);
  if (i < 1) return base;
  return { background: `color-mix(in oklab, ${base.background} ${i === 1 ? 68 : 50}%, black)`, color: '#ffffff' };
}

export const hasIt = (row: GearRow, tool: string) => (tool === HOME ? !!row.library : !!row.cells[tool]);

/** What `to` would get if you gave it everything from `from`. A plugin's things only when asked: the plugin is the better way to get those. */
export function lacks(rows: GearRow[], from: string, to: AiTool, plugins = false): GearRow[] {
  return rows.filter((r) => {
    const c = r.cells[from];
    return c && !c.stays && (plugins || !c.from) && !r.cells[to.id] && !('no' in to.places[r.kind]);
  });
}

/** Where to copy a row from: T-Cap's own copy, else your own copy in a tool, else a plugin's. */
export function bestSource(row: GearRow, not?: string): string | undefined {
  if (row.library) return HOME;
  const all = Object.entries(row.cells).filter(([t, c]) => t !== not && !c.stays);
  return (all.find(([, c]) => !c.from && c.state === 'same' && !c.through) ?? all.find(([, c]) => !c.from) ?? all[0])?.[0];
}

/** Why a row can't go to a tool, or null when it can. */
export function refusal(row: GearRow, to: AiTool): string | null {
  const place = to.places[row.kind];
  if ('no' in place) return place.no;
  const c = row.cells[to.id];
  if (c?.state === 'same') return `${toolLabel(to)} has it already`;
  if (!bestSource(row, to.id)) {
    const why = Object.values(row.cells).find((x) => x.stays)?.stays;
    return why ?? 'There is no copy to take';
  }
  return null;
}

// ───────────── moves being made ─────────────
// `busy` shows a plug on its way. `from` is remembered so the pulse runs from where it came.

export interface Conflict {
  row: GearRow;
  to: string;
  from?: string;
  path: string;
  message: string;
}
interface State {
  busy: ReadonlySet<string>;
  conflict: Conflict | null;
}
let state: State = { busy: new Set(), conflict: null };
const subs = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  subs.forEach((s) => s());
};
const subscribe = (s: () => void) => {
  subs.add(s);
  return () => subs.delete(s);
};
export const useBusy = () => useSyncExternalStore(subscribe, () => state.busy);
export const useConflict = () => useSyncExternalStore(subscribe, () => state.conflict);
export const closeConflict = () => set({ conflict: null });
export const at = (rowKey: string, tool: string) => `${rowKey}|${tool}`;

export function useMoves() {
  const toast = useToast();
  const qc = useQueryClient();

  const run = useCallback(
    async <T,>(keys: string[], fn: () => Promise<T>): Promise<T | undefined> => {
      set({ busy: new Set([...state.busy, ...keys]) });
      try {
        const r = await fn();
        await qc.invalidateQueries({ queryKey: ['toolbox'] });
        return r;
      } catch (e) {
        void qc.invalidateQueries({ queryKey: ['toolbox'] });
        if (!(e instanceof ApiError && e.body?.conflict)) toast('error', (e as Error).message);
        throw e;
      } finally {
        set({ busy: new Set([...state.busy].filter((k) => !keys.includes(k))) });
      }
    },
    [qc, toast],
  );

  return useMemo(() => {
    /** Say what happened, with Undo on it and in Ctrl+Z. `again` is redo. */
    const report = (c: GearChange, again: () => Promise<GearChange | undefined>) => {
      if (!c.paths.length) return void toast('info', c.notes.join(' ') || c.text);
      let last = c;
      const change: Change = {
        label: c.text,
        tools: true,
        undo: () => run([], () => api.post('/api/toolbox/undo', { id: last.id })).catch((e) => (unheard(e) ? 'later' : false)),
        redo: async () => {
          const n = await again();
          if (n) last = n;
          return !!n;
        },
      };
      record(change);
      // Through the same history as Ctrl+Z, so that one doesn't try to undo it a second time.
      toast('ok', c.text, { detail: c.notes.join(' '), action: { label: 'Undo', run: () => void undoChange(change) }, duration: c.notes.length ? 12_000 : undefined });
    };

    const put = (row: GearRow, to: string, from?: string, replace = false) => during(async () => {
      const src = from && (from === HOME || !row.cells[from]?.stays) ? from : bestSource(row, to);
      const post = () => run([at(row.key, to)], () => api.post<GearChange>('/api/toolbox/put', { kind: row.kind, slug: row.slug, to, from: src, replace }));
      try {
        const c = await post();
        if (c) report(c, () => post().catch(() => undefined));
      } catch (e) {
        const conflict = e instanceof ApiError ? (e.body?.conflict as { tool: string; path: string } | undefined) : undefined;
        if (conflict) set({ conflict: { row, to, from: src, path: conflict.path, message: (e as Error).message } });
      }
    });
    const take = (row: GearRow, tool: string) => during(async () => {
      const post = () => run([], () => api.post<GearChange>('/api/toolbox/take', { kind: row.kind, slug: row.slug, tool }));
      const c = await post().catch(() => undefined);
      if (c) report(c, () => post().catch(() => undefined));
    });
    const all = (rows: GearRow[], from: string, to: string, plugins = false) => during(async () => {
      const post = () => run(rows.map((r) => at(r.key, to)), () => api.post<GearChange>('/api/toolbox/all', { from, to, plugins }));
      const c = await post().catch(() => undefined);
      if (c) report(c, () => post().catch(() => undefined));
    });
    const connect = (tool: string, on = true) => during(async () => {
      const post = () => run([at(HOME, tool)], () => api.post<GearChange>('/api/toolbox/connect', { tool, on }));
      const c = await post().catch(() => undefined);
      if (c) report(c, () => post().catch(() => undefined));
    });
    /** Does a connected tool save by itself where you stop? */
    const saving = (tool: string, on: boolean) => during(async () => {
      const post = () => run([at(HOME, tool)], () => api.post<GearChange>('/api/toolbox/saving', { tool, on }));
      const c = await post().catch(() => undefined);
      if (c) report(c, () => post().catch(() => undefined));
    });
    /** T-Cap's own copy of something, so it stays when the tool it came from goes. `on: false` lets go of it. */
    const keep = (row: GearRow, on = true, from?: string) => during(async () => {
      const src = from ?? bestSource({ ...row, library: undefined });
      const go = (to: boolean) => run([at(row.key, HOME)], () => api.post<{ notes: string[] }>('/api/toolbox/keep', { kind: row.kind, slug: row.slug, tool: src, on: to })).catch(() => undefined);
      const r = await go(on);
      if (!r) return;
      const text = on ? `T-Cap keeps a copy of ${row.name}` : `T-Cap let go of its copy of ${row.name}`;
      const change: Change = { label: text, undo: async () => !!(await go(!on)), redo: async () => !!(await go(on)) };
      // Without a tool that has it, there is nothing to take the copy from again.
      if (src) record(change);
      toast('ok', text, { detail: r.notes.join(' '), ...(src ? { action: { label: 'Undo', run: () => void undoChange(change) } } : {}) });
    });
    /** Rules: written once, in every tool. True when it worked, so the form can close. */
    const rule = (post: () => Promise<GearChange>) => during(async () => {
      const go = () => run([], post).catch(() => undefined);
      const c = await go();
      if (c) report(c, go);
      return !!c;
    });
    type Words = { name: string; text: string };
    const addRules = (rules: Words[]) => rule(() => api.post('/api/toolbox/rules', { rules: rules.map(({ name, text }) => ({ name, text })) }));
    const editRule = (slug: string, w: Words) => rule(() => api.put(`/api/toolbox/rules/${encodeURIComponent(slug)}`, w));
    const removeRule = (slug: string) => rule(() => api.del(`/api/toolbox/rules/${encodeURIComponent(slug)}`));
    const acceptRule = (id: string, w: Words) => rule(() => api.post(`/api/toolbox/waiting/${id}`, w));
    const dismissRule = (id: string) => rule(() => api.del(`/api/toolbox/waiting/${id}`));
    return { put, take, all, connect, saving, keep, addRules, editRule, removeRule, acceptRule, dismissRule };
  }, [run, toast, qc]);
}
export type Moves = ReturnType<typeof useMoves>;
