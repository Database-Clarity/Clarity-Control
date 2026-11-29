import { resolveAlias } from '@clarity/core';
import { canonicalHash } from '../../features/navigation/catalog';
import { isEnhancedPair, variantForm } from '../../features/tooltip/variants';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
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
    Object.values(submitted).map(({ base, next, translationRevisions }) => ({
      hash: next.hash,
      base: data.bundle.tooltips[next.hash] ? base : null,
      next,
      ...(translationRevisions && { translationRevisions }),
    })),
    submitted,
  );
}
