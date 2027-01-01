# Working on T-Cap

T-Cap is for people who use more than one AI coding tool or account (Claude Code, Codex, Antigravity, OpenCode,
Cursor). It is one small window with every chat they have: open it, go on with one in a terminal, VS Code or the
tool's own app, or move it to another tool, and it is gone again. It also shares their rules, skills, tool servers
and memory between the tools, each in its own format.

It is for one person on their own computer, and does this one thing. Parts for teams, for running agents and for
comparing models were tried and taken out on purpose. Talk about it in an issue before you add something of that size.

## Layout

- `scripts/t-cap.mjs`: `npm start`, `npm stop`, `npm run shortcut`. Starts T-Cap in the background and opens the window.
- `packages/shared`: types used by both sides.
- `apps/server`: Fastify, event log in JSONL, vitest. `src/toolbox/` is the sharing engine (`tools.ts` where each
  tool keeps things, `toolbox.ts` the moves and undo, `gear-tools.ts` the same moves as MCP tools). It also ships
  as one file, `dist/t-cap-sync.mjs`, that the tools start and that may only use Node.
- `apps/server/src/tasks/`: every tool's own chats (`chats.ts` reads them), what takes the least to finish (`next.ts`),
  a chat's checkpoints (`steps.ts`), handing one on (`carry.ts`), places and opening (`tasks.ts`). Where a chat opens:
  `terminal.ts` and `open-task.ts` (ships as `dist/t-cap-open.mjs`), `vscode.ts` and `vscode-extension.ts` (ships as
  `dist/t-cap-vscode.cjs`, the helper T-Cap puts in VS Code), `apps.ts` (the Claude and Codex apps).
- `apps/server/src/memory/`: notes, where you stopped, and the MCP server the tools talk to.
- `apps/web`: React 19, Vite, Tailwind v4, TanStack Query. Four pages: `/` is Tasks (four screens on one stage:
  `src/stage/`, read `docs/design/stage.md` first), `/continue`, `/chats` the full list, `/tools` My tools.
- `scripts/e2e.mjs`: the browser suite. CI runs it.

## Before every push

`npm run typecheck`, `npx vitest run`, `npm run build`. All pass, every time. Never weaken or skip a test to get
there. Run the two halves side by side if it is slow: `npx vitest run --shard=1/2` and `--shard=2/2`.

- A new API route goes in the table in `apps/server/test/permissions.test.ts`.
- A fix comes with a test that fails without it.
- Something an agent can newly reach gets a line in `SECURITY.md`.
- A new or updated library: `npm run licenses`. A test checks that none is missing.

## Rules that don't bend

- **Never touch a real tool's settings in a test or a check.** Use a made-up home: `T_CAP_SYNC_HOME`,
  `T_CAP_CONFIG_DIR`, and `T_CAP_DATA_DIR` for data.
- **Writing into someone's files:** only after they asked, only the part that is T-Cap's, everything else in the file
  byte for byte as it was, and undo puts it back exactly.
- **An API key goes only to the company that issued it.** Never log a key, a token or the text of a note.
- **Windows is a first-class target.** `path.join`, no shell syntax, and remember that npm-installed commands there
  are `.cmd` files, which `spawn` doesn't start on its own.
- Look up a vendor's current docs before relying on a path, a flag or a model name. Say in the code when it was checked.

## How it should feel

- Working and solid first, polish second. No threads, wires or cables on screen: a filled block means "it's there".
  The only lines are the short ones from a tool to its chats (`docs/design/stage.md`).
- Nothing to configure before it is useful. A new setting needs a reason a person would give.
- Words: short, plain sentences. No capitals for labels, no jargon, errors say what to do next.
- It opens small, does one thing and is gone. Look at every change at 480 pixels wide first.
- No samples. T-Cap opens on the person's own work.
