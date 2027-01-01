/**
 * One writer per log. Positions come from this process's in-memory counter, so a second
 * process appending to the same file (say, the CLI while the server runs) would hand out the
 * same positions twice and corrupt the log.
 *
 * The lock file holds the owner's process number, and nothing else: an older T-Cap reads it too.
 * But a number alone proves little. After a crash or a restart, Windows soon gives it to another
 * program, and the lock would look held for ever. So beside it stands when the owner started: the
 * same number with another start is another program. When that can't be found out, it counts as held.
 *
 * And because a log is worth more than a guess: before every write the owner looks whether the lock
 * is still its own, and stops writing if it isn't.
 *
 * In containers the number says nothing at all: the server is number 1 in each of them, and one can't
 * see the other's programs. The same goes for two computers that share a folder. So the owner also
 * shows that it is alive, by touching the lock every few seconds. Whoever comes from another
 * container or computer watches for that, and only takes a lock that nobody touches.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** When a program started, in a way that can be compared. Null: can't tell. */
export type StartOf = (pid: number) => string | null;

/** Which lock is ours, and the name we gave it. */
const held = new Map<string, string>();
const BEAT_MS = 3000;
/** Long enough for a server that is busy for a moment. */
const WATCH_MS = 12_000;
const whoFile = (lock: string) => `${lock}.who`;

export function acquireLock(lock: string, startOf: StartOf = startOfProcess, watchMs = WATCH_MS) {
  if (held.has(lock)) return; // this process already owns it (tests open the same dir twice)
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); // fails if it exists: atomic
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const was = read(lock);
      if (was === null) continue; // gone in this very moment
      const pid = Number(was.trim());
      if (pid && fromElsewhere(lock)) {
        if (isTouched(lock, watchMs)) throw inUseElsewhere(lock);
      } else if (pid && pid !== process.pid && isAlive(pid) && !isAnother(lock, pid, startOf)) throw inUse(lock, pid);
      // Left behind. Unless someone else, starting right now, came to the same conclusion first.
      if (read(lock) === was) fs.rmSync(lock, { force: true });
      continue;
    }
    const id = crypto.randomUUID();
    fs.writeFileSync(whoFile(lock), JSON.stringify({ pid: process.pid, start: ownStart(), host: os.hostname(), id }));
    // Two that start at the same moment can both have taken an old one away: the last one to write has it.
    if (attempt) pause(50);
    if (!isOurs(lock, id)) continue;
    held.set(lock, id);
    if (held.size === 1) {
      process.once('exit', () => held.forEach((id, lock) => release(lock, id)));
      setInterval(() => held.forEach((_, lock) => touchLock(lock)), BEAT_MS).unref();
    }
    return;
  }
  throw new Error(`T-Cap can’t get hold of ${path.dirname(lock)}. Another T-Cap is starting there. Try again in a moment.`);
}

/** Before each write. A lock that someone deleted is put back; one that is someone else's ends the writing. */
export function stillOurs(lock: string) {
  const now = read(lock);
  if (now === null) return void fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
  if (isOurs(lock, held.get(lock))) return;
  throw new Error(`Another T-Cap (process ${now.trim() || '?'}) has taken over ${path.dirname(lock)}, so this one stopped writing. Close one of them, and start T-Cap again.`);
}

/** "I'm still here", for those who can't see this program. Also while a long log is being read. */
export function touchLock(lock: string) {
  try {
    if (!isOurs(lock, held.get(lock))) return;
    const now = new Date();
    fs.utimesSync(lock, now, now);
  } catch {
    /* gone, or not to be reached for a moment: the next write says so */
  }
}

function release(lock: string, id: string) {
  if (!isOurs(lock, id)) return; // someone else's by now
  fs.rmSync(whoFile(lock), { force: true });
  fs.rmSync(lock, { force: true });
}

interface Who {
  pid?: number;
  start?: string;
  host?: string;
  id?: string;
}
function readWho(lock: string): Who {
  try {
    return JSON.parse(read(whoFile(lock)) ?? '{}') ?? {};
  } catch {
    return {}; // half written
  }
}
function isOurs(lock: string, id: string | undefined) {
  if (read(lock) !== String(process.pid)) return false;
  const who = readWho(lock);
  return !who.id || who.id === id;
}
/** Made in another container or on another computer: its number can't be looked up here. */
function fromElsewhere(lock: string) {
  const { host } = readWho(lock);
  return !!host && host !== os.hostname();
}
/** Only looks whether the time on it changes, so it doesn't matter if the two clocks disagree. */
function isTouched(lock: string, ms: number) {
  const time = () => fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
  const was = time();
  if (was === undefined) return false;
  console.error(`[t-cap] ${path.dirname(lock)} was last used by a T-Cap in another container or on another computer. Looking whether it is still running (up to ${Math.ceil(ms / 1000)} seconds)…`);
  for (const end = Date.now() + ms; Date.now() < end; pause(Math.min(250, ms))) {
    const now = time();
    if (now === undefined) return false; // it has just ended
    if (now !== was) return true;
  }
  return false;
}
const inUseElsewhere = (lock: string) =>
  new Error(`${path.dirname(lock)} is in use by a T-Cap in another container or on another computer. Stop it first, or use a separate folder with T_CAP_DATA_DIR.`);

const inUse = (lock: string, pid: number) =>
  new Error(
    `${path.dirname(lock)} is in use by another T-Cap process (pid ${pid}), probably the server. ` + `Stop it first, or use a separate folder with T_CAP_DATA_DIR. If no T-Cap is running, delete ${lock}.`,
  );

/** The number is in use, but by a program that started at another time than the one that made this lock. */
function isAnother(lock: string, pid: number, startOf: StartOf): boolean {
  const now = startOf(pid);
  if (!now) return false;
  const who = readWho(lock);
  if (who.pid === pid && who.start) {
    const [a, b] = [Number(now), Number(who.start)];
    // The clock's time: a moment passes between a program's start and its first line of code.
    return Number.isFinite(a) && Number.isFinite(b) ? Math.abs(a - b) > 5000 : now !== who.start;
  }
  // From an older T-Cap, which kept only the number: its owner started before the file was made.
  return Number(now) > fs.statSync(lock).mtimeMs + 5000;
}

const LINUX = process.platform === 'linux';
/** Linux counts from the start of the computer, so a clock that is put right later changes nothing. */
function linuxStart(pid: number | 'self'): string | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The program's name stands in brackets and can hold anything, brackets too.
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    return `${fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${ticks}`;
  } catch {
    return null;
  }
}
const ownStart = () => (LINUX ? linuxStart('self') : String(Math.round(Date.now() - process.uptime() * 1000)));

/** Only asked when a lock is in the way, because asking Windows takes about a second. */
export function startOfProcess(pid: number): string | null {
  if (LINUX) return linuxStart(pid);
  try {
    const ask = (bin: string, args: string[]) => execFileSync(bin, args, { encoding: 'utf8', timeout: 15_000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).trim();
    if (process.platform === 'win32') {
      const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const at = Number(ask(ps, ['-NoProfile', '-NonInteractive', '-Command', `[DateTimeOffset]::new((Get-Process -Id ${Math.trunc(pid)}).StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()`]));
      return at > 0 ? String(at) : null;
    }
    const at = Date.parse(`${ask('ps', ['-o', 'lstart=', '-p', String(Math.trunc(pid))])} UTC`);
    return at > 0 ? String(at) : null;
  } catch {
    return null;
  }
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0); // signal 0 = "does it exist?", sends nothing
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'; // exists, owned by someone else
  }
}

function read(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
const pause = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
