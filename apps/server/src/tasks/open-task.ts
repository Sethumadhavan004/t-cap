/**
 * What runs in the terminal T-Cap opens: it asks T-Cap which tool to start, and becomes that tool.
 *
 *   node t-cap-open.mjs <T-Cap's address> <ticket>
 *
 * A command line can be read by every program on a computer, and each terminal reads it in its own
 * way. So nothing about the task is on it: only a ticket, which works once and for one minute.
 */
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

export interface Ticket {
  file: string;
  args: string[];
  cwd: string;
  /** What to set, and with null what may not be there: another account's key would win from the login. */
  env: Record<string, string | null>;
  title: string;
}

/** The person's own surroundings, since this is their terminal, without what belongs to T-Cap or another chat. */
export function surroundings(own: NodeJS.ProcessEnv, set: Ticket['env'], cwd?: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  // In a terminal of VS Code this is how Claude Code finds its extension there.
  const keep = own.TERM_PROGRAM === 'vscode' ? 'CLAUDE_CODE_SSE_PORT' : undefined;
  for (const [k, v] of Object.entries(own)) if (k === keep || !/^(T_CAP_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_CONFIG_DIR$)/i.test(k)) out[k] = v;
  for (const [k, v] of Object.entries(set)) {
    for (const had of Object.keys(out)) if (had.toUpperCase() === k.toUpperCase()) delete out[had];
    if (v !== null) out[k] = v;
  }
  // OpenCode believes this one before it looks where it is.
  if (cwd && out.PWD) out.PWD = cwd;
  return out;
}

async function main([at, ticket]: string[]) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(at ?? '') || !/^[\w-]{20,}$/.test(ticket ?? '')) throw new Error('This is started by T-Cap: click a chat in T-Cap to open it here.');
  const res = await fetch(`${at}/api/tasks/ticket`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket }), signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res) throw new Error('T-Cap doesn’t answer. Is it still running?');
  const t = (await res.json().catch(() => ({}))) as Ticket & { error?: string };
  if (!res.ok || !t.file) throw new Error(t.error ?? 'T-Cap didn’t say what to open. Click the chat again.');
  process.stdout.write(`\x1b]0;${t.title.replace(/[\x00-\x1f\x7f]/g, ' ')}\x07`);
  // Ctrl+C is for the tool, which decides what it means.
  for (const s of ['SIGINT', 'SIGBREAK'] as const) process.on(s, () => {});
  const p = spawn(t.file, t.args, { cwd: t.cwd, env: surroundings(process.env, t.env, t.cwd), stdio: 'inherit' });
  p.on('error', (e) => fail(new Error(`That tool didn’t start: ${e.message}`)));
  p.on('exit', (code) => process.exit(code ?? 0));
}

/** Say why, and stay long enough to be read: a window that closes at once tells nobody anything. */
async function fail(e: Error) {
  console.error(`\n  ${e.message}\n`);
  await wait(30_000);
  process.exit(1);
}

if (/t-cap-open\.mjs$/.test(process.argv[1] ?? '')) main(process.argv.slice(2)).catch(fail);
