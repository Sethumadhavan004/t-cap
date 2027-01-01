import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Platform } from '../src/core/platform.js';

/**
 * A log that T-Cap wrote before the work on one layer (commit 28f5e4d): two people, a provider with a
 * key, a limit, an agent, a chat and a note. Whatever changes, a new T-Cap opens it with all of that.
 * If this fails, don't make a new file: people's own logs can't be made anew either.
 */
it('opens the data of an older T-Cap, and nothing is missing', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-old-'));
  const log = path.join(dir, 'events.jsonl');
  fs.copyFileSync(path.join(__dirname, 'fixtures/log-from-2026-12-22.jsonl'), log);
  const was = fs.readFileSync(log, 'utf8');
  const p = new Platform({ dataDir: dir });
  // What this T-Cap still has a place for. The rest (people, chats with agents, limits) stays in the file.
  expect(p.catalog.list('Provider').map((y) => y.id)).toEqual(expect.arrayContaining(['openai']));
  expect(p.catalog.must('Provider', 'openai').name).toBe('OpenAI');
  expect(p.catalog.list('Agent').map((y) => y.name)).toContain('Mine');
  expect(p.catalog.list('Memory').map((m) => m.title)).toEqual(['Old note']);
  // Opening changes nothing that was there.
  expect(fs.readFileSync(log, 'utf8').startsWith(was)).toBe(true);
  expect(await p.keeping.clean()).toBe(0);
});
