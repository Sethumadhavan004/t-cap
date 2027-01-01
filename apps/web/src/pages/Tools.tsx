import { Check, ChevronDown, Plus, Search } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { AiTool, GearCell, GearKind, GearRow } from '@t-cap/shared';
import { GEAR_KINDS } from '@t-cap/shared';
import { ConflictDialog, GearSheet } from '../components/GearSheet';
import { MemorySheet } from '../components/Memory';
import { BringIn, RuleEditor, Waiting } from '../components/Rules';
import { TakeOut } from '../components/TakeOut';
import { Thing } from '../components/objects';
import { Mark } from '../components/Shell';
import { Button, CopyButton, PageLoading, cx } from '../components/ui';
import { useAutoScroll, useCarried, useDraggable, useDropTarget, type Payload, type Verdict } from '../lib/drag';
import { useMemory } from '../lib/hooks';
import { HOME, KIND, at, bestSource, hasIt, lacks, refusal, toolLabel, toolPaint, useBusy, useConflict, useMoves, useToolbox, type Moves } from '../lib/toolbox';
import { count } from '../lib/words';

/**
 * My tools: a table.
 *
 * Every AI tool on your computer is a column in its maker's colour, and every skill, tool server,
 * agent and prompt you have is a row. A filled block means the tool has it. Drag a thing onto a
 * tool, or click the empty block, and it is there: the file is written, in that tool's own format,
 * in the folder it reads. Drag a whole tool onto another and it gets everything it lacks.
 *
 * The same moves can be asked for inside the tools ("use T-Cap and get my deploy skill"), and a
 * move made there fills in here as you watch.
 */

interface Col {
  id: string;
  label: string;
  tool?: AiTool;
  background: string;
  color: string;
}

export function ToolsPage() {
  const { data: box, error } = useToolbox();
  if (error) return <p className="p-8 text-danger">{error.message}</p>;
  if (!box) return <PageLoading what="your tools" />;
  return <Bay box={box} />;
}

function Bay({ box }: { box: NonNullable<ReturnType<typeof useToolbox>['data']> }) {
  const moves = useMoves();
  const conflict = useConflict();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [plugins, setPlugins] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  /** A new rule, the slug of the one being changed, or what you have already. */
  const [form, setForm] = useState<{ edit?: GearRow } | 'bring' | null>(null);
  const [leaving, setLeaving] = useState(false);
  const memory = params.has('memory');
  const scroller = useRef<HTMLDivElement>(null);
  useAutoScroll(scroller);
  const carried = useCarried();

  const tools = useMemo(() => box.tools.filter((t) => t.status !== 'missing'), [box.tools]);
  const missing = box.tools.filter((t) => t.status === 'missing');
  const cols = useMemo<Col[]>(() => [...tools.map((t) => ({ id: t.id, label: toolLabel(t), tool: t, ...toolPaint(t, tools) })), { id: HOME, label: 'T-Cap', background: 'var(--inv-bg)', color: 'var(--inv-fg)' }], [tools]);
  const fresh = useFresh(box.rows, box.connected, tools);
  const busy = useBusy();

  const found = useMemo(() => {
    const w = q.toLowerCase().split(/\s+/).filter(Boolean);
    return box.rows.filter((r) => w.every((x) => `${r.name} ${r.slug} ${r.description} ${KIND[r.kind].one}`.toLowerCase().includes(x)));
  }, [box.rows, q]);
  /** Things that only came with a plugin are not things you made: they wait below. */
  const fromPlugins = (r: GearRow) => !r.library && Object.values(r.cells).length > 0 && Object.values(r.cells).every((c) => c.from);
  const own = found.filter((r) => !fromPlugins(r));
  const theirs = found.filter(fromPlugins);
  const openPlugins = plugins || (!!q && theirs.length > 0);

  const open = params.get('thing');
  const openRow = box.rows.find((r) => r.key === open);
  const show = useCallback(
    (key: string | null) =>
      setParams(
        (p) => {
          const n = new URLSearchParams(p);
          if (key) n.set('thing', key);
          else n.delete('thing');
          return n;
        },
        { replace: true },
      ),
    [setParams],
  );

  const remember = (on: boolean) => setParams(on ? { memory: '' } : {}, { replace: true });

  /** The rows that would get something in the tool you are holding something over. */
  const landing = useMemo(() => {
    if (!over || !carried) return null;
    if (carried.kind === 'gear') return new Set([carried.id]);
    const to = tools.find((t) => t.id === over);
    return carried.kind === 'aitool' && to ? new Set(lacks(box.rows, carried.id, to).map((r) => r.key)) : null;
  }, [over, carried, box.rows, tools]);

  const row = (r: GearRow) => <Row key={r.key} row={r} cols={cols} moves={moves} onOpen={show} ghost={landing?.has(r.key) ? over : null} fresh={fresh} busy={busy} active={r.key === open} />;

  return (
    <div className="relative h-full overflow-hidden bg-sheet">
      <div ref={scroller} className="scrollbar-thin h-full overflow-auto">
        <div className="bay" style={{ ['--cols' as string]: cols.length }} data-testid="bay">
          <Heading rows={box.rows} tools={tools} moves={moves} />
          <Waiting rules={box.waiting} tools={box.tools} moves={moves} />

          <div className="bay-table">
            {cols.map((c, i) => (
              <Rail key={c.id} col={c} i={i} rows={box.rows} moves={moves} onOver={setOver} />
            ))}

            <div className="bay-row bay-heads">
              <div className="bay-name items-end pb-3">
                {box.rows.length > 10 && (
                  <label className="flex h-9 w-full max-w-[280px] items-center gap-2 px-2.5 shadow-[inset_0_0_0_1px_var(--line-strong)] focus-within:shadow-[inset_0_0_0_2px_var(--ink)]">
                    <Search className="size-4 shrink-0 text-ink-3" />
                    <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQ('')} placeholder={`Find in ${box.rows.length} things`} aria-label="Find a thing" className="w-full min-w-0 bg-transparent outline-none placeholder:text-ink-3" />
                  </label>
                )}
              </div>
              {cols.map((c) => (
                <Head key={c.id} col={c} rows={box.rows} />
              ))}
            </div>

            {tools.length > 0 && <TcapRow box={box} cols={cols} moves={moves} fresh={fresh} busy={busy} onMemory={() => remember(true)} />}

            {GEAR_KINDS.map((k: GearKind) => {
              const some = own.filter((r) => r.kind === k);
              // Rules are the one thing you write here, so their place is there before the first one is.
              if (!some.length && (k !== 'rule' || !!q)) return null;
              return (
                <section key={k} aria-label={KIND[k].many} data-testid={`gear-${k}`}>
                  <h2 className="bay-group">
                    <span>
                      {KIND[k].many} <span className="num font-[440] text-ink-3">{some.length || 'none yet'}</span>
                    </span>
                    {k === 'rule' && (
                      <span className="ml-5 flex items-center gap-4 font-[540]">
                        <button type="button" onClick={() => setForm({})} className="flex items-center gap-1 underline-offset-4 hover:underline" title="Something every tool should always do, written once" data-testid="new-rule">
                          <Plus className="size-4" strokeWidth={2.2} /> New rule
                        </button>
                        <button type="button" onClick={() => setForm('bring')} className="underline-offset-4 hover:underline" title="Pick from what you wrote in CLAUDE.md, AGENTS.md or GEMINI.md" data-testid="bring-in">
                          Bring in what you have
                        </button>
                      </span>
                    )}
                  </h2>
                  {some.map(row)}
                </section>
              );
            })}
            {!!q && !found.length && <p className="bay-group font-[440]">Nothing called “{q}”.</p>}

            {theirs.length > 0 && (
              <section aria-label="From plugins">
                <h2 className="bay-group">
                  <button type="button" onClick={() => setPlugins(!plugins)} aria-expanded={openPlugins} className="flex items-center gap-1.5 hover:underline" data-testid="show-plugins">
                    Came with plugins <span className="num font-[440] text-ink-3">{theirs.length}</span>
                    <ChevronDown className={cx('size-4 transition-transform', openPlugins && 'rotate-180')} />
                  </button>
                </h2>
                {openPlugins && theirs.map(row)}
              </section>
            )}
          </div>

          <footer className="sticky left-0 max-w-[92vw] space-y-1 px-6 pt-6 pb-24 text-[14px] text-ink-3">
            {missing.length > 0 && <p>Not on this computer: {missing.map((t) => t.name).join(', ')}. They show up here once installed.</p>}
            {box.problems.map((p) => (
              <p key={p} className="text-warn">
                Couldn’t read {p}
              </p>
            ))}
            {tools.length > 0 && (
              <button type="button" onClick={() => setLeaving(true)} className="pt-3 underline underline-offset-4 hover:text-ink" title="Your tools go back to how they were before T-Cap" data-testid="take-out">
                Take T-Cap out of all my tools
              </button>
            )}
          </footer>
        </div>
      </div>

      {openRow && <GearSheet key={openRow.key} row={openRow} tools={box.tools} moves={moves} onEdit={() => setForm({ edit: openRow })} onClose={() => show(null)} />}
      {leaving && <TakeOut onClose={() => setLeaving(false)} />}
      {form === 'bring' && <BringIn tools={box.tools} moves={moves} onClose={() => setForm(null)} />}
      {form && form !== 'bring' && <RuleEditor row={form.edit} moves={moves} onSaved={() => form.edit && show(null)} onClose={() => setForm(null)} />}
      {conflict && <ConflictDialog c={conflict} tools={box.tools} moves={moves} />}
      {memory && <MemorySheet onClose={() => remember(false)} />}
    </div>
  );
}

/**
 * Blocks that weren't filled a moment ago, whoever put them there: you, or an AI tool that was asked
 * to. Each gets its turn, so giving a tool ten things sounds like ten clicks and not one.
 */
function useFresh(rows: GearRow[], connected: Record<string, GearCell>, tools: AiTool[]) {
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    const now = new Set<string>();
    for (const r of rows) {
      for (const t of Object.keys(r.cells)) now.add(at(r.key, t));
      if (hasIt(r, HOME)) now.add(at(r.key, HOME));
    }
    for (const t of Object.keys(connected)) now.add(at(HOME, t));
    const before = seen.current;
    seen.current = now;
    if (!before) return;
    const added = [...now].filter((k) => !before.has(k));
    if (!added.length) return;
    setFresh(new Map(added.map((k, i) => [k, Math.min(i, 24)])));
    const t = setTimeout(() => setFresh(new Map()), 1500 + Math.min(added.length, 24) * STAGGER);
    return () => clearTimeout(t);
  }, [rows, connected, tools]);
  return fresh;
}
const STAGGER = 70;

const second = (t: AiTool) => !!t.profile && t.profile !== '~/.claude';

/** The most useful thing to do right now, with the button for it. */
function Heading({ rows, tools, moves }: { rows: GearRow[]; tools: AiTool[]; moves: Moves }) {
  const best = useMemo(() => {
    let top: { from: AiTool; to: AiTool; rows: GearRow[] } | null = null;
    for (const from of tools)
      for (const to of tools) {
        // Between two different tools. A second profile of one is often kept apart on purpose.
        if (from.maker === to.maker || to.status !== 'ready' || second(to) || second(from)) continue;
        const some = lacks(rows, from.id, to);
        if (some.length > (top?.rows.length ?? 0)) top = { from, to, rows: some };
      }
    return top;
  }, [rows, tools]);
  const n = best?.rows.length ?? 0;
  return (
    <header className="sticky left-0 flex w-full max-w-[100vw] flex-wrap items-center gap-x-6 gap-y-3 px-6 pt-6 pb-5">
      <div className="min-w-0 flex-1 basis-[420px]">
        <h1 className="text-[30px] leading-9 tracking-[-0.01em]" data-testid="tools-heading">
          {n && best ? `${toolLabel(best.to)} is missing ${n === 1 ? best.rows[0].name : `${n} things`} from ${toolLabel(best.from)}` : tools.length > 1 && rows.length ? 'Your tools all have the same things' : 'Your AI tools, side by side'}
        </h1>
        <p className="mt-1 text-[16px] text-ink-2">Drag anything onto a tool and it’s there, in that tool’s own format. Drag a whole tool to give everything. Ctrl+Z takes it back.</p>
      </div>
      {n > 0 && best && (
        <Button variant="primary" onClick={() => void moves.all(best.rows, best.from.id, best.to.id)} data-testid="give-all">
          {n === 1 ? `Add it to ${best.to.name}` : `Add all ${n} to ${best.to.name}`}
        </Button>
      )}
    </header>
  );
}

const gearPayload = (r: GearRow, origin?: string, hint?: string): Payload => ({ kind: 'gear', id: r.key, label: r.name, gear: r.kind, origin, outsideHint: hint });

/** A column: the place you drop on. It is as tall as the page, so there is nothing to aim at. */
function Rail({ col, i, rows, moves, onOver }: { col: Col; i: number; rows: GearRow[]; moves: Moves; onOver: (id: string | null) => void }) {
  const verdict = (p: Payload): Verdict => {
    if (p.kind === 'aitool') {
      if (p.id === col.id || !col.tool) return false;
      const n = lacks(rows, p.id, col.tool).length;
      return n ? `Give ${col.label} ${n === 1 ? 'the one thing it lacks' : `the ${n} things it lacks`}` : { refuse: `${col.label} has everything from ${p.label}` };
    }
    if (p.kind !== 'gear' || p.origin === col.id) return false;
    const r = rows.find((x) => x.key === p.id);
    if (!r) return false;
    if (!col.tool) {
      if (hasIt(r, HOME)) return { refuse: 'T-Cap keeps it already' };
      if (!bestSource(r)) return { refuse: Object.values(r.cells).find((c) => c.stays)?.stays ?? 'There is no copy to take' };
      return 'Keep a copy in T-Cap';
    }
    const no = refusal(r, col.tool);
    if (no) return { refuse: no };
    return r.cells[col.id] ? `Compare with the one in ${col.label}` : `Put ${r.name} in ${col.label}`;
  };
  const { ref, look } = useDropTarget<HTMLDivElement>({
    accepts: verdict,
    magnet: 0,
    onDrop: (p) => {
      if (p.kind === 'aitool') return void moves.all(lacks(rows, p.id, col.tool!), p.id, col.id);
      const r = rows.find((x) => x.key === p.id);
      if (!r) return;
      if (col.tool) void moves.put(r, col.id, p.origin);
      else void moves.keep(r, true, p.origin);
    },
  });
  const on = look === 'over';
  useEffect(() => {
    if (!on) return;
    onOver(col.id);
    return () => onOver(null);
  }, [on, col.id, onOver]);
  return <div ref={ref} className="rail" data-look={look} data-testid={`rail-${col.id}`} style={{ ['--i' as string]: i, ['--maker' as string]: col.tool ? col.background : 'var(--ink)' }} />;
}

function Head({ col, rows }: { col: Col; rows: GearRow[] }) {
  const n = rows.filter((r) => hasIt(r, col.id)).length;
  const { props, dragging } = useDraggable({ kind: 'aitool', id: col.id, label: col.label, origin: col.id, color: col.background, icon: col.color }, { disabled: !col.tool });
  const sub = !col.tool ? null : col.tool.status === 'settings' ? 'not installed' : (col.tool.profile ?? null);
  return (
    <div className="bay-cell self-stretch px-[3px]">
      <div
        {...(col.tool ? props : {})}
        data-dragging={dragging}
        data-testid={`head-${col.id}`}
        title={col.tool ? `${col.label}. Drag it onto another tool to give that one everything it lacks.` : undefined}
        className="bay-head"
        style={{ background: col.background, color: col.color }}
      >
        {/* Over two lines on a small window: cut short, two accounts of one tool would read the same. */}
        <span className="truncate text-[18px] leading-6 font-[640] max-md:text-[13px] max-md:leading-4 max-md:whitespace-normal">{col.tool?.name ?? col.label}</span>
        <span className="truncate text-[14px] leading-[18px] max-md:text-[13px]">
          <span className={cx(sub && 'max-md:hidden')}>
            <span key={n} className="count num font-[620]">
              {n}
            </span>{' '}
            {col.tool ? (n === 1 ? 'thing' : 'things') : n === 1 ? 'copy' : 'copies'}
            {sub && ', '}
          </span>
          {sub}
        </span>
      </div>
    </div>
  );
}

const Row = memo(function Row({ row: r, cols, moves, onOpen, ghost, fresh, busy, active }: { row: GearRow; cols: Col[]; moves: Moves; onOpen: (key: string) => void; ghost: string | null; fresh: ReadonlyMap<string, number>; busy: ReadonlySet<string>; active: boolean }) {
  const { props, dragging } = useDraggable(gearPayload(r));
  const has = cols.map((c) => hasIt(r, c.id));
  return (
    <div className="bay-row group" data-row={r.key} data-active={active || undefined}>
      <div className="bay-name">
        <span {...props} data-dragging={dragging} data-testid={`gear-${r.key}`} className="inline-flex max-w-full shrink-0 md:max-w-[62%]" title={`${r.name}. Drag it onto a tool, or click to open.`} onClick={() => onOpen(r.key)} onKeyDown={(e) => (e.key === 'Enter' ? onOpen(r.key) : props.onKeyDown(e))}>
          <Thing p={gearPayload(r)} size="sm" />
        </span>
        <button type="button" tabIndex={-1} onClick={() => onOpen(r.key)} className="min-w-0 flex-1 truncate text-left text-[14px] text-ink-3 hover:text-ink max-md:hidden">
          {r.description}
        </button>
      </div>
      {cols.map((c, i) => (
        <Cell key={c.id} row={r} col={c} has={has[i]} moves={moves} onOpen={onOpen} ghost={ghost === c.id} busy={busy.has(at(r.key, c.id))} turn={fresh.get(at(r.key, c.id))} />
      ))}
    </div>
  );
});

function Cell({ row: r, col, has, moves, onOpen, ghost, busy, turn }: { row: GearRow; col: Col; has: boolean; moves: Moves; onOpen: (key: string) => void; ghost: boolean; busy: boolean; turn?: number }) {
  const cell = r.cells[col.id];
  const out = !!cell && !cell.from && !cell.through;
  const { props, dragging } = useDraggable(gearPayload(r, col.id, out ? `Take it out of ${col.label}` : undefined), {
    disabled: !has,
    onDropOutside: out ? () => void moves.take(r, col.id) : undefined,
  });
  const maker: CSSProperties = { ['--maker' as string]: col.background, ['--on-maker' as string]: col.color };
  if (!has) {
    const no = col.tool ? refusal(r, col.tool) : bestSource(r) ? null : 'There is no copy to take';
    return (
      <div className="bay-cell">
        {ghost || busy ? (
          <span className="has" data-look={busy ? 'busy' : 'ghost'} style={maker} />
        ) : (
          <button type="button" tabIndex={-1} disabled={!!no} onClick={() => void (col.tool ? moves.put(r, col.id) : moves.keep(r))} data-testid={`socket-${r.key}-${col.id}`} className="lacks" style={maker} title={no ?? (col.tool ? `Put ${r.name} in ${col.label}` : `Keep a copy of ${r.name} in T-Cap`)} aria-label={`Put ${r.name} in ${col.label}`}>
            <Plus className="size-4" strokeWidth={2.4} />
          </button>
        )}
      </div>
    );
  }
  const look = cell?.through ? 'through' : cell?.from ? 'from' : (cell?.state ?? 'same');
  const about = !cell ? 'T-Cap keeps a copy' : cell.through ? `${col.label} reads it from ${cell.through}` : cell.from ? `Came with ${cell.from}` : `${cell.path}${cell.state === 'differs' ? ', and it is different from the others' : ''}`;
  return (
    <div className="bay-cell">
      <span
        {...props}
        tabIndex={-1}
        data-dragging={dragging}
        data-testid={`plug-${r.key}-${col.id}`}
        className={cx('has', turn !== undefined && 'fills')}
        data-look={ghost ? 'ghost' : look}
        style={{ ...maker, ...(turn !== undefined ? { animationDelay: `${turn * STAGGER}ms` } : {}) }}
        title={`${r.name} in ${col.label}. ${about}.${!out ? '' : r.kind === 'rule' ? ' Click to switch it off here.' : ' Drag it off to take it out.'}`}
        aria-label={`${r.name} is in ${col.label}`}
        // A rule is on or off in a tool, so its block is the switch. Its name opens it.
        onClick={() => (out && r.kind === 'rule' ? void moves.take(r, col.id) : onOpen(r.key))}
      >
        {look === 'differs' ? 'Different' : <Check className="size-4" strokeWidth={2.6} aria-hidden />}
      </span>
    </div>
  );
}

/** T-Cap itself, as something you connect a tool to: from then on you can ask for all of this there. */
function TcapRow({ box, cols, moves, fresh, busy, onMemory }: { box: { rows: GearRow[]; connected: Record<string, GearCell> }; onMemory: () => void; cols: Col[]; moves: Moves; fresh: ReadonlyMap<string, number>; busy: ReadonlySet<string> }) {
  const on = cols.filter((c) => box.connected[c.id]);
  const notes = useMemory().data?.length;
  const example = box.rows.find((r) => r.kind === 'skill' && Object.values(r.cells).some((x) => !x.stays && !x.from)) ?? box.rows.find((r) => r.kind === 'skill' && r.library);
  const source = example && cols.find((c) => example.cells[c.id] && !example.cells[c.id].stays);
  const say = example ? `Use T-Cap: get ${example.name}${source?.tool ? ` from ${source.tool.name}` : ''}` : 'Use T-Cap: what is in my tools?';
  return (
    <div className="bay-row bay-tcap" data-testid="tcap-row">
      <div className="bay-name">
        <Mark size={24} />
        <div className="min-w-0 flex-1">
          <div className="font-[620] max-md:text-[14px] max-md:leading-[18px]">{on.length ? 'Ask for it in the chat' : 'Use T-Cap inside your tools'}</div>
          <div className="truncate text-[14px] leading-[18px] text-ink-2 max-md:hidden" title={on.length ? say : undefined}>
            {on.length ? `“${say}”` : 'Then ask one tool for what is in another'}
          </div>
        </div>
        {on.length > 0 && (
          <span className="shrink-0 max-md:hidden">
            <CopyButton text={say} />
          </span>
        )}
      </div>
      {cols.map((c) => {
        const k = at(HOME, c.id);
        if (!c.tool)
          return (
            <div key={c.id} className="bay-cell">
              <button type="button" onClick={onMemory} className="relative z-[2] h-9 px-2 font-[580] underline underline-offset-4 hover:no-underline" title="What your tools saved in T-Cap’s memory" data-testid="open-memory">
                {notes ? count(notes, 'note') : 'Memory'}
              </button>
            </div>
          );
        return (
          <div key={c.id} className="bay-cell">
            {box.connected[c.id] ? (
              <>
                <button type="button" onClick={() => void moves.connect(c.id, false)} data-testid={`connected-${c.id}`} title={`T-Cap is in ${c.label} (${box.connected[c.id].path}). Click to take it out.`} aria-label={`T-Cap is in ${c.label}. Take it out`} className={cx('tcap-in', fresh.has(k) && 'fills')}>
                  <Check className="size-4" strokeWidth={2.6} /> Connected
                </button>
                {box.connected[c.id].saves !== undefined && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={box.connected[c.id].saves}
                    aria-label={`${c.label} saves by itself where you stop`}
                    title={`After each answer in a project, ${c.label} saves what you asked, what it answered and which files changed. It stays in your T-Cap. No AI is used.`}
                    disabled={busy.has(k)}
                    onClick={() => void moves.saving(c.id, !box.connected[c.id].saves)}
                    data-testid={`saves-${c.id}`}
                    className="tcap-saves"
                  >
                    <i aria-hidden /> Saves<span className="-ml-[3px] max-md:hidden">your place</span>
                  </button>
                )}
              </>
            ) : (
              <Button size="sm" loading={busy.has(k)} onClick={() => void moves.connect(c.id)} data-testid={`connect-${c.id}`} className="relative z-[2] max-md:px-2">
                Connect
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
