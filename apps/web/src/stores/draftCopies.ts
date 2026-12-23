import { fillCopies } from '../services/compendiumCopies';
import { pendingDraft, type Drafts } from '../services/draftStorage';
import { isPendingLink } from '../services/pendingCopy';
import { copiesReady, useDataStore } from './data';

interface PendingStore {
  getState(): { hydrated: boolean; drafts: Drafts; retry(): void };
  setState(partial: { drafts: Drafts }): void;
  subscribe(listener: () => void): () => void;
}

/**
 * Gives drafts made, or read from storage, before the Compendium copies loaded their real copy,
 * and stores them whole. The copy may no longer be in the data, because somebody saved a newer one.
 * A link nobody edited here (both sides name the same copy) then becomes the saved one. An edited
 * one (Restore from History, Unlink) must not pass for a change made to that newer link: its base
 * link is left out, and the save keeps the stored link or reports a conflict. When the saved
 * tooltip has no link any more, a restored one is left out too: it would undo that Unlink.
 */
export function fillDraftCopies(store: PendingStore): () => void {
  // Most drafts share their link with the loaded data, which is filled first, so a draft that was
  // pending is remembered: it still has to be stored whole.
  const waiting = new Set<string>();
  const fill = () => {
    const { hydrated, drafts, retry } = store.getState();
    for (const [key, draft] of Object.entries(drafts)) if (pendingDraft(draft)) waiting.add(key);
    const state = useDataStore.getState();
    if (!hydrated || !copiesReady(state)) return;
    const keys = [...waiting].filter((key) => drafts[key]);
    waiting.clear();
    if (!keys.length) return;
    for (const { base, next } of keys.map((key) => drafts[key]!)) {
      if (fillCopies([base, next])) continue;
      const [was, now] = [base.compendium, next.compendium];
      const unedited =
        isPendingLink(was) &&
        isPendingLink(now) &&
        was.snapshot.pendingCopy === now.snapshot.pendingCopy;
      const saved = state.data!.bundle.tooltips[base.hash];
      if (isPendingLink(was)) {
        base.compendium = unedited ? saved?.compendium : undefined;
        if (saved && !saved.compendium) next.compendium = undefined;
      }
      if (isPendingLink(now)) next.compendium = base.compendium;
    }
    store.setState({ drafts: { ...drafts } });
    retry();
  };
  const stops = [useDataStore.subscribe(fill), store.subscribe(fill)];
  fill();
  return () => stops.forEach((stop) => stop());
}
