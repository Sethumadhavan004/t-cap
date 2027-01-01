/** `npm start` and `npm stop`, with a made-up T-Cap folder and a stand-in for the server. No window opens. */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript, because it runs before anything is built
import { browsers, needsBuild, shortcut, where } from '../../../scripts/t-cap.mjs';

const SCRIPTS = path.resolve(__dirname, '../../../scripts');
/** Answers what the launcher asks, and counts how often it was started. */
const SERVER = `
const http = require('node:http'), fs = require('node:fs');
fs.appendFileSync('started', 'x');
if (fs.existsSync('broken')) { console.error('T-Cap can’t start: the disk is full.'); process.exit(1); }
const since = new Date().toISOString();
http.createServer((q, r) => {
  if (q.url === '/api/stop' && q.headers.authorization !== 'Bearer sesame') return r.writeHead(401).end();
  r.end(JSON.stringify({ ok: true, name: 't-cap', since }));
  if (q.url === '/api/stop') setTimeout(() => process.exit(), 20);
}).listen(Number(process.env.PORT || fs.readFileSync('.env', 'utf8').match(/PORT=(\\d+)/)[1]), '127.0.0.1');
`;
const OUT = ['apps/web/dist/index.html', 'apps/server/dist/index.js', 'apps/server/dist/t-cap-sync.mjs', 'apps/server/dist/t-cap-open.mjs', 'apps/server/dist/t-cap-vscode.cjs'];

let root: string;
const put = (f: string, text = '') => (fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }), fs.writeFileSync(path.join(root, f), text));
const age = (f: string, minutes: number) => fs.utimesSync(path.join(root, f), new Date(), new Date(Date.now() - minutes * 60_000));
const env = () => {
  const { PORT, HOST, T_CAP_TOKEN, T_CAP_DATA_DIR, ...rest } = process.env;
  return rest;
};
const run = (...args: string[]) =>
  new Promise<{ code: number; said: string }>((done) => execFile(process.execPath, [path.join(root, 'scripts', 't-cap.mjs'), ...args], { env: env() }, (err, out, bad) => done({ code: err ? Number(err.code) : 0, said: out + bad })));
const started = () => fs.readFileSync(path.join(root, 'started'), 'utf8').length;
const freePort = () =>
  new Promise<number>((done) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => done(port));
    });
  });

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tcap launch-'));
  put('scripts/t-cap.mjs', fs.readFileSync(path.join(SCRIPTS, 't-cap.mjs'), 'utf8'));
  put('.env', `PORT=${await freePort()}\nT_CAP_TOKEN=sesame\n`);
  put('apps/web/src/a.ts');
  age('apps/web/src/a.ts', 60);
  fs.mkdirSync(path.join(root, 'node_modules'));
  for (const f of OUT) put(f);
  put('server.cjs', SERVER);
  put('apps/server/dist/index.js', "import('node:module').then((m) => m.createRequire(process.cwd() + '/x')('./server.cjs'));");
  // Stands in for the real build: makes the same files.
  put('build.cjs', `require('node:fs').appendFileSync('built', 'x'); for (const f of ${JSON.stringify(OUT)}) require('node:fs').utimesSync(f, new Date(), new Date());`);
  put('package.json', JSON.stringify({ name: 'x', scripts: { build: 'node build.cjs' } }));
});
afterEach(async () => {
  await run('stop');
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe('npm start', () => {
  it('starts T-Cap in the background once, and npm stop closes it', async () => {
    const first = await run('--no-window');
    expect(first.said).toContain(`running at ${where(root, {}).url}`);
    expect(first.code).toBe(0);
    expect((await run('--no-window')).said).toContain('T-Cap is open at');
    expect(started()).toBe(1);
    expect((await run('stop')).said).toContain('T-Cap is closed.');
    expect((await run('stop')).said).toContain('isn’t running');
  });
  it('gets a new version ready first, and runs that one', async () => {
    expect((await run('--no-window')).code).toBe(0);
    expect(fs.existsSync(path.join(root, 'built'))).toBe(false);
    put('apps/web/src/a.ts', 'newer');
    fs.utimesSync(path.join(root, 'apps/web/src/a.ts'), new Date(), new Date(Date.now() + 20));
    expect(needsBuild(root)).toBe(true);
    const again = await run('--no-window');
    expect(again.said).toContain('Getting T-Cap ready');
    expect(again.code).toBe(0);
    expect(needsBuild(root)).toBe(false);
    expect(started()).toBe(2);
  });
  it('says what is wrong when T-Cap can’t start, or something else has its place', async () => {
    put('broken');
    const no = await run('--no-window');
    expect(no).toMatchObject({ code: 1 });
    expect(no.said).toContain('the disk is full');
    const other = http.createServer((_q, r) => r.end('hello')).listen(Number(new URL(where(root, {}).url).port), '127.0.0.1');
    await new Promise((r) => other.once('listening', r));
    const busy = await run('--no-window');
    other.close();
    expect(busy).toMatchObject({ code: 1 });
    expect(busy.said).toContain('Another program answers');
  });
});

describe('where things are', () => {
  it('reads the address as the server does', () => {
    expect(where(root, { PORT: '5000', HOST: '0.0.0.0' })).toMatchObject({ url: 'http://127.0.0.1:5000', token: 'sesame', data: path.join(root, 'data') });
    expect(where(root, { PORT: '5000', HOST: '::1' }).url).toBe('http://[::1]:5000');
  });
  it('knows where browsers are on each system', () => {
    expect(browsers('win32', { ProgramFiles: 'C:\\P' })[0]).toBe('C:\\P\\Google\\Chrome\\Application\\chrome.exe');
    expect(browsers('darwin', {})).toContain('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
    expect(browsers('linux', { PATH: '/usr/bin:/snap/bin' })).toContain('/snap/bin/chromium');
  });
  it.runIf(process.platform === 'win32')('makes a shortcut that starts this T-Cap, out of sight, with a key', () => {
    const lnk = path.join(root, 'it’s $(a) T-Cap.lnk');
    shortcut(root, lnk);
    const read = `$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK); @($s.TargetPath, $s.Arguments, $s.WorkingDirectory, $s.Hotkey, $s.WindowStyle) -join '|'`;
    const said = execFileSync('powershell.exe', ['-NoProfile', '-Command', read], { env: { ...process.env, LNK: lnk } }).toString().trim().toLowerCase().split('|');
    expect(said[0]).toBe(process.execPath.toLowerCase());
    expect(said[1]).toBe(`"${path.join(root, 'scripts', 't-cap.mjs')}" --shortcut`.toLowerCase());
    expect(said[2]).toBe(root.toLowerCase());
    expect(said[3]).toMatch(/alt\+ctrl\+t|ctrl\+alt\+t/);
    expect(said[4]).toBe('7');
  });
});
