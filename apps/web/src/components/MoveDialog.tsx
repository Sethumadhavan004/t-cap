import { useState, type ReactNode } from 'react';
import type { MoveLook, OpenIn, Opened, PastChat, Place } from '@t-cap/shared';
import { tasksApi, tokens } from '../lib/tasks';
import { Modal, Spinner, cx, useToast } from './ui';

/** Only when there is something to decide: a chat that is very long, or company work that would leave. */
export function MoveDialog({ chat, from, to, look, where, onClose, onOpened }: { chat: PastChat; from: Place; to: Place; look: MoveLook; where?: OpenIn; onClose: () => void; onOpened: (r: Opened, what: string) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<'all' | 'compact' | null>(null);
  const go = async (compact: boolean) => {
    if (busy) return;
    setBusy(compact ? 'compact' : 'all');
    try {
      const r = await tasksApi.move({ id: chat.id, to: to.id, compact, sure: true, in: where });
      onClose();
      onOpened(r, `Moved to ${to.name}`);
    } catch (e) {
      toast('error', (e as Error).message);
      setBusy(null);
    }
  };
  const long = look.big || !look.fits;
  return (
    <Modal open onClose={onClose} title={`Move to ${to.name}`}>
      <p className="mb-4 truncate text-ink-2" title={chat.title}>
        {chat.title}
      </p>
      {look.leavesWork && (
        <p className="mb-4 bg-warn-wash px-4 py-3 text-warn" data-testid="leaves-work">
          This is company work. {from.name} is marked as a company account, and {to.name} isn’t: the chat, and the code in it, would go there.
        </p>
      )}
      {long && (
        <p className="mb-4 text-ink-2">
          This chat is <b className="font-[620] text-ink">{tokens(look.said > look.limit ? look.said : look.size)} tokens</b> long. Past {tokens(look.limit)}, a tool gets slower, uses up a plan faster and starts to miss things. Compact it first?
        </p>
      )}
      <div className="space-y-2.5">
        {long && (
          <Choice first testId="move-compact" busy={busy === 'compact'} onClick={() => void go(true)} title="Compact, then move" size={look.compact}>
            The latest messages stay word for word, older ones get shorter. The full chat goes along beside it, so {to.name} can look up anything.
          </Choice>
        )}
        <Choice first={!long} testId="move-all" busy={busy === 'all'} disabled={!look.fits} onClick={() => void go(false)} title={long ? 'Move everything' : 'Move it'} size={look.size}>
          {!look.fits ? `More than ${to.name} can take in at once.` : look.how === 'same-chat' ? 'The chat itself, exactly as it is. The first one stays where it was.' : `Every message, command and result.${look.said > look.size * 1.3 ? ` The rest of the ${tokens(look.said)} is ${from.name}’s own instructions and thinking, which other tools can’t use.` : ''}`}
        </Choice>
      </div>
    </Modal>
  );
}

function Choice({ title, size, children, onClick, first, busy, disabled, testId }: { title: string; size: number; children: ReactNode; onClick: () => void; first?: boolean; busy: boolean; disabled?: boolean; testId: string }) {
  return (
    <button type="button" autoFocus={first} disabled={disabled} onClick={onClick} data-testid={testId} className={cx('flex w-full items-start gap-4 px-4 py-3.5 text-left disabled:opacity-50', first ? 'bg-inv-bg text-inv-fg' : 'shadow-[inset_0_0_0_1px_var(--line-strong)] enabled:hover:bg-well')}>
      <span className="min-w-0 flex-1">
        <span className="block text-[17px] font-[620]">{title}</span>
        <span className={cx('mt-0.5 block text-[14px] leading-5', first ? 'text-inv-fg-2' : 'text-ink-2')}>{children}</span>
      </span>
      <span className="num shrink-0 pt-0.5 text-[15px]">{busy ? <Spinner /> : tokens(size)}</span>
    </button>
  );
}
