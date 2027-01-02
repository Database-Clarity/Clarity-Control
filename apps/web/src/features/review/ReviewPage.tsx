import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { apiUrl } from '../../services/api';
import { enhancedPairPublishMessage, type PublishImpact } from '@clarity/core';
import { errorMessage } from '../../services/http';
import { publisherEnabled } from '../../services/publisher/flag';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { savedGlobalsAhead } from '../../stores/savedOverlay';
import { workspaceShortcutsBlocked } from '../../ui/interaction';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import { LoadBoundary } from '../../ui/LoadBoundary';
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
import { More } from './More';
import { neededGlobals, rowIdentity } from './globalsPending';
import { historyKey } from './historyKeys';
import {
  classifyRows,
  classifyTooltip,
  kindOf,
  localKind,
  rowWord,
  useKinds,
  useRowKinds,
} from './kinds';
import {
  canPush,
  pendingTooltips,
  preparedPending,
  publishSelection,
  publishSidebar,
  type PendingTooltip,
} from './model';
import { askFirst, loadPublished, publishedFor, publishedRows, usePublished } from './published';
import { followRefusals, newerSavesText, showChanged, useNewerSaves } from './newerSave';
import { PublishActivity } from './PublishActivity';
import {
  ChangesNeeded,
  includeText,
  planReviewedPublish,
  inspectReviewedPublish,
  queuePublish,
  queueTranslations,
  unreadyComparison,
  withNeededGlobals,
} from './publishAction';
import { usePublishState } from './publishDriver';
import { publishDriver } from './publisher';
import {
  completePairSelection,
  neededTexts,
  reviewEnhancedPairs,
  reviewPairCandidates,
} from './publishPairs';
import { PushConfirm } from './PushConfirm';
import { useSavedFromDrafts } from './savedFromDrafts';
import { matchesFilter, queueView, stepRow, type RowKinds } from './queueModel';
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
  DraftsHeader,
  DraftsMain,
  preloadSubviews,
  reviewSubview,
} from './subview';
import { SubviewSwitch } from './SubviewSwitch';
import styles from './Review.module.scss';

const count = new Intl.NumberFormat('en');
const noEntries: PendingTooltip[] = [];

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
  const copies = useDataStore((state) => state.copies);
  const reloading = useDataStore((state) => state.refreshing);
  const load = useDataStore((state) => state.load);
  const user = useAuthStore((state) => state.user);
  // Saved | Drafts | Batches; a view that this account cannot open is Saved.
  const subview = reviewSubview(searchParams, user);
  const otherView = useRef(subview !== 'saved');
  otherView.current = subview !== 'saved';
  useEffect(() => preloadSubviews(user), [user]);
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
  // A bundle can come without them for a while: the list, its ticks, and Publish wait for the next.
  const lanesMissing = translator && !!data && !data.bundle.translationPublish;
  useEffect(() => {
    if (!lanesMissing) return;
    useReviewQueue.setState({ entries: null });
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void load({ background: true });
    }, 30_000);
    return () => clearInterval(timer);
  }, [lanesMissing, load]);
  const lanes = useMemo(
    () =>
      translator && data?.bundle.translationPublish
        ? { entries: laneEntries(data, languages, acknowledgedTranslations(data)), data }
        : undefined,
    // The session's published rows leave the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [translator, data, languages, publishedTranslations],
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
        ? preparedPending(data)
        : undefined,
    // The account decides if rows where only translations wait are folded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, acknowledgments, publishedGlobals, translator, user],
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
  const undone = useReviewQueue((state) => state.undone);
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
  // A publish refused because a saved text changed: the page shows the new text.
  const operations = usePublishState((state) => state.ops);
  const loaded = !!data;
  useEffect(() => {
    if (publisher && loaded) followRefusals(operations);
  }, [publisher, loaded, operations]);
  const newerSaves = useNewerSaves((state) => state.names);
  useEffect(() => () => useNewerSaves.getState().clear(), [account]);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [error, setError] = useState<string>();
  // A refused publish that needs other changes: what was chosen then, and what it still needs.
  const [refused, setRefused] = useState<{
    data: EditorData;
    chosen: PendingTooltip[];
    reason: ChangesNeeded;
    standing: string;
  }>();
  // After its button: says which included rows the search or the filters hide.
  const [tellHidden, setTellHidden] = useState(false);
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
    const ready = preparedPending(data, markers, settled);
    if (ready) {
      install(ready);
      return;
    }
    setComparing(true);
    void pendingTooltips(data, markers, settled).then(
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
  }, [data, acknowledgments, publishedGlobals, prepared, translator]);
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
    if (entries && liveAvailable) void loadPublished(neededTexts(entries, pairCandidates), true);
  }, [entries, liveAvailable, pairCandidates, user]);
  const comparedEntries = compared?.entries;
  useEffect(() => {
    if (!comparedEntries) return;
    let active = true;
    // Reading ahead can settle the same list meanwhile, so what counts is the list shown here.
    void settleFolds(comparedEntries, published).then(() => {
      if (active && settledFolds(comparedEntries) !== entries) setFolded((count) => count + 1);
    });
    return () => {
      active = false;
    };
  }, [comparedEntries, entries, published]);
  useEffect(() => {
    if (!entries || !data) return;
    classifyRows(
      rows.map((entry) => ({ entry, published: publishedOf(entry, published) })),
      data,
    );
  }, [entries, rows, published, data, copies]);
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
  // The change a link names stays open while its kind is still being checked for the filter.
  const waitingRow = useMemo(() => {
    if (routedHash === null || !kindFilter) return undefined;
    const row = routedRow(rows, routedHash);
    if (!row || isFolded(row) || !matchesFilter(row, query, '') || kinds.get(rowKey(row))?.kind)
      return undefined;
    const version = publishedOf(row, published);
    // Without a connection nothing loads, so nothing gets checked.
    if (!version && !liveAvailable) return undefined;
    if (version && ['error', 'missing', 'changed'].includes(version.status)) return undefined;
    // Checked without a result: the check failed, unless it still waits for the Compendium copy.
    const done = classified[rowKey(row)];
    return version?.status === 'ready' &&
      done?.published === version.tooltip &&
      done.saved === row.tooltip &&
      !done.awaitsCopy
      ? undefined
      : row;
  }, [routedHash, rows, query, published, liveAvailable, kindFilter, kinds, classified]);
  const waiting = routedIndex < 0 && waitingRow !== undefined;
  // Without a route, open the first change; leftovers open only when named or picked.
  const index = routedIndex >= 0 ? routedIndex : !waiting && view.contentCount ? 0 : -1;
  const current = waiting ? waitingRow : index < 0 ? undefined : ordered[index];
  const following = index < 0 ? undefined : ordered[stepRow(view, index, 1)];
  useEffect(() => {
    const open = [current, following].filter((row) => row !== undefined);
    askFirst(publishedRows(open).map(({ hash }) => hash));
    return () => askFirst([]);
  }, [current, following]);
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
  useEffect(() => {
    if (subview !== 'saved' || !entries || selectionIntent.current || waitingRow) return;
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
  const chosenHashes = useMemo(() => new Set(chosen.map(({ tooltip }) => tooltip.hash)), [chosen]);
  /** Which of these rows are listed, and which of those are being published. */
  const standingOf = (hashes: readonly number[]) => {
    const listed = new Set(list.map(({ tooltip }) => tooltip.hash));
    return hashes.map((hash) => (listed.has(hash) ? inFlight.has(hash) : 'gone')).join();
  };
  // It holds while all of those stay chosen and no row it names is published or starts to be. One
  // that is included by hand leaves the message.
  const asked =
    refused?.data === data &&
    refused?.chosen.every(({ tooltip }) => chosenHashes.has(tooltip.hash)) &&
    refused.standing === standingOf(refused.reason.rows)
      ? refused.reason
      : undefined;
  const needed = asked?.needed.filter(({ hash }) => !chosenHashes.has(hash)) ?? [];
  const lacking = needed.length > 0 || !!asked?.held.length;
  useEffect(() => {
    // It never comes back by itself: only Publish asks again.
    if (refused && !lacking) setRefused(undefined);
  }, [refused, lacking]);
  const hidden = useMemo(() => {
    const none = { rows: noEntries, by: '' };
    if (!tellHidden || !(query || kindFilter)) return none;
    const missed = chosen.map((entry) => ({
      entry,
      search: !matchesFilter(entry, query, ''),
      // A kind filter never lists folded rows.
      filters: !!kindFilter && (isFolded(entry) || !matchesFilter(entry, '', kindFilter, kinds)),
    }));
    const by = (['search', 'filters'] as const).filter((why) => missed.some((row) => row[why]));
    return {
      rows: missed.filter(({ search, filters }) => search || filters).map(({ entry }) => entry),
      by: by.join(' and '),
    };
  }, [tellHidden, chosen, query, kindFilter, kinds]);
  useEffect(() => {
    if (tellHidden && !hidden.rows.length) setTellHidden(false);
  }, [tellHidden, hidden]);
  // Its button goes away with a message: the next step is Publish.
  const focusPublish = () =>
    article.current?.querySelector<HTMLButtonElement>('[data-review-publish]')?.focus();
  const includeNeeded = () => {
    const hashes = needed.map(({ hash }) => hash);
    useReviewQueue.getState().includeAll(hashes);
    useReviewQueue.getState().reveal(hashes);
    setTellHidden(true);
    focusPublish();
  };
  const clearFilters = () =>
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        next.delete('lang');
        return filterParams(next, list, kinds, '', '');
      },
      { replace: true },
    );
  const previewSelection = useMemo(() => {
    if (!current || current.part || current.lane || !data?.bundle.globalsPending || !entries)
      return undefined;
    const hashes = new Set(chosen.map(({ tooltip }) => tooltip.hash));
    const preview = hashes.has(current.tooltip.hash) ? chosen : [...chosen, current];
    for (const { global } of neededGlobals(preview, entries, data))
      if (!global.unpublishable && !inFlight.has(global.tooltip.hash))
        hashes.add(global.tooltip.hash);
    return hashes;
  }, [chosen, current, data, entries, inFlight]);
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
  const replay = (step: 'undo' | 'redo') => {
    if (pushing) return;
    const key = useReviewQueue.getState()[step](inFlight);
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
    setRefused(undefined);
    setTellHidden(false);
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
      const { picked, needed } = withNeededGlobals(chosen, entries, inFlight, data);
      const inputs = publisher ? planReviewedPublish(picked, entries, data, inFlight) : undefined;
      setConfirming({ entries: picked, data, account, inputs, needed });
    } catch (reason) {
      if (reason instanceof ChangesNeeded)
        setRefused({ data, chosen, reason, standing: standingOf(reason.rows) });
      else setError(errorMessage(reason));
    }
  }
  // A confirmation belongs to the saved snapshot and account that opened it.
  useEffect(() => {
    if (
      !confirming ||
      (confirming.data === data &&
        confirming.account === account &&
        // Every confirmed translation is still one of this account's rows.
        (confirming.lanes ?? []).every((entry) => list.includes(entry)))
    )
      return;
    setConfirming(undefined);
    setError(
      'The list changed while the publish was being confirmed. Review it and publish again.',
    );
  }, [confirming, data, account, list]);

  const [impactResult, setImpactResult] = useState<{
    scope: NonNullable<typeof confirming>;
    value?: PublishImpact;
    error?: string;
    progress?: string;
  }>();
  useEffect(() => {
    if (!confirming?.inputs) return;
    const controller = new AbortController();
    const { inputs, entries, data } = confirming;
    // Paint the existing confirmation before hashing the selection or contacting the runner.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        void inspectReviewedPublish(inputs, entries, data, controller.signal, (progress) => {
          if (!controller.signal.aborted) setImpactResult({ scope: confirming, progress });
        }).then(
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
        return [rowKey(entry), rowWord(entry, version, result)] as const;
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
  const navigate = useNavigate();
  // E: the selected change's editor link (the same target as its "Open in editor").
  const openEditor = () => {
    if (current) void navigate(editorPath(current));
  };
  const actions = useRef({
    decide,
    skip,
    replay,
    askToPublish,
    selectIndex,
    raw,
    setRaw,
    pause,
    openEditor,
  });
  actions.current = {
    decide,
    skip,
    replay,
    askToPublish,
    selectIndex,
    raw,
    setRaw,
    pause,
    openEditor,
  };
  const committedView = useRef(view);
  useLayoutEffect(() => {
    committedView.current = view;
  }, [view]);
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || workspaceShortcutsBlocked(event)) return;
      // The Saved list's keys never act on it while another view is shown.
      if (pushing || otherView.current) return;
      const past = historyKey(event);
      if (past) {
        event.preventDefault();
        if (!event.repeat) actions.current.replay(past);
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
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
      if (lower === 'u' || lower === 'y') {
        event.preventDefault();
        run.replay(lower === 'u' ? 'undo' : 'redo');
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
      if (lower === 'e') {
        event.preventDefault();
        run.openEditor();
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
    lanes: confirmedLanes,
  }: NonNullable<typeof confirming>) {
    setConfirming(undefined);
    useNewerSaves.getState().clear();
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
      await queuePublish(inputs, picked, reviewed, isMounted, approval);
    } else {
      const live = await publishReviewed(picked, reviewed, isMounted);
      if (!live)
        await showChanged(picked.map(({ tooltip, name }) => ({ hash: tooltip.hash, name }))).catch(
          () => {}, // The refusal is on the page already.
        );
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
  const unread = [...newerSaves].filter(([hash]) => !selected.has(hash)).map(([, name]) => name);
  const savedFromDrafts = useSavedFromDrafts(subview === 'saved' ? list : noEntries).filter(
    ({ tooltip, unpublishable, savedVersion }) =>
      !unpublishable && savedVersion !== undefined && !inFlight.has(tooltip.hash),
  );
  // Half of a base/enhanced pair is included with the other half or not at all.
  const waitingPairs = pairs.filter(({ base, enhanced }) => {
    const waits = (hash: number) => list.some((row) => rowKey(row) === hash);
    const saved = (hash: number) => savedFromDrafts.some(({ tooltip }) => tooltip.hash === hash);
    return waits(base) !== waits(enhanced) && (saved(base) || saved(enhanced));
  });
  const fromDrafts = savedFromDrafts.filter(
    ({ tooltip: { hash } }) =>
      !waitingPairs.some(({ base, enhanced }) => hash === base || hash === enhanced),
  );
  const allIncluded = fromDrafts.every((row) => chosen.includes(row));
  const globalsAhead = useMemo(
    () => !!data?.bundle.globalsPending && savedGlobalsAhead(data).size > 0,
    [data],
  );

  const switcher = <SubviewSwitch />;
  if (subview === 'drafts')
    return (
      <LoadBoundary what="drafts">
        <article className={styles.page} data-subview="drafts">
          <header className={styles.summary}>
            <h1 className={styles.readyStatus}>Review changes: drafts</h1>
            {switcher}
            <Suspense
              fallback={
                // Keeps the line's place on a phone until the counts are there.
                <span className={styles.summaryEnd}>
                  <button type="button" disabled>
                    Refresh
                  </button>
                </span>
              }
            >
              <DraftsHeader phone={phone} />
            </Suspense>
          </header>
          <Suspense fallback={<p className={styles.note}>Loading drafts…</p>}>
            <DraftsMain phone={phone} />
          </Suspense>
        </article>
      </LoadBoundary>
    );
  if (subview === 'batches' && BatchesMain && BatchesHeader)
    return (
      <LoadBoundary what="batches">
        <article className={styles.page} data-subview="batches">
          <header className={styles.summary}>
            <h1 className={styles.readyStatus}>Review changes: batches</h1>
            {switcher}
            <Suspense
              fallback={
                // Keeps the line's place on a phone until the counts are there.
                <span className={styles.summaryEnd}>
                  <button type="button" disabled>
                    Refresh
                  </button>
                </span>
              }
            >
              <BatchesHeader />
            </Suspense>
          </header>
          <Suspense fallback={<p className={styles.note}>Loading batches…</p>}>
            <BatchesMain phone={phone} />
          </Suspense>
        </article>
      </LoadBoundary>
    );

  const past = mayPublish && (
    <>
      <button
        type="button"
        title="Undo (U, Ctrl+Z)"
        disabled={!decisions.length || pushing}
        onClick={() => replay('undo')}
      >
        Undo <kbd>U</kbd>
      </button>
      <button
        type="button"
        title="Redo (Y, Ctrl+Y, Ctrl+Shift+Z)"
        disabled={!undone.length || pushing}
        onClick={() => replay('redo')}
      >
        Redo <kbd>Y</kbd>
      </button>
    </>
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
      {(lacking || hidden.rows.length > 0) && (
        <p className={styles.needed} data-blocked={lacking || undefined}>
          {lacking && (
            <span role="alert">
              <b>Not published yet.</b> {includeText(needed)}{' '}
              {needed.length > 0 && (
                <button
                  type="button"
                  data-review-include-needed
                  disabled={pushing || refreshing}
                  onClick={includeNeeded}
                >
                  {needed.length === 1
                    ? 'Include it'
                    : `Include all ${count.format(needed.length)}`}
                </button>
              )}{' '}
              {asked?.held.join(' ')}{' '}
            </span>
          )}
          {hidden.rows.length > 0 && (
            <span role="status">
              {count.format(hidden.rows.length)} included{' '}
              {hidden.rows.length === 1 ? 'change is' : 'changes are'} hidden by your {hidden.by}.{' '}
              <button
                type="button"
                className={styles.textButton}
                disabled={refreshing}
                onClick={() => {
                  useReviewQueue.getState().reveal(hidden.rows.map(({ tooltip }) => tooltip.hash));
                  clearFilters();
                  focusPublish();
                }}
              >
                Clear filters
              </button>
            </span>
          )}
        </p>
      )}
      {pushError && <p role="alert">{pushError}</p>}
      {notice && <p role="status">{notice}</p>}
      {unread.length > 0 && <p role="status">{newerSavesText(unread)}</p>}
      {savedFromDrafts.length > 0 && mayPublish && (
        <p role="note">
          {count.format(savedFromDrafts.length)} saved from Drafts.{' '}
          <button
            type="button"
            className={styles.textButton}
            disabled={pushing || refreshing || allIncluded}
            onClick={() => {
              const hashes = fromDrafts.map(({ tooltip }) => tooltip.hash);
              useReviewQueue.getState().includeAll(hashes);
              useReviewQueue.getState().reveal(hashes);
              setTellHidden(true);
              focusPublish();
            }}
          >
            {allIncluded ? 'All included' : `Include all ${count.format(fromDrafts.length)}`}
          </button>
          {waitingPairs.map((pair) => ` ${enhancedPairPublishMessage(pair)}`)}
        </p>
      )}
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
            className={styles.textButton}
            data-perf-navigation="true"
            onClick={clearFilters}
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
              <Link to={editorPath(current)} title={`${editorLabel(current)} (E)`}>
                {editorLabel(current)} ↗<kbd>E</kbd>
              </Link>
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
              raw={raw}
              onRetry={retry}
            />
            {!phone && (
              <span className={styles.rawToggle} title="Rendered or Raw (R)">
                <RawSwitch />
              </span>
            )}
          </div>
          <footer className={styles.bar} aria-label="Decide" data-decision-bar>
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
                  {past}
                  {restore}
                </More>
              </>
            ) : (
              past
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
