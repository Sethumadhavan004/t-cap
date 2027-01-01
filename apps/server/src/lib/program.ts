import fs from 'node:fs';
import path from 'node:path';

/**
 * Finding the program behind a name like `codex`, so it can be started without a shell.
 *
 * On Windows, npm installs `codex` as `codex.cmd`: a small batch file. Node doesn't start those by
 * itself, and the usual way round it (`shell: true`) hands the whole command line to cmd.exe, which
 * reads `&`, `%` and `"` in it as commands. So T-Cap reads the batch file, finds the program it
 * points at, and starts that one directly.
 */
export interface Found {
  file: string;
  /** What comes before the program's own arguments: the script, when `file` is Node. */
  args: string[];
}

export interface Where {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Folders to look in after PATH: where an installer puts a program without telling PATH. */
  also?: string[];
}

const isFile = (p: string) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Folders some installers use. A program that was just installed isn't on the PATH T-Cap was started with. */
export function installFolders(where: Where): string[] {
  const { env, platform } = where;
  if (platform === 'win32') {
    // antigravity.google/docs/getting-started?tab=cli (23 December 2026)
    return env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, 'agy', 'bin')] : [];
  }
  return env.HOME ? [path.join(env.HOME, '.local', 'bin')] : [];
}

/** Null when it isn't there. Throws when it is there but T-Cap can't tell how to start it. */
export function findProgram(name: string, where: Where = { platform: process.platform, env: process.env }): Found | null {
  if (path.isAbsolute(name)) return isFile(name) ? { file: name, args: [] } : null;
  const win = where.platform === 'win32';
  const PATH = Object.entries(where.env).find(([k]) => (win ? k.toUpperCase() === 'PATH' : k === 'PATH'))?.[1] ?? '';
  const folders = [...PATH.split(win ? ';' : ':'), ...(where.also ?? installFolders(where))].map((d) => d.replace(/^"(.*)"$/, '$1'))
    // A folder like "./node_modules/.bin" would mean the one in the project the tool is started in.
    .filter((d) => path.isAbsolute(d));
  for (const dir of folders) {
    if (!win) {
      const p = path.join(dir, name);
      if (isFile(p)) {
        try {
          fs.accessSync(p, fs.constants.X_OK);
          return { file: p, args: [] };
        } catch {
          continue; // not a program
        }
      }
      continue;
    }
    if (isFile(path.join(dir, `${name}.exe`))) return { file: path.join(dir, `${name}.exe`), args: [] };
    const shim = [`${name}.cmd`, `${name}.bat`].map((f) => path.join(dir, f)).find(isFile);
    if (shim) return behind(shim, name, where);
  }
  return null;
}

/** What an npm, pnpm or yarn batch file starts. */
function behind(shim: string, name: string, where: Where): Found {
  const dir = path.dirname(shim);
  // "%dp0%\node_modules\@openai\codex\bin\codex.js"  %*   (npm)      "%~dp0\..\x\codex.js" %*   (pnpm)
  const targets = [...fs.readFileSync(shim, 'utf8').matchAll(/"%(?:~dp0|dp0%)[\\/]?([^"%]+)"/gi)].map((m) => path.resolve(dir, ...m[1].split(/[\\/]/)));
  const target = targets.reverse().find((t) => path.basename(t).toLowerCase() !== 'node.exe' && isFile(t));
  if (target && /\.exe$/i.test(target)) return { file: target, args: [] };
  if (target && (/\.[cm]?js$/i.test(target) || (!path.extname(target) && /^#!.*\bnode\b/.test(fs.readFileSync(target, 'utf8').slice(0, 80))))) {
    const beside = path.join(dir, 'node.exe');
    return { file: isFile(beside) ? beside : (findProgram('node', { ...where, also: [] })?.file ?? process.execPath), args: [target] };
  }
  throw new Error(`T-Cap found ${name} at ${shim} but doesn’t know how to start it from there. Install it again with its own installer or with npm.`);
}
