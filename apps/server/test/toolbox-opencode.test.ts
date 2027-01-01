import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GearItem } from '@t-cap/shared';
import { parseFrontmatter } from '../src/lib/frontmatter.js';
import { parseJsonc } from '../src/toolbox/jsonc.js';
import { readRules } from '../src/toolbox/rules.js';
import { LocalToolbox } from '../src/toolbox/toolbox.js';

/** A made-up home folder, with OpenCode set up the way people do: comments, and servers right under `mcp`. */
let home: string;
let box: LocalToolbox;
const OC = '.config/opencode';
const at = (...s: string[]) => path.join(home, ...s);
const put = (rel: string, text: string) => (fs.mkdirSync(path.dirname(at(rel)), { recursive: true }), fs.writeFileSync(at(rel), text));
const get = (rel: string) => fs.readFileSync(at(rel), 'utf8');
const has = (rel: string) => fs.existsSync(at(rel));
const conf = (rel = `${OC}/opencode.jsonc`) => parseJsonc(get(rel)) as any;
const open = (env: NodeJS.ProcessEnv = {}) => new LocalToolbox(home, at('t-cap'), { PATH: '', ...env });
const everything = () => {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(at(rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r === 't-cap') continue;
      if (e.isDirectory()) (out[`${r}/`] = ''), walk(r);
      else out[r] = get(r);
    }
  };
  walk('');
  return out;
};
const MINE = `{
  "$schema": "https://opencode.ai/config.json",
  // The one I use most
  "model": "anthropic/claude",
  "mcp": {
    "neon": {
      "type": "remote",
      "url": "https://mcp.neon.tech",
      "headers": { "Authorization": "Bearer top-secret-1" }, // work
      "enabled": true
    },
    "files": { "type": "local", "command": ["npx", "-y", "files-mcp"], "environment": { "FILES_KEY": "{env:FILES_KEY}" }, "enabled": false }
  }
}
`;
const NEWER = '{\n  "mcp": {\n    "timeout": { "catalog": 5000 },\n    "servers": {\n      "neon": { "type": "remote", "url": "https://mcp.neon.tech", "disabled": true }\n    }\n  }\n}\n';
const rule: GearItem = { kind: 'rule', slug: 'run-the-tests', name: 'Run the tests', description: '', text: 'Every time.' };

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-oc-')));
  put(`${OC}/opencode.jsonc`, MINE);
  put(`${OC}/skills/tidy/SKILL.md`, '---\nname: tidy\ndescription: Small commits\n---\n\nOne change, one commit.\n');
  put(`${OC}/agents/reviewer.md`, '---\ndescription: Finds bugs\nmode: subagent\nmodel: anthropic/claude\n---\n\nLook for bugs.\n');
  put(`${OC}/commands/explain.md`, '---\ndescription: Explain it\n---\n\nExplain $ARGUMENTS\n');
  put('.claude/skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Ship it\n---\n\nShip.\n');
  put('.claude/agents/planner.md', '---\nname: planner\ndescription: Plans first\n---\n\nPlan.\n');
  put('.claude.json', '{\n  "mcpServers": {\n    "docs": {\n      "type": "stdio",\n      "command": "npx",\n      "args": ["docs"],\n      "env": { "DOCS_KEY": "${DOCS_KEY}" }\n    }\n  }\n}\n');
  put('.agents/skills/notes/SKILL.md', '---\nname: notes\ndescription: Notes\n---\n\nWrite.\n');
  box = open();
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const inTool = (tool = 'opencode') => Object.fromEntries(box.scan().found.filter((f) => f.tool === tool).map((f) => [`${f.kind}:${f.slug}`, f.through ?? true]));

describe('OpenCode', () => {
  it('is a column with everything in it, also what it reads from other tools’ folders', () => {
    const s = box.scan();
    expect(s.tools.find((t) => t.id === 'opencode')).toMatchObject({ name: 'OpenCode', status: 'ready', places: { mcp: { path: `~/${OC}/opencode.jsonc` }, rule: { path: `~/${OC}/t-cap-rules.md` } } });
    expect(inTool()).toEqual({ 'skill:tidy': true, 'agent:reviewer': true, 'prompt:explain': true, 'mcp:neon': true, 'mcp:files': true, 'skill:deploy': 'Claude Code’s folder', 'skill:notes': 'the folder Codex uses' });
    expect(s.found.find((f) => f.slug === 'files')?.description).toBe('Switched off. npx -y files-mcp');
    expect(JSON.stringify(s) + JSON.stringify(box.read('mcp', 'neon', 'opencode'))).not.toContain('top-secret');
    expect(s.problems).toEqual([]);
    fs.rmSync(at(OC), { recursive: true });
    expect(open().scan().tools.find((t) => t.id === 'opencode')?.status).toBe('missing');
  });

  it('gets a tool server the way its file is written, comments stay, undo is exact', async () => {
    const c = await box.put({ kind: 'mcp', slug: 'docs', to: 'opencode' });
    expect(conf().mcp.docs).toEqual({ type: 'local', command: ['npx', 'docs'], enabled: true, environment: { DOCS_KEY: '{env:DOCS_KEY}' } });
    expect(get(`${OC}/opencode.jsonc`)).toContain('// The one I use most');
    expect(get(`${OC}/opencode.jsonc`)).toContain('// work');
    expect(c.notes.join()).toContain('DOCS_KEY');
    expect(inTool()['mcp:docs']).toBe(true);
    await box.undo(c.id);
    expect(get(`${OC}/opencode.jsonc`)).toBe(MINE);
  });

  it('the newer way of writing servers is read, and kept', async () => {
    put(`${OC}/opencode.jsonc`, NEWER);
    expect(box.scan().found.find((f) => f.tool === 'opencode' && f.slug === 'neon')?.description).toContain('Switched off');
    const c = await box.put({ kind: 'mcp', slug: 'docs', to: 'opencode' });
    expect(conf().mcp).toEqual({ timeout: { catalog: 5000 }, servers: { neon: { type: 'remote', url: 'https://mcp.neon.tech', disabled: true }, docs: { type: 'local', command: ['npx', 'docs'], environment: { DOCS_KEY: '{env:DOCS_KEY}' } } } });
    await box.undo(c.id);
    expect(get(`${OC}/opencode.jsonc`)).toBe(NEWER);
  });

  it('a file with both ways of writing: each server is changed where it stands', async () => {
    put(`${OC}/opencode.jsonc`, '{\n  "mcp": {\n    "old": { "type": "remote", "url": "https://old" },\n    "servers": { "new": { "type": "remote", "url": "https://new" } }\n  }\n}\n');
    await box.take({ kind: 'mcp', slug: 'old', tool: 'opencode' });
    expect(conf().mcp).toEqual({ servers: { new: { type: 'remote', url: 'https://new' } } });
    await box.take({ kind: 'mcp', slug: 'new', tool: 'opencode' });
    expect(conf().mcp).toEqual({ servers: {} });
  });

  it('with a .json and a .jsonc it sees both, and takes a server out of the one it is in', async () => {
    const other = '{"mcp": {"only-here": {"type": "remote", "url": "https://x", "enabled": true}}}';
    put(`${OC}/opencode.json`, other);
    box = open();
    expect(inTool()).toMatchObject({ 'mcp:only-here': true, 'mcp:neon': true });
    const c = await box.take({ kind: 'mcp', slug: 'only-here', tool: 'opencode' });
    expect(conf(`${OC}/opencode.json`)).toEqual({ mcp: {} });
    expect(get(`${OC}/opencode.jsonc`)).toBe(MINE);
    await box.undo(c.id);
    expect(get(`${OC}/opencode.json`)).toBe(other);
  });

  it('gives its things to the others, in their words', async () => {
    await box.put({ kind: 'mcp', slug: 'files', from: 'opencode', to: 'claude-code' });
    expect(JSON.parse(get('.claude.json')).mcpServers.files).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'files-mcp'], env: { FILES_KEY: '${FILES_KEY}' } });
    await box.put({ kind: 'agent', slug: 'reviewer', to: 'claude-code' });
    expect(parseFrontmatter(get('.claude/agents/reviewer.md'))).toMatchObject({ data: { name: 'reviewer', description: 'Finds bugs' }, body: expect.stringContaining('Look for bugs.') });
    await box.put({ kind: 'prompt', slug: 'explain', to: 'claude-code' });
    expect(get('.claude/commands/explain.md')).toContain('Explain $ARGUMENTS');
  });

  it('gets agents that you can pick and that other agents can call', async () => {
    await box.put({ kind: 'agent', slug: 'planner', to: 'opencode' });
    expect(parseFrontmatter(get(`${OC}/agents/planner.md`)).data).toEqual({ description: 'Plans first', mode: 'all' });
    expect((await box.put({ kind: 'agent', slug: 'planner', to: 'opencode' })).paths).toEqual([]);
  });

  it('a key it takes from a file stays: no other tool could read it', async () => {
    put(`${OC}/opencode.jsonc`, '{"mcp": {"x": {"type": "remote", "url": "https://x", "headers": {"Authorization": "Bearer {file:~/.key}"}}}}');
    await expect(box.put({ kind: 'mcp', slug: 'x', to: 'claude-code' })).rejects.toThrow(/only OpenCode knows/);
  });

  it('a server that stands there twice goes from both places, and one undo brings both back', async () => {
    const jsonc = '{\n  "mcp": {\n    "x": { "type": "remote", "url": "https://a" }, // old\n    "servers": { "x": { "type": "remote", "url": "https://b" } }\n  }\n}\n';
    const json = '{"mcp":{"x":{"type":"remote","url":"https://c"}}}';
    put(`${OC}/opencode.jsonc`, jsonc);
    put(`${OC}/opencode.json`, json);
    box = open();
    const c = await box.take({ kind: 'mcp', slug: 'x', tool: 'opencode' });
    expect(inTool()).not.toHaveProperty('mcp:x');
    expect(conf().mcp).toEqual({ servers: {} });
    await box.undo(c.id);
    expect(get(`${OC}/opencode.jsonc`)).toBe(jsonc);
    expect(get(`${OC}/opencode.json`)).toBe(json);
  });

  it('a key named by its variable is named in each tool’s own way', async () => {
    put('.cursor/mcp.json', '{"mcpServers": {"api": {"url": "https://api", "headers": {"Authorization": "Bearer ${env:API_KEY}", "X-Team": "${env:TEAM}"}}}}');
    put('.codex/config.toml', '');
    box = open();
    await box.put({ kind: 'mcp', slug: 'api', from: 'cursor', to: 'opencode' });
    expect(conf().mcp.api).toEqual({ type: 'remote', url: 'https://api', enabled: true, headers: { Authorization: 'Bearer {env:API_KEY}', 'X-Team': '{env:TEAM}' } });
    await box.put({ kind: 'mcp', slug: 'api', from: 'opencode', to: 'claude-code' });
    expect(JSON.parse(get('.claude.json')).mcpServers.api.headers).toEqual({ Authorization: 'Bearer ${API_KEY}', 'X-Team': '${TEAM}' });
    await box.put({ kind: 'mcp', slug: 'api', from: 'claude-code', to: 'codex' });
    await box.put({ kind: 'mcp', slug: 'docs', from: 'claude-code', to: 'codex' });
    expect(parseToml(get('.codex/config.toml'))).toEqual({
      mcp_servers: { api: { url: 'https://api', bearer_token_env_var: 'API_KEY', env_http_headers: { 'X-Team': 'TEAM' } }, docs: { command: 'npx', args: ['docs'], env_vars: ['DOCS_KEY'] } },
    });
    // The same everywhere, and back again.
    expect(new Set(box.scan().found.filter((f) => f.slug === 'api').map((f) => f.print)).size).toBe(1);
    await box.take({ kind: 'mcp', slug: 'api', tool: 'cursor' });
    await box.put({ kind: 'mcp', slug: 'api', from: 'codex', to: 'cursor' });
    expect(JSON.parse(get('.cursor/mcp.json')).mcpServers.api.headers).toEqual({ Authorization: 'Bearer ${env:API_KEY}', 'X-Team': '${env:TEAM}' });
  });

  it('T-Cap connects itself, and one that is switched off isn’t called connected', async () => {
    const c = await box.connect('opencode', { command: '/node', args: ['/t.mjs', 'mcp', '--client', 'opencode'] });
    expect(conf().mcp['t-cap']).toEqual({ type: 'local', command: ['/node', '/t.mjs', 'mcp', '--client', 'opencode'], enabled: true });
    expect(box.scan().connected.opencode).toBeTruthy();
    put(`${OC}/opencode.jsonc`, get(`${OC}/opencode.jsonc`).replace(/("opencode"\s*\],\s*"enabled": )true/, '$1false'));
    expect(box.scan().connected.opencode).toBeUndefined();
    await expect(box.undo(c.id)).rejects.toThrow(/changed since/);
  });

  it('on a computer where only the command is there, the file is made, and undo takes it and its folder away', async () => {
    fs.rmSync(at(OC), { recursive: true });
    fs.rmSync(at('.config'), { recursive: true });
    put(process.platform === 'win32' ? 'bin/opencode.cmd' : 'bin/opencode', '');
    box = open({ PATH: at('bin') });
    const before = everything();
    const a = await box.put({ kind: 'mcp', slug: 'docs', to: 'opencode' });
    const b = await box.rules({ items: [rule], every: true });
    expect(conf(`${OC}/opencode.json`)).toMatchObject({ mcp: { docs: { type: 'local' } }, instructions: [`~/${OC}/t-cap-rules.md`] });
    await box.undo(b.id);
    await box.undo(a.id);
    expect(everything()).toEqual(before);
  });

  it('XDG_CONFIG_HOME in the home folder moves all of it', () => {
    put('conf/opencode/skills/there/SKILL.md', '---\nname: there\ndescription: x\n---\n\nx\n');
    box = open({ XDG_CONFIG_HOME: at('conf') });
    expect(inTool()).toMatchObject({ 'skill:there': true });
    expect(inTool()).not.toHaveProperty('skill:tidy');
    box = open({ XDG_CONFIG_HOME: path.join(os.tmpdir(), 'elsewhere') });
    expect(inTool()).toMatchObject({ 'skill:tidy': true });
  });
});

describe('rules in OpenCode', () => {
  const FILE = `${OC}/t-cap-rules.md`;
  it('get a file of their own that its settings list, never an AGENTS.md, and undo is exact', async () => {
    const before = everything();
    const c = await box.rules({ items: [rule], every: true });
    expect(readRules(get(FILE))).toHaveLength(1);
    expect(conf().instructions).toEqual([`~/${FILE}`]);
    expect(has(`${OC}/AGENTS.md`)).toBe(false);
    expect(get(`${OC}/opencode.jsonc`).startsWith(MINE.slice(0, 120))).toBe(true);
    expect(inTool()['rule:run-the-tests']).toBe(true);
    const now = everything();
    expect((await box.rules({ items: [rule], every: true })).paths).toEqual([]);
    expect(everything()).toEqual(now);
    await box.undo(c.id);
    expect(everything()).toEqual(before);
  });

  it('join the list that is there, and leave it as it was when the last one goes', async () => {
    const mine = MINE.replace('  "model"', '  "instructions": [\n    "docs/*.md" // ours\n  ],\n  "model"');
    put(`${OC}/opencode.jsonc`, mine);
    await box.put({ kind: 'rule', slug: rule.slug, to: 'opencode', items: [rule] });
    expect(conf().instructions).toEqual(['docs/*.md', `~/${FILE}`]);
    await box.take({ kind: 'rule', slug: rule.slug, tool: 'opencode' });
    expect(get(`${OC}/opencode.jsonc`)).toBe(mine);
    expect(has(FILE)).toBe(false);
  });

  it('undo after you changed the settings yourself takes out one line, and your change stays', async () => {
    const c = await box.rules({ items: [rule], every: true });
    put(`${OC}/opencode.jsonc`, get(`${OC}/opencode.jsonc`).replace('anthropic/claude', 'openai/gpt'));
    await box.undo(c.id);
    expect(get(`${OC}/opencode.jsonc`)).toBe(MINE.replace('anthropic/claude', 'openai/gpt'));
  });

  it('a list someone took T-Cap’s file out of is said out loud, not shown as there, and put right by switching on', async () => {
    await box.rules({ items: [rule], every: true });
    put(`${OC}/opencode.jsonc`, MINE);
    expect(box.scan().problems.join()).toContain('OpenCode doesn’t follow your rules right now');
    expect(inTool()).not.toHaveProperty('rule:run-the-tests');
    await box.put({ kind: 'rule', slug: rule.slug, to: 'opencode', items: [rule] });
    expect(inTool()['rule:run-the-tests']).toBe(true);
    expect(box.scan().problems).toEqual([]);
  });

  it('settings with a mistake in them are not touched; the others still get the rule', async () => {
    const broken = MINE.replace('"mcp": {', '"mcp": ');
    put(`${OC}/opencode.jsonc`, broken);
    const c = await box.rules({ items: [rule], every: true });
    expect(c.notes.join()).toMatch(/OpenCode: .*opencode\.jsonc.*line/);
    expect(get(`${OC}/opencode.jsonc`)).toBe(broken);
    expect(has(FILE)).toBe(false);
    expect(readRules(get('.claude/rules/t-cap.md'))).toHaveLength(1);
  });

  it('settings that break later are said once, with where', async () => {
    await box.rules({ items: [rule], every: true });
    put(`${OC}/opencode.jsonc`, get(`${OC}/opencode.jsonc`).replace('"mcp": {', '"mcp": '));
    const said = box.scan().problems.filter((p) => /opencode/i.test(p));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/line \d/);
    expect(inTool()).toMatchObject({ 'skill:tidy': true });
    await expect(box.take({ kind: 'rule', slug: rule.slug, tool: 'opencode' })).rejects.toThrow();
    expect(readRules(get(FILE))).toHaveLength(1);
  });

  it('a list in the other settings file counts too', async () => {
    const other = `{"instructions": ["~/${FILE}"]}`;
    put(`${OC}/opencode.json`, other);
    put(`${OC}/opencode.jsonc`, MINE.replace('  "model"', '  "instructions": ["a.md"],\n  "model"'));
    box = open();
    const c = await box.put({ kind: 'rule', slug: rule.slug, to: 'opencode', items: [rule] });
    expect(conf().instructions).toEqual(['a.md']);
    expect(inTool()['rule:run-the-tests']).toBe(true);
    await box.take({ kind: 'rule', slug: rule.slug, tool: 'opencode' });
    expect(conf(`${OC}/opencode.json`)).toEqual({});
    expect(c.notes).toEqual([]);
  });
});
