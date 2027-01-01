/**
 * Opening a terminal on this computer, in a folder, with a program in it.
 *
 * Windows Terminal: learn.microsoft.com/windows/terminal/command-line-arguments (24 December 2026).
 * It reads a semicolon as the start of the next command, so one in a folder's name gets a backslash.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ownEnv } from '../lib/own-env.js';

export interface Window {
  title: string;
  cwd: string;
  file: string;
  args: string[];
}
interface Start {
  file: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  verbatim?: boolean;
}

const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** The ways to open one here, the best first. */
export function ways(w: Window, platform: NodeJS.Platform = process.platform): Start[] {
  // The title becomes an argument of other programs: only letters, digits and spaces.
  const title = w.title.replace(/[^\p{L}\p{N} .-]/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^-+/, '').slice(0, 60) || 'T-Cap';
  if (platform === 'win32') {
    const semi = (s: string) => s.replace(/;/g, '\\;');
    return [
      { file: 'wt.exe', args: ['-w', '0', 'new-tab', '--title', title, '-d', semi(w.cwd), semi(w.file), ...w.args.map(semi)] },
      // The console every Windows has. Started in the folder, so that name isn't on the command line.
      { file: path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), args: ['/d', '/s', '/c', `"start "T-Cap" "${w.file}" ${w.args.map((a) => `"${a}"`).join(' ')}"`], cwd: w.cwd, verbatim: true },
    ];
  }
  const line = `cd ${quoted(w.cwd)} && ${[w.file, ...w.args].map(quoted).join(' ')}`;
  if (platform === 'darwin') return [{ file: 'osascript', args: ['-e', `tell application "Terminal" to do script ${JSON.stringify(line)}`, '-e', 'tell application "Terminal" to activate'] }];
  return [
    { file: 'x-terminal-emulator', args: ['-e', 'sh', '-c', line], cwd: w.cwd },
    { file: 'gnome-terminal', args: ['--', 'sh', '-c', line], cwd: w.cwd },
    { file: 'konsole', args: ['-e', 'sh', '-c', line], cwd: w.cwd },
    { file: 'xterm', args: ['-e', 'sh', '-c', line], cwd: w.cwd },
  ];
}

/** Brings the Antigravity app to the front. It has no way to open one chat from outside. False when it isn't found. */
export async function openAntigravity(): Promise<boolean> {
  const exe = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Antigravity', 'Antigravity.exe');
  if (process.platform === 'win32' && !fs.existsSync(exe)) return false;
  return started(process.platform === 'win32' ? { file: exe, args: [] } : process.platform === 'darwin' ? { file: 'open', args: ['-a', 'Antigravity'] } : { file: 'antigravity', args: [] });
}

/** Opens one. False when none of the ways works here, on a server without a screen for example. */
export async function openTerminal(w: Window): Promise<boolean> {
  if (!fs.existsSync(w.cwd)) return false;
  for (const way of ways(w)) if (await started(way)) return true;
  return false;
}

export function started(way: Start): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      const p = spawn(way.file, way.args, { cwd: way.cwd, env: way.env ?? ownEnv(), detached: process.platform !== 'win32', stdio: 'ignore', windowsVerbatimArguments: way.verbatim });
      p.on('error', () => resolve(false));
      // It hands over to the terminal and ends, or it is the terminal and stays.
      p.on('exit', (code) => resolve(code === 0));
      setTimeout(() => resolve(true), 2500).unref();
      p.unref();
    } catch {
      resolve(false);
    }
  });
}
