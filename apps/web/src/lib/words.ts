/** "Claude Code, Codex and Cursor" */
export const listed = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');
/** "1 file", "3 files" */
export const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
