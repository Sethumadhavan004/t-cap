import { ArrowRight } from 'lucide-react';
import type { PastChat, Place } from '@t-cap/shared';
import { placePaint } from '../lib/tasks';
import { Pick, PickItem, cx } from './ui';

/** The other tools a chat can go on in. Dragging it onto one does the same. */
export function MoveTo({ c, places, all, onMove, className, up, align = 'right' }: { c: PastChat; places: Place[]; all: Place[]; onMove: (to: Place) => void; className?: string; up?: boolean; align?: 'left' | 'right' }) {
  const others = places.filter((p) => p.id !== c.place);
  if (!others.length || c.gone) return null;
  return (
    <Pick
      label={`Move “${c.title}” to another tool`}
      align={align}
      up={up}
      testId="move"
      className={cx('flex h-10 items-center gap-1.5 px-3', className ?? 'text-ink-2 hover:bg-well hover:text-ink')}
      items={(close) =>
        others.map((p) => (
          <PickItem key={p.id} testId={`move-to-${p.id}`} disabled={!!p.missing} title={p.missing} onClick={() => (close(), onMove(p))}>
            <span className="size-3.5 shrink-0" style={{ background: placePaint(p, all).background }} />
            <span className="min-w-0 flex-1 truncate text-ink">{p.name}</span>
          </PickItem>
        ))
      }
    >
      Move <ArrowRight className="size-4" />
    </Pick>
  );
}
