import { ArrowLeft, ArrowRight, Check } from 'lucide-react';
import { useEffect, useLayoutEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { PastChat, TasksView } from '@t-cap/shared';
import { MoveTo } from '../components/MoveTo';
import type { Opening } from '../components/Opening';
import { Resume } from '../components/Resume';
import { Button, Spinner, cx, useToast } from '../components/ui';
import { useDraggable } from '../lib/drag';
import { queryClient } from '../lib/hooks';
import { placePaint, tasksApi, wentOn } from '../lib/tasks';
import { when } from '../lib/time';
import { Glyph } from './Glyph';
import { away, cards } from './layout';
import { Steps } from './Steps';

/**
 * The few chats, from any tool, that take the least to finish, easiest first. One is in the middle;
 * the next ones wait at its sides and slide in. The order is the one you came in to: it doesn't
 * change under your hands while you read.
 */
export function CentreStage({ view, size, opening }: { view: TasksView; size: { w: number; h: number }; opening: Opening }) {
  const toast = useToast();
  const [params] = useSearchParams();
  const asked = params.get('chat');
  const first = () => [...new Set([...(asked ? [asked] : []), ...view.next.map((x) => x.id)])];
  const [ids, setIds] = useState(first);
  const [at, setAt] = useState(0);
  useEffect(() => {
    setIds(first());
    setAt(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  // What came up since joins at the end.
  const fresh = view.next.filter((x) => !ids.includes(x.id)).map((x) => x.id).join('\n');
  const [gone, setGone] = useState<string[]>([]);
  useEffect(() => {
    if (fresh) setIds((now) => [...now, ...fresh.split('\n').filter((id) => !now.includes(id) && !gone.includes(id))]);
  }, [fresh, gone]);

  // One that was moved leaves, unless it is the one you came for.
  const list = ids.flatMap((id) => view.chats.find((c) => c.id === id && (id === asked || !wentOn(view.chats, c))) ?? []);
  const n = list.length;
  const here = n ? ((at % n) + n) % n : 0;
  const go = (by: number) => setAt(n < 3 ? Math.min(Math.max(here + by, 0), n - 1) : at + by);
  useLayoutEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || document.body.classList.contains('is-dragging') || (e.target as HTMLElement).closest('input, textarea, select, [role="dialog"], [data-list]')) return;
      if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const again = () => queryClient.invalidateQueries({ queryKey: ['tasks'] });
  const done = (c: PastChat) => {
    const was = ids.indexOf(c.id);
    setGone((g) => [...g, c.id]);
    setIds((now) => now.filter((x) => x !== c.id));
    setAt(here >= n - 1 ? 0 : here);
    const back = () => {
      setGone((g) => g.filter((x) => x !== c.id));
      setIds((now) => (now.includes(c.id) ? now : [...now.slice(0, was), c.id, ...now.slice(was)]));
      setAt(was);
    };
    tasksApi
      .done(c.id, true)
      .then(again)
      .then(() => toast('ok', 'Done', { detail: 'It comes back when something new is said in it.', action: { label: 'Undo', run: () => void tasksApi.done(c.id, false).then(() => (back(), again())).catch((e: Error) => toast('error', e.message)) } }))
      .catch((e: Error) => (back(), toast('error', e.message)));
  };

  if (!n)
    return (
      <div className="rise absolute inset-0 grid place-content-center justify-items-center gap-2 px-6 text-center" data-testid="continue-none">
        <p className="text-[26px] leading-8 font-[640]">Nothing is waiting for you</p>
        <p className="max-w-[44ch] text-ink-2">What you start in any of your tools shows up here when it stops halfway or asks you something.</p>
        <Button variant="primary" className="mt-3" onClick={() => opening.newTask()}>
          New task
        </Button>
      </div>
    );
  const box = cards(size.w, size.h);
  const most = Math.min(Math.max(Math.floor((box.height - 320) / 32), 3), 9);
  return (
    <section aria-label="What takes the least to finish" data-testid="centre-stage">
      {n > 1 && (
        <div className="absolute top-4 left-1/2 z-[6] flex -translate-x-1/2 items-center @max-[719px]:top-[60px]">
          <button onClick={() => go(-1)} disabled={n < 3 && here === 0} className="grid size-10 place-items-center hover:bg-well disabled:opacity-30" aria-label="The one before">
            <ArrowLeft className="size-[18px]" />
          </button>
          <span className="num min-w-14 text-center text-ink-2" aria-live="polite">
            {here + 1} of {n}
          </span>
          <button onClick={() => go(1)} disabled={n < 3 && here === n - 1} className="grid size-10 place-items-center hover:bg-well disabled:opacity-30" aria-label="The next one" data-testid="next-one">
            <ArrowRight className="size-[18px]" />
          </button>
        </div>
      )}
      {list.map((c, i) => {
        const d = away(i, here, n);
        const near = Math.abs(d) <= 1;
        return (
          <div
            key={c.id}
            className="centre-card"
            data-at={d === 0 ? 'middle' : near ? 'side' : 'behind'}
            style={{ width: box.width, height: box.height, zIndex: 3 - Math.min(Math.abs(d), 2), transform: `translate(-50%, 0) translateX(${Math.sign(d) * (near ? 1 : 0.5) * box.away}px) scale(${d === 0 ? 1 : near ? box.side : 0.7})` }}
          >
            {near && <Card c={c} view={view} opening={opening} middle={d === 0} onDone={() => done(c)} most={most} />}
            {d !== 0 && near && <button className="absolute inset-0 z-[2] cursor-pointer" aria-label={`Bring in ${c.title}`} onClick={() => go(d)} data-testid={d > 0 ? 'side-next' : 'side-before'} />}
          </div>
        );
      })}
    </section>
  );
}

function Card({ c, view, opening, middle, onDone, most }: { c: PastChat; view: TasksView; opening: Opening; middle: boolean; onDone: () => void; most: number }) {
  const p = view.places.find((x) => x.id === c.place)!;
  const paint = placePaint(p, view.places);
  const next = view.next.find((x) => x.id === c.id);
  const to = view.places.find((x) => x.id === next?.to);
  const { props, dragging } = useDraggable({ kind: 'chat', id: c.id, label: c.title, origin: c.place, color: paint.background, icon: paint.color }, { disabled: !middle || c.gone });
  const on = view.places.find((x) => x.id === wentOn(view.chats, c)?.place);
  const stuck = !to && !c.app && (!!p.missing || !!c.gone);
  return (
    <article {...props} tabIndex={middle ? 0 : -1} inert={!middle} aria-label={c.title} data-dragging={dragging} data-testid={middle ? 'centre-card' : undefined} className="maker-card" style={{ ...props.style, background: paint.background, color: paint.color }}>
      <header className="flex items-center gap-2.5 text-[15px] font-[600]">
        <Glyph tool={p.tool} className="size-6 shrink-0" />
        <span className="truncate">{c.app ? `${p.name} app` : p.name}</span>
        <span className="ml-auto shrink-0 truncate font-[500]" title={c.folder}>
          {c.project}, {c.now ? 'now' : when(c.at)}
        </span>
      </header>
      <h2 className="mt-4 line-clamp-2 shrink-0 text-[28px] leading-8 font-[660] tracking-[-0.012em]" title={c.title}>
        {c.title}
      </h2>
      <p className="mt-2 shrink-0 text-[16px] leading-[22px] font-[620]">{c.now ? 'It is working on this now.' : on ? `It goes on in ${on.name}.` : (next?.why ?? (c.gone ? 'Its folder is gone, so it can’t go on.' : `You were here ${when(c.at)}.`))}</p>
      {(c.said ?? c.asked) && <p className="mt-0.5 line-clamp-2 shrink-0 text-[16px] leading-[22px]">{c.said ?? c.asked}</p>}
      <div className="scrollbar-thin mt-4 min-h-0 flex-1 overflow-y-auto bg-sheet px-4 py-3 text-ink">
        <Steps c={c} most={most} />
      </div>
      <div className="mt-4 flex shrink-0 items-center gap-1">
        {to ? (
          <button className="stage-go ink" disabled={!!opening.busy} onClick={() => opening.move(c, to)} data-testid={middle ? 'centre-go' : undefined}>
            {opening.busy === c.id && <Spinner className="text-current" />} Go on in {to.name}
          </button>
        ) : (
          <Resume c={c} view={view} opening={opening} className="stage-go ink" testId={middle ? 'centre-go' : 'side-go'} disabled={stuck} up focus={middle} />
        )}
        <MoveTo c={c} places={view.places.filter((x) => x.on)} all={view.places} onMove={(x) => opening.move(c, x)} up align="left" className="font-[580] hover:bg-black/12 focus-visible:outline-current" />
        <button onClick={onDone} className={cx('ml-auto flex h-10 items-center gap-1.5 px-3 font-[580] hover:bg-black/12 focus-visible:outline-current')} title="Don’t offer it any more" data-testid={middle ? 'centre-done' : undefined}>
          <Check className="size-4" strokeWidth={2.6} /> Done
        </button>
      </div>
    </article>
  );
}
