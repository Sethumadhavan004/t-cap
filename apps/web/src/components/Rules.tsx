import { useMemo, useState, type FormEvent } from 'react';
import type { AiTool, GearRow, Rule, Toolbox } from '@t-cap/shared';
import { bestSource, toolLabel, useGearItem, useInstructions, type Moves } from '../lib/toolbox';
import { Badge, Button, Field, Input, Modal, Spinner, Textarea } from './ui';

/**
 * Rules: what every AI tool should always do, written once. The table shows them like anything
 * else; this is where they are written, picked from what you have, and said yes or no to.
 */

/** A new rule, or one you have. */
export function RuleEditor({ row, moves, onSaved, onClose }: { row?: GearRow; moves: Moves; onSaved: () => void; onClose: () => void }) {
  const item = useGearItem(row, row && bestSource(row));
  if (row && !item.data)
    return (
      <Modal open onClose={onClose} title={row.name}>
        {item.error ? <p className="text-danger">{item.error.message}</p> : <Spinner />}
      </Modal>
    );
  return <RuleForm title={row ? 'Change this rule' : 'New rule'} start={{ name: row?.name ?? '', text: item.data?.text ?? '' }} go={row ? 'Save it everywhere' : 'Put it in every tool'} save={(w) => (row ? moves.editRule(row.slug, w) : moves.addRules([w]))} onSaved={onSaved} onClose={onClose} />;
}

export function RuleForm({ title, start, go, hint = 'Your tools read this at the start of every session, so short works best.', save, onSaved, onClose }: { title: string; start: { name: string; text: string }; go: string; hint?: string; save: (w: { name: string; text: string }) => Promise<boolean>; onSaved?: () => void; onClose: () => void }) {
  const [w, setW] = useState(start);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const ok = await save(w);
    setBusy(false);
    if (!ok) return; // What you wrote stays, and the message says what to do.
    onSaved?.();
    onClose();
  };
  return (
    <Modal open onClose={onClose} title={title}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field label="Title">
          <Input value={w.name} onChange={(e) => setW({ ...w, name: e.target.value })} placeholder="Run the tests first" maxLength={120} autoFocus data-testid="rule-title" />
        </Field>
        <Field label="What to do" hint={hint}>
          <Textarea rows={7} value={w.text} onChange={(e) => setW({ ...w, text: e.target.value })} placeholder="Before you say a change is done, run the tests and show me what failed." maxLength={20_000} data-testid="rule-text" />
        </Field>
        <div className="flex gap-2 pt-1">
          <Button variant="primary" type="submit" loading={busy} disabled={!w.name.trim()} data-testid="save-rule">
            {go}
          </Button>
          <Button variant="ghost" type="button" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** What you wrote in CLAUDE.md, AGENTS.md and GEMINI.md, in pieces: tick what every tool should follow. */
export function BringIn({ tools, moves, onClose }: { tools: AiTool[]; moves: Moves; onClose: () => void }) {
  const { data: own, error } = useInstructions(true);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const all = useMemo(() => (own ?? []).flatMap((o, i) => o.sections.map((s, j) => ({ ...s, key: `${i}.${j}`, o }))), [own]);
  const chosen = all.filter((s) => picked.has(s.key));
  const nameOf = (id: string) => {
    const t = tools.find((x) => x.id === id);
    return t ? toolLabel(t) : id;
  };
  const toggle = (key: string) => setPicked((p) => (p.has(key) ? new Set([...p].filter((k) => k !== key)) : new Set([...p, key])));
  const add = async () => {
    setBusy(true);
    const ok = await moves.addRules(chosen);
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Modal open wide onClose={onClose} title="Bring in what you have">
      {error ? (
        <p className="text-danger">{error.message}</p>
      ) : !own ? (
        <Spinner />
      ) : !own.length ? (
        <p className="text-[16px] text-ink-2">There is nothing in your tools’ own rules files yet. Write your first rule here, and every tool gets it.</p>
      ) : (
        <>
          <p className="text-[16px] text-ink-2">This is what you wrote for each tool. Tick what every tool should follow. Your own files stay as they are.</p>
          <div className="scrollbar-thin mt-4 max-h-[52vh] space-y-6 overflow-y-auto" data-testid="own-rules">
            {own.map((o, i) => (
              <section key={o.path} aria-label={o.path}>
                <h3 className="text-[15px]">
                  {o.tools.map(nameOf).join(' and ')} <span className="font-[440] text-ink-3">{o.path}</span>
                </h3>
                {o.sections.map((s, j) => {
                  const key = `${i}.${j}`;
                  return (
                    <label key={key} className="mt-1 flex cursor-pointer items-start gap-3 bg-well px-4 py-3 has-[:disabled]:cursor-default">
                      <input type="checkbox" checked={!!s.already || picked.has(key)} disabled={s.already} onChange={() => toggle(key)} className="mt-1 size-4 shrink-0 accent-[var(--ink)]" />
                      <span className="min-w-0 flex-1">
                        <span className="font-[580]">{s.name}</span> {s.already && <Badge>A rule already</Badge>}
                        <span className="line-clamp-3 text-[14px] leading-5 whitespace-pre-wrap text-ink-2">{s.text}</span>
                        {!!s.refs?.length && <span className="block text-[14px] leading-5 text-warn">It points at {s.refs.slice(0, 3).join(', ')}. Not every tool opens a file named like that, so write out what matters.</span>}
                      </span>
                    </label>
                  );
                })}
              </section>
            ))}
          </div>
          <div className="mt-5 flex gap-2">
            <Button variant="primary" onClick={() => void add()} loading={busy} disabled={!chosen.length} data-testid="add-own-rules">
              {chosen.length > 1 ? `Put these ${chosen.length} in every tool` : 'Put it in every tool'}
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

/** Rules a model asked for. Nothing follows them until you say yes, so all of the words are here to read. */
export function Waiting({ rules, tools, moves }: { rules: Toolbox['waiting']; tools: AiTool[]; moves: Moves }) {
  const [edit, setEdit] = useState<Rule | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const answer = async (id: string, go: () => Promise<boolean>) => {
    setBusy(id);
    await go();
    setBusy(null);
  };
  if (!rules.length) return null;
  return (
    <section aria-label="Suggested rules" className="sticky left-0 mx-6 mb-6 max-w-[760px] space-y-2" data-testid="waiting-rules">
      {rules.map((r) => (
        <div key={r.id} className="bg-well p-5">
          <p className="text-[14px] text-ink-2">{tools.find((t) => t.id === r.waiting!.from)?.name ?? 'An AI tool'} {r.changes === undefined ? 'suggests a rule' : 'suggests a change to a rule you have'}. No tool follows it unless you say yes.</p>
          <h2 className="mt-2 text-[18px] leading-6 break-words">{r.name}</h2>
          {/* All of it, never in a box that scrolls: you say yes to every word. */}
          <p className="mt-1 text-[16px] break-words whitespace-pre-wrap">{r.text}</p>
          {r.changes !== undefined && <p className="mt-3 text-[14px] break-words whitespace-pre-wrap text-ink-2">Yours says now: {r.changes || 'only its title'}</p>}
          {r.waiting!.why && <p className="mt-2 text-[14px] text-ink-3">Why: {r.waiting!.why}</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" loading={busy === r.id} onClick={() => void answer(r.id, () => moves.acceptRule(r.id, { name: r.name, text: r.text }))} data-testid="accept-rule">
              Use it in every tool
            </Button>
            <Button size="sm" onClick={() => setEdit(r)}>
              Change it first
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void answer(r.id, () => moves.dismissRule(r.id))} data-testid="dismiss-rule">
              No thanks
            </Button>
          </div>
        </div>
      ))}
      {edit && <RuleForm title="Change it first" start={{ name: edit.name, text: edit.text }} go="Use it in every tool" save={(w) => moves.acceptRule(edit.id, w)} onClose={() => setEdit(null)} />}
    </section>
  );
}
