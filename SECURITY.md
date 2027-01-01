# Security

## Reporting a problem

Please don't open a public issue. Use GitHub's private vulnerability reporting for this repository. Include what you did, what happened and what you expected.

## What T-Cap can reach, and who can reach T-Cap

T-Cap runs on your own computer, as you. It reads the chats your coding tools keep there, writes into their settings when you ask, and opens them in a terminal. This is the contract. A change that moves something in it needs a test and a line in the changelog.

| Who | What they can do |
|---|---|
| **You**, in T-Cap's window | Everything |
| **Your coding tools**, once you press *Connect* | Read and write your shared memory. See what your other tools have, copy a thing from one tool to another by its name, and undo that. Suggest a rule. **Read each other’s chats only after you ticked that** under *Your tools*, and never those of a company account. Nothing else |
| **Other programs on your computer** | What you can, as with every program you run. Set `T_CAP_TOKEN`, and T-Cap asks for it |
| **Websites** you visit | Nothing. T-Cap refuses requests from other sites, and without a token it only answers to `localhost` names, and not when a proxy says that the request comes from another computer |
| **Other computers** | Nothing, unless you set `HOST`. Then set `T_CAP_TOKEN` too |

T-Cap is made for one person. It has no roles, so don't share one between people.

## Your chats

- **T-Cap only reads them:** the files in which Claude Code, Codex, Antigravity and OpenCode keep their chats, and the search index of Antigravity's app.
- **What takes the least to finish** is worked out on your computer from how each chat ended, without a model. T-Cap keeps one thing of its own: which chats you marked as done.
- **Moving a chat** writes a copy to `~/.config/t-cap/carried`, readable only for you, and tells the next tool to read it. **So the chat, the code in it and the project's instructions go to the company behind that tool.** Mark an account as a company account, and T-Cap asks before its work goes to one that isn't. Things that look like keys are taken out of the copy, but not when a chat goes to another account of the same tool: that takes over the chat's own file. A copy is deleted after 30 days.
- **The next tool reads it as a chat between you and another tool.** A web page or a file that talked one tool into something is in there too, as it would be if you resumed the chat itself.
- **A tool can bring a chat over by itself** when you ask it to (“use T-Cap, go on with the basket task”), once you ticked *My tools may read each other’s chats*. That is the same copy as for a move, without keys, and it goes to the company behind the tool that asks. A web page or file could talk a tool into asking, so leave the tick off if your chats hold what no other company may see, and mark company accounts.
- **A key of yours for another company's model** goes to that company, in the surroundings of the one tool you start with it. A model without an address of its own for Claude Code goes through T-Cap, with a token instead of the key.

## Opening a chat

- **In a terminal.** What to start isn't on its command line, which other programs can read. There is only a ticket, which works once, for one minute (ten when you have to paste the line yourself, or when VS Code opens it). The route that takes it needs no token, because the ticket is the proof.
- **In VS Code.** VS Code can't be told from outside to open a terminal. So the first time you pick it, T-Cap adds a helper of its own to VS Code, `t-cap.t-cap-terminal`. T-Cap leaves a note in `~/.config/t-cap/vscode`, readable only for you: the project's folder, a title, and the line with the ticket. The window with that folder open takes the note, deletes it and opens the terminal. The helper reads nothing else, sends nothing anywhere, and does nothing in a folder you haven't told VS Code you trust. Whoever can write in that folder can already start programs as you. To remove it, uninstall *T-Cap terminal* under Extensions.
- **In the Claude app,** through Claude Code's own `--desktop`. In the Codex app, through its own kind of link.

## The background

- **T-Cap stays on** after you close its window, so your tools can look things up in it. `npm stop` closes it. It doesn't start with your computer.
- **`POST /api/stop`** is how `npm stop` does that. It is guarded like everything else, so a website can't close T-Cap.
- What T-Cap prints is in `t-cap.log` in its data folder, without keys and without what your chats say.

## What T-Cap writes in your tools' files

- **Only what you asked for, and only its own part.** One entry in a settings file, one marked part in an instructions file, or a file or folder of its own. The rest of a file stays as it was, to the byte.
- **A copy first.** Before the first change to a file that isn't T-Cap's own, the file as it was goes to `~/.config/t-cap/originals`, and the notice says so. Whatever a move replaces is kept in `~/.config/t-cap/moves`. Settings files can hold keys, so these copies can too: only you can read them, and they never leave the computer.
- **All or nothing.** If the disk is full, a file is read-only, another program writes it at the same moment, or it has a mistake in it, T-Cap says what to do and leaves everything as it was. A file marked read-only is never replaced, also where the system would allow it.
- **Out again, completely.** *My tools → Take T-Cap out of all my tools*, or `node ~/.config/t-cap/t-cap-sync.mjs remove`, which needs no running T-Cap. Your tools are as before, but for what you changed yourself. T-Cap's own folder stays, with the copies, until you delete it.
- **A key in a tool server's command or address is shown as dots,** on the page, in the history and to a model: `--api-key …`, `-e TOKEN=…`, `Authorization: Bearer …`, `postgresql://me:password@…`, `?token=…`. T-Cap finds the usual ways to write one (`lib/hide-keys.ts`), not every way there is. `env` and headers are the place for keys.

## What a connected tool can do

- **`put_in_tool`** only copies something that goes by the name it was asked for. It never guesses from words in a description. A tool server is a command that then runs on your computer, and it can only copy one that another tool of yours already has.
- **Rules** (what every tool of yours should always do): a model can read them and can *suggest* one with `suggest_rule`, nothing more. A suggestion is kept in T-Cap, shown to you in full as plain text, and no tool sees it until you accept it, in the words you were shown. `put_in_tool` and `undo_last_move` refuse to touch rules, so a web page that talks a model into something can't switch a rule on, off or back. A suggestion can't point at a file with `@`, invisible characters are taken out, and at most 20 can wait.
- **Memory** is one place for all your tools, so what one writes, the others read. Things that look like keys are taken out before a note is stored.

## Saving by itself where you stop (Antigravity)

When an answer ends, Antigravity starts T-Cap's client, which reads that chat's own file on your computer and saves a note: your last questions, the last answer, the names of the files that changed, and what is left on its task list. *Connect* switches it on and says so. It doesn't open your project's files, but an answer can quote from them.

- **What stays out:** chats outside a project folder, subagents' chats, and things that look like keys. A secret that doesn't look like one stays in.
- **While T-Cap is closed,** the note waits in `~/.config/t-cap/waiting`, readable only for you, and only ever goes to the T-Cap it was meant for.
- **It can't steer the tool.** The client always answers that the tool may stop, also when something goes wrong.

## The data folder

- **Your notes and rules are in `events.jsonl` as plain text,** and keys are encrypted, next to the key that opens them. Whoever can read the folder can read all of it, so T-Cap makes it readable only for you. A folder that was there before keeps the rights it has. With `T_CAP_SECRET_KEY`, the key that opens the keys isn't in the folder.
- **What you delete is taken out of the file,** not hidden. T-Cap writes the file anew without it, within a day. Backups you made and what was sent to a model's company are out of reach. On the disk itself the old file is deleted, not overwritten.

## What a change has to come with

- **A new API route** must be added to the table in `apps/server/test/permissions.test.ts`. The test fails until it is.
- **A security fix** comes with a test that fails without the fix.
- **Anything a tool can now reach** gets a line above.
