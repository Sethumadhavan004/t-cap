# T-Cap

Every chat you have in Claude Code, Codex, Antigravity and OpenCode, in one small window. Open it, go on with one where you like, and it is out of your way again.

![Three screens of T-Cap: your tools around the chat to go on with, the next one with the choice to open it in a terminal or VS Code, and the list of all chats](docs/pictures/window.jpg)

It is for people who use more than one AI coding tool, or more than one account: a company plan and a private one, a tool that is at its limit, a key for another company's model.

## Start

You need [Node.js](https://nodejs.org) 22.18 or newer, or 24.11 or newer.

```bash
git clone https://github.com/Sethumadhavan004/t-cap.git
cd t-cap
npm install
```

```bash
npm start
```

The first start takes about a minute. T-Cap finds the tools you have. It needs no account and no key, and looking changes nothing.

It stays on in the background, so closing the window or the terminal doesn't end it. `npm start` opens the window again; `npm stop` closes T-Cap.

**On Windows, give it a key:**

```bash
npm run shortcut
```

Then **Ctrl+Alt+T** opens T-Cap from anywhere, and it is in your Start menu.

## First, let it see everything

T-Cap can only share what it can see. Do this once, and every tool can go on with the work of every other:

1. **Your tools:** tick every tool and account you use. Their chats appear by themselves, old ones too. There is nothing to import, and new ones keep coming in.
2. **Mark your company account** as one, in the same place. Then its chats never go to another tool without your yes. What a tool saves to the shared memory is for all of them, so don't connect the company account if that is a problem.
3. **Tick *My tools may read each other's chats*,** also there, if you want to ask for a chat from inside another tool.
4. **My tools:** press **Connect** under each tool, then close that tool and open it again. It only notices T-Cap when it starts.
5. **Bring your old notes:** if Claude Code has notes about your projects, click **Memory** (or the number of notes) on *My tools* and press **Bring them here**.

**Something is missing? It is most likely one of these, not a bug:**

- The tool isn't ticked, isn't connected, or was open when you connected it.
- The chat isn't on this computer. Chats from a website, a cloud task or another computer can't be read.
- It belongs to a company account. Only you can move those, in T-Cap.
- T-Cap is closed. Start it with `npm start`.

**What never comes along:** a tool's private thinking, anything that looks like a key, and what commands printed in Antigravity's app, which keeps that locked.

## What you do with it

1. **Go on where you stopped.** In the middle is the chat that takes the least to finish: one that asked you something, has a step left, or stopped at a limit. **Resume** asks where: a terminal, VS Code, or the Claude or Codex app if you have it. The window closes by itself once the chat is open. *Continue* has the next few, *All chats* finds the older ones.
2. **Move a chat to another tool or account.** Press **Move**, or drag the chat onto a tool, and it goes on there with everything that was said and done. T-Cap asks first when it is very long, or when it is company work.
3. **Use two accounts side by side.** T-Cap finds a second Claude Code folder by itself. Under **Your tools** you add another account, or another company's model, such as DeepSeek in Claude Code, and untick what you don't use.
4. **Give every tool the same rules, skills and tool servers.** On *My tools*, a filled block means "it's there". Drag a thing onto a tool, and it is there in that tool's own format. **Ctrl+Z** takes it back.
5. **Let your tools share a memory.** Press **Connect** on *My tools*. What one tool learned about your project, the others can look up. You can ask in the chat, too: "use T-Cap and get my deploy skill from Claude Code".
6. **Go on with any task, in any tool, without leaving it.** Under **Your tools**, tick *My tools may read each other's chats*. Then say in Codex: "use T-Cap, go on with the basket task from Claude", and it reads all of it. Chats of a company account stay out of this.

![My tools: a row for each skill, a column for each tool, and a filled block where a tool has it](docs/pictures/my-tools.jpg)

**Everything works from the keyboard.** **Enter** resumes, **1** to **4** change the page, **Ctrl+K** finds a chat, **Esc** closes the window.

**Not for you?** *My tools → Take T-Cap out of all my tools* puts every tool back to how it was. So does this, also when T-Cap isn't running:

```bash
node ~/.config/t-cap/t-cap-sync.mjs remove
```

## What works, and what doesn't yet

| | How far it is |
|---|---|
| The chats of Claude Code, Codex, Antigravity and OpenCode in one place | Works, on real chats of all four (Windows). From Antigravity's app T-Cap reads what was said and planned, but not what its commands printed: the app locks that. Cursor's and Gemini CLI's chats aren't read yet |
| Resume in a terminal | Works on Windows. **Never tried on macOS or Linux;** if no window opens, T-Cap shows the line to paste |
| Resume in VS Code | Works with the real VS Code (Windows, January 2027). The first time, T-Cap adds a small helper to it. In a folder VS Code doesn't know, it first asks whether you trust it |
| Resume in the Claude app | Built after Claude Code's documentation (version 2.1.285 or newer), for the account in `~/.claude`. **Not yet tried with the real app** |
| Resume in the Codex app | Built after its documentation. **Not yet tried** |
| Chats of Antigravity's app | Resume opens the app. It has no way to open one chat from outside, so you pick it there |
| Moving a chat to another tool or account | Works from Claude Code to the real Codex, Antigravity, OpenCode and a second Claude account: each knew facts from the beginning, the middle and the end. Moving out of the other three is only tested with made-up chats |
| DeepSeek in Claude Code or OpenCode | Built after DeepSeek's documentation. **Not yet tried with a real key** |
| Rules, skills, tool servers, agents and prompts into your tools, with undo | Works with Claude Code, Codex, OpenCode and Antigravity, but T-Cap's rules weren't tried in Antigravity. **Cursor and Gemini CLI were never tried for real:** for them we follow the documentation |
| Rules in Cursor | You copy them by hand. Cursor keeps them in its own settings, where no program can put them |
| Memory that all your tools share | Works |
| A tool that fetches another one's chat when you ask it to | Works. Tried with the real Claude Code and Codex, and made-up chats. Not yet with Antigravity and OpenCode |
| Antigravity saving by itself where you stopped | Works with the real `agy` (Windows). Its app reads the same settings, by Google's documentation; **not yet tried there**. The other tools save it when you ask |
| The small window | Chrome, Edge or Brave. Without one of them, T-Cap opens in your usual browser |
| Windows | Every change is tested on it, and on Linux. macOS isn't |

## Good to know

- **Your data stays with you.** T-Cap reads your chats on your computer and sends nothing home. What it keeps itself is in the folder `data`.
- **Moving a chat sends it to the company behind the next tool,** as if you had told that tool everything yourself. Mark a company account under **Your tools**, and T-Cap asks before.
- **Only you can reach it.** T-Cap answers on `localhost`, and refuses calls from websites you visit.
- **It writes into a tool only when you put something there.** Only its own part, with a copy of the file first.

## More

- [How it works, in detail](docs/REFERENCE.md): what is read and written where, memory, all settings, how it is built
- [Security](SECURITY.md): what T-Cap can reach, and what it can't
- [What changed](CHANGELOG.md)
- [Helping with it](CONTRIBUTING.md): most wanted is someone who tries it on a Mac

## Working on T-Cap

```bash
npm run dev
```

starts the server on `:4317` and the page on `http://localhost:5173`, and both follow your changes. Before a push: `npm run typecheck`, `npm test`, `npm run build`. `npm run e2e` then drives the real page in a browser. [CLAUDE.md](CLAUDE.md) has the rules for the code.

## Licence

[Apache 2.0](LICENSE). Use it, change it and share it, also at work. The libraries it uses have [their own licences](THIRD-PARTY-LICENSES.txt).

T-Cap is a project of its own. It isn't made by, or connected to, the companies behind the tools it works with. Their names belong to them.
