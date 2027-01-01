import { AppWindow, ChevronDown, Code, SquareTerminal } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { OpenIn, PastChat, TasksView } from '@t-cap/shared';
import { ways } from '../lib/tasks';
import type { Opening } from './Opening';
import { Pick, PickItem, Spinner } from './ui';

const ICON: Record<OpenIn, typeof Code> = { terminal: SquareTerminal, vscode: Code, app: AppWindow };

/**
 * Opens a chat again. It asks where, when there is more than one place: the one you took last is
 * first and has the focus, so a second Enter is enough.
 */
export function Resume({ c, view, opening, className, disabled, title, testId = 'resume', up, align, focus }: { c: PastChat; view: TasksView; opening: Opening; className?: string; disabled?: boolean; title?: string; testId?: string; up?: boolean; align?: 'left' | 'right'; /** Take the focus when nothing else has it, so Enter is all it needs. */ focus?: boolean }) {
  const all = ways(c, view);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (focus && (!document.activeElement || document.activeElement === document.body)) box.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [focus]);
  const off = disabled || !!opening.busy;
  const busy = opening.busy === c.id && <Spinner className="text-current" />;
  return (
    <span ref={box} className="contents">
      {all.length < 2 ? (
        <button type="button" onClick={() => opening.resume(c, all[0]?.id)} disabled={off} title={title} data-testid={testId} className={className}>
          {busy} Resume
        </button>
      ) : (
        <Pick
          label={`Resume “${c.title}”`}
          title={title}
          testId={testId}
          className={className}
          disabled={off}
          up={up}
          align={align}
          items={(close) =>
            all.map((w) => {
              const Icon = ICON[w.id];
              return (
                <PickItem key={w.id} testId={`open-in-${w.id}`} onClick={() => (close(), opening.resume(c, w.id))}>
                  <Icon className="size-[18px] shrink-0 self-start mt-0.5" strokeWidth={1.9} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-[560]">{w.name}</span>
                    {w.note && <span className="block max-w-[260px] text-[14px] leading-[18px] text-ink-3">{w.note}</span>}
                  </span>
                </PickItem>
              );
            })
          }
        >
          {busy} Resume <ChevronDown className="size-4" />
        </Pick>
      )}
    </span>
  );
}
