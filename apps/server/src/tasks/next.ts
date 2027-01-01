/**
 * What takes the least to finish, in any of your tools.
 *
 * Nothing is asked of a model, and nothing has to be set: it follows from how each chat ended and
 * from what you have been doing lately. It gets better by itself, because both change as you work.
 *
 *   how it ended      a question to you takes one answer; a few steps left take a few more
 *   how long ago      half as much every three days: you still have it in your head, or you don't
 *   the project       where you were busy this week
 *   can it go on      a tool that is at its limit sends you to another one of yours
 */
import type { NextUp, PastChat, Place } from '@t-cap/shared';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MOST = 6;
const OLDEST = 30 * DAY;

const WEIGHT = { question: 1, limit: 0.95, cut: 0.9, answered: 0.3 } as const;

/** Places whose plan is used up, as far as their chats say. A plan is there again after five hours, or after a week. */
export function atLimit(chats: PastChat[], now = Date.now()): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>();
  // The newest chat of a place knows best: one that went on after the notice means it is over.
  for (const c of [...chats].sort((a, b) => b.at.localeCompare(a.at))) {
    if (seen.has(c.place)) continue;
    seen.add(c.place);
    if (c.limit && now - Date.parse(c.at) < (/week/i.test(c.limit) ? 7 * DAY : 5 * HOUR)) out.add(c.place);
  }
  return out;
}

/** Another place that could take a chat over: an account of the same tool first, then the one you used last. Company work stays with the company. */
export function standIn(c: PastChat, places: Place[], used: Map<string, string>, tired: Set<string>): Place | undefined {
  const home = places.find((p) => p.id === c.place);
  return places
    .filter((p) => p.on && p.id !== c.place && !p.missing && !tired.has(p.id) && (!home?.work || p.work))
    .sort((a, b) => Number(b.tool === home?.tool && !b.model) - Number(a.tool === home?.tool && !a.model) || (used.get(b.id) ?? '').localeCompare(used.get(a.id) ?? ''))[0];
}

export function nextUp(chats: PastChat[], places: Place[], done: Record<string, string>, now = Date.now()): NextUp[] {
  const byId = new Map(places.map((p) => [p.id, p]));
  const tired = atLimit(chats, now);
  const used = new Map<string, string>();
  const busy = new Map<string, number>();
  /** Moved on to another tool: the copy there is the one that goes on. */
  const moved = new Map<string, string>();
  for (const c of chats) {
    if (c.at > (used.get(c.place) ?? '')) used.set(c.place, c.at);
    if (now - Date.parse(c.at) < 7 * DAY) busy.set(c.folder, (busy.get(c.folder) ?? 0) + 1);
    const key = `${c.folder}\n${c.title}`;
    if (c.from && c.at > (moved.get(key) ?? '')) moved.set(key, c.at);
  }

  const all = chats.flatMap((c) => {
    const home = byId.get(c.place);
    const age = now - Date.parse(c.at);
    // Open now: you are in it already. Done: you said so, and nothing was said in it since.
    if (!home || c.now || c.gone || !(age < OLDEST) || (done[c.id] ?? '') >= c.at || (moved.get(`${c.folder}\n${c.title}`) ?? '') > c.at) return [];
    const stuck = tired.has(c.place) || (!!home.missing && !c.app);
    const to = stuck ? standIn(c, places, used, tired) : undefined;
    if (home.missing && !c.app && !to) return [];
    const plan = c.plan && c.plan.left > 0 ? c.plan : undefined;
    // All of its own steps are ticked, and it isn't waiting for anything.
    const finished = c.plan?.left === 0 && c.end === 'answered';
    const weight = finished ? 0.08 : Math.max(WEIGHT[c.end ?? 'answered'], plan ? 0.75 + 0.2 * (1 - plan.left / plan.of) : 0);
    const why = tired.has(c.place)
      ? `${home.name} is at its limit.${to ? ` ${to.name} can take it from here.` : ''}`
      : stuck
        ? `${home.name} can’t be opened now. ${to!.name} can take it from here.`
        : c.end === 'question'
          ? 'It asked you something.'
          : plan
            ? `${plan.left} of ${plan.of} steps left.`
            : c.end === 'cut' || c.end === 'limit'
              ? 'It was cut off halfway.'
              : 'It answered, and you haven’t said anything since.';
    const score = weight * 2 ** (-age / (3 * DAY)) * (1 + Math.min(0.3, 0.06 * (busy.get(c.folder) ?? 0))) * ((c.size ?? 0) > 250_000 ? 0.85 : 1) * (stuck && !to ? 0.3 : 1);
    return [{ id: c.id, folder: c.folder, why, to: to?.id, score }];
  });

  // One project shouldn't take every place: each chat of it that is in makes the next one count less.
  const out: NextUp[] = [];
  const taken = new Map<string, number>();
  while (all.length && out.length < MOST) {
    const worth = (x: (typeof all)[number]) => x.score * 0.6 ** (taken.get(x.folder) ?? 0);
    const best = all.reduce((a, b) => (worth(b) > worth(a) ? b : a));
    all.splice(all.indexOf(best), 1);
    taken.set(best.folder, (taken.get(best.folder) ?? 0) + 1);
    out.push({ id: best.id, why: best.why, ...(best.to ? { to: best.to } : {}) });
  }
  return out;
}
