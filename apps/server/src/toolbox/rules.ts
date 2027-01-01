/**
 * Rules in a tool's file: reading them, changing them, and leaving the rest alone.
 *
 * Some tools give T-Cap a file of its own, others have one file that people write themselves
 * (Codex's AGENTS.md). Both are handled the same way: the text is cut in three, what comes before
 * T-Cap's part, T-Cap's part, and what comes after. Only the middle is ever made anew, so the rest
 * stays as it was to the byte. Pure functions: nothing here touches the disk.
 */
import crypto from 'node:crypto';
import { slugOf } from './formats.js';

export interface RuleText {
  slug: string;
  name: string;
  text: string;
}

const START = '<!-- t-cap:rules';
/** Said when T-Cap added its part to a file that was there, so that taking it out removes just what it added. */
const ADDED = 'The empty line above is T-Cap’s too.';
const startLine = (added: boolean) => `${START} Your rules from T-Cap. Change them there: what is between here and the last line is written again each time.${added ? ` ${ADDED}` : ''} -->`;
const END_LINE = '<!-- /t-cap:rules -->';
const ONE = /^<!-- t-cap:rule ([\w.-]+) -->$/;

export const MAX_RULE = 20_000;

/** A rule isn't a file, so a name without a single Latin letter is fine: it gets a short code. */
export function ruleSlug(name: string): string {
  return slugOf(name) || (name.trim() ? `rule-${crypto.createHash('sha256').update(name.trim()).digest('hex').slice(0, 8)}` : '');
}

/**
 * Without the characters you can't see, except tabs and line breaks. Unicode has a list of them
 * ("default ignorable"): whole sentences can hide behind one emoji in those. Two kinds have a use
 * and stay where they have it, one at a time: what gives an emoji its colour, and the joiners in
 * emoji, Persian or Hindi.
 */
export const visibleText = (s: string) =>
  s
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/(?<!\p{Emoji})[\uFE0E\uFE0F]|(?![\u200C\u200D\uFE0E\uFE0F])\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/(?<![^\u0000-\u007F])[\u200C\u200D]|[\u200C\u200D](?![^\u0000-\u007F\u200C\u200D\uFE0E\uFE0F])/gu, '');

/**
 * What a rule may hold, made safe to sit in a file with other people's words in it:
 *  - no characters you can't see. They are how a text says one thing to you and another to a model;
 *  - nothing that looks like T-Cap's own marks, and no comment or code block left open, which would
 *    swallow whatever comes after it.
 */
export function cleanRule(name: string, text: string): { name: string; text: string } {
  const marks = (s: string) => s.replace(/<!--(\s*\/?)t-cap:/gi, '<!--$1t-cap ');
  const title = marks(visibleText(name)).replace(/\s+/g, ' ').replace(/^#+\s*/, '').replace(/<!--|-->/g, '').trim();
  const short = [...title].slice(0, 120).join('').trim();
  let body = marks(visibleText(text)).split('\n').map((l) => l.trimEnd()).join('\n').trim();
  if (body.lastIndexOf('<!--') > body.lastIndexOf('-->')) body = `${body} -->`;
  const open = openFence(body);
  if (open) body = `${body}\n${open}`;
  return { name: short, text: body };
}

/** The fence that would close a code block left open, or null. */
function openFence(text: string): string | null {
  let open: string | null = null;
  for (const line of text.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!f) continue;
    if (!open) open = f[1];
    else if (f[1][0] === open[0] && f[1].length >= open.length && !f[2].trim()) open = null;
  }
  return open;
}

export class BrokenMarks extends Error {}

export interface Cut {
  before: string;
  /** T-Cap's part with the empty lines it added in front. Null when it has none. */
  part: string | null;
  after: string;
}

export function cut(text: string): Cut {
  const start = lineAt(text, (l) => l.startsWith(START));
  const end = lineAt(text, (l) => l === END_LINE);
  if (!start && !end) return { before: text, part: null, after: '' };
  const again = start && lineAt(text, (l) => l.startsWith(START), start.to);
  if (!start || !end || end.from < start.to || again) throw new BrokenMarks('T-Cap’s part of it has lost its first or last line');
  const lead = text.slice(start.from, start.to).includes(ADDED) ? (/(?:\r\n|\n){1,2}$/.exec(text.slice(0, start.from))?.[0].length ?? 0) : 0;
  return { before: text.slice(0, start.from - lead), part: text.slice(start.from - lead, end.to), after: text.slice(end.to) };
}

/** The first line that fits, with its line break. */
function lineAt(text: string, fits: (line: string) => boolean, from = 0): { from: number; to: number } | null {
  let at = from;
  while (at < text.length) {
    const nl = text.indexOf('\n', at);
    const to = nl < 0 ? text.length : nl + 1;
    if (fits(text.slice(at, to).replace(/\r?\n$/, ''))) return { from: at, to };
    at = to;
  }
  return null;
}

export function readRules(text: string): RuleText[] {
  const { part } = cut(text);
  const out: RuleText[] = [];
  let now: RuleText | null = null;
  for (const line of (part ?? '').replace(/\r\n/g, '\n').split('\n')) {
    const slug = ONE.exec(line)?.[1];
    if (slug) out.push((now = { slug, name: '', text: '' }));
    else if (line === END_LINE) break;
    else if (!now) continue;
    else if (!now.name && !now.text && line.startsWith('## ')) now.name = line.slice(3).trim();
    else now.text += `${line}\n`;
  }
  return out.map((r) => ({ slug: r.slug, name: r.name || r.slug, text: r.text.trim() }));
}

/**
 * The file with these rules in T-Cap's part. Null: it holds nothing any more and T-Cap made it, so
 * it should go. `head` is what a file of T-Cap's own has to start with.
 */
export function withRules(text: string | null, rules: RuleText[], head = ''): string | null {
  const was = cut(text ?? '');
  const eol = (text ?? '').includes('\r\n') ? '\r\n' : '\n';
  if (!rules.length) {
    if (was.part === null) return text;
    const rest = was.before + was.after;
    return !was.part.includes(ADDED) && rest.trim() === head.trim() ? null : rest;
  }
  const added = was.part !== null ? was.part.includes(ADDED) : text !== null;
  const lines = rules.flatMap((r) => [`<!-- t-cap:rule ${r.slug} -->`, `## ${r.name}`, ...(r.text ? r.text.split('\n') : []), '']);
  const body = [startLine(added), '# Rules', '', ...lines, END_LINE, ''].join(eol);
  if (was.part !== null) return was.before + (/^(?:\r?\n)*/.exec(was.part)?.[0] ?? '') + body + was.after;
  return text === null ? head + body : text + eol + eol + body;
}

// ───────────── the instructions people wrote themselves ─────────────

export interface Section {
  name: string;
  text: string;
}

/** A file of instructions in the pieces it was written in: one for each heading. */
export function sections(raw: string, fallback: string): Section[] {
  let text = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  try {
    const c = cut(text);
    text = c.before + c.after;
  } catch {
    /* broken marks: show it all */
  }
  // Settings at the top.
  text = text.replace(/^---[ \t]*\n[\s\S]*?\n---[ \t]*(\n|$)/, '');
  const out: Section[] = [];
  let now: Section = { name: fallback, text: '' };
  let fence: string | null = null;
  for (const line of text.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (f) fence = !fence ? f : f[0] === fence[0] && f.length >= fence.length ? null : fence;
    const h = !fence && !f ? /^#{1,2}\s+(\S[^\n]*)$/.exec(line) : null;
    if (h) {
      out.push(now);
      // "## Name ##" is a way to write a heading too. In "# C#" the last one is part of the name.
      now = { name: h[1].trimEnd().replace(/(?<=\s)#+$/, '').trimEnd() || h[1].trimEnd(), text: '' };
    } else now.text += `${line}\n`;
  }
  out.push(now);
  return out.map((s) => ({ name: s.name, text: s.text.trim() })).filter((s) => s.text.replace(/<!--[\s\S]*?(-->|$)/g, (all, end) => (end ? '' : all)).trim());
}

/** The same words, however they are spaced or named: is this rule in someone's own file already? */
export const wordsPrint = (r: { name: string; text: string }) =>
  crypto
    .createHash('sha256')
    .update((r.text.trim() || r.name).replace(/\s+/g, ' ').trim())
    .digest('hex')
    .slice(0, 16);
