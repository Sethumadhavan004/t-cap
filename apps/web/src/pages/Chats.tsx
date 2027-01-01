import { ChevronDown, Plus, Search, SlidersHorizontal } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { PastChat, Place, TasksView } from '@t-cap/shared';
import { MoveTo } from '../components/MoveTo';
import { type Opening, useOpening } from '../components/Opening';
import { Resume } from '../components/Resume';
import { Badge, Button, Empty, Page, PageLoading, Pick, PickItem, btn, cx } from '../components/ui';
import { useDraggable, useDropTarget } from '../lib/drag';
import { dayOf, findChats, placePaint, tokens, useTasks } from '../lib/tasks';
import { when } from '../lib/time';
import { count } from '../lib/words';

/**
 * Every chat you have in every coding tool and account, newest first: for the one that isn't
 * among the few on Tasks. Resume it where it is, or move it on with all that was said.
 */
export function ChatsPage() {
  const { data, error } = useTasks();
  if (error && !data) return <p className="p-8 text-danger">{error.message}</p>;
  if (!data) return <PageLoading what="your chats" />;
  return <Chats view={data} />;
}

const SHOWN = 40;

function Chats({ view }: { view: TasksView }) {
  const opening = useOpening(view);
  const { move, dialogs, newTask, yourTools } = opening;
  const [params, setParams] = useSearchParams();
  const place = params.get('tool');
  const setPlace = (id: string | null) => setParams(id ? { tool: id } : {}, { replace: true });
  const [folder, setFolder] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);

  const places = view.places.filter((p) => p.on);
  const chosen = places.some((p) => p.id === place) ? place : null;
  const found = useMemo(() => findChats(view.chats, q, chosen, folder), [view.chats, q, chosen, folder]);
  const shown = all || q ? found : found.slice(0, SHOWN);
  const projects = useMemo(() => {
    const n = new Map<string, { name: string; n: number }>();
    for (const c of view.chats) n.set(c.folder, { name: c.project, n: (n.get(c.folder)?.n ?? 0) + 1 });
    return [...n].sort((a, b) => b[1].n - a[1].n);
  }, [view.chats]);
  const by = (id: string) => view.places.find((p) => p.id === id)!;

  let day = '';
  return (
    <Page>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 pb-5">
        <h1 className="text-[34px] leading-10 tracking-[-0.01em]">All chats</h1>
        <div className="flex items-center gap-2">
          <Button onClick={yourTools} data-testid="your-tools">
            <SlidersHorizontal className="size-4" /> Your tools
          </Button>
          <Button variant="primary" onClick={() => newTask({ place: chosen ?? undefined, folder: folder ?? undefined })} data-testid="new-task" disabled={!places.length}>
            <Plus className="size-4" /> New task
          </Button>
        </div>
      </div>

      <div role="group" aria-label="Your tools" className="flex flex-wrap gap-1.5 py-1">
        <button aria-pressed={!chosen} onClick={() => setPlace(null)} className={cx('h-12 shrink-0 px-4 text-[15px]', chosen ? 'text-ink-2 shadow-[inset_0_0_0_1px_var(--line-strong)] hover:text-ink' : 'bg-inv-bg font-[620] text-inv-fg')}>
          All <span className="num ml-1 opacity-75">{view.chats.length}</span>
        </button>
        {places.map((p) => (
          <PlaceTab key={p.id} p={p} all={view.places} n={view.chats.filter((c) => c.place === p.id).length} chosen={chosen === p.id} onClick={() => setPlace(chosen === p.id ? null : p.id)} chats={view.chats} onMove={move} />
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <label className="flex h-10 min-w-0 flex-1 basis-60 items-center gap-2 px-3 shadow-[inset_0_0_0_1px_var(--line-strong)] focus-within:shadow-[inset_0_0_0_2px_var(--ink)]">
          <Search className="size-4 shrink-0 text-ink-3" />
          <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQ('')} placeholder={chosen ? `Find a chat in ${by(chosen).name}` : 'Find a chat in any tool'} aria-label="Find a chat" data-testid="find-chat" className="w-full min-w-0 bg-transparent outline-none placeholder:text-ink-3" />
        </label>
        {projects.length > 1 && (
          <Pick
            label="Project"
            align="right"
            testId="pick-project"
            className="flex h-10 max-w-60 items-center gap-2 px-3 shadow-[inset_0_0_0_1px_var(--line-strong)]"
            items={(close) => [
              <PickItem key="" current={!folder} onClick={() => (setFolder(null), close())}>
                Every project
              </PickItem>,
              ...projects.map(([f, x]) => (
                <PickItem key={f} current={folder === f} title={f} onClick={() => (setFolder(f), close())}>
                  <span className="min-w-0 flex-1 truncate">{x.name}</span>
                  <span className="num text-ink-3">{x.n}</span>
                </PickItem>
              )),
            ]}
          >
            <span className="truncate">{projects.find(([f]) => f === folder)?.[1].name ?? 'Every project'}</span>
            <ChevronDown className="size-4 shrink-0" />
          </Pick>
        )}
      </div>

      {view.notes.map((n) => (
        <p key={n} className="mt-3 text-[14px] text-warn">
          {n}
        </p>
      ))}

      <ul className="mt-2" data-testid="chats">
        {shown.map((c) => {
          const d = c.now ? 'Open now' : dayOf(c.at);
          const head = d !== day ? (day = d) : null;
          return (
            <li key={c.id}>
              {head && <h2 className="pt-6 pb-2 text-[15px] font-[600] text-ink-3">{head}</h2>}
              <Chat c={c} place={by(c.place)} places={places} view={view} opening={opening} />
            </li>
          );
        })}
      </ul>
      {found.length > shown.length && (
        <Button className="mt-4" onClick={() => setAll(true)}>
          Show {count(found.length - shown.length, 'older chat')}
        </Button>
      )}
      {!found.length &&
        (view.chats.length ? (
          <Empty title="No chat like that">{q ? 'Try fewer words, or another tool.' : 'Nothing here yet in this tool.'}</Empty>
        ) : places.length ? (
          <Empty title="Your chats show up here by themselves">Start one in any of your tools as you always do, or press New task.</Empty>
        ) : (
          <Empty title="No coding tool found on this computer">Install Claude Code, Codex, Antigravity or OpenCode and sign in once. It shows up here by itself.</Empty>
        ))}

      {dialogs}
    </Page>
  );
}

/** One tool or account: click it for its own chats, or let go of a chat on it to move that there. */
function PlaceTab({ p, all, n, chosen, onClick, chats, onMove }: { p: Place; all: Place[]; n: number; chosen: boolean; onClick: () => void; chats: PastChat[]; onMove: (c: PastChat, to: Place) => void }) {
  const paint = placePaint(p, all);
  const { ref, look } = useDropTarget<HTMLButtonElement>({
    accepts: (x) => (x.kind !== 'chat' || x.origin === p.id ? false : p.missing ? { refuse: p.missing } : `Go on in ${p.name}`),
    onDrop: (x) => {
      const c = chats.find((y) => y.id === x.id);
      if (c) onMove(c, p);
    },
    magnet: 60,
  });
  return (
    <button ref={ref} data-look={look} aria-pressed={chosen} onClick={onClick} title={p.missing ?? p.detail} data-testid={`place-tab-${p.id}`} className={cx('tab flex h-12 shrink-0 items-center gap-2.5 px-4 text-[15px] font-[600]', p.missing && 'opacity-55')} style={{ background: paint.background, color: paint.color }}>
      {p.name}
      <span className="num font-[500] opacity-80">{n}</span>
    </button>
  );
}

function Chat({ c, place, places, view, opening }: { c: PastChat; place: Place; places: Place[]; view: TasksView; opening: Opening }) {
  const paint = placePaint(place, view.places);
  const { props, dragging } = useDraggable({ kind: 'chat', id: c.id, label: c.title, origin: c.place, color: paint.background, icon: paint.color }, { disabled: c.gone });
  return (
    <div {...props} data-dragging={dragging} data-testid={`chat-${c.id}`} className="chat group flex items-stretch gap-3.5 border-b border-line py-3 pr-1 max-sm:flex-wrap">
      <span className="w-1.5 shrink-0" style={{ background: paint.background }} aria-hidden />
      <div className="min-w-0 flex-1 basis-3/4">
        <div className="flex items-baseline gap-3">
          <span className="truncate text-[17px] leading-6 font-[600]" title={c.title}>
            {c.title}
          </span>
          {c.limit && (
            <Badge tone="warn" title={c.limit}>
              Hit its limit
            </Badge>
          )}
          {c.from && <span className="shrink-0 text-[14px] text-ink-3">from {c.from}</span>}
        </div>
        {c.asked && (
          <p className="truncate text-[15px] text-ink-2" title={c.asked}>
            {c.asked}
          </p>
        )}
        <p className="mt-0.5 flex flex-wrap gap-x-4 text-[14px] text-ink-3">
          <span className="font-[560] text-ink-2">{c.app ? `${place.name} app` : place.name}</span>
          <span title={c.folder}>{c.project}</span>
          <span>{when(c.at)}</span>
          {!!c.size && <span title={`${c.size.toLocaleString('en')} tokens in mind`}>{tokens(c.size)} tokens</span>}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 max-sm:pl-5">
        {c.gone && !c.app ? (
          <span className="px-3 text-[14px] text-ink-3" title={c.folder}>
            Its folder is gone
          </span>
        ) : (
          <Resume c={c} view={view} opening={opening} align="right" className={btn()} disabled={!!place.missing && !c.app} title={c.app ? `Open the ${place.name} app` : (place.missing ?? `Open it again in ${place.name}`)} />
        )}
        <MoveTo c={c} places={places} all={view.places} onMove={(to) => opening.move(c, to)} />
      </div>
    </div>
  );
}
