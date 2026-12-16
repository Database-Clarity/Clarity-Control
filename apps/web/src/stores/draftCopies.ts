import { fillCopies } from '../services/compendiumCopies';
import { pendingDraft, type Drafts } from '../services/draftStorage';
import { useDataStore } from './data';

interface PendingStore {
  getState(): { hydrated: boolean; drafts: Drafts; retry(): void };
  setState(partial: { drafts: Drafts }): void;
  subscribe(listener: () => void): () => void;
}

/**
 * Gives drafts made, or read from storage, before the Compendium copies loaded their real copy,
 * and stores them whole. Such a link was never edited here, so when its copy is no longer in the
 * data (somebody saved a newer one) the draft takes the saved link instead.
 */
export function fillDraftCopies(store: PendingStore): () => void {
  // Most drafts share their link with the loaded data, which is filled first, so a draft that was
  // pending is remembered: it still has to be stored whole.
  const waiting = new Set<string>();
  const fill = () => {
    const { hydrated, drafts, retry } = store.getState();
    for (const [key, draft] of Object.entries(drafts)) if (pendingDraft(draft)) waiting.add(key);
    const { status, copies, data } = useDataStore.getState();
    if (!hydrated || status !== 'ready' || copies !== 'ready' || !data) return;
    const keys = [...waiting].filter((key) => drafts[key]);
    waiting.clear();
    if (!keys.length) return;
    for (const { base, next } of keys.map((key) => drafts[key]!))
      for (const side of [base, next])
        if (!fillCopies([side])) side.compendium = data.bundle.tooltips[side.hash]?.compendium;
    store.setState({ drafts: { ...drafts } });
    retry();
  };
  const stops = [useDataStore.subscribe(fill), store.subscribe(fill)];
  fill();
  return () => stops.forEach((stop) => stop());
}
