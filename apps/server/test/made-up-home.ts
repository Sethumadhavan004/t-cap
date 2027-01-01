/**
 * Runs before every test file: a home folder of its own, and no real tools in sight. So no test can
 * reach the settings of whoever runs them, and what is installed on their computer changes nothing.
 * (Windows finds the home folder by USERPROFILE, the others by HOME.)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

const TOOLS = ['claude', 'codex', 'opencode', 'agy', 'antigravity', 'gemini', 'cursor', 'cursor-agent', 'ollama'];

const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-tests-')));
const local = path.join(home, 'AppData', 'Local');
const roaming = path.join(home, 'AppData', 'Roaming');
fs.mkdirSync(local, { recursive: true });
fs.mkdirSync(roaming, { recursive: true });

// A person's own choice of folders goes before the home folder, so those go too.
for (const k of Object.keys(process.env)) if (/^(T_CAP_|XDG_|CLAUDE_|CODEX_|ANTHROPIC_|OPENAI_|OPENCODE_|GEMINI_)/i.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: home, USERPROFILE: home, LOCALAPPDATA: local, APPDATA: roaming });

const names = TOOLS.flatMap((t) => [t, `${t}.exe`, `${t}.cmd`, `${t}.bat`]);
process.env.PATH = (process.env.PATH ?? '').split(path.delimiter).filter((dir) => dir && !names.some((n) => fs.existsSync(path.join(dir, n)))).join(path.delimiter);

afterAll(() => {
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* a program that is still ending holds it: it is in the system's own folder for such things */
  }
});
