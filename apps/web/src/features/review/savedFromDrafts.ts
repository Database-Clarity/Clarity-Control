import type { Tooltip } from '@clarity/core';
import { create } from 'zustand';
import { useAuthStore } from '../../stores/auth';
import { useDraftStore } from '../../stores/drafts';
import type { PendingTooltip } from './model';

/**
 * The texts accepted in Drafts, per tooltip: Saved offers to include exactly the ones that were
 * saved, and the save menu does not ask to read them again. Kept in this tab for this account,
 * also over a reload.
 */
const key = 'clarity-review-accepted:v2';
export interface AcceptedDraft {
  text: string;
  /** Only while the accepted edit is unsaved: what it was accepted over, and its associations. */
  unsaved?: { before: string; associated: Tooltip['associated'] };
}
type Accepted = Readonly<Record<string, AcceptedDraft>>;

function read(account: string): Accepted {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (stored?.account === account && typeof stored.texts === 'object') return stored.texts;
  } catch {
    // Unreadable or blocked storage: Saved then only lists them.
  }
  return {};
}

const accountId = () => String(useAuthStore.getState().user?.id ?? 'anonymous');
const useAccepted = create<{ account?: string; texts: Accepted }>(() => ({ texts: {} }));
function accepted(): Accepted {
  const account = accountId();
  if (useAccepted.getState().account !== account)
    useAccepted.setState({ account, texts: read(account) });
  return useAccepted.getState().texts;
}

/** Remembers accepted texts; `undefined` forgets one that was taken back. */
export function rememberAccepted(
  texts: Iterable<readonly [hash: number, draft?: AcceptedDraft]>,
): void {
  const next = { ...accepted() };
  for (const [hash, draft] of texts)
    if (draft === undefined) delete next[hash];
    else next[hash] = draft;
  const account = accountId();
  useAccepted.setState({ account, texts: next });
  try {
    if (Object.keys(next).length)
      sessionStorage.setItem(key, JSON.stringify({ account, texts: next }));
    else sessionStorage.removeItem(key);
  } catch {
    // This tab still knows them until it is reloaded.
  }
}

/** The draft accepted for this tooltip, while the edit it became is not saved. */
export const acceptedDraft = (hash: number): AcceptedDraft | undefined => {
  const draft = accepted()[hash];
  return draft?.unsaved && draft;
};

/**
 * A later edit of a tooltip whose accepted one was saved or discarded is a new edit. It may have gone
 * while this tab was reloading, so the account's stored drafts count as soon as they are read.
 */
function forgetGone({ drafts, hydrated, owner }: DraftStore, before: DraftStore['drafts'] = {}) {
  const read = hydrated && (owner ?? 'anonymous') === accountId();
  const gone = Object.entries(accepted()).filter(
    ([hash, { unsaved }]) => unsaved && !drafts[hash] && (read || before[hash]),
  );
  if (gone.length) rememberAccepted(gone.map(([hash, { text }]) => [Number(hash), { text }]));
}
type DraftStore = ReturnType<typeof useDraftStore.getState>;
forgetGone(useDraftStore.getState());
useDraftStore.subscribe((state, before) => {
  if (
    state.drafts !== before.drafts ||
    state.hydrated !== before.hydrated ||
    state.owner !== before.owner
  )
    forgetGone(state, before.drafts);
});

/** The waiting changes whose saved English is the text accepted in Drafts. */
export function useSavedFromDrafts(entries: readonly PendingTooltip[]): readonly PendingTooltip[] {
  const account = useAuthStore((state) => state.user?.id);
  const texts = useAccepted((state) =>
    state.account === String(account ?? 'anonymous') ? state.texts : undefined,
  );
  const known = texts ?? accepted();
  return Object.keys(known).length
    ? entries.filter(
        ({ tooltip, part, lane }) =>
          !part &&
          !lane &&
          known[tooltip.hash]?.text &&
          known[tooltip.hash]?.text === tooltip.text.en?.text,
      )
    : [];
}
