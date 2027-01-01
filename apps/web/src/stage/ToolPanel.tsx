import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Place, TasksView } from '@t-cap/shared';
import type { Opening } from '../components/Opening';
import { Resume } from '../components/Resume';
import { Button, Spinner, btn } from '../components/ui';
import { placeFacts, placePaint, tokens } from '../lib/tasks';
import { when } from '../lib/time';
import { useToolbox } from '../lib/toolbox';
import { count } from '../lib/words';
import { PEEK, WIDE, beside } from './layout';

/** What there is to know about one tool, and the two things you came for: its last chat, and the others. */
export function ToolPanel({ p, view, size, n, opening }: { p: Place; view: TasksView; size: { w: number; h: number }; n: number; opening: Opening }) {
  const nav = useNavigate();
  const { chats, latest, now, projects } = placeFacts(view.chats, p.id);
  const { data: box } = useToolbox();
  // A tool with another company's model shares everything with the tool itself.
  const id = box?.tools.some((t) => t.id === p.id) ? p.id : p.tool;
  const has = (kind: string) => box?.rows.filter((r) => r.kind === kind && r.cells[id]).length ?? 0;
  const shares = [count(has('rule'), 'rule'), count(has('skill'), 'skill'), count(has('mcp'), 'tool server')].filter((x) => !x.startsWith('0')).join(', ');
  const at = beside(size.w, size.h, n);
  // At its limit: another of your tools can take it from here.
  const to = view.places.find((x) => x.id === view.next.find((y) => y.id === latest?.id)?.to);
  const wide = size.w >= WIDE;
  return (
    <section aria-label={`About ${p.name}`} data-testid="tool-panel" className="tool-panel side-in" style={{ left: at.left, width: at.width, ...(wide ? { top: '50%', transform: 'translateY(-50%)', maxHeight: size.h - 130 } : { top: at.top, maxHeight: size.h - at.top - PEEK - 12 }), ['--maker' as string]: placePaint(p, view.places).background }}>
      {p.missing && <p className="mb-4 bg-warn-wash px-3 py-2 text-warn">{p.missing}</p>}
      {p.limit && <p className="mb-4 bg-warn-wash px-3 py-2 text-warn">{p.limit}</p>}
      {latest ? (
        <>
          <p className="text-[14px] text-ink-3">{latest.now ? 'Working on this now' : `You were here ${when(latest.at)}`}</p>
          <p className="mt-0.5 line-clamp-2 text-[21px] leading-[26px] font-[640]" title={latest.title}>
            {latest.title}
          </p>
          {latest.said && <p className="mt-1.5 line-clamp-2 text-ink-2">{latest.said}</p>}
          <div className="mt-4 flex flex-wrap gap-2">
            {to ? (
              <Button variant="primary" onClick={() => opening.move(latest, to)} disabled={!!opening.busy} data-testid="panel-resume">
                {opening.busy === latest.id && <Spinner className="text-current" />} Go on in {to.name}
              </Button>
            ) : (
              <Resume c={latest} view={view} opening={opening} className={btn('primary')} testId="panel-resume" disabled={!latest.app && (!!p.missing || !!latest.gone)} title={latest.gone ? 'Its folder is gone' : undefined} />
            )}
            <Button onClick={() => nav(`/tool/${encodeURIComponent(p.id)}/sessions`)} data-testid="panel-sessions">
              See its chats <ArrowRight className="size-4" />
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-[21px] leading-[26px] font-[640]">No chats yet</p>
          <p className="mt-1 text-ink-2">Start one here, or in {p.name} itself. It shows up by itself.</p>
          <Button variant="primary" className="mt-4" onClick={() => opening.newTask({ place: p.id })} disabled={!!p.missing}>
            New task here
          </Button>
        </>
      )}
      <dl className="mt-5 border-t border-line">
        {p.detail && <Fact name={p.model ? 'Model' : 'Account'}>{p.detail}{p.work && ', company'}</Fact>}
        <Fact name="Chats">{chats.length ? `${chats.length} in ${count(projects, 'project')}` : 'None'}</Fact>
        {now > 0 && <Fact name="Working now">{count(now, 'chat')}</Fact>}
        {!!latest?.size && <Fact name="Last one holds">{tokens(latest.size)} tokens</Fact>}
        <Fact name="Shares">
          <Link to="/tools" className="underline decoration-line-strong underline-offset-4 hover:decoration-ink">
            {shares || 'Nothing yet'}
          </Link>
        </Fact>
      </dl>
    </section>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex items-baseline justify-between gap-6 border-b border-line py-2.5 last:border-0 last:pb-0">
    <dt className="shrink-0 text-ink-3">{name}</dt>
    <dd className="num min-w-0 truncate text-right font-[560]">{children}</dd>
  </div>
);
