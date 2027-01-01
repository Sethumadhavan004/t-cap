/** The note T-Cap leaves for its helper in VS Code. Both sides use this file, so it may only use Node. */
import fs from 'node:fs';
import path from 'node:path';

export interface Note {
  /** The project's folder: the window that has it open takes the note. */
  folder: string;
  title: string;
  file: string;
  args: string[];
  /** Not after this moment. */
  until: number;
}

/** The same folder, however it is written. Windows and Mac don't tell capitals apart. */
export function sameFolder(a: string, b: string): boolean {
  const real = (p: string) => {
    let r = path.resolve(p);
    try {
      r = fs.realpathSync.native(r);
    } catch {
      /* compared as it is written */
    }
    return process.platform === 'linux' ? r : r.toLowerCase();
  };
  return real(a) === real(b);
}

const isNote = (n: any): n is Note => !!n && typeof n === 'object' && [n.folder, n.title, n.file].every((x) => typeof x === 'string' && x) && Array.isArray(n.args) && n.args.every((x: unknown) => typeof x === 'string') && typeof n.until === 'number';

/** Takes the notes for these folders. Two windows can have the same one open: only one of them gets a note. */
export function take(notes: string, folders: string[], now = Date.now()): Note[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(notes).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out: Note[] = [];
  for (const name of names) {
    const at = path.join(notes, name);
    try {
      const n: unknown = JSON.parse(fs.readFileSync(at, 'utf8'));
      if (!isNote(n)) continue;
      if (n.until < now) fs.rmSync(at, { force: true });
      else if (folders.some((f) => sameFolder(f, n.folder))) {
        // Renaming works for one window only. The others find nothing there.
        const mine = `${at}.${process.pid}.taken`;
        fs.renameSync(at, mine);
        fs.rmSync(mine, { force: true });
        out.push(n);
      }
    } catch {
      /* another window has it, or it is being written */
    }
  }
  return out;
}

/** Leaves a note. Written under another name first, so nobody reads half of it. */
export function leave(notes: string, id: string, n: Note): string {
  fs.mkdirSync(notes, { recursive: true, mode: 0o700 });
  const at = path.join(notes, `${id}.json`);
  fs.writeFileSync(`${at}.tmp`, JSON.stringify(n), { mode: 0o600 });
  fs.renameSync(`${at}.tmp`, at);
  return at;
}
