import { resolveAlias } from '@clarity/core';
import { canonicalHash } from '../../features/navigation/catalog';
import { isEnhancedPair, variantForm } from '../../features/tooltip/variants';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import type { Change } from '../api';
import { isGlobalKey } from '../draftKeys';
import type { Drafts } from '../draftStorage';
import { reviewSaveChanges } from './state';

/** The editor that owns the text of a derived enhanced record. Real aliases have their own recovery. */
export function combinedDraftBase(hash: number, data: EditorData | null): number | undefined {
  if (!data || resolveAlias(hash, data.aliases) !== hash) return;
  const base = canonicalHash(hash, data);
  if (
    base !== hash &&
    isEnhancedPair(base, hash, data) &&
    variantForm(base, hash, data) === 'derived'
  )
    return base;
}

export const recoveryOnlySaveMessage =
  'An enhanced draft now belongs to a combined tooltip. Close this review and open Local drafts to recover it.';

export function hasRecoveryOnlyDraft(
  changes: readonly { hash: number }[],
  submitted: Drafts,
  data: EditorData | null,
): boolean {
  return changes.some(({ hash }) => submitted[hash] && combinedDraftBase(hash, data) !== undefined);
}

/** The change a draft sends: nothing saved yet means no base, for a tooltip and a global alike. */
export function draftChange(
  key: string,
  { base, next, translationRevisions }: Drafts[string],
  data: EditorData,
): Change {
  if (isGlobalKey(key))
    return { hash: next.hash, global: key, base: base.custom ? base : null, next };
  return {
    hash: next.hash,
    base: data.bundle.tooltips[next.hash] ? base : null,
    next,
    ...(translationRevisions && { translationRevisions }),
  };
}

export function saveableDraftCount(drafts: Drafts, data: EditorData | null): number {
  return Object.values(drafts).filter(
    ({ next }) => combinedDraftBase(next.hash, data) === undefined,
  ).length;
}

/** Opens the "Review save" dialog for the current local drafts (shared by the dock and Compendium). */
export function openDraftSaveReview(): void {
  const data = useDataStore.getState().data;
  if (!data) return;
  const submitted = Object.fromEntries(
    Object.entries(useDraftStore.getState().drafts).filter(
      ([, draft]) => combinedDraftBase(draft.next.hash, data) === undefined,
    ),
  );
  if (!Object.keys(submitted).length) return;
  reviewSaveChanges(
    Object.entries(submitted).map(([key, draft]) => draftChange(key, draft, data)),
    submitted,
  );
}
