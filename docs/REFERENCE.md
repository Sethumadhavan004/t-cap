# How T-Cap works, in detail

Start with the [README](../README.md). What T-Cap can reach, and what it can't, is in [SECURITY.md](../SECURITY.md).

## Where each tool keeps things

| | Chats T-Cap reads | Your skills go to |
|---|---|---|
| Claude Code | `~/.claude/projects`, and the same in a second account's folder | `~/.claude/skills` |
| Codex | `~/.codex/sessions` | `~/.agents/skills` |
| Antigravity | `~/.gemini/antigravity-cli`, and the index of its app in `~/.gemini/antigravity` | `~/.gemini/config/skills` |
| OpenCode | `~/.local/share/opencode/opencode.db` | `~/.config/opencode/skills` |
| Cursor | not yet | `~/.cursor/skills` |
| Gemini CLI | not yet | `~/.gemini/skills` |

Every one of them can also get rules, tool servers, agents and prompts, each in its own format. Codex and Antigravity have no folder for prompts, so a prompt becomes a skill there. Cursor keeps rules in its own settings, so you copy those by hand.

`apps/server/src/toolbox/tools.ts` has all the places, and when each was checked.

## Opening a chat

| Where | How |
|---|---|
| Terminal | T-Cap opens one in the chat's folder and starts the tool there, with the account the chat belongs to |
| VS Code | The same, in a terminal of the window that has the project open. The first time, T-Cap adds a small helper to VS Code |
| Claude app | `claude --desktop --resume`, for chats of the account in `~/.claude`. Needs Claude Code 2.1.285 or newer |
| Codex app | its own link, `codex://threads/…` |
| Antigravity's app | T-Cap opens the app. You pick the chat there |

T-Cap offers only what is on your computer, and puts what you picked last time first.

## What goes along when a chat moves

- **To another account of the same tool:** the chat's own file, so it goes on as if nothing happened.
- **To another tool:** a copy with every message, command and result, the pictures and the project's instructions. The next tool is told to read it first. A tool's hidden thinking isn't in it.
- **Long chats:** above 250,000 tokens, or above what the next tool can hold, T-Cap asks whether to compact. Compacting uses no AI, and the full chat goes along beside it, to look things up in.
- The copies are in `~/.config/t-cap/carried` and are deleted after 30 days.

## What takes the least to finish

*Tasks* and *Continue* put the easiest first: a question to you, then a chat whose tool is at its limit, one that was cut off, one with few steps left. Newer before older, and not three of one project in a row. It is worked out on your computer (`apps/server/src/tasks/next.ts`), and each card says why it is there. **Done** puts one away until something new is said in it.

## Another company's model in Claude Code or OpenCode

Under **Your tools → Another company's model**, pick the company and paste your key. It becomes one more place, with its own colour.

- **DeepSeek in Claude Code** and others that speak Claude Code's language: the tool talks to the company directly, with your key.
- **The rest go through T-Cap,** which translates. T-Cap speaks both languages, at `http://localhost:4317/v1` (OpenAI) and `http://localhost:4317/anthropic` (Anthropic). Without the token T-Cap gives to the tools it starts, these answer nobody.

## Memory: what one tool learned, the others know

Press **Connect** on *My tools*. Each tool then starts T-Cap's small client, `~/.config/t-cap/t-cap-sync.mjs`, which passes its questions on to T-Cap.

| A tool can | |
|---|---|
| `search_memory`, `read_memory` | Look things up |
| `find_chats`, `go_on_with_chat` | Look up a chat in another tool, and get all of it. Only after you ticked that under *Your tools*, and never a company account's |
| `remember` | Save a note, or where you stopped (`handoff: true`) |
| `whats_in_my_tools`, `get_from_tool` | See and use what your other tools have |
| `put_in_tool`, `undo_last_move` | Copy a thing into a tool, and take that back |
| `suggest_rule` | Suggest a rule. You decide |

- **Where you stopped travels too.** The next tool that looks up the same project gets your newest handoff first.
- **Claude Code's own notes** (`CLAUDE.md` files and its memory) can be brought in: *My tools → the number of notes → Bring it here*. Files that didn't change are skipped, and a note you edited in T-Cap stays as you wrote it.
- **Things that look like keys** are taken out before a note is stored.

From a terminal, also without the page:

```bash
node ~/.config/t-cap/t-cap-sync.mjs where           # where you stopped in this folder's project
node ~/.config/t-cap/t-cap-sync.mjs memory import   # bring in Claude Code's notes
node ~/.config/t-cap/t-cap-sync.mjs remove          # take everything of T-Cap's out of every tool
```

## Settings

You need none. They go in a file `.env` next to `package.json`, or in the environment.

| Variable | Default | What it does |
|---|---|---|
| `PORT` / `HOST` | `4317` / `127.0.0.1` | Where T-Cap listens. `HOST=0.0.0.0` opens it to your network |
| `T_CAP_TOKEN` | – | T-Cap asks for it. **Set it whenever others can reach the port** |
| `T_CAP_DATA_DIR` | `data` | T-Cap's own things: notes, rules, encrypted keys, its log |
| `T_CAP_ALLOWED_HOSTS` | – | More host names T-Cap answers to without a token, separated by commas |
| `T_CAP_ALLOWED_ORIGINS` | – | More web addresses that may call it, separated by commas |
| `T_CAP_PUBLIC_URL` | `http://HOST:PORT` | The address you open, when there is a proxy in front |
| `T_CAP_SECRET_KEY` | made by T-Cap | What the stored keys are encrypted with |
| `T_CAP_CHILD_ENV` | – | More variables the programs T-Cap starts may see, separated by commas. Names with `T_CAP_` never pass |
| `*_API_KEY` | – | Connects that company at the first start (see `.env.example`) |
| `T_CAP_CONFIG_DIR` | `~/.config/t-cap` | The client, copies of files before a change, and moved chats |
| `T_CAP_SYNC_HOME` | your home folder | Another home folder, for tests |

## How it is built

```
   the small window (React)          your coding tools
            │                               │ t-cap-sync.mjs, over MCP
            ▼                               ▼
┌─────────────────────────── T-Cap (Fastify) ───────────────────────────┐
│ tasks/      reads the chats, says what is next, moves and opens them   │
│ toolbox/    rules, skills and tool servers, in each tool's own format  │
│ memory/     notes and handoffs                                         │
│ api/        the routes, who may call them, and the two model languages │
└──────────────┬──────────────────────────────────────┬──────────────────┘
               ▼                                      ▼
     data/events.jsonl                     ~/.claude, ~/.codex, …
```

- **T-Cap's own things are a list of events** in `data/events.jsonl`: a note was written, a rule changed. What is there now is worked out from the list at the start. An old list still loads. There is no database to run.
- **Chats aren't copied into it.** T-Cap reads them where each tool keeps them, when you look.
- **Three small programs run outside T-Cap** and use nothing but Node: `t-cap-sync.mjs` (your tools start it), `t-cap-open.mjs` (runs in the terminal a chat opens in) and the helper in VS Code.
- **One T-Cap per data folder.** It locks the file, also against a second computer that shares the folder.
