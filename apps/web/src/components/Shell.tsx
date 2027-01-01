import { Moon, Search, Sun } from 'lucide-react';
import { useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { DragLayer } from '../lib/drag';
import { useLiveEvents } from '../lib/hooks';
import { arrived, useStep } from '../lib/step';
import { useUndoKeys } from '../lib/undo';
import { small } from '../lib/window';
import { CommandBar, openCommands } from './CommandBar';
import { ErrorBoundary } from './ErrorBoundary';
import { Thing } from './objects';
import { cx, useToast } from './ui';

/** All there is: your tools and what is next, the few chats to go on with, every chat, and what your tools share. 1 to 4 go there. */
export const PLACES = [
  { to: '/', label: 'Tasks', testId: 'place-tasks' },
  { to: '/continue', label: 'Continue', testId: 'place-continue' },
  { to: '/chats', label: 'All chats', testId: 'place-chats' },
  { to: '/tools', label: 'My tools', testId: 'place-tools' },
];
const stage = (to: string) => to === '/' || to === '/continue' || to.startsWith('/tool/');
const isAt = (to: string, path: string) => path === to || (to === '/' && path.startsWith('/tool/'));

function useTheme() {
  const [dark, setDark] = useState(() => {
    const saved = localStorage.getItem('tcap.theme');
    return saved ? saved === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  });
  document.documentElement.classList.toggle('dark', dark);
  return {
    dark,
    toggle: () => {
      localStorage.setItem('tcap.theme', dark ? 'light' : 'dark');
      setDark(!dark);
    },
  };
}

export function Shell({ children }: { children: ReactNode }) {
  const { connected } = useLiveEvents();
  const { dark, toggle } = useTheme();
  const toast = useToast();
  const { pathname: path } = useLocation();
  const step = useStep();
  useLayoutEffect(arrived, [path]);
  useUndoKeys(useMemo(() => (text: string) => toast('info', text), [toast]));

  // From one of the screens of Tasks to another the tools move by themselves. Elsewhere, one page becomes the other.
  const steps = (to: string) => !(stage(to) && stage(path));
  useLayoutEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).closest('input, textarea, select, [role="dialog"]')) return;
      const to = PLACES[Number(e.key) - 1]?.to;
      if (to && to !== path) step(to);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [step, path]);

  // The small window: Escape goes back to Tasks, and from there out (pages/Tasks.tsx).
  useLayoutEffect(() => {
    if (!small() || stage(path)) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('[role="dialog"]') && !(e.target as HTMLElement).closest('input, textarea') && step('/');
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [step, path]);

  return (
    <div className="flex h-full flex-col md:flex-row">
      <header className="relative z-20 flex shrink-0 flex-wrap items-stretch bg-sheet text-[15px] md:w-[var(--menu)] md:flex-col md:flex-nowrap md:text-[16px]">
        <NavLink to="/" draggable={false} className="flex h-12 min-w-0 flex-1 items-center gap-3 pl-4 md:mb-3 md:h-[72px] md:flex-none" title="T-Cap">
          <Mark />
          <span className="min-w-0">
            <span className="block text-[20px] leading-6 font-[660] tracking-[-0.01em] whitespace-nowrap">T-Cap</span>
            {!connected && <span className="block truncate text-[14px] leading-4 text-warn">Reconnecting…</span>}
          </span>
        </NavLink>
        <nav aria-label="Places" className="scrollbar-thin order-last flex h-11 w-full items-stretch md:order-none md:h-auto md:min-h-0 md:flex-1 md:flex-col md:overflow-y-auto">
          {PLACES.map(({ to, label, testId }, i) => {
            const here = isAt(to, path);
            return (
              <NavLink
                key={to}
                to={to}
                onClick={(e) => {
                  if (path === to || !steps(to) || e.metaKey || e.ctrlKey || e.shiftKey) return;
                  e.preventDefault();
                  step(to);
                }}
                title={`${label} (press ${i + 1})`}
                data-testid={testId}
                aria-current={here ? 'page' : undefined}
                draggable={false}
                className={cx('flex h-full items-center px-3.5 whitespace-nowrap max-md:flex-1 max-md:justify-center max-sm:px-2 md:h-11 md:w-full md:px-4', here ? 'bg-well font-[640] text-ink shadow-[inset_0_-3px_0_var(--ink)] md:shadow-[inset_4px_0_0_var(--ink)]' : 'text-ink-2 hover:text-ink')}
              >
                {label}
              </NavLink>
            );
          })}
        </nav>
        <div className="flex h-12 items-stretch pr-2 md:mt-auto md:h-14 md:px-2">
          <button onClick={openCommands} className="grid w-10 place-items-center text-ink-2 hover:text-ink" title="Find a chat (Ctrl K or ⌘K)" aria-label="Find a chat" data-testid="open-commands">
            <Search className="size-[18px]" strokeWidth={1.9} />
          </button>
          <button onClick={toggle} className="grid w-10 place-items-center text-ink-2 hover:text-ink" title={dark ? 'Light' : 'Dark'} aria-label={dark ? 'Use the light theme' : 'Use the dark theme'}>
            {dark ? <Sun className="size-[18px]" strokeWidth={1.9} /> : <Moon className="size-[18px]" strokeWidth={1.9} />}
          </button>
        </div>
      </header>
      <main className="relative z-[1] min-h-0 min-w-0 flex-1">{children}</main>
      <ErrorBoundary over resetKey={path}>
        <CommandBar onTheme={toggle} />
      </ErrorBoundary>
      <DragLayer render={(p) => <Thing p={p} carried />} />
    </div>
  );
}

/** Blocks, and one of them moved: what T-Cap is for. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 26 26" aria-hidden className="shrink-0">
      <path fill="currentColor" d="M0 0h8v26H0zM9 0h8v12H9zM18 13h8v13h-8z" />
      <path fill="currentColor" opacity=".28" d="M9 13h8v13H9zM18 0h8v12h-8z" />
    </svg>
  );
}
