/**
 * Which other windows a chat can open in on this computer: the Claude app, the Codex app and VS Code.
 *
 * - Claude: `claude --desktop --resume <id>` opens the chat in the app (code.claude.com/docs/en/desktop,
 *   1 January 2027; Claude Code 2.1.285 and newer). It only runs in a terminal, so T-Cap opens one for it.
 * - Codex: `codex://threads/<id>` (developers.openai.com/codex, 1 January 2027).
 * - Antigravity and OpenCode have no way to open one chat in their app from outside.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type Code, findCode } from './vscode.js';
import { started } from './terminal.js';

export interface Apps {
  claude?: boolean;
  codex?: boolean;
  code?: Code;
}

const ask = (file: string, args: string[]) => new Promise<string>((resolve) => execFile(file, args, { timeout: 5000, windowsHide: true }, (e, out) => resolve(e ? '' : String(out))));

/** What the apps are called where they are installed by name (macOS). */
const MAC: Record<string, string[]> = { claude: ['Claude.app'], codex: ['ChatGPT.app', 'Codex.app'] };

/** Is there an app that opens links like `claude://…`? */
async function opens(scheme: 'claude' | 'codex'): Promise<boolean> {
  if (process.platform === 'win32') {
    const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    for (const root of ['HKCU', 'HKLM']) if (/REG_\w+\s+\S/.test(await ask(reg, ['query', `${root}\\Software\\Classes\\${scheme}\\shell\\open\\command`, '/ve']))) return true;
    return false;
  }
  if (process.platform === 'darwin') return MAC[scheme].some((a) => ['/Applications', path.join(os.homedir(), 'Applications')].some((d) => fs.existsSync(path.join(d, a))));
  return !!(await ask('xdg-mime', ['query', 'default', `x-scheme-handler/${scheme}`])).trim();
}

export async function lookForApps(): Promise<Apps> {
  const [claude, codex] = await Promise.all([opens('claude'), opens('codex')]);
  return { claude, codex, code: findCode() ?? undefined };
}

/** `2.1.285 (Claude Code)` → is it at least this one? */
export function atLeastVersion(said: string | undefined, least: string): boolean {
  const n = (s: string) => (/(\d+)\.(\d+)\.(\d+)/.exec(s) ?? []).slice(1).map(Number);
  const [a, b] = [n(said ?? ''), n(least)];
  if (a.length < 3) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

/** Hands a link to the app it belongs to. */
export function openLink(link: string): Promise<boolean> {
  if (process.platform === 'win32') return started({ file: path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe'), args: ['url.dll,FileProtocolHandler', link] });
  return started({ file: process.platform === 'darwin' ? 'open' : 'xdg-open', args: [link] });
}
