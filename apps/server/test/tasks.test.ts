/** Every chat in every tool: listing, opening again, and handing on. Made-up files in each tool's own format, and stand-ins for the tools. */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Checkpoints, MoveLook, Opened, TasksView } from '@t-cap/shared';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { surroundings, type Ticket } from '../src/tasks/open-task.js';
import { type Window, ways } from '../src/tasks/terminal.js';
import { standIns } from './stand-ins/install.js';

let t: ReturnType<typeof standIns>;
let app: FastifyInstance;
let p: Platform;
let shop: string;
let windows: Window[];
const PATH = process.env.PATH;
const COMPANY = '11111111-1111-4111-8111-111111111111';
const OWN = '22222222-2222-4222-8222-222222222222';

const put = (rel: string, text: string | object[]) => {
  const f = path.join(t.home, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof text === 'string' ? text : `${text.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return f;
};
let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

/** A Claude Code chat, line by line the way Claude Code writes one. */
function claudeChat(id: string, turns: ({ ask: unknown } | { say: string; size?: number; model?: string } | { use: string; input: object; out: string } | { raw: object })[], o: { dir?: string; owner?: string; ago?: number; entry?: string } = {}) {
  let parent: string | null = null;
  const lines: object[] = [{ type: 'session-owner', accountUuid: o.owner ?? COMPANY, sessionId: id }];
  const base = () => {
    const uuidNow = uuid();
    const l = { parentUuid: parent, uuid: uuidNow, isSidechain: false, cwd: shop, sessionId: id, entrypoint: o.entry ?? 'cli', timestamp: at((o.ago ?? 60) - lines.length / 1000) };
    parent = uuidNow;
    return l;
  };
  for (const x of turns) {
    if ('ask' in x) lines.push({ ...base(), type: 'user', message: { role: 'user', content: x.ask } });
    else if ('say' in x) lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', model: x.model ?? 'claude-opus-5-6', content: [{ type: 'thinking', thinking: 'PRIVATETHOUGHT' }, { type: 'text', text: x.say }], usage: { input_tokens: 10, cache_read_input_tokens: (x.size ?? 1000) - 20, cache_creation_input_tokens: 0, output_tokens: 10 } } });
    else if ('use' in x) {
      const call = `toolu_${++n}`;
      lines.push({ ...base(), type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'tool_use', id: call, name: x.use, input: x.input }] } });
      lines.push({ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: x.out }] } });
    } else lines.push({ ...base(), ...x.raw });
  }
  return put(`${o.dir ?? '.claude'}/projects/-dev-shop/${id}.jsonl`, lines);
}

const start = async () => {
  p = new Platform({ dataDir: path.join(t.home, 'data'), home: t.home });
  app = await createApp(p, { webDir: '/nonexistent' });
  windows = [];
  p.tasks.window = async (w) => !!windows.push(w);
  // The tests run before anything is built, and nothing runs it here.
  p.tasks.launcher = () => '/made-up/t-cap-open.mjs';
};
beforeEach(async () => {
  t = standIns();
  process.env.PATH = t.bin;
  shop = path.join(t.home, 'dev', 'shop');
  fs.mkdirSync(shop, { recursive: true });
  for (const d of ['.claude/projects', '.claude-2/projects', '.codex', '.gemini/antigravity-cli', '.gemini/config', '.local/share/opencode', '.config/opencode']) fs.mkdirSync(path.join(t.home, d), { recursive: true });
  put('.claude.json', JSON.stringify({ oauthAccount: { accountUuid: COMPANY } }));
  put('.claude-2/.claude.json', JSON.stringify({ oauthAccount: { accountUuid: OWN } }));
  await start();
});
afterEach(async () => {
  process.env.PATH = PATH;
  await app.close();
  fs.rmSync(t.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const api = async <T = any>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T & { error?: string } }> => {
  const r = await app.inject({ method: method as any, url, ...(payload !== undefined ? { payload: payload as any } : {}) });
  return { status: r.statusCode, body: JSON.parse(r.body) };
};
const view = async () => (await api<TasksView>('GET', '/api/tasks')).body;
const place = async (id: string) => (await view()).places.find((x) => x.id === id)!;
/** What the terminal would start. */
const ticket = async (): Promise<Ticket> => (await api('POST', '/api/tasks/ticket', { ticket: windows.at(-1)!.args[2] })).body;
/** All the text the next tool is told to read. */
const carried = (prompt: string, sub = '') => {
  const dir = path.join(/so far is in (.+?), in /.exec(prompt)![1], sub);
  if (!fs.existsSync(dir)) return '';
  return fs.readdirSync(dir).filter((f) => /^\d+\.md$/.test(f)).sort((a, b) => parseInt(a) - parseInt(b)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
};

describe('the list', () => {
  it('shows what a person asked, and leaves out what programs did', async () => {
    const id = uuid();
    claudeChat(id, [{ ask: 'Fix the basket total' }, { say: 'Done.', size: 42_000 }, { ask: '<system-reminder>be good</system-reminder>And the tax?' }, { say: 'Also done.', size: 43_000 }]);
    claudeChat(uuid(), [{ ask: 'Started by a program' }, { say: 'ok' }], { entry: 'sdk-cli' });
    claudeChat(uuid(), [{ raw: { type: 'user', isMeta: true, message: { role: 'user', content: 'nobody asked' } } }]);
    const { chats, places } = await view();
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({ id: `claude-code:${id}`, title: 'Fix the basket total', asked: 'And the tax?', folder: shop, project: 'shop', size: 43_000 });
    expect(places.map((x) => x.id)).toEqual(['claude-code', 'claude-code-2', 'codex', 'antigravity', 'opencode']);
    expect(places.every((x) => x.on)).toBe(true);
  });

  it('knows whose chat it is when two accounts share one folder of chats', async () => {
    const [a, b] = [uuid(), uuid()];
    claudeChat(a, [{ ask: 'Company question' }, { say: 'ok' }]);
    claudeChat(b, [{ ask: 'Own question' }, { say: 'ok' }], { owner: OWN });
    fs.symlinkSync(path.join(t.home, '.claude/projects/-dev-shop'), path.join(t.home, '.claude-2/projects/-dev-shop'), 'junction');
    const ids = (await view()).chats.map((c) => c.id).sort();
    expect(ids).toEqual([`claude-code-2:${b}`, `claude-code:${a}`]);
    // …and each opens with the account it belongs to.
    expect((await api('POST', '/api/tasks/resume', { id: `claude-code-2:${b}` })).body.opened).toBe(true);
    const own = await ticket();
    expect(own.args.slice(-2)).toEqual(['--resume', b]);
    expect(own.env.CLAUDE_CONFIG_DIR).toBe(path.join(t.home, '.claude-2'));
    await api('POST', '/api/tasks/resume', { id: `claude-code:${a}` });
    expect((await ticket()).env.CLAUDE_CONFIG_DIR).toBeNull();
  });

  it('says when a plan is used up, until you go on', async () => {
    const id = uuid();
    const turns = [{ ask: 'Go' }, { say: 'Half' }, { raw: { type: 'system', subtype: 'informational', content: 'Usage limit reached · set to continue automatically at 9:00pm' } }];
    claudeChat(id, turns);
    expect((await view()).chats[0].limit).toMatch(/^Usage limit reached/);
    claudeChat(id, [...turns, { ask: 'Go on' }, { say: 'All of it' }]);
    expect((await view()).chats[0].limit).toBeUndefined();
  });

  it('counts a chat that was summed up at its new size', async () => {
    claudeChat(uuid(), [{ ask: 'Go' }, { say: 'Long', size: 400_000 }, { raw: { type: 'system', subtype: 'compact_boundary', compactMetadata: { preTokens: 400_000, postTokens: 30_000 } } }, { raw: { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'SUMMARY' } } }]);
    expect((await view()).chats[0].size).toBe(30_000);
  });

  it('reads Codex’s chats, with their names, and skips its helpers', async () => {
    const id = '019f0000-0000-7000-8000-000000000001';
    const msg = (role: string, text: string) => ({ timestamp: at(5), type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
    const file = (x: string, source: unknown, ask: string) => put(`.codex/sessions/2026/12/20/rollout-2026-12-20T10-00-00-${x}.jsonl`, [{ timestamp: at(6), type: 'session_meta', payload: { id: x, cwd: shop, source } }, msg('user', '<environment_context>x</environment_context>'), msg('user', ask), msg('assistant', 'Sure'), { timestamp: at(4), type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 9000 }, model_context_window: 272_000 } } }]);
    file(id, 'cli', 'Look at the parser');
    file('019f0000-0000-7000-8000-000000000002', 'exec', 'By a program');
    file('019f0000-0000-7000-8000-000000000003', { subagent: 'review' }, 'By a helper');
    put('.codex/session_index.jsonl', [{ id, thread_name: 'Parser review' }]);
    const { chats } = await view();
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({ id: `codex:${id}`, title: 'Parser review', size: 9000, said: 'Sure', end: 'answered' });
    await api('POST', '/api/tasks/resume', { id: `codex:${id}` });
    expect((await ticket()).args.slice(-2)).toEqual(['resume', id]);
  });

  const sqlite = (process as any).getBuiltinModule?.('node:sqlite');
  it.runIf(sqlite)('lists the chats of the Antigravity app, and carries what was said and planned there', async () => {
    const app = path.join(t.home, '.gemini/antigravity');
    fs.mkdirSync(app, { recursive: true });
    const db = new sqlite.DatabaseSync(path.join(app, 'conversation_summaries.db'));
    db.exec(`create table conversation_summaries (conversation_id text, title text, preview text, workspace_uris text, last_modified_time text, parent_conversation_id text);
      create table conversations_fts (conversation_id, chunk_index, user_step_byte_offsets, agent_step_byte_offsets, user_body, agent_body);`);
    const [id, lost] = [uuid(), uuid()];
    const gone = path.join(t.home, 'was-here');
    const add = (c: string, preview: string, folder: string) => db.prepare('insert into conversation_summaries values (?, ?, ?, ?, ?, ?)').run(c, '', preview, JSON.stringify([pathToFileURL(folder).href]), '2026-06-17 16:19:01.837219+00:00', '');
    const said = (c: string, chunk: number, u: [number, string][], a: [number, string][]) => {
      const cut = (x: [number, string][]) => { let n = 0; return JSON.stringify(x.map(([step, w]) => { const o = [step, n]; n += Buffer.byteLength(w); return o; })); };
      db.prepare('insert into conversations_fts values (?, ?, ?, ?, ?, ?)').run(c, String(chunk), Buffer.from(cut(u)), Buffer.from(cut(a)), u.map(([, w]) => w).join(''), a.map(([, w]) => w).join(''));
    };
    add(id, 'Café menu', shop);
    said(id, -1, [], []);
    said(id, 1, [[9, 'NOWTHIRD']], [[12, 'ANDFOURTH']]);
    said(id, 0, [[0, 'FIRSTçé€ words']], [[4, 'THENSECOND …']]);
    add(lost, 'Old thing', gone);
    said(lost, 0, [[0, 'Something old']], []);
    fs.mkdirSync(path.join(app, 'brain', id), { recursive: true });
    fs.writeFileSync(path.join(app, 'brain', id, 'task.md'), '- [x] THEPLAN');
    db.close();

    const { chats, notes } = await view();
    expect(notes).toEqual([]);
    const byId = (x: string) => chats.find((c) => c.id === `antigravity:${x}`);
    expect(byId(id)).toMatchObject({ title: 'Café menu', asked: 'NOWTHIRD', said: 'ANDFOURTH', end: 'answered', app: true, folder: shop, at: '2026-06-17T16:19:01.837Z' });
    expect(byId(id)!.gone).toBeUndefined();
    expect(byId(lost)).toMatchObject({ app: true, gone: true, end: 'cut' });
    expect((await api<Checkpoints>('GET', `/api/tasks/steps?id=antigravity:${id}`)).body.steps.map((s) => s.text)).toEqual(['FIRSTçé€ words', 'NOWTHIRD']);

    // It opens in the app, not in a terminal.
    let there = true;
    p.tasks.app = async () => there;
    expect((await api('POST', '/api/tasks/resume', { id: `antigravity:${id}` })).body).toEqual({ opened: true, note: 'This chat is there as “Café menu”.' });
    there = false;
    expect((await api('POST', '/api/tasks/resume', { id: `antigravity:${id}` })).body.error).toContain('Open the Antigravity app yourself.');
    expect(windows).toEqual([]);

    const moved = await api('POST', '/api/tasks/move', { id: `antigravity:${id}`, to: 'codex' });
    expect(moved.body.note).toContain('What its commands and tools printed is not in here');
    const text = carried((await ticket()).args.at(-1)!);
    const order = ['is not in here', 'FIRSTçé€ words', 'THENSECOND …', 'NOWTHIRD', 'ANDFOURTH', 'THEPLAN'].map((w) => text.indexOf(w));
    expect(order.every((n, i) => n >= 0 && (!i || n > order[i - 1]))).toBe(true);
    expect((await api('POST', '/api/tasks/move', { id: `antigravity:${lost}`, to: 'codex' })).status).toBe(409);
  });

  it.runIf(sqlite)('reads OpenCode’s and Antigravity’s chats from their databases', async () => {
    const oc = new sqlite.DatabaseSync(path.join(t.home, '.local/share/opencode/opencode.db'));
    oc.exec('create table session_v2 (id text, parent_id text, directory text, title text, time_updated integer, time_archived integer); create table session_message (id text, session_id text, type text, seq integer, data text); create table session_part (message_id text, session_id text, ordinal integer, data text)');
    const ses = (id: string, parent: string | null, title: string) => oc.prepare('insert into session_v2 values (?,?,?,?,?,null)').run(id, parent, shop, title, Date.now() - 500_000);
    ses('ses_main1', null, 'Tidy the routes');
    ses('ses_helper', 'ses_main1', 'A helper');
    const say = (id: string, seq: number, type: string, data: object) => oc.prepare('insert into session_message values (?,?,?,?,?)').run(id, 'ses_main1', type, seq, JSON.stringify(data));
    say('m1', 1, 'user', { text: 'Tidy up the routes please' });
    say('m2', 2, 'assistant', { model: { id: 'deepseek-flash' }, content: [], tokens: { input: 100, output: 20, cache: { read: 30, write: 0 } } });
    oc.prepare('insert into session_part values (?,?,?,?)').run('m2', 'ses_main1', 0, JSON.stringify({ type: 'text', text: 'ROUTESDONE' }));
    oc.prepare('insert into session_part values (?,?,?,?)').run('m2', 'ses_main1', 1, JSON.stringify({ type: 'tool', name: 'bash', state: { status: 'completed', input: { command: 'npm test' }, content: [{ type: 'text', text: 'ALLGREEN' }] } }));
    oc.close();

    const id = 'aaaaaaaa-0000-4000-8000-000000000001';
    const ag = new sqlite.DatabaseSync(path.join(t.home, '.gemini/antigravity-cli/conversation_summaries.db'));
    ag.exec('create table conversation_summaries (conversation_id text, title text, workspace_uris text, last_modified_time text, parent_conversation_id text)');
    ag.prepare('insert into conversation_summaries values (?,?,?,?,?)').run(id, '', JSON.stringify([`file://${process.platform === 'win32' ? '/' : ''}${shop.replace(/\\/g, '/')}`]), at(1), '');
    ag.close();
    put(`.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript_full.jsonl`, [
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: at(9), content: '<USER_REQUEST>\nRename the button\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>' },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: at(8), content: 'Renaming.', tool_calls: [{ name: 'replace_file_content', args: { TargetFile: path.join(shop, 'button.ts') } }], input_tokens: 500, cache_read_tokens: 100, output_tokens: 7 },
      { type: 'GENERIC', source: 'MODEL', created_at: at(8), content: 'BUTTONCHANGED' },
    ]);

    const { chats, notes } = await view();
    expect(notes).toEqual([]);
    expect(chats.map((c) => [c.id, c.title, c.size])).toEqual([[`opencode:ses_main1`, 'Tidy the routes', 150], [`antigravity:${id}`, 'Rename the button', 607]].sort((a, b) => (chats[0].id === a[0] ? -1 : 1)));
    // OpenCode's last word is a command that ran, and Antigravity's is a change: neither said it was finished.
    expect(chats.map((c) => [c.said, c.end]).sort()).toEqual([['ROUTESDONE', 'cut'], ['Renaming.', 'cut']].sort());
    for (const [chat, words] of [['opencode:ses_main1', ['Tidy up the routes please', 'ROUTESDONE', 'npm test', 'ALLGREEN']], [`antigravity:${id}`, ['Rename the button', 'Renaming.', 'BUTTONCHANGED', '- button.ts']]] as const) {
      expect((await api('POST', '/api/tasks/move', { id: chat, to: 'codex' })).body.opened).toBe(true);
      const text = carried((await ticket()).args.at(-1)!);
      for (const w of words) expect(text).toContain(w);
    }
    // OpenCode may read the folder without asking, and only that one.
    await api('POST', '/api/tasks/move', { id: `antigravity:${id}`, to: 'opencode' });
    const o = await ticket();
    expect(Object.keys(JSON.parse(o.env.OPENCODE_CONFIG_CONTENT!).permission.external_directory).every((k) => k.includes('carried'))).toBe(true);
  });

  it('goes on when a file is broken', async () => {
    put('.claude/projects/-dev-shop/00000000-0000-4000-8000-0000000000ff.jsonl', '{"type":"user"\nnot json at all\n{}');
    claudeChat(uuid(), [{ ask: 'Still here' }, { say: 'Yes' }]);
    expect((await view()).chats.map((c) => c.title)).toEqual(['Still here']);
  });
});

describe('what comes next', () => {
  const end = async (...turns: Parameters<typeof claudeChat>[1]) => {
    const id = uuid();
    claudeChat(id, [{ ask: 'Go' }, ...turns]);
    return (await view()).chats.find((c) => c.id === `claude-code:${id}`)!;
  };
  it('reads from Claude Code’s chat how it was left', async () => {
    expect(await end({ say: 'The total is right now.\n\n- one' })).toMatchObject({ said: 'The total is right now.', end: 'answered' });
    expect(await end({ say: 'It works.\n\nShould I push it?' })).toMatchObject({ said: 'Should I push it?', end: 'question' });
    expect((await end({ say: 'Half' }, { use: 'Bash', input: { command: 'npm test' }, out: 'ok' })).end).toBe('cut');
    expect((await end({ say: 'Half' }, { raw: { type: 'user', message: { role: 'user', content: '[Request interrupted by user]' } } })).end).toBe('cut');
    expect((await end({ say: 'Half' }, { ask: 'And now?' })).end).toBe('cut');
    // Leaving with /exit isn't being cut off.
    expect((await end({ say: 'All of it.' }, { ask: '<command-name>/exit</command-name>' }, { raw: { type: 'user', message: { role: 'user', content: '<local-command-stdout>Bye!</local-command-stdout>' } } })).end).toBe('answered');
    expect((await end({ say: 'Half' }, { raw: { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'q', name: 'AskUserQuestion', input: {} }] } } })).end).toBe('question');
    expect((await end({ say: 'x' }, { use: 'TodoWrite', input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'pending' }] }, out: 'ok' }, { say: 'So far.' })).plan).toEqual({ left: 1, of: 2 });
  });

  it('offers what takes the least, until you say it is done', async () => {
    const [a, b] = [uuid(), uuid()];
    claudeChat(a, [{ ask: 'Fix the basket' }, { use: 'Edit', input: { file_path: path.join(shop, 'basket.ts') }, out: 'ok' }, { say: 'Fixed.' }, { ask: 'And the tax' }, { say: 'Done. Shall I push?' }]);
    claudeChat(b, [{ ask: 'Old thing' }, { say: 'Done.' }], { ago: 3000 });
    expect((await view()).next).toEqual([{ id: `claude-code:${a}`, why: 'It asked you something.' }, { id: `claude-code:${b}`, why: 'It answered, and you haven’t said anything since.' }]);
    const steps = () => api<Checkpoints>('GET', `/api/tasks/steps?id=claude-code:${a}`);
    expect((await steps()).body).toEqual({ own: false, earlier: 0, steps: [{ text: 'Fix the basket', state: 'done', files: 1 }, { text: 'And the tax', state: 'now' }] });

    expect((await api('POST', '/api/tasks/done', { id: `claude-code:${a}` })).status).toBe(200);
    expect((await view()).next.map((x) => x.id)).toEqual([`claude-code:${b}`]);
    expect((await view()).chats).toHaveLength(2);
    // It is kept when the settings are written for another reason, and can be taken back.
    await api('PATCH', '/api/tasks/places/codex', { work: true });
    expect((await view()).next).toHaveLength(1);
    await api('POST', '/api/tasks/done', { id: `claude-code:${a}`, done: false });
    expect((await view()).next).toHaveLength(2);
    // Something new is said in it: it is back by itself.
    await api('POST', '/api/tasks/done', { id: `claude-code:${a}` });
    claudeChat(a, [{ ask: 'Fix the basket' }, { say: 'Fixed.' }, { ask: 'One more' }], { ago: 20 });
    expect((await view()).next[0]).toEqual({ id: `claude-code:${a}`, why: 'It was cut off halfway.' });
    // How soon it is read again depends on how long that took, and that on how busy the computer is.
    await vi.waitFor(async () => expect((await steps()).body.steps.at(-1)).toEqual({ text: 'One more', state: 'now' }), { timeout: 30_000, interval: 50 });
  });

  it('says so when the chat isn’t there', async () => {
    expect((await api('GET', '/api/tasks/steps?id=claude-code:nope')).status).toBe(404);
    expect((await api('POST', '/api/tasks/done', { id: 'claude-code:nope' })).status).toBe(404);
    expect((await api('GET', '/api/tasks/steps')).status).toBe(400);
  });
});

describe('handing a chat on', () => {
  const KEY = `sk-ant-api03-${'a'.repeat(80)}`;
  const long = (id: string) =>
    claudeChat(id, [
      { raw: { type: 'attachment', attachment: { type: 'instructions', files: [{ path: path.join(shop, 'CLAUDE.md'), type: 'Project', content: 'USETABS always' }] } } },
      { ask: 'FIRSTASK about prices' },
      { use: 'Bash', input: { command: 'cat prices' }, out: `FIRSTOUTPUT ${KEY}` },
      { say: 'FIRSTANSWER' },
      { ask: '<bash-input>git status</bash-input>' },
      { ask: '<bash-stdout>CLEANTREE</bash-stdout><bash-stderr></bash-stderr>' },
      { raw: { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: 'WHILEBUSY use euros' } } },
      { raw: { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: '<task-notification>HELPERREPORT</task-notification>' } } },
      { use: 'Edit', input: { file_path: path.join(shop, 'src', 'price.ts'), old_string: 'OLDTEXT', new_string: 'NEWTEXT' }, out: 'ok' },
      { ask: [{ type: 'text', text: 'LASTASK with a picture' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('PNGDATA').toString('base64') } }] },
      { say: 'LASTANSWER' },
    ]);

  it('takes every question, answer, command, result, picture and instruction to another tool', async () => {
    const id = uuid();
    long(id);
    const r = await api<Opened>('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'codex' });
    expect(r.body).toMatchObject({ opened: true, note: expect.stringContaining('looked like a key') });
    const go = await ticket();
    expect(go.cwd).toBe(shop);
    const prompt = go.args.at(-1)!;
    expect(prompt).toContain('taking over a task from Claude');
    const text = carried(prompt);
    let last = -1;
    for (const w of ['FIRSTASK', 'cat prices', 'FIRSTOUTPUT', 'FIRSTANSWER', '! git status', 'CLEANTREE', 'WHILEBUSY', 'HELPERREPORT', 'OLDTEXT', 'NEWTEXT', 'LASTASK', 'LASTANSWER']) {
      expect(text.indexOf(w), w).toBeGreaterThan(last); // all there, in order
      last = text.indexOf(w);
    }
    expect(text).toContain('- src/price.ts');
    expect(text).not.toContain('PRIVATETHOUGHT');
    expect(text).not.toContain(KEY);
    expect(fs.readFileSync(/\[picture: (.+?)\]/.exec(text)![1], 'utf8')).toBe('PNGDATA');
    expect(carried(prompt, 'instructions')).toContain('USETABS');
  });

  it('gives a tool that asks for it the whole chat, once you allowed that, and nothing of the company', async () => {
    const [id, secret] = [uuid(), uuid()];
    long(id);
    claudeChat(secret, [{ ask: 'COMPANYWORK on the merger' }, { say: 'ok' }], { dir: '.claude-2', owner: OWN });
    expect(() => p.tasks.find()).toThrow(/Your tools/);
    await expect(p.tasks.handOver(`claude-code:${id}`)).rejects.toThrow(/hasn’t allowed/);

    expect((await view()).share).toBe(false);
    await api('POST', '/api/tasks/share', { on: true });
    expect((await view()).share).toBe(true);
    expect(p.tasks.find()).toHaveLength(2);
    await api('PATCH', '/api/tasks/places/claude-code-2', { work: true }); // and the yes outlives other settings
    expect(p.tasks.find().map((x) => x.id)).toEqual([`claude-code:${id}`]);
    expect(p.tasks.find('prices', 'shop')).toMatchObject([{ title: 'FIRSTASK about prices', folder: shop }]);
    expect(p.tasks.find('prices', 'another')).toEqual([]);
    await expect(p.tasks.handOver(`claude-code-2:${secret}`)).rejects.toThrow(/company account/);

    const said = await p.tasks.handOver(`claude-code:${id}`);
    expect(said).toContain('the user’s whole conversation with Claude');
    expect(said).not.toMatch(/\b(our|me|I)\b/); // it is told about the user, not spoken to as the user
    const dir = /It is in (.+?), in /.exec(said)![1];
    const all = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
    for (const w of ['FIRSTASK', 'FIRSTOUTPUT', 'NEWTEXT', 'LASTANSWER']) expect(all).toContain(w);
    expect(all).not.toContain(KEY);
    expect(windows).toHaveLength(0);

    await api('POST', '/api/tasks/share', { on: false });
    expect(() => p.tasks.find()).toThrow(/Your tools/);
  });

  it('is asked for over the connection every tool has, and says how to allow it', async () => {
    const id = uuid();
    long(id);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const c = new Client({ name: 'test', version: '1.0.0' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(app.server.address() as { port: number }).port}/mcp`), { requestInit: { headers: { 'user-agent': 'codex/1.0' } } }));
    const ask = async (name: string, args: Record<string, unknown>) => {
      const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      return { bad: !!r.isError, text: r.content.map((x) => x.text).join('\n') };
    };
    expect(await ask('find_chats', {})).toMatchObject({ bad: true, text: expect.stringContaining('Your tools') });
    p.tasks.setShare(true);
    const found = await ask('find_chats', { query: 'prices' });
    expect(found).toMatchObject({ bad: false, text: expect.stringContaining('FIRSTASK about prices') });
    const got = await ask('go_on_with_chat', { id: /\[id: ([^\]]+)\]/.exec(found.text)![1] });
    expect(got).toMatchObject({ bad: false, text: expect.stringContaining('whole conversation with Claude') });
    expect((await ask('find_chats', { query: 'nothing like this' })).text).toMatch(/No chat matches.*isn’t ticked/);
    expect((await ask('go_on_with_chat', { id: 'claude-code:nope' })).bad).toBe(true);
    await c.close();
    app.server.closeAllConnections();
  });

  it('keeps its name and where it came from in the next tool', async () => {
    const id = uuid();
    long(id);
    await api('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'codex' });
    const prompt = (await ticket()).args.at(-1)!;
    const next = '019f0000-0000-7000-8000-000000000009';
    put(`.codex/sessions/2026/12/21/rollout-2026-12-21T10-00-00-${next}.jsonl`, [{ timestamp: at(1), type: 'session_meta', payload: { id: next, cwd: shop, source: 'cli' } }, { timestamp: at(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] } }]);
    expect((await view()).chats.find((c) => c.place === 'codex')).toMatchObject({ title: 'FIRSTASK about prices', from: expect.stringContaining('Claude') });
  });

  it('gives another Claude account the chat itself, and leaves the first one as it was', async () => {
    const id = uuid();
    const file = long(id);
    const before = fs.readFileSync(file, 'utf8');
    const look = (await api<MoveLook>('GET', `/api/tasks/look?id=claude-code:${id}&to=claude-code-2`)).body;
    expect(look).toMatchObject({ how: 'same-chat', big: false, leavesWork: false });
    await api('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'claude-code-2' });
    const go = await ticket();
    expect(go.args.slice(-3)).toEqual(['--resume', file, '--fork-session']);
    expect(go.env.CLAUDE_CONFIG_DIR).toBe(path.join(t.home, '.claude-2'));
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('asks about compacting from 250,000 tokens on, and compacting keeps the end whole and the rest within reach', async () => {
    const id = uuid();
    const turns: Parameters<typeof claudeChat>[1] = [{ ask: 'BEGINNING of it all' }];
    for (let i = 0; i < 130; i++) turns.push({ use: 'Bash', input: { command: `step ${i}` }, out: `OUTPUT${i} ${'lorem ipsum '.repeat(800)}` }, { say: `ANSWER${i}.` });
    turns.push({ ask: 'THEEND question' }, { say: 'THEEND answer' });
    claudeChat(id, turns);
    const look = (await api<MoveLook>('GET', `/api/tasks/look?id=claude-code:${id}&to=opencode`)).body;
    expect(look).toMatchObject({ how: 'files', big: true, fits: true, limit: 250_000 });
    expect(look.size).toBeGreaterThan(300_000);
    expect(look.compact).toBeLessThan(56_000);

    await api('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'opencode', compact: true });
    const prompt = (await ticket()).args.at(-1)!;
    const short = carried(prompt);
    for (const w of ['BEGINNING of it all', 'ANSWER0.', 'ANSWER64.', 'ANSWER129.', 'THEEND question', 'THEEND answer']) expect(short).toContain(w);
    expect(short.length).toBeLessThan(152_000);
    expect(prompt).toContain('It was shortened');
    const full = carried(prompt, 'full');
    for (let i = 0; i < 130; i++) expect(full).toContain(`OUTPUT${i} `);
    // Each part is one that every tool shows whole.
    const dir = /so far is in (.+?), in /.exec(prompt)![1];
    for (const f of fs.readdirSync(path.join(dir, 'full'))) {
      const text = fs.readFileSync(path.join(dir, 'full', f), 'utf8');
      expect(text.length).toBeLessThan(26_000);
      expect(Math.max(...text.split('\n').map((l) => l.length))).toBeLessThanOrEqual(1800);
    }
  });

  it('asks by the number the tool shows, and says what really goes along', async () => {
    const id = uuid();
    claudeChat(id, [{ ask: 'Short words' }, { say: 'but much thinking', size: 313_000 }]);
    const look = (await api<MoveLook>('GET', `/api/tasks/look?id=claude-code:${id}&to=codex`)).body;
    expect(look).toMatchObject({ said: 313_000, big: true, limit: 250_000, fits: true });
    expect(look.size).toBeLessThan(1000);
    expect((await api<MoveLook>('GET', `/api/tasks/look?id=claude-code:${id}&to=claude-code-2`)).body.size).toBe(313_000);
  });

  it('finds the talk between lines that are longer than what it looks at', async () => {
    const id = uuid();
    const blob = { raw: { type: 'progress', data: 'x'.repeat(2_000_000) } };
    const file = claudeChat(id, [{ ask: 'Where is it' }, blob, { say: 'NEEDLE', size: 7000 }, blob]);
    fs.appendFileSync(file, `${JSON.stringify({ type: 'last-prompt', lastPrompt: 'The very last', sessionId: id })}\n{"type":"assistant","half`);
    expect((await view()).chats[0]).toMatchObject({ size: 7000, asked: 'The very last' });
    await api('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'codex' });
    expect(carried((await ticket()).args.at(-1)!)).toContain('NEEDLE');
  });

  it('starts from the tool’s own summary, with what came before beside it', async () => {
    const id = uuid();
    claudeChat(id, [{ ask: 'LONGAGO' }, { say: 'LONGAGOANSWER' }, { raw: { type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 5000 } } }, { raw: { type: 'user', isCompactSummary: true, message: { role: 'user', content: 'THESUMMARY' } } }, { ask: 'RECENTLY' }, { say: 'RECENTANSWER' }]);
    await api('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'codex' });
    const prompt = (await ticket()).args.at(-1)!;
    expect(carried(prompt)).toContain('THESUMMARY');
    expect(carried(prompt)).toContain('RECENTANSWER');
    expect(carried(prompt)).not.toContain('LONGAGOANSWER');
    expect(carried(prompt, 'earlier')).toContain('LONGAGOANSWER');
  });

  it('leaves out a question that was taken back', async () => {
    const id = uuid();
    const file = claudeChat(id, [{ ask: 'KEPT one' }, { say: 'fine' }]);
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const from = lines.at(-1);
    const line = (type: string, text: string, parentUuid: string, id2: string) => ({ ...from, type, uuid: id2, parentUuid, message: { role: type, content: [{ type: 'text', text }] } });
    lines.push(line('user', 'TAKENBACK', from.uuid, 'u1'), line('assistant', 'TAKENBACKANSWER', 'u1', 'a1'), line('user', 'INSTEAD', from.uuid, 'u2'), line('assistant', 'INSTEADANSWER', 'u2', 'a2'));
    fs.writeFileSync(file, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
    await api('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'codex' });
    const text = carried((await ticket()).args.at(-1)!);
    expect(text).toContain('KEPT');
    expect(text).toContain('INSTEADANSWER');
    expect(text).not.toContain('TAKENBACK');
  });

  it('asks before company work goes anywhere else', async () => {
    const id = uuid();
    long(id);
    await api('PATCH', '/api/tasks/places/claude-code', { work: true });
    expect((await api<MoveLook>('GET', `/api/tasks/look?id=claude-code:${id}&to=claude-code-2`)).body.leavesWork).toBe(true);
    const no = await api('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'claude-code-2' });
    expect(no.status).toBe(409);
    expect(windows).toHaveLength(0);
    expect(fs.existsSync(path.join(p.toolbox.local()!.configDir, 'carried'))).toBe(false);
    expect((await api('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'claude-code-2', sure: true })).status).toBe(200);
  });
});

describe('a new task', () => {
  it('starts in the folder and place you pick, with your words', async () => {
    expect((await api('POST', '/api/tasks/start', { place: 'claude-code-2', folder: shop, text: 'Add a dark mode; then "test" it' })).body.opened).toBe(true);
    const go = await ticket();
    expect(go).toMatchObject({ cwd: shop });
    expect(go.args.at(-1)).toBe('Add a dark mode; then "test" it');
    // Nothing of it is on the terminal's own command line.
    expect(JSON.stringify(windows[0].args)).not.toContain('test');
  });
  it('never takes your words for an option', async () => {
    await api('POST', '/api/tasks/start', { place: 'codex', folder: shop, text: '--dangerously-bypass-approvals-and-sandbox' });
    expect((await ticket()).args.at(-1)).toBe(' --dangerously-bypass-approvals-and-sandbox');
  });
  it('says what to do when the folder isn’t one', async () => {
    expect((await api('POST', '/api/tasks/start', { place: 'codex', folder: path.join(shop, 'nope') })).status).toBeGreaterThanOrEqual(400);
    expect((await api('POST', '/api/tasks/start', { place: 'codex', folder: '' })).body.error).toMatch(/folder/);
  });
});

describe('the tools you use', () => {
  /** DeepSeek is connected, without asking DeepSeek. */
  const deepseek = () => {
    const provider = p.catalog.addProvider({ preset: 'deepseek', apiKey: `sk-${'d'.repeat(32)}` } as any);
    return provider.id;
  };

  it('points Claude Code straight at DeepSeek, the way DeepSeek says', async () => {
    deepseek();
    const r = await api<{ id: string }>('POST', '/api/tasks/places', { tool: 'claude-code', preset: 'deepseek' });
    expect(r.body.id).toBe('claude-code-deepseek');
    expect(await place('claude-code-deepseek')).toMatchObject({ name: 'Claude Code on DeepSeek', maker: 'deepseek', added: true, model: 'deepseek-flash' });
    await api('POST', '/api/tasks/start', { place: 'claude-code-deepseek', folder: shop, text: 'Look at this' });
    const { env } = await ticket();
    expect(env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic', ANTHROPIC_AUTH_TOKEN: `sk-${'d'.repeat(32)}`, ANTHROPIC_API_KEY: null, ANTHROPIC_MODEL: 'deepseek-flash[1m]', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'deepseek-flash' });
    // The key is only in T-Cap's own store and in the terminal that was asked for.
    expect(JSON.stringify(windows)).not.toContain('dddd');
    expect(fs.readFileSync(path.join(p.toolbox.local()!.configDir, 'places.json'), 'utf8')).not.toContain('dddd');
  });

  it('lists a chat with DeepSeek’s model under DeepSeek', async () => {
    deepseek();
    await api('POST', '/api/tasks/places', { tool: 'claude-code', preset: 'deepseek' });
    const id = uuid();
    claudeChat(id, [{ ask: 'Find the hole' }, { say: 'There', model: 'deepseek-flash' }]);
    expect((await view()).chats[0].id).toBe(`claude-code-deepseek:${id}`);
    await api('POST', '/api/tasks/resume', { id: `claude-code-deepseek:${id}` });
    expect((await ticket()).env.ANTHROPIC_BASE_URL).toBe('https://api.deepseek.com/anthropic');
  });

  it('gives OpenCode DeepSeek too', async () => {
    deepseek();
    await api('POST', '/api/tasks/places', { tool: 'opencode', preset: 'deepseek', model: 'deepseek-v4-pro' });
    await api('POST', '/api/tasks/start', { place: 'opencode-deepseek', folder: shop, text: 'Look at this' });
    const { env, args } = await ticket();
    const c = JSON.parse(env.OPENCODE_CONFIG_CONTENT!);
    expect(c.model).toBe('tcap/deepseek-v4-pro');
    expect(c.provider.tcap.options.baseURL).toBe('https://api.deepseek.com');
    expect(env.OPENCODE_CONFIG_CONTENT).not.toContain('dddd');
    expect(args.slice(-2)).toEqual(['--prompt', 'Look at this']);
  });

  it('asks for a key first, and offers nothing that can’t work', async () => {
    expect((await api('POST', '/api/tasks/places', { tool: 'claude-code', preset: 'deepseek' })).body.error).toMatch(/Paste your DeepSeek key/);
    expect((await api('POST', '/api/tasks/places', { tool: 'codex', preset: 'deepseek' })).status).toBe(400);
  });

  it('hides, renames and removes', async () => {
    claudeChat(uuid(), [{ ask: 'Hi' }, { say: 'Hello' }]);
    await api('PATCH', '/api/tasks/places/claude-code', { name: 'Company Claude', on: false });
    expect(await place('claude-code')).toMatchObject({ name: 'Company Claude', on: false });
    expect((await view()).chats).toHaveLength(0);
    expect((await api('DELETE', '/api/tasks/places/claude-code')).status).toBe(400);
    deepseek();
    await api('POST', '/api/tasks/places', { tool: 'opencode', preset: 'deepseek' });
    expect((await api('DELETE', '/api/tasks/places/opencode-deepseek')).status).toBe(200);
    expect(await place('opencode-deepseek')).toBeUndefined();
  });

  it('makes room for one more Claude account', async () => {
    const r = await api<{ id: string }>('POST', '/api/tasks/places', { account: 'Client X' });
    expect(await place(r.body.id)).toMatchObject({ name: 'Claude Client X', tool: 'claude-code' });
    expect(fs.existsSync(path.join(t.home, '.claude-client-x', 'projects'))).toBe(true);
    expect((await api('POST', '/api/tasks/places', { account: 'client x' })).status).toBe(409);
  });
});

describe('the terminal', () => {
  it('gets a ticket that works once', async () => {
    await api('POST', '/api/tasks/start', { place: 'codex', folder: shop, text: 'Go on' });
    const once = windows[0].args[2];
    expect((await api('POST', '/api/tasks/ticket', { ticket: once })).status).toBe(200);
    expect((await api('POST', '/api/tasks/ticket', { ticket: once })).status).toBe(410);
    expect((await api('POST', '/api/tasks/ticket', { ticket: 'x'.repeat(32) })).status).toBe(410);
  });

  it('gives you the line to run when there is no terminal to open', async () => {
    p.tasks.window = async () => false;
    const { body } = await api<Opened>('POST', '/api/tasks/start', { place: 'codex', folder: shop, text: 'Go on' });
    expect(body.opened).toBe(false);
    expect(body.command).toContain('t-cap-open.mjs');
    expect(body.command).not.toContain('Go on');
  });

  it('keeps names from becoming commands', () => {
    const w = { title: 'a"; calc & `x` $(y)', cwd: '/tmp/it\'s; here', file: '/usr/bin/node', args: ['a b', 'http://127.0.0.1:4317', 'abc'] };
    const wt = ways(w, 'win32')[0];
    expect(wt.args[wt.args.indexOf('--title') + 1]).toBe('a calc x y');
    expect(wt.args[wt.args.indexOf('-d') + 1]).toBe('/tmp/it\'s\\; here');
    const mac = ways(w, 'darwin')[0].args[1];
    expect(mac).toContain(`cd '/tmp/it'\\\\''s; here' && '/usr/bin/node' 'a b'`);
  });

  it('leaves T-Cap’s and another account’s settings out of the tool’s surroundings', () => {
    const env = surroundings({ Path: 'x', T_CAP_TOKEN: 'secret', CLAUDECODE: '1', CLAUDE_CODE_SSE_PORT: '1', claude_config_dir: 'other', ANTHROPIC_API_KEY: 'k', LANG: 'en' }, { ANTHROPIC_API_KEY: null, CLAUDE_CONFIG_DIR: 'mine' });
    expect(env).toEqual({ Path: 'x', LANG: 'en', CLAUDE_CONFIG_DIR: 'mine' });
    expect(surroundings({ PWD: '/somewhere/else' }, {}, '/dev/shop')).toEqual({ PWD: '/dev/shop' });
  });
});

describe('where it opens', () => {
  const code = { open: { file: 'code', args: [] }, cli: { file: 'code', args: [] }, extensions: '' };
  const open = async (id: string, where?: string) => api<Opened>('POST', '/api/tasks/resume', { id, in: where });
  const claude = (o?: Parameters<typeof claudeChat>[2]) => {
    const id = uuid();
    claudeChat(id, [{ ask: 'Fix the cart' }, { say: 'Done' }], o);
    return id;
  };
  const codex = () => {
    const id = `019f0000-0000-7000-8000-${String(++n).padStart(12, '0')}`;
    const msg = (role: string, text: string) => ({ timestamp: at(5), type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
    put(`.codex/sessions/2026/12/20/rollout-2026-12-20T10-00-00-${id}.jsonl`, [{ timestamp: at(6), type: 'session_meta', payload: { id, cwd: shop, source: 'cli', originator: 'codex_cli_rs' } }, { timestamp: at(5), type: 'event_msg', payload: { type: 'user_message', message: 'Fix it' } }, msg('user', 'Fix it'), msg('assistant', 'Fixed')]);
    return id;
  };

  it('in a terminal, when nothing else is said', async () => {
    const id = claude();
    expect((await view()).vscode).toBeUndefined();
    expect((await open(`claude-code:${id}`)).body).toEqual({ opened: true });
    expect((await ticket()).args.slice(-2)).toEqual(['--resume', id]);
    expect((await open(`claude-code:${id}`, 'somewhere')).status).toBe(400);
    for (const where of ['vscode', 'app']) expect((await open(`claude-code:${id}`, where)).body.error).toMatch(/Pick Terminal/);
    expect(windows).toHaveLength(1);
  });

  it('in VS Code’s own terminal, and the next time that is the first choice', async () => {
    p.tasks.findApps = async () => ({ code });
    const notes: Parameters<typeof p.tasks.code>[2][] = [];
    let how: 'open' | 'waits' | 'failed' = 'open';
    p.tasks.code = async (_c, _dir, note) => (notes.push(note), how);
    const id = claude();
    expect(await view()).toMatchObject({ vscode: { helper: false } });
    expect((await open(`claude-code:${id}`, 'vscode')).body).toEqual({ opened: true });
    expect(windows).toEqual([]);
    expect(notes[0]).toMatchObject({ folder: shop, title: 'Claude: Fix the cart', file: process.execPath });
    // The note says nothing of what it starts: VS Code's terminal gets a ticket, as any other does.
    expect((await api<Ticket>('POST', '/api/tasks/ticket', { ticket: notes[0].args[2] })).body.args.slice(-2)).toEqual(['--resume', id]);
    expect((await view()).last).toBe('vscode');

    how = 'waits';
    expect((await open(`claude-code:${id}`, 'vscode')).body).toMatchObject({ opened: true, note: expect.stringMatching(/trust this folder/) });
    how = 'failed';
    expect(await open(`claude-code:${id}`, 'vscode')).toMatchObject({ status: 409, body: { error: expect.stringMatching(/Pick Terminal/) } });
    // New ones and ones that move can go there as well.
    how = 'open';
    await api('POST', '/api/tasks/start', { place: 'codex', folder: shop, text: 'Add a test', in: 'vscode' });
    await api('POST', '/api/tasks/move', { id: `claude-code:${id}`, to: 'codex', in: 'vscode' });
    expect([notes.length, windows.length]).toEqual([5, 0]);
  });

  it('in the Claude app: the chats it knows, with the account it is signed in to', async () => {
    p.tasks.findApps = async () => ({ claude: true });
    const [id, other] = [claude(), claude({ dir: '.claude-2', owner: OWN })];
    const chats = (await view()).chats;
    expect(Object.fromEntries(chats.map((c) => [c.id, c.inApp]))).toEqual({ [`claude-code:${id}`]: 'Claude app', [`claude-code-2:${other}`]: undefined });
    expect((await open(`claude-code:${id}`, 'app')).body.opened).toBe(true);
    const go = await ticket();
    expect(go.args.slice(-3)).toEqual(['--desktop', '--resume', id]);
    expect(go.env.CLAUDE_CONFIG_DIR).toBeNull();
    expect((await view()).last).toBe('app');
    expect((await open(`claude-code-2:${other}`, 'app')).status).toBe(409);
    // A new chat can't start in the app, so that is a terminal.
    await api('POST', '/api/tasks/start', { place: 'claude-code', folder: shop, text: 'Add a test', in: 'app' });
    expect((await ticket()).args).not.toContain('--desktop');
  });

  it('a Claude Code that is too old for that says what to do', async () => {
    p.tasks.findApps = async () => ({ claude: true });
    const old = path.join(process.env.HOME!, 'version-claude');
    fs.writeFileSync(old, '2.1.200 (Claude Code)');
    process.env.PATH = `${t.bin}${path.delimiter}${path.join(t.home, 'nothing')}`; // versions are remembered for a minute
    expect((await open(`claude-code:${claude()}`, 'app')).body.error).toMatch(/claude update/);
    fs.rmSync(old);
    expect(windows).toEqual([]);
  });

  it('in the Codex app, with a link', async () => {
    const links: string[] = [];
    p.tasks.link = async (to) => !!links.push(to);
    const id = codex();
    expect((await view()).chats[0].inApp).toBeUndefined();
    p.tasks.findApps = async () => ({ codex: true });
    p.tasks['seen'] = undefined;
    expect((await view()).chats[0].inApp).toBe('Codex app');
    expect((await open(`codex:${id}`, 'app')).body).toEqual({ opened: true });
    expect(links).toEqual([`codex://threads/${id}`]);
    p.tasks.link = async () => false;
    expect((await open(`codex:${id}`, 'app')).status).toBe(409);
  });
});

it('when T-Cap ends, what it was still asking a tool is stopped', async () => {
  put('SLOW', '');
  await view();
  const asking = path.join(t.home, 'asking');
  for (let i = 0; i < 400 && !fs.existsSync(asking); i++) await new Promise((r) => setTimeout(r, 25));
  const pid = Number(fs.readFileSync(asking, 'utf8'));
  await p.close();
  expect(() => process.kill(pid, 0)).toThrow();
});
