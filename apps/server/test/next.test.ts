/** Where a chat stands, and which one takes the least to finish. */
import { describe, expect, it } from 'vitest';
import type { PastChat, Place } from '@t-cap/shared';
import type { Item } from '../src/tasks/chats.js';
import { atLimit, nextUp } from '../src/tasks/next.js';
import { checkpoints, gist, planSteps, standing } from '../src/tasks/steps.js';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const place = (id: string, tool: Place['tool'], more: Partial<Place> = {}): Place => ({ id, tool, name: id, maker: tool, on: true, work: false, added: false, ...more });
const PLACES = [place('work', 'claude-code'), place('own', 'claude-code'), place('codex', 'codex'), place('agy', 'antigravity')];
let n = 0;
const chat = (more: Partial<PastChat> = {}): PastChat => {
  const id = more.id ?? `${more.place ?? 'own'}:${++n}`;
  return { id, place: 'own', title: `Chat ${id}`, folder: `/dev/${id}`, project: 'x', at: ago(5), end: 'answered', ...more };
};
const ids = (chats: PastChat[], places = PLACES, done = {}) => nextUp(chats, places, done, NOW).map((x) => x.id);

describe('what comes next', () => {
  it('puts what takes one answer before what is as good as finished, in any tool', () => {
    const [a, q, c] = [chat({ at: ago(1) }), chat({ place: 'codex', end: 'question' }), chat({ place: 'agy', end: 'cut' })];
    expect(ids([a, q, c])).toEqual([q.id, c.id, a.id]);
    expect(nextUp([q], PLACES, {}, NOW)[0].why).toBe('It asked you something.');
  });

  it('takes the list that is nearly done before the one that has just begun', () => {
    const [far, near, over] = [chat({ plan: { left: 9, of: 10 } }), chat({ plan: { left: 1, of: 10 } }), chat({ plan: { left: 0, of: 4 }, at: ago(1) })];
    expect(ids([over, far, near])).toEqual([near.id, far.id, over.id]);
    expect(nextUp([near], PLACES, {}, NOW)[0].why).toBe('1 of 10 steps left.');
  });

  it('lets an old question go under, and forgets what is older than a month', () => {
    const [old, fresh, gone] = [chat({ end: 'question', at: ago(24 * 9) }), chat({ at: ago(2) }), chat({ end: 'question', at: ago(24 * 31) })];
    expect(ids([old, fresh, gone])).toEqual([fresh.id, old.id]);
  });

  it('leaves out what is open now, what has no folder any more, and what you called done', () => {
    const [open, gone, done, back] = [chat({ now: true, at: ago(0) }), chat({ gone: true }), chat(), chat()];
    // Something new was said in the last one since.
    expect(ids([open, gone, done, back], PLACES, { [done.id]: done.at, [back.id]: ago(9) })).toEqual([back.id]);
  });

  it('shows more than one project before more of the same one', () => {
    const same = [1, 2, 3].map((i) => chat({ folder: '/dev/shop', end: 'question', at: ago(i) }));
    const other = chat({ folder: '/dev/blog', end: 'cut', at: ago(4) });
    expect(ids([...same, other]).slice(0, 2)).toEqual([same[0].id, other.id]);
  });

  it('never fills the page with everything there is', () => expect(ids(Array.from({ length: 30 }, () => chat()))).toHaveLength(6));

  it('sends you to another tool when this one is at its limit: your other account first', () => {
    const c = chat({ place: 'own', end: 'limit', limit: 'Usage limit reached', at: ago(1) });
    const lately = chat({ place: 'codex', at: ago(1) });
    const [first] = nextUp([c, lately], PLACES, {}, NOW);
    expect(first).toEqual({ id: c.id, to: 'work', why: 'own is at its limit. work can take it from here.' });
    // Every chat of that account has to go elsewhere, not only the one that saw the notice.
    const other = chat({ place: 'own', end: 'question', at: ago(8) });
    expect(nextUp([c, other], PLACES, {}, NOW).find((x) => x.id === other.id)?.to).toBe('work');
    const two = PLACES.filter((p) => p.id !== 'work');
    expect(nextUp([c, lately], two, {}, NOW)[0].to).toBe('codex');
  });

  it('never offers to take company work out of the company', () => {
    const places = PLACES.map((p) => (p.id === 'work' ? { ...p, work: true } : p));
    const c = chat({ place: 'work', end: 'limit', limit: 'Usage limit reached', at: ago(1) });
    expect(nextUp([c], places, {}, NOW)[0]).toEqual({ id: c.id, why: 'work is at its limit.' });
  });

  it('knows when a limit is over: you went on, or enough time went by', () => {
    const hit = (h: number, limit = 'Usage limit reached') => chat({ end: 'limit', limit, at: ago(h) });
    expect([...atLimit([hit(1)], NOW)]).toEqual(['own']);
    expect([...atLimit([hit(6)], NOW)]).toEqual([]);
    expect([...atLimit([hit(6, 'Weekly limit reached')], NOW)]).toEqual(['own']);
    expect([...atLimit([hit(2), chat({ at: ago(1) })], NOW)]).toEqual([]);
  });

  it('offers a moved chat where it went on, and not twice', () => {
    const was = chat({ title: 'Basket', folder: '/dev/shop', end: 'limit', at: ago(3) });
    const now = chat({ place: 'codex', title: 'Basket', folder: '/dev/shop', from: 'own', end: 'cut', at: ago(2) });
    expect(ids([was, now])).toEqual([now.id]);
  });

  it('doesn’t offer what can’t be opened anywhere', () => {
    const c = chat({ place: 'agy' });
    const places = [place('agy', 'antigravity', { missing: 'Install agy' })];
    expect(ids([c], places)).toEqual([]);
    expect(ids([{ ...c, app: true }], places)).toEqual([c.id]);
    expect(nextUp([c], [...places, place('codex', 'codex')], {}, NOW)[0].to).toBe('codex');
  });
});

describe('how it ended', () => {
  it('shows the question when there is one, and else how the answer begins', () => {
    expect(gist('**Fixed.** The total is right.\n\n- one\n- two')).toBe('Fixed. The total is right.');
    expect(gist('All done.\n\nShould I push `main` to [GitHub](https://github.com)?')).toBe('Should I push main to GitHub?');
    expect(gist(`${'Long words here. '.repeat(30)}Shall I go on?`)).toBe('Shall I go on?');
    expect(gist('```\ncode only\n```')).toBeUndefined();
    expect(standing('Shall I?', {}).end).toBe('question');
    expect(standing('Done.', {}).end).toBe('answered');
    expect(standing('Shall I?', { open: true }).end).toBe('cut');
    expect(standing('Shall I?', { open: true, limit: true }).end).toBe('limit');
  });
});

describe('checkpoints', () => {
  const ask = (text: string): Item => ({ kind: 'asked', text });
  const say = (text = 'Done.'): Item => ({ kind: 'said', text });
  const edit = (file: string): Item => ({ kind: 'did', name: 'Edit', input: '', file });
  const plan = (name: string, input: object, output?: string): Item => ({ kind: 'did', name, input: '', output, plan: input });

  it('ticks what you asked for when it was answered, with the files it changed', () => {
    const items = [ask('Fix the basket'), edit('/a/x.ts'), edit('/a/x.ts'), edit('/a/y.ts'), say(), ask('! npm test'), ask('Now the **tax**'), say()];
    expect(checkpoints(items, 'answered')).toEqual({ own: false, earlier: 0, steps: [{ text: 'Fix the basket', state: 'done', files: 2 }, { text: 'Now the tax', state: 'done' }] });
    expect(checkpoints(items, 'question').steps.map((s) => s.state)).toEqual(['done', 'now']);
    expect(checkpoints([...items, ask('And ship it')], 'cut').steps.at(-1)).toEqual({ text: 'And ship it', state: 'now' });
  });

  it('takes “yes, go on” as part of the step before', () => {
    const c = checkpoints([ask('Build the page'), say('Shall I?'), ask('Yes, go ahead.'), edit('/a.ts'), say()], 'answered');
    expect(c.steps).toEqual([{ text: 'Build the page', state: 'done', files: 1, names: ['a.ts'] }]);
    expect(checkpoints([ask('yes')], 'cut').steps).toHaveLength(1);
  });

  it('uses the tool’s own list while it is about what you asked last', () => {
    const todos = plan('TodoWrite', { todos: [{ content: 'Read it', status: 'completed' }, { content: 'Change it', status: 'in_progress' }, { content: 'Test it', status: 'pending' }] });
    const list = [{ text: 'Read it', state: 'done' }, { text: 'Change it', state: 'now' }, { text: 'Test it', state: 'open' }];
    expect(checkpoints([ask('Do it all'), todos, say()], 'answered')).toEqual({ own: true, earlier: 0, steps: list });
    const later = checkpoints([ask('Do it all'), todos, say(), ask('Something else'), say(), ask('And more'), say()], 'answered');
    expect(later.own).toBe(false);
    expect(checkpoints([ask('x'), plan('update_plan', { plan: [{ step: 'One', status: 'completed' }, { step: 'Two', status: 'pending' }] })], 'cut').steps.map((s) => s.text)).toEqual(['One', 'Two']);
    const md = '# Tasks\n- [x] Look <!-- id: 0 -->\n  - [/] Change\n- [ ] Check';
    expect(checkpoints([ask('a'), ask('b'), ask('c'), { kind: 'did', name: 'its own note', input: 'task.md', output: md }], 'answered').steps).toEqual([{ text: 'Look', state: 'done' }, { text: 'Change', state: 'now' }, { text: 'Check', state: 'open' }]);
  });

  it('follows steps that are made and changed one at a time', () => {
    const calls = [
      { name: 'TaskCreate', input: { subject: 'One' }, output: 'Task #4 created' },
      { name: 'TaskCreate', input: { subject: 'Two' }, output: 'Task #5 created' },
      { name: 'TaskCreate', input: { subject: 'Three' }, output: 'Task #6 created' },
      { name: 'TaskUpdate', input: { taskId: '4', status: 'completed' } },
      { name: 'TaskUpdate', input: { taskId: '5', status: 'deleted' } },
    ];
    expect(planSteps(calls)).toEqual([{ text: 'One', state: 'done' }, { text: 'Three', state: 'open' }]);
  });

  it('keeps the newest steps of a very long chat, and says how many came before', () => {
    const c = checkpoints(Array.from({ length: 45 }, (_, i) => [ask(`Step ${i}`), say()]).flat(), 'answered');
    expect([c.steps.length, c.earlier, c.steps.at(-1)!.text]).toEqual([30, 15, 'Step 44']);
  });
});
