import { ArrowLeft, ArrowRight } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { PastChat, Place, TasksView } from '@t-cap/shared';
import { MoveTo } from '../components/MoveTo';
import type { Opening } from '../components/Opening';
import { Resume } from '../components/Resume';
import { Badge, btn } from '../components/ui';
import { useDraggable } from '../lib/drag';
import { placePaint } from '../lib/tasks';
import { when } from '../lib/time';
import { PEEK, below } from './layout';
import { Steps } from './Steps';

const LINES = 52;

/** One tool on top, and its newest chats under it, each with its checkpoints. The only lines in T-Cap. */
export function Sessions({ p, view, size, n, opening }: { p: Place; view: TasksView; size: { w: number; h: number }; n: number; opening: Opening }) {
  const [from, setFrom] = useState(0);
  const chats = view.chats.filter((c) => c.place === p.id);
  const fits = size.w >= 1120 ? 3 : size.w >= 720 ? 2 : 1;
  const shown = chats.slice(from, from + fits);
  const top = below(size.w, size.h, n);
  const paint = placePaint(p, view.places);
  const inner = Math.min(size.w - 32, shown.length * 400);
  const most = Math.min(Math.max(Math.floor((size.h - top - LINES - PEEK - 46 - 220) / 33), 3), 8);
  const x = (i: number) => size.w / 2 + ((i + 0.5) / shown.length - 0.5) * inner;
  return (
    <>
      <svg key={`${from}-${shown.length}`} className="tree" style={{ top }} width={size.w} height={LINES} aria-hidden>
        {shown.map((c, i) => (
          <path key={c.id} pathLength={1} d={`M${size.w / 2} 0V${LINES / 2}H${x(i)}V${LINES}`} stroke={paint.background} />
        ))}
      </svg>
      <div className="scrollbar-thin absolute inset-x-0 overflow-x-hidden overflow-y-auto" style={{ top: top + LINES, bottom: PEEK + 46 }}>
        <ul key={from} className="mx-auto flex items-start pb-2" style={{ width: inner }} data-testid="sessions">
          {shown.map((c, i) => (
            <li key={c.id} className="session-in min-w-0 flex-1 px-2" style={{ animationDelay: `${90 + i * 60}ms` }}>
              <Session c={c} p={p} view={view} opening={opening} most={most} />
            </li>
          ))}
        </ul>
        {!chats.length && <p className="text-center text-[20px] font-[600]">No chats in {p.name} yet</p>}
      </div>
      <div className="absolute inset-x-0 z-[2] flex items-center justify-center gap-1 text-[15px]" style={{ bottom: PEEK + 2 }}>
        {chats.length > fits && (
          <>
            <button className="grid size-10 place-items-center hover:bg-well disabled:opacity-30" disabled={!from} onClick={() => setFrom(Math.max(0, from - fits))} aria-label="Newer chats">
              <ArrowLeft className="size-[18px]" />
            </button>
            <span className="num min-w-28 text-center text-ink-2">
              {from + 1}
              {fits > 1 && shown.length > 1 && ` to ${from + shown.length}`} of {chats.length}
            </span>
            <button className="grid size-10 place-items-center hover:bg-well disabled:opacity-30" disabled={from + fits >= chats.length} onClick={() => setFrom(from + fits)} aria-label="Older chats" data-testid="older">
              <ArrowRight className="size-[18px]" />
            </button>
          </>
        )}
        {chats.length > 0 && (
          <Link to={`/chats?tool=${encodeURIComponent(p.id)}`} className="px-3 text-ink-2 underline decoration-line-strong underline-offset-4 hover:text-ink">
            Find one
          </Link>
        )}
      </div>
    </>
  );
}

function Session({ c, p, view, opening, most }: { c: PastChat; p: Place; view: TasksView; opening: Opening; most: number }) {
  const nav = useNavigate();
  const paint = placePaint(p, view.places);
  const { props, dragging } = useDraggable({ kind: 'chat', id: c.id, label: c.title, origin: c.place, color: paint.background, icon: paint.color }, { disabled: c.gone });
  const open = () => nav(`/continue?chat=${encodeURIComponent(c.id)}`);
  return (
    <article {...props} onClick={(e) => !(e.target as HTMLElement).closest('button, a') && open()} onKeyDown={(e) => (e.key === 'Enter' && e.target === e.currentTarget ? open() : props.onKeyDown(e))} data-dragging={dragging} data-testid={`session-${c.id}`} className="session" style={{ ...props.style, ['--maker' as string]: paint.background }}>
      <div className="p-4 pb-3">
        <div className="line-clamp-2 text-[18px] leading-[22px] font-[640]" title={c.title}>
          {c.title}
        </div>
        {(c.said ?? c.asked) && <p className="mt-1.5 line-clamp-2 text-[15px] leading-5 text-ink-2">{c.said ?? c.asked}</p>}
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[14px] text-ink-3">
          <span title={c.folder}>{c.project}</span>
          <span>{c.now ? 'Working now' : when(c.at)}</span>
          {c.app && <span>in the app</span>}
          {c.limit && (
            <Badge tone="warn" title={c.limit}>
              Hit its limit
            </Badge>
          )}
        </p>
      </div>
      <Steps c={c} most={most} className="border-t border-line bg-well/60 px-4 py-3" />
      <div className="flex items-center gap-1 p-3">
        {c.gone && !c.app ? (
          <span className="px-1 py-2 text-[14px] text-ink-3" title={c.folder}>
            Its folder is gone
          </span>
        ) : (
          <Resume c={c} view={view} opening={opening} className={btn()} disabled={!!p.missing && !c.app} up />
        )}
        <MoveTo c={c} places={view.places.filter((x) => x.on)} all={view.places} onMove={(to) => opening.move(c, to)} up />
      </div>
    </article>
  );
}
