import { useRef, useState, type ReactNode } from 'react';
import type { MoveLook, OpenIn, Opened, PastChat, Place, TasksView } from '@t-cap/shared';
import { queryClient } from '../lib/hooks';
import { tasksApi, ways } from '../lib/tasks';
import { small } from '../lib/window';
import { MoveDialog } from './MoveDialog';
import { NewTask } from './NewTask';
import { CodeBlock, Modal, useToast } from './ui';
import { YourTools } from './YourTools';

/**
 * Opening a chat again, moving it, starting a new one: the same everywhere. What has to be asked
 * first (it is very long, or it is company work) is asked here. Put `dialogs` on the page once.
 */
export function useOpening(view: TasksView) {
  const toast = useToast();
  const [sheet, setSheet] = useState<null | { what: 'new'; place?: string; folder?: string } | { what: 'tools' }>(null);
  const [moving, setMoving] = useState<{ chat: PastChat; to: Place; look: MoveLook } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const one = useRef(false);
  const by = (id: string) => view.places.find((p) => p.id === id)!;

  const opened = (r: Opened, what: string) => {
    if (r.opened) toast('ok', what, r.note ? { detail: r.note } : undefined);
    else setLine(r.command ?? null);
    // You are in your chat now. The small window did its work, unless there is something to read.
    if (r.opened && !r.note && small()) setTimeout(() => window.close(), 1200);
    void queryClient.invalidateQueries({ queryKey: ['tasks'] });
  };
  const during = async (id: string, fn: () => Promise<void>) => {
    if (one.current) return;
    one.current = true;
    setBusy(id);
    try {
      await fn();
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      one.current = false;
      setBusy(null);
    }
  };
  const resume = (c: PastChat, where?: OpenIn) => {
    const other = where && where !== 'terminal' && ways(c, view).find((w) => w.id === where)?.name;
    void during(c.id, async () => opened(await tasksApi.resume(c.id, where), `Opened in ${other || by(c.place).name}`));
  };
  const move = (c: PastChat, to: Place) =>
    void during(c.id, async () => {
      const look = await tasksApi.look(c.id, to.id);
      // Nothing to decide: it just goes.
      if (!look.big && look.fits && !look.leavesWork) opened(await tasksApi.move({ id: c.id, to: to.id, in: view.last }), `Moved to ${to.name}`);
      else setMoving({ chat: c, to, look });
    });

  const close = () => setSheet(null);
  const dialogs: ReactNode = (
    <>
      <NewTask open={sheet?.what === 'new'} onClose={close} view={view} place={sheet?.what === 'new' ? (sheet.place ?? null) : null} folder={sheet?.what === 'new' ? (sheet.folder ?? null) : null} onOpened={opened} />
      <YourTools open={sheet?.what === 'tools'} onClose={close} view={view} onOpened={opened} />
      {moving && <MoveDialog {...moving} where={view.last} from={by(moving.chat.place)} onClose={() => setMoving(null)} onOpened={opened} />}
      <Modal open={!!line} onClose={() => setLine(null)} title="Paste this in a terminal">
        <p className="mb-4 text-ink-2">T-Cap couldn’t open a terminal window itself. This line does the same, once, in the next ten minutes.</p>
        {line && <CodeBlock code={line} wrap />}
      </Modal>
    </>
  );
  return { resume, move, busy, dialogs, newTask: (o: { place?: string; folder?: string } = {}) => setSheet({ what: 'new', ...o }), yourTools: () => setSheet({ what: 'tools' }) };
}
export type Opening = ReturnType<typeof useOpening>;
