import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { apiUrl } from '../../services/api';
import { enhancedPairPublishMessage, type FallbackReview, type PublishImpact } from '@clarity/core';
import { errorMessage } from '../../services/http';
import { publisherEnabled } from '../../services/publisher/flag';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { savedGlobalsAhead } from '../../stores/savedOverlay';
import { workspaceShortcutsBlocked } from '../../ui/interaction';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import { useAdvanceSetting } from '../compendium/advanceSetting';
import { useRawDiff } from '../history/diffPreference';
import { RawSwitch } from '../history/DiffView';
import { useLeftQueue } from '../queue/useQueue';
import { canPublishTranslations, publishLanguages } from '../auth/permissions';
import { languageLabel } from '../../languageLabels';
import {
  editorLabel,
  editorPath,
  isFolded,
  publishedOf,
  routedRow,
  rowKey,
  type RowKey,
} from './globalRows';
import { settledFolds, settleFolds } from './folds';
import {
  filteredLanguage,
  independentLanes,
  inLanguage,
  isLane,
  laneEntries,
  type LaneEntry,
} from './lanes';
import { neededGlobals, nextReviewFallbackDeadline, reviewedFallbacks, rowIdentity } from './globalsPending';
import { classifyRows, classifyTooltip, kindOf, localKind, useKinds, useRowKinds } from './kinds';
import {
  canPush,
  pendingTooltips,
  preparedPending,
  publishSelection,
  publishSidebar,
  type PendingTooltip,
} from './model';
import { loadPublished, publishedFor, publishedRows, usePublished } from './published';
import { PublishActivity } from './PublishActivity';
import {
  planReviewedPublish,
  inspectReviewedPublish,
  queuePublish,
  queueTranslations,
  unreadyComparison,
  withNeededGlobals,
} from './publishAction';
import { publishDriver } from './publisher';
import { completePairSelection, reviewEnhancedPairs, reviewPairCandidates } from './publishPairs';
import { PushConfirm } from './PushConfirm';
import { queueView, stepRow, type RowKinds } from './queueModel';
import { useReviewQueue } from './queueStore';
import { ReviewDetail, RestoreLive } from './ReviewDetail';
import { filterParams, readyCount, SelectionCounts, useInFlight } from './ReviewSidebar';
import {
  acknowledgedGlobals,
  acknowledgedMarkers,
  acknowledgedTranslations,
  publishReviewed,
  retireTranslations,
  useReviewSession,
} from './session';
import {
  BatchesHeader,
  BatchesMain,
  SubviewSwitch,
  canReadBatches,
  preloadBatches,
  reviewSubview,
} from './subview';
import styles from './Review.module.scss';

const count = new Intl.NumberFormat('en');
const noEntries: PendingTooltip[] = [];

/** The phone bar's "…" menu; it closes on Escape (focus back on "…"), a press outside, or use. */
function More({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (refocus: boolean) => {
      if (!menu.current?.open) return;
      menu.current.open = false;
      if (refocus) menu.current.querySelector('summary')?.focus();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close(true);
    };
    const pointerdown = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !menu.current?.contains(event.target)) close(false);
    };
    document.addEventListener('keydown', keydown);
    document.addEventListener('pointerdown', pointerdown, true);
    return () => {
      document.removeEventListener('keydown', keydown);
      document.removeEventListener('pointerdown', pointerdown, true);
    };
  }, [open]);
  return (
    <details
      ref={menu}
      className={styles.more}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary aria-label="More actions">…</summary>
      <div className={styles.moreMenu}>{children}</div>
    </details>
  );
}

export function ReviewPage() {
  useLeftQueue();
  const phone = useMedia(phoneQuery);
  const article = useRef<HTMLElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const routeLocation = useLocation();
  const selectionIntent = useRef<{ params: URLSearchParams; targets: Set<string> }>();
  useLayoutEffect(() => {
    const intent = selectionIntent.current;
    if (!intent) return;
    const committed = searchParams.toString();
    // An older queued selection can commit before the latest one. Retain the
    // latest intent until it commits, or an external URL/Back navigation wins.
    if (committed === intent.params.toString() || !intent.targets.delete(committed))
      selectionIntent.current = undefined;
  }, [searchParams, routeLocation.key]);
  const data = useDataStore((state) => state.data);
  const reloading = useDataStore((state) => state.refreshing);
  const load = useDataStore((state) => state.load);
  const user = useAuthStore((state) => state.user);
  // Saved | Batches (scheduled changes; build switch OFF or no batch role: always Saved).
  const subview = reviewSubview(searchParams, user);
  const batchesView = useRef(subview === 'batches');
  batchesView.current = subview === 'batches';
  useEffect(() => preloadBatches(user), [user]);
  const drafts = useDraftStore((state) => Object.keys(state.drafts).length);
  const {
    pushing,
    notice,
    error: pushError,
    acknowledgments,
    globals: publishedGlobals,
    translations: publishedTranslations,
  } = useReviewSession();
  // A translator reviews their own languages: one row per entry and language, from the bundle.
  const languages = useMemo(() => publishLanguages(user), [user]);
  const translator = canPublishTranslations(user);
  const mayPublish = canPush(user) || translator;
  const [evaluationAt, setEvaluationAt] = useState(Date.now);
  const readinessDeadline = data?.bundle.translationPublish?.nextEvaluationAt;
  useEffect(() => {
    if (!data?.bundle.translationFallbacks) return;
    const refresh = () => setEvaluationAt(Date.now());
    refresh();
    window.addEventListener('focus', refresh);
    const visibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [data, acknowledgments, publishedGlobals, publishedTranslations]);
  const nextDeadline = useMemo(
    () => Math.min(
      data ? nextReviewFallbackDeadline(data, evaluationAt) : Infinity,
      readinessDeadline !== undefined && readinessDeadline > evaluationAt ? readinessDeadline : Infinity,
    ),
    [data, evaluationAt, readinessDeadline],
  );
  useEffect(() => {
    if (!Number.isFinite(nextDeadline)) return;
    const timer = window.setTimeout(
      () => setEvaluationAt(Date.now()),
      Math.max(1, Math.min(2_147_483_647, nextDeadline - Date.now())),
    );
    return () => window.clearTimeout(timer);
  }, [nextDeadline, evaluationAt]);
  // A bundle can come without them for a while: the list, its ticks, and Publish wait for the next.
  const readinessDue = readinessDeadline !== undefined && readinessDeadline <= evaluationAt;
  const lanesMissing = translator && !!data && (!data.bundle.translationPublish || readinessDue);
  useEffect(() => {
    if (!lanesMissing && !readinessDue) return;
    if (lanesMissing) useReviewQueue.setState({ entries: null });
    const refresh = () => {
      if (document.visibilityState !== 'hidden') void load({ background: true });
    };
    if (readinessDue) refresh();
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [lanesMissing, load, readinessDue]);
  const lanes = useMemo(
    () =>
      translator && !lanesMissing && data?.bundle.translationPublish
        ? { entries: laneEntries(data, languages, acknowledgedTranslations(data)), data }
        : undefined,
    // The session's published rows leave the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [translator, data, languages, publishedTranslations, lanesMissing],
  );
  useEffect(() => {
    if (translator && data) retireTranslations(data);
  }, [translator, data, publishedTranslations]);
  const prepared = useMemo(
    () =>
      !translator &&
      data &&
      !Object.keys(acknowledgments).length &&
      !Object.keys(publishedGlobals).length
        ? preparedPending(data, undefined, undefined, evaluationAt)
        : undefined,
    // The account decides if rows where only translations wait are folded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, acknowledgments, publishedGlobals, translator, user, evaluationAt],
  );
  const [compared, setComparison] = useState(() =>
    prepared && data ? { entries: prepared, data } : undefined,
  );
  const comparison = translator ? lanes : compared;
  const [, setFolded] = useState(0);
  const entries = comparison && settledFolds(comparison.entries);
  const selected = useReviewQueue((state) => state.selected);
  const versions = useReviewQueue((state) => state.versions);
  const account = useReviewQueue((state) => state.account);
  const decisions = useReviewQueue((state) => state.decisions);
  const message = useReviewQueue((state) => state.message);
  const collapsed = useReviewQueue((state) => state.collapsed);
  const leftovers = useReviewQueue((state) => state.leftovers);
  const translations = useReviewQueue((state) => state.translations);
  // Confirm the selection from the snapshot the dialog was opened on.
  const [confirming, setConfirming] = useState<{
    entries: PendingTooltip[];
    data: EditorData;
    account: string;
    inputs?: ReturnType<typeof planReviewedPublish>;
    fallbackReview?: FallbackReview;
    evaluationAt?: number;
    needed?: ReadonlyMap<PendingTooltip, string>;
    /** A translator's publish, and the ticked rows that wait for another of them. */
    lanes?: LaneEntry[];
    held?: ReadonlyMap<PendingTooltip, PendingTooltip>;
  }>();
  // A newer snapshot is being compared; the old list and open change stay on screen meanwhile.
  const [checking, setComparing] = useState(!prepared);
  const comparing = !translator && checking;
  const query = searchParams.get('query') ?? '';
  const kindFilter = searchParams.get('kind') ?? '';
  const publisher = publisherEnabled();
  const inFlight = useInFlight();
  const liveAvailable = Boolean(apiUrl && user?.role);
  useEffect(() => {
    // Pick up operations another tab started and anything now due, whenever this page opens.
    if (publisher) void publishDriver.refresh();
  }, [publisher]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    if (!data || translator) return;
    const install = (entries: PendingTooltip[]) => {
      setComparison((previous) =>
        previous?.entries === entries && previous.data === data ? previous : { entries, data },
      );
      setComparing(false);
    };
    // The initial snapshot was already checked against these exact saved markers.
    if (prepared) {
      install(prepared);
      return;
    }
    const markers = acknowledgedMarkers(data);
    const settled = acknowledgedGlobals(data);
    const ready = preparedPending(data, markers, settled, evaluationAt);
    if (ready) {
      install(ready);
      return;
    }
    setComparing(true);
    void pendingTooltips(data, markers, settled, evaluationAt).then(
      (result) => {
        if (active) install(result);
      },
      (reason: unknown) => {
        if (active) {
          setError(errorMessage(reason));
          setComparing(false);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [data, acknowledgments, publishedGlobals, prepared, translator, evaluationAt]);
  const list = entries ?? noEntries;
  // What the list shows; what is ticked and published is always an entry of `list`.
  const rows = inLanguage(list, filteredLanguage(searchParams, languages));
  // The published text of every waiting change, once, in the background; then the row words.
  const published = usePublished((state) => state.byHash);
  const pairCandidates = useMemo(() => reviewPairCandidates(list, data), [list, data]);
  const pairs = useMemo(
    () => reviewEnhancedPairs(pairCandidates, published),
    [pairCandidates, published],
  );
  const classified = useKinds((state) => state.byHash);
  useEffect(() => {
    // A new snapshot (Refresh) also asks again for rows whose last request failed.
    if (entries && liveAvailable) {
      const wanted = publishedRows(entries);
      void loadPublished(
        [
          ...wanted,
          ...pairCandidates.filter(({ hash }) => !wanted.some((row) => row.hash === hash)),
        ],
        true,
      );
    }
  }, [entries, liveAvailable, pairCandidates, user]);
  const comparedEntries = compared?.entries;
  const comparedAgeArmed = !!compared?.data.bundle.translationFallbacks;
  useEffect(() => {
    if (!comparedEntries) return;
    let active = true;
    void settleFolds(comparedEntries, published, comparedAgeArmed).then((changed) => {
      if (active && changed) setFolded((count) => count + 1);
    });
    return () => {
      active = false;
    };
  }, [comparedEntries, published, comparedAgeArmed]);
  useEffect(() => {
    if (!entries || !data) return;
    classifyRows(
      rows.map((entry) => ({ entry, published: publishedOf(entry, published) })),
      data,
      evaluationAt,
    );
  }, [entries, rows, published, data, evaluationAt]);
  const kinds = useRowKinds(rows);
  const view = useMemo(
    () => queueView(rows, query, kindFilter, collapsed, leftovers, kinds, translations),
    [rows, query, kindFilter, collapsed, leftovers, kinds, translations],
  );
  const { ordered } = view;
  const changes = useMemo(() => list.filter((entry) => !isFolded(entry)), [list]);
  const changeCount = changes.length;
  const routedHash = searchParams.get('hash');
  const routed = routedHash === null ? undefined : routedRow(ordered, routedHash);
  const routedIndex = routed ? ordered.indexOf(routed) : -1;
  // Without a route, open the first change; leftovers open only when named or picked.
  const index = routedIndex >= 0 ? routedIndex : view.contentCount ? 0 : -1;
  const current = index < 0 ? undefined : ordered[index];
  const selectRow = useCallback(
    (key: RowKey | undefined) => {
      if (key === undefined) return;
      const intent = selectionIntent.current;
      const params = new URLSearchParams(intent?.params ?? searchParams);
      if (params.get('hash') === String(key)) return;
      params.set('hash', String(key));
      const targets = intent?.targets ?? new Set<string>();
      targets.add(params.toString());
      selectionIntent.current = { params, targets };
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );
  const selectIndex = useCallback(
    (step: (current: number) => number) => {
      if (!ordered.length) return;
      const intent = selectionIntent.current;
      const pendingIndex = intent
        ? ordered.findIndex((row) => String(rowKey(row)) === intent.params.get('hash'))
        : -1;
      const row = ordered[step(pendingIndex < 0 ? index : pendingIndex)];
      selectRow(row && rowKey(row));
    },
    [index, ordered, selectRow],
  );
  useEffect(() => {
    if (entries) publishSidebar(entries);
  }, [entries]);
  // Keep a named global's link while its classification is still being checked.
  const waitingRow = useMemo(() => {
    if (routedHash === null) return false;
    const row = rows.find((candidate) => String(rowKey(candidate)) === routedHash);
    if (!row?.part || !kindFilter || kinds.get(rowKey(row))) return false;
    const status = publishedOf(row, published)?.status;
    return status !== 'error' && status !== 'missing' && status !== 'changed';
  }, [routedHash, rows, published, kindFilter, kinds]);
  useEffect(() => {
    if (subview === 'batches' || !entries || selectionIntent.current || waitingRow) return;
    const params = new URLSearchParams(searchParams);
    if (!current) {
      if (!params.has('hash')) return;
      params.delete('hash');
      setSearchParams(params, { replace: true });
      return;
    }
    if (searchParams.get('hash') === String(rowKey(current))) return;
    params.set('hash', String(rowKey(current)));
    setSearchParams(params, { replace: true });
  }, [current, entries, searchParams, setSearchParams, subview, waitingRow]);
  // Review's own readiness mark (the shared perf harness): the first frame after the page painted.
  useEffect(() => {
    if (!entries || !window.requestAnimationFrame) return;
    let timer: number | undefined;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(() => {
        if (article.current?.isConnected && location.hash.startsWith('#/review'))
          performance.mark?.('review:interactive', { detail: { route: location.hash } });
      }, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [entries === undefined]); // eslint-disable-line react-hooks/exhaustive-deps

  const chosen = useMemo(
    () =>
      completePairSelection(
        publishSelection(selected, list, inFlight).filter(
          (entry) =>
            entry.savedVersion !== undefined && versions.get(rowKey(entry)) === entry.savedVersion,
        ),
        pairs,
      ),
    [selected, versions, list, inFlight, pairs],
  );
  const previewSelection = useMemo(() => {
    if (!current || current.part || current.lane || !data?.bundle.globalsPending || !entries)
      return undefined;
    const hashes = new Set(chosen.map(({ tooltip }) => tooltip.hash));
    const preview = hashes.has(current.tooltip.hash) ? chosen : [...chosen, current];
    for (const { global } of neededGlobals(preview, entries, data, evaluationAt))
      if (!global.unpublishable && !inFlight.has(global.tooltip.hash))
        hashes.add(global.tooltip.hash);
    return hashes;
  }, [chosen, current, data, entries, inFlight, evaluationAt]);
  useEffect(() => {
    // Manual inclusion can select migration leftovers skipped by the background comparisons.
    if (publisher && liveAvailable)
      void loadPublished(
        chosen.flatMap(({ markerOnly, tooltip, pushed }) =>
          markerOnly ? [{ hash: tooltip.hash, marker: pushed }] : [],
        ),
        true,
      );
  }, [chosen, liveAvailable, publisher]);
  const pair = pairs.find(
    ({ base, enhanced }) => current?.tooltip.hash === base || current?.tooltip.hash === enhanced,
  );
  const mateHash = pair && (current?.tooltip.hash === pair.base ? pair.enhanced : pair.base);
  const mate = mateHash === undefined ? undefined : list.find((row) => rowKey(row) === mateHash);
  const included = pair
    ? current !== undefined && chosen.includes(current)
    : current?.savedVersion !== undefined &&
      selected.has(current.tooltip.hash) &&
      versions.get(rowKey(current)) === current.savedVersion;
  const locked = current
    ? pushing ||
      !mayPublish ||
      !!current.unpublishable ||
      inFlight.has(current.tooltip.hash) ||
      (mateHash !== undefined &&
        (mate?.savedVersion === undefined || !!mate.unpublishable || inFlight.has(mateHash)))
    : true;

  // ---- Include / Skip / Undo, with the Compendium's auto-advance pause ----
  const advanceMs = useAdvanceSetting((state) => state.ms);
  const [pause, setPause] = useState<{ next?: PendingTooltip; token: number; verb: string }>();
  const pauseTimer = useRef<number>();
  const stopPause = useCallback(() => {
    if (pauseTimer.current !== undefined) window.clearTimeout(pauseTimer.current);
    pauseTimer.current = undefined;
    setPause(undefined);
  }, []);
  useEffect(() => stopPause, [stopPause]);
  // A decision covers every row of its change, so it moves past all of them.
  const nextEntry = (decided = false) => {
    if (!current) return undefined;
    for (let at = index; ;) {
      const next = stepRow(view, at, 1);
      if (next === at) return undefined;
      if (!decided || ordered[next]!.tooltip.hash !== current.tooltip.hash) return ordered[next];
      at = next;
    }
  };
  const advance = (verb: string) => {
    const next = nextEntry(true);
    if (!next) return;
    if (advanceMs === 0) return selectRow(rowKey(next));
    stopPause();
    setPause({ next, token: Date.now(), verb });
    pauseTimer.current = window.setTimeout(() => {
      pauseTimer.current = undefined;
      setPause(undefined);
      selectRow(rowKey(next));
    }, advanceMs);
  };
  const decide = () => {
    if (!current || locked || pause) return;
    useReviewQueue.getState().decide(current);
    advance(included ? 'Removed' : 'Included');
  };
  const skip = () => {
    if (!current || pause) return;
    const next = nextEntry();
    if (next) selectRow(rowKey(next));
  };
  const undo = () => {
    if (pushing) return;
    const key = useReviewQueue.getState().undo(inFlight);
    if (key === undefined) return;
    stopPause();
    if (ordered.some((row) => rowKey(row) === key)) selectRow(key);
  };
  // Another open change (a row click, the URL, Back) or new filters end a pause without moving
  // again. The pause's own move clears it before it navigates, so it never cancels itself.
  const currentKey = current && rowKey(current);
  const pauseRef = useRef(pause);
  pauseRef.current = pause;
  useEffect(() => {
    if (pauseRef.current) stopPause();
  }, [currentKey, query, kindFilter, stopPause]);

  function askToPublish() {
    // Only a role that can publish, and never while a reload may replace the reviewed snapshot.
    if (
      account === null ||
      !mayPublish ||
      !data ||
      !entries ||
      comparison.data !== data ||
      comparing ||
      reloading ||
      pushing
    )
      return;
    if (!chosen.length) return;
    setError(undefined);
    if (translator) {
      const reason = unreadyComparison(chosen);
      if (reason) {
        setError(reason);
        return;
      }
      const { sending, held } = independentLanes(chosen.filter(isLane));
      setConfirming({ entries: sending, data, account, lanes: sending, held });
      return;
    }
    try {
      const { picked, needed } = withNeededGlobals(chosen, entries, inFlight, data, evaluationAt);
      const fallbackReview = reviewedFallbacks(data, picked, evaluationAt);
      const inputs = publisher ? planReviewedPublish(picked, entries, data, fallbackReview) : undefined;
      setConfirming({
        entries: picked,
        data,
        account,
        inputs,
        needed,
        fallbackReview,
        evaluationAt,
      });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }
  // A confirmation belongs to the saved snapshot and account that opened it.
  useEffect(() => {
    if (
      !confirming ||
      (confirming.data === data &&
        confirming.account === account &&
        // Every confirmed translation is still one of this account's rows.
        (confirming.lanes ?? []).every((entry) => list.includes(entry)) &&
        (!confirming.fallbackReview || confirming.evaluationAt === evaluationAt ||
          JSON.stringify(reviewedFallbacks(data, confirming.entries, evaluationAt)) ===
            JSON.stringify(confirming.fallbackReview)))
    )
      return;
    setConfirming(undefined);
    setError(
      'The list changed while the publish was being confirmed. Review it and publish again.',
    );
  }, [confirming, data, account, list, evaluationAt]);

  const [impactResult, setImpactResult] = useState<{
    scope: NonNullable<typeof confirming>;
    value?: PublishImpact;
    error?: string;
    progress?: string;
  }>();
  useEffect(() => {
    if (!confirming?.inputs) return;
    const controller = new AbortController();
    const { inputs, entries, data, fallbackReview } = confirming;
    // Paint the existing confirmation before hashing the selection or contacting the runner.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        void inspectReviewedPublish(
          inputs, entries, data, controller.signal, (progress) => {
            if (!controller.signal.aborted) setImpactResult({ scope: confirming, progress });
          }, fallbackReview,
        ).then(
          (value) => {
            if (!controller.signal.aborted) setImpactResult({ scope: confirming, value });
          },
          (reason) => {
            if (!controller.signal.aborted)
              setImpactResult({ scope: confirming, error: errorMessage(reason) });
          },
        );
      }, 50);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      controller.abort();
    };
  }, [confirming]);
  const impact = impactResult?.scope === confirming ? impactResult : undefined;

  const confirmedComparison = useMemo(() => {
    if (!confirming?.entries.some(({ part }) => part?.pending)) return undefined;
    return {
      data: confirming.data,
      entries: confirming.entries.filter((entry) => !entry.part && !localKind(entry)),
      selected: new Set(confirming.entries.map(({ tooltip }) => tooltip.hash)),
    };
  }, [confirming]);
  const [confirmedWords, setConfirmedWords] = useState<{
    comparison: NonNullable<typeof confirmedComparison>;
    kinds: RowKinds;
  }>();
  useEffect(() => {
    if (!confirmedComparison?.entries.length) return;
    let active = true;
    const { data, entries, selected } = confirmedComparison;
    void Promise.all(
      entries.map(async (entry) => {
        const version = publishedOf(entry, published);
        const result =
          version?.status === 'ready' && version.tooltip
            ? await classifyTooltip(data, version.tooltip, entry.tooltip, selected).catch(
                () => undefined,
              )
            : kindOf(entry, version, {});
        return [rowKey(entry), result?.kind] as const;
      }),
    ).then((words) => {
      if (active) setConfirmedWords({ comparison: confirmedComparison, kinds: new Map(words) });
    });
    return () => {
      active = false;
    };
  }, [confirmedComparison, published]);
  const confirmationKinds = useMemo(() => {
    if (!confirmedComparison) return kinds;
    const result = new Map(kinds);
    const words =
      confirmedWords?.comparison === confirmedComparison ? confirmedWords.kinds : undefined;
    for (const entry of confirmedComparison.entries) {
      const key = rowKey(entry);
      result.set(key, words?.get(key));
    }
    return result;
  }, [confirmedComparison, confirmedWords, kinds]);

  const [raw, setRaw] = useRawDiff();
  const actions = useRef({ decide, skip, undo, askToPublish, selectIndex, raw, setRaw, pause });
  actions.current = { decide, skip, undo, askToPublish, selectIndex, raw, setRaw, pause };
  const committedView = useRef(view);
  useLayoutEffect(() => {
    committedView.current = view;
  }, [view]);
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || workspaceShortcutsBlocked(event)) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || pushing) return;
      // The Saved list's keys never act on it while Batches is shown.
      if (batchesView.current) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const control = !!target?.closest(
        'button, a, summary, [aria-label="Scroll pending saved changes"]',
      );
      const key = event.key;
      const lower = key.toLowerCase();
      const run = actions.current;
      if (key === '/') {
        const find = document.querySelector<HTMLInputElement>('[data-review-find]');
        if (find) {
          event.preventDefault();
          find.focus();
        }
        return;
      }
      if (key === 'Escape') {
        if (run.pause) {
          event.preventDefault();
          stopPause();
        }
        return;
      }
      if (run.pause && (key === 'Enter' || key === 'ArrowDown')) {
        // Move now, once, to the change the bar announced.
        event.preventDefault();
        const next = run.pause.next;
        stopPause();
        if (next) selectRow(rowKey(next));
        return;
      }
      if (lower === 'u') {
        event.preventDefault();
        run.undo();
        return;
      }
      if (lower === 'r') {
        event.preventDefault();
        run.setRaw(!run.raw);
        return;
      }
      if (lower === 'p') {
        event.preventDefault();
        run.askToPublish();
        return;
      }
      if (lower === 's') {
        event.preventDefault();
        run.skip();
        return;
      }
      // Enter, Space, and arrows belong to a focused control or the list.
      if (control) return;
      if (key === 'Enter' || key === ' ') {
        event.preventDefault();
        run.decide();
        return;
      }
      if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
      event.preventDefault();
      if (run.pause) return;
      const delta = key === 'ArrowDown' ? 1 : -1;
      run.selectIndex((value) => stepRow(committedView.current, value, delta));
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [pushing, selectRow, stopPause]);

  async function publish({
    entries: picked,
    data: reviewed,
    account: reviewingAccount,
    inputs,
    needed,
    fallbackReview,
    lanes: confirmedLanes,
  }: NonNullable<typeof confirming>) {
    setConfirming(undefined);
    const { account, versions } = useReviewQueue.getState();
    if (
      reviewingAccount !== account ||
      picked.some(
        (entry) => !needed?.has(entry) && versions.get(rowKey(entry)) !== entry.savedVersion,
      )
    )
      return;
    setError(undefined);
    const isMounted = () => mounted.current;
    if (confirmedLanes) {
      await queueTranslations(confirmedLanes, reviewed);
    } else if (inputs) {
      // The publisher cannot use an all-held inspection as approval.
      const projection = impact?.error ? undefined : impact?.value;
      const approval = projection?.partial?.kept === 0 ? undefined : projection?.approval;
      await queuePublish(inputs, picked, reviewed, isMounted, approval, fallbackReview);
    } else {
      await publishReviewed(picked, reviewed, isMounted);
    }
  }

  const position = useMemo(() => {
    if (index < 0) return '';
    const { contentCount, translationCount, markerCount } = view;
    const at = (from: number, total: number, words = '') =>
      `${count.format(index - from + 1)} / ${count.format(total)}${words}`;
    if (index < contentCount) return at(0, contentCount);
    const leftoversFrom = contentCount + translationCount;
    return index < leftoversFrom
      ? at(contentCount, translationCount, ' translations')
      : at(leftoversFrom, markerCount, ' leftovers');
  }, [index, view]);
  const previous = current ? stepRow(view, index, -1) : -1;
  const next = current ? stepRow(view, index, 1) : -1;
  const currentPublished = current && publishedOf(current, published);
  const classification = current ? kindOf(current, currentPublished, classified) : undefined;
  const retry = useCallback(() => {
    if (!current) return;
    // A tooltip's languages share one published version: they are checked together.
    const { lane } = current;
    const rows = lane ? list.filter((entry) => entry.lane?.hash === lane.hash) : [current];
    void loadPublished(publishedRows(rows.map((row) => ({ ...row, markerOnly: false }))), true);
  }, [current, list]);
  const refreshing = reloading || comparing;
  const globalsAhead = useMemo(
    () => !!data?.bundle.globalsPending && savedGlobalsAhead(data.bundle).size > 0,
    [data],
  );

  const switcher =
    SubviewSwitch && canReadBatches(user) ? (
      <Suspense fallback={null}>
        <SubviewSwitch />
      </Suspense>
    ) : null;
  if (subview === 'batches' && BatchesMain && BatchesHeader)
    return (
      <article className={styles.page} data-subview="batches">
        <header className={styles.summary}>
          <h1 className={styles.readyStatus}>Review changes: batches</h1>
          {switcher}
          <Suspense fallback={null}>
            <BatchesHeader />
          </Suspense>
        </header>
        <Suspense fallback={<p className={styles.note}>Loading batches…</p>}>
          <BatchesMain phone={phone} />
        </Suspense>
      </article>
    );

  // A global's earlier text is restored from its own page's History.
  const restore = current && !current.part?.pending && !current.lane && (
    <RestoreLive
      entry={current}
      name={current.name}
      published={publishedFor(published, current.tooltip.hash, current.pushed)}
      onDone={(text) => useReviewQueue.getState().showMessage(current, text)}
    />
  );
  return (
    <article ref={article} aria-busy={!entries} className={styles.page}>
      <header className={styles.summary}>
        <h1 className={styles.readyStatus}>Review changes</h1>
        {switcher}
        <p className={styles.counts}>
          {entries ? (
            <SelectionCounts changes={readyCount(changes)} />
          ) : lanesMissing ? (
            'Checking published text…'
          ) : (
            'Checking what is waiting to go live…'
          )}
        </p>
        <span className={styles.summaryEnd}>
          <button
            type="button"
            disabled={pushing || refreshing}
            onClick={() => void load({ background: true })}
          >
            {refreshing && entries ? 'Refreshing…' : 'Refresh'}
          </button>
          {mayPublish && (
            <button
              type="button"
              className={styles.primary}
              data-review-publish
              disabled={pushing || refreshing || comparison?.data !== data || !chosen.length}
              onClick={askToPublish}
            >
              {pushing
                ? publisher
                  ? 'Starting…'
                  : 'Publishing…'
                : chosen.length
                  ? `Publish ${count.format(chosen.length)}`
                  : 'Publish'}
              <kbd>P</kbd>
            </button>
          )}
        </span>
      </header>
      {!mayPublish && (
        <p className={styles.notice} role="note">
          {apiUrl
            ? 'Sign in as an editor or maintainer to publish.'
            : 'Publishing needs a configured API. Saved changes remain local.'}
        </p>
      )}
      {confirming && (
        <PushConfirm
          entries={confirming.entries}
          kinds={confirmationKinds}
          needed={confirming.needed}
          held={confirming.held}
          background={publisher}
          impact={confirming.inputs ? (impact ?? {}) : undefined}
          onImpactUnavailable={(error) => setImpactResult({ scope: confirming, error })}
          onConfirm={() => void publish(confirming)}
          onCancel={() => setConfirming(undefined)}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {pushError && <p role="alert">{pushError}</p>}
      {notice && <p role="status">{notice}</p>}
      {globalsAhead && (
        <p role="status">A global you saved is not in this list yet. Refresh to check again.</p>
      )}
      {publisher && mayPublish && (
        <PublishActivity queue={translator ? undefined : data?.bundle.publishQueue} />
      )}
      {!entries ? null : !changeCount && !current ? (
        <section className={styles.empty}>
          <p>
            <b>Nothing is waiting to go live.</b> Changes appear here once they are saved in the
            editor.
          </p>
          {drafts > 0 && (
            <p>
              {count.format(drafts)} {drafts === 1 ? 'draft' : 'drafts'} on this device{' '}
              {drafts === 1 ? 'is' : 'are'} not saved yet.{' '}
              <button
                type="button"
                className={styles.textButton}
                onClick={() =>
                  document.querySelector<HTMLButtonElement>('[data-drafts-button]')?.click()
                }
              >
                Open drafts
              </button>
            </p>
          )}
        </section>
      ) : !current ? (
        <section className={styles.empty}>
          <p>No change matches.</p>
          <button
            type="button"
            data-perf-navigation="true"
            onClick={() =>
              setSearchParams(
                (params) => {
                  const next = new URLSearchParams(params);
                  next.delete('lang');
                  return filterParams(next, list, kinds, '', '');
                },
                { replace: true },
              )
            }
          >
            Clear filters
          </button>
        </section>
      ) : (
        <>
          <div className={styles.identity}>
            {phone && (
              <button
                type="button"
                className={styles.step}
                aria-label="Previous change"
                disabled={previous === index}
                data-perf-navigation="true"
                onClick={() => selectIndex((value) => stepRow(view, value, -1))}
              >
                ‹
              </button>
            )}
            <span className={styles.identityText}>
              <span className={`${styles.muted} ${styles.category}`}>{current.category}</span>
              <span className={styles.sep} aria-hidden="true">
                ·
              </span>
              <h2 title={current.name}>{current.name}</h2>
              <span className={`${styles.muted} ${styles.hash}`}>
                {rowIdentity(current)}
                {current.lane && languages.length > 1 && ` · ${languageLabel(current.lane.lang)}`}
              </span>
            </span>
            <span className={styles.identityEnd}>
              {included && <span className={styles.included}>Included</span>}
              <span className={styles.muted}>{position}</span>
              <Link to={editorPath(current)}>{editorLabel(current)} ↗</Link>
            </span>
            {phone && (
              <button
                type="button"
                className={styles.step}
                aria-label="Next change"
                disabled={next === index}
                data-perf-navigation="true"
                onClick={() => selectIndex((value) => stepRow(view, value, 1))}
              >
                ›
              </button>
            )}
          </div>
          <div className={styles.detailHead}>
            <ReviewDetail
              key={rowKey(current)}
              entry={current}
              published={currentPublished}
              classification={classification}
              selected={previewSelection}
              evaluationAt={data?.bundle.translationFallbacks ? evaluationAt : undefined}
              raw={raw}
              onRetry={retry}
            />
            {!phone && (
              <span className={styles.rawToggle} title="Rendered or Raw (R)">
                <RawSwitch />
              </span>
            )}
          </div>
          <footer className={styles.bar} aria-label="Decide">
            {pause && (
              <span
                key={pause.token}
                className={styles.advanceLine}
                style={{ animationDuration: `${advanceMs}ms` }}
                aria-hidden="true"
              />
            )}
            {mayPublish && (
              <button
                type="button"
                className={styles.include}
                disabled={locked || !!pause}
                title={current.unpublishable ?? (pair && enhancedPairPublishMessage(pair))}
                onClick={decide}
              >
                {included ? 'Remove' : 'Include'}
                {pair && ' both'} <kbd>⏎</kbd>
              </button>
            )}
            <button type="button" disabled={!!pause || next === index} onClick={skip}>
              Skip <kbd>S</kbd>
            </button>
            {phone ? (
              <>
                <button type="button" aria-pressed={raw} onClick={() => setRaw(!raw)}>
                  Raw
                </button>
                <More>
                  {mayPublish && (
                    <button type="button" disabled={!decisions.length || pushing} onClick={undo}>
                      Undo
                    </button>
                  )}
                  {restore}
                </More>
              </>
            ) : (
              mayPublish && (
                <button type="button" disabled={!decisions.length || pushing} onClick={undo}>
                  Undo <kbd>U</kbd>
                </button>
              )
            )}
            <span className="sr-only" role="status">
              {message?.text}
            </span>
            {/* The phone bar keeps its four buttons; the pause shows as the line above them. */}
            {!phone && (
              <span className={styles.barEnd}>
                {pause ? (
                  <span className={styles.next}>
                    {pause.verb}. Next: <strong>{pause.next?.name}</strong> · Esc to stay
                  </span>
                ) : (
                  message?.key === rowKey(current) &&
                  (message.included === undefined || message.included === included) && (
                    <span className={styles.next}>{message.text}</span>
                  )
                )}
                {restore}
              </span>
            )}
          </footer>
        </>
      )}
    </article>
  );
}
