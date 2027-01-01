import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Memory } from '@t-cap/shared';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { runCli } from '../src/lib/run.js';
import { keepWaiting, readStopped, type Stopped } from '../src/memory/stopped.js';
import { runSyncCli, saveWhereStopped } from '../src/client/t-cap-sync.js';
import { LocalToolbox, shellLine } from '../src/toolbox/toolbox.js';

/**
 * "Where you stopped", saved by itself when an answer in Antigravity ends. The lines of a chat are
 * as `agy` 1.6.3 wrote them on 23 December 2026, with other folders and words.
 */
let home: string;
let shop: string;
let chat: string;
beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-stop-')));
  shop = path.join(home, 'work', 'shop');
  chat = path.join(home, '.gemini/antigravity/brain/c1');
  fs.mkdirSync(shop, { recursive: true });
  fs.mkdirSync(chat, { recursive: true });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const ask = (text: string) => ({ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is now.\n</ADDITIONAL_METADATA>` });
const say = (content: string) => ({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content });
const call = (name: string, args: object, status = 'DONE') => [
  { source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: '', tool_calls: [{ name, args }] },
  { source: 'MODEL', type: 'GENERIC', status, content: 'Created At: now' },
];
const edit = (file: string, status?: string) => call('edit_file', { Path: path.join(shop, file), Target: 'a', Replacement: 'b' }, status);
const remember = (args: object) => call('call_mcp_tool', { ServerName: 't-cap', ToolName: 'remember', Arguments: args });
/** What the hook gets on stdin, with this chat in the file it names. */
const ended = (steps: object[] | null, more: object = {}) => {
  const transcriptPath = path.join(chat, 'transcript_full.jsonl');
  if (steps) fs.writeFileSync(transcriptPath, steps.map((s, i) => JSON.stringify({ step_index: i, ...s })).join('\n'));
  return { conversationId: 'c1', rootConversationId: 'c1', workspacePaths: [shop], cwd: shop, artifactDirectoryPath: chat, transcriptPath, hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', error: '', lastUserInput: 'Fix the total', ...more };
};
const read = (steps: object[] | null, more?: object) => readStopped('antigravity', ended(steps, more), home);

describe('what a chat says about where you stopped', () => {
  it('the last question, the answer, and the files that really changed', () => {
    const n = read([ask('Add a discount'), ...edit('discount.js'), say('Added.'), ask('Fix the total,\nit is one short'), ...edit('cart.js'), ...edit('broken.js', 'ERROR'), say('I fixed the loop in [cart.js](file:///C:/work/shop/cart.js#L3).')])!;
    expect(n).toMatchObject({ tool: 'antigravity', session: 'c1', project: 'shop', title: 'Where I stopped in shop: Fix the total, it is one short' });
    // The first line stands alone on the page.
    expect(n.body.split('\n')[0]).toBe('Last asked: Fix the total, it is one short');
    expect(n.body).toContain('## What Antigravity answered\nI fixed the loop in cart.js.');
    expect(n.body).toContain('- discount.js\n- cart.js');
    expect(n.body).not.toContain('broken.js');
    expect(n.body).toContain('## Asked before that\n- Add a discount');
    expect(n.body).not.toContain('ADDITIONAL_METADATA');
  });

  it('a limit or an error in the middle of the work is said, and the old answer isn’t passed off as the new one', () => {
    const n = read([ask('One'), say('First answer.'), ask('Fix the total')], { terminationReason: 'ERROR', error: 'You have reached your quota. Resets at 5 pm.' })!;
    expect(n.body).toContain('It ended with an error: You have reached your quota. Resets at 5 pm.');
    expect(n.body).toContain('Antigravity hadn’t answered that yet.');
    expect(n.body).not.toContain('First answer.');
  });

  it('a small question that changed nothing doesn’t take the place of real work', () => {
    expect(read([ask('Where did I stop?'), say('In cart.js.')])).toBeNull();
    expect(read([ask('One'), say('1'), ask('Two'), say('2'), ask('Three'), say('3')])).not.toBeNull();
  });

  it('a handoff the tool wrote itself is better, and stays in sight when the chat goes on', () => {
    const own = remember({ title: 'Rounding is next', body: 'Totals are right. Rounding is open.', handoff: true, project: 'shop' });
    const start = [ask('Fix the total'), ...edit('cart.js'), say('Done.'), ask('Save where I stopped'), ...own, say('Saved.')];
    expect(read(start)).toBeNull();
    expect(read([...start, ask('Now the rounding'), ...edit('round.js'), say('Rounded.')])!.body).toContain('## Handoff saved earlier in this chat\nRounding is next\n\nTotals are right.');
    // An ordinary note isn't a handoff.
    expect(read([ask('Fix the total'), ...edit('cart.js'), ...remember({ title: 'Likes tabs', body: 'x' }), say('Done.')])).not.toBeNull();
  });

  it('arguments written as JSON inside the JSON, as the shorter transcript has them', () => {
    const file = JSON.stringify(path.join(shop, 'cart.js'));
    expect(read([ask('Fix it'), ...call('edit_file', { Path: file }), say('Done.')])!.body).toContain('- cart.js');
    expect(read([ask('Fix it'), ...edit('cart.js'), ...call('call_mcp_tool', { ServerName: '"t-cap"', ToolName: '"remember"', Arguments: JSON.stringify({ title: 'x', body: 'y', handoff: true }) }), say('Done.')])).toBeNull();
  });

  it('an app that writes no transcript: the question, and what is left of its task list', () => {
    fs.writeFileSync(path.join(chat, 'task.md'), '# Tasks\n- [x] Read the cart\n- [/] Fix the loop <!-- id: 1 -->\n  - [ ] Add a test\n');
    const n = read(null)!;
    expect(n.body).toBe('Last asked: Fix the total\n\n## Still on its task list\n- Fix the loop\n- Add a test');
  });

  it('only a person’s own chat, and only in a project', () => {
    const steps = [ask('Fix it'), ...edit('cart.js'), say('Done.')];
    expect(read(steps, { rootConversationId: 'other' })).toBeNull();
    expect(read(steps, { rootConversationId: undefined })).not.toBeNull(); // apps before 2.38 don't say
    expect(read(steps, { workspacePaths: [], cwd: '' })).toBeNull();
    expect(read(steps, { workspacePaths: [home] })).toBeNull();
    expect(read(steps, { workspacePaths: [path.join(home, 'work', 'other'), shop] })!.project).toBe('shop');
    for (const junk of [null, 'x', {}, { conversationId: 5 }, { conversationId: 'c', workspacePaths: 'x', transcriptPath: 7 }]) expect(readStopped('antigravity', junk, home)).toBeNull();
  });

  it('no keys, none of its own plans, and never very long', () => {
    const key = `sk-ant-${'a1'.repeat(20)}`;
    const n = read([ask(`Use ${key} for the shop`), ...edit('cart.js'), ...call('write_file', { Path: path.join(chat, 'implementation_plan.md') }), say(`Set ${key}. ${'word '.repeat(5000)}`), 'half a li' as never])!;
    expect(JSON.stringify(n)).not.toContain(key);
    expect(n.body).not.toContain('implementation_plan');
    expect(n.body.length).toBeLessThan(6000);
  });
});

describe('in T-Cap', () => {
  const note = (over: Partial<Stopped> = {}): Stopped => ({ tool: 'antigravity', session: 'c1', project: 'shop', title: 'Where I stopped in shop: a', description: 'd', body: 'Last asked: a', at: '2026-12-20T10:00:00.000Z', ...over });

  it('one note for a chat, written again as it goes on, until it is yours', async () => {
    const app = await createApp(new Platform({ dataDir: null }), { webDir: '/nonexistent' });
    const post = async (n: object) => (await app.inject({ method: 'POST', url: '/api/memory/stopped', payload: n })).json();
    const all = async () => (await app.inject('/api/memory')).json() as Memory[];
    const lead = async () => ((await app.inject('/api/memory/handoffs')).json() as Memory[])[0];
    const { id } = await post(note());
    expect((await post(note({ body: 'Last asked: b', at: '2026-12-20T11:00:00.000Z' }))).id).toBe(id);
    // One that waited on the laptop comes late.
    expect((await post(note({ body: 'Last asked: old', at: '2026-12-20T09:00:00.000Z' }))).id).toBe(id);
    expect(await all()).toHaveLength(1);
    // Asked for by any words, it is read from the top.
    expect((await app.inject('/api/memory/search?q=stop%20asked%20b&project=shop')).json()[0].snippet).toBe('Last asked: b');
    expect(await lead()).toMatchObject({ id, body: 'Last asked: b', handoff: true, source: { harness: 'antigravity', stoppedAt: '2026-12-20T11:00:00.000Z' } });
    // Edited, it stays as you wrote it, and the next one is a new note.
    await app.inject({ method: 'PATCH', url: `/api/memory/${id}`, payload: { body: 'My own words' } });
    const next = await post(note({ body: 'Last asked: c', at: '2026-12-20T12:00:00.000Z' }));
    expect(next.id).not.toBe(id);
    expect((await all()).find((m) => m.id === id)!.body).toBe('My own words');
    expect((await post(note({ body: 'Last asked: d', at: '2026-12-20T13:00:00.000Z' }))).id).toBe(next.id);
    // The chat you were in last leads, also when another one was started later.
    const other = await post(note({ session: 'c2', at: '2026-12-20T14:00:00.000Z' }));
    expect((await lead()).id).toBe(other.id);
    const back = await post(note({ body: 'Last asked: e', at: '2026-12-20T15:00:00.000Z' }));
    expect((await lead()).id).toBe(back.id);
    for (const bad of [{}, note({ session: '' }), note({ body: ' ' }), { ...note(), project: 5 }]) expect((await app.inject({ method: 'POST', url: '/api/memory/stopped', payload: bad })).statusCode).toBe(400);
    // Not from the future, or it would lead for ever.
    expect(Date.parse((await app.inject(`/api/memory/${(await post(note({ session: 'c3', at: '2099-01-01T00:00:00.000Z' }))).id}`)).json().source.stoppedAt)).toBeLessThanOrEqual(Date.now());
    await app.close();
  });

});

describe('on the way there', () => {
  let before: Record<string, string | undefined>;
  const config = () => path.join(home, '.config/t-cap');
  beforeEach(() => {
    before = Object.fromEntries(['T_CAP_SYNC_HOME', 'T_CAP_CONFIG_DIR', 'T_CAP_SERVER', 'STARTED_BY_T_CAP'].map((k) => [k, process.env[k]]));
    Object.assign(process.env, { T_CAP_SYNC_HOME: home, T_CAP_CONFIG_DIR: config() });
    delete process.env.STARTED_BY_T_CAP;
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  });
  const stop = (steps: object[], more?: object) => saveWhereStopped('antigravity', Readable.from([Buffer.from(JSON.stringify(ended(steps, more)))]));
  let work: object[];
  beforeEach(() => void (work = [ask('Fix the total'), ...edit('cart.js'), say('Done.')]));
  const waiting = () => (fs.existsSync(path.join(config(), 'waiting')) ? fs.readdirSync(path.join(config(), 'waiting')) : []);

  it('waits while T-Cap is closed, and goes along with the next one', async () => {
    const app = await createApp(new Platform({ dataDir: null }), { webDir: '/nonexistent' });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    process.env.T_CAP_SERVER = 'http://127.0.0.1:9';
    await stop(work, { conversationId: 'elsewhere', rootConversationId: 'elsewhere' });
    // The same T-Cap, closed: its address, and nobody there.
    keepWaiting(config(), url, readStopped('antigravity', ended(work), home)!);
    expect(waiting()).toHaveLength(2);
    process.env.T_CAP_SERVER = url;
    await stop([...work, ask('And round it'), say('Done.')], { conversationId: 'c2', rootConversationId: 'c2' });
    const notes = (await app.inject('/api/memory')).json() as Memory[];
    expect(notes.map((m) => m.source.session).sort()).toEqual(['c1', 'c2']);
    // The note for another T-Cap never goes to this one.
    expect(waiting()).toHaveLength(1);
    await app.close();
  });

  it('T-Cap takes what waits for it when it starts', async () => {
    const platform = new Platform({ dataDir: null, publicUrl: 'http://localhost:4999', home });
    for (const [server, session] of [['http://localhost:4999', 'mine'], ['http://localhost:5000', 'other']]) keepWaiting(config(), server, { ...readStopped('antigravity', ended(work), home)!, session });
    await platform.toolbox.wake();
    expect(platform.catalog.list('Memory').map((m) => m.source.session)).toEqual(['mine']);
    expect(waiting()).toHaveLength(1);
    await platform.close();
  });

  it('a chat T-Cap started itself leaves nothing', async () => {
    process.env.T_CAP_SERVER = 'http://127.0.0.1:9';
    process.env.STARTED_BY_T_CAP = '1';
    await stop(work);
    expect(waiting()).toEqual([]);
    delete process.env.STARTED_BY_T_CAP;
    // …and the tools it starts are told so.
    const r = await runCli(process.execPath, ['-e', 'console.log(process.env.STARTED_BY_T_CAP)'], { cwd: home, timeoutMs: 30_000 });
    expect(r.stdout.trim()).toBe('1');
  });

  it('whatever happens, the tool gets an answer that lets it stop', async () => {
    const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
    Object.defineProperty(process, 'stdin', { configurable: true, value: Readable.from([Buffer.from('not json')]) });
    const said: string[] = [];
    expect(await runSyncCli(['stopped', '--client', 'antigravity'], (s) => said.push(s))).toBe(0);
    Object.defineProperty(process, 'stdin', stdin);
    expect(said).toEqual(['{"decision":"stop"}']);
  });
});

describe('in Antigravity’s settings', () => {
  const HOOKS = '.gemini/config/hooks.json';
  const launch = { command: '/usr/bin/node', args: ['/t cap/t-cap-sync.mjs', 'mcp', '--client', 'antigravity'] };
  const get = (rel: string) => fs.readFileSync(path.join(home, rel), 'utf8');
  const put = (rel: string, text: string) => (fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }), fs.writeFileSync(path.join(home, rel), text));
  const has = (rel: string) => fs.existsSync(path.join(home, rel));
  let box: LocalToolbox;
  const saves = () => box.scan().connected.antigravity?.saves;
  beforeEach(() => {
    put('.gemini/config/mcp_config.json', '{\n  "mcpServers": {}\n}\n');
    box = new LocalToolbox(home, path.join(home, '.config/t-cap'), { PATH: '' });
  });

  it('connecting puts one entry in, and taking T-Cap out leaves nothing behind', async () => {
    const c = await box.connect('antigravity', launch, { saves: true });
    // Only one of the two was there before.
    expect(c.notes.join(' ')).toContain('T-Cap kept a copy of ~/.gemini/config/mcp_config.json as it was');
    expect(c.paths).toEqual(['~/.gemini/config/mcp_config.json (t-cap)', '~/.gemini/config/hooks.json (t-cap)']);
    const h = JSON.parse(get(HOOKS))['t-cap'].Stop[0];
    expect(h.type).toBe('command');
    expect(h.command).toBe(shellLine(['/usr/bin/node', '/t cap/t-cap-sync.mjs', 'stopped', '--client', 'antigravity']));
    expect(saves()).toBe(true);
    await box.connect('antigravity', null);
    expect(saves()).toBeUndefined();
    expect(JSON.parse(get(HOOKS))).toEqual({});
    await box.connect('antigravity', launch, { saves: true });
    await box.takeOut();
    expect(has(HOOKS)).toBe(false);
    expect(box.takeOutPlan().connected).toEqual([]);
  });

  it('your own hooks stay to the byte, with undo and without', async () => {
    const mine = '{\n  // lint first\n  "lint": { "Stop": [{ "type": "command", "command": "npm run lint" }] },\n}\n';
    put(HOOKS, mine);
    const c = await box.connect('antigravity', launch, { saves: true });
    expect(get(HOOKS)).toContain('// lint first');
    expect(get(HOOKS)).toContain('"t-cap"');
    await box.undo(c.id);
    expect(get(HOOKS)).toBe(mine);
    expect(box.scan().connected.antigravity).toBeUndefined();
    // Changed by hand in between: only T-Cap's entry goes.
    const again = await box.connect('antigravity', launch, { saves: true });
    put(HOOKS, get(HOOKS).replace('npm run lint', 'npm run lint:fix'));
    await box.undo(again.id);
    expect(get(HOOKS)).toBe(mine.replace('npm run lint', 'npm run lint:fix'));
  });

  it('a switch of its own, for a tool that was connected before', async () => {
    await box.connect('antigravity', launch);
    expect(has(HOOKS)).toBe(false);
    expect(saves()).toBe(false);
    const on = await box.saving('antigravity', launch);
    expect(saves()).toBe(true);
    await box.undo(on.id);
    expect(saves()).toBe(false);
    await box.saving('antigravity', launch);
    // Switched off there, by hand.
    put(HOOKS, get(HOOKS).replace('"Stop"', '"enabled": false, "Stop"'));
    expect(saves()).toBe(false);
    await box.saving('antigravity', null);
    expect(saves()).toBe(false);
    expect(box.scan().connected.antigravity).toBeDefined();
    await expect(box.saving('claude-code', launch)).rejects.toThrow('can’t save by itself');
    await box.connect('antigravity', null);
    await expect(box.saving('antigravity', launch)).rejects.toThrow('Connect T-Cap to Antigravity first');
  });

  it('settings it can’t read are left alone, and the rest still works', async () => {
    put(HOOKS, '{ not json');
    const c = await box.connect('antigravity', launch, { saves: true });
    expect(c.notes.join(' ')).toMatch(/won’t save by itself.*hooks\.json/);
    expect(get(HOOKS)).toBe('{ not json');
    expect(saves()).toBe(false);
  });

});

it('a line for the shell: spaces and quotes in a folder’s name', () => {
  expect(shellLine(['C:\\Program Files\\node.exe', 'C:\\a b\\x.mjs', 'stopped', '--client', 'antigravity'], 'win32')).toBe('"C:\\Program Files\\node.exe" "C:\\a b\\x.mjs" stopped --client antigravity');
  expect(shellLine(["/home/o'neil/$x/node", 'stopped'], 'linux')).toBe("'/home/o'\\''neil/$x/node' stopped");
});
