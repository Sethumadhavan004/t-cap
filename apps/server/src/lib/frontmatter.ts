import YAML from 'yaml';

/**
 * YAML that someone else may have written. Without the library's pretty messages: it makes one for each
 * of ten thousand mistakes, which takes minutes, and its warnings put pieces of the file in the log.
 */
export function readYaml(text: string): any {
  try {
    return YAML.parse(text, { prettyErrors: false, logLevel: 'error' });
  } catch (e) {
    const at = (e as { pos?: number[] }).pos?.[0];
    throw at === undefined ? e : new Error(`${(e as Error).message} (line ${text.slice(0, at).split('\n').length})`);
  }
}

/** Longer than anyone's settings at the top of a file. Then it is read line by line. */
const MAX_TOP = 50_000;
const TOP = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/;
/** Split `---\nyaml\n---\nbody` (Markdown with YAML frontmatter, used by Claude Code, Cursor, Agent Skills). */
export function parseFrontmatter(text: string): { data: Record<string, any>; body: string } {
  const m = TOP.exec(text);
  if (!m) return { data: {}, body: text.trim() };
  let data: Record<string, any> = {};
  try {
    if (m[1].length > MAX_TOP) throw new Error('too long');
    data = (readYaml(m[1]) as Record<string, any>) ?? {};
  } catch {
    // Fall back to naive `key: value` lines (some tools write YAML-ish frontmatter).
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([\w-]+):\s*(.*)$/.exec(line);
      if (kv) data[kv[1]] = kv[2];
    }
  }
  return { data, body: m[2].trim() };
}

export function toFrontmatter(data: Record<string, unknown>, body: string) {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && v !== null && v !== ''));
  return `---\n${YAML.stringify(clean, { lineWidth: 0 }).trim()}\n---\n\n${body.trim()}\n`;
}

