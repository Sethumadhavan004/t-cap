/**
 * Colour in T-Cap means one thing: whose tool or model it is. Nothing else is coloured (states
 * aside), so a colour is known before its name is read.
 *
 * Each maker has one colour, defined in index.css and checked with docs/design/palette.mjs so that
 * neighbours can be told apart with any colour vision. And every coloured area carries its name, so
 * nothing has to be read from colour alone.
 */
const KNOWN: Record<string, string> = { mock: 'sim', google: 'gemini' };
const MAKERS = new Set(['sim', 'anthropic', 'openai', 'gemini', 'openrouter', 'groq', 'mistral', 'deepseek', 'xai', 'together', 'ollama', 'lmstudio', 'custom', 'cursor', 'opencode']);
/** For providers without a colour of their own. */
const SPARE = ['a', 'b', 'c', 'd', 'e'];

export function hash(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** The name a maker's colour goes by in index.css. "anthropic-2" is a second Anthropic key. */
export function makerKey(provider: string) {
  const id = provider.toLowerCase().replace(/-\d+$/, '');
  const known = KNOWN[id] ?? id;
  return MAKERS.has(known) ? known : `spare-${SPARE[hash(id) % SPARE.length]}`;
}

export interface Paint {
  background: string;
  /** What to write on it with. */
  color: string;
}
const LIGHT = '#ffffff';
const DARK = '#111210';
/** The makers whose colour is light enough to be written on in ink. */
const INKED = new Set(['anthropic', 'mistral', 'sim']);

export function makerPaint(provider: string): Paint {
  const k = makerKey(provider);
  return { background: `var(--mk-${k})`, color: INKED.has(k) ? DARK : LIGHT };
}
