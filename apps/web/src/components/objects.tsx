import type { Payload } from '../lib/drag';
import { cx } from './ui';

/**
 * How a thing looks on My tools and in your hand, told apart by shape (see also index.css):
 *   a tool, a chat    a block in its maker's colour      agent   solid ink
 *   skill    a square chip     tool server    a round one     prompt    a notched one
 */
export function Thing({ p, size = 'md', carried }: { p: Payload; size?: 'sm' | 'md'; carried?: boolean }) {
  const block = p.kind !== 'gear' || p.gear === 'agent';
  return (
    <span className={cx(block ? 'agent' : 'chip')} data-kind={block ? undefined : p.gear} data-size={p.gear === 'agent' ? 'sm' : size} data-carried={carried || undefined} style={p.color ? { background: p.color, color: p.icon } : undefined}>
      <span className="name">{p.label}</span>
    </span>
  );
}
