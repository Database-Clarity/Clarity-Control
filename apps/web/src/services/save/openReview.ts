import { resolveAlias } from '@clarity/core';
import { openConflicts } from '../../features/conflicts/summary';
import { canonicalHash } from '../../features/navigation/catalog';
import { isEnhancedPair, variantForm } from '../../features/tooltip/variants';
import { useAuthStore } from '../../stores/auth';
import { rowCounts, useConflictStore } from '../../stores/conflicts';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import type { Change } from '../api';
import { changeKey, isGlobalKey } from '../draftKeys';
import { pendingDraft, type Drafts } from '../draftStorage';
import { useSaveNotice } from './notice';
import {
  currentOpener,
  openWithCopies,
  reviewSaveChanges,
  useSaveState,
  type SaveReview,
} from './state';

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
function draftChange(
  key: string,
  { base, next, translationRevisions }: Drafts[string],
  data: EditorData,
): Change {
  if (isGlobalKey(key))
    return {
      hash: next.hash,
      global: key,
      base: base.custom ? base : null,
      next,
      ...(translationRevisions && { translationRevisions }),
    };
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

/** Why the Save button is off now, for a Save that waited: its conditions can change meanwhile. */
function saveBlocked(): string | undefined {
  if (!useAuthStore.getState().user?.role) return 'This account cannot save.';
  const { drafts, external } = useDraftStore.getState();
  if (external)
    return 'You changed the same tooltip here and in another tab. Choose Reload or Keep mine, then save again.';
  const { data } = useDataStore.getState();
  const open = openConflicts(drafts, rowCounts(useConflictStore.getState().sessions));
  if (open.some(({ hash }) => combinedDraftBase(hash, data) === undefined))
    return 'Resolve the open conflicts, then save again.';
}

function resumeDraftSaveReview(review: SaveReview, data: EditorData): void {
  const drafts = useDraftStore.getState().drafts;
  const submitted: Drafts = {};
  const changes = review.changes.flatMap((change) => {
    const key = changeKey(change);
    if (!review.submitted[key]) return [change];
    const draft = drafts[key];
    if (!draft || combinedDraftBase(change.hash, data) !== undefined) return [];
    submitted[key] = draft;
    return [draftChange(String(key), draft, data)];
  });
  if (changes.length)
    useSaveState.setState({
      review: { changes, submitted },
      visitingTooltip: false,
      locked: true,
      ...currentOpener(),
    });
  else useSaveState.getState().close();
}

/** Opens or resumes the local draft review from the Drafts popover or Compendium. */
export function openDraftSaveReview(): void {
  const data = useDataStore.getState().data;
  if (!data) return;
  const { inFlight, locked, visitingTooltip, review } = useSaveState.getState();
  if (inFlight) return;
  if (visitingTooltip && review) return resumeDraftSaveReview(review, data);
  if (locked) return;
  const submitted = Object.fromEntries(
    Object.entries(useDraftStore.getState().drafts).filter(
      ([, draft]) => combinedDraftBase(draft.next.hash, data) === undefined,
    ),
  );
  if (!Object.keys(submitted).length) return;
  // Waits, then reviews the drafts as they are by then.
  if (Object.values(submitted).some(pendingDraft))
    return openWithCopies(() => {
      const blocked = saveBlocked();
      if (blocked) useSaveNotice.getState().show(`Nothing was saved. ${blocked}`);
      else openDraftSaveReview();
    });
  reviewSaveChanges(
    Object.entries(submitted).map(([key, draft]) => draftChange(key, draft, data)),
    submitted,
  );
}
