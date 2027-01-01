import { ArrowLeft, Plus, SlidersHorizontal } from 'lucide-react';
import { useLayoutEffect, useMemo } from 'react';
import { Link, Navigate, matchPath, useLocation, useNavigate } from 'react-router-dom';
import type { PastChat, Place, TasksView } from '@t-cap/shared';
import { useOpening } from '../components/Opening';
import { Button, Empty, PageLoading, cx } from '../components/ui';
import { useDropTarget, useDragKind } from '../lib/drag';
import { placeFacts, placePaint, useTasks } from '../lib/tasks';
import { small } from '../lib/window';
import { count } from '../lib/words';
import { CentreStage } from '../stage/CentreStage';
import { Glyph } from '../stage/Glyph';
import { NextCard } from '../stage/NextCard';
import { Sessions } from '../stage/Sessions';
import { ToolPanel } from '../stage/ToolPanel';
import { type Scene, docks } from '../stage/layout';
import { useTiles } from '../stage/useTiles';

/**
 * Tasks: one stage, four screens (docs/design/stage.md).
 *
 *   /                      your tools drift around the task that takes the least to finish
 *   /tool/<id>             one tool steps forward, with what there is to know about it
 *   /tool/<id>/sessions    its chats, each with its checkpoints
 *   /continue              centre stage: the few chats, in any tool, that are easiest to finish
 *
 * The tiles are the same elements on all four, so going from one screen to the next is a movement
 * and not a cut. Pick up a chat anywhere, and the tools it can go to come to you.
 */
export function TasksPage() {
  const { data, error } = useTasks();
  if (error && !data) return <p className="p-8 text-danger">{error.message}</p>;
  if (!data) return <PageLoading what="your chats" />;
  return <Stage view={data} />;
}

function useScene(): { scene: Scene; tool?: string } {
  const { pathname } = useLocation();
  if (pathname === '/continue') return { scene: 'continue' };
  const sessions = matchPath('/tool/:id/sessions', pathname);
  if (sessions) return { scene: 'sessions', tool: sessions.params.id };
  const tool = matchPath('/tool/:id', pathname);
  return tool ? { scene: 'tool', tool: tool.params.id } : { scene: 'float' };
}

function Stage({ view }: { view: TasksView }) {
  const nav = useNavigate();
  const { scene, tool } = useScene();
  const opening = useOpening(view);
  const places = useMemo(() => view.places.filter((p) => p.on), [view.places]);
  const chosen = tool === undefined ? -1 : places.findIndex((p) => p.id === tool);
  const carrying = useDragKind() === 'chat';
  const { box, els, size, hold } = useTiles(places.length, scene, chosen, carrying);
  const place = places[chosen];

  // Escape goes one step back to where you came from. In a window of its own, the last step is out.
  // Every key is listened for from the moment its screen is there (useLayoutEffect, here and elsewhere):
  // useEffect starts a little later, and who types ahead would press into nothing.
  const up = scene === 'sessions' ? `/tool/${encodeURIComponent(tool!)}` : scene === 'float' ? null : '/';
  useLayoutEffect(() => {
    if (!up && !small()) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !document.body.classList.contains('is-dragging') && !document.querySelector('[role="dialog"]') && !(e.target as HTMLElement).closest('input, textarea') && (up ? nav(up) : window.close());
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [up, nav]);

  if (tool !== undefined && !place) return <Navigate to="/" replace />;
  const ready = size.w > 0;
  return (
    <div ref={box} className="stage" data-scene={scene} data-testid="stage">
      <h1 className={cx(scene === 'continue' ? 'absolute top-4 left-5 z-[6] text-[26px] leading-10 tracking-[-0.01em] max-sm:left-4' : 'sr-only')}>{scene === 'continue' ? 'Continue' : place ? (scene === 'sessions' ? `Chats in ${place.name}` : place.name) : 'Tasks'}</h1>
      {(scene === 'tool' || scene === 'sessions') && (
        <Link to={up!} className="absolute top-4 left-4 z-[6] flex h-10 items-center gap-2 px-2 text-ink-2 hover:text-ink" data-testid="stage-back">
          <ArrowLeft className="size-4" /> {scene === 'sessions' ? place!.name : 'All tools'}
        </Link>
      )}
      <div className="absolute top-4 right-4 z-[6] flex gap-2">
        <Button onClick={opening.yourTools} data-testid="your-tools" title="Choose the tools you use, or add one">
          <SlidersHorizontal className="size-4" /> <span className="max-sm:sr-only">Your tools</span>
        </Button>
        <Button variant="primary" onClick={() => opening.newTask({ place: place?.id })} disabled={!places.length} data-testid="new-task">
          <Plus className="size-4" /> New task
        </Button>
      </div>

      {places.map((p, i) => (
        <Tile
          key={p.id}
          p={p}
          all={view.places}
          chats={view.chats}
          front={i === chosen}
          dim={scene === 'tool' && i !== chosen && !docks(scene, size.w)}
          docked={i !== chosen && docks(scene, size.w)}
          hold={hold}
          onEl={(el) => {
            els.current[i] = el;
          }}
          onClick={() => nav(i === chosen && scene === 'tool' ? `/tool/${encodeURIComponent(p.id)}/sessions` : `/tool/${encodeURIComponent(p.id)}`)}
          onMove={opening.move}
        />
      ))}

      {ready && (
        <>
          {scene === 'float' && places.length > 0 && <NextCard view={view} opening={opening} />}
          {scene === 'tool' && <ToolPanel key={tool} p={place!} view={view} size={size} n={places.length} opening={opening} />}
          {scene === 'sessions' && <Sessions key={tool} p={place!} view={view} size={size} n={places.length} opening={opening} />}
          {scene === 'continue' && <CentreStage view={view} size={size} opening={opening} />}
        </>
      )}
      {!places.length && (
        <div className="grid h-full place-items-center px-6">
          {view.places.length ? (
            <Empty title="All your tools are switched off">Press Your tools, and tick the ones you use.</Empty>
          ) : (
            <Empty title="No coding tool found on this computer">Install Claude Code, Codex, Antigravity or OpenCode and sign in once. It shows up here by itself.</Empty>
          )}
        </div>
      )}
      {view.notes.length > 0 && scene === 'float' && <p className="absolute bottom-3 left-5 z-[6] max-w-[60ch] text-[14px] text-warn">{view.notes.join(' ')}</p>}
      {opening.dialogs}
    </div>
  );
}

/** One tool or account. Click it to open it. Let go of a chat on it, and the chat goes on there. */
function Tile({ p, all, chats, front, dim, docked, hold, onEl, onClick, onMove }: { p: Place; all: Place[]; chats: PastChat[]; front: boolean; dim: boolean; docked: boolean; hold: (on: boolean) => void; onEl: (el: HTMLElement | null) => void; onClick: () => void; onMove: (c: PastChat, to: Place) => void }) {
  const paint = placePaint(p, all);
  const facts = placeFacts(chats, p.id);
  const { ref, look } = useDropTarget<HTMLButtonElement>({
    accepts: (x) => (x.kind !== 'chat' || x.origin === p.id ? false : p.missing ? { refuse: p.missing } : `Go on in ${p.name}`),
    onDrop: (x) => {
      const c = chats.find((y) => y.id === x.id);
      if (c) onMove(c, p);
    },
    magnet: 70,
  });
  const say = p.limit ? 'At its limit' : facts.now ? 'Working now' : facts.chats.length ? count(facts.chats.length, 'chat') : 'No chats yet';
  return (
    <button
      ref={(el) => {
        ref(el);
        onEl(el);
      }}
      onClick={onClick}
      onPointerEnter={() => hold(true)}
      onPointerLeave={() => hold(false)}
      onFocus={(e) => e.currentTarget.matches(':focus-visible') && hold(true)}
      onBlur={() => hold(false)}
      title={p.missing ?? p.limit ?? (docked ? p.name : p.detail)}
      aria-label={`${p.name}, ${say}`}
      data-testid={`place-tab-${p.id}`}
      data-look={look}
      data-front={front || undefined}
      data-dim={dim || undefined}
      data-docked={docked || undefined}
      data-now={(facts.now > 0 && !p.limit) || undefined}
      className="tool-tile"
      style={{ ['--maker' as string]: paint.background, ['--on-maker' as string]: paint.color }}
    >
      <span className="face">
        <Glyph tool={p.tool} className="size-11" />
        <span className="w-full">
          <span className="tile-name block truncate-2 font-[660] tracking-[-0.01em]">{p.name}</span>
          <span className="tile-says num mt-1 block font-[500]">{say}</span>
        </span>
      </span>
    </button>
  );
}
