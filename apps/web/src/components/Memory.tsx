import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { Memory } from '@t-cap/shared';
import { api } from '../lib/api';
import { queryClient, useClaudeMemory, useMemory } from '../lib/hooks';
import { when } from '../lib/time';
import { toolLabel, useToolbox } from '../lib/toolbox';
import { count } from '../lib/words';
import { ArmedButton, Button, Input, Modal, Spinner, cx, useToast } from './ui';

const again = () => queryClient.invalidateQueries({ queryKey: ['memory'] });
const SHOWN = 40;

/** What your tools saved in T-Cap's memory. They write it and read it; here you see it, and throw away what you don't want. */
export function MemorySheet({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const { data: notes, error } = useMemory();
  const { data: claude = [] } = useClaudeMemory();
  const { data: box } = useToolbox();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const w = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (notes ?? []).filter((n) => w.every((x) => `${n.title} ${n.description} ${n.body} ${n.project ?? ''}`.toLowerCase().includes(x)));
  const fresh = claude.filter((c) => c.action !== 'unchanged').length;
  const from = (n: Memory) => {
    const t = box?.tools.find((x) => x.id === n.source.harness);
    return t ? toolLabel(t) : n.source.harness === 't-cap' ? 'you' : n.source.harness;
  };
  const bring = async () => {
    setBusy(true);
    try {
      await api.post('/api/memory/import', { from: 'claude-code' });
      await again();
      toast('ok', `${count(fresh, 'note')} from Claude Code ${fresh === 1 ? 'is' : 'are'} here`);
    } catch (e) {
      toast('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open wide onClose={onClose} title="Shared memory">
      <p className="-mt-1 mb-4 max-w-[62ch] text-ink-2">Every connected tool can look things up here and save to it. Say “use T-Cap: where did I stop?” in any of them.</p>
      {fresh > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 bg-well px-4 py-3">
          <span className="min-w-0 flex-1 basis-60">Claude Code has {count(fresh, 'note')} of its own that the others can’t see.</span>
          <Button size="sm" loading={busy} onClick={() => void bring()} data-testid="bring-memory">
            Bring {fresh === 1 ? 'it' : 'them'} here
          </Button>
        </div>
      )}
      {error ? (
        <p className="text-danger">{error.message}</p>
      ) : !notes ? (
        <Spinner />
      ) : !notes.length ? (
        <p className="text-[16px]">Nothing yet.</p>
      ) : (
        <>
          {notes.length > 6 && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Find in ${count(notes.length, 'note')}`} aria-label="Find a note" className="mb-2" />}
          <ul className="scrollbar-thin max-h-[56vh] overflow-y-auto border-t border-line" data-testid="notes">
            {found.slice(0, SHOWN).map((n) => (
              <Note key={n.id} n={n} from={from(n)} />
            ))}
          </ul>
          {found.length > SHOWN && <p className="pt-3 text-ink-3">And {count(found.length - SHOWN, 'older note')}. Find one by its words.</p>}
          {!found.length && <p className="pt-3 text-ink-2">No note with those words.</p>}
        </>
      )}
    </Modal>
  );
}

function Note({ n, from }: { n: Memory; from: string }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  return (
    <li className="border-b border-line" data-testid={`note-${n.id}`}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-3 py-2.5 text-left">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[16px] font-[600]">{n.title}</span>
          <span className="block truncate text-[14px] text-ink-3">
            From {from}, {when(n.updatedAt)}
            {n.project && <>, in {n.project}</>}
          </span>
        </span>
        <ChevronDown className={cx('size-4 shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="pb-4">
          <p className="scrollbar-thin max-h-[36vh] overflow-y-auto bg-well p-4 break-words whitespace-pre-wrap">{n.body || n.description || 'It has no text.'}</p>
          <ArmedButton size="sm" className="mt-3" armedLabel="Delete it for good?" onFire={() => void api.del(`/api/memory/${encodeURIComponent(n.id)}`).then(again, (e: Error) => toast('error', e.message))}>
            Delete
          </ArmedButton>
        </div>
      )}
    </li>
  );
}
