/**
 * Changing one thing in a JSON file that people write themselves.
 *
 * Several tools keep their settings in JSON with comments (opencode.jsonc) or in plain JSON that
 * someone laid out by hand. Reading it and writing it back whole would drop the comments and move
 * everything around. So this finds the exact place, changes only that, and then reads the result
 * again to prove that nothing else is different. If it can't prove it, it doesn't change anything.
 *
 * Pure functions: nothing here touches the disk.
 */
import { stable } from './formats.js';

interface Node {
  from: number;
  to: number;
  value: unknown;
  /** An object's own entries, in order. */
  props?: Prop[];
  items?: Node[];
}
interface Prop {
  key: string;
  from: number;
  node: Node;
}

export class NotJson extends Error {}

const LITERAL = /(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)(?![\w.+-])/y;

function tree(text: string): Node {
  let i = text.startsWith('\uFEFF') ? 1 : 0;
  const fail = (what: string): never => {
    throw new NotJson(`${what} on line ${text.slice(0, i).split('\n').length}`);
  };
  const gap = () => {
    i = afterGap(text, i);
    if (text.startsWith('/*', i)) fail('A comment isn’t closed');
  };
  const match = (re: RegExp) => {
    re.lastIndex = i;
    const m = re.exec(text)?.[0];
    if (m !== undefined) i += m.length;
    return m;
  };
  const string = (): string => {
    let end = i + 1;
    while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
    try {
      if (text[i] !== '"') throw new Error();
      const s = JSON.parse(text.slice(i, end + 1)) as string;
      i = end + 1;
      return s;
    } catch {
      return fail('A word in quotes was expected');
    }
  };
  const node = (depth: number): Node => {
    if (depth > 200) fail('Too many levels');
    gap();
    const from = i;
    const c = text[i];
    if (c === '"') return { from, value: string(), to: i };
    if (c !== '{' && c !== '[') {
      const l = match(LITERAL) ?? fail(i >= text.length ? 'The file stops too early' : 'Something unexpected');
      return { from, value: JSON.parse(l), to: i };
    }
    const close = c === '{' ? '}' : ']';
    const props: Prop[] = [];
    const items: Node[] = [];
    i++;
    for (;;) {
      gap();
      if (text[i] === close) break;
      if (c === '{') {
        const at = i;
        const key = string();
        gap();
        if (text[i] !== ':') fail('A “:” is missing');
        i++;
        props.push({ key, from: at, node: node(depth + 1) });
      } else items.push(node(depth + 1));
      gap();
      if (text[i] === ',') i++; // one at the very end is fine too
      else if (text[i] !== close) fail(i >= text.length ? 'The file stops too early' : 'A “,” is missing');
    }
    i++;
    if (c === '[') return { from, to: i, value: items.map((x) => x.value), items };
    // Not `value[key] = …`: that would let a "__proto__" in someone's file do something.
    return { from, to: i, value: Object.fromEntries(props.map((p) => [p.key, p.node.value])), props };
  };
  const root = node(0);
  gap();
  if (i < text.length) fail('There is something after the end');
  return root;
}

/** Past spaces and comments. */
function afterGap(text: string, i: number): number {
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text.startsWith('//', i)) {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? text.length : nl;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return i;
      i = end + 2;
    } else return i;
  }
}

/** JSON as people write it: comments and a comma too many are fine. An empty file is an empty object. */
export function parseJsonc(text: string): unknown {
  if (!text.replace(/^\uFEFF/, '').trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    return tree(text).value;
  }
}

/** The text with one thing set, or taken out (`undefined`). What is around it stays to the byte. */
export function editJson(text: string, path: string[], value: unknown): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const unit = /^[^\S\r\n]*\{[^\S\r\n]*\r?\n([ \t]+)/m.exec(text)?.[1] ?? '  ';
  const print = (v: unknown, depth: number) => JSON.stringify(v, null, unit).replace(/\n/g, eol + unit.repeat(depth));
  if (!text.replace(/^\uFEFF/, '').trim()) {
    if (value === undefined) return text;
    return `${print(nest(path, value), 0)}${eol}`;
  }
  const root = tree(text);
  const before = root.value;
  let at = root;
  let depth = 0;
  let out: string | undefined;
  for (;;) {
    if (!at.props) throw new NotJson(`“${path.slice(0, depth).join('.') || 'It'}” isn’t a group of settings`);
    const key = path[depth];
    // The last one counts when a name is there twice, for a reader too.
    const prop = at.props.filter((p) => p.key === key).pop();
    if (prop && depth < path.length - 1) {
      at = prop.node;
      depth++;
      continue;
    }
    if (value === undefined) out = prop ? without(text, at, prop) : text;
    else if (prop) out = text.slice(0, prop.node.from) + print(value, depth + 1) + text.slice(prop.node.to);
    else out = withOne(text, at, `${JSON.stringify(key)}: ${print(nest(path.slice(depth + 1), value), depth + 1)}`, eol, unit.repeat(depth));
    break;
  }
  if (stable(tree(out).value) !== stable(changed(before, path, value))) throw new NotJson('It is written in a way T-Cap can’t edit safely');
  return out;
}

/** The same, for one entry of a list. It is added at the end. */
export function editList(text: string, path: string[], entry: string, on: boolean): string {
  let now: unknown = parseJsonc(text);
  for (const k of path) now = now && typeof now === 'object' && Object.hasOwn(now, k) ? (now as Record<string, unknown>)[k] : undefined;
  if (now !== undefined && !Array.isArray(now)) throw new NotJson(`“${path.join('.')}” isn’t a list`);
  const list = (now ?? []) as unknown[];
  if (list.includes(entry) === on) return text;
  if (!list.length || (!on && list.length === 1)) return editJson(text, path, on ? [entry] : undefined);
  const root = tree(text);
  let at = root;
  for (const k of path) at = at.props!.filter((p) => p.key === k).pop()!.node;
  const items = at.items!;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  let out: string;
  if (on) {
    const lead = /\n([ \t]*)$/.exec(text.slice(0, items[items.length - 1].from))?.[1];
    out = withOne(text, at, JSON.stringify(entry), eol, '', lead);
  } else out = without(text, at, items.find((n) => n.value === entry)!);
  const want = on ? [...list, entry] : list.filter((x) => x !== entry);
  if (stable(tree(out).value) !== stable(changed(root.value, path, want))) throw new NotJson('It is written in a way T-Cap can’t edit safely');
  return out;
}

const nest = (path: string[], value: unknown): unknown => path.reduceRight<unknown>((v, k) => ({ [k]: v }), value);

function changed(before: unknown, path: string[], value: unknown): unknown {
  const o = { ...(before as Record<string, unknown>) };
  const [k, ...rest] = path;
  if (rest.length) {
    if (o[k] === undefined && value === undefined) return o;
    o[k] = changed(o[k] ?? {}, rest, value);
  } else if (value === undefined) delete o[k];
  else o[k] = value;
  return o;
}

/** One more entry, after the last one and whatever was said about that one on its own line. */
function withOne(text: string, box: Node, entry: string, eol: string, indent: string, lead?: string): string {
  const kids: { from: number; to: number }[] = box.props ? box.props.map((p) => ({ from: p.from, to: p.node.to })) : box.items!;
  const open = box.from + 1;
  const last = kids[kids.length - 1];
  const own = lead ?? (last ? /\n([ \t]*)$/.exec(text.slice(0, last.from))?.[1] : undefined);
  if (!last) {
    const inner = `${indent}${/^[^\S\r\n]*\{[^\S\r\n]*\r?\n([ \t]+)/m.exec(text)?.[1] ?? '  '}`;
    const rest = text.slice(open, box.to - 1);
    // Nothing in it, or only a comment, which stays where it is: under the new entry.
    return `${text.slice(0, open)}${eol}${inner}${entry}${rest.trim() ? rest : `${eol}${indent}`}${text.slice(box.to - 1)}`;
  }
  // All on one line: so is this.
  if (own === undefined) return `${text.slice(0, last.to)}, ${entry}${text.slice(last.to)}`;
  const comma = afterGap(text, last.to);
  const had = text[comma] === ',';
  const from = had ? comma + 1 : last.to;
  const line = /^(?:[^\S\r\n]|\/\*[^\r\n]*?\*\/)*(?:\/\/[^\r\n]*)?/.exec(text.slice(from))![0].trimEnd();
  const next = from + line.length;
  return `${text.slice(0, last.to)}${had ? text.slice(last.to, from) : ','}${text.slice(from, next)}${eol}${own}${entry}${had ? ',' : ''}${text.slice(next)}`;
}

/** Without one entry: its whole line when it has one to itself. */
function without(text: string, box: Node, entry: Prop | Node): string {
  const kids: { from: number; to: number }[] = box.props ? box.props.map((p) => ({ from: p.from, to: p.node.to })) : box.items!;
  const i = box.props ? box.props.indexOf(entry as Prop) : box.items!.indexOf(entry as Node);
  const me = kids[i];
  const comma = afterGap(text, me.to);
  const had = text[comma] === ',';
  let to = had ? comma + 1 : me.to;
  let from = me.from;
  const lead = /\n[ \t]*$/.exec(text.slice(0, from))?.[0];
  const tail = /^(?:[^\S\r\n]|\/\*[^\r\n]*?\*\/)*(?:\/\/[^\r\n]*)?(?=\r?\n|$)/.exec(text.slice(to))?.[0];
  if (lead && tail !== undefined) {
    // From the end of the line above to the end of its own.
    from -= lead.length + (text[from - lead.length - 1] === '\r' ? 1 : 0);
    to += tail.length;
  } else if (had) to += /^[^\S\r\n]*/.exec(text.slice(to))![0].length;
  let head = text.slice(0, from);
  if (!had && i > 0) {
    // It was the last one, so the one before it is now, and needs no comma.
    const before = kids[i - 1].to;
    const c = afterGap(text, before);
    head = text.slice(0, before) + text.slice(before, c) + (lead ? text.slice(c + 1, from) : '');
  }
  return head + text.slice(to);
}
