import { resolveAlias } from '@clarity/core';
import { canonicalHash } from '../../features/navigation/catalog';
import { isEnhancedPair, variantForm } from '../../features/tooltip/variants';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { pendingDraft, type Drafts } from '../draftStorage';
import { openWithCopies, reviewSaveChanges } from './state';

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
  // Waits, then reviews the drafts as they are by then.
  if (Object.values(submitted).some(pendingDraft)) return openWithCopies(openDraftSaveReview);
  reviewSaveChanges(
    Object.values(submitted).map(({ base, next, translationRevisions }) => ({
      hash: next.hash,
      base: data.bundle.tooltips[next.hash] ? base : null,
      next,
      ...(translationRevisions && { translationRevisions }),
    })),
    submitted,
  );
}
