import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import type { GearChange, TakeOutPlan } from '@t-cap/shared';
import { api } from '../lib/api';
import { forgetTools } from '../lib/undo';
import { count, listed } from '../lib/words';
import { Button, Modal, PageLoading } from './ui';

/**
 * The way out, as easy to find as the way in: T-Cap leaves every tool, and each is as it was
 * before. It says first what goes, and afterwards what couldn't and why.
 */
export function TakeOut({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { data: plan, error } = useQuery({ queryKey: ['toolbox', 'out'], queryFn: () => api.get<TakeOutPlan>('/api/toolbox/out'), gcTime: 0, retry: false });
  const [keepMoved, setKeep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<GearChange | { text: string; notes: string[]; paths: string[] } | null>(null);

  const go = async () => {
    setBusy(true);
    try {
      setDone(await api.post<GearChange>('/api/toolbox/out', { keepMoved }));
      forgetTools();
    } catch (e) {
      setDone({ text: 'That didn’t work', notes: [(e as Error).message], paths: [] });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['toolbox'], predicate: (q) => q.queryKey[1] !== 'out' });
    }
  };

  if (done)
    return (
      <Modal open onClose={onClose} title={done.text}>
        <div className="space-y-3 text-[16px] leading-6" data-testid="out-done">
          {done.notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
          <Files what={done.paths} label={count(done.paths.length, 'place')} />
          <Button variant="primary" className="mt-3" onClick={onClose} autoFocus>
            Close
          </Button>
        </div>
      </Modal>
    );

  const moved = (plan?.moved ?? []).map((m) => `${m.what} ${m.now}`);
  const nothing = plan && !plan.connected.length && !plan.rules.length && !moved.length;
  return (
    <Modal open onClose={onClose} title={nothing ? 'T-Cap isn’t in any of your tools' : 'Take T-Cap out of all your tools?'}>
      {error ? (
        <p className="text-[16px]">{(error as Error).message}</p>
      ) : !plan ? (
        <PageLoading what="your tools" />
      ) : nothing ? (
        <p className="text-[16px] leading-6">There is nothing to take out.</p>
      ) : (
        <div className="space-y-4 text-[16px] leading-6" data-testid="out-plan">
          <p>Your tools go back to how they were before T-Cap. What you changed in them yourself stays.</p>
          <dl className="space-y-3">
            {plan.connected.length > 0 && <Line name="T-Cap itself">{listed(plan.connected)}</Line>}
            {plan.rules.length > 0 && (
              <Line name="Your rules">
                {listed(plan.rules)}, in {listed(plan.rulesIn)}. They stay in T-Cap.
              </Line>
            )}
            {moved.length > 0 && !keepMoved && (
              <Line name="What you moved">
                <Files what={moved} label={count(moved.length, 'thing')} />
              </Line>
            )}
          </dl>
          {moved.length > 0 && (
            <label className="flex items-start gap-2.5">
              <input type="checkbox" checked={keepMoved} onChange={(e) => setKeep(e.target.checked)} className="mt-1 size-4 accent-[var(--ink)]" data-testid="out-keep" />
              Leave the things I moved between my tools where they are
            </label>
          )}
          <div className="flex gap-2 pt-1">
            <Button variant="primary" loading={busy} onClick={() => void go()} data-testid="out-go">
              Take T-Cap out
            </Button>
            <Button onClick={onClose}>Cancel</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

const Line = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex flex-wrap gap-x-4">
    <dt className="w-[130px] shrink-0 font-[620]">{name}</dt>
    <dd className="min-w-0 flex-1 basis-[240px]">{children}</dd>
  </div>
);

const Files = ({ what, label }: { what: string[]; label: string }) =>
  !what.length ? null : (
    <details>
      <summary className="cursor-pointer underline-offset-4 hover:underline">{label}</summary>
      <ul className="scrollbar-thin mt-1 max-h-[32vh] space-y-0.5 overflow-y-auto text-[14px] leading-5 break-all text-ink-2">
        {what.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
    </details>
  );
