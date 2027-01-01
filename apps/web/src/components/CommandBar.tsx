import { Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { findChats, placePaint, useTasks } from '../lib/tasks';
import { when } from '../lib/time';
import { cx } from './ui';

/**
 * Ctrl K: a few letters of a chat, Enter, and it stands in front of you with Resume under your
 * finger. Also the way to every page without a mouse.
 */
const OPEN = 'tcap:commands';
export const openCommands = () => window.dispatchEvent(new Event(OPEN));

interface Command {
  key: string;
  text: string;
  /** Extra words that also find it. */
  also?: string;
  hint?: string;
  /** The colour of the tool it is in. */
  color?: string;
  run: () => void;
}

export function CommandBar({ onTheme }: { onTheme: () => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = () => setOpen(true);
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener(OPEN, show);
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener(OPEN, show);
      window.removeEventListener('keydown', k);
    };
  }, []);
  return open ? <Bar onTheme={onTheme} onClose={() => setOpen(false)} /> : null;
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter(Boolean);

function Bar({ onTheme, onClose }: { onTheme: () => void; onClose: () => void }) {
  const nav = useNavigate();
  const { data: view } = useTasks();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const shown = useMemo(() => {
    const go = (to: string) => () => void nav(to);
    const pages: Command[] = [
      { key: 'tasks', text: 'Tasks', also: 'home tools next', hint: '1', run: go('/') },
      { key: 'continue', text: 'Continue', also: 'easiest finish checkpoints', hint: '2', run: go('/continue') },
      { key: 'chats', text: 'All chats', also: 'history sessions list', hint: '3', run: go('/chats') },
      { key: 'tools', text: 'My tools', also: 'rules skills servers agents prompts connect', hint: '4', run: go('/tools') },
      { key: 'memory', text: 'Shared memory', also: 'notes handoff saved', run: go('/tools?memory') },
      { key: 'theme', text: 'Switch between light and dark', also: 'theme', run: onTheme },
    ];
    const t = words(q);
    const fits = pages.filter((x) => t.every((w) => words(`${x.text} ${x.also ?? ''}`).some((h) => h.startsWith(w))));
    const chats = view ? findChats(view.chats, q, null, null) : [];
    const found = chats.slice(0, t.length ? 20 : 6).map((c): Command => {
      const p = view!.places.find((x) => x.id === c.place)!;
      return { key: c.id, text: c.title, hint: `${c.project}, ${when(c.at)}`, color: placePaint(p, view!.places).background, run: go(`/continue?chat=${encodeURIComponent(c.id)}`) };
    });
    return [...found, ...fits];
  }, [q, view, nav, onTheme]);

  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    // In braces on purpose: newer browsers return a promise here, and React would call it as the cleanup.
    void list.current?.children[at]?.scrollIntoView({ block: 'nearest' });
  }, [at]);
  const run = (x?: Command) => {
    if (!x) return;
    onClose();
    x.run();
  };
  return (
    <div className="fixed inset-0 z-[80] flex justify-center bg-scrim px-4 pt-[12vh]" onMouseDown={onClose}>
      <div role="dialog" aria-modal aria-label="Find a chat" className="rise flex h-fit max-h-[70vh] w-full max-w-2xl flex-col bg-sheet shadow-over" onMouseDown={(e) => e.stopPropagation()}>
        <label className="flex shrink-0 items-center gap-3 border-b border-line-strong px-5">
          <Search className="size-5 text-ink-3" strokeWidth={1.9} />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            role="combobox"
            aria-expanded
            aria-controls="commands"
            aria-activedescendant={shown[at] ? `cmd-${at}` : undefined}
            placeholder="Find a chat in any tool"
            className="h-14 w-full bg-transparent text-[18px] outline-none placeholder:text-ink-3"
            data-testid="commands"
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              else if (e.key === 'ArrowDown') setAt((i) => Math.min(shown.length - 1, i + 1));
              else if (e.key === 'ArrowUp') setAt((i) => Math.max(0, i - 1));
              else if (e.key === 'Enter') run(shown[at]);
              else return;
              e.preventDefault();
            }}
          />
        </label>
        <div ref={list} id="commands" role="listbox" className="scrollbar-thin min-h-0 overflow-y-auto py-2">
          {shown.map((x, i) => (
            <button key={x.key} id={`cmd-${i}`} role="option" aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => run(x)} className={cx('flex h-10 w-full items-center gap-3 px-5 text-left text-[16px]', i === at && 'bg-inv-bg text-inv-fg')}>
              <span className="h-5 w-1.5 shrink-0" style={{ background: x.color }} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{x.text}</span>
              {x.hint && <span className={cx('shrink-0 truncate text-[14px]', i === at ? 'text-inv-fg-2' : 'text-ink-3')}>{x.hint}</span>}
            </button>
          ))}
          {!shown.length && <p className="px-5 py-3 text-ink-2">No chat or page like that. Try fewer words.</p>}
        </div>
      </div>
    </div>
  );
}
