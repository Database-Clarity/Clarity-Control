import {
  globalDocument,
  languages,
  merge3,
  rewriteTooltipGlobals,
  stableStringify,
  type GlobalRecord,
  type GlobalRename,
  type Tooltip,
} from '@clarity/core';
import type { TranslationRevisions } from '../../../../../packages/core/src/translationRevision';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { rememberSaved, rememberSavedGlobal } from '../../stores/savedOverlay';
import {
  retainedCompendiumReview,
  retainedRevisions,
  sameDraftContent,
  type Drafts,
} from '../draftStorage';
import { withSavedGlobals } from '../globalDrafts';

/** The part of a draft store (Current or batch) that save reconciliation touches. */
export interface ReconciledStore {
  getState(): {
    hydrated: boolean;
    drafts: Drafts;
    ownsKey(key: string, hash: number): boolean;
    retry(): void;
  };
  setState(partial: { drafts: Drafts }): void;
}

export function replaceDraft(
  base: Tooltip,
  next: Tooltip,
  resetBase = false,
  revisions?: TranslationRevisions,
): void {
  replaceDraftAt(useDraftStore, String(base.hash), base, next, resetBase, revisions);
}

/** `replaceDraft` for any draft store and key (batch drafts: services/scheduled/batchDrafts.ts). */
export function replaceDraftAt(
  store: ReconciledStore,
  key: string,
  base: Tooltip,
  next: Tooltip,
  resetBase = false,
  revisions?: TranslationRevisions,
): void {
  if (base.hash !== next.hash) throw new Error('Cannot replace a draft with a different tooltip.');
  const state = store.getState();
  if (!state.hydrated) throw new Error('Draft recovery must finish before editing.');
  if (!state.ownsKey(key, base.hash))
    throw new Error(`Draft key ${key} does not belong to tooltip ${base.hash}.`);
  const previous = state.drafts[key];
  const original = resetBase ? base : (previous?.base ?? base);
  const translationRevisions = retainedRevisions(
    revisions ?? retainedRevisions(previous?.translationRevisions, previous?.next ?? base, next),
    original,
    next,
  );
  if (translationRevisions) {
    const text = { ...next.text };
    for (const lang of Object.keys(translationRevisions) as (keyof TranslationRevisions)[])
      text[lang] = original.text[lang];
    next = { ...next, text };
  }
  const drafts: Drafts = {
    ...state.drafts,
    [key]: {
      base: original,
      next,
      changedAt: new Date().toISOString(),
      ...(translationRevisions && { translationRevisions }),
      ...retainedCompendiumReview(previous, original, next, resetBase),
    },
  };
  if (!translationRevisions && stableStringify(original) === stableStringify(next))
    delete drafts[key];
  store.setState({ drafts });
  state.retry();
}

/**
 * The drafts after a save of `submitted` came back: a submitted draft nobody changed meanwhile is
 * dropped; one edited during the save is rebased on the saved version (merge3, kept as is when
 * that conflicts). Its edits are what differs from the sent version, or from its own base when a
 * merge with another tab moved that meanwhile: the draft never held what else was sent. Only
 * submitted keys are touched. `saved(key)` is the version the server stored for that key;
 * `gone(key)` says the save deleted it. A key with neither throws before anything changes, so the
 * drafts are retained.
 */
export function reconcileSaved(
  drafts: Drafts,
  submitted: Drafts,
  saved: (key: string) => Tooltip | undefined,
  gone: (key: string) => boolean = () => false,
): Drafts {
  const out = { ...drafts };
  for (const [key, draft] of Object.entries(submitted)) {
    const current = out[key];
    const head = saved(key);
    if (!head && !gone(key)) throw new Error(`Save response omitted ${key}; drafts were retained.`);
    if (!current) continue;
    if (sameDraftContent(current, draft)) delete out[key];
    else if (head) {
      const moved = stableStringify(current.base) !== stableStringify(draft.base);
      const merged = merge3(moved ? current.base : draft.next, head, current.next);
      if (merged.ok) {
        const revised = { ...current.translationRevisions };
        for (const lang of languages) {
          if (lang === 'en') continue;
          const proof = revised[lang];
          if (
            proof &&
            stableStringify(proof) === stableStringify(draft.translationRevisions?.[lang] ?? null)
          )
            delete revised[lang];
        }
        const translationRevisions = retainedRevisions(revised, current.base, merged.merged);
        if (
          current.translationRevisions &&
          !translationRevisions &&
          stableStringify(head) === stableStringify(merged.merged)
        )
          delete out[key];
        else {
          out[key] = { ...current, base: head, next: merged.merged, translationRevisions };
          if (current.compendiumReviewAt && !retainedCompendiumReview(current, head, merged.merged))
            delete out[key].compendiumReviewAt;
        }
      }
    }
  }
  return out;
}

/** The renames a save of `submitted` made, from the names its drafts started from. */
export function savedRenames(submitted: Drafts, globals: readonly GlobalRecord[]): GlobalRename[] {
  return globals.flatMap((entry) => {
    const from = submitted[entry.id]?.base.custom?.name;
    return from && !entry.tombstone && from !== entry.name
      ? [{ kind: entry.kind, from, to: entry.name }]
      : [];
  });
}

/** The drafts under the new names, as the save rewrote them in every saved text. */
export function renameDrafts(drafts: Drafts, renames: readonly GlobalRename[]): Drafts {
  if (!renames.length) return drafts;
  return Object.fromEntries(
    Object.entries(drafts).map(([key, draft]) => {
      const base = rewriteTooltipGlobals(draft.base, renames);
      const next = rewriteTooltipGlobals(draft.next, renames);
      return [key, base === draft.base && next === draft.next ? draft : { ...draft, base, next }];
    }),
  );
}

export function acceptSaved(
  submitted: Drafts,
  tooltips: Tooltip[],
  commit?: string,
  deleted: number[] = [],
  savedAt?: number,
  globals: readonly GlobalRecord[] = [],
): void {
  const state = useDraftStore.getState();
  const saved = new Map(tooltips.map((tooltip) => [tooltip.hash, tooltip]));
  const entries = new Map(globals.map((entry) => [entry.id, entry]));
  // Renamed first: a draft edited meanwhile then differs from the saved text only by that edit.
  const renames = savedRenames(submitted, globals);
  const drafts = reconcileSaved(
    renameDrafts(state.drafts, renames),
    renameDrafts(submitted, renames),
    (key) => {
      const entry = entries.get(key);
      if (entry) return entry.tombstone ? undefined : globalDocument(entry);
      return saved.get(Number(key));
    },
    (key) => !!entries.get(key)?.tombstone || deleted.includes(Number(key)),
  );
  rememberSaved([...saved.values()], deleted, Date.now(), savedAt, commit);
  for (const entry of globals) rememberSavedGlobal(entry, commit);
  useDataStore.setState(({ data }) => {
    if (!data) throw new Error('Editor data disappeared during save.');
    const tooltips = { ...data.bundle.tooltips, ...Object.fromEntries(saved) };
    for (const hash of deleted) delete tooltips[hash];
    return {
      data: {
        ...data,
        tooltipSnapshot: data.tooltipSnapshot ?? data.bundle,
        bundle: withSavedGlobals(
          {
            ...data.bundle,
            sourceCommit: commit ?? data.bundle.sourceCommit,
            tooltips,
          },
          globals,
        ),
      },
    };
  });
  useDraftStore.setState({ drafts });
  state.retry();
}
