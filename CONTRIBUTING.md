# Helping with T-Cap

Thank you for looking at this. Small, finished changes are the easiest to take in.

- **Something doesn't work?** Open an issue: what you did, what happened, what you expected, your system and which tool it was about. Leave out the text of your chats, and every key.
- **Found a security problem?** Not in an issue, please. [SECURITY.md](SECURITY.md) says how.
- **An idea?** Open an issue before you build it. T-Cap does one thing, and stays small on purpose.
- **Trying what the README calls "not yet tried"** helps a lot, above all on a Mac. Tell us what you saw, also when it just works.

## Changing the code

[CLAUDE.md](CLAUDE.md) has the layout and the rules, for people as well as for coding tools. Before you open a pull request, all three of these pass:

```bash
npm run typecheck
npm test
npm run build
```

A fix comes with a test that fails without it. Tests never touch the settings of a real tool: they use a made-up home folder. If you added or updated a library, run `npm run licenses` too.

What you send in is under the same licence as T-Cap, Apache 2.0 (section 5 of the [licence](LICENSE)). There is nothing to sign.
