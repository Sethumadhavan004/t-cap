/**
 * The person's own surroundings, for what T-Cap opens on their screen: a terminal, VS Code. They need
 * everything the person has set, so this leaves out only what isn't theirs: T-Cap's own settings and
 * keys, and what marks a process as part of another program's session.
 *
 * (A program T-Cap runs by itself, without the person, gets much less: child-env.ts.)
 */
const OTHERS = /^(T_CAP_|VSCODE_|ELECTRON_|CLAUDECODE$|CLAUDE_CODE_|CLAUDE_PID$|npm_)/i;

let before: Set<string> | undefined;
/** Call this before reading a .env file: what comes from there is T-Cap's. */
export const remember = (): void => void (before = new Set(Object.keys(process.env)));

export function ownEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(source).filter(([k]) => !OTHERS.test(k) && (!before || before.has(k))));
}
