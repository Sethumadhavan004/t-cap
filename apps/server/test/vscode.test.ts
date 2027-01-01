/** A chat in a terminal of VS Code: finding VS Code, the helper T-Cap puts in it, and the note between the two. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { atLeastVersion } from '../src/tasks/apps.js';
import { type Code, findCode, hasHelper, openInCode, pack } from '../src/tasks/vscode.js';
import { type Note, leave, take } from '../src/tasks/vscode-note.js';

/** The parts of VS Code the helper uses. */
const code = vi.hoisted(() => ({ trusted: false, granted: () => {}, open: '', started: [] as { shellArgs: string[] }[] }));
vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() {
      return code.trusted;
    },
    get workspaceFolders() {
      return [{ uri: { scheme: 'file', fsPath: code.open } }];
    },
    onDidGrantWorkspaceTrust: (act: () => void) => ((code.granted = act), { dispose() {} }),
    onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
  },
  window: { createTerminal: (o: { shellArgs: string[] }) => (code.started.push(o), { show() {} }), onDidChangeWindowState: () => ({ dispose() {} }) },
}));

let dir: string;
beforeEach(() => void (dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-code-')))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
const at = (...s: string[]) => path.join(dir, ...s);
const put = (rel: string, text: string) => (fs.mkdirSync(path.dirname(at(rel)), { recursive: true }), fs.writeFileSync(at(rel), text));
const note = (o: Partial<Note> = {}): Note => ({ folder: at('shop'), title: 'Claude: Fix it', file: 'node', args: ['a'], until: Date.now() + 60_000, ...o });

describe('finding it', () => {
  it('on Windows, where its command line is in a folder that changes with every update', () => {
    put('Programs/Microsoft VS Code/Code.exe', '');
    put('Programs/Microsoft VS Code/3f2a9/resources/app/out/cli.js', '');
    put('Programs/Microsoft VS Code/bin/code.cmd', '@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0..\\Code.exe" "%~dp0..\\3f2a9\\resources\\app\\out\\cli.js" %*\r\n');
    const c = findCode('win32', { LOCALAPPDATA: dir, PATH: '', T_CAP_SYNC_HOME: at('home') })!;
    expect(c.open.file).toBe(at('Programs', 'Microsoft VS Code', 'Code.exe'));
    // With a made-up home it gets folders of its own there.
    expect(c.open.args).toEqual(['--user-data-dir', at('home', 'vscode'), '--extensions-dir', at('home', '.vscode', 'extensions')]);
    expect(c.cli.args[0]).toBe(at('Programs', 'Microsoft VS Code', '3f2a9', 'resources', 'app', 'out', 'cli.js'));
    expect(findCode('win32', { LOCALAPPDATA: at('nothing'), PATH: '' })).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('on Linux, by its command', () => {
    put('bin/code', '#!/bin/sh\n');
    expect(findCode('linux', { PATH: `${at('bin')}:./here` })).toMatchObject({ open: { file: at('bin/code'), args: [] } });
    expect(findCode('linux', { PATH: './bin' })).toBeNull(); // never from the folder it is started in
  });

  it('knows whether a version is new enough', () => {
    expect(atLeastVersion('2.1.285 (Claude Code)', '2.1.285')).toBe(true);
    expect(atLeastVersion('2.2.0', '2.1.285')).toBe(true);
    expect(atLeastVersion('2.1.99 (Claude Code)', '2.1.285')).toBe(false);
    for (const odd of [undefined, '', 'nope']) expect(atLeastVersion(odd, '2.1.285')).toBe(false);
  });
});

describe('the note', () => {
  it('goes to the window that has the folder open, once', () => {
    fs.mkdirSync(at('shop'));
    const notes = at('notes');
    expect(take(notes, [at('shop')])).toEqual([]); // no folder yet
    const file = leave(notes, 'one', note());
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(take(notes, [at('other')])).toEqual([]);
    expect(take(notes, [at('other'), `${at('shop')}${path.sep}`])).toMatchObject([{ title: 'Claude: Fix it' }]);
    expect(take(notes, [at('shop')])).toEqual([]);
    expect(fs.readdirSync(notes)).toEqual([]);
  });

  it('a late one starts nothing and goes, and what isn’t a note is left alone', () => {
    const notes = at('notes');
    leave(notes, 'late', note({ until: Date.now() - 1 }));
    put('notes/odd.json', '{"folder":"x"}');
    put('notes/half.json', '{"fol');
    expect(take(notes, [at('shop')])).toEqual([]);
    expect(fs.readdirSync(notes).sort()).toEqual(['half.json', 'odd.json']);
  });
});

describe('the helper', () => {
  /** The files in a zip, read from its list at the end, as any unzipper does. */
  const unzip = (z: Buffer) => {
    const out: Record<string, string> = {};
    const end = z.lastIndexOf('PK\x05\x06', undefined, 'latin1');
    let p = z.readUInt32LE(end + 16);
    for (let i = 0; i < z.readUInt16LE(end + 10); i++) {
      const [size, len, from] = [z.readUInt32LE(p + 24), z.readUInt16LE(p + 28), z.readUInt32LE(p + 42)];
      const start = from + 30 + z.readUInt16LE(from + 26) + z.readUInt16LE(from + 28);
      out[z.toString('utf8', p + 46, p + 46 + len)] = z.toString('utf8', start, start + size);
      p += 46 + len;
    }
    return out;
  };
  it('is one file that holds its program, where the notes are, and who made it', () => {
    const files = unzip(pack('the program é', at('notes')));
    expect(Object.keys(files)).toEqual(['extension.vsixmanifest', '[Content_Types].xml', 'extension/package.json', 'extension/extension.js', 'extension/where.json']);
    expect(files['extension/extension.js']).toBe('the program é');
    expect(JSON.parse(files['extension/where.json'])).toEqual({ notes: at('notes') });
    expect(JSON.parse(files['extension/package.json'])).toMatchObject({ publisher: 't-cap', main: './extension.js', activationEvents: ['onStartupFinished'] });
  });

  /** A VS Code that has the helper, and does `then` when it is opened. */
  const withHelper = (then: string): Code => {
    put('ext/extensions.json', JSON.stringify([{ identifier: { id: 't-cap.t-cap-terminal' }, version: '1.0.0' }]));
    const run = { file: process.execPath, args: ['-e', then] };
    return { open: run, cli: run, extensions: at('ext') };
  };
  it('T-Cap waits until VS Code has taken the chat, and says so when it hasn’t yet', async () => {
    const takes = `const fs = require('fs'), d = ${JSON.stringify(at('cfg', 'vscode'))}; for (const f of fs.readdirSync(d)) fs.rmSync(d + '/' + f)`;
    const c = withHelper(takes);
    expect(hasHelper(c)).toBe(true);
    expect(await openInCode(c, at('cfg'), note({ folder: dir }))).toBe('open');
    expect(await openInCode(withHelper(''), at('cfg'), note({ folder: dir }), 300)).toBe('waits');
    expect(fs.readdirSync(at('cfg', 'vscode'))).toHaveLength(1); // it is still there for when it does
    fs.rmSync(at('cfg'), { recursive: true });
    expect(await openInCode(withHelper('process.exit(1)'), at('cfg'), note({ folder: dir }))).toBe('failed');
    expect(fs.readdirSync(at('cfg', 'vscode'))).toEqual([]);
  });

  it('starts nothing in a folder you haven’t said you trust, and the chat once you do', async () => {
    const { activate } = await import('../src/tasks/vscode-extension.js');
    fs.mkdirSync(at('shop'));
    put('helper/where.json', JSON.stringify({ notes: at('notes') }));
    leave(at('notes'), 'one', note());
    code.open = at('shop');
    const ctx = { extensionPath: at('helper'), subscriptions: [] as { dispose(): unknown }[] };
    activate(ctx);
    try {
      expect(code.started).toEqual([]);
      expect(fs.readdirSync(at('notes'))).toEqual(['one.json']); // so T-Cap knows that it isn't open yet
      code.trusted = true;
      code.granted();
      expect(code.started).toMatchObject([{ shellArgs: ['a'] }]);
      expect(fs.readdirSync(at('notes'))).toEqual([]);
    } finally {
      for (const s of ctx.subscriptions) s.dispose();
    }
  });

  it('another version of it, or none, isn’t it', () => {
    const c = withHelper('');
    put('ext/extensions.json', JSON.stringify([{ identifier: { id: 't-cap.t-cap-terminal' }, version: '0.9.0' }]));
    expect(hasHelper(c)).toBe(false);
    expect(hasHelper({ ...c, extensions: at('none') })).toBe(false);
  });
});
