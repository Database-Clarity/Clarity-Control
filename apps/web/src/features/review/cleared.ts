import {
  clearedState,
  inactiveRemovalHash,
  isMovedInactive,
  isTextlessDescription,
  resolveAlias,
  withDerivedMoves,
  withoutEnglish,
  type DerivedRemoval,
} from '@clarity/core';
import { archiveChanges } from '../archive/archive';
import { publishedEnglish } from '../../services/publishedEnglish';
import type { EditorData } from '../../stores/data';
import type { PendingTooltip } from './model';

interface Derived {
  state: 'removal' | 'removed';
  why: DerivedRemoval;
}

/**
 * The tooltips whose saved version asks for a removal, or had it published: perks the game no
 * longer has, confirmed in Archive, and cleared texts (core clearedState).
 */
export async function derivedRemovals(
  data: EditorData,
  pushed: Readonly<Record<string, string>>,
): Promise<ReadonlyMap<number, Derived>> {
  const states = new Map<number, Derived>();
  for (const [hash, state] of await clearedTooltips(data, pushed))
    states.set(hash, { state, why: 'cleared' });
  let gone: ReadonlySet<number> | undefined;
  for (const { hash, archive } of Object.values(data.bundle.tooltips)) {
    if (!archive || hash <= 3 || isMovedInactive(hash, data.bundle.inactiveMoves)) continue;
    // Taken out before: it stays out until Archive restores it, also when the perk is back.
    if (pushed[hash] === (await inactiveRemovalHash(hash)))
      states.set(hash, { state: 'removed', why: 'removed' });
    else if (data.bundle.removedPerks?.includes(hash)) {
      // Both lists have to miss it: the publisher's, and the one Archive shows.
      gone ??= new Set(archiveChanges(data).removed.map((tooltip) => tooltip.hash));
      if (gone.has(hash)) states.set(hash, { state: 'removal', why: 'removed' });
    }
  }
  return states;
}

async function clearedTooltips(
  data: EditorData,
  pushed: Readonly<Record<string, string>>,
): Promise<ReadonlyMap<number, 'removal' | 'removed'>> {
  const moves = data.bundle.inactiveMoves;
  const candidates = Object.values(data.bundle.tooltips).filter((tooltip) => {
    const { hash } = tooltip;
    const marker = pushed[hash];
    return (
      marker !== undefined &&
      withoutEnglish(tooltip) &&
      !isMovedInactive(hash, moves) &&
      resolveAlias(hash, data.aliases) === hash &&
      // Without any text, published without English: never listed, so nothing to work out.
      (!isTextlessDescription(tooltip) || publishedEnglish(data, hash, marker))
    );
  });
  const states = new Map<number, 'removal' | 'removed'>();
  for (const tooltip of candidates) {
    const { hash } = tooltip;
    const marker = pushed[hash]!;
    const english = publishedEnglish(data, hash, marker);
    const state = clearedState(tooltip, marker, await inactiveRemovalHash(hash), english);
    if (state) states.set(hash, state);
  }
  return states;
}

/** The moves a publish of these rows applies: the stored ones and their derived removals. */
export const publishMoves = (data: EditorData, entries: readonly PendingTooltip[]) =>
  withDerivedMoves(
    data.bundle.inactiveMoves ?? {},
    entries.flatMap(({ tooltip, derived }) => (derived ? [[tooltip.hash, derived] as const] : [])),
  );
