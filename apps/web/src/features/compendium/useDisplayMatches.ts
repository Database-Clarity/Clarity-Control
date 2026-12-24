import { startTransition, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { CompendiumData } from '@clarity/core';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { isGlobalKey } from '../../services/draftKeys';
import type { Drafts } from '../../services/draftStorage';
import { apiUrl } from '../../services/api';
import {
  compendiumDatasetScope,
  compendiumGuidanceScope,
  pendingCompendiumWorker,
} from '../../services/compendium';
import { guidanceResponseSchema, type GuidanceDocument } from './guidanceSchema';
import { matchingSession, prewarmMatchingSession } from './matchingSession';
import type { PriorityReview } from './matchingSessionPlanning';
import type { displayMatches } from './displayMatches';
import { storedInputs, type StoredInputs } from './storedInputs';
import type { Tooltip } from '@clarity/core';

type Value = ReturnType<typeof displayMatches>;
type Remembered = {
  evidence: string;
  userId?: string | number;
  inputs: StoredInputs;
  value: Value;
};
const memory = new WeakMap<EditorData, WeakMap<CompendiumData, Remembered>>();
function remember(editor: EditorData, source: CompendiumData, entry: Remembered) {
  let sources = memory.get(editor);
  if (!sources) memory.set(editor, (sources = new WeakMap()));
  sources.set(source, entry);
}

const evidenceByDrafts = new WeakMap<EditorData, WeakMap<Drafts, string>>();
const evidenceByEntry = new WeakMap<EditorData, WeakMap<Drafts[string], string>>();
/** What the matching takes from the drafts, as one text: a text edit does not change it. */
export function draftEvidence(editor: EditorData | null, drafts: Drafts) {
  if (!editor) return '[]';
  let byDrafts = evidenceByDrafts.get(editor);
  if (!byDrafts) evidenceByDrafts.set(editor, (byDrafts = new WeakMap()));
  let byEntry = evidenceByEntry.get(editor);
  if (!byEntry) evidenceByEntry.set(editor, (byEntry = new WeakMap()));
  const existing = byDrafts.get(drafts);
  if (existing !== undefined) return existing;
  const parts: string[] = [];
  for (const [hash, draft] of Object.entries(drafts)) {
    if (isGlobalKey(hash)) continue;
    if (!(draft.base.compendium || draft.next.compendium || draft.base.custom || draft.next.custom))
      continue;
    let part = byEntry.get(draft);
    if (part === undefined) {
      // Only link/classification metadata affects matching. In particular, never serialize
      // all saved translations/snapshots from every unchanged draft on each keystroke.
      const project = (value: typeof draft.base) => ({
        hash: value.hash,
        text: {},
        associated: [],
        compendium: value.compendium,
        custom: value.custom,
      });
      const current = editor.bundle.tooltips[hash];
      // A first text edit of a saved custom/linked tooltip adds a draft, but
      // changes no matching inputs. Compare both ends with the current editor
      // revision: a refreshed baseline may have a different saved link.
      const metadata = JSON.stringify([current?.compendium, current?.custom]);
      part =
        metadata === JSON.stringify([draft.base.compendium, draft.base.custom]) &&
        metadata === JSON.stringify([draft.next.compendium, draft.next.custom])
          ? ''
          : JSON.stringify([hash, { base: project(draft.base), next: project(draft.next) }]);
      byEntry.set(draft, part);
    }
    if (part) parts.push(part);
  }
  const value = `[${parts.join(',')}]`;
  byDrafts.set(drafts, value);
  return value;
}

/** The evidence of the current drafts. Its reader is drawn again only when that changes. */
export function useDraftEvidence(editor: EditorData | null) {
  // Drafts made before the copies loaded are matching evidence only once they hold theirs.
  const copiesReady = useDataStore((state) => state.copies === 'ready');
  return useDraftStore(({ drafts }) => (copiesReady ? draftEvidence(editor, drafts) : '[]'));
}

export function useDisplayMatches(
  editor: EditorData | null,
  source: CompendiumData | null,
  /** From `useDraftEvidence`. */
  evidence: string,
  userId?: string | number,
  priorityHash?: number,
  /** The Compendium tab's current entry: its review is asked for ahead of the catalog. */
  reviewHash?: number,
) {
  const typingUntil = useRef(0);
  useEffect(() => {
    const input = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.cm-content'))
        typingUntil.current = performance.now() + 300;
    };
    document.addEventListener('beforeinput', input, true);
    document.addEventListener('input', input, true);
    return () => {
      document.removeEventListener('beforeinput', input, true);
      document.removeEventListener('input', input, true);
    };
  }, []);
  const copiesReady = useDataStore((state) => state.copies === 'ready');
  const matchingDrafts = useMemo(
    () => Object.fromEntries(JSON.parse(evidence)) as Drafts,
    [evidence],
  );
  const scope = compendiumGuidanceScope;
  const inputsStore = useMemo(
    () => storedInputs(scope, apiUrl ?? 'read-only', userId, compendiumDatasetScope),
    [scope, userId],
  );
  const inputs = useSyncExternalStore(
    inputsStore.subscribe,
    inputsStore.getSnapshot,
    inputsStore.getSnapshot,
  );
  const remembered = editor && source ? memory.get(editor)?.get(source) : undefined;
  const cacheValid =
    remembered?.evidence === evidence &&
    remembered.userId === userId &&
    remembered.inputs.key === inputs.key;
  const [revision, refresh] = useState(0);
  const [earlyMatches, setEarlyMatches] = useState<{
    editor: EditorData;
    source: CompendiumData;
    evidence: string;
    userId: typeof userId;
    inputs: StoredInputs;
    revision: number;
    matches: Value['matches'];
    local?: GuidanceDocument;
    priorityHash?: number;
  }>();
  const [review, setReview] = useState<{
    editor: EditorData;
    source: CompendiumData;
    evidence: string;
    userId: typeof userId;
    inputs: StoredInputs;
    revision: number;
    value: PriorityReview;
    local?: GuidanceDocument;
  }>();
  const [result, setResult] = useState<{
    editor: EditorData;
    source: CompendiumData;
    evidence: string;
    userId: typeof userId;
    inputs: StoredInputs;
    revision: number;
    value?: ReturnType<typeof displayMatches>;
    local?: GuidanceDocument;
    error?: string;
  }>();
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    // Dev disk guidance may be changed by an external tool. Production browser inputs
    // use the shared content store and never reparse/rematch unchanged focus events.
    const invalidate = () => refresh((value) => value + 1);
    window.addEventListener('focus', invalidate);
    return () => {
      window.removeEventListener('focus', invalidate);
    };
  }, []);
  useEffect(() => {
    if (!editor || !copiesReady) return;
    const bridge = !source ? pendingCompendiumWorker() : undefined;
    if (!source && (!bridge || priorityHash === undefined)) return;
    const previous = source ? memory.get(editor)?.get(source) : undefined;
    if (
      !import.meta.env.DEV &&
      previous?.evidence === evidence &&
      previous.userId === userId &&
      previous.inputs.key === inputs.key
    )
      return;
    let cancelled = false;
    let idlePublication: number | undefined;
    let quietPublication: ReturnType<typeof setTimeout> | undefined;
    const publishWhenQuiet = (update: () => void) => {
      if (cancelled) return;
      if (idlePublication !== undefined) cancelIdleCallback(idlePublication);
      if (quietPublication !== undefined) clearTimeout(quietPublication);
      const commit = () => {
        idlePublication = undefined;
        if (cancelled) return;
        const remaining = typingUntil.current - performance.now();
        const pending = (
          navigator as Navigator & { scheduling?: { isInputPending(): boolean } }
        ).scheduling?.isInputPending();
        if (remaining > 0 || pending) {
          quietPublication = setTimeout(schedule, Math.max(16, remaining));
          return;
        }
        startTransition(update);
      };
      const schedule = () => {
        quietPublication = undefined;
        if (cancelled) return;
        const remaining = typingUntil.current - performance.now();
        // Publishing ready matches also triggers text layout. Keep that work
        // after a pause in real editor input, uniformly for every tooltip.
        if (remaining > 0) quietPublication = setTimeout(schedule, remaining);
        else if (typeof requestIdleCallback === 'function')
          idlePublication = requestIdleCallback(commit, { timeout: 50 });
        else commit();
      };
      schedule();
    };
    void (async () => {
      if (inputs.error) throw new Error(inputs.error);
      const cached = inputs.cached;
      let local = inputs.local;
      if (import.meta.env.DEV) {
        const response = await fetch(
          new URL(`${import.meta.env.BASE_URL}__review-guidance`, window.location.href),
        );
        if (!response.ok) throw new Error('Cannot load local Compendium guidance.');
        const disk = guidanceResponseSchema.parse(await response.json());
        if (cached?.pending && cached.revision !== disk.revision)
          throw new Error('Local Compendium guidance conflicts with disk.');
        local = cached?.pending ? local : (disk.document ?? local);
      }
      const session = source
        ? matchingSession(editor, source)
        : bridge && prewarmMatchingSession(editor, bridge);
      if (!session) return;
      const input = { drafts: matchingDrafts, progress: inputs.progress, local, scope };
      // Queue intent while the source is still hydrating on the main thread.
      // The retained worker already owns the complete source and editor inputs.
      if (!source) {
        if (priorityHash !== undefined)
          void session.prioritize(input, priorityHash).catch(() => undefined);
        return;
      }
      const publish = (matches: Value['matches']) =>
        publishWhenQuiet(() =>
          setEarlyMatches({
            editor,
            source,
            evidence,
            userId,
            inputs,
            revision,
            matches,
            local,
            priorityHash,
          }),
        );
      // Published at once: the tab paints its current entry while the catalog completes.
      if (reviewHash !== undefined)
        void session
          .prioritizeReview(input, reviewHash)
          .then((value) => {
            if (!cancelled)
              setReview({ editor, source, evidence, userId, inputs, revision, value, local });
          })
          .catch(() => {
            // The full request owns errors; superseded priority requests are expected.
          });
      if (priorityHash !== undefined)
        void session
          .prioritize(input, priorityHash)
          .then(publish)
          .catch(() => {
            // The full request owns errors; superseded priority requests are expected.
          });
      const value = await session.display(input, publish);
      publishWhenQuiet(() => {
        remember(editor, source, { evidence, userId, inputs, value });
        setResult({ editor, source, evidence, userId, inputs, revision, value, local });
      });
    })().catch((error: unknown) => {
      if (!cancelled && source)
        setResult({
          editor,
          source,
          evidence,
          userId,
          inputs,
          revision,
          error: `Cannot match Compendium: ${error instanceof Error ? error.message : String(error)}`,
        });
    });
    return () => {
      cancelled = true;
      if (idlePublication !== undefined) cancelIdleCallback(idlePublication);
      if (quietPublication !== undefined) clearTimeout(quietPublication);
    };
  }, [
    editor,
    copiesReady,
    source,
    matchingDrafts,
    evidence,
    userId,
    revision,
    inputs,
    scope,
    priorityHash,
    reviewHash,
  ]);
  const current =
    result?.editor === editor &&
    result?.source === source &&
    result?.evidence === evidence &&
    result?.userId === userId &&
    result.inputs === inputs &&
    result.revision === revision
      ? result
      : undefined;
  const value = current?.error
    ? undefined
    : (current?.value ?? (!import.meta.env.DEV && cacheValid ? remembered?.value : undefined));
  // Factual review evidence remains usable while local decisions or link edits recompute.
  // The review projection separately validates changed local links against the same source.
  // The authoritative matches/decisions above are withheld until the new inputs validate.
  const reviewPrepared =
    value ??
    (result?.editor === editor && result.source === source && result.userId === userId
      ? result.value
      : remembered?.userId === userId
        ? remembered?.value
        : undefined);
  const partial =
    !current?.error &&
    earlyMatches?.editor === editor &&
    earlyMatches.source === source &&
    earlyMatches.evidence === evidence &&
    earlyMatches.userId === userId &&
    earlyMatches.inputs === inputs &&
    earlyMatches.revision === revision &&
    earlyMatches.priorityHash === priorityHash
      ? earlyMatches
      : undefined;
  const currentReview =
    review?.editor === editor &&
    review.source === source &&
    review.evidence === evidence &&
    review.userId === userId &&
    review.inputs === inputs &&
    review.revision === revision &&
    review.value.hash === reviewHash
      ? review.value
      : undefined;
  return {
    prepared: value,
    review: currentReview,
    reviewPrepared,
    matches: value?.matches ?? partial?.matches,
    decisions: value?.decisions,
    loading: !!editor && !!source && !current && !value && (priorityHash === undefined || !partial),
    error: current?.error,
    local: current?.local ?? partial?.local ?? (currentReview && review?.local) ?? inputs.local,
    blocksRetainedApproval: (tooltip: Tooltip) => {
      const kind = inputs.progress.decisions[tooltip.hash]?.kind;
      return (
        !!inputs.error ||
        !!current?.error ||
        (import.meta.env.DEV && !partial && !current?.value) ||
        kind === 'skipped' ||
        kind === 'no-equivalent'
      );
    },
  };
}
