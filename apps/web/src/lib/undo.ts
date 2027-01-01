/**
 * Undo.
 *
 * Why undo instead of "Are you sure?": dragging is meant to be fast and loose: you put a skill in a
 * tool, try another, pull it off. A confirm dialog would tax every one of those moves to
 * guard against the rare mistake. Undo costs nothing until you need it.
 *
 * Every change made by a gesture is recorded as a pair of async functions. ⌘Z / Ctrl+Z undoes
 * the last one, ⇧⌘Z / Ctrl+Y redoes it, and the toast that reports a change carries an Undo
 * button. Fifty steps are kept; a new change after an undo drops the redo history, as everywhere.
 */
import { useEffect } from 'react';
import { unheard } from './api';

export interface Change {
  label: string;
  /** It moved something in your AI tools. */
  tools?: true;
  /**
   * `false` when it couldn't be done (and the person was told why): then there is nothing to redo either.
   * `'later'` when T-Cap didn't answer: it stays the last change, or the next Ctrl+Z would take back an older one.
   */
  undo: () => Promise<unknown> | unknown;
  redo: () => Promise<unknown> | unknown;
}

const LIMIT = 50;
const past: Change[] = [];
const future: Change[] = [];

export function record(change: Change) {
  past.push(change);
  if (past.length > LIMIT) past.shift();
  future.length = 0;
}

/**
 * A change that is still on its way. A file can be written before the page hears about it, so a
 * quick Ctrl+Z would otherwise take back the change before this one.
 */
const running = new Set<Promise<unknown>>();
export function during<T>(fn: () => Promise<T>): Promise<T> {
  const p = fn();
  running.add(p);
  const done = () => void running.delete(p);
  p.then(done, done);
  return p;
}

/** Undo and redo one at a time, in the order they were asked for, each after what was still running. */
let line: Promise<unknown> = Promise.resolve();
function inLine<T>(fn: () => Promise<T>): Promise<T> {
  const next = line.then(async () => {
    await Promise.allSettled([...running]);
    return fn();
  });
  line = next.catch(() => {});
  return next;
}

/** Take the change at `i` out of one list and, once it is done, put it on the other. */
async function step(how: 'undo' | 'redo', from: Change[], to: Change[], i = from.length - 1) {
  const c = from[i];
  if (!c) return;
  from.splice(i, 1);
  try {
    const r = await c[how]();
    if (r === false) return;
    if (r === 'later') return void from.splice(i, 0, c);
  } catch (e) {
    if (unheard(e)) from.splice(i, 0, c);
    throw e;
  }
  to.push(c);
  return c;
}

export const undoLast = (): Promise<Change | undefined> => inLine(() => step('undo', past, future));
export const redoLast = (): Promise<Change | undefined> => inLine(() => step('redo', future, past));

/** T-Cap was taken out of the tools, and that turned all of these back: there is nothing left of them to undo. */
export function forgetTools() {
  for (const stack of [past, future]) stack.splice(0, stack.length, ...stack.filter((c) => !c.tools));
}

/** Undo one specific change (from its toast), wherever it is in the stack. */
export const undoChange = (change: Change): Promise<Change | undefined> =>
  inLine(async () => {
    const i = past.lastIndexOf(change);
    return i < 0 ? undefined : step('undo', past, future, i);
  });

/** Bind ⌘Z / ⇧⌘Z (Ctrl+Z / Ctrl+Y) while mounted. Ignored while typing in a field. */
export function useUndoKeys(report: (text: string) => void) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.closest('input, textarea, select, [contenteditable="true"]') || document.body.classList.contains('is-dragging'))) return;
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      const redo = (k === 'z' && e.shiftKey) || k === 'y';
      if (k !== 'z' && k !== 'y') return;
      e.preventDefault();
      void (redo ? redoLast() : undoLast()).then((c) => c && report(`${redo ? 'Redid' : 'Undid'}: ${c.label}`), (err: Error) => report(`Couldn’t ${redo ? 'redo' : 'undo'}: ${err.message}`));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [report]);
}
