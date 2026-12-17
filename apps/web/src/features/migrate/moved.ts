import { draftCount, itemCount } from './snapshot';
import type { Collected } from './storage';

export type MovedStart =
  { kind: 'redirect' } | { kind: 'idle'; drafts: number; items: number } | { kind: 'unreadable' };

/**
 * What the moved page does first. It leaves for the new site on its own ONLY when there is
 * nothing here to lose: nothing that could move AND nothing unreadable. Unreadable drafts stay put.
 */
export function movedStart({ snapshot, unreadable }: Collected): MovedStart {
  const drafts = draftCount(snapshot);
  const items = itemCount(snapshot);
  if (drafts + items > 0) return { kind: 'idle', drafts, items };
  return { kind: unreadable.length > 0 ? 'unreadable' : 'redirect' };
}
