import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Memory, MemoryCandidate, MemoryType } from '@t-cap/shared';
import { MEMORY_TYPES } from '@t-cap/shared';
import { scrubSecrets } from './scrub.js';

/**
 * Claude Code's memory on this machine, read-only:
 *   <config>/CLAUDE.md                        your global instructions
 *   <config>/projects/<p>/memory/*.md         auto-memory, one note per file (MEMORY.md is its index)
 *   <project folder>/CLAUDE.md, CLAUDE.local.md
 * <config> is CLAUDE_CONFIG_DIR when set, and ~/.claude; both are read when both exist.
 *
 * Session transcripts are deliberately not imported: large, mostly noise, and the likeliest place
 * for pasted secrets. They are only peeked at (first few KB) to learn which folder a project is.
 */
const MAX_FILE = 256 * 1024;

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function claudeConfigDirs(env: NodeJS.ProcessEnv = process.env, home = os.homedir()) {
  const dirs = [env.CLAUDE_CONFIG_DIR, path.join(home, '.claude')].filter((d): d is string => !!d).map((d) => path.resolve(d));
  return [...new Set(dirs)].filter((d) => isDir(d));
}

export function discoverClaudeMemory(dirs: string[]): MemoryCandidate[] {
  const out: MemoryCandidate[] = [];
  const seenProjectFiles = new Set<string>();
  for (const dir of dirs) {
    const global = path.join(dir, 'CLAUDE.md');
    const g = readNote(global);
    if (g) out.push(candidate(g, { title: `My global instructions (${path.basename(dir)}/CLAUDE.md)`, description: `Claude Code instructions for every project, from ${global}`, type: 'feedback' }, global));

    const projects = path.join(dir, 'projects');
    for (const enc of listDirs(projects)) {
      const pdir = path.join(projects, enc);
      const folder = projectFolder(pdir);
      // Without a session log the folder name is all there is: Claude Code writes D:\\proj as
      // "D--proj" (every non-alphanumeric becomes "-"), so only the drive part can be undone.
      const project = folder ? path.win32.basename(path.posix.basename(folder)) || folder : enc.replace(/^([A-Za-z])--/, '$1:/');

      const memDir = path.join(pdir, 'memory');
      for (const f of listFiles(memDir)) {
        if (!f.endsWith('.md') || f.toUpperCase() === 'MEMORY.MD') continue;
        const file = path.join(memDir, f);
        const text = readNote(file);
        if (!text) continue;
        const fm = frontmatter(text);
        out.push(
          candidate(text, {
            title: fm.name ? humanise(fm.name) : firstHeading(text) ?? humanise(f.replace(/\.md$/, '')),
            description: fm.description ?? '',
            type: MEMORY_TYPES.includes(fm.type as MemoryType) ? (fm.type as MemoryType) : 'note',
            project,
            body: stripFrontmatter(text),
          }, file),
        );
      }

      if (folder && isDir(folder)) {
        for (const name of ['CLAUDE.md', 'CLAUDE.local.md']) {
          const file = path.join(folder, name);
          if (seenProjectFiles.has(file.toLowerCase())) continue;
          const text = readNote(file);
          if (!text) continue;
          seenProjectFiles.add(file.toLowerCase());
          out.push(candidate(text, { title: `${project}: ${name}`, description: `Claude Code instructions for ${folder}`, type: 'project', project }, file));
        }
      }
    }
  }
  return out;
}

/**
 * What importing each candidate would do, given the notes this person already has:
 * new, unchanged (same file as last time), update (file changed, note not edited here),
 * conflict (both changed: importing keeps both).
 */
export function planImport(cands: MemoryCandidate[], mine: Memory[]): MemoryCandidate[] {
  return cands.map((c) => {
    const key = c.source.path?.toLowerCase();
    const same = key ? mine.filter((m) => m.source.path?.toLowerCase() === key) : [];
    if (!same.length) return { ...c, action: 'new' as const };
    // This exact file text is already here (as the note, or as a kept copy).
    if (same.some((m) => m.source.fileHash === c.source.fileHash)) return { ...c, action: 'unchanged' as const };
    const had = same.find((m) => !m.source.conflictCopy) ?? same[0];
    const editedHere = had.source.importedHash !== undefined && sha256(had.body) !== had.source.importedHash;
    return { ...c, action: editedHere ? ('conflict' as const) : ('update' as const) };
  });
}

function candidate(raw: string, meta: { title: string; description: string; type: MemoryType; project?: string; body?: string }, file: string): MemoryCandidate {
  const { text: body, removed } = scrubSecrets(meta.body ?? raw);
  return {
    title: meta.title.slice(0, 200),
    description: meta.description.slice(0, 500),
    body,
    type: meta.type,
    ...(meta.project ? { project: meta.project } : {}),
    source: { harness: 'claude-code', path: file, fileHash: sha256(raw), importedHash: sha256(body) },
    ...(removed ? { scrubbed: removed } : {}),
  };
}

/** The folder a Claude Code project is for, from the `cwd` its session logs record. */
function projectFolder(pdir: string): string | undefined {
  for (const f of listFiles(pdir)) {
    if (!f.endsWith('.jsonl')) continue;
    let fd: number | undefined;
    try {
      fd = fs.openSync(path.join(pdir, f), 'r');
      const buf = Buffer.alloc(16 * 1024);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      const m = /"cwd"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(buf.subarray(0, n).toString('utf8'));
      if (m) {
        // Kept even if the folder has since moved: it still names the project.
        return JSON.parse(`"${m[1]}"`) as string;
      }
    } catch {
      // unreadable log: try the next one
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }
  return undefined;
}

function frontmatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    // Flat keys and one level of nesting (Claude Code puts `type` under `metadata:`).
    const kv = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (kv && kv[2] && !(kv[1] in out)) out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

const stripFrontmatter = (t: string) => t.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim();
const firstHeading = (t: string) => /^#\s+(.+)$/m.exec(stripFrontmatter(t))?.[1]?.trim();
const humanise = (s: string) => {
  const t = s.replace(/[-_]+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

function readNote(file: string): string | undefined {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size === 0 || st.size > MAX_FILE) return undefined;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}
function isDir(d: string) {
  try {
    return fs.statSync(d).isDirectory();
  } catch {
    return false;
  }
}
function listDirs(d: string) {
  try {
    return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}
function listFiles(d: string) {
  try {
    return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
  } catch {
    return [];
  }
}
