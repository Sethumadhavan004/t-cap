import { ArrowUpRight, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Opened, Place, TasksView } from '@t-cap/shared';
import { queryClient, usePresets } from '../lib/hooks';
import { placePaint, tasksApi } from '../lib/tasks';
import { ArmedButton, Button, Field, Input, Modal, Rocker, Select, cx, useToast } from './ui';

const again = () => queryClient.invalidateQueries({ queryKey: ['tasks'] });

/** The tools and accounts you use. They are found; here you hide, name and add. */
export function YourTools({ open, onClose, view, onOpened }: { open: boolean; onClose: () => void; view: TasksView; onOpened: (r: Opened, what: string) => void }) {
  const toast = useToast();
  const [add, setAdd] = useState<'model' | 'account' | null>(null);
  useEffect(() => setAdd(null), [open]);
  return (
    <Modal open={open} onClose={onClose} title="Your tools" wide>
      <p className="-mt-1 mb-4 max-w-[62ch] text-ink-2">T-Cap found these on this computer. Untick what you don’t use. Mark a company account, and T-Cap asks before its work goes to another one.</p>
      <ul className="border-t border-line">
        {view.places.map((p) => (
          <Row key={p.id} p={p} all={view.places} models={p.added} />
        ))}
      </ul>
      <label className="mt-5 flex cursor-pointer items-start gap-3 bg-well p-4">
        <input
          type="checkbox"
          checked={view.share}
          onChange={(e) =>
            void tasksApi
              .share(e.target.checked)
              .then(again)
              .catch((err: Error) => toast('error', err.message))
          }
          className="mt-1 size-4 shrink-0 accent-[var(--ink)]"
          data-testid="share-chats"
        />
        <span>
          <span className="font-semibold">My tools may read each other’s chats</span>
          <span className="block text-ink-2">Then you can say in one: “use T-Cap, go on with the basket task from Claude”. Press Connect on My tools first, and start that tool again. Chats of a company account stay out of it.</span>
        </span>
      </label>
      {!add && (
        <div className="mt-5 flex flex-wrap gap-2">
          <Button onClick={() => setAdd('model')} data-testid="add-model">
            <Plus className="size-4" /> Another company’s model, such as DeepSeek
          </Button>
          <Button onClick={() => setAdd('account')} data-testid="add-account">
            <Plus className="size-4" /> Another Claude account
          </Button>
        </div>
      )}
      {add === 'model' && <AddModel view={view} onDone={() => setAdd(null)} />}
      {add === 'account' && <AddAccount view={view} onDone={() => setAdd(null)} onOpened={onOpened} />}
    </Modal>
  );
}

function Row({ p, all, models }: { p: Place; all: Place[]; models: boolean }) {
  const toast = useToast();
  const [name, setName] = useState(p.name);
  useEffect(() => setName(p.name), [p.name]);
  const { data: presets } = usePresets();
  const theirs = models ? presets?.find((x) => x.preset === p.maker)?.models : undefined;
  const set = (b: Parameters<typeof tasksApi.set>[1]) =>
    void tasksApi
      .set(p.id, b)
      .then(again)
      .catch((e: Error) => toast('error', e.message));
  const paint = placePaint(p, all);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-line py-2.5" data-testid={`tool-${p.id}`}>
      <input type="checkbox" checked={p.on} onChange={(e) => set({ on: e.target.checked })} aria-label={`Use ${p.name}`} className="size-5 shrink-0 accent-[var(--ink)]" />
      <span className="h-9 w-2 shrink-0" style={{ background: paint.background }} aria-hidden />
      <span className={cx('min-w-0 flex-1 basis-52', !p.on && 'opacity-55')}>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name !== p.name && set({ name })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
          aria-label={`Name of ${p.name}`}
          title="Click to rename"
          maxLength={60}
          className="-mx-1.5 block h-7 w-full bg-transparent px-1.5 text-[16px] font-[600] outline-none hover:bg-well focus:bg-well"
        />
        {p.missing ? <span className="block text-[14px] leading-5 text-warn">{p.missing}</span> : p.detail && !models && <span className="block truncate text-[14px] text-ink-3">{p.detail}</span>}
      </span>
      {theirs && theirs.length > 1 && (
        <Select value={p.model} onChange={(e) => set({ model: e.target.value })} aria-label="Model" className="w-auto! max-w-52">
          {theirs.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name ?? m.id}
            </option>
          ))}
        </Select>
      )}
      <label className="flex shrink-0 items-center gap-2 text-ink-2">
        <input type="checkbox" checked={p.work} onChange={(e) => set({ work: e.target.checked })} className="size-4 accent-[var(--ink)]" data-testid="company" /> Company account
      </label>
      {p.added && (
        <ArmedButton armedLabel="Remove it?" onFire={() => void tasksApi.remove(p.id).then(again, (e: Error) => toast('error', e.message))}>
          Remove
        </ArmedButton>
      )}
    </li>
  );
}

/** Claude Code or OpenCode, on someone else's model: whose it is, and the key. */
function AddModel({ view, onDone }: { view: TasksView; onDone: () => void }) {
  const toast = useToast();
  const { data: presets } = usePresets();
  const tools = [
    { id: 'claude-code', label: 'Claude Code' },
    { id: 'opencode', label: 'OpenCode' },
  ].filter((t) => view.places.some((p) => p.tool === t.id));
  const [tool, setTool] = useState(tools[0]?.id ?? 'claude-code');
  const [preset, setPreset] = useState('deepseek');
  const [key, setKey] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const maker = view.makers.find((m) => m.preset === preset);
  const models = presets?.find((p) => p.preset === preset)?.models ?? [];
  const makers = [...view.makers].sort((a, b) => Number(b.preset === 'deepseek') - Number(a.preset === 'deepseek'));
  const save = async () => {
    setBusy(true);
    try {
      await tasksApi.add({ tool, preset, key: key.trim() || undefined, model: model || undefined });
      await again();
      void queryClient.invalidateQueries({ queryKey: ['providers'] });
      toast('ok', `${maker?.name ?? 'It'} is ready to use`);
      onDone();
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="mt-5 space-y-4 bg-well p-5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Whose model?">
          <Select value={preset} onChange={(e) => (setPreset(e.target.value), setModel(''), setKey(''))} data-testid="add-maker">
            {makers.map((m) => (
              <option key={m.preset} value={m.preset}>
                {m.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Which model?">
          <Select value={model || models[0]?.id} onChange={(e) => setModel(e.target.value)}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name ?? m.id}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div>
        <span className="caption mb-1.5 block">Use it in</span>
        <Rocker label="Use it in" value={tool} onChange={setTool} options={tools} />
      </div>
      {maker?.connected ? (
        <p className="text-ink-2">Your {maker.name} key is in T-Cap already.</p>
      ) : (
        <Field label={`Your ${maker?.name ?? ''} key`} hint="It stays on this computer, and only goes to them.">
          <Input type="password" autoComplete="off" spellCheck={false} value={key} onChange={(e) => setKey(e.target.value)} data-testid="add-key" />
        </Field>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" loading={busy} disabled={!maker?.connected && !key.trim()} data-testid="add-save">
          Add it
        </Button>
        <Button type="button" onClick={onDone}>
          Cancel
        </Button>
        {!maker?.connected && maker?.keyUrl && (
          <a href={maker.keyUrl} target="_blank" rel="noreferrer" className="ml-2 flex items-center gap-1 text-ink-2 underline underline-offset-4 hover:text-ink">
            Get a key from {maker.name} <ArrowUpRight className="size-4" />
          </a>
        )}
      </div>
    </form>
  );
}

/** Its own folder, so both stay signed in and can work at the same time. */
function AddAccount({ view, onDone, onOpened }: { view: TasksView; onDone: () => void; onOpened: (r: Opened, what: string) => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const { id } = await tasksApi.add({ account: name });
      await again();
      onDone();
      const folder = view.folders[0]?.path;
      if (folder) onOpened(await tasksApi.start({ place: id, folder, text: '' }), 'Sign in to the new account in the window that opened');
      else toast('ok', 'It is there. Start a task with it to sign in.');
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="mt-5 space-y-4 bg-well p-5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Field label="What do you call this account?" hint="Claude Code opens and asks you to sign in. The accounts you have stay signed in, and all of them can work at the same time.">
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={30} placeholder="Work" data-testid="account-name" />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="primary" loading={busy} disabled={!name.trim()}>
          Add and sign in
        </Button>
        <Button type="button" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
