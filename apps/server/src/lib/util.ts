import crypto from 'node:crypto';

export const now = () => new Date().toISOString();

export function shortId(prefix = '', bytes = 5): string {
  return prefix + crypto.randomBytes(bytes).toString('base64url').replace(/[-_]/g, '').toLowerCase().slice(0, 8);
}

/** The id of a memory note, for others than its owner. Before December 2026 it was made of the title. */
export const noteId = (id: unknown) => (/^mem-/.test(String(id)) ? `note_${crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 8)}` : (id as string));

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_]+/g, '-')
      .replace(/-+/g, '-')
      .slice(0, 48) || 'item'
  );
}

/** Slug that does not collide with `taken`: "reviewer", "reviewer-2", … */
export function uniqueSlug(name: string, taken: (id: string) => boolean): string {
  const base = slugify(name);
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}-${i}`)) return `${base}-${i}`;
}

/** Tool names must match ^[a-zA-Z0-9_-]{1,64}$ for every major provider. */
export function toolSafeName(s: string): string {
  return s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'tool';
}

/** Changed top-level keys between two objects (for "what changed" history). */
export function diffKeys(a: Record<string, any>, b: Record<string, any>, ignore: string[] = []): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => !ignore.includes(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

export function truncate(s: string, n: number) {
  return s.length > n ? s.slice(0, n) + `… [${s.length - n} more chars]` : s;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
