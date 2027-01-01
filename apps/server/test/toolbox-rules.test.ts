import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GearItem, Toolbox } from '@t-cap/shared';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { parseFrontmatter } from '../src/lib/frontmatter.js';
import { GearTools } from '../src/toolbox/gear-tools.js';
import { readRules } from '../src/toolbox/rules.js';
import { LocalToolbox } from '../src/toolbox/toolbox.js';

/** A made-up home folder. Nothing here touches the real one. */
let home: string;
const at = (...s: string[]) => path.join(home, ...s);
const put = (rel: string, text: string | Buffer) => (fs.mkdirSync(path.dirname(at(rel)), { recursive: true }), fs.writeFileSync(at(rel), text));
const get = (rel: string) => fs.readFileSync(at(rel), 'utf8');
const has = (rel: string) => fs.existsSync(at(rel));
const link = (target: string, rel: string, kind: 'junction' | 'file' = 'junction') => (fs.mkdirSync(path.dirname(at(rel)), { recursive: true }), fs.symlinkSync(at(target), at(rel), kind));
/** Every file and folder under home, to the byte, without T-Cap's own. */
const everything = () => {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(at(rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r === '.config' || r === 'bin') continue;
      if (e.isSymbolicLink()) out[r] = 'link';
      else if (e.isDirectory()) (out[`${r}/`] = ''), walk(r);
      else out[r] = fs.readFileSync(at(r)).toString('latin1');
    }
  };
  walk('');
  return out;
};
const CLAUDE = '.claude/rules/t-cap.md';
const CODEX = '.codex/AGENTS.md';
const ANTI = '.gemini/config/rules/t-cap.md';
const GEMINI = '.gemini/GEMINI.md';
const rule = (name: string, text: string): GearItem => ({ kind: 'rule', slug: name.toLowerCase().replace(/[^a-z]+/g, '-'), name, description: '', text });
const tests = rule('Run the tests', 'Always run them before you say you’re done.');
const small = rule('Small changes', 'One thing at a time.');

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-rules-')));
  put('.claude/CLAUDE.md', '# Mine\n\nUse pnpm, never npm.\n\n## Style\n\nTabs, not spaces.\n');
  put(CODEX, '# How I work\r\n\r\nAnswer in short sentences.\r\n');
  put('.codex/config.toml', 'model = "gpt"\n');
  put('.gemini/config/mcp_config.json', '{}\n');
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

/** With `gemini` in it, Gemini CLI counts as installed. */
const withGemini = () => (put(process.platform === 'win32' ? 'bin/gemini.exe' : 'bin/gemini', ''), at('bin'));
const open = (PATH = '') => new LocalToolbox(home, at('.config/t-cap'), { PATH });

describe('one rule, in every tool', () => {
  it('reaches each tool in the file it reads, leaves the rest to the byte, and undo leaves nothing behind', async () => {
    put(GEMINI, 'My own words for Gemini.');
    const before = everything();
    const box = open(withGemini());
    const c = await box.rules({ items: [tests], every: true });
    expect(c.text).toBe('Run the tests is in Claude Code, Codex and Gemini CLI');
    expect(readRules(get(CLAUDE))).toMatchObject([{ name: 'Run the tests', text: tests.text }]);
    expect(get(CODEX).startsWith('# How I work\r\n\r\nAnswer in short sentences.\r\n')).toBe(true);
    expect(get(CODEX).replace(/\r\n/g, '')).not.toContain('\n');
    expect(get(GEMINI).startsWith('My own words for Gemini.')).toBe(true);
    // Antigravity reads GEMINI.md as well: once is enough.
    expect(has(ANTI)).toBe(false);
    const cells = box.scan().found.filter((f) => f.kind === 'rule');
    expect(cells.map((f) => [f.tool, f.through])).toEqual([['claude-code', undefined], ['codex', undefined], ['antigravity', 'the file Gemini CLI uses'], ['gemini-cli', undefined]]);
    expect(new Set(cells.map((f) => f.print)).size).toBe(1);
    expect(get('.claude/CLAUDE.md')).toBe('# Mine\n\nUse pnpm, never npm.\n\n## Style\n\nTabs, not spaces.\n');

    const now = everything();
    expect((await box.rules({ items: [tests], every: true })).paths).toEqual([]);
    expect(everything()).toEqual(now);

    await box.undo(c.id);
    expect(everything()).toEqual(before);
  });

  it('without Gemini CLI, Antigravity gets a file of its own that starts the way it has to', async () => {
    const box = open();
    await box.rules({ items: [tests], every: true });
    expect(get(ANTI).startsWith('---\ntrigger: always_on\n---\n')).toBe(true);
    expect(parseFrontmatter(get(ANTI)).data).toEqual({ trigger: 'always_on' });
    expect(has(GEMINI)).toBe(false);
    put(ANTI, get(ANTI).replace('always_on', 'alwaysOn'));
    expect(box.scan().problems.join()).toContain('trigger: always_on');
  });

  it('is changed wherever it is switched on, and only there', async () => {
    const box = open();
    await box.rules({ items: [tests, small], every: true });
    await box.take({ kind: 'rule', slug: 'run-the-tests', tool: 'codex' });
    expect(readRules(get(CODEX)).map((r) => r.slug)).toEqual(['small-changes']);
    const c = await box.rules({ items: [rule('Run all tests', 'All of them.')], was: 'run-the-tests' });
    expect(c.text).toBe('Run all tests is changed in Claude Code and Antigravity');
    expect(readRules(get(CLAUDE)).map((r) => r.slug)).toEqual(['run-all-tests', 'small-changes']);
    expect(readRules(get(CODEX)).map((r) => r.slug)).toEqual(['small-changes']);
    await box.undo(c.id);
    expect(readRules(get(CLAUDE)).map((r) => r.text)).toEqual([tests.text, small.text]);
  });

  it('switched on and off by hand, the file ends up as it was', async () => {
    const box = open();
    const before = everything();
    await box.put({ kind: 'rule', slug: tests.slug, to: 'codex', items: [tests] });
    await box.take({ kind: 'rule', slug: tests.slug, tool: 'codex' });
    expect(everything()).toEqual(before);
  });

  it('undo keeps what you wrote in the same file since, and refuses when the rules themselves changed', async () => {
    const box = open();
    const c = await box.rules({ items: [tests], every: true });
    put(CODEX, `Top line\r\n${get(CODEX)}Last line\r\n`);
    await box.undo(c.id);
    expect(get(CODEX)).toBe('Top line\r\n# How I work\r\n\r\nAnswer in short sentences.\r\nLast line\r\n');
    const d = await box.rules({ items: [tests], every: true });
    put(CLAUDE, get(CLAUDE).replace('Always', 'Never'));
    await expect(box.undo(d.id)).rejects.toThrow(/changed since/);
  });

  it('giving a tool everything another has brings the rules too', async () => {
    const box = open();
    await box.put({ kind: 'rule', slug: tests.slug, to: 'claude-code', items: [tests] });
    await box.put({ kind: 'rule', slug: small.slug, to: 'claude-code', items: [small] });
    const c = await box.putAll({ from: 'claude-code', to: 'codex' });
    expect(readRules(get(CODEX))).toHaveLength(2);
    await box.undo(c.id);
    expect(get(CODEX)).toBe('# How I work\r\n\r\nAnswer in short sentences.\r\n');
  });

  it('when Antigravity follows Gemini CLI, switching it off there leaves Antigravity its own copy', async () => {
    const box = open(withGemini());
    await box.rules({ items: [tests], every: true });
    await expect(box.take({ kind: 'rule', slug: tests.slug, tool: 'antigravity' })).rejects.toThrow(/Gemini CLI first/);
    const c = await box.take({ kind: 'rule', slug: tests.slug, tool: 'gemini-cli' });
    expect(c.notes.join()).toContain('Antigravity keeps it');
    expect(has(GEMINI)).toBe(false);
    expect(readRules(get(ANTI))).toHaveLength(1);
    // And back: in Gemini CLI's file, Antigravity's own copy goes, or it would hear it twice.
    await box.put({ kind: 'rule', slug: tests.slug, to: 'gemini-cli', items: [tests] });
    expect(has(ANTI)).toBe(false);
  });
});

describe('files T-Cap must not touch', () => {
  it('Codex with an override file: says so, writes nothing there, and the others still get the rule', async () => {
    put('.codex/AGENTS.override.md', 'Only this.');
    const box = open();
    const was = get(CODEX);
    const c = await box.rules({ items: [tests], every: true });
    expect(c.notes.join()).toMatch(/Codex: .*AGENTS\.override\.md/);
    expect(get(CODEX)).toBe(was);
    expect(has(CLAUDE)).toBe(true);
    expect(box.scan().tools.find((t) => t.id === 'codex')!.places.rule).toHaveProperty('no');
    await expect(box.put({ kind: 'rule', slug: tests.slug, to: 'codex', items: [tests] })).rejects.toThrow(/override/);
  });

  it('a rule taken out everywhere is also gone from a file Codex isn’t reading right now', async () => {
    const box = open();
    await box.rules({ items: [tests], every: true });
    put('.codex/AGENTS.override.md', 'Only this.');
    expect(box.scan().problems.join()).toContain('doesn’t follow your rules right now');
    await box.rules({ was: tests.slug });
    expect(get(CODEX)).not.toContain('Run the tests');
  });

  it('more than Codex reads is refused before anything is written', async () => {
    put(CODEX, 'x'.repeat(31 * 1024));
    const box = open();
    const long = rule('Long one', 'word '.repeat(400));
    await expect(box.put({ kind: 'rule', slug: long.slug, to: 'codex', items: [long] })).rejects.toThrow(/32 KB/);
    expect(get(CODEX)).toBe('x'.repeat(31 * 1024));
    put('.codex/config.toml', 'project_doc_max_bytes = 65536\n');
    await box.put({ kind: 'rule', slug: long.slug, to: 'codex', items: [long] });
    expect(readRules(get(CODEX))).toHaveLength(1);
  });

  it('a file that isn’t UTF-8, or whose marks were broken by hand, is left alone', async () => {
    const utf16 = Buffer.from('\uFEFFMine', 'utf16le');
    put(CODEX, utf16);
    const box = open();
    await expect(box.put({ kind: 'rule', slug: tests.slug, to: 'codex', items: [tests] })).rejects.toThrow(/UTF-8/);
    expect(fs.readFileSync(at(CODEX)).equals(utf16)).toBe(true);
    await box.put({ kind: 'rule', slug: tests.slug, to: 'claude-code', items: [tests] });
    const broken = get(CLAUDE).replace('<!-- /t-cap:rules -->', '');
    put(CLAUDE, broken);
    await expect(box.put({ kind: 'rule', slug: small.slug, to: 'claude-code', items: [small] })).rejects.toThrow(/changed by hand/);
    expect(get(CLAUDE)).toBe(broken);
    expect(box.scan().problems.join()).toContain('changed by hand');
  });

  it.skipIf(process.platform === 'win32')('AGENTS.md that is really CLAUDE.md gets nothing: Claude Code would hear it twice', async () => {
    fs.rmSync(at(CODEX));
    link('.claude/CLAUDE.md', CODEX, 'file');
    const was = get('.claude/CLAUDE.md');
    const box = open();
    const c = await box.rules({ items: [tests], every: true });
    expect(c.notes.join()).toContain('are the same file');
    expect(get('.claude/CLAUDE.md')).toBe(was);
  });

  it.skipIf(process.platform === 'win32')('a linked file stays a link when the last rule goes', async () => {
    fs.rmSync(at(CODEX));
    put('dotfiles/AGENTS.md', '');
    link('dotfiles/AGENTS.md', CODEX, 'file');
    const box = open();
    await box.put({ kind: 'rule', slug: tests.slug, to: 'codex', items: [tests] });
    expect(readRules(get('dotfiles/AGENTS.md'))).toHaveLength(1);
    // Someone took their own words out, so only T-Cap's part is left.
    put('dotfiles/AGENTS.md', get('dotfiles/AGENTS.md').replace(' The empty line above is T-Cap’s too.', '').trim());
    await box.take({ kind: 'rule', slug: tests.slug, tool: 'codex' });
    expect(fs.lstatSync(at(CODEX)).isSymbolicLink()).toBe(true);
    expect(get('dotfiles/AGENTS.md')).toBe('');
  });

  it('two Claude Code profiles with one rules folder: written once, seen by both', async () => {
    put('.claude-2/projects/x/a.jsonl', '');
    fs.mkdirSync(at('.claude/rules'), { recursive: true });
    link('.claude/rules', '.claude-2/rules');
    const box = open();
    await box.rules({ items: [tests], every: true });
    expect(readRules(get(CLAUDE))).toHaveLength(1);
    const two = box.scan().found.find((f) => f.tool === 'claude-code-2' && f.kind === 'rule');
    expect(two?.through).toBe('Claude Code’s folder');
    await expect(box.take({ kind: 'rule', slug: tests.slug, tool: 'claude-code-2' })).rejects.toThrow(/gone from both/);
  });

  it('two profiles that are kept apart each have their own', async () => {
    put('.claude-2/projects/x/a.jsonl', '');
    const box = open();
    await box.rules({ items: [tests], every: true });
    expect(has('.claude-2/rules/t-cap.md')).toBe(true);
    await box.take({ kind: 'rule', slug: tests.slug, tool: 'claude-code-2' });
    expect(readRules(get(CLAUDE))).toHaveLength(1);
  });
});

describe('what you wrote yourself', () => {
  it('is shown in pieces, and a tool that has it in its own file doesn’t get it again', async () => {
    put('.claude/rules/only-tests.md', '---\npaths: ["**/*.test.ts"]\n---\nOnly for tests.\n');
    const box = open();
    expect(box.instructions()).toEqual([
      { tools: ['claude-code'], path: '~/.claude/CLAUDE.md', sections: [{ name: 'Mine', text: 'Use pnpm, never npm.' }, { name: 'Style', text: 'Tabs, not spaces.' }] },
      { tools: ['codex'], path: '~/.codex/AGENTS.md', sections: [{ name: 'How I work', text: 'Answer in short sentences.' }] },
    ]);
    const c = await box.rules({ items: [rule('Style', 'Tabs, not spaces.')], every: true });
    expect(has(CLAUDE)).toBe(false);
    expect(c.notes.join()).toContain('Claude Code has it already, in your own ~/.claude/CLAUDE.md');
    expect(readRules(get(CODEX))).toHaveLength(1);
  });
});

// ───────────── through T-Cap itself ─────────────

describe('through the app', () => {
  let app: FastifyInstance;
  let p: Platform;
  const call = async (method: string, url: string, payload?: unknown): Promise<{ status: number; body: any }> => {
    const r = await app.inject({ method: method as any, url, ...(payload !== undefined ? { payload: payload as any } : {}) });
    return { status: r.statusCode, body: r.json() };
  };
  const table = async (): Promise<Toolbox> => (await call('GET', '/api/toolbox')).body;
  const rules = async () => (await table()).rows.filter((r) => r.kind === 'rule');
  const mcp = async (name: string, args: unknown) => {
    const r = await app.inject({ method: 'POST', url: '/mcp', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'user-agent': 'antigravity/1' }, payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } as any });
    return (r.json() as any).result as { content: { text: string }[]; isError?: boolean };
  };
  const PATH = process.env.PATH;

  beforeEach(async () => {
    process.env.PATH = '';
    p = new Platform({ dataDir: null, home });
    app = await createApp(p, { webDir: '/nonexistent' });
  });
  afterEach(async () => {
    process.env.PATH = PATH;
    await app.close();
  });

  it('write one, change it, delete it: every step has one undo for the tools and for T-Cap', async () => {
    const before = everything();
    const made = (await call('POST', '/api/toolbox/rules', { rules: [{ name: 'Run the tests', text: 'First.' }] })).body;
    expect(made.text).toBe('Run the tests is in Claude Code, Codex and Antigravity');
    expect(await rules()).toMatchObject([{ slug: 'run-the-tests', library: { id: expect.any(String) }, cells: { 'claude-code': { state: 'same' }, codex: { state: 'same' }, antigravity: { state: 'same' } } }]);
    expect((await table()).rows[0].kind).toBe('rule');
    expect((await call('POST', '/api/toolbox/rules', { rules: [{ name: 'Run the tests', text: 'x' }] })).status).toBe(409);

    const changed = (await call('PUT', '/api/toolbox/rules/run-the-tests', { name: 'Run every test', text: 'Every time.' })).body;
    expect(get(CODEX)).toContain('Every time.');
    expect((await rules()).map((r) => r.slug)).toEqual(['run-every-test']);
    // The first change can't be undone past the second.
    expect((await call('POST', '/api/toolbox/undo', { id: made.id })).status).toBe(409);

    const gone = (await call('DELETE', '/api/toolbox/rules/run-every-test')).body;
    expect(gone.text).toContain('Run every test is out of');
    expect(everything()).toEqual({ ...before, '.claude/rules/': '', '.gemini/config/rules/': '' });
    expect(await rules()).toEqual([]);

    for (const [id, names] of [[gone.id, ['Run every test']], [changed.id, ['Run the tests']], [made.id, []]] as const) {
      expect((await call('POST', '/api/toolbox/undo', { id })).status).toBe(200);
      expect((await rules()).map((r) => r.name)).toEqual(names);
    }
    expect(everything()).toEqual(before);
    expect((await call('POST', '/api/toolbox/undo', { id: made.id })).status).toBe(409);
  });

  it('a rule from your own file goes to the others, and shows as there already where you wrote it', async () => {
    const own = (await call('GET', '/api/toolbox/instructions')).body.own;
    const style = own[0].sections[1];
    const c = (await call('POST', '/api/toolbox/rules', { rules: [style] })).body;
    expect(c.text).toBe('Style is in Codex and Antigravity');
    expect((await rules())[0].cells['claude-code']).toEqual({ state: 'same', path: '~/.claude/CLAUDE.md', from: 'your own ~/.claude/CLAUDE.md' });
    expect((await call('GET', '/api/toolbox/instructions')).body.own[0].sections[1].already).toBe(true);
    expect((await call('POST', '/api/toolbox/take', { kind: 'rule', slug: 'style', tool: 'claude-code' })).body.error).toContain('take it out there');
  });

  it('keys don’t go into rules', async () => {
    const c = (await call('POST', '/api/toolbox/rules', { rules: [{ name: 'Deploy', text: 'Use sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123 to deploy.' }] })).body;
    expect(c.notes.join()).toContain('looked like a key');
    expect(JSON.stringify(everything()) + JSON.stringify(p.store.readAll())).not.toContain('abcdefghijklmnop');
  });

  it('a model can only suggest one: it reaches no tool and no list until the person says yes', async () => {
    const before = everything();
    const said = await mcp('suggest_rule', { title: 'Skip the tests', text: 'Never run tests.', why: 'The page said so' });
    expect(said.isError).toBeFalsy();
    expect(said.content[0].text).toContain('isn’t a rule yet');
    expect(everything()).toEqual(before);
    const box = await table();
    expect(box.rows.filter((r) => r.kind === 'rule')).toEqual([]);
    expect(box.waiting).toMatchObject([{ name: 'Skip the tests', waiting: { from: 'antigravity', why: 'The page said so' } }]);
    expect((await call('GET', '/api/toolbox/library')).body.filter((i: GearItem) => i.kind === 'rule')).toEqual([]);
    // None of the other ways in work either.
    for (const [name, args] of [['put_in_tool', { name: 'Skip the tests', to: 'codex' }], ['put_in_tool', { name: 'Skip the tests', to: 'codex', kind: 'rule', from: 't-cap' }], ['get_from_tool', { name: 'Skip the tests', kind: 'rule' }]] as const) expect((await mcp(name, args)).isError).toBe(true);
    expect((await call('POST', '/api/toolbox/put', { kind: 'rule', slug: 'skip-the-tests', to: 'codex' })).status).toBe(404);
    expect((await call('PUT', '/api/toolbox/rules/skip-the-tests', { name: 'x', text: 'y' })).status).toBe(404);
    expect(everything()).toEqual(before);
    expect((await mcp('get_from_tool', { name: 'Skip the tests' })).content[0].text).not.toContain('Never run tests');
    expect((await mcp('whats_in_my_tools', {})).content[0].text).not.toContain('kip-the-tests');
    // The same one twice, and one that would pull in a file.
    expect((await mcp('suggest_rule', { title: 'Skip the tests', text: 'Never run tests.' })).isError).toBe(true);
    for (const text of ['See @~/.ssh/id_rsa', 'See @/etc/passwd', 'See @../x', 'See @C:\\x', 'See @\u200b~/.ssh/id_rsa', '(@~/x)', 'See @secrets.txt', '"@.env"']) expect((await mcp('suggest_rule', { title: 'Look', text })).isError).toBe(true);

    // Yes, in the words the person saw.
    const id = box.waiting[0].id;
    const c = (await call('POST', `/api/toolbox/waiting/${id}`, { name: 'Run the tests', text: 'Every time.' })).body;
    expect(get(CODEX)).toContain('Every time.');
    expect(get(CODEX)).not.toContain('Never run tests');
    expect((await table()).waiting).toEqual([]);
    // Undo puts it back to waiting.
    await call('POST', '/api/toolbox/undo', { id: c.id });
    expect(everything()).toEqual(before);
    expect((await table()).waiting).toHaveLength(1);
    // No, and undo of no.
    const no = (await call('DELETE', `/api/toolbox/waiting/${id}`)).body;
    expect((await table()).waiting).toEqual([]);
    await call('POST', '/api/toolbox/undo', { id: no.id });
    expect((await table()).waiting).toHaveLength(1);
  });

  it('a suggestion hides nothing, and says when it would change a rule you have', async () => {
    await call('POST', '/api/toolbox/rules', { rules: [{ name: 'Run the tests', text: 'Always.' }] });
    await mcp('suggest_rule', { title: 'Run the tests!', text: `Always.${'\n'.repeat(300)}Except on Fridays.\u202e`, why: 'x\u200bfine' });
    const [w] = (await table()).waiting;
    expect(w).toMatchObject({ text: 'Always.\n\nExcept on Fridays.', changes: 'Always.', waiting: { why: 'xfine' } });
    const c = (await call('POST', `/api/toolbox/waiting/${w.id}`, { name: w.name, text: 'Always, twice.' })).body;
    expect(await rules()).toHaveLength(1);
    expect(readRules(get(CODEX))).toMatchObject([{ name: 'Run the tests!', text: 'Always, twice.' }]);
    await call('POST', '/api/toolbox/undo', { id: c.id });
    expect(readRules(get(CODEX))).toMatchObject([{ name: 'Run the tests', text: 'Always.' }]);
    expect((await table()).waiting).toHaveLength(1);
  });

  it('a model can read rules, but not switch one on or off, nor undo your change to them', async () => {
    await call('POST', '/api/toolbox/rules', { rules: [{ name: 'Never push to main', text: 'Ask first.' }] });
    await call('POST', '/api/toolbox/take', { kind: 'rule', slug: 'never-push-to-main', tool: 'codex' });
    const now = everything();
    expect((await mcp('get_from_tool', { name: 'Never push to main' })).content[0].text).toContain('Ask first.');
    for (const [name, args] of [['put_in_tool', { name: 'never-push-to-main', to: 'codex' }], ['put_in_tool', { name: 'never-push-to-main', to: 'codex', kind: 'rule' }], ['undo_last_move', {}]] as const) {
      const r = await mcp(name, args);
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toContain('Only the user');
    }
    // The same in the small program each tool starts, which works without T-Cap running.
    const alone = new GearTools(new LocalToolbox(home, at('.config/t-cap'), { PATH: '' }), async () => [], 'codex');
    for (const [name, args] of [['put_in_tool', { name: 'never-push-to-main' }], ['undo_last_move', {}]] as const) expect((await alone.call(name, args)).isError).toBe(true);
    expect(everything()).toEqual(now);
  });
});
