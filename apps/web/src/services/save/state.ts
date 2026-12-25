import { create } from 'zustand';
import type { Change } from '../api';
import type { DraftKey } from '../draftKeys';
import { pendingDraft, type Drafts } from '../draftStorage';
import { errorMessage } from '../http';
import { copiesReady, useDataStore, whenCopiesReady } from '../../stores/data';
import { useSaveNotice } from './notice';

export interface SaveReview {
  changes: Change[];
  submitted: Drafts;
}

export interface SaveProgress {
  phase: 'idle' | 'saving' | 'staging' | 'landing' | 'waiting' | 'failed';
  done: number;
  total: number;
  failed: string | null;
  /** The server has the whole save and a note of it: the page may close. */
  safe?: boolean;
  /** Rows confirmed saved so far in this review (the Save popover ticks them). */
  confirmed?: readonly DraftKey[];
  /** While `waiting`: when the hourly limit lets this save continue by itself. */
  retryAt?: number;
}

const idleProgress: SaveProgress = { phase: 'idle', done: 0, total: 0, failed: null };
export const saveInProgressMessage = 'Saving changes. You can edit again when the save finishes.';

export const useSaveState = create<{
  locked: boolean;
  inFlight: boolean;
  review: SaveReview | null;
  visitingTooltip: boolean;
  progress: SaveProgress;
  /** The control that opened the review: the Save popover opens next to it. */
  opener: HTMLElement | null;
  /** Where the opener was: a pane may replace its buttons while a review is open. */
  openerRect: Pick<DOMRect, 'top' | 'left' | 'width' | 'height'> | null;
  close(): void;
}>((set) => ({
  locked: false,
  inFlight: false,
  review: null,
  opener: null,
  openerRect: null,
  visitingTooltip: false,
  progress: idleProgress,
  close: () =>
    set({
      locked: false,
      inFlight: false,
      review: null,
      opener: null,
      openerRect: null,
      visitingTooltip: false,
      progress: idleProgress,
    }),
}));

export const useSaveProgress = () => useSaveState((state) => state.progress);

export function visitSaveTooltip(): void {
  // Keep the review lock while the editor is available for fixing its selected drafts.
  useSaveState.setState({ visitingTooltip: true });
}

// The control last pressed or focused: whichever button opens a review (Drafts, a Compendium Save,
// Drift's Mark reviewed) without each caller passing itself (owner: popovers open beside their
// opener, PRODUCT "Popover placement").
let pressed: HTMLElement | null = null;
if (typeof document !== 'undefined')
  document.addEventListener(
    'pointerdown',
    (event) => {
      pressed =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('button, a, [role="button"]')
          : null;
    },
    true,
  );
export function currentOpener() {
  if (typeof document === 'undefined') return { opener: null, openerRect: null };
  const active = document.activeElement;
  const opener =
    active instanceof HTMLElement && active.matches('button, a, [role="button"]')
      ? active
      : pressed?.isConnected
        ? pressed
        : null;
  const rect = opener?.getBoundingClientRect();
  return {
    opener,
    openerRect: rect && { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
  };
}

let waiting = 0;
const waitingNotice =
  'Loading the saved Compendium copies. The save review opens when they are here.';
/** Forgets a Save that still waits for the copies: it belongs to the account that pressed it. */
export function cancelWaitingSave(): void {
  waiting++;
  const { notice, dismiss } = useSaveNotice.getState();
  if (notice === waitingNotice) dismiss();
}
/** Runs `open` once the Compendium copies are here; a later press replaces an earlier one. */
export function openWithCopies(open: () => void): void {
  const turn = ++waiting;
  const { show, dismiss } = useSaveNotice.getState();
  if (copiesReady(useDataStore.getState()))
    // Every draft has its copy by now (draftCopies.ts), so waiting again could never end.
    return show('Nothing was saved. A saved Compendium copy is missing. Reload the page.');
  show(waitingNotice);
  whenCopiesReady()
    .then(() => {
      if (turn !== waiting) return;
      dismiss();
      if (!useSaveState.getState().locked) open();
    })
    .catch((error: unknown) => {
      if (turn === waiting)
        show(
          `Nothing was saved. ${errorMessage(error)}. Your drafts are kept. Save again to retry.`,
        );
    });
}

export function reviewSaveChanges(changes: Change[], submitted: Drafts = {}): void {
  if (useSaveState.getState().locked) throw new Error('Finish the open save review first.');
  if (!changes.length) throw new Error('There are no changes to save.');
  if (changes.some(({ base, next }) => pendingDraft({ base: base ?? next, next })))
    return openWithCopies(() => reviewSaveChanges(changes, submitted));
  useSaveState.setState({
    locked: true,
    ...currentOpener(),
    review: { changes, submitted },
    visitingTooltip: false,
    progress: idleProgress,
  });
}
