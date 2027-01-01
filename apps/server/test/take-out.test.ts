import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GearItem } from '@t-cap/shared';
import { runSyncCli } from '../src/client/t-cap-sync.js';
import { LocalToolbox } from '../src/toolbox/toolbox.js';

/**
 * A made-up home folder the way real ones are: comments, Windows line endings, tabs, a file without
 * a last line break, a link. T-Cap comes, works in all of it, and leaves.
 */
let home: string;
let box: LocalToolbox;
const OURS = '.config/t-cap';
const at = (...s: string[]) => path.join(home, ...s);
const put = (rel: string, text: string) => (fs.mkdirSync(path.dirname(at(rel)), { recursive: true }), fs.writeFileSync(at(rel), text));
const get = (rel: string) => fs.readFileSync(at(rel), 'utf8');
const has = (rel: string) => fs.existsSync(at(rel));
const open = () => new LocalToolbox(home, at(OURS), { PATH: '' });
/** Every folder, file and link, to the byte, without T-Cap's own folder. */
const everything = (without = OURS) => {
  const out: Record<string, string> = {};
  const walk = (rel: string) => {
    for (const e of fs.readdirSync(at(rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r === without) continue;
      if (e.isSymbolicLink()) out[r] = `link to ${fs.readlinkSync(at(r))}`;
      else if (e.isDirectory()) (out[`${r}/`] = ''), walk(r);
      else out[r] = `${process.platform === 'win32' ? '' : (fs.statSync(at(r)).mode & 0o777).toString(8)} ${fs.readFileSync(at(r)).toString('latin1')}`;
    }
  };
  walk('');
  return out;
};
const rule = (name: string, text: string): GearItem => ({ kind: 'rule', slug: name.toLowerCase().replace(/ /g, '-'), name, description: '', text });
const skill = (name: string, body: string) => `---\nname: ${name}\ndescription: ${name} things\n---\n\n${body}\n`;
const launch = { command: 'node', args: ['/made-up/t-cap-sync.mjs', 'mcp'] };
const TOOLS = ['claude-code', 'codex', 'antigravity', 'opencode', 'cursor'];

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-out-')));
  put('.claude/skills/code-review/SKILL.md', skill('code-review', 'Look for bugs first.'));
  put('.claude/skills/code-review/references/checklist.md', '# Checklist\r\n');
  put('.claude/agents/fixer.md', '---\nname: fixer\ndescription: Fixes bugs\ntools: Bash, Read\n---\n\nYou fix bugs.\n');
  put('.claude/commands/standup.md', '---\ndescription: Daily note\n---\n\nWrite my standup: $ARGUMENTS\n');
  put('.claude/CLAUDE.md', '# Mine\n\n\n\nSmall commits.');
  // By hand, with tabs, and no list of tool servers yet.
  put('.claude.json', '{\n\t"numStartups": 4,\n\t"projects": { "/x": {} }\n}');
  put('.codex/config.toml', '# my settings\r\nmodel = "gpt"\r\n\r\n\r\n[mcp_servers.repl]\r\ncommand = "node" # keep\r\n\r\n[tui]\r\ntheme = "dark"');
  put('.codex/AGENTS.md', 'Use pnpm.\r\n\r\n\r\n\r\nNever push to main.');
  put('.gemini/config/mcp_config.json', '{}');
  put('.config/opencode/opencode.jsonc', '{\n  // The one I use most\n  "model": "anthropic/claude", // really\n  "instructions": ["docs/*.md"],\n}\n');
  put('.config/opencode/skills/code-review/SKILL.md', skill('code-review', 'My own way to review.'));
  put('.cursor/mcp.json', '{ "mcpServers": { "neon": { "url": "https://mcp.neon.tech", "headers": { "Authorization": "Bearer made-up-key" } } } }\n');
  if (process.platform !== 'win32') fs.chmodSync(at('.codex/AGENTS.md'), 0o664);
  box = open();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

/** What a few busy weeks with T-Cap look like. */
async function live() {
  for (const t of TOOLS) await box.connect(t, launch);
  await box.rules({ every: true, items: [rule('Tests first', 'Write the test before the fix.'), rule('Short names', 'No abbreviations.')] });
  await box.put({ kind: 'skill', slug: 'code-review', from: 'claude-code', to: 'codex' });
  await box.put({ kind: 'skill', slug: 'code-review', from: 'claude-code', to: 'opencode', replace: true });
  const agent = await box.put({ kind: 'agent', slug: 'fixer', to: 'codex' });
  await box.putAll({ from: 'cursor', to: 'codex' });
  await box.putAll({ from: 'claude-code', to: 'cursor' });
  await box.rules({ was: 'tests-first', items: [rule('Tests first', 'Write the test first. Run it.')] });
  await box.undo(agent.id); // out of order: things have been written on top of it since
  await box.take({ kind: 'mcp', slug: 'neon', tool: 'cursor' });
  await box.take({ kind: 'rule', slug: 'short-names', tool: 'codex' });
  await box.connect('codex', null);
  await box.connect('codex', { ...launch, args: ['/elsewhere.mjs', 'mcp'] });
  await box.take({ kind: 'skill', slug: 'code-review', tool: 'claude-code' });
}
describe('T-Cap out of every tool', () => {
  it('a home where T-Cap did everything it can is as before, to the byte', async () => {
    const before = everything();
    await live();
    // The computer went off while T-Cap was writing these.
    put('.cursor/mcp.json.t-cap-0a1b2c3d', '{ "mcpSer');
    put('.agents/skills/.t-cap-mjabcd12-0a1b2c-0/SKILL.md', 'hal');
    expect(everything()).not.toEqual(before);
    expect(box.takeOutPlan()).toMatchObject({ connected: ['Claude Code', 'Codex', 'Antigravity', 'OpenCode', 'Cursor'], rules: ['Tests first', 'Short names'] });

    const c = await box.takeOut();
    expect(everything()).toEqual(before);
    expect(c.text).toBe('T-Cap is out of all your tools');
    expect(c.paths).toContain('~/.codex/AGENTS.md');
    expect(c.notes).toEqual([expect.stringContaining('~/.config/t-cap')]);
    expect(box.scan().problems).toEqual([]);
    expect(box.takeOutPlan()).toMatchObject({ connected: [], rules: [], rulesIn: [], moved: [] });
    // Twice is the same as once.
    expect(await box.takeOut()).toMatchObject({ text: 'T-Cap isn’t in any of your tools', paths: [], notes: [] });
    expect(everything()).toEqual(before);
  });

  it('works from the command alone, without a T-Cap to talk to, and can say first what it would do', async () => {
    const before = everything();
    await live();
    const during = everything();
    const env = { T_CAP_SYNC_HOME: process.env.T_CAP_SYNC_HOME, T_CAP_CONFIG_DIR: process.env.T_CAP_CONFIG_DIR, PATH: process.env.PATH };
    Object.assign(process.env, { T_CAP_SYNC_HOME: home, T_CAP_CONFIG_DIR: at(OURS), PATH: '' });
    try {
      const said: string[] = [];
      expect(await runSyncCli(['remove', '--dry-run'], (s) => said.push(s))).toBe(0);
      expect(everything()).toEqual(during);
      expect(said.join('\n')).toMatch(/your rules \(Tests first, Short names\)[\s\S]*\+ ~\/\.claude\/skills\/code-review comes back[\s\S]*− ~\/\.agents\/skills\/code-review goes/);
      expect(await runSyncCli(['remove'], (s) => said.push(s))).toBe(0);
      expect(said).toContain('T-Cap is out of all your tools.');
    } finally {
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    expect(everything()).toEqual(before);
  });

  it('what you did yourself since stays, and is said; T-Cap’s own things go anyway', async () => {
    await live();
    put('.cursor/agents/fixer.md', '---\nname: fixer\n---\n\nNow it is mine.\n');
    put('.claude/CLAUDE.md', '# Mine\n\nNew words.\n');
    put('.codex/AGENTS.md', `First, something new.\n${get('.codex/AGENTS.md').replace('Write the test first.', 'I changed T-Cap’s part by hand.')}`);
    put('.codex/config.toml', get('.codex/config.toml').replace('model = "gpt"', 'model = "gpt-new"').replace('/elsewhere.mjs', '/moved.mjs'));

    const c = await box.takeOut();
    expect(c.text).toBe('T-Cap is out of your tools, but some things stayed');
    expect(c.notes[0]).toBe('~/.cursor/agents/fixer.md has changed since, so it stays as it is.');
    expect(get('.cursor/agents/fixer.md')).toContain('Now it is mine.');
    expect(get('.claude/CLAUDE.md')).toBe('# Mine\n\nNew words.\n');
    expect(get('.codex/AGENTS.md')).toBe('First, something new.\nUse pnpm.\r\n\r\n\r\n\r\nNever push to main.');
    expect(get('.codex/config.toml')).toBe('# my settings\r\nmodel = "gpt-new"\r\n\r\n\r\n[mcp_servers.repl]\r\ncommand = "node" # keep\r\n\r\n[tui]\r\ntheme = "dark"');
    expect(JSON.stringify(everything())).not.toMatch(/t-cap/);
  });

  it('can leave what you moved between your tools', async () => {
    await live();
    const c = await box.takeOut({ keepMoved: true });
    expect(c.text).toBe('T-Cap is out of all your tools');
    expect(c.notes.at(-1)).toMatch(/what it needs to turn the rest back later\.$/);
    expect(box.takeOutPlan()).toMatchObject({ connected: [], rules: [] });
    expect(has('.agents/skills/code-review/references/checklist.md')).toBe(true);
    expect(has('.claude/skills/code-review')).toBe(false); // you took it out
    expect(get('.codex/config.toml')).toContain('mcp_servers.neon');
    expect(get('.codex/AGENTS.md')).toBe('Use pnpm.\r\n\r\n\r\n\r\nNever push to main.');
    // …and changing your mind later still works.
    await box.takeOut();
    expect(has('.agents')).toBe(false);
    expect(has('.claude/skills/code-review/SKILL.md')).toBe(true);
  });

  it('one file that can’t be changed doesn’t stop the rest, and the next try finishes', async () => {
    const before = everything();
    await live();
    fs.chmodSync(at('.codex/config.toml'), 0o444);
    const c = await box.takeOut();
    expect(c.text).toBe('T-Cap is still in Codex');
    expect(c.notes[0]).toMatch(/~\/\.codex\/config\.toml.* can’t be changed: it is read-only/);
    expect(box.takeOutPlan().connected).toEqual(['Codex']);
    expect(has('.claude/rules')).toBe(false);
    fs.chmodSync(at('.codex/config.toml'), 0o644);
    expect((await box.takeOut()).text).toBe('T-Cap is out of all your tools');
    fs.chmodSync(at('.codex/config.toml'), 0o644);
    expect(everything()).toEqual(before);
  });

  it('a damaged settings file is named, stays as it is, and the others are done', async () => {
    await live();
    put('.cursor/mcp.json', '{ "mcpServers": { oops');
    const c = await box.takeOut();
    expect(c.notes.filter((n) => n.includes('.cursor/mcp.json'))).toHaveLength(1);
    expect(c.notes[0]).toMatch(/T-Cap left ~\/\.cursor\/mcp\.json alone, because it can’t read it: .*Put that right, and try again\./);
    expect(get('.cursor/mcp.json')).toBe('{ "mcpServers": { oops');
    expect(has('.claude/rules')).toBe(false);
  });

  it('also takes out what an older T-Cap wrote, of which only its name is known', async () => {
    const before = everything();
    put('.cursor/mcp.json', get('.cursor/mcp.json').replace('"neon"', '"t-cap": { "command": "node", "args": ["x.mjs", "mcp"] }, "neon"'));
    put(`${OURS}/connect-manifest.json`, JSON.stringify({ version: 1, entries: { [at('.cursor/mcp.json')]: { root: home, harness: 'cursor', kind: 'json', key: 'mcpServers', names: ['t-cap'] } } }));
    put('.claude.json', '{\n\t"numStartups": 4,\n\t"projects": { "/x": {} },\n\t"mcpServers": { "t-cap": { "command": "old" }, "mine": { "command": "x" } }\n}');
    expect((await box.takeOut()).text).toBe('T-Cap is out of all your tools');
    expect(JSON.parse(get('.cursor/mcp.json'))).toEqual(JSON.parse(before['.cursor/mcp.json'].replace(/^\d* /, '')));
    expect(JSON.parse(get('.claude.json')).mcpServers).toEqual({ mine: { command: 'x' } });
  });
});

describe('how a file was before T-Cap', () => {
  it('a copy is kept before the first change, only for its owner, and it is said where', async () => {
    const was = get('.cursor/mcp.json');
    const c = await box.connect('cursor', launch);
    const copy = `${OURS}/originals/.cursor/mcp.json`;
    expect(c.notes).toEqual([`T-Cap kept a copy of ~/.cursor/mcp.json as it was: ~/${copy}.`]);
    expect(get(copy)).toBe(was);
    if (process.platform !== 'win32') expect([fs.statSync(at(copy)).mode & 0o777, fs.statSync(at(`${OURS}/originals`)).mode & 0o777]).toEqual([0o600, 0o700]);
    // Only the first time, and nothing is said about a file of T-Cap's own or one that wasn't there.
    expect((await box.connect('cursor', null)).notes).toEqual([]);
    expect(get(copy)).toBe(was);
    const r = await box.rules({ every: true, items: [rule('Tests first', 'Yes.')] });
    expect(r.notes.join(' ')).toMatch(/T-Cap kept a copy of 2 files as they were, in ~\/\.config\/t-cap\/originals\./);
    expect(fs.readdirSync(at(`${OURS}/originals`)).sort()).toEqual(['.codex', '.config', '.cursor', 'index.json']);
  });

  it('after T-Cap was out, the next first change keeps a new copy, and never writes over the old one', async () => {
    await box.connect('cursor', launch);
    await box.takeOut();
    put('.cursor/mcp.json', '{}\n');
    await box.connect('cursor', launch);
    expect(get(`${OURS}/originals/.cursor/mcp.json`)).toContain('neon');
    expect(get(`${OURS}/originals/.cursor/mcp.json.2`)).toBe('{}\n');
  });

});

describe('when a file can’t be changed, nothing is', () => {
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  /** The disk gets full at the nth file that T-Cap writes. */
  const fullAt = (n: number) => {
    const real = fs.writeFileSync;
    let i = 0;
    return vi.spyOn(fs, 'writeFileSync').mockImplementation(((f: number | string, ...rest: [string]) => {
      // A full disk still takes less text into a file that is there.
      const fits = typeof f === 'string' && fs.existsSync(f) && fs.statSync(f).size >= Buffer.byteLength(rest[0]);
      if (++i >= n && !fits) throw full();
      return (real as any)(f, ...rest);
    }) as typeof fs.writeFileSync);
  };

  it('a full disk, at whichever file it happens: said, and all as before', async () => {
    const jobs: [string, () => Promise<unknown>][] = [
      ['connect', () => box.connect('opencode', launch)],
      ['everything', () => box.putAll({ from: 'claude-code', to: 'codex' })],
      ['replace', () => box.put({ kind: 'skill', slug: 'code-review', from: 'claude-code', to: 'opencode', replace: true })],
    ];
    await box.connect('claude-code', launch);
    const before = everything();
    const moves = () => fs.readdirSync(at(OURS, 'moves'), { recursive: true }).sort();
    for (const [name, job] of jobs) {
      const known = moves();
      let n = 1;
      for (; n < 30; n++) {
        const spy = fullAt(n);
        const r = await job().then(() => 'done', (e: Error) => e.message);
        spy.mockRestore();
        if (r === 'done') break;
        expect(r, `${name}, file ${n}`).toBe('The disk is full. Make some room, and try again. Nothing was changed.');
        expect(everything(), `${name}, file ${n}`).toEqual(before);
        expect(moves(), `${name}, file ${n}`).toEqual(known);
      }
      expect(n, name).toBeGreaterThan(2);
      await box.undo();
      expect(everything(), name).toEqual(before);
    }
  });

  it('a rule reaches the tools that can take it; in the others nothing is half done', async () => {
    fs.chmodSync(at('.codex/AGENTS.md'), 0o444);
    // OpenCode's settings can be changed, its rules file can't: then the settings mustn't point to it.
    fs.mkdirSync(at('.config/opencode/t-cap-rules.md'));
    const settings = get('.config/opencode/opencode.jsonc');
    const c = await box.rules({ every: true, items: [rule('Tests first', 'Yes.')] });
    expect(c.text).toBe('Tests first is in Claude Code and Antigravity');
    expect(c.notes.join('\n')).toMatch(/Codex: .*AGENTS\.md can’t be changed: it is read-only/);
    expect(c.notes.join('\n')).toMatch(/OpenCode: /);
    expect(get('.config/opencode/opencode.jsonc')).toBe(settings);
    expect(get('.codex/AGENTS.md')).toBe('Use pnpm.\r\n\r\n\r\n\r\nNever push to main.');
    fs.chmodSync(at('.codex/AGENTS.md'), 0o664);
  });

  it('a file marked read-only stays, also where the system would let it be swapped', async () => {
    fs.chmodSync(at('.cursor/mcp.json'), 0o444);
    const before = everything('');
    await expect(box.connect('cursor', launch)).rejects.toThrow('~/.cursor/mcp.json can’t be changed: it is read-only, or another program has it open. Close that program or allow changes to it, and try again. Nothing was changed.');
    expect({ ...everything(''), [`${OURS}/`]: '' }).toMatchObject(before);
    fs.chmodSync(at('.cursor/mcp.json'), 0o644);
    await box.connect('cursor', launch);
    fs.chmodSync(at('.cursor/mcp.json'), 0o444);
    await expect(box.undo()).rejects.toThrow(/read-only/);
    fs.chmodSync(at('.cursor/mcp.json'), 0o644);
    await box.undo();
  });

  it.skipIf(process.platform === 'win32')('a settings file that is a link leading nowhere is left alone, and it says so', async () => {
    fs.rmSync(at('.cursor/mcp.json'));
    fs.symlinkSync(path.join(home, 'gone/mcp.json'), path.join(home, '.cursor/mcp.json'));
    const before = everything();
    await expect(box.connect('cursor', launch)).rejects.toThrow(/leads nowhere.*Remove it/);
    expect(everything()).toEqual(before);
  });

  it('a tool that writes its settings at the same moment loses nothing', async () => {
    const real = fs.fsyncSync;
    let busy = 1;
    vi.spyOn(fs, 'fsyncSync').mockImplementation((f) => {
      real(f);
      if (busy-- > 0) put('.cursor/mcp.json', get('.cursor/mcp.json').replace('{ "mcpServers"', '{ "theme": "dark", "mcpServers"'));
    });
    await box.connect('cursor', launch);
    expect(JSON.parse(get('.cursor/mcp.json'))).toMatchObject({ theme: 'dark', mcpServers: { neon: {}, 't-cap': {} } });
    await box.undo();
    expect(get('.cursor/mcp.json')).toMatch(/^\{ "theme": "dark", "mcpServers": \{ "neon"/);

    // One that never stops writing: T-Cap gives up, and says so.
    busy = 99;
    let n = 0;
    vi.mocked(fs.fsyncSync).mockImplementation((f) => (real(f), put('.cursor/mcp.json', `{ "n": ${n++} }`)));
    await expect(box.connect('cursor', launch)).rejects.toThrow(/Another program changed mcp\.json at the same moment/);
    expect(get('.cursor/mcp.json')).toMatch(/^\{ "n": \d+ \}$/);
  });

  it('an undo that can’t be finished isn’t half done, and works later', async () => {
    const before = everything();
    await box.putAll({ from: 'claude-code', to: 'codex' });
    await box.rules({ every: true, items: [rule('Tests first', 'Yes.')] });
    const during = everything();
    fs.chmodSync(at('.codex/AGENTS.md'), 0o444);
    await expect(box.undo()).rejects.toThrow(/AGENTS\.md can’t be changed.*Nothing was changed\./);
    fs.chmodSync(at('.codex/AGENTS.md'), 0o664);
    expect(everything()).toEqual(during);
    const spy = fullAt(1);
    await expect(box.undo()).rejects.toThrow(/The disk is full/);
    spy.mockRestore();
    expect(everything()).toEqual(during);
    await box.undo();
    await box.undo();
    expect(everything()).toEqual(before);
  });
});
