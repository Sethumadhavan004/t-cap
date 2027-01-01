import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import { editTomlServer, slugOf, withoutSecrets } from '../src/toolbox/formats.js';
import { LocalToolbox, missingFrom } from '../src/toolbox/toolbox.js';

/** A made-up home folder with four tools in it. Nothing here touches the real one. */
let home: string;
let box: LocalToolbox;
const p = (...s: string[]) => path.join(home, ...s);
const put = (rel: string, text: string) => (fs.mkdirSync(path.dirname(p(rel)), { recursive: true }), fs.writeFileSync(p(rel), text));
const get = (rel: string) => fs.readFileSync(p(rel), 'utf8');
const has = (rel: string) => fs.existsSync(p(rel));
const skill = (name: string, body: string, more = '') => `---\nname: ${name}\ndescription: ${name} things\n${more}---\n\n${body}\n`;
const link = (target: string, at: string) => (fs.mkdirSync(path.dirname(p(at)), { recursive: true }), fs.symlinkSync(p(target), p(at), 'junction'));
/** Every file under the home folder and what is in it, without T-Cap's own folder. */
const everything = () => {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(p(rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r === '.config') continue;
      if (e.isSymbolicLink()) out[r] = `link to ${path.relative(home, fs.realpathSync(p(r))).replace(/\\/g, '/')}`;
      else if (e.isDirectory()) walk(r);
      else out[r] = get(r);
    }
  };
  walk('');
  return out;
};
const cell = (tool: string, key: string) => box.scan().found.find((f) => f.tool === tool && `${f.kind}:${f.slug}` === key);

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-home-')));
  put('.claude/skills/code-review/SKILL.md', skill('code-review', 'Look for bugs first.', 'allowed-tools: Read\n'));
  put('.claude/skills/code-review/references/checklist.md', '# Checklist\n');
  put('.claude/agents/fixer.md', '---\nname: fixer\ndescription: Fixes bugs\ntools: Bash, Read\nmodel: sonnet\n---\n\nYou fix bugs.\n');
  put('.claude/commands/standup.md', '---\ndescription: Daily note\n---\n\nWrite my standup: $ARGUMENTS\n');
  put('.claude.json', JSON.stringify({ numStartups: 4, mcpServers: { neon: { type: 'http', url: 'https://mcp.neon.tech', headers: { Authorization: 'Bearer top-secret-1' } }, files: { type: 'stdio', command: 'npx', args: ['-y', 'files-mcp'], env: { FILES_KEY: 'top-secret-2' } } } }, null, 2));
  put('.codex/config.toml', '# my settings\nmodel = "gpt"\n\n[mcp_servers.repl]\ncommand = "node" # keep\n\n[mcp_servers.repl.env]\nA = "1"\n\n[tui]\ntheme = "dark"\n');
  put('.gemini/config/mcp_config.json', '{\n  "mcpServers": {}\n}\n');
  box = new LocalToolbox(home, p('.config/t-cap'), { PATH: '' });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('reading what each tool has', () => {
  it('finds the tools, and what is in them, without giving away keys', () => {
    const s = box.scan();
    expect(s.tools.filter((t) => t.status === 'ready').map((t) => t.id)).toEqual(['claude-code', 'codex', 'antigravity']);
    expect(s.found.filter((f) => f.tool === 'claude-code').map((f) => `${f.kind}:${f.slug}`).sort()).toEqual(['agent:fixer', 'mcp:files', 'mcp:neon', 'prompt:standup', 'skill:code-review']);
    expect(cell('codex', 'mcp:repl')).toMatchObject({ path: '~/.codex/config.toml' });
    expect(JSON.stringify(s)).not.toContain('top-secret');
    expect(JSON.stringify(box.read('mcp', 'neon', 'claude-code'))).not.toContain('top-secret');
  });

  it('says what is broken without a word of what is in the file: it can be a key', () => {
    const dir = p('.claude/plugins/cache/m/kit/1.0');
    put('.claude/plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins: { 'kit@m': [{ scope: 'user', installPath: dir }] } }));
    put('.claude/settings.json', JSON.stringify({ enabledPlugins: { 'kit@m': true } }));
    for (const [file, text] of [
      ['.claude/plugins/cache/m/kit/1.0/.mcp.json', '{"KEY": sk-secret-1}'],
      ['.claude.json', '{"KEY": sk-secret-1}'],
      ['.codex/config.toml', 'KEY = sk-secret-1'],
      ['.gemini/config/mcp_config.json', '{"KEY": sk-secret-1}'],
    ]) put(file, text);
    const s = box.scan();
    expect(s.problems).toHaveLength(4);
    expect(JSON.stringify(s)).not.toContain('sk-secret');
  });

  it('says what is broken, and still shows the rest', () => {
    put('.gemini/config/mcp_config.json', '{ not json');
    const s = box.scan();
    expect(s.problems.join()).toContain('~/.gemini/config/mcp_config.json');
    expect(s.found.length).toBeGreaterThan(4);
  });

  it('two Claude Code profiles are two places', () => {
    put('.claude-2/projects/x/a.jsonl', '');
    put('.claude-2/skills/only-here/SKILL.md', skill('only-here', 'x'));
    box = new LocalToolbox(home, p('.config/t-cap'), { PATH: '' });
    expect(box.scan().tools.filter((t) => t.name === 'Claude Code').map((t) => [t.id, t.profile])).toEqual([['claude-code', '~/.claude'], ['claude-code-2', '~/.claude-2']]);
    expect(cell('claude-code', 'skill:only-here')).toBeUndefined();
    expect(cell('claude-code-2', 'skill:only-here')).toBeDefined();
  });

  it('what a plugin brings can be copied but not taken out, and proprietary skills stay', async () => {
    const dir = p('.claude/plugins/cache/m/kit/1.0');
    put('.claude/plugins/cache/m/kit/1.0/skills/design/SKILL.md', skill('design', 'Be bold.'));
    put('.claude/plugins/cache/m/off/1.0/skills/hidden/SKILL.md', skill('hidden', 'x'));
    put('.claude/plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins: { 'kit@m': [{ scope: 'user', installPath: dir }], 'off@m': [{ scope: 'user', installPath: p('.claude/plugins/cache/m/off/1.0') }] } }));
    put('.claude/settings.json', JSON.stringify({ enabledPlugins: { 'kit@m': true, 'off@m': false } }));
    put('.claude/skills/synced/acct/pdf/SKILL.md', skill('pdf', 'x', 'license: Proprietary. See LICENSE.txt\n'));
    expect(cell('claude-code', 'skill:design')).toMatchObject({ from: 'the kit plugin' });
    expect(cell('claude-code', 'skill:hidden')).toBeUndefined();
    await expect(box.take({ kind: 'skill', slug: 'design', tool: 'claude-code' })).rejects.toThrow(/comes with the kit plugin/);
    await box.put({ kind: 'skill', slug: 'design', to: 'antigravity' });
    expect(get('.gemini/config/skills/design/SKILL.md')).toContain('Be bold.');
    await expect(box.put({ kind: 'skill', slug: 'pdf', to: 'antigravity' })).rejects.toThrow(/licence keeps it/);
  });
});

describe('moving things', () => {
  it('a skill goes across word for word, with its files, and undo leaves no trace', async () => {
    const before = everything();
    const c = await box.put({ kind: 'skill', slug: 'code-review', from: 'claude-code', to: 'antigravity' });
    expect(c.text).toBe('code-review is in Antigravity');
    expect(get('.gemini/config/skills/code-review/SKILL.md')).toBe(get('.claude/skills/code-review/SKILL.md'));
    expect(get('.gemini/config/skills/code-review/references/checklist.md')).toBe('# Checklist\n');
    expect(cell('antigravity', 'skill:code-review')).toMatchObject({ print: cell('claude-code', 'skill:code-review')!.print, byTcap: true });
    await box.undo(c.id);
    expect(everything()).toEqual(before);
    await expect(box.undo(c.id)).rejects.toThrow(/undone already/);
  });

  it('Codex and Antigravity read one skills folder, and it says so', async () => {
    const c = await box.put({ kind: 'skill', slug: 'code-review', to: 'codex' });
    expect(has('.agents/skills/code-review/SKILL.md')).toBe(true);
    expect(c.notes.join()).toContain('Antigravity reads the same folder');
    expect(cell('antigravity', 'skill:code-review')).toMatchObject({ through: 'the folder Codex uses' });
    await expect(box.take({ kind: 'skill', slug: 'code-review', tool: 'antigravity' })).rejects.toThrow(/gone from both/);
  });

  it('agents change format on the way, and come back the same', async () => {
    const c = await box.put({ kind: 'agent', slug: 'fixer', to: 'codex' });
    expect(parseToml(get('.codex/agents/fixer.toml'))).toEqual({ name: 'fixer', description: 'Fixes bugs', developer_instructions: 'You fix bugs.' });
    expect(c.notes.join()).toContain('tools, model');
    expect(cell('codex', 'agent:fixer')!.print).toBe(cell('claude-code', 'agent:fixer')!.print);
    await box.put({ kind: 'agent', slug: 'fixer', from: 'codex', to: 'antigravity' });
    expect(cell('antigravity', 'agent:fixer')!.print).toBe(cell('claude-code', 'agent:fixer')!.print);
  });

  it('a prompt becomes a skill where a tool has no prompts, and is still a prompt to T-Cap', async () => {
    await box.put({ kind: 'prompt', slug: 'standup', to: 'antigravity' });
    expect(get('.gemini/config/skills/standup/SKILL.md')).toContain('what the user gives you');
    expect(cell('antigravity', 'prompt:standup')!.print).toBe(cell('claude-code', 'prompt:standup')!.print);
    expect(cell('antigravity', 'skill:standup')).toBeUndefined();
  });

  it('a different one with the same name is never replaced unasked, and undo brings it back', async () => {
    put('.gemini/config/skills/code-review/SKILL.md', skill('code-review', 'My own way.'));
    put('.gemini/config/skills/code-review/notes.txt', 'mine');
    const before = everything();
    await expect(box.put({ kind: 'skill', slug: 'code-review', to: 'antigravity' })).rejects.toMatchObject({ status: 409, conflict: { tool: 'antigravity' } });
    expect(everything()).toEqual(before);
    const c = await box.put({ kind: 'skill', slug: 'code-review', from: 'claude-code', to: 'antigravity', replace: true });
    expect(has('.gemini/config/skills/code-review/notes.txt')).toBe(false);
    await box.undo(c.id);
    expect(everything()).toEqual(before);
  });

  it('taking out keeps a copy for undo, and refuses when it has changed since', async () => {
    const before = everything();
    const c = await box.take({ kind: 'skill', slug: 'code-review', tool: 'claude-code' });
    expect(has('.claude/skills/code-review')).toBe(false);
    await box.undo(c.id);
    expect(everything()).toEqual(before);
    const d = await box.put({ kind: 'skill', slug: 'code-review', to: 'antigravity' });
    put('.gemini/config/skills/code-review/SKILL.md', 'edited by hand');
    await expect(box.undo(d.id)).rejects.toThrow(/has changed since/);
    expect(get('.gemini/config/skills/code-review/SKILL.md')).toBe('edited by hand');
  });

  it('links between tools are cut, never followed', async () => {
    put('.agents/skills/neon/SKILL.md', skill('neon', 'Branch first.'));
    link('.agents/skills/neon', '.gemini/config/skills/neon');
    const before = everything();
    const a = await box.take({ kind: 'skill', slug: 'neon', tool: 'antigravity' });
    expect(has('.agents/skills/neon/SKILL.md')).toBe(true);
    await box.undo(a.id);
    expect(everything()).toEqual(before);
    // Taking the original out leaves the tool that linked to it with a copy of its own.
    const b = await box.take({ kind: 'skill', slug: 'neon', tool: 'codex' });
    expect(b.notes.join()).toContain('Antigravity keeps its own copy');
    expect(has('.agents/skills/neon')).toBe(false);
    expect(get('.gemini/config/skills/neon/SKILL.md')).toContain('Branch first.');
    await box.undo(b.id);
    expect(everything()).toEqual(before);
  });

  it('everything at once skips what is there, and is one undo', async () => {
    put('.gemini/config/skills/code-review/SKILL.md', skill('code-review', 'My own way.'));
    const before = everything();
    expect(missingFrom(box.scan().found, 'claude-code', 'antigravity', false)).toHaveLength(4);
    const c = await box.putAll({ from: 'claude-code', to: 'antigravity' });
    expect(c.text).toBe('4 things from Claude Code are in Antigravity');
    expect(get('.gemini/config/skills/code-review/SKILL.md')).toContain('My own way.');
    await expect(box.putAll({ from: 'claude-code', to: 'antigravity' })).rejects.toThrow(/already has everything/);
    await box.undo(c.id);
    expect(everything()).toEqual({ ...before, '.gemini/config/mcp_config.json': get('.gemini/config/mcp_config.json') });
  });
});

describe('tool servers', () => {
  it('go across with their keys, in each tool’s own words, and the rest of the file is untouched', async () => {
    await box.put({ kind: 'mcp', slug: 'neon', to: 'antigravity' });
    expect(JSON.parse(get('.gemini/config/mcp_config.json')).mcpServers.neon).toEqual({ serverUrl: 'https://mcp.neon.tech', headers: { Authorization: 'Bearer top-secret-1' } });
    const c = await box.put({ kind: 'mcp', slug: 'files', to: 'codex' });
    const toml = get('.codex/config.toml');
    expect(parseToml(toml)).toMatchObject({ model: 'gpt', tui: { theme: 'dark' }, mcp_servers: { repl: { command: 'node', env: { A: '1' } }, files: { command: 'npx', args: ['-y', 'files-mcp'], env: { FILES_KEY: 'top-secret-2' } } } });
    expect(toml).toContain('# my settings');
    expect(toml).toContain('command = "node" # keep');
    expect(c.notes.join()).toContain('FILES_KEY');
    expect(JSON.stringify(c)).not.toContain('top-secret');
    await box.undo(c.id);
    expect((parseToml(get('.codex/config.toml')) as any).mcp_servers.files).toBeUndefined();
    await box.put({ kind: 'mcp', slug: 'repl', to: 'claude-code' });
    expect(JSON.parse(get('.claude.json'))).toMatchObject({ numStartups: 4, mcpServers: { repl: { type: 'stdio', command: 'node', env: { A: '1' } }, neon: { type: 'http' } } });
  });

  it('T-Cap itself plugs in and out, and is not a row', async () => {
    await box.connect('antigravity', { command: 'node', args: ['x.mjs', 'mcp'] });
    const s = box.scan();
    expect(s.connected.antigravity).toBeDefined();
    expect(s.found.some((f) => f.slug === 't-cap')).toBe(false);
    await box.connect('antigravity', null);
    expect(box.scan().connected.antigravity).toBeUndefined();
  });

  it('a config file it can’t read is left alone; comments in one it can read stay', async () => {
    const broken = '{ // comment\n "mcpServers": {} "x": 1 }';
    put('.gemini/config/mcp_config.json', broken);
    await expect(box.put({ kind: 'mcp', slug: 'neon', to: 'antigravity' })).rejects.toThrow(/left ~\/\.gemini\/config\/mcp_config\.json alone, because it can’t read it.*line 2/);
    expect(get('.gemini/config/mcp_config.json')).toBe(broken);
    const fine = '{ // comment\n "mcpServers": {}, "x": 1 }';
    put('.gemini/config/mcp_config.json', fine);
    const c = await box.put({ kind: 'mcp', slug: 'neon', to: 'antigravity' });
    expect(get('.gemini/config/mcp_config.json')).toContain('// comment');
    await box.undo(c.id);
    expect(get('.gemini/config/mcp_config.json')).toBe(fine);
  });

  // A made-up claude command, that can take a server out but not put one in.
  it.skipIf(process.platform === 'win32')('undo brings the old entry back, also when Claude Code’s own command did half of the change', async () => {
    const js = `const fs=require('fs'),p=require('path').join(process.env.HOME,'.claude.json');const o=JSON.parse(fs.readFileSync(p));if(process.argv[3]!=='remove')process.exit(1);delete o.mcpServers[process.argv.at(-1)];fs.writeFileSync(p,JSON.stringify(o));`;
    put('bin/claude.js', js);
    put('bin/claude', `#!/bin/sh\nexec "${process.execPath}" "${path.join(home, 'bin/claude.js')}" "$@"\n`);
    fs.chmodSync(path.join(home, 'bin/claude'), 0o755);
    const old = { type: 'http', url: 'https://old' };
    put('.claude.json', JSON.stringify({ mcpServers: { neon: old }, other: 1 }));
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: { neon: { url: 'https://new' } } }));
    const b = new LocalToolbox(home, path.join(home, 't-cap'), { PATH: path.join(home, 'bin') });
    const c = await b.put({ kind: 'mcp', slug: 'neon', from: 'cursor', to: 'claude-code', replace: true });
    expect(JSON.parse(get('.claude.json')).mcpServers.neon.url).toBe('https://new');
    await b.undo(c.id);
    expect(JSON.parse(get('.claude.json'))).toEqual({ mcpServers: { neon: old }, other: 1 });
  });

  // The same, and then the file can't be written, for a moment or for good.
  it.skipIf(process.platform === 'win32').each([true, false])('an entry that is out already comes back when the new one can’t go in (file free again: %s)', async (free) => {
    const js = `const fs=require('fs'),h=process.env.HOME,p=h+'/.claude.json',n=h+'/tried';if(process.argv[3]==='remove'){const o=JSON.parse(fs.readFileSync(p));delete o.mcpServers[process.argv.at(-1)];fs.writeFileSync(p,JSON.stringify(o));process.exit(0)}fs.chmodSync(p,fs.existsSync(n)&&${free}?0o644:0o444);fs.writeFileSync(n,'');process.exit(1)`;
    put('bin/claude.js', js);
    put('bin/claude', `#!/bin/sh\nexec "${process.execPath}" "${p('bin/claude.js')}" "$@"\n`);
    fs.chmodSync(p('bin/claude'), 0o755);
    const was = { mcpServers: { neon: { type: 'http', url: 'https://old', headers: { Authorization: 'Bearer mine' } } }, other: 1 };
    put('.claude.json', JSON.stringify(was));
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: { neon: { url: 'https://new' } } }));
    const b = new LocalToolbox(home, p('t-cap'), { PATH: p('bin') });
    const said = await b.put({ kind: 'mcp', slug: 'neon', from: 'cursor', to: 'claude-code', replace: true }).then(() => '', (e: Error) => e.message);
    if (free) {
      expect(said).toMatch(/Nothing was changed\.$/);
      expect(JSON.parse(get('.claude.json'))).toEqual(was);
    } else {
      // Then it says so, and where to find it.
      const kept = /couldn’t put neon back in ~\/\.claude\.json\. It is in ~\/(t-cap\/moves\/kept-\w+\.txt), as it was\.$/.exec(said)![1];
      expect(JSON.parse(get(kept))).toEqual({ neon: was.mcpServers.neon });
      expect(fs.statSync(p(kept)).mode & 0o077).toBe(0);
    }
  });

  it.skipIf(process.platform === 'win32')('an undo that can’t be done leaves the entry that is there now', async () => {
    const js = `const fs=require('fs'),h=process.env.HOME,p=h+'/.claude.json';if(process.argv[3]==='remove'){const o=JSON.parse(fs.readFileSync(p));delete o.mcpServers[process.argv.at(-1)];fs.writeFileSync(p,JSON.stringify(o));process.exit(0)}const n=h+'/tries';fs.appendFileSync(n,'x');fs.chmodSync(p,fs.readFileSync(n,'utf8').length===2?0o444:0o644);process.exit(1)`;
    put('bin/claude.js', js);
    put('bin/claude', `#!/bin/sh\nexec "${process.execPath}" "${p('bin/claude.js')}" "$@"\n`);
    fs.chmodSync(p('bin/claude'), 0o755);
    put('.claude.json', JSON.stringify({ mcpServers: { neon: { type: 'http', url: 'https://old' } } }));
    put('.cursor/mcp.json', JSON.stringify({ mcpServers: { neon: { url: 'https://new' } } }));
    const b = new LocalToolbox(home, p('t-cap'), { PATH: p('bin') });
    const c = await b.put({ kind: 'mcp', slug: 'neon', from: 'cursor', to: 'claude-code', replace: true });
    const url = () => JSON.parse(get('.claude.json')).mcpServers.neon?.url;
    expect(url()).toBe('https://new');
    await expect(b.undo(c.id)).rejects.toThrow(/Nothing was changed/);
    expect(url()).toBe('https://new');
    await b.undo(c.id); // and once the file is free, it can
    expect(url()).toBe('https://old');
  });

  it('cuts one table out of a TOML file and proves nothing else changed', () => {
    const t = '[a]\nx = 1\n\n[mcp_servers."my server"]\ncommand = "a"\n[mcp_servers."my server".env]\nK = "v"\n\n[b]\ny = """\n[not a header]\n"""\n';
    const out = editTomlServer(t, 'my server', null);
    expect(parseToml(out)).toEqual({ a: { x: 1 }, b: { y: '[not a header]\n' } });
    expect(() => editTomlServer('mcp_servers = { one = { command = "a" } }\n', 'two', { command: 'b' })).toThrow();
  });

  it('leaves every other line of a TOML file as it is: comments, empty lines, line endings', () => {
    const t = 'a = 1\n\n\n\nb = 2\n\n[mcp_servers.neon]\nurl = "x"\n# only for neon\nenabled = true\n\n# my projects\n[projects."/a"]\ntrust = true\n\n\n';
    expect(editTomlServer(t, 'neon', null)).toBe('a = 1\n\n\n\nb = 2\n\n# my projects\n[projects."/a"]\ntrust = true\n\n\n');
    // Changed where it stands.
    expect(editTomlServer(t, 'neon', { url: 'y' })).toBe(t.replace('url = "x"\n# only for neon\nenabled = true', 'url = "y"'));
    const parts = ['# note', '', '', 'x = 1 # why', '[a]', 'y = """\n# in a text\n\n"""', '[mcp_servers.one]', 'command = "a"', '[mcp_servers.one.env]', 'K = "v"', '[[list]]', 'z = [\n  # in a list\n  1,\n]'];
    let seed = 7;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    let tried = 0;
    for (let i = 0; i < 400; i++) {
      const eol = i % 3 ? '\n' : '\r\n';
      const text = parts.filter(() => next() < 0.7).join('\n').replace(/\n/g, eol) + (i % 5 ? eol : '');
      try {
        parseToml(text);
      } catch {
        continue;
      }
      tried++;
      const added = editTomlServer(text, 'two', { command: 'b', env: { A: '1' } });
      expect(added.startsWith(text)).toBe(true);
      const back = editTomlServer(added, 'two', null);
      expect(back === text || back === text + eol, JSON.stringify([text, back])).toBe(true);
    }
    expect(tried).toBeGreaterThan(200);
  });
});

describe('what comes from outside this computer', () => {
  const lib = (o: object) => ({ kind: 'skill' as const, slug: 'shared', name: 'Shared', description: 'd', text: 'body', ...o });
  it('is written under safe names only', async () => {
    await box.put({ kind: 'skill', slug: 'shared', to: 'claude-code', items: [lib({ files: [{ path: 'references/a.md', content: 'hi' }] })] });
    expect(get('.claude/skills/shared/references/a.md')).toBe('hi');
    for (const bad of ['../../../evil.md', '/etc/evil', 'C:\\evil', 'a/../../b', '..\\..\\x'])
      await expect(box.put({ kind: 'skill', slug: 'bad', to: 'claude-code', items: [lib({ slug: 'bad', files: [{ path: bad, content: 'x' }] })] }), bad).rejects.toThrow();
    expect(has('.claude/skills/bad')).toBe(false);
    await box.put({ kind: 'skill', slug: '../../up', to: 'claude-code', items: [lib({ slug: '../../up' })] });
    expect(has('.claude/skills/up/SKILL.md')).toBe(true);
    expect(fs.readdirSync(p('.claude/skills')).filter((n) => n.startsWith('.'))).toEqual([]);
  });

  it('names and secrets', () => {
    expect(slugOf('  My Skill: v2.0! ')).toBe('my-skill-v2.0');
    expect(slugOf('../..')).toBe('');
    expect(slugOf('con')).toBe('con-x');
    expect(JSON.stringify(withoutSecrets({ command: 'x', args: ['--api-key', 'sk-1', '--token=sk-2', 'ok'], env: { K: 'sk-3' } }))).not.toMatch(/sk-/);
    expect(withoutSecrets({ url: 'https://u:pw@x.io/mcp?api_key=abc&b=1' }).url).toBe('https://••••@x.io/mcp?api_key=••••&b=1');
  });
});
