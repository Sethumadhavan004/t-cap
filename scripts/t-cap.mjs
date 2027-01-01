/**
 * Opens and closes T-Cap. Only Node, because it also gets T-Cap ready the first time.
 *
 *   npm start           shows T-Cap's small window. Starts T-Cap first when it isn't running
 *   npm stop            closes T-Cap
 *   npm run shortcut    Windows: puts T-Cap in the Start menu and under Ctrl+Alt+T
 *
 * T-Cap runs in the background, so closing the window or the terminal doesn't end it: your tools look
 * things up in it while you work. What it prints is in t-cap.log, in its data folder.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const WHEN_STARTED_BY_THE_SHORTCUT = '--shortcut';
const later = (ms) => new Promise((r) => setTimeout(r, ms));
/** Something to tell the person, and not a mistake in this file. */
class Say extends Error {}

/** Where T-Cap is, from the same settings the server reads (lib/addresses.ts). */
export function where(root, env = process.env) {
  const file = path.join(root, '.env');
  const all = { ...(fs.existsSync(file) ? parseEnv(fs.readFileSync(file, 'utf8')) : {}), ...env };
  const host = all.HOST || '127.0.0.1';
  const here = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host.includes(':') ? `[${host}]` : host;
  return { url: `http://${here}:${Number(all.PORT || 4317)}`, token: all.T_CAP_TOKEN, data: path.resolve(root, all.T_CAP_DATA_DIR || 'data') };
}

const BUILT = ['apps/web/dist/index.html', 'apps/server/dist/index.js', 'apps/server/dist/t-cap-sync.mjs', 'apps/server/dist/t-cap-open.mjs', 'apps/server/dist/t-cap-vscode.cjs'];
const SOURCE = ['apps/web/src', 'apps/web/public', 'apps/web/index.html', 'apps/server/src', 'packages/shared/src', 'package-lock.json'];
const time = (f) => fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs ?? 0;
/** When the built version was made. 0: there is none. */
const builtAt = (root) => Math.min(...BUILT.map((f) => time(path.join(root, f))));
/** Never built, or you got a newer version since. */
export function needsBuild(root) {
  const newest = (f) => (fs.statSync(f, { throwIfNoEntry: false })?.isDirectory() ? Math.max(0, ...fs.readdirSync(f).map((x) => newest(path.join(f, x)))) : time(f));
  return builtAt(root) < Math.max(...SOURCE.map((f) => newest(path.join(root, f))));
}

/** Browsers that can show one page in a window of its own, without tabs or an address bar. */
export function browsers(platform = process.platform, env = process.env) {
  if (platform === 'win32') {
    const under = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean);
    return ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'].flatMap((f) => under.map((d) => path.win32.join(d, f)));
  }
  if (platform === 'darwin') return ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'].flatMap((n) => ['', env.HOME ?? ''].map((d) => `${d}/Applications/${n}.app/Contents/MacOS/${n}`));
  return ['google-chrome', 'google-chrome-stable', 'microsoft-edge', 'chromium', 'chromium-browser', 'brave-browser'].flatMap((n) => (env.PATH ?? '').split(':').filter(Boolean).map((d) => path.posix.join(d, n)));
}

async function show(url) {
  const start = (file, args) =>
    new Promise((done) => {
      const p = spawn(file, args, { detached: true, stdio: 'ignore' });
      p.on('error', () => done(false)).on('spawn', () => done(true));
      p.unref();
    });
  const own = browsers().find((f) => fs.existsSync(f));
  if (own && (await start(own, [`--app=${url}/?window`]))) return true;
  // Any other browser shows it in a tab.
  if (process.platform === 'win32') return start(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]);
  return start(process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
}

/** What answers there: T-Cap (and since when), something else, or nothing. */
async function at({ url }) {
  try {
    const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(3000) });
    const said = await r.json().catch(() => ({}));
    return said.name === 't-cap' ? { tcap: true, since: Date.parse(said.since) } : { other: true };
  } catch (err) {
    return err.name === 'TimeoutError' ? { other: true } : {};
  }
}

async function stop(place) {
  const r = await fetch(`${place.url}/api/stop`, { method: 'POST', headers: place.token ? { authorization: `Bearer ${place.token}` } : {}, signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (r?.status === 404) throw new Say('An older T-Cap is still running. Press Ctrl+C in the terminal where it runs, and try again.');
  if (r?.status === 401) throw new Say('T-Cap runs with another T_CAP_TOKEN than the one set here.');
  for (let i = 0; i < 60; i++) {
    if (!(await at(place)).tcap) return;
    await later(200);
  }
  throw new Say('T-Cap doesn’t close. End it in your task manager: it is the program called node.');
}

const last = (text, lines = 15) => text.trim().split('\n').slice(-lines).join('\n');

/** The same as `npm run build`, without its many lines. */
function build(root) {
  if (!fs.existsSync(path.join(root, 'node_modules'))) throw new Say('T-Cap needs its parts first. Run `npm install` in this folder, then `npm start` again.');
  console.log('Getting T-Cap ready. This takes about a minute, and only after you got a new version.');
  return new Promise((done, fail) => {
    const npm = process.env.npm_execpath; // npm itself, when npm started this
    const p = npm ? spawn(process.execPath, [npm, 'run', 'build'], { cwd: root, windowsHide: true }) : spawn('npm run build', { cwd: root, windowsHide: true, shell: true });
    let text = '';
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (text += d));
    p.on('error', fail);
    p.on('close', (code) => (code ? fail(new Say(`${last(text)}\n\nT-Cap couldn’t be made ready. Run \`npm install\`, then \`npm start\` again.`)) : done()));
  });
}

async function start(root, place) {
  const log = path.join(place.data, 't-cap.log');
  fs.mkdirSync(place.data, { recursive: true });
  const out = fs.openSync(log, 'w', 0o600);
  const p = spawn(process.execPath, [path.join(root, 'apps', 'server', 'dist', 'index.js')], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', out, out] });
  fs.closeSync(out);
  let ended = false;
  p.on('exit', () => (ended = true)).on('error', () => (ended = true));
  // A long history takes a while to read.
  for (let i = 0; i < 600; i++) {
    if (ended) throw new Say(last(fs.readFileSync(log, 'utf8')) || 'T-Cap stopped right away, without saying why.');
    if ((await at(place)).tcap) return p.unref();
    await later(150);
  }
  throw new Say(`T-Cap doesn’t answer yet. What it says is in ${log}.`);
}

async function open(root, { window = true } = {}) {
  const place = where(root);
  let now = await at(place);
  if (now.other) throw new Say(`Another program answers at ${place.url}. Close it, or give T-Cap another number: a line PORT=4318 in a file named .env in this folder.`);
  if (needsBuild(root)) await build(root);
  // It still runs the version from before.
  if (now.tcap && now.since < builtAt(root)) {
    await stop(place);
    now = {};
  }
  if (!now.tcap) await start(root, place);
  const shown = window && (await show(place.url));
  console.log(`T-Cap is ${shown || now.tcap ? 'open' : 'running'} at ${place.url}\n\nIt stays on in the background, so your tools can reach it. \`npm stop\` closes it.`);
}

/** A shortcut with a key only works in the Start menu or on the desktop. Values go in as variables, so a folder's name is never read as code. */
export function shortcut(root, file) {
  const script = `$ErrorActionPreference = 'Stop'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:TCAP_LNK)
$s.TargetPath = $env:TCAP_NODE
$s.Arguments = '"' + $env:TCAP_SCRIPT + '" ${WHEN_STARTED_BY_THE_SHORTCUT}'
$s.WorkingDirectory = $env:TCAP_ROOT
$s.IconLocation = $env:TCAP_ICON
$s.WindowStyle = 7
$s.Hotkey = 'CTRL+ALT+T'
$s.Description = 'Go on with a chat in any of your coding tools'
$s.Save()`;
  const env = { ...process.env, TCAP_LNK: file, TCAP_NODE: process.execPath, TCAP_SCRIPT: path.join(root, 'scripts', 't-cap.mjs'), TCAP_ROOT: root, TCAP_ICON: path.join(root, 'scripts', 't-cap.ico') };
  execFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
}

async function main([what, ...rest]) {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  if (what === 'stop') {
    const place = where(root);
    if (!(await at(place)).tcap) return console.log('T-Cap isn’t running.');
    await stop(place);
    return console.log('T-Cap is closed.');
  }
  if (what === 'shortcut') {
    if (process.platform !== 'win32') throw new Say(`Only Windows gets a shortcut from T-Cap so far. Elsewhere, give a key of yours this command:\nnpm start --prefix "${root}"`);
    const file = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'T-Cap.lnk');
    shortcut(root, file);
    return console.log(`T-Cap is in your Start menu, and Ctrl+Alt+T opens it from anywhere.\nTo take it out again, delete ${file}`);
  }
  await open(root, { window: ![what, ...rest].includes('--no-window') });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main(process.argv.slice(2)).catch((err) => {
    const text = err instanceof Say ? err.message : err.stack;
    console.error(text);
    // Started by its shortcut, its console is out of sight.
    if (process.argv.includes(WHEN_STARTED_BY_THE_SHORTCUT))
      try {
        execFileSync('powershell.exe', ['-NoProfile', '-Command', "[void](New-Object -ComObject WScript.Shell).Popup($env:TCAP_SAYS, 0, 'T-Cap', 48)"], { env: { ...process.env, TCAP_SAYS: text }, windowsHide: true, stdio: 'ignore' });
      } catch {
        /* said above */
      }
    process.exitCode = 1;
  });
