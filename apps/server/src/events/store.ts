import fs from 'node:fs';
import path from 'node:path';
import type { StoredEvent } from '@t-cap/shared';
import { acquireLock, stillOurs, touchLock } from './lock.js';

/**
 * A tiny embedded event store, modelled on KurrentDB's core ideas:
 *
 *  - **Append-only log**: every fact is a line in `events.jsonl`. Nothing is ever updated in place.
 *  - **Streams**: events are grouped by `stream` (e.g. `agent-123`) so you can read one entity's history.
 *  - **Global position**: a counter across all streams (Kurrent's `$all`) that only goes up, which lets
 *    projections and subscribers say "give me everything after position N".
 *  - **Subscriptions**: listeners are called synchronously after each append, which is how
 *    projections stay up to date and how the UI gets live updates.
 *
 * The log grows for ever, and one that an older T-Cap wrote can be gigabytes, so the events themselves stay
 * on disk. In memory is only where each one stands: about thirty bytes for each event. Reading one
 * back is one small read from the file, which the system usually still has in memory anyway.
 *
 * Writes use `appendFileSync`: slower than batching, but every append is ordered and with the system
 * before anyone hears of it, which keeps the model easy to reason about. Pass `file = null` for a
 * store without a file (tests).
 */

/** What to do with each event while the log is read at the start, in one go through the file. */
export interface FirstRead {
  fn: (e: StoredEvent) => void;
  /** Kinds that `fn` only needs to know of: they come without `data` and `time`, which saves reading them. */
  bare?: ReadonlySet<string>;
  /** For a kind: fields whose text `fn` doesn't need. They come empty. */
  empty?: Readonly<Record<string, readonly string[]>>;
}

const PIECE = 8 * 1024 * 1024;
/** Less than this, and a long answer may not fit any more. */
const LEAST_ROOM = 20 * 1024 * 1024;
const HEAD = Buffer.from('{"position":');
const STREAM = Buffer.from(',"stream":"');
const TYPE = Buffer.from('","type":"');
const QUOTE = 0x22;
const NEWLINE = 0x0a;

export class EventStore {
  private count = 0;
  /** Without a file, the events themselves. */
  private readonly mem: StoredEvent[] | null;
  // One entry for each event. `prev` is the event before it in the same stream, or -1.
  private readonly pos = new Column((n) => new Float64Array(n));
  private place = new Column((n) => new Float64Array(n));
  private len = new Column((n) => new Uint32Array(n));
  private readonly type = new Column((n) => new Uint16Array(n));
  private readonly prev = new Column((n) => new Int32Array(n));
  private readonly newest = new Map<string, number>();
  private readonly typeIds = new Map<string, number>();
  /** How long the file is, as far as it is ours. */
  private end = 0;
  private listeners = new Set<(e: StoredEvent) => void>();

  constructor(
    private readonly file: string | null,
    first?: FirstRead,
  ) {
    this.mem = file ? null : [];
    if (file) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); // everyone's chats are in here
      acquireLock(`${file}.lock`);
      fs.rmSync(`${realFile(file)}.new`, { force: true }); // a rewrite that was cut off: the log itself is whole
      this.load(file, first);
    }
  }

  // ───────────── reading the file at the start ─────────────

  private load(file: string, first?: FirstRead) {
    if (!fs.existsSync(file)) return;
    const cuts: Cuts = new Map(Object.entries(first?.empty ?? {}).map(([type, names]) => [type, names.map((n) => Buffer.from(`,"${n}":"`))]));
    const fd = fs.openSync(file, 'r');
    /** What was read and not used up yet; `from` is where its first byte stands in the file. */
    let buf = Buffer.allocUnsafe(2 * PIECE);
    let have = 0;
    let from = 0;
    let lineNo = 0;
    try {
      for (;;) {
        if (buf.length - have < PIECE) {
          // A line longer than a piece: make room for the rest of it.
          const more = Buffer.allocUnsafe(buf.length * 2);
          buf.copy(more, 0, 0, have);
          buf = more;
        }
        const n = fs.readSync(fd, buf, have, PIECE, from + have);
        if (!n) break;
        touchLock(`${file}.lock`); // this can take a while, and nothing else gets a turn
        have += n;
        let start = 0;
        for (let nl = buf.subarray(0, have).indexOf(NEWLINE); nl !== -1; nl = buf.subarray(0, have).indexOf(NEWLINE, start)) {
          this.line(buf, start, nl, from + start, ++lineNo, first, cuts);
          start = nl + 1;
        }
        buf.copy(buf, 0, start, have);
        have -= start;
        from += start;
      }
    } finally {
      fs.closeSync(fd);
    }
    this.end = from;
    if (have) this.tail(file, Buffer.from(buf.subarray(0, have)), ++lineNo, first, cuts);
  }

  /**
   * A crash mid-append leaves a partial last line with no newline. If it stayed, the next append
   * would be glued onto it and be unreadable at the next start: a write the user saw succeed would
   * silently vanish. Move the partial line aside, then truncate it away.
   */
  private tail(file: string, rest: Buffer, lineNo: number, first: FirstRead | undefined, cuts: Cuts) {
    let whole = true; // a whole event that just lacks its newline: keep it
    try {
      JSON.parse(rest.toString('utf8'));
    } catch {
      whole = false;
    }
    if (whole) {
      fs.appendFileSync(file, '\n');
      this.line(rest, 0, rest.length, this.end, lineNo, first, cuts);
      this.end += rest.length + 1;
      return;
    }
    const aside = `${file}.torn-${Date.now()}`;
    fs.writeFileSync(aside, rest, { mode: 0o600 });
    fs.truncateSync(file, this.end);
    console.warn(`[events] the last line of ${file} was cut off by a crash; moved it to ${aside}`);
  }

  /** One line of the file, from `start` to `end` in `buf`. */
  private line(buf: Buffer, start: number, end: number, at: number, lineNo: number, first: FirstRead | undefined, cuts: Cuts) {
    if (buf[end - 1] === 0x0d) end--; // someone's editor
    if (end <= start) return;
    const head = this.head(buf, start, end);
    if (head) {
      this.index(head.position, head.stream, head.type, at, end - start);
      if (!first) return;
      if (first.bare?.has(head.type)) return void first.fn({ position: head.position, stream: head.stream, type: head.type } as StoredEvent);
      const cut = cuts.get(head.type);
      const e = (cut && parse(emptied(buf, start, end, cut))) ?? parse(buf.toString('utf8', start, end));
      if (e) first.fn(e);
      else console.warn(`[events] line ${lineNo} in ${this.file} can’t be read`);
      return;
    }
    const text = buf.toString('utf8', start, end);
    if (!text.trim()) return;
    let e = parse(text);
    if (!e) {
      // Older versions could glue a good event onto a torn one ("{torn…{"position":…}"):
      // recover the event at the end of the line if there is one, else skip the line.
      const i = text.lastIndexOf('{"position":');
      e = i > 0 ? parse(text.slice(i)) : undefined;
      if (!e) return void console.warn(`[events] skipping unreadable line ${lineNo} in ${this.file}`);
      at += Buffer.byteLength(text.slice(0, i), 'utf8');
      start += Buffer.byteLength(text.slice(0, i), 'utf8');
      console.warn(`[events] line ${lineNo} in ${this.file} was damaged; recovered the event at its end`);
    }
    this.index(e.position, e.stream, e.type, at, end - start);
    first?.fn(e);
  }

  /**
   * The first fields of a line, without reading all of it. Null when it doesn't look the way this
   * store writes, or when a second event begins inside it: then it is read with care.
   */
  private head(buf: Buffer, start: number, end: number): { position: number; stream: string; type: string } | null {
    if (!isAt(buf, HEAD, start) || buf[end - 1] !== 0x7d) return null;
    const second = buf.indexOf(HEAD, start + 1);
    if (second !== -1 && second < end) return null;
    let i = start + HEAD.length;
    let position = 0;
    for (; buf[i] >= 0x30 && buf[i] <= 0x39; i++) position = position * 10 + buf[i] - 0x30;
    if (!position || !isAt(buf, STREAM, i)) return null;
    i += STREAM.length;
    const s = plain(buf, i, end);
    if (s === null || !isAt(buf, TYPE, i + s.length)) return null;
    const t = plain(buf, i + s.length + TYPE.length, end);
    return t ? { position, stream: s, type: t } : null;
  }

  private index(position: number, stream: string, type: string, at: number, length: number) {
    const i = this.count++;
    let id = this.typeIds.get(type);
    if (id === undefined) this.typeIds.set(type, (id = this.typeIds.size));
    this.pos.set(i, position);
    this.place.set(i, at);
    this.len.set(i, length);
    this.type.set(i, id);
    this.prev.set(i, this.newest.get(stream) ?? -1);
    this.newest.set(stream, i);
  }

  // ───────────── writing ─────────────

  get position(): number {
    return this.count ? this.pos.data[this.count - 1] : 0;
  }

  append<T>(stream: string, type: string, data: T): StoredEvent<T> {
    const event: StoredEvent<T> = {
      position: this.position + 1,
      stream,
      type,
      data,
      time: new Date().toISOString(),
    };
    let length = 0;
    if (this.file) {
      const line = Buffer.from(`${JSON.stringify(event)}\n`);
      length = line.length - 1;
      stillOurs(`${this.file}.lock`);
      try {
        fs.appendFileSync(this.file, line, { mode: 0o600 });
      } catch (err) {
        // A full disk can take half a line. It must not stay in front of the next one.
        try {
          if (fs.statSync(this.file).size > this.end) fs.truncateSync(this.file, this.end);
        } catch {
          /* the next start sorts it out */
        }
        throw err;
      }
    } else this.mem!.push(event);
    this.index(event.position, stream, type, this.end, length);
    if (this.file) this.end += length + 1;
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch (err) {
        console.error(`[events] subscriber failed on ${type}:`, err);
      }
    }
    return event;
  }

  private rewriting = false;
  /**
   * The one way a text ever leaves the log (core/keeping.ts decides which). The events of these
   * streams, each up to a position, become what `edit` makes of them: same number, same kind, same
   * time, less in it. Everything else stays as it is, byte for byte.
   *
   * `rename` may give a stream that ends there another name.
   *
   * It writes a new file beside the old one, a piece at a time, so that others get their turn. What
   * is saved meanwhile goes into the old file, and is brought along at the end. Then the new file
   * takes the old one's place in one step. Whatever stops this before that step, the old one is whole.
   */
  async rewrite(streams: ReadonlyMap<string, number>, edit: (e: StoredEvent) => unknown, rename: (stream: string) => string = (s) => s): Promise<boolean> {
    if (this.rewriting) return false;
    const which = new Uint8Array(this.count);
    for (const [s, upTo] of streams) for (let i = this.newest.get(s) ?? -1; i !== -1; i = this.prev.data[i]) if (this.pos.data[i] <= upTo) which[i] = 1;
    const goes = (i: number) => i < which.length && which[i] === 1;
    if (!which.includes(1)) return false;
    const names = new Map([...streams].flatMap(([s, upTo]) => (rename(s) !== s && this.newest.has(s) && this.pos.data[this.newest.get(s)!] <= upTo ? [[s, rename(s)]] : [])));
    const changed = (e: StoredEvent): StoredEvent => ({ ...e, stream: names.get(e.stream) ?? e.stream, data: edit(e) });
    const done = () => {
      for (const [was, is] of names) {
        this.newest.set(is, this.newest.get(was)!);
        this.newest.delete(was);
      }
      return true;
    };
    const { file } = this;
    if (!file) {
      this.mem!.forEach((e, i) => goes(i) && (this.mem![i] = changed(e)));
      return done();
    }

    const place = new Column((n) => new Float64Array(n));
    const len = new Column((n) => new Uint32Array(n));
    // Beside the file itself: with a link in its place, the old texts would stay where it points to.
    const real = realFile(file);
    const temp = `${real}.new`;
    let src: number | undefined;
    let out: number | undefined;
    this.rewriting = true;
    try {
      src = fs.openSync(file, 'r');
      out = fs.openSync(temp, 'w', 0o600);
      if (process.platform !== 'win32') fs.fchmodSync(out, fs.fstatSync(src).mode & 0o777); // someone may have let a backup read it
      let at = 0;
      let i = 0;
      // Read and written in big pieces: a call to the system for each event would take minutes.
      const outBuf = Buffer.allocUnsafe(PIECE);
      let outLen = 0;
      const save = (b: Buffer) => {
        for (let n = 0; n < b.length; ) n += fs.writeSync(out!, b, n);
      };
      const flush = () => {
        save(outBuf.subarray(0, outLen));
        outLen = 0;
      };
      const write = (b: Buffer) => {
        if (outLen + b.length > outBuf.length) flush();
        if (b.length > outBuf.length) save(b);
        else outLen += b.copy(outBuf, outLen);
        at += b.length;
      };
      const inBuf = Buffer.allocUnsafe(PIECE);
      let [inAt, inLen] = [0, 0];
      /** This part of the old file. To be used at once: the next call may write over it. */
      const bytes = (from: number, to: number): Buffer => {
        if (from >= inAt && to <= inAt + inLen) return inBuf.subarray(from - inAt, to - inAt);
        const into = to - from > inBuf.length ? Buffer.allocUnsafe(to - from) : inBuf;
        let n = 0;
        while (n < to - from) {
          const got = fs.readSync(src!, into, n, into.length - n, from + n);
          if (!got) throw new Error('the log got shorter while it was being rewritten');
          n += got;
        }
        if (into === inBuf) [inAt, inLen] = [from, n];
        return into.subarray(0, to - from);
      };
      /**
       * What stands between two events: the end of a line, and sometimes a line that a crash or a bad
       * disk left, which nobody can read. That stays too, unless it says that it is about something that goes.
       */
      const between = (from: number, to: number) => {
        if (to - from <= 2) return write(bytes(from, to));
        const lines = bytes(from, to).toString('latin1').split('\n');
        const kept = lines.filter((l, k) => k === lines.length - 1 || !streams.has(/"stream":"([^"]*)"/.exec(l)?.[1] ?? ''));
        if (streams.has(/"stream":"([^"]*)"/.exec(kept.at(-1)!)?.[1] ?? '')) kept[kept.length - 1] = '';
        write(Buffer.from(kept.join('\n'), 'latin1'));
      };
      /** About one piece, or some hundred events that change. */
      const turn = () => {
        for (let left = PIECE, changes = 500; i < this.count && left > 0 && changes > 0; ) {
          const from = this.place.data[i];
          let to = from + this.len.data[i];
          if (goes(i)) {
            const e = parse(bytes(from, to).toString('utf8'));
            // One that can't be read holds nothing for anybody, but its number stays taken.
            const line = Buffer.from(JSON.stringify(e?.position === this.pos.data[i] ? changed(e) : { position: this.pos.data[i], stream: '', type: 'Unreadable', data: {}, time: '' }));
            place.set(i, at);
            len.set(i, line.length);
            write(line);
            changes--;
            i++;
          } else {
            // As many as stand right behind each other, in one go.
            const shift = at - from;
            do {
              to = this.place.data[i] + this.len.data[i];
              place.set(i, this.place.data[i] + shift);
              len.set(i, this.len.data[i]);
              i++;
            } while (i < this.count && !goes(i) && this.place.data[i] - to <= 2 && this.place.data[i] + this.len.data[i] - from <= left);
            for (let here = from; here < to; here += PIECE) write(bytes(here, Math.min(to, here + PIECE)));
          }
          between(to, i < this.count ? this.place.data[i] : this.end);
          left -= to - from;
        }
        flush();
      };
      between(0, this.place.data[0]);
      while (i < this.count) {
        turn();
        if (i < this.count) await new Promise((r) => setImmediate(r));
        else {
          // Everything is there. Get it onto the disk while others go on: what they save meanwhile
          // is little, and is brought along below, without letting go.
          await new Promise<void>((ok, no) => fs.fsync(out!, (err) => (err ? no(err) : ok())));
          while (i < this.count) turn();
        }
      }
      fs.fdatasyncSync(out);
      fs.closeSync(out);
      out = undefined;
      stillOurs(`${file}.lock`);
      // Windows doesn't put a file in the place of one that is open. Elsewhere, letting go of the old
      // one later (below) keeps the system from clearing gigabytes while everyone waits.
      if (process.platform === 'win32') {
        fs.closeSync(src);
        src = undefined;
      }
      fs.renameSync(temp, real);
      this.place = place;
      this.len = len;
      this.end = at;
      return done();
    } finally {
      this.rewriting = false;
      if (out !== undefined) fs.closeSync(out);
      if (src !== undefined) fs.close(src, () => {});
      fs.rmSync(temp, { force: true });
    }
  }

  /** How big the log is, and how much room the disk still has (if the system says). */
  room(): { bytes: number; free?: number } {
    if (!this.file) return { bytes: 0 };
    try {
      const s = fs.statfsSync(path.dirname(realFile(this.file)));
      return { bytes: this.end, free: s.bavail * s.bsize };
    } catch {
      return { bytes: this.end };
    }
  }

  /** Why the next event would be lost, or null. Looks at the disk itself: an error from an hour ago may be over. */
  cannotSave(): string | null {
    if (!this.file) return null;
    try {
      stillOurs(`${this.file}.lock`);
      fs.accessSync(path.dirname(this.file), fs.constants.W_OK);
      if (fs.existsSync(this.file)) fs.accessSync(this.file, fs.constants.W_OK);
    } catch (err) {
      return (err as Error).message;
    }
    const { free } = this.room();
    return free !== undefined && free < LEAST_ROOM ? `The disk with ${path.dirname(this.file)} is full.` : null;
  }

  // ───────────── reading ─────────────

  /** The events with these numbers, in this order. One that can't be read is left out, and said. */
  private read(which: number[]): StoredEvent[] {
    if (this.mem) return which.map((i) => this.mem![i]);
    if (!which.length) return [];
    const out: StoredEvent[] = [];
    this.eachOf(which, (e) => out.push(e));
    return out;
  }
  private eachOf(which: Iterable<number>, fn: (e: StoredEvent) => void) {
    if (this.mem) {
      for (const i of which) fn(this.mem[i]);
      return;
    }
    let fd: number | undefined; // a new log has no file before its first event
    try {
      let buf = Buffer.allocUnsafe(64 * 1024);
      for (const i of which) {
        fd ??= fs.openSync(this.file!, 'r');
        const n = this.len.data[i];
        if (buf.length < n) buf = Buffer.allocUnsafe(n * 2);
        const got = fs.readSync(fd, buf, 0, n, this.place.data[i]);
        const e = parse(buf.toString('utf8', 0, got));
        if (e?.position === this.pos.data[i]) fn(e);
        else console.warn(`[events] event ${this.pos.data[i]} in ${this.file} can’t be read`);
      }
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  readStream(stream: string): StoredEvent[] {
    const which: number[] = [];
    for (let i = this.newest.get(stream) ?? -1; i !== -1; i = this.prev.data[i]) which.push(i);
    return this.read(which.reverse());
  }

  /** The event at this position, or the last one before it. */
  at(position: number): StoredEvent | undefined {
    const i = this.firstAfter(position) - 1;
    return i < 0 ? undefined : this.read([i])[0];
  }

  /** Was there ever an event of this kind in this stream? */
  has(stream: string, type: string): boolean {
    const id = this.typeIds.get(type);
    if (id === undefined) return false;
    for (let i = this.newest.get(stream) ?? -1; i !== -1; i = this.prev.data[i]) if (this.type.data[i] === id) return true;
    return false;
  }

  /** The newest events first, at most `limit` of them. */
  latest(o: { limit: number; after?: number; type?: string; stream?: string }): StoredEvent[] {
    const id = o.type === undefined ? undefined : this.typeIds.get(o.type);
    if (o.type !== undefined && id === undefined) return [];
    const which: number[] = [];
    for (let i = o.stream === undefined ? this.count - 1 : (this.newest.get(o.stream) ?? -1); i !== -1 && which.length < o.limit; i = o.stream === undefined ? i - 1 : this.prev.data[i]) {
      if (this.pos.data[i] <= (o.after ?? 0)) break;
      if (id === undefined || this.type.data[i] === id) which.push(i);
    }
    return this.read(which);
  }

  /** Every event, oldest first, one at a time: only of these kinds, and only between these positions (after, up to). */
  each(fn: (e: StoredEvent) => void, o: { types?: Iterable<string>; after?: number; upTo?: number } = {}) {
    const ids = o.types && new Set([...o.types].map((t) => this.typeIds.get(t)));
    const { count, type, pos } = this;
    const from = this.firstAfter(o.after ?? 0);
    this.eachOf(
      (function* () {
        for (let i = from; i < count && pos.data[i] <= (o.upTo ?? Infinity); i++) if (!ids || ids.has(type.data[i])) yield i;
      })(),
      fn,
    );
  }

  /** All of `$all` after a position, at once in memory. For tests and small logs. */
  readAll(after = 0): StoredEvent[] {
    const from = this.firstAfter(after);
    return this.read(Array.from({ length: this.count - from }, (_, i) => from + i));
  }

  /**
   * Positions only ever increase, but logs written by older versions can have gaps, so find
   * the first event after `after` by position (binary search) rather than assuming index = p-1.
   */
  private firstAfter(after: number): number {
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.pos.data[mid] <= after) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Catch-up subscription: replay history after `from` (only these kinds, if given), then receive every live event. */
  subscribe(fn: (e: StoredEvent) => void, from: number | 'live' = 'live', types?: Iterable<string>): () => void {
    if (from !== 'live') this.each(fn, { after: from, types });
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get size() {
    return this.count;
  }
}

type Cuts = Map<string, Buffer[]>;

/** A list of numbers that grows, without the weight of a normal list. */
class Column<T extends Float64Array | Uint32Array | Uint16Array | Int32Array> {
  data: T;
  constructor(private readonly make: (n: number) => T) {
    this.data = make(1024);
  }
  set(i: number, v: number) {
    if (i >= this.data.length) {
      const more = this.make(this.data.length * 2);
      more.set(this.data);
      this.data = more;
    }
    this.data[i] = v;
  }
}

const isAt = (buf: Buffer, what: Buffer, i: number) => i + what.length <= buf.length && buf.compare(what, 0, what.length, i, i + what.length) === 0;
/**
 * A line without the texts of these fields. `,"name":"` can only be a field: inside a text, a quote
 * has a \ before it. And a text ends at the first quote that has none.
 */
function emptied(buf: Buffer, start: number, end: number, fields: Buffer[]): string {
  let out = '';
  let from = start;
  for (const f of fields) {
    const i = buf.subarray(from, end).indexOf(f);
    if (i === -1) continue;
    const text = from + i + f.length;
    let q = buf.indexOf(QUOTE, text);
    for (; q !== -1 && q < end; q = buf.indexOf(QUOTE, q + 1)) {
      let slashes = 0;
      while (buf[q - 1 - slashes] === 0x5c) slashes++;
      if (slashes % 2 === 0) break;
    }
    if (q === -1 || q >= end) break;
    out += buf.toString('utf8', from, text);
    from = q;
  }
  return out + buf.toString('utf8', from, end);
}
/** The text up to the next quote, if it is nothing but plain letters. */
function plain(buf: Buffer, i: number, end: number): string | null {
  const q = buf.indexOf(QUOTE, i);
  if (q === -1 || q >= end) return null;
  for (let k = i; k < q; k++) if (buf[k] >= 0x80 || buf[k] === 0x5c) return null;
  return buf.toString('latin1', i, q);
}
function realFile(file: string) {
  try {
    return fs.realpathSync(file);
  } catch {
    return file; // not there yet
  }
}
function parse(text: string): StoredEvent | undefined {
  try {
    const e = JSON.parse(text);
    return e && typeof e === 'object' && typeof e.position === 'number' ? e : undefined;
  } catch {
    return undefined;
  }
}
