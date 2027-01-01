/** Running one of the tools' own programs for a moment, to ask it something: its version, which account it is signed in to. */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { childEnv } from './child-env.js';
import { findProgram } from './program.js';

/** Only the end of what a program prints is kept: enough for an answer, whatever it prints. */
const KEEP = 200_000;
const tail = (s: string) => (s.length > KEEP ? s.slice(-KEEP) : s);

/**
 * Stops a program and everything it started. The npm versions of the tools are one program that
 * starts another: stopping only the first would leave the real one running.
 */
function stopAll(p: ChildProcess) {
  if (!p.pid) return;
  try {
    if (process.platform === 'win32') {
      // By its full path: started by name, this would do nothing where PATH leaves Windows' own folder out.
      const kill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
      if (spawnSync(kill, ['/PID', String(p.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).error) p.kill();
    } else process.kill(-p.pid, 'SIGKILL'); // the whole group: see `detached` below
  } catch {
    /* it has ended already */
  }
}

const running = new Set<ChildProcess>();
let watching = false;
/** Nothing T-Cap started may go on after T-Cap itself has stopped. */
function stopWithUs(p: ChildProcess) {
  running.add(p);
  if (watching) return;
  watching = true;
  process.on('exit', () => running.forEach(stopAll));
}

/** Runs a program to its end. Rejects when it can't be started, takes too long, or is cancelled; the program is gone by then. */
export function runCli(bin: string, args: string[], opts: { cwd: string; env?: Record<string, string | undefined>; signal?: AbortSignal; timeoutMs: number }): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error('cancelled'));
    const found = findProgram(bin);
    if (!found) return reject(new Error(`${bin} isn’t on this computer`));
    const p = spawn(found.file, [...found.args, ...args], {
      cwd: opts.cwd,
      // Only what the program needs, never the server's own secrets (see lib/child-env.ts).
      env: childEnv({ STARTED_BY_T_CAP: '1', ...opts.env }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32', // its own group, so all of it can be stopped at once
    });
    stopWithUs(p);
    let stdout = '';
    let stderr = '';
    let failed: Error | undefined;
    const stop = (why: Error) => {
      failed ??= why;
      stopAll(p);
    };
    const onAbort = () => stop(new Error('cancelled'));
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const late = setTimeout(() => stop(new Error(`${bin} took too long`)), opts.timeoutMs);
    p.stdout.setEncoding('utf8').on('data', (s: string) => (stdout = tail(stdout + s)));
    p.stderr.setEncoding('utf8').on('data', (s: string) => (stderr = tail(stderr + s)));
    let over = false;
    const end = (act: () => void) => {
      if (over) return;
      over = true;
      clearTimeout(late);
      opts.signal?.removeEventListener('abort', onAbort);
      running.delete(p);
      act();
    };
    const finish = (code: number | null) => end(() => (failed ? reject(failed) : resolve({ code, stdout, stderr })));
    p.on('error', (err) => end(() => reject(new Error(`Could not start ${bin}: ${err.message}`))));
    p.on('close', finish);
    // Something it left running can hold its output open for ever. It has ended, so that goes too.
    p.on('exit', (code) =>
      setTimeout(() => {
        if (over) return;
        stopAll(p);
        finish(code);
        p.stdout.destroy();
        p.stderr.destroy();
      }, 1500).unref(),
    );
  });
}

const cache = new Map<string, { t: number; v: string | undefined }>();
/** What `bin --version` says, or undefined when it isn't there. Asked once a minute at most. */
export async function versionOf(bin: string, signal?: AbortSignal): Promise<string | undefined> {
  const key = `${bin}\n${process.env.PATH}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 60_000) return hit.v;
  const v = await runCli(bin, ['--version'], { cwd: process.cwd(), signal, timeoutMs: 15_000 }).then(
    (r) => (r.code === 0 ? (r.stdout || r.stderr).trim().split('\n')[0].slice(0, 80) : undefined),
    () => undefined,
  );
  if (!signal?.aborted) cache.set(key, { t: Date.now(), v });
  return v;
}
