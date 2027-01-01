import { useEffect, useState } from 'react';
import type { OpenIn, Opened, TasksView } from '@t-cap/shared';
import { placePaint, tasksApi } from '../lib/tasks';
import { Button, Field, Input, Modal, Rocker, Select, Textarea, cx, useToast } from './ui';

const LAST = 'tcap.newtask';
const last = (): { place?: string; folder?: string } => {
  try {
    return JSON.parse(localStorage.getItem(LAST) ?? '{}');
  } catch {
    return {};
  }
};

/** What to do, where, and with which tool. It remembers the last two. */
export function NewTask({ open, onClose, view, place, folder, onOpened }: { open: boolean; onClose: () => void; view: TasksView; place: string | null; folder: string | null; onOpened: (r: Opened, what: string) => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [where, setWhere] = useState('');
  const [typed, setTyped] = useState<string | null>(null);
  const [to, setTo] = useState('');
  const [into, setInto] = useState<OpenIn>('terminal');
  const [busy, setBusy] = useState(false);
  const places = view.places.filter((p) => p.on);
  useEffect(() => {
    if (!open) return;
    const l = last();
    const known = (f?: string | null) => (f && view.folders.some((x) => x.path === f) ? f : undefined);
    setWhere(known(folder) ?? known(l.folder) ?? view.folders[0]?.path ?? '');
    setTyped(view.folders.length ? null : '');
    setInto(view.vscode && view.last === 'vscode' ? 'vscode' : 'terminal');
    const ready = places.filter((p) => !p.missing);
    setTo([place, l.place].map((id) => ready.find((p) => p.id === id)?.id).find(Boolean) ?? ready[0]?.id ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const target = places.find((p) => p.id === to);
  const at = typed ?? where;
  const go = async () => {
    if (busy || !target || !at.trim()) return;
    setBusy(true);
    try {
      const r = await tasksApi.start({ place: to, folder: at.trim(), text, in: into });
      localStorage.setItem(LAST, JSON.stringify({ place: to, folder: at.trim() }));
      setText('');
      onClose();
      onOpened(r, `Started in ${target.name}`);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const twice = new Set(view.folders.map((f) => f.name).filter((n, i, a) => a.indexOf(n) !== i));
  return (
    <Modal open={open} onClose={onClose} title="New task">
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <Field label="What should it do?">
          <Textarea autoFocus rows={4} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && void go()} placeholder="Leave it empty to just open the tool" data-testid="task-text" />
        </Field>
        <Field label="In which project?">
          {typed === null ? (
            <Select value={where} onChange={(e) => (e.target.value === '…' ? setTyped('') : setWhere(e.target.value))} data-testid="task-folder">
              {view.folders.map((f) => (
                <option key={f.path} value={f.path}>
                  {twice.has(f.name) ? f.path : f.name}
                </option>
              ))}
              <option value="…">Another folder…</option>
            </Select>
          ) : (
            <Input autoFocus={view.folders.length > 0} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="The folder’s full path" data-testid="task-folder-path" />
          )}
        </Field>
        <fieldset>
          <legend className="caption mb-1.5">With which tool?</legend>
          <div role="radiogroup" className="grid gap-1.5 sm:grid-cols-2">
            {places.map((p) => {
              const paint = placePaint(p, view.places);
              return (
                <button key={p.id} type="button" role="radio" aria-checked={to === p.id} disabled={!!p.missing} title={p.missing} onClick={() => setTo(p.id)} data-testid={`task-place-${p.id}`} className={cx('flex min-h-11 items-center gap-3 px-3 py-1.5 text-left font-[560] disabled:opacity-45', to === p.id ? 'shadow-[inset_0_0_0_2px_var(--ink)]' : 'text-ink-2 shadow-[inset_0_0_0_1px_var(--line-strong)] enabled:hover:text-ink')}>
                  <span className="size-4 shrink-0" style={{ background: paint.background }} />
                  <span className="min-w-0 truncate">{p.name}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" loading={busy} disabled={!target || !at.trim()} data-testid="task-start">
            Start{target ? ` in ${target.name}` : ''}
          </Button>
          {view.vscode && (
            <Rocker
              label="Where it opens"
              value={into}
              onChange={setInto}
              options={[
                { id: 'terminal', label: 'Terminal' },
                { id: 'vscode', label: 'VS Code', testId: 'task-in-vscode' },
              ]}
            />
          )}
        </div>
      </form>
    </Modal>
  );
}
