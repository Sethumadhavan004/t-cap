/**
 * Keys in the command, the arguments and the address of a tool server.
 *
 * A server's `env` and `headers` are where keys belong, and there T-Cap never shows a value. But
 * people also write them where they don't: `--header "Authorization: Bearer …"`, `docker run -e
 * TOKEN=…`, `postgresql://me:password@…`, `?api_key=…`. This finds those.
 *
 * What only might be a key is hidden as well: a long random piece of an address, every value after `-e`.
 *
 * What a variable is called is no secret, so `${NAME}` always stays.
 */
import { KEY_SHAPES } from '../memory/scrub.js';

export const HIDDEN = '••••';

const NAME = /key|token|secret|passw|passphrase|credential|(?:^|[-_.])(?:auth|authorization|pat|pwd|pass|bearer|cookie|sig|signature)(?:$|[-_.])/i;
/** Has one of those words in it, and means something else. */
const HARMLESS = /key(?:words?|board|space|file|path|dir)|monkey|tokeniz\w*/gi;
/** Says something about the key, not what it is: `--token-url`, `--key-file`, `--auth-type`. */
const ABOUT = /[-_.](?:file|path|dir|ur[il]|endpoint|host|port|type|mode|method|name|id|env|var|scopes?|header|provider)$/i;
const isKeyName = (name: string) => {
  const n = name.replace(/([a-z])([A-Z])/g, '$1-$2').replace(HARMLESS, '');
  return NAME.test(n) && !ABOUT.test(n);
};

/** Nothing but the names of variables, and the word that goes before a key in a header. */
const isName = (v: string) => /\$\{\w+\}/.test(v) && !/\w/.test(v.replace(/\$\{\w+\}/g, '').replace(/\b(?:bearer|basic|token)\b/i, ''));
const PLAIN = /^(?:\d{1,6}|true|false|yes|no|on|off|none|null)$/i;

/** The value of something that is a key. */
export function hideValue(v: string): string {
  if (!v || isName(v)) return v;
  return `${/^(?:bearer|basic|token)\s+/i.exec(v)?.[0] ?? ''}${HIDDEN}`;
}
const unlessPlain = (v: string) => (PLAIN.test(v) ? v : hideValue(v));

/** Long, and nobody would think of it. */
const looksRandom = (s: string) =>
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s) || ((s.match(/\d/g)?.length ?? 0) >= 2 && /[a-z]/i.test(s) && (/[A-Za-z0-9]{20,}/.test(s) || (/^[\w-]{32,}$/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s))));

/** What comes after `https://` or `postgresql://`. */
function address(rest: string): string {
  let who = '';
  let left = rest;
  // A password can have a / or a # in it, so this looks for the last @, unless what is before it is a host with a port.
  const user = /^[^/?#@:]*:(?!\d+(?:[/?#]|$))\S*@/.exec(rest)?.[0] ?? /^[^/?#]*@/.exec(rest)?.[0];
  if (user) {
    const name = user.slice(0, -1);
    who = `${name === 'git' || isName(name.slice(name.indexOf(':') + 1)) ? name : HIDDEN}@`;
    left = rest.slice(user.length);
  }
  const cut = left.search(/[?#]/);
  const place = cut < 0 ? left : left.slice(0, cut);
  const asked = cut < 0 ? '' : left.slice(cut);
  return `${who}${place.split('/').map((s) => (looksRandom(s) ? HIDDEN : s)).join('/')}${asked.replace(/([?&#;])([^=&#?;]*)=([^&#]*)/g, (all, at, name, v) => (isKeyName(name) ? `${at}${name}=${unlessPlain(v)}` : all))}`;
}

/**
 * Any text: one argument, a whole command, an address. Other people's text goes through here too, so
 * a name may only begin where a word begins: a pattern that starts anew at each letter of a very long
 * word takes the square of its length, and the server stands still.
 */
export function hideKeys(text: string): string {
  let out = text.replace(/(?<![a-z\d+.-])([a-z][a-z\d+.-]*:\/\/)([^\s"'<>]+)/gi, (_all, scheme: string, rest: string) => scheme + address(rest));
  for (const shape of KEY_SHAPES) out = out.replace(shape, HIDDEN);
  // NAME=… and --name=… as a whole: everything after the first = is the key, whatever is in it.
  const one = /^(-{0,2}([A-Za-z_][\w.-]*)=)(\S+)$/.exec(out);
  if (one && isKeyName(one[2])) return one[1] + unlessPlain(one[3]);
  return out
    .replace(/(["']?)(?<![\w.-])([A-Za-z_][\w.-]*)\1(\s*[:=]\s*)(["'])(.*?)\4/g, (all, q, name, sep, qq, v) => (isKeyName(name) ? `${q}${name}${q}${sep}${qq}${unlessPlain(v)}${qq}` : all))
    .replace(/((?:^|[\s;,{&?#"'(+−])-{0,2})([A-Za-z_][\w.-]*)(\s*=\s*|:\s+)((?:(?:bearer|basic|token)\s+)?[^\s;,&"'}]+)/gi, (all, before, name, sep, v) => (isKeyName(name) ? `${before}${name}${sep}${unlessPlain(v)}` : all))
    .replace(/((?:^|\s)[+−]?)(--?[A-Za-z][\w-]*)(\s+[+−]?["']?)(?!--[a-z])([^\s"']+)/gi, (all, before, name, sep, v) => (isKeyName(name) ? `${before}${name}${sep}${unlessPlain(v)}` : all));
}

const QUIET_HEADERS = /^(?:accept(?:-\w+)*|content-type|user-agent|origin|host)$/i;
function header(text: string): string {
  const h = /^([\w-]+)(\s*:\s*)([\s\S]*)$/.exec(text);
  if (!h || QUIET_HEADERS.test(h[1])) return hideKeys(text);
  return h[1] + h[2] + unlessPlain(h[3]);
}

/** A list of arguments: what one of them means often depends on the one before. */
export function hideArgs(args: string[]): string[] {
  return args.map((a, i) => {
    const before = i ? args[i - 1] : '';
    if (/^(?:-H|--?headers?)$/i.test(before)) return header(a);
    const h = /^(-H=?|--?headers?=)([\s\S]+)$/.exec(a);
    if (h) return h[1] + header(h[2]);
    const env = /^(?:-e|--env)$/.test(before) ? /^()(\w+)=([\s\S]*)$/.exec(a) : /^(--env=|-e=?)(\w+)=([\s\S]*)$/.exec(a);
    if (env) return `${env[1]}${env[2]}=${unlessPlain(env[3])}`;
    if (/^(?:-u|--user)$/.test(before) && /:/.test(a) && !/^\d+:\d+$/.test(a)) return a.slice(0, a.indexOf(':') + 1) + hideValue(a.slice(a.indexOf(':') + 1));
    if (/^--?[A-Za-z][\w-]*$/.test(before) && isKeyName(before) && !/^--[a-z]/i.test(a)) return unlessPlain(a);
    return hideKeys(a);
  });
}

interface Command {
  command?: string;
  args?: string[];
  url?: string;
}
/** The same server, with nothing in its command or address that could be a key. */
export const hideCommand = <T extends Command>(s: T): T => ({
  ...s,
  ...(s.command ? { command: hideKeys(s.command) } : {}),
  ...(s.args ? { args: hideArgs(s.args) } : {}),
  ...(s.url ? { url: hideKeys(s.url) } : {}),
});

/** Something was taken out of this one, so it can't be used as it is. */
export const isHidden = (s: unknown) => JSON.stringify(s ?? null).includes(HIDDEN);
