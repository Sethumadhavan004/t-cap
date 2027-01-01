import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TOOL = fileURLToPath(new URL('./tool.mjs', import.meta.url));

/** A made-up home, and a folder with the stand-in programs the way npm installs them on this system. */
export function standIns(tools = ['claude', 'codex', 'opencode', 'agy']) {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-run-')));
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  for (const t of tools) installOne(bin, t);
  return { home, bin };
}

function installOne(bin: string, tool: string) {
  if (process.platform !== 'win32') return fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec "${process.execPath}" "${TOOL}" ${tool} "$@"\n`, { mode: 0o755 });
  const dir = path.join(bin, 'node_modules', tool);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'start.js'), `process.argv.splice(2, 0, '${tool}');\nimport('${pathToFileURL(TOOL)}');\n`);
  // As npm 11 writes it.
  fs.writeFileSync(
    path.join(bin, `${tool}.cmd`),
    ['@ECHO off', 'GOTO start', ':find_dp0', 'SET dp0=%~dp0', 'EXIT /b', ':start', 'SETLOCAL', 'CALL :find_dp0', '', 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ') ELSE (', '  SET "_prog=node"', '  SET PATHEXT=%PATHEXT:;.JS;=;%', ')', '', `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\${tool}\\start.js" %*`, ''].join('\r\n'),
  );
}
