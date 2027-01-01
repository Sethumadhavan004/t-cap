import fs from 'node:fs';
import path from 'node:path';
import { Platform } from './core/platform.js';
import { createApp } from './api/server.js';
import { addresses } from './lib/addresses.js';
import { remember } from './lib/own-env.js';

// What is in the .env file is T-Cap's. What was there before it is yours, and goes along to your tools.
remember();
// Load ./.env if present (built into Node >= 20.12; real environment variables win).
try {
  process.loadEnvFile?.();
} catch {
  /* no .env file */
}

let where: ReturnType<typeof addresses>;
try {
  where = addresses(process.env);
} catch (err) {
  console.error(`T-Cap can’t start: ${(err as Error).message}`);
  process.exit(1);
}
const { port: PORT, host: HOST, publicUrl: PUBLIC_URL, localUrl } = where;
const DATA_DIR = path.resolve(process.env.T_CAP_DATA_DIR ?? 'data');

// A long history takes a moment to read. Said first, so nobody thinks it hangs and stops it.
const log = path.join(DATA_DIR, 'events.jsonl');
const mb = fs.existsSync(log) ? fs.statSync(log).size / 1e6 : 0;
if (mb > 200) console.log(`Reading the history (${(mb / 1000).toFixed(1)} GB). This can take up to a minute…`);

let platform: Platform;
try {
  platform = new Platform({ dataDir: DATA_DIR, publicUrl: PUBLIC_URL, localUrl });
} catch (err) {
  const { code, message } = err as NodeJS.ErrnoException;
  const why: Record<string, string> = {
    EACCES: `it may not write in ${DATA_DIR}. The folder has to belong to the account that runs T-Cap.`,
    EROFS: `${DATA_DIR} can only be read. Pick another folder with T_CAP_DATA_DIR.`,
    ENOSPC: `the disk with ${DATA_DIR} is full.`,
  };
  console.error(`T-Cap can’t start: ${why[(code === 'EPERM' ? 'EACCES' : code) ?? ''] ?? message}`);
  process.exit(1);
}
platform.keeping.start();
const app = await createApp(platform, { logger: process.env.LOG === '1', stop });
await app.listen({ port: PORT, host: HOST });
// Where you stopped in a tool while T-Cap was closed.
void platform.toolbox.wake().catch((err) => console.error('[t-cap] notes that wait for T-Cap stay where they are:', (err as Error).message));

console.log(`
  T-Cap is open at ${PUBLIC_URL}
  It keeps its own things in ${DATA_DIR}
`);
if (HOST !== '127.0.0.1' && HOST !== 'localhost' && !process.env.T_CAP_TOKEN)
  console.warn(
    '  ⚠  Listening on a network interface without T_CAP_TOKEN. Requests are only accepted for Host\n' +
      '     localhost / 127.0.0.1 (and T_CAP_ALLOWED_HOSTS). Set T_CAP_TOKEN to use T-Cap from other machines.\n',
  );

// Last line of defence: a stray rejection in background work must not close T-Cap. Log it loudly
// instead; the bug still gets fixed.
process.on('unhandledRejection', (err) => console.error('[t-cap] unhandled rejection (server kept running):', err));

// Ctrl+C and `npm stop`: close cleanly, so what runs in the background stops and the data-folder lock is
// released (Node skips 'exit' handlers when a signal kills it, which would leave a stale lock behind).
async function stop() {
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 3000))]);
  process.exit(0);
}
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => void stop());
