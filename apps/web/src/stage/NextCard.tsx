import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { TasksView } from '@t-cap/shared';
import type { Opening } from '../components/Opening';
import { Resume } from '../components/Resume';
import { Spinner } from '../components/ui';
import { useDraggable } from '../lib/drag';
import { placePaint } from '../lib/tasks';
import { when } from '../lib/time';

/** In the middle of your tools: the one thing that takes the least to finish. Drag it onto a tool to go on there. */
export function NextCard({ view, opening }: { view: TasksView; opening: Opening }) {
  const first = view.next.map((x) => ({ ...x, c: view.chats.find((c) => c.id === x.id)! })).find((x) => x.c);
  const c = first?.c;
  const place = view.places.find((p) => p.id === c?.place);
  const to = view.places.find((p) => p.id === first?.to);
  const { props, dragging } = useDraggable({ kind: 'chat', id: c?.id ?? '', label: c?.title ?? '', origin: c?.place, ...(place ? { color: placePaint(place, view.places).background, icon: placePaint(place, view.places).color } : {}) }, { disabled: !c });
  if (!c || !place)
    return (
      <div className="next-card rise text-center" data-testid="next-none">
        <p className="text-[20px] leading-6 font-[640]">{view.chats.length ? 'Nothing is waiting for you' : 'Your chats show up here by themselves'}</p>
        <p className="mt-2 text-inv-fg-2">{view.chats.length ? 'Start something new, or open a tool for its older chats.' : 'Start one in any of your tools as you always do, or here.'}</p>
        <button className="stage-go mx-auto mt-4" onClick={() => opening.newTask()}>
          New task
        </button>
      </div>
    );
  const more = view.next.length - 1;
  return (
    <div {...props} className="next-card rise cursor-grab" data-dragging={dragging} data-testid="next-card" aria-label={`Easiest to finish: ${c.title}`}>
      <p className="text-[15px] leading-5 text-inv-fg-2">{first!.why}</p>
      <p className="mt-1.5 line-clamp-2 text-[21px] leading-[25px] font-[640] tracking-[-0.005em]" title={c.title}>
        {c.title}
      </p>
      <p className="mt-1.5 truncate text-[14px] text-inv-fg-2">
        {place.name} in {c.project}, {when(c.at)}
      </p>
      <div className="mt-4 flex items-center gap-4">
        {to ? (
          <button className="stage-go" disabled={!!opening.busy} onClick={() => opening.move(c, to)} data-testid="next-go">
            {opening.busy === c.id && <Spinner className="text-current" />} Go on in {to.name}
          </button>
        ) : (
          <Resume c={c} view={view} opening={opening} className="stage-go" testId="next-go" focus />
        )}
        {more > 0 && (
          <Link to="/continue" draggable={false} className="flex items-center gap-1.5 text-[15px] font-[560] underline-offset-4 hover:underline focus-visible:outline-current" data-testid="next-more">
            {more} more <ArrowRight className="size-4" />
          </Link>
        )}
      </div>
    </div>
  );
}
