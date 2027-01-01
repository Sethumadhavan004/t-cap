import { Check, Minus, Pencil, Plus, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { AiTool, GearRow } from '@t-cap/shared';
import { HOME, KIND, type Conflict, type Moves, bestSource, closeConflict, refusal, toolLabel, toolPaint, useGearItem } from '../lib/toolbox';
import { ArmedButton, Badge, Button, CloseButton, CopyButton, Modal, Spinner, cx } from './ui';

/** One thing up close: what it says, where it is, and a button for every move the drag can make. */
export function GearSheet({ row, tools, moves, onEdit, onClose }: { row: GearRow; tools: AiTool[]; moves: Moves; /** Rules can be written here. */ onEdit: () => void; onClose: () => void }) {
  const here = tools.filter((t) => t.status !== 'missing');
  const versions = [...(row.library ? [HOME] : []), ...here.filter((t) => row.cells[t.id] && !row.cells[t.id].through).map((t) => t.id)];
  const [from, setFrom] = useState(() => bestSource(row) ?? versions[0]);
  const shown = versions.includes(from ?? '') ? from : versions[0];
  const item = useGearItem(row, shown);
  const nameOf = (id: string) => (id === HOME ? 'T-Cap' : toolLabel(tools.find((t) => t.id === id)!));
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.body.classList.contains('is-dragging') && onClose();
    window.addEventListener('keydown', k);
    return () => {
      window.removeEventListener('keydown', k);
      back?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const other = here.find((t) => row.cells[t.id] && !row.cells[t.id].stays);
  const ask = `Use T-Cap and get my ${row.name} ${KIND[row.kind].one}${other ? ` from ${other.name}` : ''}`;

  return (
    <aside ref={box} tabIndex={-1} aria-label={row.name} data-testid="gear-sheet" className="side-in absolute inset-y-0 right-0 z-30 flex w-[min(520px,100vw)] flex-col bg-sheet shadow-over outline-none">
      <header className="flex items-start gap-3 px-6 pt-5 pb-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-[24px] leading-7 break-words">{row.name}</h2>
          {row.kind === 'rule' ? (
            <div className="mt-3 flex gap-2">
              <Button size="sm" onClick={onEdit} data-testid="edit-rule">
                <Pencil className="size-4" /> Change it
              </Button>
              <Button size="sm" variant="ghost" onClick={() => void moves.removeRule(row.slug).then((ok) => ok && onClose())} data-testid="delete-rule" title="Out of every tool and out of T-Cap. You can undo it.">
                <Trash2 className="size-4" /> Delete everywhere
              </Button>
            </div>
          ) : (
            <p className="mt-1 text-ink-2">{row.description || `A ${KIND[row.kind].one}`}</p>
          )}
        </div>
        <CloseButton onClick={onClose} />
      </header>

      <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-6 pb-8">
        <ul>
          {here.map((t) => {
            const c = row.cells[t.id];
            const no = c ? null : refusal(row, t);
            const paint = toolPaint(t, tools);
            return (
              <li key={t.id} className="flex min-h-13 items-center gap-3 border-t border-line py-2">
                <span aria-hidden className="mark shrink-0" data-look={c ? (c.through ? 'through' : c.state) : 'none'} style={{ ['--maker' as string]: paint.background }} />
                <div className="min-w-0 flex-1">
                  <div className="font-[580]">{toolLabel(t)}</div>
                  <div className="truncate text-[13.5px] leading-[18px] text-ink-3" title={c?.path}>
                    {c ? (c.through ? `Reads it from ${c.through}` : c.from ? `Came with ${c.from}` : c.path) : (no ?? 'Not here yet')}
                  </div>
                </div>
                {c?.state === 'differs' && <Badge tone="warn">Different</Badge>}
                {!c && row.kind === 'rule' && 'no' in t.places.rule && item.data && <CopyButton text={`${row.name}\n\n${item.data.text}`.trim()} />}
                {!c && !no && (
                  <Button size="sm" onClick={() => void moves.put(row, t.id)} data-testid={`sheet-put-${t.id}`}>
                    <Plus className="size-4" /> Add
                  </Button>
                )}
                {c?.state === 'differs' && !c.from && !c.through && (
                  <Button size="sm" onClick={() => void moves.put(row, t.id, shown === t.id ? undefined : shown)}>
                    Compare
                  </Button>
                )}
                {c && !c.from && !c.through && (
                  <Button size="sm" variant="ghost" onClick={() => void moves.take(row, t.id)} data-testid={`sheet-take-${t.id}`} title={`Take it out of ${toolLabel(t)}. You can undo it.`}>
                    <Minus className="size-4" /> Take out
                  </Button>
                )}
              </li>
            );
          })}
          <li className="flex min-h-13 items-center gap-3 border-y border-line py-2">
            <span aria-hidden className="mark shrink-0" data-look={row.library ? 'same' : 'none'} style={{ ['--maker' as string]: 'var(--ink)' }} />
            <div className="min-w-0 flex-1">
              <div className="font-[580]">T-Cap</div>
              <div className="text-[13.5px] leading-[18px] text-ink-3">
                {row.kind === 'rule' ? 'Your rules are kept here' : row.library ? 'Keeps a copy, also when a tool goes' : 'Can keep a copy, for when a tool goes'}
              </div>
            </div>
            {row.kind === 'rule' && row.library ? null : !row.library ? (
              <Button size="sm" onClick={() => void moves.keep(row)} data-testid="sheet-keep">
                Keep
              </Button>
            ) : Object.keys(row.cells).length ? (
              <Button size="sm" variant="ghost" onClick={() => void moves.keep(row, false)} title="What your tools have stays" data-testid="sheet-let-go">
                <Minus className="size-4" /> Let go
              </Button>
            ) : (
              <ArmedButton size="sm" variant="ghost" armedLabel="It’s nowhere else. Delete it?" onFire={() => void moves.keep(row, false).then(onClose)} data-testid="sheet-let-go">
                <Trash2 className="size-4" /> Delete
              </ArmedButton>
            )}
          </li>
        </ul>

        {row.kind !== 'mcp' && row.kind !== 'rule' && (
          <div className="mt-6 bg-well px-4 py-3">
            <div className="caption">Or ask for it, in any connected tool</div>
            <div className="mt-1 flex items-center gap-2">
              <p className="min-w-0 flex-1 text-[16px]">“{ask}”</p>
              <CopyButton text={ask} />
            </div>
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="caption">{row.kind === 'mcp' ? 'Its settings, without keys' : 'What it says'}</span>
          {versions.length > 1 &&
            versions.map((v) => (
              <button key={v} type="button" onClick={() => setFrom(v)} aria-pressed={v === shown} className={cx('text-[14px]', v === shown ? 'font-[620] text-ink underline decoration-2 underline-offset-4' : 'text-ink-3 hover:text-ink')}>
                in {nameOf(v)}
              </button>
            ))}
        </div>
        <Contents state={item} />
      </div>
    </aside>
  );
}

function Contents({ state, tall }: { state: ReturnType<typeof useGearItem>; tall?: boolean }) {
  if (state.isPending) return <Spinner className="mt-4" />;
  if (state.error) return <p className="mt-3 text-danger">{state.error.message}</p>;
  const i = state.data;
  return (
    <>
      <pre className={cx('scrollbar-thin mt-2 overflow-auto bg-well p-4 font-mono text-[13px] leading-[20px] whitespace-pre-wrap', tall ? 'h-[46vh]' : 'max-h-[60vh]')}>{i.server ? JSON.stringify(i.server, null, 2) : i.text || 'It has no text.'}</pre>
      {!!i.files?.length && (
        <p className="mt-2 text-[14px] text-ink-2">
          Comes with {i.files.length} {i.files.length === 1 ? 'file' : 'files'}: {i.files.slice(0, 8).map((f) => f.path).join(', ')}
          {i.files.length > 8 && ', …'}
        </p>
      )}
    </>
  );
}

/** Two things with one name. Shows both, and asks. */
export function ConflictDialog({ c, tools, moves }: { c: Conflict; tools: AiTool[]; moves: Moves }) {
  const to = tools.find((t) => t.id === c.to);
  const from = tools.find((t) => t.id === c.from);
  const mine = useGearItem(c.row, c.from);
  const theirs = useGearItem(c.row, c.to);
  const where = to ? toolLabel(to) : c.to;
  const source = from ? toolLabel(from) : 'T-Cap';
  const same = !!mine.data && !!theirs.data && mine.data.text === theirs.data.text && JSON.stringify(mine.data.server) === JSON.stringify(theirs.data.server);
  return (
    <Modal open wide onClose={closeConflict} title={`${where} has a different ${c.row.name}`}>
      <div className="grid gap-4 md:grid-cols-2">
        {(
          [
            [source, from ? toolPaint(from, tools) : { background: 'var(--inv-bg)', color: 'var(--inv-fg)' }, mine],
            [where, to ? toolPaint(to, tools) : undefined, theirs],
          ] as const
        ).map(([name, paint, state]) => (
          <div key={name} className="min-w-0">
            <div className="px-3 py-1.5 font-[620]" style={paint}>
              In {name}
            </div>
            <Contents state={state} tall />
          </div>
        ))}
      </div>
      {same && <p className="mt-3 text-ink-2">{c.row.kind === 'mcp' ? 'Only a key is different.' : 'The words are the same. Its description or its files are different.'}</p>}
      <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-[14px] text-ink-3">The one in {where} is kept, so you can undo this.</span>
        <Button onClick={closeConflict}>Leave both as they are</Button>
        <Button
          variant="primary"
          data-testid="replace-it"
          onClick={() => {
            closeConflict();
            void moves.put(c.row, c.to, c.from, true);
          }}
        >
          <Check className="size-4" /> Use the one from {source}
        </Button>
      </div>
    </Modal>
  );
}
