/**
 * Remove key-shaped secrets from free text before it is stored as memory.
 *
 * Memory is written by people and by tools, and imported from files people never meant to
 * publish (a CLAUDE.md with a key pasted into it). The existing redactor only looks at field
 * names in JSON; notes are prose, so this looks at the values themselves.
 *
 * It errs toward removing: a false positive costs a word in a note, a miss leaks a key to every
 * tool that searches memory.
 */
/** What the keys of the well-known companies look like. */
export const KEY_SHAPES: readonly RegExp[] = [
  // Private key blocks, whole.
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:(?!-----BEGIN )[\s\S])*?-----END [A-Z ]{0,40}PRIVATE KEY-----/g,
  // Vendor keys (the same shapes quick-connect recognises, plus common others).
  /\bsk-ant-[A-Za-z0-9_-]{16,}/g,
  /\bsk-or-[A-Za-z0-9_-]{16,}/g,
  /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{16,}/g,
  /\bsk-[A-Za-z0-9]{20,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bAQ\.[0-9A-Za-z_-]{20,}/g, // Google's newer keys
  /\bgsk_[A-Za-z0-9]{20,}/g,
  /\bxai-[A-Za-z0-9]{20,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  // T-Cap's own personal tokens.
  /\btcap_[A-Za-z0-9_-]{20,}/g,
  // JSON Web Tokens.
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

// Everything anyone writes goes through here, so no pattern may take the square of a text's length:
// "secret" and 200,000 spaces once stopped the server for three minutes. Hence the {0,20}.
/** `Authorization: Bearer x`, `api_key = x`, `"password": "x"`: keep the name, drop the value. */
const ASSIGNED = /\b(bearer|api[_-]?key|secret|access[_-]?token|auth[_-]?token|password|passwd|client[_-]?secret)(["']?\s{0,20}[:=]?\s{0,20}["']?)([A-Za-z0-9_\-./+=]{12,})/gi;

export const REMOVED = '[removed: looked like a secret]';

export function scrubSecrets(text: string): { text: string; removed: number } {
  let removed = 0;
  let out = text;
  for (const re of KEY_SHAPES) {
    out = out.replace(re, () => {
      removed++;
      return REMOVED;
    });
  }
  out = out.replace(ASSIGNED, (whole, name: string, sep: string, value: string) => {
    // Already replaced by a pattern above, or plainly prose ("password reset flow").
    if (value.startsWith('[removed') || !/\d/.test(value)) return whole;
    removed++;
    return `${name}${sep}${REMOVED}`;
  });
  return { text: out, removed };
}
