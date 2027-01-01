#!/usr/bin/env node
// End-to-end smoke test: drives the real built app in Chromium.
//   npm run build && npm run e2e            everything, the parts side by side
//   npm run e2e -- tools                    one part: tasks, tools, memory or pages
// Each part starts its own server on a throwaway data folder and a made-up home, so they don't
// wait for each other. With BASE_URL set, they run one after another against that server instead.
// Screenshots go to $SHOTS (default: ./e2e-shots).
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const SHOTS = path.resolve(process.env.SHOTS ?? 'e2e-shots');
fs.mkdirSync(SHOTS, { recursive: true });
let BASE = process.env.BASE_URL;
let server;

// A made-up computer: a home folder with four AI tools in it. The real one is never read or written.
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tcap-e2e-')));
const HOME = path.join(temp, 'home');
const inHome = (rel) => path.join(HOME, ...rel.split('/'));
const write = (rel, text) => (fs.mkdirSync(path.dirname(inHome(rel)), { recursive: true }), fs.writeFileSync(inHome(rel), text));
const readHome = (rel) => (fs.existsSync(inHome(rel)) ? fs.readFileSync(inHome(rel), 'utf8') : null);
const OPENCODE = '{\n  // My usual one\n  "model": "anthropic/claude",\n  "mcp": {\n    "files": { "type": "local", "command": ["npx", "-y", "files-mcp"], "enabled": true } // slow\n  }\n}\n';
function makeHome() {
  write('.claude/skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Run the checks, then ship\n---\n\nRun the tests and the build. Ship only when both pass.\n');
  write('.claude.json', `${JSON.stringify({ numStartups: 3, mcpServers: { docs: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer made-up-key' } } } }, null, 2)}\n`);
  write('.gemini/config/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Small commits\n---\n\nOne change, one commit.\n');
  write('.claude/CLAUDE.md', '# Mine\n\nUse pnpm, never npm.\n\n## Style\n\nTabs, not spaces.\n');
  write('.codex/AGENTS.md', '# How I work\n\nAnswer in short sentences.\n');
  write('.config/opencode/opencode.jsonc', OPENCODE);
  write('.codex/config.toml', '# mine\nmodel = "gpt-5"\n');
}

function standIns(tools) {
  const bin = path.join(temp, 'bin');
  fs.mkdirSync(bin);
  for (const t of tools) fs.writeFileSync(path.join(bin, t), `#!/bin/sh\nexec "${process.execPath}" "${path.resolve('apps/server/test/stand-ins/tool.mjs')}" ${t} "$@"\n`, { mode: 0o755 });
  fs.mkdirSync(inHome('dev/shop'), { recursive: true });
  return bin;
}

async function startServer() {
  const port = await freePort();
  makeHome();
  const dataDir = path.join(temp, 'data');
  // An empty PATH, so the tools installed on the machine that runs this don't change what is shown.
  // For the tasks there are stand-ins for three of the four tools: they print what the real ones print.
  const env = { ...process.env, PATH: asked[0] === 'tasks' ? standIns(['claude', 'codex', 'agy']) : '', PORT: String(port), T_CAP_DATA_DIR: dataDir, T_CAP_TOKEN: '', T_CAP_SYNC_HOME: HOME, T_CAP_CONFIG_DIR: path.join(HOME, '.config', 't-cap') };
  BASE = `http://127.0.0.1:${port}`;
  server = await serve(env);
}

/** One that nobody has, says the system. A number of our own could be another part's, or one that `fetch` refuses (5060). */
const freePort = () =>
  new Promise((ok, no) => {
    const s = net.createServer().once('error', no);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => ok(port));
    });
  });

/** The built server, once it answers. */
async function serve(env) {
  const p = spawn(process.execPath, ['apps/server/dist/index.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let printed = '';
  for (const out of [p.stdout, p.stderr]) out.setEncoding('utf8').on('data', (d) => (printed = (printed + d).slice(-2000)));
  const t = Date.now();
  while (p.exitCode === null && p.signalCode === null && Date.now() - t < 30_000) {
    try {
      if ((await fetch(`http://127.0.0.1:${env.PORT}/api/health`)).ok) return p;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  p.kill();
  throw new Error(`the server did not start on ${env.PORT} (${p.exitCode === null ? 'no answer in 30 s' : `it ended with ${p.exitCode}`}). It printed:\n${printed || 'nothing'}`);
}
const ended = (p) => new Promise((r) => (p.exitCode === null && p.signalCode === null ? p.once('exit', r) : r()));

/** Speak to T-Cap the way an AI tool does: start the program that stands in its settings, and ask it these things. */
async function asTool(home, entry, client, calls) {
  // Nothing of T-Cap's in its surroundings: a tool knows only what is in its own settings.
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('T_CAP_'))), HOME: home, USERPROFILE: home };
  const p = spawn(entry.command, entry.args, { env, stdio: ['pipe', 'pipe', 'inherit'] });
  const answers = new Map();
  readline.createInterface({ input: p.stdout }).on('line', (l) => {
    const m = JSON.parse(l);
    answers.get(m.id)?.(m.result ?? m);
  });
  const say = (id, method, params) => new Promise((r, no) => {
    answers.set(id, r);
    setTimeout(() => no(new Error(`${client}: no answer to ${method}`)), 6000).unref();
    p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const hello = await say(0, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: client, version: '1' } });
  p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const tools = (await say(1, 'tools/list', {})).tools.map((t) => t.name);
  const said = [];
  for (const [i, [name, args]] of calls.entries()) said.push(((await say(i + 2, 'tools/call', { name, arguments: args })).content ?? []).map((c) => c.text).join('\n'));
  p.stdin.end();
  await ended(p);
  return { hello, tools, said };
}

const api = async (p, init) => {
  const r = await fetch(`${BASE}${p}`, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  if (!r.ok) throw new Error(`${p}: ${r.status} ${await r.text()}`);
  return r.json();
};

const results = [];
let current; // the page a failing step is photographed on
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t });
    console.log(`  ✓ ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`  ✗ ${name}\n      ${e.message.split('\n').slice(0, 12).join('\n      ')}`);
    await current?.screenshot({ path: path.join(SHOTS, `failed-${asked[0] ?? 'all'}-${results.length}.png`) }).catch(() => {});
    await current?.mouse.up().catch(() => {});
  }
}

/** Press on `from`, move to an element or a point, linger there, optionally look around, let go. */
async function drag(page, from, to, during, release = true) {
  await from.scrollIntoViewIfNeeded();
  const a = await from.boundingBox();
  if (!a) throw new Error('drag: nothing to pick up');
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 4 }); // it starts after 5 px
  const b = typeof to.boundingBox === 'function' ? await to.boundingBox().then((r) => r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }) : to;
  if (!b) throw new Error('drag: nowhere to drop');
  await page.mouse.move(b.x, b.y, { steps: 14 });
  await page.waitForTimeout(150);
  if (during) await during();
  if (release) await page.mouse.up();
}

// The longest first, so none of them is waited for alone at the end.
const PARTS = ['tools', 'tasks', 'pages', 'memory'];
const asked = process.argv.slice(2).filter((a) => PARTS.includes(a));

/** Every part as a process of its own, as many at once as there are processors. */
async function sideBySide() {
  const waiting = [...PARTS];
  let bad = 0;
  const next = async () => {
    for (let part = waiting.shift(); part; part = waiting.shift()) {
      const p = spawn(process.execPath, [fileURLToPath(import.meta.url), part], { env: { ...process.env, SHOTS } });
      let said = '';
      p.stdout.on('data', (d) => (said += d));
      p.stderr.on('data', (d) => (said += d));
      const code = await new Promise((r) => p.on('close', r));
      if (code) bad++;
      process.stdout.write(`${said.trimEnd()}\n\n`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARTS.length, os.availableParallelism()) }, next));
  console.log(bad ? `${bad} of ${PARTS.length} parts failed.` : 'All parts passed.');
  process.exit(bad ? 1 : 0);
}

const expect = (ok, message) => {
  if (!ok) throw new Error(message);
};
/** Wait until the server agrees: a drop is saved in the background. */
async function until(what, fn) {
  let last;
  for (let i = 0; i < 40; i++) {
    last = await fn();
    if (last === true) return;
    await new Promise((r) => setTimeout(r, 75));
  }
  throw new Error(`${what} (last seen: ${JSON.stringify(last)})`);
}
async function main() {
  if (!BASE) await startServer();
  console.log(`${asked.join(', ') || 'everything'}, against ${BASE}`);
  /** One part of the suite: what it needs, it makes itself. */
  const part = async (name, fn) => {
    if (!asked.length || asked.includes(name)) await fn();
  };
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: Number(process.env.SCALE ?? 1) });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  current = page;
  const errors = [];
  const watch = (pg, who) => {
    pg.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    pg.on('request', (r) => /tcap_|token=/.test(r.url()) && errors.push(`${who}: a token in an address: ${r.url().slice(0, 60)}`));
    pg.on('console', (m) => m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text()) && errors.push(`${who} console: ${m.text()}`));
  };
  watch(page, 'page');
  const shot = async (n, pg = page) => {
    await pg.waitForTimeout(350); // entrances finish first, so the picture shows the settled screen
    return pg.screenshot({ path: path.join(SHOTS, `${n}.png`) });
  };
  const $ = (id) => page.getByTestId(id);
  /** Undo the change whose notice says this. Naming it also checks what the notice says. */
  const undo = (said) => page.getByRole('status').locator('> *').filter({ hasText: said }).last().getByRole('button', { name: 'Undo' }).click();

  /** Each page in the dark, and at the width of a phone: nothing may stick out. */
  const fits = async (pages) => {
    await page.goto(BASE);
    await page.evaluate(() => localStorage.setItem('tcap.theme', 'dark'));
    const wide = [];
    for (const [name, to] of Object.entries(pages)) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${BASE}${to}`);
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => document.documentElement.classList.contains('dark')), 'not dark');
      await shot(`30-dark-${name}`);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(200);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (over > 1) wide.push(`${name} is ${over}px too wide`);
      await shot(`31-phone-${name}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => localStorage.setItem('tcap.theme', 'light'));
    expect(!wide.length, wide.join(', '));
  };

  // ───────────── tasks ─────────────
  // Made-up chats in the made-up home. There is no terminal here, so T-Cap shows the line it would run.

  if (!process.env.BASE_URL) await part('tasks', async () => {
    const shop = inHome('dev/shop');
    const at = (hours) => new Date(Date.now() - hours * 3600e3).toISOString();
    const lines = (rel, all) => write(rel, `${all.map((l) => JSON.stringify(l)).join('\n')}\n`);
    const claude = (home, n, hours, size, ask, answer) => {
      const id = `00000000-0000-4000-8000-00000000000${n}`;
      const same = { cwd: shop, sessionId: id, entrypoint: 'cli', timestamp: at(hours) };
      lines(`${home}/projects/shop/${id}.jsonl`, [
        { ...same, parentUuid: null, uuid: 'a', type: 'user', message: { role: 'user', content: ask } },
        { ...same, parentUuid: 'a', uuid: 'b', type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text: answer }], usage: { input_tokens: size, output_tokens: 0 } } },
      ]);
      return `chat-claude-code${home === '.claude' ? '' : '-2'}:${id}`;
    };
    write('.claude-2/.claude.json', '{}\n');
    const small = claude('.claude', 1, 1, 61_000, 'Fix the basket total', 'Fixed in cart.js.');
    const long = claude('.claude', 2, 30, 313_000, 'Move checkout to the new API', 'It is behind a flag now. '.repeat(25_000));
    const other = claude('.claude-2', 3, 50, 24_000, 'Make the archive load faster', 'Done.');
    const codex = '019f0000-0000-7000-8000-000000000001';
    const said = (role, text) => ({ timestamp: at(5), type: 'response_item', payload: { type: 'message', role, content: [{ type: 'text', text }] } });
    lines(`.codex/sessions/2026/12/23/rollout-2026-12-23T10-00-00-${codex}.jsonl`, [{ timestamp: at(5), type: 'session_meta', payload: { id: codex, cwd: shop, source: 'cli' } }, said('user', 'Review the discount rules'), said('assistant', 'Two mistakes.')]);

    /** What T-Cap would start, from the line it shows. It works once, as in a real terminal. */
    const started = async () => {
      const box = page.getByRole('dialog', { name: 'Paste this in a terminal' });
      const ticket = (await box.locator('code, pre').first().innerText()).trim().split(/\s+/).at(-1);
      const t = await api('/api/tasks/ticket', { method: 'POST', body: JSON.stringify({ ticket }) });
      await page.keyboard.press('Escape');
      await box.waitFor({ state: 'detached' });
      expect(path.resolve(t.cwd) === path.resolve(shop), `in the wrong folder: ${t.cwd}`);
      return t;
    };

    const middle = () => $('centre-card').locator('h2').innerText();

    /** Presses Escape the moment this is on the page, as someone does who knows what comes. Is it heard? */
    const escapeAtOnce = async (selector, open) => {
      await page.evaluate((s) => {
        const o = new MutationObserver(() => {
          if (!document.querySelector(s)) return;
          o.disconnect();
          window.pressed = true;
          (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        });
        window.pressed = false;
        o.observe(document.body, { childList: true, subtree: true });
      }, selector);
      await open();
      await until('it is pressed', () => page.evaluate(() => window.pressed));
      await page.locator(selector).waitFor({ state: 'detached' });
    };

    await step('The first screen has my tools, drifting around the chat that takes the least to finish', async () => {
      await page.goto(BASE);
      await $('next-card').getByText('Fix the basket total').waitFor();
      const spot = () => $('place-tab-codex').evaluate((el) => el.style.transform);
      await page.waitForTimeout(1500);
      const before = await spot();
      await page.waitForTimeout(600);
      expect((await spot()) !== before, 'they stand still');
      await shot('00-tasks');
      // Who asks for less motion gets none. The rest of this part is clicked that way: nothing moves away.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.reload();
      await $('next-card').waitFor();
      await page.waitForTimeout(300);
      const still = await spot();
      await page.waitForTimeout(600);
      expect((await spot()) === still, 'they drift for someone who asked for less motion');
    });

    await step('A tool steps forward with its last chat, then shows all its chats, and Escape goes back', async () => {
      await $('place-tab-claude-code').click();
      await $('tool-panel').getByText('Fix the basket total').waitFor();
      await shot('00d-information');
      await $('panel-sessions').click();
      await $(small.replace('chat-', 'session-')).getByTestId('steps').waitFor();
      expect((await $('sessions').locator('li article').count()) === 2, 'not its two chats');
      await shot('00e-sessions');
      await page.keyboard.press('Escape');
      await $('tool-panel').waitFor();
      await page.keyboard.press('Escape');
      await $('next-card').waitFor();
      await escapeAtOnce('[data-testid=tool-panel]', () => $('place-tab-claude-code').click());
      await $('next-card').waitFor();
    });

    await step('On centre stage the chats slide, Done takes one away, and Undo brings it back', async () => {
      await $('next-more').click();
      const first = await middle();
      await page.keyboard.press('ArrowRight');
      const second = await middle();
      expect(first !== second, 'it did not slide');
      await shot('00f-centre-stage');
      await $('centre-done').click();
      await until('it is gone', async () => (await middle()) !== second);
      await undo('Done');
      await until('it is back', async () => (await middle()) === second);
    });

    await step('While a chat is carried the tools come up, and letting go on one moves it there', async () => {
      await page.goto(`${BASE}/continue?chat=${encodeURIComponent(small.replace('chat-', ''))}`);
      await $('centre-card').getByText('Fix the basket total').first().waitFor();
      await drag(page, $('centre-card'), { x: 820, y: 480 }, undefined, false);
      const to = await $('place-tab-codex').boundingBox();
      expect(to.y + to.height <= 900, 'Codex is still below the edge');
      await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
      await shot('00g-carried');
      await page.mouse.up();
      expect((await started()).args.at(-1).startsWith('You are taking over a task from'), 'not handed on');
    });

    await step('All chats has every tool and account, and each has its own list', async () => {
      await $('place-chats').click();
      for (const id of [small, long, other, `chat-codex:${codex}`]) await $(id).waitFor();
      await shot('00h-all-chats');
      await $('place-tab-claude-code-2').click();
      await $(small).waitFor({ state: 'detached' });
      expect((await page.locator('.chat').count()) === 1, 'more than the second account’s own chat');
      await $('place-tab-claude-code-2').click();
      await $('find-chat').fill('discount rules');
      await $(small).waitFor({ state: 'detached' });
      await $(`chat-codex:${codex}`).waitFor();
      await $('find-chat').fill('');
      await $(small).waitFor();
    });

    await step('Resume opens that chat again, in its folder and its account', async () => {
      await $(other).getByTestId('resume').click();
      const t = await started();
      expect(t.args.includes('--resume') && t.args.some((a) => a.includes('00000000-0000-4000-8000-000000000003')), `not that chat: ${t.args.join(' ')}`);
      expect(/\.claude-2$/.test(t.env.CLAUDE_CONFIG_DIR ?? ''), 'not that account');
      await escapeAtOnce('[role=dialog]', () => $(other).getByTestId('resume').click());
    });

    await step('A long chat asks whether to compact it first, and then takes all of it along', async () => {
      await $(long).getByTestId('move').click();
      await $('move-to-codex').click();
      await page.getByRole('dialog').getByText('313k tokens').waitFor();
      await shot('00a-compact-first');
      await $('move-compact').click();
      const t = await started();
      expect(t.args.at(-1).startsWith('You are taking over a task from'), `no hand-over: ${t.args.at(-1).slice(0, 80)}`);
      // The folder it was told to read: the chat moved before this one has a folder there too.
      const dir = /\/carried\/([\w-]+)/.exec(t.args.at(-1))?.[1];
      expect(dir && fs.existsSync(inHome(`.config/t-cap/carried/${dir}/full/1.md`)), 'the whole chat isn’t there');
    });

    await step('Company work asks before it goes to another account', async () => {
      await $('your-tools').click();
      await $('tool-claude-code').getByTestId('company').click();
      await until('Claude is marked', async () => (await api('/api/tasks')).places.find((p) => p.id === 'claude-code').work === true);
      await shot('00b-your-tools');
      await page.keyboard.press('Escape');
      await $(small).getByTestId('move').click();
      await $('move-to-claude-code-2').click();
      await $('leaves-work').waitFor();
      await page.keyboard.press('Escape');
    });

    await step('A new task starts in the tool you pick, with what you typed', async () => {
      await $('new-task').click();
      await $('task-text').fill('Write the tests for the basket');
      await $('task-place-codex').click();
      await shot('00c-new-task');
      await $('task-start').click();
      expect((await started()).args.at(-1) === 'Write the tests for the basket', 'something else was asked');
      await page.emulateMedia({ reducedMotion: null });
    });
  });

  // ───────────── my tools ─────────────
  // These change files, so they only run on the made-up home of the server started above.

  if (!process.env.BASE_URL) await part('tools', async () => {
    const SKILL = '.gemini/config/skills/deploy/SKILL.md';
    /** Every file and folder in the made-up home, without T-Cap's own folder. */
    const all = (rel = '') =>
      Object.fromEntries(
        fs.readdirSync(inHome(rel), { withFileTypes: true }).flatMap((e) => {
          const r = rel ? `${rel}/${e.name}` : e.name;
          return r === '.config/t-cap' ? [] : e.isDirectory() ? [[r, 'a folder'], ...Object.entries(all(r))] : [[r, readHome(r)]];
        }),
      );
    const AS_IT_WAS = JSON.stringify(all());
    const isThere = (rel, there) => until(`${rel} should ${there ? 'be there' : 'be gone'}`, async () => (readHome(rel) !== null) === there);

    await step('My tools: every AI tool is a column, everything in them is a row', async () => {
      await page.goto(`${BASE}/tools`);
      for (const id of ['head-claude-code', 'head-codex', 'head-antigravity', 'head-opencode', 'gear-mcp:files', 'gear-skill:deploy', 'gear-skill:tidy', 'gear-mcp:docs', 'tcap-row']) await $(id).waitFor();
      await $('plug-skill:deploy-claude-code').waitFor();
      await $('socket-skill:deploy-antigravity').waitFor();
      expect(!(await page.content()).includes('made-up-key'), 'a key is on the page');
      await shot('01-my-tools');
    });

    await step('A skill dragged onto a tool is written there word for word, and Undo takes it away', async () => {
      await drag(page, $('gear-skill:deploy'), $('rail-antigravity'), () => shot('01a-holding-a-skill'));
      await isThere(SKILL, true);
      expect(readHome(SKILL) === readHome('.claude/skills/deploy/SKILL.md'), 'it changed on the way');
      await $('plug-skill:deploy-antigravity').waitFor();
      await shot('01b-it-is-there');
      await undo('deploy is in Antigravity');
      await isThere(SKILL, false);
      await $('socket-skill:deploy-antigravity').waitFor();
      // Undone from the notice: Ctrl+Z must not try to undo the same move again.
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(400);
      expect(!(await page.getByText(/undone already/).count()), 'Ctrl+Z tried to undo it twice');
    });

    await step('A click on an empty block does the same; dragged off, it is gone; Ctrl+Z brings it back', async () => {
      await $('socket-skill:deploy-antigravity').click();
      await isThere(SKILL, true);
      await $('plug-skill:deploy-antigravity').waitFor();
      await page.waitForTimeout(500); // it fills in first; until then a press goes through it
      const head = await $('tools-heading').boundingBox();
      await drag(page, $('plug-skill:deploy-antigravity'), { x: head.x + 20, y: head.y + 10 });
      await isThere(SKILL, false);
      await $('socket-skill:deploy-antigravity').waitFor();
      expect(readHome('.claude/skills/deploy/SKILL.md') !== null, 'the original went too');
      await page.keyboard.press('Control+z');
      await isThere(SKILL, true);
      await $('plug-skill:deploy-antigravity').waitFor();
    });

    await step('Ctrl+Z while T-Cap doesn’t answer: it says so, and the next one takes back the same change', async () => {
      await page.route('**/api/toolbox/undo', (r) => r.abort('connectionrefused'), { times: 1 });
      await page.keyboard.press('Control+z');
      await page.getByText('T-Cap doesn’t answer. Check that it is still running, then try again.').waitFor();
      await isThere(SKILL, true);
      await page.keyboard.press('Control+z');
      await isThere(SKILL, false);
      await page.keyboard.press('Control+Shift+z');
      await isThere(SKILL, true);
      await $('plug-skill:deploy-antigravity').waitFor();
    });

    await step('Connect puts T-Cap itself in a tool, and the same button takes it out', async () => {
      const servers = (rel) => JSON.parse(readHome(rel) ?? '{}').mcpServers ?? {};
      await $('connect-antigravity').click();
      await $('connected-antigravity').waitFor();
      expect((await $('saves-antigravity').getAttribute('aria-checked')) === 'true', 'a tool you connect should also save by itself where you stop');
      await $('saves-antigravity').click();
      await page.locator('[data-testid="saves-antigravity"][aria-checked="false"]').waitFor();
      const at = servers('.gemini/config/mcp_config.json')['t-cap'];
      expect(at?.args?.includes('antigravity') && fs.existsSync(at.args[0]), `not something the tool can start: ${JSON.stringify(at)}`);
      await shot('01c-connected');
      await $('connected-antigravity').click();
      await $('connect-antigravity').waitFor();
      expect(!servers('.gemini/config/mcp_config.json')['t-cap'], 'it is still in the file');
      expect(readHome('.codex/config.toml') === '# mine\nmodel = "gpt-5"\n', 'a tool nobody touched was changed');
    });

    await step('A tool server goes into OpenCode’s settings, comments and all, and Undo is exact', async () => {
      const file = '.config/opencode/opencode.jsonc';
      await $('socket-mcp:docs-opencode').click();
      await until('OpenCode has docs', async () => (readHome(file) ?? '').includes('https://example.com/mcp'));
      expect(readHome(file).includes('// My usual one') && readHome(file).includes('// slow'), 'a comment is gone');
      await $('plug-mcp:docs-opencode').waitFor();
      await undo('docs is in OpenCode');
      await until('OpenCode’s settings are as they were', async () => readHome(file) === OPENCODE);
    });

    const RULES = { claude: '.claude/rules/t-cap.md', codex: '.codex/AGENTS.md', antigravity: '.gemini/config/rules/t-cap.md', opencode: '.config/opencode/t-cap-rules.md' };
    const says = (rel, words, there = true) => until(`${rel} should ${there ? '' : 'not '}say “${words}”`, async () => (readHome(rel) ?? '').includes(words) === there);
    const CODEX = readHome(RULES.codex);

    await step('A rule written once is in every tool, next to what you wrote yourself', async () => {
      await $('new-rule').click();
      await $('rule-title').fill('Run the tests first');
      await $('rule-text').fill('Before you say a change is done, run the tests.');
      await shot('01d-new-rule');
      await $('save-rule').click();
      for (const f of Object.values(RULES)) await says(f, 'Before you say a change is done, run the tests.');
      expect(readHome(RULES.codex).startsWith(CODEX), 'the person’s own words were changed');
      for (const t of ['claude-code', 'codex', 'antigravity', 'opencode', 't-cap']) await $(`plug-rule:run-the-tests-first-${t}`).waitFor();
      await page.waitForTimeout(1200);
      await shot('01e-a-rule-everywhere');
    });

    await step('Changed in one place, changed in all; off in one tool stays on in the others; Ctrl+Z', async () => {
      await $('gear-rule:run-the-tests-first').click();
      await $('gear-sheet').waitFor();
      await shot('01f-a-rule-up-close');
      await $('edit-rule').click();
      await $('rule-text').fill('Run every test, every time.');
      await $('save-rule').click();
      for (const f of Object.values(RULES)) await says(f, 'Run every test, every time.');
      await page.keyboard.press('Control+z');
      for (const f of Object.values(RULES)) await says(f, 'Before you say a change is done, run the tests.');
      await page.waitForTimeout(500);
      await $('plug-rule:run-the-tests-first-codex').click();
      await until('Codex has its own words back', async () => readHome(RULES.codex) === CODEX);
      await says(RULES.claude, 'Run the tests first');
      await $('socket-rule:run-the-tests-first-codex').click();
      await says(RULES.codex, 'Run the tests first');
    });

    await step('Bring in what you have: tick a part of CLAUDE.md, and the other tools get it', async () => {
      await $('bring-in').click();
      await $('own-rules').getByText('Tabs, not spaces.').click();
      await shot('01g-bring-in');
      await $('add-own-rules').click();
      await says(RULES.codex, 'Tabs, not spaces.');
      await says(RULES.antigravity, 'Tabs, not spaces.');
      // Claude Code reads it in CLAUDE.md already.
      expect(!readHome(RULES.claude).includes('Tabs'), 'Claude Code got it twice');
      expect(readHome('.claude/CLAUDE.md') === '# Mine\n\nUse pnpm, never npm.\n\n## Style\n\nTabs, not spaces.\n', 'the person’s own file was changed');
    });

    await step('A rule an AI tool suggests waits for you, and only then is it one', async () => {
      const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': 'antigravity/1' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'suggest_rule', arguments: { title: 'Ask before you delete', text: 'Say what goes, and wait.', why: 'You said so in the chat' } } }) });
      expect(r.ok && !(await r.text()).includes('"isError":true'), 'suggest_rule failed');
      await $('waiting-rules').getByText('Ask before you delete').waitFor();
      for (const f of Object.values(RULES)) await says(f, 'Ask before you delete', false);
      await shot('01h-a-suggested-rule');
      await $('accept-rule').click();
      for (const f of Object.values(RULES)) await says(f, 'Say what goes, and wait.');
      await $('waiting-rules').waitFor({ state: 'detached' });
    });

    await step('Deleted everywhere, the files are as they were', async () => {
      for (const slug of ['run-the-tests-first', 'style', 'ask-before-you-delete']) {
        await $(`gear-rule:${slug}`).click();
        await $('delete-rule').click();
        await $(`gear-rule:${slug}`).waitFor({ state: 'detached' });
      }
      expect(readHome(RULES.codex) === CODEX, 'Codex’s file is not as it was');
      expect(['claude', 'antigravity', 'opencode'].every((t) => readHome(RULES[t]) === null), 'T-Cap’s own files are still there');
      expect(readHome('.config/opencode/opencode.jsonc') === OPENCODE, 'OpenCode’s settings are not as they were');
    });

    await step('Take T-Cap out of all my tools: it says what goes, and every file is as before T-Cap', async () => {
      await $('connect-claude-code').click();
      await $('connected-claude-code').waitFor();
      await $('connect-opencode').click();
      await $('connected-opencode').waitFor();
      await $('socket-skill:deploy-codex').click();
      await $('plug-skill:deploy-codex').waitFor();
      await $('new-rule').click();
      await $('rule-title').fill('Small commits');
      await $('save-rule').click();
      await $('plug-rule:small-commits-codex').waitFor();
      await $('take-out').click();
      await $('out-plan').getByText('Small commits, in Claude Code, Codex, Antigravity and OpenCode').waitFor();
      await shot('01i-take-t-cap-out');
      await $('out-go').click();
      await page.getByRole('dialog', { name: 'T-Cap is out of all your tools' }).waitFor();
      await shot('01j-t-cap-is-out');
      const now = all();
      const other = Object.entries(JSON.parse(AS_IT_WAS)).filter(([f, was]) => now[f] !== was).map(([f]) => f);
      expect(!other.length, `not as before: ${other.join(', ')}`);
      expect(JSON.stringify(Object.keys(now).sort()) === JSON.stringify(Object.keys(JSON.parse(AS_IT_WAS)).sort()), 'something was left behind');
      await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
      await $('connect-claude-code').waitFor();
    });
  });

  // ───────────── shared memory ─────────────

  if (!process.env.BASE_URL) await part('memory', async () => {
    await step('Where did I stop? Saved in Claude Code, T-Cap closed and started again, read in Antigravity', async () => {
      const home = path.join(temp, 'home-2');
      for (const d of ['.claude', '.gemini/config']) fs.mkdirSync(path.join(home, d), { recursive: true });
      const PORT = String(await freePort());
      const env = { ...process.env, PATH: '', PORT, T_CAP_PUBLIC_URL: `http://127.0.0.1:${PORT}`, T_CAP_DATA_DIR: path.join(temp, 'data-2'), T_CAP_TOKEN: '', T_CAP_SYNC_HOME: home, T_CAP_CONFIG_DIR: path.join(home, '.config', 't-cap') };
      let tcap = await serve(env);
      try {
        for (const tool of ['claude-code', 'antigravity']) {
          const r = await fetch(`http://127.0.0.1:${PORT}/api/toolbox/connect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool }) });
          expect(r.ok, `connect ${tool}: ${await r.text()}`);
        }
        const entry = (file) => JSON.parse(fs.readFileSync(path.join(home, file), 'utf8')).mcpServers['t-cap'];
        const claude = await asTool(home, entry('.claude.json'), 'claude-code', [['remember', { title: 'Checkout page', body: 'Done: the cart.\nNext: the discount code field.', type: 'project', project: 'shop', handoff: true }]]);
        expect(claude.tools.includes('remember'), `no memory tools: ${claude.tools}`);
        const ask = ['search_memory', { query: 'where did I stop', project: 'shop' }];

        tcap.kill();
        await ended(tcap);
        const closed = await asTool(home, entry('.gemini/config/mcp_config.json'), 'antigravity', []);
        expect(/not available in this session/.test(closed.hello.instructions), `T-Cap is closed, and the tool isn’t told: ${closed.hello.instructions}`);

        tcap = await serve(env);
        const { said } = await asTool(home, entry('.gemini/config/mcp_config.json'), 'antigravity', [ask]);
        expect(said[0].includes('Next: the discount code field.') && /claude/i.test(said[0]), `Antigravity heard: ${said[0]}`);
      } finally {
        tcap.kill();
      }
    });

    await step('Shared memory: what a tool saved is there to read, and Delete takes it away', async () => {
      await api('/api/memory', { method: 'POST', body: JSON.stringify({ title: 'The staging server', body: 'It restarts at night.', type: 'project', project: 'shop' }) });
      await page.goto(`${BASE}/tools`);
      await $('open-memory').click();
      const box = page.getByRole('dialog', { name: 'Shared memory' });
      await box.getByText('The staging server').click();
      await box.getByText('It restarts at night.').waitFor();
      await shot('02-shared-memory');
      await box.getByRole('button', { name: 'Delete', exact: true }).click();
      await box.getByRole('button', { name: 'Delete it for good?' }).click();
      await box.getByText('Nothing yet.').waitFor();
      expect(!(await api('/api/memory')).length, 'it is still saved');
    });
  });

  // ───────────── every page, dark and narrow ─────────────

  await part('pages', async () => {
    await step('Every page fits a phone, and shows in the dark', async () => {
      await fits({ tasks: '/', continue: '/continue', chats: '/chats', tools: '/tools', memory: '/tools?memory' });
    });
  });

  await step('No browser errors', async () => {
    expect(!errors.length, errors.slice(0, 5).join('\n'));
  });

  await browser.close();
  server?.kill();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed. Screenshots in ${SHOTS}`);
  if (failed.length) {
    for (const e of errors) console.log('   ', e);
    process.exit(1);
  }
}

process.on('exit', () => {
  server?.kill();
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
});
(asked.length || process.env.BASE_URL ? main() : sideBySide()).catch((e) => {
  console.error(e);
  server?.kill();
  process.exit(1);
});
