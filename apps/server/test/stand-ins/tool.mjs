/**
 * Stands in for Claude Code, Codex, OpenCode and Antigravity, so what T-Cap does with them can be
 * tested on every system without an account. T-Cap itself only asks them two things: their version,
 * and Claude Code who is signed in. `SLOW` in the home folder makes that take for ever.
 */
import fs from 'node:fs';
import path from 'node:path';

const [tool, ...args] = process.argv.slice(2);
if (args[0] === '--version') {
  const own = path.join(process.env.HOME, `version-${tool}`);
  console.log(fs.existsSync(own) ? fs.readFileSync(own, 'utf8') : { claude: '2.1.358 (Claude Code)', codex: 'codex-cli 0.172.0', opencode: 'opencode v2.4.2', agy: '1.6.3' }[tool]);
} else if (args[0] === 'auth') {
  if (fs.existsSync(path.join(process.env.HOME, 'SLOW'))) {
    fs.writeFileSync(path.join(process.env.HOME, 'asking'), String(process.pid));
    setInterval(() => {}, 1000);
  } else console.log('{"loggedIn":false}');
} else process.exitCode = 1;
