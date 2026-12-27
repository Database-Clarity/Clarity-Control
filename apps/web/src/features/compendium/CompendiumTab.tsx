import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { CompendiumPage, compendiumPaneState } from './CompendiumPage';
import { CompendiumViews } from './CompendiumViews';
import {
  resolveAlias,
  showcaseTooltipHash,
  type CompendiumData,
  type Tooltip,
} from '@clarity/core';
import { apiUrl } from '../../services/api';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import { bundleUrl } from '../../services/bundle';
import { compendiumDataUrl } from '../../services/compendium';
import { openDraftSaveReview, saveableDraftCount } from '../../services/save/openReview';
import { useSaveState } from '../../services/save/state';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { itemFor } from '../navigation/catalog';
import { editorPath } from '../queue/editorPath';
import {
  SkeletonBlock,
  SkeletonLine,
  SkeletonRegion,
  SkeletonRows,
  SkeletonStatus,
  useSkeletonVisible,
} from '../../ui/Skeleton';
import { workspaceShortcutsBlocked } from '../../ui/interaction';
import { approvalEvidence, approvedLink, retainedApprovalChanges } from './approvalEvidence';
import { useAdvanceSetting } from './advanceSetting';
import { candidateBlocks } from './candidateBlocks';
import { CompendiumActionBar } from './CompendiumActionBar';
import { CompendiumDetail } from './CompendiumDetail';
import { EarlierChoices, SharedLoadError, SharedSaveError } from './SharedDecisionNotices';
import {
  useCanShareDecisions,
  useSharedDecisions,
  useSharedDecisionsSettled,
  useSharedSaves,
  useWhyNotShared,
  type SharedKind,
} from './sharedDecisions';
import { LinkPicker } from './LinkPicker';
import { PickerStage } from './PickerStage';
import { decidedKinds, openKinds, parseShow, queueCounts, type QueueRow } from './queueRows';
import { useCompendiumQueueStore } from './queueStore';
import {
  asideKinds,
  buildQueue,
  nextOpenRow,
  pinnedQueueHash,
  type CategoryInfo,
  type QueueFilters,
} from './queueView';
import { advanceHash, recordDecision, restoreDecision, restoreLink } from './rapidReview';
import { entryEvidence, mayDraftLink, reviewEvidence } from './reviewQueue';
import { progressKey, sourceFingerprint, type ReviewProgress } from './reviewProgress';
import {
  preparedDecisions,
  preparedEvidence,
  preparedProposals,
  preparedQueueRows,
  reviewedEntries,
} from './reviewViewCache';
import { researchSuggestions } from './researchSuggestions';
import type { CompendiumSuggestion } from './suggestions';
import { confirmCompendiumSelection } from './selection';
import { useCompendiumStore } from './store';
import { useDisplayMatches } from './useDisplayMatches';
import { lastEditorEntry } from './editorEntry';
import { earlyEntry } from './reviewViewCache';
import { useProposals } from './useProposals';
import { useReviewProgress } from './useReviewProgress';
import { groupManifestItems } from './manifestItems';
import styles from './CompendiumTab.module.scss';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import { ErrorAlert } from '../../ui/LoadBoundary';

const number = new Intl.NumberFormat('en');
const noHints: CompendiumSuggestion[] = [];
const noEntries: ReturnType<typeof reviewedEntries> = [];
type StageLink = NonNullable<Tooltip['compendium']>;

// Opening or closing the picker stage changes none of the detail's props, so the entry behind
// the stage is not rendered again (nor its blocks rebuilt) for either.
const Detail = memo(CompendiumDetail);

/**
 * The stage's picker. Rendered only while the stage is open (PickerStage keeps a closed stage's
 * contents as they were), so the research hints are computed when the picker is first used.
 */
function StagePicker({
  hints,
  ...props
}: Omit<Parameters<typeof LinkPicker>[0], 'suggestions'> & { hints(): CompendiumSuggestion[] }) {
  return <LinkPicker {...props} suggestions={hints()} />;
}

type Undo = {
  /** The entry's decision on this device before. */
  local: ReviewProgress['decisions'][string] | undefined;
  hash: number;
  links: { base: import('@clarity/core').Tooltip; before: unknown; after: unknown }[];
  revision: string;
  /** A decision that applies to everyone: what stood before it. */
  shared?: { before: SharedKind | null };
};

/** The Compendium tab: the review queue's detail, decisions, and header counts. */
export function CompendiumTab() {
  const editor = useDataStore((state) => state.data);
  const { data, load, error } = useCompendiumStore();
  const { user, loading: authLoading } = useAuthStore();
  const drafts = useDraftStore((state) => state.drafts);
  const [params] = useSearchParams();
  // The entry this open shows: the route's, else the tooltip last open in the editor (used only
  // when it needs review). Its review arrives ahead of the catalog's model.
  const routeHash = hashOf(params);
  const [editorEntry] = useState(lastEditorEntry);
  const editorHash =
    editorEntry !== undefined && editor ? resolveAlias(editorEntry, editor.aliases) : undefined;
  const display = useDisplayMatches(
    editor,
    data,
    drafts,
    user?.id,
    undefined,
    routeHash ?? editorHash,
  );
  const prepared = display.reviewPrepared;
  useEffect(() => {
    void load();
  }, [load]);
  const storageKey = useMemo(
    () => progressKey(`${bundleUrl}|${compendiumDataUrl}`, apiUrl ?? 'read-only', user?.id),
    [user?.id],
  );
  const sourceReady = !!editor && !!data && !authLoading;
  const ready = sourceReady && (!!prepared || typeof Worker === 'undefined');
  const early = sourceReady && !ready && !!display.review;
  // The queue beside it waits for the same data: it says so too, and does not load for ever.
  const publishQueue = useCompendiumQueueStore((state) => state.publish);
  const failure = ready ? undefined : error || display.error;
  // Two frames of grace (the shared rule): a current entry that arrives by then never shows it.
  const showSkeleton = useSkeletonVisible(!ready && !early && !failure, 'tab', true);
  useEffect(() => {
    if (!failure) return;
    publishQueue({ error: failure });
    return () => publishQueue({ error: undefined });
  }, [failure, publishQueue]);
  // The linked-sources view keeps the review workspace mounted (it renders nothing there): the
  // queue beside it stays listed instead of loading forever, and Back to the queue rebuilds nothing.
  const linked = params.get('tab') === 'linked';
  const relink = !linked && params.get('relink') === '1' ? routeHash : undefined;
  const phone = useMedia(phoneQuery);
  return (
    <article className={styles.tab} aria-label={linked ? 'Source changes' : 'Compendium review'}>
      {phone && (
        <div className={styles.views}>
          <CompendiumViews />
        </div>
      )}
      {error && <ErrorAlert error={error} onRetry={() => void load(true)} />}
      {display.error && <ErrorAlert error={display.error} />}
      {linked && editor && <CompendiumPage />}
      {relink !== undefined && editor ? (
        <RelinkEntry key={relink} hash={relink} editor={editor} source={data} />
      ) : editor && data && (ready || early) && !showSkeleton ? (
        <Workspace
          key={storageKey}
          storageKey={storageKey}
          editor={editor}
          source={data}
          prepared={prepared}
          guidance={display.local}
          review={ready ? undefined : display.review}
          editorHash={editorHash}
          linked={linked}
        />
      ) : (
        !failure &&
        !linked && (
          <SkeletonStatus>
            <div className={styles.loading}>
              <SkeletonRows count={1} columns={[40, 30, 10]} rowHeight="1.75rem" />
              <SkeletonBlock />
            </div>
          </SkeletonStatus>
        )
      )}
    </article>
  );
}

/** Editor handoff can target a saved link that the review queue omits. */
function RelinkEntry({
  hash,
  editor,
  source,
}: {
  hash: number;
  editor: EditorData;
  source: CompendiumData | null;
}) {
  const { user, loading } = useAuthStore();
  const hydrated = useDraftStore((state) => state.hydrated);
  const draft = useDraftStore((state) => state.drafts[hash]);
  const base = editor.bundle.tooltips[hash] ?? draft?.base;
  const link = (draft ? draft.next : base)?.compendium;
  const item = itemFor(hash, editor);
  const name = item?.name ?? base?.custom?.name ?? String(hash);
  const category = item?.categoryId ?? 'other';
  const navigate = useNavigate();
  const { state } = useLocation();
  const path = editorPath(hash, editor);
  const back = () => {
    if (state?.relinkFromEditor === true) navigate(-1);
    else navigate(path, { replace: true, state: compendiumPaneState });
  };
  if (loading || !hydrated) return null;
  const canEdit = mayDraftLink(user?.role, !!apiUrl, hydrated, false);
  return (
    <section className={styles.emptyState} aria-label={`${link ? 'Relink' : 'Link'} ${name}`}>
      <Link to={path} state={compendiumPaneState}>
        Return to editor
      </Link>
      {hash === showcaseTooltipHash ? (
        <p>The Feature showcase uses its own English text.</p>
      ) : !canEdit ? (
        <p>Sign in as an editor to {link ? 'relink' : 'link'}.</p>
      ) : !base ? (
        <p>This tooltip is not in the editor data.</p>
      ) : source ? (
        <PickerStage open onBack={back}>
          <StagePicker
            onBack={back}
            base={base}
            name={name}
            category={category}
            sourceLink={link}
            hints={() => researchSuggestions(hash, source, category, name)}
            onLinked={back}
          />
        </PickerStage>
      ) : null}
    </section>
  );
}

function hashOf(params: URLSearchParams) {
  const value = params.get('hash') ? Number(params.get('hash')) : undefined;
  return value !== undefined && Number.isSafeInteger(value) ? value : undefined;
}

function loadRestored(scopeKey: string) {
  try {
    const raw = localStorage.getItem(scopeKey);
    const value: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(value) || !value.every((hash) => Number.isSafeInteger(hash)))
      throw new Error('Invalid stored restore list');
    return { hashes: new Set<number>(value), error: '' };
  } catch {
    return {
      hashes: new Set<number>(),
      error: 'Could not load restored scope from local storage.',
    };
  }
}

function Workspace({
  editor,
  source,
  storageKey,
  prepared,
  guidance,
  review,
  editorHash,
  linked,
}: {
  editor: EditorData;
  source: CompendiumData;
  storageKey: string;
  prepared?: ReturnType<typeof useDisplayMatches>['reviewPrepared'];
  guidance?: ReturnType<typeof useDisplayMatches>['local'];
  /** The current entry's review while the catalog's model is still on its way. */
  review?: ReturnType<typeof useDisplayMatches>['review'];
  /** The tooltip last open in the editor: an open without `hash` starts on it when it needs review. */
  editorHash?: number;
  /** The linked-sources view is open: publish the queue, render nothing, take no keys. */
  linked: boolean;
}) {
  const { progress, update, error: progressError } = useReviewProgress(storageKey);
  const [params, setParams] = useSearchParams();
  // A timer or listener set up in an earlier render must not write back that render's URL: a
  // search typed or a row tapped since then would be undone.
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const { drafts, hydrated } = useDraftStore();
  const user = useAuthStore((state) => state.user);
  const locked = useSaveState((state) => state.locked);
  const toggled = useCompendiumQueueStore((state) => state.toggled);
  const publish = useCompendiumQueueStore((state) => state.publish);
  const advanceMs = useAdvanceSetting((state) => state.ms);

  // Rows excluded by rule come back with Re-include; the choice is remembered on this device.
  const scopeKey = `review-scope-restored:${bundleUrl}|${compendiumDataUrl}`;
  const [scope, setScope] = useState(() => loadRestored(scopeKey));
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  // Without a worker the tab matches on this thread; with one, the evidence is the worker's.
  const evidence = useMemo(
    () =>
      prepared
        ? preparedEvidence(prepared, drafts, editor, source)
        : typeof Worker === 'undefined'
          ? reviewEvidence(editor, source, drafts, sourceFingerprint(source.tabs))
          : undefined,
    [editor, source, drafts, prepared],
  );
  const entries = useMemo(
    () => (evidence ? reviewedEntries(evidence, progress) : noEntries),
    [evidence, progress],
  );
  const entryByHash = useMemo(
    () => new Map(entries.map((entry) => [entry.hash, entry])),
    [entries],
  );
  const { proposals: core, loading: matching, error: proposalError } = useProposals(editor, source);
  const proposals = useMemo(
    () => (prepared ? preparedProposals(prepared, core) : core),
    [core, prepared],
  );
  const categories = useMemo(
    () =>
      new Map<string, CategoryInfo>(
        editor.categories.map((category) => [
          category.id,
          { id: category.id, label: category.label, order: category.order ?? 9999 },
        ]),
      ),
    [editor.categories],
  );
  const shared = useSharedDecisions();
  const canShare = useCanShareDecisions();
  const whyNot = useWhyNotShared();
  const modelReady = useSharedDecisionsSettled() && !!evidence && (!matching || !!proposalError);
  const rows = useMemo(
    () =>
      modelReady
        ? preparedQueueRows(
            entries,
            prepared,
            proposals,
            source,
            scope.hashes,
            shared,
            categories,
            retainedApprovalChanges(editor, source),
            guidance,
          )
        : null,
    [
      modelReady,
      entries,
      prepared,
      proposals,
      source,
      scope.hashes,
      shared,
      categories,
      editor,
      guidance,
    ],
  );
  const counts = useMemo(() => queueCounts(rows ?? []), [rows]);

  const filters: QueueFilters = {
    show: parseShow(params.get('show')),
    query: params.get('q') ?? '',
    group: params.get('group') ?? '',
  };
  const routeHash = hashOf(params);
  // The current entry ahead of the model; its actions wait for the model (they need the queue).
  const early = useMemo(
    () =>
      review && !rows
        ? earlyEntry(review, editor, drafts, source, scope.hashes, shared, progress, guidance)
        : undefined,
    [review, rows, editor, drafts, source, scope.hashes, shared, progress, guidance],
  );
  // Without `hash`, the editor's tooltip is the current entry when it is open work; the URL
  // takes it (below), so the list highlights it once ready and nothing moves.
  // With the model already there, it is settled now: no second render of the whole workspace.
  const [startHash, setStartHash] = useState(() => {
    if (routeHash !== undefined || editorHash === undefined) return undefined;
    const row = rows?.find((candidate) => candidate.hash === editorHash);
    return rows && !(row && openKinds.includes(row.kind)) ? undefined : editorHash;
  });
  const startRow =
    startHash === undefined
      ? undefined
      : rows
        ? rows.find((row) => row.hash === startHash)
        : early?.row.hash === startHash
          ? early.row
          : undefined;
  const startsOnEditor = routeHash === undefined && !!startRow && openKinds.includes(startRow.kind);
  const currentHash = startsOnEditor ? startHash : routeHash;
  const currentRow =
    currentHash === undefined ? undefined : rows?.find((row) => row.hash === currentHash);
  const pinnedHash = pinnedQueueHash(currentRow, filters);
  const model = useMemo(
    () =>
      buildQueue({
        rows: rows ?? [],
        filters,
        categories,
        toggled,
        hash: pinnedHash,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, filters.show, filters.query, filters.group, categories, toggled, pinnedHash],
  );
  const selected = rows
    ? (currentRow ?? model.steps[0])
    : early && early.row.hash === currentHash
      ? early.row
      : undefined;
  const selectedEntry = rows
    ? selected && entryByHash.get(selected.hash)
    : selected && early?.entry;
  const stepIndex = selected ? model.steps.findIndex((row) => row.hash === selected.hash) : -1;
  const canEdit = mayDraftLink(user?.role, !!apiUrl, hydrated, locked);

  // ---- selection ----
  // `searches` are the URL at the decision and the URL holding the decided entry (the router may
  // apply the hold a render later); any other URL (a search, a filter, a row tapped in the queue,
  // Back) is the user going elsewhere, which cancels the move.
  const [pending, setPending] = useState<{
    from: number;
    next?: QueueRow;
    token: number;
    searches: string[];
  }>();
  const pendingTimer = useRef<ReturnType<typeof setTimeout>>();
  const [highlight, setHighlight] = useState(-1);
  const [picker, setPicker] = useState(false);
  const closePicker = useCallback(() => setPicker(false), []);
  const [message, setMessage] = useState('');
  const [undo, setUndo] = useState<Undo>();
  const clearPending = useCallback(() => {
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    pendingTimer.current = undefined;
    setPending(undefined);
  }, []);
  useEffect(() => () => clearTimeout(pendingTimer.current), []);
  const select = useCallback(
    (hash: number | undefined, mode: 'replace' | 'push' = 'replace') => {
      clearPending();
      setPicker(false);
      const next = new URLSearchParams(paramsRef.current);
      next.delete('tab');
      if (hash === undefined) next.delete('hash');
      else next.set('hash', String(hash));
      setParams(next, { replace: mode === 'replace' });
    },
    [setParams, clearPending],
  );
  const search = params.toString();
  useEffect(() => {
    if (pending && !pending.searches.includes(search)) clearPending();
  }, [pending, search, clearPending]);
  // The open's starting entry is settled once: the URL holds it, or it is not open work (the
  // model's first row then, as before), or the user chose another entry.
  useEffect(() => {
    if (startHash === undefined) return;
    if (linked || routeHash !== undefined || (rows && !startsOnEditor)) {
      setStartHash(undefined);
      return;
    }
    if (!startsOnEditor) return;
    // After the entry is painted: writing history is a slow synchronous call (~30 ms), and this
    // effect runs inside the tab click's commit.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => select(startHash));
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [startHash, startsOnEditor, routeHash, rows, linked, select]);

  // Publish the model the left column renders; selection and filters travel in the URL.
  const restoreScope = useCallback(
    (hash: number) => {
      if (scopeRef.current.hashes.has(hash)) return;
      const hashes = new Set(scopeRef.current.hashes);
      hashes.add(hash);
      let failure = '';
      try {
        localStorage.setItem(scopeKey, JSON.stringify([...hashes]));
      } catch {
        failure = 'Could not save restored scope to local storage.';
      }
      setScope({ hashes, error: failure });
    },
    [scopeKey],
  );
  const reopen = useRef<(hash: number) => void>();
  reopen.current = (hash) => {
    const entry = entryByHash.get(hash);
    if (entry) update((state) => recordDecision(state, hash, entryEvidence(entry), 'open'));
  };
  const reinclude = useCallback(
    (row: QueueRow) => {
      if (row.excluded === 'rule') restoreScope(row.hash);
      else {
        // An earlier choice on this device must not take over what is cleared for everyone.
        if (row.excluded) reopen.current?.(row.hash);
        if (row.excluded !== 'local') useSharedSaves.getState().set([row.hash], null);
      }
      setMessage(`${row.name}: back in the queue.`);
    },
    [restoreScope],
  );
  useEffect(() => {
    publish({
      rows,
      counts,
      categories,
      model,
      selected: selected?.hash,
      reinclude: rows ? reinclude : undefined,
      error: proposalError,
    });
  }, [publish, rows, counts, categories, model, selected?.hash, reinclude, proposalError]);
  useEffect(
    () => () => publish({ rows: null, selected: undefined, reinclude: undefined }),
    [publish],
  );

  // ---- the selected entry's evidence ----
  const decision =
    selected && (rows ? preparedDecisions(prepared).get(selected.hash) : early?.decision);
  const proposal = selected && (rows ? proposals.get(selected.hash) : early?.proposal);
  const manifestItems = useMemo(
    () =>
      selected ? (groupManifestItems(editor.items, editor.aliases).get(selected.hash) ?? []) : [],
    [selected, editor.items, editor.aliases],
  );
  // The entry's research hints, computed once per entry on first use: as blocks for entries
  // without a proposal, and as the picker's suggested places for every entry.
  const hintHash = selected?.hash;
  const hintCategory = selectedEntry?.category;
  const hintName = selectedEntry?.name;
  const hintsFor = useMemo(() => {
    let hints: CompendiumSuggestion[] | undefined;
    return () =>
      (hints ??=
        hintHash !== undefined && hintCategory !== undefined && hintName !== undefined
          ? researchSuggestions(hintHash, source, hintCategory, hintName)
          : noHints);
  }, [hintHash, hintCategory, hintName, source]);
  const blockHints =
    selected && (selected.kind === 'candidates' || selected.kind === 'none') ? hintsFor() : noHints;
  const blocks = useMemo(() => {
    if (!selected) return [];
    const changed =
      selected.kind === 'changed' && selectedEntry
        ? (selectedEntry.next.compendium ?? approvedLink(selectedEntry))
        : undefined;
    return candidateBlocks({ decision, proposal, source, changed, hints: blockHints });
  }, [selected, selectedEntry, decision, proposal, source, blockHints]);
  const approved = useMemo(() => {
    if (selected?.kind !== 'changed' || !selectedEntry || !blocks[0]) return undefined;
    return (
      selectedEntry.next.compendium?.snapshot ??
      approvalEvidence(selected.hash, selectedEntry.name, selectedEntry.category, blocks[0].match)
    );
  }, [selected, selectedEntry, blocks]);
  // The proposal is highlighted by default; a fuzzy candidate needs an explicit choice.
  const selectedHash = selected?.hash;
  useEffect(() => {
    setHighlight(blocks[0]?.origin === 'proposal' ? 0 : -1);
    setMessage('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedHash, blocks.length]);
  const block = blocks[highlight];

  // ---- decisions ----
  // Decisions record against the model's evidence and move along its queue: none before it.
  const openForDecision =
    !!rows && !!selected && (openKinds.includes(selected.kind) || selected.kind === 'skipped');
  const advanceFrom = (row: QueueRow) => {
    const next = nextOpenRow(model.steps, row.hash);
    // The decided entry stays open (and listed) until the move, so the pause shows what happened.
    const before = paramsRef.current.toString();
    const held = new URLSearchParams(paramsRef.current);
    if (routeHash !== row.hash) {
      held.set('hash', String(row.hash));
      setParams(held, { replace: true });
    }
    if (advanceMs === 0) {
      select(next?.hash);
      return;
    }
    if (pendingTimer.current) clearTimeout(pendingTimer.current);
    setPending({ from: row.hash, next, token: Date.now(), searches: [before, held.toString()] });
    pendingTimer.current = setTimeout(() => {
      pendingTimer.current = undefined;
      setPending(undefined);
      select(next?.hash);
    }, advanceMs);
  };
  const snapshot = (hash: number, links: Undo['links'] = [], shared?: Undo['shared']) =>
    setUndo({
      local: progress.decisions[hash],
      hash,
      links,
      revision: editor.bundle.sourceCommit,
      shared,
    });
  const canDecide = openForDecision && !pending;
  // A linked entry has a match: only its source can need attention.
  const canMarkNoMatch = canDecide && canShare && !selectedEntry?.next.compendium;
  const decide = (kind: 'skipped' | SharedKind) => {
    if (!selected || !selectedEntry || !canDecide) return;
    if (kind === 'skipped') {
      snapshot(selected.hash);
      update((state) => recordDecision(state, selected.hash, entryEvidence(selectedEntry), kind));
      setMessage(`${selected.name}: skipped on this device.`);
    } else {
      if (kind === 'no-match' ? !canMarkNoMatch : !canShare) return;
      snapshot(selected.hash, [], { before: shared.get(selected.hash)?.kind ?? null });
      useSharedSaves.getState().set([selected.hash], kind);
      setMessage(
        `${selected.name}: ${kind === 'no-match' ? 'no match yet' : 'not needed'}, for everyone.`,
      );
    }
    advanceFrom(selected);
  };
  const canConfirm =
    canEdit && openForDecision && !picker && !pending && !!block?.link && block.origin !== 'hint';
  const confirm = () => {
    if (!canConfirm || !selected || !selectedEntry || !block?.link) return;
    const link = block.link;
    snapshot(selected.hash, [
      { base: selectedEntry.base, before: selectedEntry.next.compendium, after: link },
    ]);
    useDraftStore
      .getState()
      .updateDraft(selectedEntry.base, (next) => ({ ...next, compendium: link }));
    update((state) => recordDecision(state, selected.hash, entryEvidence(selectedEntry), 'open'));
    setMessage(`${selected.name}: link drafted, not saved.`);
    advanceFrom(selected);
  };
  const canUndo =
    !!undo && !locked && !(undo.links.length > 0 && !canEdit) && !(undo.shared && !canShare);
  const undoLast = () => {
    if (!undo || !canUndo) return;
    if (
      undo.revision !== editor.bundle.sourceCommit ||
      undo.links.some(
        ({ base, before, after }) =>
          !restoreLink(
            useDraftStore.getState().drafts[base.hash]?.next ??
              editor.bundle.tooltips[base.hash] ??
              base,
            before as never,
            after as never,
          ),
      )
    ) {
      setMessage('Cannot undo: this link or saved data changed. Inspect the draft first.');
      return;
    }
    useDraftStore.getState().updateDrafts(
      undo.links.map(({ base, before, after }) => ({
        base,
        update: (next) => restoreLink(next, before as never, after as never)!,
      })),
    );
    update((state) => restoreDecision(state, undo.hash, undo.local));
    if (undo.shared) useSharedSaves.getState().set([undo.hash], undo.shared.before);
    select(undo.hash);
    setUndo(undefined);
    setMessage('Last decision undone.');
  };

  // ---- keyboard ----
  const handlers = useRef({ confirm, decide, undoLast, select });
  handlers.current = { confirm, decide, undoLast, select };
  const ready = !!rows;
  const keyState = useRef({ model, selected, stepIndex, blocks, pending, picker, ready, linked });
  keyState.current = { model, selected, stepIndex, blocks, pending, picker, ready, linked };
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || workspaceShortcutsBlocked(event)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const state = keyState.current;
      if (state.linked) return;
      const target = event.target instanceof Element ? event.target : undefined;
      const typing = !!target?.closest('input, textarea, select, [contenteditable="true"]');
      const control = !!target?.closest('button, a[href], summary');
      const key = event.key;
      if (key === '/' && !typing) {
        const search = document.querySelector<HTMLInputElement>('[data-compendium-search]');
        if (search) {
          event.preventDefault();
          search.focus();
        }
        return;
      }
      if (typing) return;
      if (key === 'Escape') {
        if (state.picker) return;
        if (state.pending) {
          event.preventDefault();
          clearPending();
        }
        return;
      }
      if (state.picker) return;
      const lower = key.toLowerCase();
      const steps = state.model.steps;
      const move = (to: number) => {
        if (!steps.length) return;
        const row = steps[Math.max(0, Math.min(steps.length - 1, to))];
        event.preventDefault();
        handlers.current.select(row.hash);
      };
      if (state.pending && (key === 'Enter' || key === 'ArrowDown' || lower === 'j')) {
        // Advance now, once, to the entry the bar announced.
        event.preventDefault();
        const next = state.pending.next;
        if (pendingTimer.current) clearTimeout(pendingTimer.current);
        pendingTimer.current = undefined;
        setPending(undefined);
        handlers.current.select(next?.hash);
        return;
      }
      const index = state.stepIndex < 0 ? 0 : state.stepIndex;
      if (key === 'ArrowDown' || lower === 'j') return move(index + 1);
      if (key === 'ArrowUp' || lower === 'k') return move(index - 1);
      if (key === 'Home') return move(0);
      if (key === 'End') return move(steps.length - 1);
      if (key === 'PageDown') return move(index + 10);
      if (key === 'PageUp') return move(index - 10);
      if (state.pending) {
        // Never act on an entry the user has not seen yet.
        if (lower === 'u') {
          event.preventDefault();
          handlers.current.undoLast();
        } else if (['a', 'n', 'm', 's', 'p'].includes(lower) || (key >= '1' && key <= '9')) {
          event.preventDefault();
        }
        return;
      }
      if (key >= '1' && key <= '9') {
        if (Number(key) <= state.blocks.length) {
          event.preventDefault();
          setHighlight(Number(key) - 1);
        }
        return;
      }
      if (key === 'Enter' && !control) {
        event.preventDefault();
        handlers.current.confirm();
      } else if (lower === 'a') {
        event.preventDefault();
        handlers.current.confirm();
      } else if (lower === 'p' && state.selected && state.ready) {
        event.preventDefault();
        setPicker(true);
      } else if (lower === 'n') {
        event.preventDefault();
        handlers.current.decide('not-needed');
      } else if (lower === 'm') {
        event.preventDefault();
        handlers.current.decide('no-match');
      } else if (lower === 's') {
        event.preventDefault();
        handlers.current.decide('skipped');
      } else if (lower === 'u') {
        event.preventDefault();
        handlers.current.undoLast();
      }
    }
    // Typing in the queue search during the pause keeps the decided entry: the search commits to
    // the URL only after a short delay, which could land after the move.
    function input(event: Event) {
      const target = event.target instanceof Element ? event.target : undefined;
      if (keyState.current.pending && target?.closest('[data-compendium-search]')) clearPending();
    }
    window.addEventListener('keydown', keydown);
    window.addEventListener('input', input, true);
    return () => {
      window.removeEventListener('keydown', keydown);
      window.removeEventListener('input', input, true);
    };
  }, [clearPending]);

  // ---- stable props for the detail and the stage, so toggling the picker re-renders neither ----
  const beforeLinked = (link: StageLink) => {
    if (selected && selectedEntry)
      snapshot(selected.hash, [
        { base: selectedEntry.base, before: selectedEntry.next.compendium, after: link },
      ]);
  };
  const linkedNow = () => {
    if (!selected || !selectedEntry) return;
    update((state) => recordDecision(state, selected.hash, entryEvidence(selectedEntry), 'open'));
    setPicker(false);
    setMessage(`${selected.name}: link drafted, not saved.`);
    advanceFrom(selected);
  };
  const stage = useRef({ beforeLinked, linked: linkedNow });
  stage.current = { beforeLinked, linked: linkedNow };
  const onBeforeLinked = useCallback((link: StageLink) => stage.current.beforeLinked(link), []);
  const onLinked = useCallback(() => stage.current.linked(), []);
  const stageBase: Tooltip | undefined = selectedEntry?.base;
  const stagePicker = useMemo(
    () =>
      hintHash !== undefined &&
      stageBase &&
      hintName !== undefined &&
      hintCategory !== undefined ? (
        <StagePicker
          key={hintHash}
          onBack={closePicker}
          base={stageBase}
          name={hintName}
          category={hintCategory}
          hints={hintsFor}
          readOnly={!canEdit}
          onBeforeLinked={onBeforeLinked}
          onLinked={onLinked}
        />
      ) : null,
    [
      hintHash,
      stageBase,
      hintName,
      hintCategory,
      hintsFor,
      canEdit,
      onBeforeLinked,
      onLinked,
      closePicker,
    ],
  );
  const steps = model.steps;
  const onStep = useCallback(
    (direction: -1 | 1) => {
      const to = steps[Math.max(0, stepIndex) + direction];
      if (to) select(to.hash);
    },
    [steps, stepIndex, select],
  );
  const onReinclude = useCallback(() => {
    if (selected) reinclude(selected);
  }, [selected, reinclude]);
  const position = useMemo(
    () => (stepIndex >= 0 ? { index: stepIndex + 1, total: steps.length } : undefined),
    [stepIndex, steps.length],
  );

  // ---- render ----
  const draftCount = saveableDraftCount(drafts, editor);
  const earlier = useMemo(
    () => (canShare ? (rows ?? []).filter((row) => row.excluded === 'local') : []),
    [canShare, rows],
  );
  if (linked) return null;
  const linkTo = (show: string) => {
    const next = new URLSearchParams(params);
    next.set('show', show);
    next.delete('hash');
    return `?${next}`;
  };
  const filtered = filters.show !== 'open' || !!filters.query || !!filters.group;
  const empty = rows !== null && !selected;
  const mark = selected && shared.get(selected.hash);
  const accounts = editor.bundle.permissions.users;
  const readOnlyReason = canEdit ? undefined : 'Viewing only: sign in as an editor to link.';
  const categoryOf = (id: string) => categories.get(id)?.label ?? `Other: ${id}`;
  const fromEditor = model.items.some(
    (item) =>
      item.type === 'row' &&
      item.pinned &&
      item.row.hash === selected?.hash &&
      !decidedKinds.includes(item.row.kind),
  );
  return (
    <>
      <header className={styles.summary}>
        <h1 className="sr-only">Compendium</h1>
        {rows ? (
          <p className={styles.counts}>
            <Link to={linkTo('open')}>{number.format(counts.open)} to review</Link>
            {'\u00a0· '}
            <Link to={linkTo('matched')}>
              {number.format(counts.matched)} matched automatically
            </Link>
            {'\u00a0· '}
            <Link to={linkTo('not-needed')}>{number.format(counts.notNeeded)} not needed</Link>
            {counts.noMatch > 0 && (
              <>
                {'\u00a0· '}
                <Link to={linkTo('no-match')}>{number.format(counts.noMatch)} no match yet</Link>
              </>
            )}
          </p>
        ) : (
          // Counts need the whole queue: a placeholder, never zeros.
          // An invisible line of the same shape holds the counts' height wherever they wrap.
          <div className={`${styles.counts} ${styles.countsPending}`} aria-hidden="true">
            <span className={styles.countsShape}>
              <span className={styles.count}>000 to review</span>
              {'\u00a0· '}
              <span className={styles.count}>0,000 matched automatically</span>
              {'\u00a0· '}
              <span className={styles.count}>000 not needed</span>
            </span>
            <SkeletonRegion className={styles.countsBars}>
              <SkeletonLine width={60} />
              <SkeletonLine width={30} />
            </SkeletonRegion>
          </div>
        )}
        <button
          type="button"
          className={styles.save}
          disabled={!apiUrl || !user?.role || !draftCount || locked}
          onClick={openDraftSaveReview}
        >
          Save drafts ({draftCount})
        </button>
      </header>
      {(progressError || scope.error) && (
        <InlineAlert>{plainError(progressError || scope.error)}</InlineAlert>
      )}
      <SharedLoadError />
      <SharedSaveError />
      <EarlierChoices rows={earlier} />
      {/* Sign-in, not the queue, decides it: shown with the early entry too, so it never pushes it
          down; never before drafts hydrate (an editor would see it flash). */}
      {readOnlyReason && hydrated && (rows !== null || !!selected) && (
        <p className={styles.viewerNote}>{readOnlyReason}</p>
      )}
      {rows === null && !selected ? (
        <SkeletonStatus>
          <div className={styles.loading}>
            <SkeletonBlock />
          </div>
        </SkeletonStatus>
      ) : selected ? (
        <Detail
          row={selected}
          categoryLabel={categoryOf(selected.category)}
          position={position}
          manifest={manifestItems}
          currentText={selectedEntry?.next.text.en?.text}
          blocks={blocks}
          showDiagnostics={user?.role === 'maintainer'}
          highlight={highlight}
          onHighlight={setHighlight}
          source={source}
          approved={approved}
          change={
            selected.kind !== 'changed'
              ? undefined
              : selectedEntry?.next.compendium
                ? 'link'
                : 'approval'
          }
          outsideFilter={fromEditor}
          markedBy={
            mark?.by === undefined
              ? undefined
              : (accounts[mark.by]?.login ?? `GitHub user ${mark.by}`)
          }
          markedAt={mark?.at}
          whyNot={whyNot}
          onReinclude={rows && asideKinds.includes(selected.kind) ? onReinclude : undefined}
          onStep={onStep}
          stepDisabled={!rows}
        />
      ) : (
        <section className={styles.emptyState} aria-label="Nothing to show">
          {filtered ? (
            <p>
              Nothing matches. <Link to="?">Clear filters</Link>
            </p>
          ) : (
            <p>
              Nothing left to review · {number.format(counts.matched)} matched ·{' '}
              {number.format(counts.notNeeded)} not needed ·{' '}
              {counts.noMatch > 0 && `${number.format(counts.noMatch)} no match yet · `}
              <Link to="/">Open the Editor</Link>
            </p>
          )}
        </section>
      )}
      {empty ? null : (
        <CompendiumActionBar
          canConfirm={canConfirm}
          canPick={canEdit && !!rows && !!selected && selected.kind !== 'not-needed' && !pending}
          canDecide={canDecide}
          canMarkNotNeeded={canDecide && canShare}
          canMarkNoMatch={canMarkNoMatch}
          canUndo={canUndo}
          canShare={canShare}
          sharedReason={
            !canEdit || canShare
              ? undefined
              : user?.role === 'maintainer'
                ? 'Not needed and No match yet are turned off for now.'
                : 'Only maintainers set Not needed and No match yet.'
          }
          readOnlyReason={readOnlyReason}
          message={message}
          advancing={
            pending && {
              name: pending.next?.name ?? 'end of queue',
              ms: advanceMs,
              token: pending.token,
            }
          }
          onConfirm={confirm}
          onPick={() => setPicker(true)}
          onNotNeeded={() => decide('not-needed')}
          onNoMatch={() => decide('no-match')}
          onSkip={() => decide('skipped')}
          onUndo={undoLast}
        />
      )}
      {selected && selectedEntry && (
        <PickerStage open={picker} onBack={closePicker}>
          {stagePicker}
        </PickerStage>
      )}
    </>
  );
}

export { advanceHash, confirmCompendiumSelection };
