/**
 * The disk, for everything that writes into people's own folders: the moves on My tools, the
 * server, and the small program your tools start. One way of writing, so the promises are kept
 * in one place:
 *
 *  - a file is swapped in whole, so a crash or a full disk never leaves half of one;
 *  - a file marked read-only stays as it is, also where the system would let it be replaced;
 *  - if another program wrote the file after T-Cap read it, T-Cap doesn't write over that;
 *  - before the first change to a file that isn't T-Cap's own, a copy is kept (Originals).
 *
 * Only uses Node: it ships in the one-file client too.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isText, stable } from './formats.js';
import { parseJsonc } from './jsonc.js';

export class ToolboxError extends Error {
  constructor(
    public status: number,
    message: string,
    /** There is something else there already: ask before replacing it. */
    public conflict?: { tool: string; path: string },
  ) {
    super(message);
  }
  /** What the API answers with. */
  get statusCode() {
    return this.status;
  }
}
/** Another program wrote the file between T-Cap's reading and writing it. Worth another try. */
export class Meanwhile extends ToolboxError {}

const READ_ONLY = new Set(['EACCES', 'EPERM', 'EROFS', 'EBUSY', 'ETXTBSY']);
const FULL = new Set(['ENOSPC', 'EDQUOT']);

/** What the system says about a file, as a sentence that says what to do. Null: it is about something else. */
export function saidPlainly(e: unknown, show: (file: string) => string = (f) => f): ToolboxError | null {
  if (e instanceof ToolboxError) return e;
  const { code = '', path: at } = e as NodeJS.ErrnoException;
  if (FULL.has(code)) return new ToolboxError(507, 'The disk is full. Make some room, and try again.');
  if (!READ_ONLY.has(code)) return null;
  // The name of T-Cap's own half-way file says nothing to anybody.
  const file = at && /\.t-cap-[\w-]+$/.test(at) ? (path.basename(at).startsWith('.t-cap-') ? path.dirname(at) : at.replace(/\.t-cap-[\w-]+$/, '')) : at;
  return new ToolboxError(409, `${file ? show(file) : 'A file'} can’t be changed: it is read-only, or another program has it open. Close that program or allow changes to it, and try again.`);
}

// ───────────── looking ─────────────

export const read = (f: string) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};
export const list = (d: string) => {
  try {
    return fs.readdirSync(d).sort();
  } catch {
    return [];
  }
};
export const isFile = (f: string) => {
  try {
    return fs.statSync(f).isFile();
  } catch {
    return false;
  }
};
export const isDirectory = (f: string) => {
  try {
    return fs.statSync(f).isDirectory();
  } catch {
    return false;
  }
};
export const isLink = (f: string) => {
  try {
    return fs.lstatSync(f).isSymbolicLink();
  } catch {
    return false;
  }
};
export const exists = (f: string) => {
  try {
    fs.lstatSync(f);
    return true;
  } catch {
    return false;
  }
};
export const real = (f: string) => {
  try {
    return fs.realpathSync(f);
  } catch {
    return null;
  }
};
export const samePath = (a: string | null, b: string | null) => !!a && !!b && path.relative(a, b) === '';
export const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtime.toISOString();
  } catch {
    return '';
  }
};
/** Where a path really is, also when the file itself isn't there yet. */
export const whereIs = (f: string) => real(f) ?? path.join(real(path.dirname(f)) ?? path.dirname(f), path.basename(f));

/** Written through such a link, a file would appear wherever it points; swapped, the link would be gone. */
function notToNowhere(file: string) {
  if (isLink(file) && !real(file)) throw new ToolboxError(409, `${path.basename(file)} is a link that leads nowhere, so T-Cap left it alone. Remove it, or bring back what it leads to, and try again.`);
}

/** A settings file as text. Null when there is none; one that isn't UTF-8 is not touched. */
export function readText(file: string): string | null {
  if (!exists(file)) return null;
  notToNowhere(file);
  const b = fs.readFileSync(file);
  if (!isText(b)) throw new ToolboxError(409, `${path.basename(file)} isn’t saved as plain text (UTF-8), so T-Cap left it alone. Save it as UTF-8, and try again.`);
  return b.toString('utf8');
}

// ───────────── files and folders ─────────────

/** A link is unhooked, never followed: what it leads to belongs to someone else. */
export function removePath(at: string) {
  if (isLink(at)) {
    try {
      fs.unlinkSync(at);
    } catch {
      fs.rmdirSync(at); // a Windows junction, on some versions
    }
  } else fs.rmSync(at, { recursive: true, force: true });
}

/**
 * Move a file or folder, whole. Virus scanners on Windows hold new files open for a moment, so a
 * refused rename is tried again before it counts. To another disk, it is copied and then removed.
 */
export function moveTree(from: string, to: string) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (code === 'EXDEV') break;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code) || i >= 8) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (i + 1));
    }
  }
  try {
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  } catch (e) {
    removePath(to); // half a copy is none
    throw e;
  }
  removePath(from);
}

export function copyTree(from: string, to: string) {
  const st = fs.statSync(from);
  if (st.isFile()) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    return fs.copyFileSync(from, to);
  }
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) copyTree(path.join(from, e.name), path.join(to, e.name));
    else if (e.isFile()) fs.copyFileSync(path.join(from, e.name), path.join(to, e.name));
  }
}

/** The folders that have to be made for this one, the deepest first. */
function missingDirs(dir: string): string[] {
  // Looked at before, not asked of mkdir after: on Windows it answers with another spelling of the path (\\?\C:\…).
  const out: string[] = [];
  for (let d = path.resolve(dir); !exists(d) && d !== path.dirname(d); d = path.dirname(d)) out.push(d);
  return out;
}
export function makeDirs(dir: string, mode?: number): string[] {
  const out = missingDirs(dir);
  try {
    fs.mkdirSync(dir, { recursive: true, mode });
  } catch (e) {
    dropDirs(out);
    throw e;
  }
  return out;
}
/** …and gone again, unless something else lives there by now. */
export function dropDirs(dirs: string[] = []) {
  for (const d of dirs) {
    if (!exists(d)) continue;
    try {
      fs.rmdirSync(d);
    } catch {
      return;
    }
  }
}

/** Written beside the file, then swapped in. A linked config file stays a link. */
export function writeWhole(
  file: string,
  text: string,
  o: {
    mode?: number;
    /** What the change was made from: if the file says something else by now, it is left alone. Null: there was none. */
    was?: string | null;
    /** Putting something back: with a full disk, straight into the file is better than not at all. */
    tight?: boolean;
  } = {},
) {
  const target = real(file) ?? file;
  notToNowhere(file);
  const there = exists(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const mode = o.mode ?? (there ? fs.statSync(target).mode & 0o777 : 0o600);
  // Swapping a file only asks for the right to change its folder, so this has to be looked at.
  if (there && !(fs.statSync(target).mode & 0o200)) throw Object.assign(new Error('read-only'), { code: 'EACCES', path: file });
  const tmp = `${target}.t-cap-${crypto.randomBytes(4).toString('hex')}`;
  try {
    const f = fs.openSync(tmp, 'wx', mode);
    try {
      fs.writeFileSync(f, text);
      fs.fsyncSync(f); // on the disk before it takes the other's place, or a power cut leaves an empty file
    } finally {
      fs.closeSync(f);
    }
    if (process.platform !== 'win32') fs.chmodSync(tmp, mode);
    if (o.was !== undefined && !holds(file, o.was)) throw new Meanwhile(409, `Another program changed ${path.basename(file)} at the same moment, so T-Cap left it alone. Close that program, and try again.`);
    moveTree(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    if (!o.tight || !FULL.has((e as NodeJS.ErrnoException).code ?? '')) throw e;
    fs.writeFileSync(target, text);
  }
}

/** Does the file still say this? Null: there is none. */
const holds = (file: string, text: string | null) => (text === null ? !real(file) : !!real(file) && fs.readFileSync(file).equals(Buffer.from(text)));

/** Change a file from one text to another; null is no file. Answers with the folders it made for it. */
export function swap(file: string, was: string | null, next: string | null, o: { dirs?: string[]; tight?: boolean } = {}): string[] {
  if (next === null) {
    if (!holds(file, was)) throw new Meanwhile(409, `Another program changed ${path.basename(file)} at the same moment, so T-Cap left it alone. Close that program, and try again.`);
    fs.rmSync(file, { force: true });
    dropDirs(o.dirs);
    return [];
  }
  const dirs = makeDirs(path.dirname(file));
  try {
    writeWhole(file, next, { was, tight: o.tight });
  } catch (e) {
    dropDirs(dirs);
    throw e;
  }
  return dirs;
}

/** Try again when another program was faster: the change is made anew, from what the file says now. */
export function again<T>(change: () => T): T {
  for (let i = 0; ; i++)
    try {
      return change();
    } catch (e) {
      if (!(e instanceof Meanwhile) || i >= 3) throw e;
    }
}

// ───────────── how files were before T-Cap ─────────────

interface First {
  /** The copy, under the folder of copies. Null: there was no file. */
  copy: string | null;
  at: string;
  /** The folders that weren't there either, the deepest first. */
  dirs?: string[];
}

/**
 * Before the first change to a file that isn't T-Cap's own, a copy of it. Nobody should have to
 * trust an undo they haven't seen work: the file as it was is there to look at. It can hold keys,
 * like the file itself, so only its owner can read it and it never leaves this computer.
 */
export class Originals {
  constructor(
    readonly dir: string,
    private home: string,
  ) {}

  private get index() {
    return path.join(this.dir, 'index.json');
  }
  private all(): Record<string, First> {
    try {
      const j = JSON.parse(fs.readFileSync(this.index, 'utf8'));
      return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    } catch {
      return {};
    }
  }
  private save(all: Record<string, First>, tight = false) {
    const made = makeDirs(this.dir, 0o700);
    try {
      writeWhole(this.index, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600, tight });
    } catch (e) {
      dropDirs(made);
      throw e;
    }
  }

  /** Answers true when this is the first time. Throws when the copy can't be made: then nothing may be changed. */
  keep(file: string): boolean {
    const all = this.all();
    if (Object.hasOwn(all, file) && (!all[file].copy || exists(path.join(this.dir, all[file].copy!)))) return false;
    const first: First = { copy: null, at: new Date().toISOString(), dirs: missingDirs(path.dirname(file)) };
    if (exists(file)) {
      const rel = path.relative(this.home, file);
      const name = rel.split(/[\\/]+/).map((p) => (p === '..' ? '_' : p.replace(/:/g, '_'))).join('/');
      let copy = name;
      for (let i = 2; exists(path.join(this.dir, copy)); i++) copy = `${name}.${i}`; // an earlier copy is never written over
      const to = path.join(this.dir, copy);
      const made = makeDirs(path.dirname(to), 0o700);
      try {
        fs.writeFileSync(to, fs.readFileSync(file), { mode: 0o600, flag: 'wx' });
        first.copy = copy;
        delete first.dirs;
        this.save({ ...all, [file]: first });
      } catch (e) {
        fs.rmSync(to, { force: true });
        dropDirs(made);
        throw e;
      }
    } else this.save({ ...all, [file]: first });
    return true;
  }

  /** The change didn't happen, so this wasn't the first. */
  drop(file: string) {
    const { [file]: first, ...rest } = this.all();
    if (!first) return;
    // The copy, and the folders that were only there for it.
    let at = first.copy ? path.join(this.dir, first.copy) : this.dir;
    if (first.copy) fs.rmSync(at, { force: true });
    while (at !== this.dir) dropDirs([(at = path.dirname(at))]);
    try {
      if (Object.keys(rest).length) this.save(rest, true);
      else fs.rmSync(this.index, { force: true });
    } catch {
      /* the disk is full: a line about a copy that isn't there counts as no line */
    }
    dropDirs([this.dir]);
  }

  copyOf(file: string): string | null {
    const c = this.all()[file]?.copy;
    return c ? path.join(this.dir, c) : null;
  }

  /**
   * T-Cap has taken its things out. Where only spaces or an empty list tell the file from the one
   * there was, it becomes that one again to the byte. Anything else in it is someone's own work, and stays.
   */
  settle(file: string) {
    const first = this.all()[file];
    const now = first && readText(file);
    if (!first || now === null || now === undefined) return first?.dirs && dropDirs(first.dirs);
    const was = first.copy ? read(path.join(this.dir, first.copy)) : null;
    if (now === was || (first.copy && was === null)) return;
    if (gist(file, now) === gist(file, was ?? '')) return void swap(file, now, was, { dirs: first.dirs });
    // You changed it too. The end is still as it was, but for the line break T-Cap needed to add something below.
    const end = (s: string) => ({ last: s.trimEnd().split('\n').at(-1), gap: s.slice(s.trimEnd().length) });
    if (was && end(now).last === end(was).last && end(now).gap !== end(was).gap) swap(file, now, now.trimEnd() + end(was).gap);
  }
  files() {
    return Object.keys(this.all());
  }
  /** The next change is a first one again. The copies stay. */
  startOver(files: string[]) {
    const all = this.all();
    if (!files.some((f) => Object.hasOwn(all, f))) return;
    this.save(Object.fromEntries(Object.entries(all).filter(([f]) => !files.includes(f))));
  }
}

/** Lists that T-Cap makes when they aren't there, and that mean nothing while they are empty. */
const SHELVES = new Set(['mcpServers', 'mcp', 'servers', 'instructions']);
/** What a file says, without its layout: two with the same gist differ in spaces and empty lists only. */
function gist(file: string, text: string): string {
  if (/\.jsonc?$/.test(file)) {
    const bare = (v: unknown): unknown =>
      v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bare(x)] as const).filter(([k, x]) => !(SHELVES.has(k) && x && typeof x === 'object' && !Object.keys(x).length))) : v;
    try {
      const says = bare(parseJsonc(text) ?? {}); // first: the pattern below needs strings that end
      const comments = [...text.matchAll(/"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g)].map((m) => m[0]).filter((m) => m.startsWith('/'));
      return stable([says, comments]);
    } catch {
      return text;
    }
  }
  return text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .join('\n');
}
