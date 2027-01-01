import { useQuery } from '@tanstack/react-query';
import type { Checkpoint, Checkpoints, MoveLook, OpenIn, Opened, PastChat, Place, TasksView } from '@t-cap/shared';
import { api } from './api';
import { type Paint, makerPaint } from './makers';

/** The chats of every tool on this computer. Asked again now and then, so one you just had is there when you come back. */
export const useTasks = () => useQuery({ queryKey: ['tasks'], queryFn: () => api.get<TasksView>('/api/tasks'), refetchInterval: 8000, refetchOnWindowFocus: 'always' });

export const tasksApi = {
  resume: (id: string, where?: OpenIn) => api.post<Opened>('/api/tasks/resume', { id, in: where }),
  start: (b: { place: string; folder: string; text: string; in?: OpenIn }) => api.post<Opened>('/api/tasks/start', b),
  look: (id: string, to: string) => api.get<MoveLook>(`/api/tasks/look?id=${encodeURIComponent(id)}&to=${encodeURIComponent(to)}`),
  move: (b: { id: string; to: string; compact?: boolean; sure?: boolean; in?: OpenIn }) => api.post<Opened>('/api/tasks/move', b),
  steps: (id: string) => api.get<Checkpoints>(`/api/tasks/steps?id=${encodeURIComponent(id)}`),
  done: (id: string, done: boolean) => api.post<{ ok: true }>('/api/tasks/done', { id, done }),
  share: (on: boolean) => api.post<{ ok: true }>('/api/tasks/share', { on }),
  set: (id: string, b: Partial<Pick<Place, 'name' | 'on' | 'work' | 'model'>>) => api.patch<{ ok: true }>(`/api/tasks/places/${encodeURIComponent(id)}`, b),
  add: (b: { tool: string; preset: string; key?: string; model?: string } | { account: string }) => api.post<{ id: string }>('/api/tasks/places', b),
  remove: (id: string) => api.del<{ ok: true }>(`/api/tasks/places/${encodeURIComponent(id)}`),
};

/** A place has its maker's colour. A second account of the same tool gets the next step of it. */
export function placePaint(p: Place, all: Place[]): Paint {
  const base = makerPaint(p.maker);
  const i = all.filter((x) => x.maker === p.maker).indexOf(p);
  return i < 1 ? base : { background: `color-mix(in oklab, ${base.background} ${i === 1 ? 68 : 50}%, black)`, color: '#ffffff' };
}

/** Where a chat can open on this computer, the one you took last first. Nothing to choose for one that is in a desktop app. */
export function ways(c: Pick<PastChat, 'app' | 'inApp' | 'place'>, view: Pick<TasksView, 'vscode' | 'last'>): { id: OpenIn; name: string; note?: string }[] {
  if (c.app) return [];
  const all: { id: OpenIn; name: string; note?: string }[] = [
    { id: 'terminal', name: 'Terminal' },
    ...(view.vscode ? [{ id: 'vscode' as const, name: 'VS Code', note: view.vscode.helper ? undefined : 'Adds a small helper the first time' }] : []),
    ...(c.inApp ? [{ id: 'app' as const, name: c.inApp, note: 'With the account that is signed in there' }] : []),
  ];
  return all.sort((a, b) => Number(b.id === view.last) - Number(a.id === view.last));
}

/** "42k", "1.2M": how much a chat holds. */
export const tokens = (n: number) => (n < 1000 ? String(n) : n < 999_500 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`);

const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
/** The heading a chat stands under. */
export function dayOf(iso: string, now = Date.now()): string {
  const days = Math.round((day(now) - day(Date.parse(iso))) / 86_400_000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return 'This past week';
  if (days < 31) return 'This past month';
  return 'Older';
}

/** Every word you typed is somewhere in it. */
export function findChats(chats: PastChat[], q: string, place: string | null, folder: string | null): PastChat[] {
  const w = q.toLowerCase().split(/\s+/).filter(Boolean);
  return chats.filter((c) => (!place || c.place === place) && (!folder || c.folder === folder) && (!w.length || w.every((x) => `${c.title} ${c.asked ?? ''} ${c.folder}`.toLowerCase().includes(x))));
}

/** The few steps around where a chat is now: what you just did matters more than how it began. */
export function around(steps: Checkpoint[], most: number): { shown: Checkpoint[]; before: number; after: number } {
  const open = steps.findIndex((s) => s.state !== 'done');
  const here = open < 0 ? steps.length - 1 : open;
  // One or two behind it, and the rest of the room for what comes.
  const from = Math.max(0, Math.min(here - Math.min(2, most - 1), steps.length - most));
  const shown = steps.slice(from, from + most);
  return { shown, before: from, after: steps.length - from - shown.length };
}

/** Where a chat went on after it was moved, if nothing was said in it since. */
export const wentOn = (chats: PastChat[], c: PastChat) => chats.find((x) => x.from === c.place && x.folder === c.folder && x.title === c.title && x.at > c.at);

/** One tool, in a few numbers. */
export function placeFacts(chats: PastChat[], place: string) {
  const mine = chats.filter((c) => c.place === place);
  return { chats: mine, latest: mine[0] as PastChat | undefined, now: mine.filter((c) => c.now).length, projects: new Set(mine.map((c) => c.folder)).size };
}
