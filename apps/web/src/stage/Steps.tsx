import { ArrowRight, Check } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import type { Checkpoint, PastChat } from '@t-cap/shared';
import { cx } from '../components/ui';
import { around, tasksApi } from '../lib/tasks';
import { count } from '../lib/words';

/** One question and nothing else: its words are the title already, so say how it stands instead. */
const stands = (s: Checkpoint, c: PastChat) => (s.state === 'done' ? 'Answered' : c.now ? 'Working on it now' : c.end === 'question' ? 'Waiting for your answer' : c.end === 'limit' ? 'Stopped at the limit' : 'Stopped partway');
const same = (a: string, b: string) => a.slice(0, 40).toLowerCase() === b.slice(0, 40).toLowerCase();

/** What a chat has behind it, and where it is now. */
export function Steps({ c, most, className }: { c: PastChat; most: number; className?: string }) {
  const { data, error } = useQuery({
    queryKey: ['steps', c.id, c.at],
    queryFn: () => tasksApi.steps(c.id),
    staleTime: Infinity,
    retry: false,
    placeholderData: (had) => had,
  });
  if (error && !data) return <p className={cx('text-ink-3', className)}>{error.message}</p>;
  if (!data)
    return (
      <div className={cx('space-y-3 py-1', className)} role="status" aria-label="Reading its checkpoints">
        {[70, 88, 54].map((w) => (
          <span key={w} className="waits block h-3 bg-well" style={{ width: `${w}%` }} />
        ))}
      </div>
    );
  const { shown, before, after } = around(data.steps, most);
  const earlier = before + data.earlier;
  const alone = data.steps.length === 1 && !data.own && same(data.steps[0].text, c.title);
  return (
    <ol className={className} data-testid="steps" data-own={data.own || undefined}>
      {earlier > 0 && <li className="pb-1.5 pl-[30px] text-[14px] text-ink-3">{count(earlier, 'earlier step')}</li>}
      {shown.map((s, i) => (
        <li key={i} className={cx('step flex gap-2.5 py-[5px] text-[15px] leading-5', s.state === 'done' ? 'text-ink-2' : 'text-ink', s.state === 'now' && 'font-[620]')} style={{ animationDelay: `${i * 45}ms` }}>
          <span className={cx('mt-px grid size-5 shrink-0 place-items-center', s.state === 'done' ? 'bg-ok-wash text-ok' : s.state === 'now' ? 'bg-inv-bg text-inv-fg' : 'shadow-[inset_0_0_0_1.5px_var(--line-strong)]')}>
            {s.state === 'done' ? <Check className="size-3.5" strokeWidth={3} /> : s.state === 'now' ? <ArrowRight className="size-3.5" strokeWidth={2.6} /> : null}
          </span>
          <span className="sr-only">{s.state === 'done' ? 'Done: ' : s.state === 'now' ? 'Here now: ' : 'To do: '}</span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2" title={s.text}>
              {alone ? stands(s, c) : s.text}
            </span>
            {s.names && <span className="mt-0.5 line-clamp-2 text-[14px] font-[440] break-words text-ink-2">{s.names.join(', ')}</span>}
          </span>
          {!!s.files && <span className="num shrink-0 text-[13px] leading-5 font-[440] text-ink-3">{count(s.files, 'file')}</span>}
        </li>
      ))}
      {after > 0 && <li className="pt-1.5 pl-[30px] text-[14px] text-ink-3">{after} more to do</li>}
    </ol>
  );
}
