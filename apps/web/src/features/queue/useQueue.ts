import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useCompendiumStore } from '../compendium/store';
import { useSharedDecisionSnapshot } from '../compendium/sharedDecisions';
import { useLostDecisions } from '../lost-text/decisions';
import { useAiHunks } from '../ai/hunkStore';
import { useRejectedDrafts } from '../ai/rejectedDrafts';
import { visitOf, type QueueItem, type QueueVisit, type WorkQueue } from './model';
import { keptKey, useKeptDrafts } from './keptDrafts';
import { listsUpdates, queueSources, type SourceContext } from './sources';
import { useWorkQueues } from './store';
import { useMarkedQueueBits } from '../marks/queue';
import { useReportsIndex } from '../reports/pane/indexStore';
import { useTooltipReports } from '../reports/pane/reportsCache';

/** The source's context for completion tests and rebuilds, or null before data loads. */
export function useSourceContext(): SourceContext | null {
  const data = useDataStore((state) => state.data);
  const user = useAuthStore((state) => state.user);
  const decisions = useLostDecisions(user);
  const rejectedDrafts = useRejectedDrafts();
  const compendium = useCompendiumStore((state) => state.data);
  const sharedCompendiumDecisions = useSharedDecisionSnapshot();
  return useMemo(
    () =>
      data
        ? { data, user, decisions, rejectedDrafts, compendium, sharedCompendiumDecisions }
        : null,
    [data, user, decisions, rejectedDrafts, compendium, sharedCompendiumDecisions],
  );
}

/**
 * Which of the queue's items are done, read live from the list's own completion test. Draft
 * changes run the test for every item (cheap lookups), but the caller renders again only when an
 * answer changes, so typing in the editor costs no render here.
 */
export function useQueueDone(queue: WorkQueue | undefined): (item: QueueItem) => boolean {
  const markBits = useMarkedQueueBits(queue);
  const context = useSourceContext();
  // Keyed on the frozen items, not the queue record: a step (new position) keeps the test and its
  // cached answers.
  const [batchRuntime, setBatchRuntime] = useState<typeof import('./batchQueue')>();
  const batchId =
    import.meta.env.VITE_SCHEDULED_ENABLED === '1' ? queue?.destination?.batchId : undefined;
  useEffect(() => {
    if (batchId) void import('./batchQueue').then(setBatchRuntime);
  }, [batchId]);
  const batchBits = useSyncExternalStore(batchRuntime?.subscribe ?? (() => () => {}), () =>
    batchId && queue && context && batchRuntime
      ? queue.items.map((item) => (batchRuntime.done(queue, context, item) ? '1' : '0')).join('')
      : '',
  );
  const source = queue?.source;
  const items = queue?.items;
  const origin = queue?.origin;
  // A Reports run is done by the reports themselves: decisions in the pane and the marker index
  // answer it, not drafts.
  const reportBodies = useTooltipReports((state) => (source === 'reports' ? state.entries : null));
  const reportIndex = useReportsIndex((state) => (source === 'reports' ? state.open : null));
  const test = useMemo(
    () =>
      source && source !== 'marks' && context
        ? queueSources[source].done(context, origin)
        : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the report stores are read by `done`
    [source, context, origin, reportBodies, reportIndex],
  );
  const bits = useDraftStore((state) =>
    test && items ? items.map((item) => (test(item, state.drafts) ? '1' : '0')).join('') : '',
  );
  const index = useMemo(() => new Map(items?.map((item, at) => [item.key, at]) ?? []), [items]);
  return useCallback(
    (item: QueueItem) => {
      const answers = queue?.source === 'marks' ? markBits : batchId ? batchBits : bits;
      return answers ? answers[index.get(item.key) ?? -1] === '1' : false;
    },
    [bits, batchBits, batchId, index, queue?.source, markBits],
  );
}

/**
 * Which items of a Drafts run hold their stored draft in the text, unsaved, with nothing left to
 * Keep or Reject. A correction counts only once it was decided (keptDrafts.ts). Renders again only
 * when an answer changes.
 */
export function useQueueKept(queue: WorkQueue): (item: QueueItem) => boolean {
  const undecided = useAiHunks((state) => state.counts);
  const decided = useKeptDrafts((state) => state.kept);
  const items = queue.source === 'drafts' ? queue.items : undefined;
  const updates = listsUpdates(queue);
  const kept = useDraftStore((state) =>
    (items ?? [])
      .filter(({ hash }) => {
        const draft = state.drafts[hash];
        return (
          draft &&
          draft.next.text.en?.text !== draft.base.text.en?.text &&
          !undecided[hash] &&
          (!updates || decided.has(keptKey(state.owner, hash)))
        );
      })
      .map((item) => item.key)
      .join('|'),
  );
  return useMemo(() => {
    const keys = new Set(kept.split('|'));
    return (item: QueueItem) => keys.has(item.key);
  }, [kept]);
}

export type WorkThrough =
  { mode: 'active'; queue: WorkQueue; visit: QueueVisit } | { mode: 'paused'; queue: WorkQueue };

/**
 * The work-through queue a route shows: active when the history entry names a queue this tab
 * holds; paused when the tab is working through a queue but this visit is an ordinary one (the
 * finder, a link, another workspace). `allowPaused` is false where a paused queue has no place.
 */
export function useWorkThrough(routeState: unknown, allowPaused = true): WorkThrough | null {
  const visit = visitOf(routeState);
  const visited = useWorkQueues((state) => (visit ? state.queues[visit.id] : undefined));
  const active = useWorkQueues((state) =>
    allowPaused && state.active ? state.queues[state.active] : undefined,
  );
  const canOpenParity = useAuthStore(
    (state) => !state.loading && state.user?.role !== 'translator',
  );
  if (visit && visited && (visited.source !== 'parity' || canOpenParity))
    return { mode: 'active', queue: visited, visit };
  if (active && !active.finished && (active.source !== 'parity' || canOpenParity))
    return { mode: 'paused', queue: active };
  return null;
}

/**
 * A list page that Leave came back to ends the queue it left (named in the history entry's state).
 * The queue ends only once the list is reached: a Leave the leave guard refuses, or one opened in
 * another tab, leaves it running. Back to the queue's entry works it again; Forward here leaves.
 */
export function useLeftQueue(enabled = true): void {
  const { key, state } = useLocation();
  const left = (state as { workThroughLeft?: unknown } | null)?.workThroughLeft;
  useEffect(() => {
    if (!enabled || typeof left !== 'string') return;
    const store = useWorkQueues.getState();
    if (store.active === left) store.end(left);
  }, [enabled, key, left]);
}
