/** What an event of this type makes stale (used by useLiveEvents in hooks.ts). */
const INVALIDATE: [RegExp, string[][]][] = [
  [/^Provider/, [['presets'], ['tasks']]],
  // My tools shows T-Cap's own things beside what your tools have.
  [/^(ToolboxChanged|(Rule|Agent|Skill|Prompt|McpServer)(Created|Updated|Deleted))$/, [['toolbox']]],
  [/^Memory/, [['memory']]],
];

/** The query keys an event of this type makes stale. */
export const staleKeys = (type: string): string[][] => INVALIDATE.flatMap(([re, keys]) => (re.test(type) ? keys : []));
