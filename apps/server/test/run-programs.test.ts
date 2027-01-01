/** Starting other people's programs, and stopping them. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/lib/run.js';
import { findProgram } from '../src/lib/program.js';

let dir: string;
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-prog-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const put = (rel: string, text: string) => {
  const p = path.join(dir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
};
const node = (code: string, opts: Partial<Parameters<typeof runCli>[2]> = {}) => runCli(process.execPath, ['-e', code], { cwd: dir, timeoutMs: 30_000, ...opts });
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const gone = async (pid: number) => {
  for (let i = 0; i < 100 && alive(pid); i++) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
};

describe('finding a program on Windows', () => {
  const find = (name: string, env: NodeJS.ProcessEnv = {}) => findProgram(name, { platform: 'win32', env: { Path: `${path.join(dir, 'empty')};"${path.join(dir, 'npm')}"`, ...env }, also: [] });

  it('starts what an npm batch file points at, not the batch file', () => {
    const js = put('npm/node_modules/@openai/codex/bin/codex.js', '#!/usr/bin/env node\n');
    put('npm/codex.cmd', '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
    const nodeExe = put('npm/node.exe', '');
    expect(find('codex')).toEqual({ file: nodeExe, args: [js] });
  });

  it('a batch file that starts an .exe, one without an ending, and pnpm’s way of writing it', () => {
    const exe = put('npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe', '');
    put('npm/claude.cmd', '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n');
    expect(find('claude')).toEqual({ file: exe, args: [] });
    const plain = put('npm/node_modules/opencode-ai/bin/opencode', '#!/usr/bin/env node\nrequire("x")\n');
    put('npm/opencode.cmd', '"%_prog%"  "%dp0%\\node_modules\\opencode-ai\\bin\\opencode" %*\r\n');
    expect(find('opencode')?.args).toEqual([plain]);
    const pnpm = put('store/tool.js', '');
    put('npm/tool.cmd', '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\store\\tool.js" %*\r\n) ELSE (\r\n  node  "%~dp0\\..\\store\\tool.js" %*\r\n)\r\n');
    expect(find('tool')?.args).toEqual([pnpm]);
  });

  it('a real .exe comes first; a batch file it can’t read is said, never handed to a shell', () => {
    put('npm/agy.cmd', 'something else entirely\r\n');
    expect(() => find('agy')).toThrow(/doesn’t know how to start it/);
    const exe = put('npm/agy.exe', '');
    expect(find('agy')).toEqual({ file: exe, args: [] });
    expect(find('nothing')).toBeNull();
  });

  it('never takes one from the project it is started in', () => {
    // "./node_modules/.bin" in PATH: a project could bring its own "claude".
    put('here/claude.exe', '');
    const from = process.cwd();
    process.chdir(dir);
    try {
      expect(findProgram('claude', { platform: 'win32', env: { Path: 'here;.' }, also: [] })).toBeNull();
    } finally {
      process.chdir(from);
    }
  });

  it('looks where an installer puts it when PATH doesn’t know yet', () => {
    const exe = put('local/agy/bin/agy.exe', '');
    expect(findProgram('agy', { platform: 'win32', env: { PATH: '', LOCALAPPDATA: path.join(dir, 'local') } })?.file).toBe(exe);
  });
});

describe('running it', () => {
  const CHILD = `const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });`;
  /** The program writes down what it started, so the test knows when that is there. */
  const started = async () => {
    const f = path.join(dir, 'pid');
    for (let i = 0; i < 400 && !fs.existsSync(f); i++) await new Promise((r) => setTimeout(r, 25));
    return Number(fs.readFileSync(f, 'utf8'));
  };
  const WRITE = `fs.writeFileSync('pid.part', String(c.pid)); fs.renameSync('pid.part', 'pid');`;

  it('stopping it also stops what it started', async () => {
    const ctrl = new AbortController();
    const run = node(`const fs = require('fs'); ${CHILD} ${WRITE} setInterval(() => {}, 1000);`, { signal: ctrl.signal });
    const said = expect(run).rejects.toThrow('cancelled');
    const child = await started();
    ctrl.abort();
    await said;
    expect(await gone(child)).toBe(true);
    await expect(node('', { signal: ctrl.signal })).rejects.toThrow('cancelled');
  });

  it('ends when the program ends, also when it left something running that holds its output', async () => {
    const res = await node(`const fs = require('fs'); ${CHILD} c.unref(); ${WRITE} console.log('hi'); setTimeout(() => process.exit(3), 100);`);
    expect([res.code, res.stdout.trim()]).toEqual([3, 'hi']);
    const child = await started();
    if (process.platform !== 'win32') expect(await gone(child)).toBe(true); // on Windows a parent that has ended no longer knows its children
    else if (alive(child)) process.kill(child);
  });

  it('one that never ends is stopped', async () => {
    await expect(node('setInterval(() => {}, 1000)', { timeoutMs: 400 })).rejects.toThrow(/took too long/);
  });

  it('letters that arrive in two halves stay whole, and of a flood the end is kept', async () => {
    const cafe = await node(`const b = Buffer.from('caf\\u00e9'); process.stdout.write(b.subarray(0, 4)); setTimeout(() => process.stdout.write(b.subarray(4)), 100);`);
    expect(cafe.stdout).toBe('café');
    const flood = await node(`process.stdout.write('x'.repeat(3_000_000) + 'the end')`);
    expect(flood.stdout.length).toBeLessThan(300_000);
    expect(flood.stdout.endsWith('the end')).toBe(true);
  });

  it('knows that it was started by T-Cap, and says when it isn’t there', async () => {
    expect((await node('console.log(process.env.STARTED_BY_T_CAP)')).stdout.trim()).toBe('1');
    await expect(runCli('no-such-tool', [], { cwd: dir, timeoutMs: 1000 })).rejects.toThrow(/no-such-tool isn’t on this computer/);
  });
});
