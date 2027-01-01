/** The tests never reach the real home folder, or the tools of whoever runs them (made-up-home.ts). */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';
import { findProgram } from '../src/lib/program.js';
import { toolDefs } from '../src/toolbox/tools.js';

it('T-Cap opened without a word about a home folder writes in a made-up one, and finds no tools', async () => {
  const real = os.userInfo().homedir; // from the system: it doesn't go by HOME or USERPROFILE
  expect(path.resolve(os.homedir())).not.toBe(path.resolve(real)); // or everything below would be done in the real one
  expect(Object.keys(process.env).filter((k) => /^(T_CAP_|XDG_|CLAUDE_CONFIG_DIR|CODEX_HOME)/.test(k))).toEqual([]);

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-data-'));
  const app = await createApp(new Platform({ dataDir }), { webDir: '/nonexistent' });
  expect((await app.inject({ url: '/api/toolbox' })).statusCode).toBe(200);
  await app.close();
  expect(fs.existsSync(path.join(os.homedir(), '.config', 't-cap'))).toBe(true);

  for (const tool of ['claude', 'codex', 'opencode', 'agy', 'gemini']) expect(findProgram(tool), tool).toBe(null);
  expect(toolDefs({ home: os.homedir(), env: process.env }).filter((t) => t.status === 'ready').map((t) => t.id)).toEqual([]);
});
