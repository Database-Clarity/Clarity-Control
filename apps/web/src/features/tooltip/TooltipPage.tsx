import { worklistAvailable } from '../queue/savedSources';
import { useSavedWorklists } from '../queue/worklists';
import { AddToWorklist, RemoveFromWorklist } from '../queue/WorklistsMenu';
import { SkeletonBoundary, useSkeletonVisible } from '../../ui/Skeleton';
import { loadingWorkspace } from './TooltipLoadingWorkspace';
import type { ScopedMarkupGlobals } from '../editor/markupScope';
import type { RawMarkupControl } from '../editor/ClarityEditor';
import { archiveCategoryLabel, archivedItemFor } from '../archive/archive';
import { AttachmentCategoryControl } from './AttachmentCategoryControl';
import {
  InactiveClarityEditor as ClarityEditor,
  InactiveHeaderControl,
  InactivePreviewNotice,
} from './InactiveEditor';
import { useCompendiumStore } from '../compendium/store';
import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { createStore, useStore, type StoreApi } from 'zustand';
import { addDraftReferences, replaceDraftBody } from '../editor/numbers/englishStructure';
import { isDraftUpdate, type EditorDraft } from '../../services/editorDrafts';
import { EditorView } from '@codemirror/view';
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  categoryMarkupType,
  resolveAlias,
  showcaseGlobals,
  showcaseTooltipHash,
  translationQueue,
  type Association,
  type Lang,
  type MarkupGlobals,
  type Tooltip,
} from '@clarity/core';
import { apiUrl } from '../../services/api';
import { unreadableMessage } from '../../services/bundle';
import { importGlobals, previewNumberGlobals } from '../../services/tooltipImports';
import { tooltipSourceCommit, useDataStore, type EditorData } from '../../stores/data';
import type { Drafts } from '../../services/draftStorage';
import { useDraftStore } from '../../stores/drafts';
import { usePausedForOtherTab, useConflictStore } from '../../stores/conflicts';
import { ConflictRows } from '../conflicts/ConflictRows';
import { previewDrafts } from '../conflicts/previewDrafts';
import { theirsLabel } from '../conflicts/rebase';
import type { CompareData } from '../conflicts/CompareView';
import { useAuthStore } from '../../stores/auth';
import {
  itemFor,
  canonicalHash,
  classifiedCategory,
  editorName,
  previewPiece,
  sharedPerkLabel,
  singleOwnerLabel,
  tooltipFor,
  variantHashes,
} from '../navigation/catalog';
import { previewPieceIcon } from '../navigation/groupIcons';
import { tooltipPath } from '../navigation/stepping';
import { ShellSlot } from '../navigation/ShellSlots';
import { useShellColumn } from '../navigation/ShellColumnContext';
import { useMarkupRow } from '../editor/markupRow/useMarkupRow';
import { tooltipTextSources } from '../editor/references';
import { corpusUsage } from '../editor/suggest/usage';
import type { TooltipTarget } from '../editor/referenceActions';
import { definitionPath } from '../editor/definitionPath';
import { PreviewColumn, type EnhancedView } from '../preview';
import { effectiveMode, type PreviewMode } from '../preview/previewMode';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import { isCoarsePointer } from '../../ui/focus';
import { compendiumVisit } from '../queue/compendiumVisit';
import { HistoryPanel } from '../history/HistoryPanel';
import { useSaveState } from '../../services/save/state';
import { AssociationsPanel } from '../associations/AssociationsPanel';
import { draftReferenceAdds } from '../associations/associations';
import { ManifestTextRow } from '../manifest/ManifestTextRow';
import { PanelRow } from '../../ui/PanelRow';
import { languageLabel } from '../../languageLabels';
import { editorAccess } from './access';
import { canEditLanguage, canPushLive } from '../auth/permissions';
import {
  DraftLoader,
  DraftSlot,
  similarLanguage,
  TranslationDraftActions,
  WithEditorDraft,
} from './DraftLoader';
import { defaultLanguage, withLanguage } from './language';
import { useRememberedWorkspaceLanguage } from './WorkspaceLanguage';
import { requireEnglish } from './requireEnglish';
import { publishedEnglish } from '../../services/publishedEnglish';
import { LanguageSummary } from './LanguageSummary';
import { EditorPaneHeader } from './EditorPaneHeader';
import { AiDraft, hasAiAccess } from '../ai/AiDraft';
import { applyProposal, hunksOf } from '../ai/hunks';
import { startProposal } from '../ai/hunkStore';
import { noteReasons, showNotes } from '../ai/notes';
import { useUpcoming } from './UpcomingSwitch';
import type { BatchDestination } from './batchDestination';
import batchStyles from './BatchDestination.module.scss';
import { QueueSlot, WorkThroughControl, leaveTarget } from '../queue/QueueControl';
import { queueLabel, queueSources } from '../queue/sources';
import { useWorkThrough } from '../queue/useQueue';
import { englishDiffFor } from '../translations/source';

import { TranslationBanner } from './TranslationBanner';
import bannerStyles from './TranslationBanner.module.scss';
import { TranslationSource } from './TranslationSource';
import { VariantWorkspace } from './VariantWorkspace';
import { CompendiumPanel } from '../compendium/CompendiumPanel';
import { SavedCompendiumPane } from '../compendium/SavedCompendiumPane';
import {
  categoriesWithEnhanced,
  editableOverrides,
  enhancedRender,
  enhancedVariants,
  isEnhancedPair,
  previewedVariants,
} from './variants';
import { groupedPerks } from './grouping';
import { groupDriftOf } from '../drift/groupDrift';
import { GroupRemoveControl } from './GroupRemoveControl';
import styles from './TooltipPage.module.scss';
import {
  endStep,
  jumpTo,
  mayRestOn,
  recordSteppingWorkspaceWork,
  settleStepping,
  steppingTargetHash,
  useSteppingActivity,
} from '../navigation/steppingActivity';
import { LivePreviewIdentity, previewIdentityFor } from '../preview/LivePreviewIdentity';
import { ReportsPane } from '../reports/pane/ReportsPane';
import {
  openCount,
  reportLanguages,
  seesReports,
  useReportsIndex,
  useReportsIndexLoader,
} from '../reports/pane/indexStore';

interface WorkspaceRoute {
  parameter?: string;
  search: URLSearchParams;
  /** The history entry's state: queue mode lives there (see queue/model). */
  state: unknown;
  setSearch: ReturnType<typeof useSearchParams>[1];
  navigate: ReturnType<typeof useNavigate>;
}
const StableWorkspace = memo(TooltipWorkspace);
// Neither follows the text being typed.
const StillManifestText = memo(ManifestTextRow);
const StillCompendium = memo(SteppingCompendium);

/** The entry whose preview was painted last. */
type PreviewPaint = StoreApi<{ hash: number }>;

/**
 * Whether the header already names another entry than `hash`, whose document is still on the page.
 * An element with `data-other-entry` then hides the entry's own text and keeps its place (see
 * TooltipPage.module.scss), so no old text is ever under the new name.
 */
const useOtherEntry = (hash: number, steps: boolean) =>
  useSteppingActivity((state) => {
    if (!steps || state.target === undefined) return false;
    const named = steppingTargetHash(state.target);
    // A global: its page is still to come.
    if (named === undefined) return true;
    const data = useDataStore.getState().data;
    return (data ? canonicalHash(named, data) : named) !== hash;
  });

/** The preview and the rows under it, in the shell's left column. */
function LeftStack({
  hash,
  steps,
  children,
}: {
  hash: number;
  steps: boolean;
  children: ReactNode;
}) {
  return (
    <div className={styles.leftStack} data-other-entry={useOtherEntry(hash, steps) || undefined}>
      {children}
    </div>
  );
}

/**
 * A panel that pauses while the page steps, told by its `flag` prop. It asks for that itself, so
 * the start and the end of a gesture do not render the whole workspace: a step renders it once,
 * for its document. `steps` is false on an embedded page (the Archive's detail).
 */
function pausing<Props extends object, Flag extends keyof Props>(
  Panel: ComponentType<Props>,
  flag: Flag,
) {
  return memo(function PausingPanel({ steps, ...props }: Omit<Props, Flag> & { steps: boolean }) {
    const paused = useSteppingActivity((state) => steps && state.documentStepping);
    return <Panel {...({ ...props, [flag]: paused } as unknown as Props)} />;
  });
}
const SteppingEditor = pausing(ClarityEditor, 'stepping');
const SteppingPreview = pausing(PreviewColumn, 'stepping');
const SteppingAssociations = pausing(AssociationsPanel, 'suspended');
const SteppingHistory = pausing(HistoryPanel, 'suspended');
const SteppingBanner = pausing(TranslationBanner, 'suspended');
const SteppingReports = pausing(PaintedReports, 'suspended');

/**
 * The editor page (variant model D): ONE base editor per item, whatever the role. Enhanced
 * versions are derived from the base text and shown in the preview; the few that keep text of
 * their own open in the same editor slot through "Edit enhanced" (the base editor stays mounted
 * underneath, so its caret and undo history survive the round trip).
 */
export function TooltipPage(props: Parameters<typeof TooltipPageContent>[0]) {
  const { hash } = useParams();
  const [search] = useSearchParams();
  const { state } = useLocation();
  const work = useWorkThrough(state);
  const data = useDataStore((state) => state.data);
  const lists = useSavedWorklists((state) => state.lists);
  const role = useAuthStore((state) => state.user?.role);
  const requestedHash = props.hashOverride ?? Number(hash);
  const entry = Number(search.get('variant') ?? hash);
  if (requestedHash === showcaseTooltipHash && role !== 'maintainer')
    return <h1>Tooltip {requestedHash} not found</h1>;
  if (
    props.hashOverride === undefined &&
    data &&
    work?.mode === 'active' &&
    (work.queue.source === 'custom' ||
      work.queue.source === 'drafts' ||
      work.queue.source === 'parity') &&
    !worklistAvailable(entry, data)
  ) {
    const id = (work.queue.origin.restore as { worklistId?: string }).worklistId;
    const list = lists.find((list) => list.id === id);
    return (
      <article className={styles.page}>
        <WorkThroughControl work={work} />
        <p role="status">
          This entry is unavailable: it was removed, archived, or aliased. You can skip it or remove
          it from the saved list.
        </p>
        {list && (
          <RemoveFromWorklist
            key={`${list.id}:${entry}`}
            id={list.id}
            hash={entry}
            className={styles.ghost}
            label="Remove from worklist"
          />
        )}
      </article>
    );
  }
  return <TooltipPageContent {...props} />;
}

/** The number in the address. One like /t/abc has none and reads as -1, which is no tooltip. */
function addressHash(parameter: string | undefined): number {
  const hash = Number(parameter);
  return Number.isNaN(hash) ? -1 : hash;
}

function TooltipPageContent({
  hashOverride,
  readOnly = false,
}: {
  hashOverride?: number;
  readOnly?: boolean;
}) {
  const active = useSteppingActivity((state) => state.active);
  const deferWorkspace = useSteppingActivity((state) => state.deferWorkspace);
  const urgentTarget = useSteppingActivity((state) => state.target);
  const { hash: parameter } = useParams();
  const [search, setSearch] = useSearchParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  const data = useDataStore((state) => state.data);
  const hydrated = useDraftStore((state) => state.hydrated);
  const draftError = useDraftStore((state) => state.error);
  const dataError = useDataStore((state) => state.error);
  const stepping = active && hashOverride === undefined;
  const targetHash =
    hashOverride === undefined && urgentTarget
      ? Number(urgentTarget.split('/')[2].split('?')[0])
      : undefined;
  const current = useMemo(
    () => ({ parameter, search, state, setSearch, navigate }),
    [parameter, search, state, setSearch, navigate],
  );
  const paintedRoute = useRef(current);
  const route =
    (stepping && deferWorkspace) || (targetHash !== undefined && targetHash !== Number(parameter))
      ? paintedRoute.current
      : current;
  useLayoutEffect(() => {
    paintedRoute.current = route;
  }, [route]);
  const catchUp = (target: EventTarget) => {
    if (
      (active || urgentTarget) &&
      target instanceof Element &&
      target.closest(
        '.cm-editor, section[aria-label*=" editor ("], section[aria-label^="Associations for "]',
      )
    )
      flushSync(settleStepping);
  };
  // Identity lands each frame. Route and document work can coalesce behind it,
  // and interaction synchronously catches up before the editor handles input.
  const hash =
    data && !readOnly
      ? canonicalHash(hashOverride ?? addressHash(route.parameter), data)
      : (hashOverride ?? Number(route.parameter));
  const otherEntry = useOtherEntry(hash, hashOverride === undefined);
  // Keep the workspace context stable while its document is retained. The
  // header leaf subscribes to urgent targets without propagating through it.
  const identity = useMemo(() => previewIdentityFor(hash, data, readOnly), [hash, data, readOnly]);
  return (
    <LivePreviewIdentity.Provider value={identity}>
      <article
        className={styles.page}
        data-other-entry={otherEntry || undefined}
        aria-busy={
          route !== current ||
          (targetHash !== undefined && targetHash !== Number(route.parameter)) ||
          undefined
        }
        onFocusCapture={active || urgentTarget ? (event) => catchUp(event.target) : undefined}
        onPointerDownCapture={active || urgentTarget ? (event) => catchUp(event.target) : undefined}
        onKeyDownCapture={active || urgentTarget ? (event) => catchUp(event.target) : undefined}
        onBeforeInputCapture={active || urgentTarget ? (event) => catchUp(event.target) : undefined}
        onCompositionStartCapture={
          active || urgentTarget ? (event) => catchUp(event.target) : undefined
        }
      >
        <SkeletonBoundary
          pending={!data || (!hydrated && !draftError)}
          error={!!dataError}
          identity={hash}
          label="Loading tooltip content…"
          shape="none"
        >
          {(loading) => (
            <StableWorkspace
              loading={loading}
              hashOverride={hashOverride}
              readOnly={readOnly}
              route={route}
            />
          )}
        </SkeletonBoundary>
      </article>
    </LivePreviewIdentity.Provider>
  );
}

function TooltipWorkspace({
  loading,
  hashOverride,
  readOnly = false,
  route,
}: {
  loading: boolean;
  hashOverride?: number;
  readOnly?: boolean;
  route: WorkspaceRoute;
}) {
  const renderStarted = performance.now();
  const committedRoute = useRef(route);
  useLayoutEffect(() => {
    if (committedRoute.current !== route)
      recordSteppingWorkspaceWork(performance.now() - renderStarted);
    committedRoute.current = route;
  });
  const compendiumSource = useCompendiumStore((state) => state.data);
  const { parameter, search, state: routeState, setSearch, navigate } = route;
  const data = useDataStore((state) => state.data);
  const [remembered, setRemembered] = useRememberedWorkspaceLanguage(hashOverride === undefined);
  // The enhanced version whose own text is open in the editor (null: the base). Keyed by item and
  // by the link's own `variant`, so moving to another tooltip starts on its base, and a link to
  // an override (the queue's Next, Back, Forward) opens what it names.
  const [picked, setPicked] = useState<{ hash: number; at: string; variant: number | null }>();
  // The preview column's view (null: Compare on a desktop, Enhanced on a phone) and, when an item
  // has several enhanced versions, which one. Both are working choices, never saved.
  const [previewMode, setPreviewMode] = useState<PreviewMode | null>(null);
  const [previewPick, setPreviewPick] = useState<{ hash: number; variant: number }>();
  const steps = hashOverride === undefined;
  // Only the side panes wait for the preview's paint, so it does not render the page.
  const [previewPaint] = useState<PreviewPaint>(() =>
    createStore(() => ({ hash: hashOverride ?? Number(parameter) })),
  );
  const onPreviewPaint = useCallback(
    (hash: number) => previewPaint.setState({ hash }),
    [previewPaint],
  );
  const onPreviewVariant = useCallback(
    (variant: number) => setPreviewPick({ hash: hashOverride ?? Number(parameter), variant }),
    [hashOverride, parameter],
  );
  const phone = useMedia(phoneQuery);
  const touchTools = useMedia(`${phoneQuery}, (pointer: coarse)`);
  const [rawControl, setRawControl] = useState<RawMarkupControl | null>(null);
  const markupRow = useMarkupRow();
  const user = useAuthStore((state) => state.user);
  const isShowcase = (hashOverride ?? Number(parameter)) === showcaseTooltipHash;
  const lang = isShowcase ? 'en' : defaultLanguage(user, search, remembered);
  const batchAllowed = user && ['maintainer', 'editor', 'translator'].includes(user.role ?? '');
  // Queue mode (Translations, Bungie drift, Lost text): active when the history entry names a
  // queue, paused on an ordinary editor visit while the tab works through one. An embedded page
  // (the Archive's detail) shows its queue in its own top row instead.
  const workThrough = useWorkThrough(routeState, hashOverride === undefined);
  const work = hashOverride === undefined ? workThrough : null;
  function changeLanguage(next: Lang) {
    setRemembered(next);
    endStep();
    if (
      import.meta.env.VITE_SCHEDULED_ENABLED === '1' &&
      work?.mode === 'active' &&
      work.queue.destination?.kind === 'batch'
    )
      setSearch(withLanguage(search, next), { state: routeState });
    else setSearch(withLanguage(search, next));
  }
  const highlightLine = Number(search.get('line'));
  // Scheduled changes: Current / Upcoming for a member of an open batch (build switch OFF: a
  // constant; nothing renders or is requested).
  // The page edits a base and its versions, so a batch holding any of them counts (base first).
  const upcomingTarget = hashOverride ?? addressHash(parameter);
  const batchDestination =
    import.meta.env.VITE_SCHEDULED_ENABLED === '1' && work?.mode === 'active'
      ? ((work.queue.destination as BatchDestination | null) ?? undefined)
      : undefined;
  const upcoming = useUpcoming(
    data && !readOnly ? variantHashes(canonicalHash(upcomingTarget, data), data) : [upcomingTarget],
    !readOnly && upcomingTarget > 3,
    batchDestination,
  );
  const batchEditing = upcoming.editing;
  const currentDrafts = useDraftStore((state) => state.drafts);
  // Ownership belongs to this editor's history. A draft store transition sees removals even
  // when the user removes and re-adds a reference before React paints.
  const [draftReferenceOwners] = useState(() => new Map<number, Map<number, symbol>>());
  useLayoutEffect(
    () =>
      useDraftStore.subscribe((state, previous) => {
        if (state.generation !== previous.generation) {
          draftReferenceOwners.clear();
          return;
        }
        if (state.drafts === previous.drafts) return;
        for (const [hash, owners] of draftReferenceOwners) {
          const before = previous.drafts[hash]?.next.associated;
          const after = state.drafts[hash]?.next.associated;
          if (!after) {
            draftReferenceOwners.delete(hash);
            continue;
          }
          if (!before || before === after) continue;
          const removed = before.filter(
            ({ hash, kind }) => !after.some((entry) => entry.hash === hash && entry.kind === kind),
          );
          if (!removed.length) continue;
          const aliases = useDataStore.getState().data?.aliases ?? {};
          const removedIdentities = new Set(removed.map(({ hash }) => resolveAlias(hash, aliases)));
          for (const target of owners.keys()) {
            if (removedIdentities.has(resolveAlias(target, aliases))) owners.delete(target);
          }
          if (!owners.size) draftReferenceOwners.delete(hash);
        }
      }),
    [draftReferenceOwners],
  );
  const drafts = batchEditing?.drafts ?? currentDrafts;
  const future = useMemo(
    () =>
      upcoming.overlay && batchEditing
        ? { ...upcoming.overlay, ...batchEditing.drafts }
        : upcoming.overlay,
    [upcoming.overlay, batchEditing],
  );
  // Previews, shared globals and references see "mine" where conflict blocks remain in a draft.
  const shown = useMemo(() => previewDrafts(drafts), [drafts]);
  const sessions = useConflictStore((state) => state.sessions);
  const pausedForOtherTab = usePausedForOtherTab();
  const currentEdit = useDraftStore((state) => state.edit);
  const currentDiscard = useDraftStore((state) => state.discard);
  const edit = batchEditing?.edit ?? currentEdit;
  const discard = batchEditing?.discard ?? currentDiscard;
  const hydrated = useDraftStore((state) => state.hydrated);
  const saving = useSaveState((state) => state.locked && !state.visitingTooltip);
  const sharedGlobals = useMemo<MarkupGlobals>(
    () => importGlobals(data, shown, lang),
    [data, shown, lang],
  );
  const typedGlobals = useMemo(() => typedFrom(sharedGlobals), [sharedGlobals]);
  // Upcoming resolves imports through the same future state (batch members over current saved).
  const futureGlobals = useMemo(
    () => (future ? typedFrom(importGlobals(data, future, lang)) : undefined),
    [data, future, lang],
  );
  const futureEnglishGlobals = useMemo(
    () => (upcoming.overlay ? typedFrom(importGlobals(data, upcoming.overlay, 'en')) : undefined),
    [data, upcoming.overlay],
  );
  // ...and classifies the enhanced versions the batch changes (derived or override) on that future
  // state, so a staged override renders. A version the batch leaves alone keeps its stored form, as
  // a draft on the base never turns a derived version into an override.
  const futureData = useMemo(
    () => (upcoming.overlay && data ? withFuture(data, upcoming.overlay) : undefined),
    [data, upcoming.overlay],
  );
  const referenceSources = useMemo(
    () =>
      tooltipTextSources(
        data?.bundle.tooltips ?? {},
        batchEditing ? (future ?? {}) : shown,
        data?.aliases ?? {},
      ),
    [data, shown, batchEditing, future],
  );
  // Saved text only, so the suggestion menu's usage counts do not change as you type.
  const usage = useMemo(() => corpusUsage(data?.bundle.tooltips ?? {}), [data?.bundle.tooltips]);
  // Reports: the tab label is a lookup in the session's marker index (no request per tooltip).
  useReportsIndexLoader();
  const reportIndex = useReportsIndex((state) => state.open);
  const previewHost = useRef<HTMLDivElement>(null);
  function openDefinition(target: TooltipTarget) {
    // Ordinary navigation (a pushed history entry), the same route a Globals page link takes.
    const path = definitionPath(target, data);
    if (steps) jumpTo(path, () => navigate(path, { flushSync: true }));
    else navigate(path);
  }
  // With a left column beside the page (desktop shell) the preview, associations and history are
  // shown there; without one (a phone, or the page on its own) they stay inline in the page.
  const column = useShellColumn();
  // The loading frame's pane skeletons share the page clock: once painted, the frame stays
  // until their minimum ends, even when the data arrives sooner.
  const frameHeld = useSkeletonVisible(!data, 'frame', true);
  // Before the loading frame, which cannot show an address without a number.
  if (
    hashOverride === undefined &&
    (!parameter || !/^(0|[1-9]\d*)$/.test(parameter) || Number(parameter) > 0xffffffff)
  ) {
    return <h1>Invalid tooltip hash</h1>;
  }
  if (!data || frameHeld) {
    if (!data && !loading) return null;
    const frame = loadingWorkspace({
      hash: hashOverride ?? Number(parameter),
      lang,
      column,
      user,
      markup: markupRow,
      readOnly,
      queue: work && <QueueSlot queue={work.queue} />,
    });
    // Keep the real VariantWorkspace at the same child position across readiness.
    return (
      <>
        {false}
        <h1 className={styles.srOnly}>Tooltip {hashOverride ?? Number(parameter)}</h1>
        {frame.workspace}
        {frame.left}
      </>
    );
  }
  const requestedHash = hashOverride ?? Number(parameter);
  const canonical = canonicalHash(requestedHash, data);
  const hash = readOnly ? requestedHash : canonical;
  const item = archivedItemFor(hash, data);
  const unreadable =
    !!data.bundle.unreadable &&
    [hash, ...variantHashes(hash, data)].some((variant) =>
      data.bundle.unreadable!.includes(variant),
    );
  if (!item && !data.bundle.tooltips[hash] && !future?.[hash] && !unreadable)
    return work?.mode === 'active' ? (
      // A queued entry that no longer exists: say so, and keep the way on.
      <p className={styles.queueGone} role="status">
        <span data-entry-text>Tooltip {hash} is no longer available.</span>
        <WorkThroughControl work={work} />
      </p>
    ) : (
      <h1>Tooltip {hash} not found</h1>
    );
  const primaryBase =
    (batchEditing ? upcoming.overlay?.[hash]?.next : undefined) ?? tooltipFor(hash, data);
  readOnly ||= unreadable || (hash > 3 && !data.items[hash] && !primaryBase.custom);
  const access = editorAccess({
    apiConfigured: Boolean(apiUrl),
    hydrated,
    saving,
    user,
    lang,
  });
  if (batchEditing?.reason) access.reason = batchEditing.reason;
  if (batchEditing && lang === 'en' && batchDestination)
    access.reason = 'Read-only: open this batch in Review → Batches to change English.';
  if (unreadable) access.reason = `Read-only: ${unreadableMessage}`;
  else if (readOnly || (!item && hash > 3 && !batchEditing))
    access.reason = 'Archived tooltip — read only';
  else if (pausedForOtherTab && !access.reason)
    access.reason = 'Paused: another tab changed your drafts. Answer the notice above.';

  // A phone's header row would grow for the pause sentence and push the text down; the status bar
  // (fixed height) already says it there.
  // Only the other-tab pause: an archived or loading text has no markup row to keep.
  const pausedForOther =
    !loading && pausedForOtherTab && access.reason?.startsWith('Paused:') === true;
  const pausedOnPhone = phone && pausedForOther;
  const hosted = column !== null;
  const nameOf = (variant: number) => archivedItemFor(variant, data)?.name ?? `Tooltip ${variant}`;
  const globalsFor = (
    variant: number,
    typed = typedGlobals,
    numberHash = variant,
  ): ScopedMarkupGlobals => {
    if (variant === showcaseTooltipHash)
      return { ...showcaseGlobals, type: 'Weapon Trait', allowBaseEnhanced: true };
    const categoryId =
      data.items[variant]?.categoryId ?? archivedItemFor(variant, data)?.categoryId;
    const globals = typed(
      categoryMarkupType(data.categories.find((category) => category.id === categoryId)),
      categoriesWithEnhanced(data).has(categoryId ?? ''),
    );
    const source = typed === futureGlobals ? future : shown;
    const model = typed === futureGlobals && futureData ? futureData : data;
    return previewNumberGlobals(
      source?.[numberHash]?.next ?? tooltipFor(numberHash, model),
      lang,
      globals,
    );
  };
  const textOf = (variant: number) =>
    (
      drafts[variant]?.next ??
      (batchEditing ? upcoming.overlay?.[variant]?.next : undefined) ??
      tooltipFor(variant, data)
    ).text[lang]?.text ?? '';
  // The base is the one the draft started from (as in save validation), not the live catalogue.
  const requiresEnglish = (variant: number) =>
    requireEnglish(
      hash,
      lang,
      (batchEditing
        ? upcoming.overlay?.[variant]?.next
        : (drafts[variant]?.base ?? tooltipFor(variant, data))
      )?.text.en?.text ?? '',
      textOf(variant),
      !batchEditing && canPushLive(user) && publishedEnglish(data, variant),
    );
  // What the preview renders: the same text with conflict blocks resolved to "mine".
  const previewTextOf = (variant: number, source = shown) =>
    (source[variant]?.next ?? tooltipFor(variant, data)).text[lang]?.text ?? '';
  /** The three versions an open conflict started from, for the editor's Compare view. */
  const conflictSourceOf = (variant: number): CompareData | undefined => {
    const session = sessions[variant];
    if (!session) return undefined;
    const theirs = session.head?.text[lang];
    return {
      mine: session.mine.text[lang]?.text ?? '',
      base: session.base ? (session.base.text[lang]?.text ?? '') : null,
      theirs: theirs?.text ?? '',
      theirsLabel: theirsLabel(theirs),
    };
  };

  // Enhanced versions: previewed next to the base; the ones with text of their own can be opened.
  const others = variantHashes(hash, data).filter((variant) => variant !== hash);
  const previewed = readOnly ? others : previewedVariants(hash, data);
  const overrides = readOnly
    ? []
    : editableOverrides(
        hash,
        batchEditing ? (futureData ?? data) : data,
        user?.role === 'maintainer',
      );
  const grouped = !readOnly && user?.role === 'maintainer' ? groupedPerks(hash, data) : undefined;
  // A canonical redirect drops line/variant highlights, just like tooltipPath.
  const requested = requestedHash === hash ? Number(search.get('variant')) : NaN;
  const pickedAt = search.get('variant') ?? '';
  const pick = picked?.hash === hash && picked.at === pickedAt ? picked : undefined;
  // A pick made on another tooltip or under another link is over; it must not come back with it.
  if (picked && !pick) setPicked(undefined);
  const activeVariant = pick ? pick.variant : overrides.includes(requested) ? requested : null;
  const activeHash = activeVariant ?? hash;
  const activeBase =
    (batchEditing ? upcoming.overlay?.[activeHash]?.next : undefined) ??
    tooltipFor(activeHash, data);
  const activeTooltip = drafts[activeHash]?.next ?? activeBase;
  const activeDraft = drafts[activeHash];
  const revision = lang !== 'en' ? activeDraft?.translationRevisions?.[lang] : undefined;
  const reviewedCommit = tooltipSourceCommit(data, activeBase);
  const reviewedEnglish = activeBase.text.en;
  const canConfirmTranslation =
    lang !== 'en' &&
    !revision &&
    !batchEditing &&
    !sessions[activeHash] &&
    access.reason === null &&
    reviewedCommit &&
    /^[0-9a-f]{40}$/.test(reviewedCommit) &&
    reviewedEnglish &&
    reviewedEnglish.text === activeTooltip.text.en?.text &&
    activeBase.text[lang]?.text === activeTooltip.text[lang]?.text &&
    (!activeDraft || activeDraft.base.text[lang]?.text === activeTooltip.text[lang]?.text);
  if (batchEditing && !upcoming.overlay?.[activeHash])
    access.reason =
      batchEditing.reason ?? 'Read-only: this tooltip is not in the destination batch.';
  const value = previewTextOf(hash);
  const previewValue = future ? previewTextOf(hash, future) : value;

  const viewsOf = (
    variants: number[],
    source: Drafts,
    typed: typeof typedGlobals,
    modelOf: (variant: number) => EditorData,
  ): EnhancedView[] =>
    variants.map((variant) => {
      // Derived versions render the base text (drafts included) as their own type; overrides and
      // archived tooltips show the text they hold.
      const rendered = readOnly
        ? undefined
        : enhancedRender(hash, variant, lang, modelOf(variant), source);
      return {
        hash: variant,
        name: nameOf(variant),
        text: rendered ? rendered.text : previewTextOf(variant, source),
        globals: globalsFor(variant, typed, rendered?.form === 'derived' ? hash : variant),
        derived: rendered?.form === 'derived',
      };
    });
  const enhancedViews = isShowcase
    ? [{ hash, name: nameOf(hash), text: value, globals: showcaseGlobals, derived: true }]
    : viewsOf(previewed, shown, typedGlobals, () => data);
  // The translate-mode English pane shows the item's first enhanced version too (owner
  // 2026-11-14). Its renders take the text and hash as primitives, so a new object costs nothing.
  const englishVariant = lang !== 'en' && activeHash === hash ? previewed[0] : undefined;
  const englishEnhancedRender =
    englishVariant === undefined
      ? undefined
      : enhancedRender(hash, englishVariant, 'en', data, shown);
  const englishEnhanced =
    englishVariant === undefined || !englishEnhancedRender?.text
      ? undefined
      : {
          hash: englishVariant,
          text: englishEnhancedRender.text,
          sourceHash: englishEnhancedRender.form === 'derived' ? activeHash : englishVariant,
        };
  // Upcoming (read-only): the same views over the batch's future state instead of drafts.
  const previewViews = (() => {
    if (!future) return enhancedViews;
    if (isShowcase) return enhancedViews.map((view) => ({ ...view, text: previewValue }));
    if (!futureGlobals || !futureData) return enhancedViews;
    const staged = new Set(previewedVariants(hash, futureData));
    const variants = enhancedVariants(hash, data).filter((variant) =>
      future[variant] ? staged.has(variant) : previewed.includes(variant),
    );
    return viewsOf(variants, future, futureGlobals, (variant) =>
      future[variant] ? futureData : data,
    );
  })();
  const baseEntry = archivedItemFor(hash, data);
  const heading = baseEntry ? editorName(baseEntry) : nameOf(hash);
  const baseCategory = classifiedCategory(baseEntry, data);
  const pickedVariant = previewPick?.hash === hash ? previewPick.variant : undefined;
  const selectedView =
    enhancedViews.find((view) => view.hash === pickedVariant) ?? enhancedViews[0];
  const mode = effectiveMode(previewMode, phone, selectedView !== undefined);
  // What the preview shows: under Upcoming, the selection and mode come from the future views (a
  // version the batch adds can be picked).
  const shownView = future
    ? (previewViews.find((view) => view.hash === pickedVariant) ?? previewViews[0])
    : selectedView;
  const shownMode = future ? effectiveMode(previewMode, phone, shownView !== undefined) : mode;
  const previews = (
    <SteppingPreview
      hash={hash}
      lang={lang}
      name={nameOf(hash)}
      piece={baseEntry && previewPiece(baseEntry)}
      pieceIcon={baseEntry && previewPieceIcon(baseEntry)}
      icon={baseEntry?.icon || undefined}
      categoryLabel={
        readOnly && baseEntry
          ? archiveCategoryLabel(baseEntry.categoryId, data)
          : (baseCategory?.label ?? baseEntry?.categoryId)
      }
      archiveIcon={readOnly}
      baseText={previewValue}
      baseGlobals={globalsFor(hash, futureGlobals)}
      enhanced={previewViews}
      mode={shownMode}
      onMode={setPreviewMode}
      variant={shownView?.hash}
      onVariant={onPreviewVariant}
      steps={steps}
      onDocumentPaint={onPreviewPaint}
      loadingContent={loading || upcoming.loading}
      source={upcoming.control}
    />
  );

  const owner = singleOwnerLabel(hash, data);
  const shared = sharedPerkLabel(hash, data, compendiumSource);
  const leftGroup = user?.role === 'maintainer' ? groupDriftOf(activeHash, data) : undefined;
  const rows = (
    <div className={styles.rows}>
      {!readOnly && !batchEditing && (
        <>
          <ConflictRows hash={hash} lang={lang} onLanguage={changeLanguage} />
          {activeHash !== hash && (
            <ConflictRows hash={activeHash} lang={lang} onLanguage={changeLanguage} />
          )}
        </>
      )}
      {!readOnly && !batchEditing && item && (
        <AttachmentCategoryControl base={primaryBase} item={item} />
      )}
      <InactivePreviewNotice hash={activeHash} phone={phone} />
      {leftGroup && (
        <NoteRow
          text={leftGroup}
          actions={<GroupRemoveControl hash={activeHash} name={item?.name ?? ''} />}
        />
      )}
      {owner && <NoteRow text={owner} />}
      {shared && <NoteRow text={shared} />}
      <StillManifestText hash={activeHash} lang={lang} enhancedHash={shownView?.hash} />
      {!readOnly && !batchEditing && (
        <SteppingAssociations hash={activeHash} lang={lang} steps={steps} />
      )}
      <SteppingHistory
        language={lang}
        hash={activeHash}
        readOnly={readOnly || !!batchEditing}
        steps={steps}
        attribution={
          <LanguageSummary
            base={activeBase}
            lang={lang}
            draft={
              Boolean(revision) || activeTooltip.text[lang]?.text !== activeBase.text[lang]?.text
            }
            plain
          />
        }
      />
    </div>
  );

  // The editor's status bar offers the preview while its column is hidden.
  const previewStatus = column ? { collapsed: column.collapsed, onShow: column.show } : undefined;
  const translation = translationQueue([activeBase], [lang], data.aliases)[0];
  const importLanguage = similarLanguage(lang);
  const importText = importLanguage ? activeTooltip.text[importLanguage]?.text : undefined;
  const compendiumPane = batchEditing ? (
    // Batch text must never reach Compendium actions that write to Current drafts.
    <SavedCompendiumPane base={activeBase} name={item?.name} />
  ) : readOnly || isShowcase ? null : lang !== 'en' ? (
    <SavedCompendiumPane base={activeBase} name={item?.name} />
  ) : user?.role !== 'translator' ? (
    <StillCompendium
      base={activeBase}
      hash={hash}
      loading={loading}
      steps={steps}
      previewPaint={previewPaint}
    />
  ) : null;
  // Roles that may see reports, in a language they may read, beside another side pane (the tab
  // shares the right pane; it never takes a pane of its own).
  const reportsShown =
    !readOnly &&
    !isShowcase &&
    hash > 3 &&
    seesReports(user) &&
    (reportLanguages(user)?.includes(lang) ?? true) &&
    (lang !== 'en' || compendiumPane !== null);
  const reports =
    reportsShown && user
      ? {
          count: openCount(reportIndex, hash, lang),
          pane: (
            <SteppingReports
              hash={hash}
              lang={lang}
              user={user}
              text={value}
              globals={globalsFor(hash)}
              variants={enhancedViews}
              previewHost={previewHost}
              steps={steps}
              previewPaint={previewPaint}
            />
          ),
        }
      : undefined;
  const overrideTarget = (variant: number) => ({
    hash: variant,
    name: nameOf(variant),
    enhanced: isEnhancedPair(hash, variant, data),
  });
  const overrideTargets = overrides.map(overrideTarget);
  const editing = (variant: number, base: Tooltip) => (
    <SteppingEditor
      key={batchDestination ? `batch:${batchDestination.batchId}` : 'current'}
      pending={loading}
      steps={steps}
      value={textOf(variant)}
      lang={lang}
      globals={globalsFor(variant, batchEditing ? futureGlobals : typedGlobals)}
      requireEnglish={requiresEnglish(variant)}
      readOnly={loading || access.reason !== null}
      readOnlyReason={access.reason}
      preview={previewStatus}
      tooltipHash={variant}
      referenceSources={referenceSources}
      usage={usage}
      onOpenTooltip={openDefinition}
      markupRow={markupRow.open}
      rawControlRef={touchTools && variant === activeHash ? setRawControl : undefined}
      paused={pausedForOther}
      sourceText={
        lang === 'en'
          ? undefined
          : batchEditing
            ? upcoming.overlay?.[variant]?.next.text.en?.text
            : base.text.en?.text
      }
      sourceNumbers={
        batchEditing ? upcoming.overlay?.[variant]?.next.text.en?.numbers : base.text.en?.numbers
      }
      conflictSource={batchEditing ? undefined : conflictSourceOf(variant)}
      terms={!readOnly && canEditLanguage(user, lang)}
      workingDiff={
        readOnly
          ? undefined
          : {
              saved: drafts[variant]?.base ?? base,
              current: drafts[variant]?.next ?? base,
              item: archivedItemFor(variant, data),
            }
      }
      highlightLine={requestedHash === hash && variant === activeHash ? highlightLine : undefined}
      draftReferencesFor={(entries) =>
        draftReferenceAdds(
          data,
          variant,
          [
            ...base.associated,
            ...(useDraftStore.getState().drafts[variant]?.next.associated ?? []),
          ],
          entries,
        )
      }
      onChange={(text, references) => {
        if (access.reason !== null) return;
        const author = user?.login ?? 'local draft';
        if (references?.entries.length && !batchEditing && lang === 'en') {
          const owners = draftReferenceOwners.get(variant);
          let appended: readonly Association[] = [];
          currentEdit(base, lang, text, author, (existing) => {
            if (references.add) {
              appended = references.entries.filter(
                ({ hash }) => !existing.some((entry) => entry.hash === hash),
              );
              return [...existing, ...appended];
            }
            return existing.filter(
              ({ hash, kind }) =>
                owners?.get(hash) !== references.owner ||
                !references.entries.some((entry) => entry.hash === hash && entry.kind === kind),
            );
          });
          if (appended.length) {
            const currentOwners = draftReferenceOwners.get(variant) ?? new Map<number, symbol>();
            for (const { hash } of appended) currentOwners.set(hash, references.owner);
            draftReferenceOwners.set(variant, currentOwners);
          }
        } else edit(base, lang, text, author);
      }}
    />
  );

  const savedEnglish = activeBase.text.en?.text ?? '';
  // Where an agent-written draft can be offered: English, for editors and maintainers only.
  const draftPlace =
    !readOnly &&
    !isShowcase &&
    lang === 'en' &&
    access.reason === null &&
    canPushLive(user) &&
    activeHash > 3;
  // A draft is for an empty tooltip, or for its saved text: never over typed text.
  const draftable = draftPlace && (/\S/.test(savedEnglish) || !/\S/.test(textOf(activeHash)));
  // Draft with AI: English, an editable text, and a user with AI access (spec 4).
  const aiDraftable =
    !readOnly &&
    !isShowcase &&
    lang === 'en' &&
    access.reason === null &&
    !!apiUrl &&
    hasAiAccess(user) &&
    activeHash > 3;
  const activeDraftKey = batchEditing
    ? `batch:${batchEditing.destination.batchId}:${activeHash}`
    : String(activeHash);
  const activeEditor = () => {
    const root = document.querySelector<HTMLElement>(
      `.cm-editor[data-tooltip-hash="${activeHash}"]`,
    );
    return root && EditorView.findFromDOM(root);
  };
  /**
   * After the confirm, the editor takes focus (the confirm closes without taking it back), except
   * on a touch screen, where that would raise the keyboard.
   */
  const discardDraft = () => {
    discard(activeHash);
    const editor = activeEditor();
    if (editor && !editor.state.readOnly && !isCoarsePointer()) editor.focus();
  };
  /** Loading is a typed-in edit: one undo step in the editor, then the normal draft and save flow. */
  const loadDraft = (draft: EditorDraft): boolean => {
    if (!draftable || draft.hash !== activeHash) return false;
    const editor = activeEditor();
    if (isDraftUpdate(draft)) {
      // As Draft with AI: changes against the text as it is now, each one to keep or reject.
      if (draft.basedOn !== savedEnglish || !editor || hunksOf(editor.state).hunks.length)
        return false;
      const { model, english, styleGuideSha, createdAt, mismatchNote, references, reasons } = draft;
      const applied = applyProposal(
        editor,
        english,
        (hunks, { whys, other }) =>
          showNotes(activeHash, {
            run: startProposal(activeHash, {
              model,
              guideSha: styleGuideSha,
              proposed: english,
              changes: hunks.map(({ id, old, next, reason }) => ({ id, old, new: next, reason })),
              stored: { createdAt, mismatchNote },
            }),
            comment: mismatchNote,
            doubts: [],
            reasons: noteReasons(hunks, whys),
            otherReasons: [...new Set(other.map(({ why }) => why))],
            written: createdAt,
            draftKey: activeDraftKey,
          }),
        [addDraftReferences(references)],
        reasons,
      );
      if (applied) editor.focus();
      return applied;
    }
    const local = useDraftStore.getState().drafts[activeHash]?.next;
    if (/\S/.test(savedEnglish) || /\S/.test(local?.text.en?.text ?? '')) return false;
    if (editor && !editor.state.readOnly) {
      if (/\S/.test(editor.state.doc.toString())) return false;
      replaceDraftBody(editor, draft.english, editor.state.doc, draft.references);
      editor.focus();
    } else {
      const author = user?.login ?? 'local draft';
      const references = draftReferenceAdds(
        data,
        activeHash,
        [...activeBase.associated, ...(local?.associated ?? [])],
        draft.references ?? [],
      );
      if (references.length) {
        currentEdit(activeBase, 'en', draft.english, author, (existing) => [
          ...existing,
          ...references,
        ]);
      } else edit(activeBase, 'en', draft.english, author);
    }
    return true;
  };

  const header = (
    <WithEditorDraft
      hash={activeHash}
      enabled={draftable}
      place={draftPlace}
      steps={steps}
      saved={savedEnglish}
    >
      {(offer) => (
        <EditorPaneHeader
          lang={lang}
          onLanguage={isShowcase ? undefined : changeLanguage}
          draft={!readOnly && Boolean(drafts[activeHash])}
          reserveDraft={!!batchEditing && !!batchAllowed}
          saving={saving}
          onDiscard={discardDraft}
          reason={pausedOnPhone ? null : access.reason}
          switchTo={access.switchTo}
          onSwitch={changeLanguage}
          overrides={overrideTargets}
          activeOverride={activeVariant === null ? undefined : overrideTarget(activeVariant)}
          markup={
            access.reason === null || pausedForOther
              ? { open: markupRow.open, toggle: markupRow.toggle }
              : undefined
          }
          onEditOverride={(variant) => setPicked({ hash, at: pickedAt, variant })}
          onBack={() => setPicked({ hash, at: pickedAt, variant: null })}
          grouped={grouped}
          rawControl={touchTools ? (loading ? null : rawControl) : undefined}
          destination={
            <>
              {upcoming.badge}
              {phone && batchEditing?.saveControl}
            </>
          }
          moreControls={
            user ? (
              <>
                <AddToWorklist
                  items={[
                    {
                      hash: activeHash,
                      name: itemFor(activeHash, data)?.name ?? String(activeHash),
                    },
                  ]}
                  className={styles.ghost}
                />
                {!!apiUrl &&
                  !readOnly &&
                  !batchEditing &&
                  !isShowcase &&
                  (activeHash < 1 || activeHash > 3) &&
                  user.role === 'maintainer' && (
                    <InactiveHeaderControl
                      hash={activeHash}
                      name={nameOf(activeHash)}
                      className={styles.ghost}
                      compact={false}
                    />
                  )}
              </>
            ) : undefined
          }
          inactiveHash={!readOnly && !batchEditing && !isShowcase ? activeHash : undefined}
          markHash={hash}
          draftLoader={
            (offer.slot !== 'none' || aiDraftable) && (
              <>
                {
                  // A listed draft whose file failed keeps the button's room, hidden. Once its text is
                  // in the editor there is nothing to hold: the room is Discard's.
                  offer.slot === 'draft' &&
                  offer.draft !== null &&
                  offer.draft?.english !== textOf(activeHash) ? (
                    <DraftLoader
                      hash={activeHash}
                      draft={offer.draft}
                      name={nameOf(activeHash)}
                      categoryLabel={baseCategory?.label}
                      globals={globalsFor(activeHash)}
                      enhancedGlobals={
                        activeHash === hash
                          ? [selectedView, ...enhancedViews].find((view) => view?.derived)?.globals
                          : undefined
                      }
                      onLoad={loadDraft}
                    />
                  ) : (
                    offer.slot !== 'none' &&
                    !(offer.slot === 'draft' && offer.draft) && <DraftSlot hash={activeHash} />
                  )
                }
                {(aiDraftable || draftable) && (
                  <AiDraft
                    canDraft={aiDraftable}
                    hash={activeHash}
                    draftKey={activeDraftKey}
                    hasDraft={Boolean(drafts[activeHash])}
                    enhancedHash={
                      activeHash === hash && selectedView && selectedView.hash !== hash
                        ? selectedView.hash
                        : undefined
                    }
                    globals={globalsFor(activeHash, batchEditing ? futureGlobals : typedGlobals)}
                    associated={activeTooltip.associated}
                    compendiumLink={activeTooltip.compendium}
                    savedCompendiumLink={activeBase.compendium}
                    editor={activeEditor}
                  />
                )}
              </>
            )
          }
          queue={
            work &&
            (!batchEditing || batchAllowed) && (
              <WorkThroughControl
                work={work}
                actions={phone ? undefined : batchEditing?.saveControl}
              />
            )
          }
          queueBack={
            work?.mode === 'active' && (!batchEditing || batchAllowed)
              ? {
                  ...leaveTarget(work.queue),
                  text: queueSources[work.queue.source].backText ?? 'Leave queue',
                  label:
                    work.queue.destination?.batchName ??
                    (work.queue.origin.restore as { summary?: string }).summary ??
                    queueLabel(work.queue),
                }
              : undefined
          }
        />
      )}
    </WithEditorDraft>
  );

  return (
    <>
      {/* Correct the URL without tearing down the live editor during the redirect.
        Remounting CodeMirror reads the DOM selection while sibling panes are dirty,
        forcing the whole workspace to lay out before its ordinary paint. */}
      {!readOnly && requestedHash !== canonical && (
        <Navigate to={tooltipPath(canonical, search.toString())} replace state={routeState} />
      )}
      <h1 className={styles.srOnly}>{heading}</h1>
      <VariantWorkspace
        tooltip={hash}
        header={header}
        initialPanel={readOnly ? 'preview' : undefined}
        visit={compendiumVisit(routeState, work, phone)}
        source={
          lang === 'en' || (batchEditing && !batchAllowed) ? undefined : batchEditing ? (
            upcoming.overlay?.[activeHash] ? (
              batchEditing.english(
                activeHash,
                data.bundle.tooltips[activeHash]?.text.en?.text,
                upcoming.overlay?.[activeHash]?.next.text.en?.text ?? '',
                globalsFor(activeHash, futureEnglishGlobals),
              )
            ) : (
              batchEditing.sourceNotice
            )
          ) : (
            <TranslationSource
              hash={activeHash}
              key={`${activeHash}:${lang}`}
              text={activeTooltip.text.en?.text}
              diff={englishDiffFor(activeBase, lang, translation?.state)}
              enhanced={englishEnhanced}
              actions={
                !loading &&
                access.reason === null && (
                  <TranslationDraftActions
                    hash={activeHash}
                    lang={lang}
                    english={activeTooltip.text.en?.text}
                    translation={textOf(activeHash)}
                    similarText={importText}
                  />
                )
              }
              terms={{
                lang,
                enabled: !readOnly && canEditLanguage(user, lang),
                canInsert: access.reason === null,
                steps,
              }}
            />
          )
        }
        editor={
          <section
            aria-label={`${heading} editor (${languageLabel(lang)})`}
            className={styles.editorSection}
          >
            {lang !== 'en' && !readOnly && (activeBase.text[lang]?.text || revision) && (
              <div className={bannerStyles.row} data-translation-row>
                <div className={bannerStyles.status}>
                  {!loading && (
                    <SteppingBanner
                      saved={activeBase}
                      // A batch draft is judged against the batch's own future text.
                      base={batchEditing ? activeBase : drafts[activeHash]?.base}
                      next={
                        batchEditing?.conflicted(activeHash) ? undefined : drafts[activeHash]?.next
                      }
                      lang={lang}
                      data={data}
                      steps={steps}
                      translationRevisions={activeDraft?.translationRevisions}
                      onConfirm={
                        canConfirmTranslation
                          ? () => {
                              useDraftStore.getState().setTranslationRevision(activeBase, lang, {
                                commit: reviewedCommit,
                                sourceUpdatedAt: reviewedEnglish.updatedAt,
                              });
                            }
                          : undefined
                      }
                      onUndo={
                        revision && !revision.restore && access.reason === null && !batchEditing
                          ? () => {
                              useDraftStore
                                .getState()
                                .setTranslationRevision(activeBase, lang, undefined);
                            }
                          : undefined
                      }
                    />
                  )}
                </div>
              </div>
            )}
            {batchEditing?.notice && (
              <p className={batchStyles.notice} role="status">
                {batchEditing.notice}
              </p>
            )}
            {/* The base editor stays mounted while an override is open: caret and undo survive. */}
            <div className={styles.editorSlot} hidden={activeVariant !== null}>
              {editing(hash, primaryBase)}
            </div>
            {activeVariant !== null && (
              <div className={styles.editorSlot}>
                {editing(activeVariant, tooltipFor(activeVariant, data))}
              </div>
            )}
          </section>
        }
        preview={
          hosted ? null : (
            <div className={styles.inlinePreview} ref={previewHost}>
              {previews}
              {rows}
            </div>
          )
        }
        compendium={compendiumPane}
        reports={reports}
      />
      {hosted && (
        <ShellSlot name="left">
          <LeftStack hash={hash} steps={steps}>
            <div ref={previewHost} className={styles.previewBody}>
              {previews}
            </div>
            {rows}
          </LeftStack>
        </ShellSlot>
      )}
    </>
  );
}

/** `data` with the batch's future state over current saved (a new object per future state). */
function withFuture(data: EditorData, future: Drafts): EditorData {
  const tooltips = { ...data.bundle.tooltips };
  for (const [hash, entry] of Object.entries(future)) tooltips[Number(hash)] = entry.next;
  return { ...data, bundle: { ...data.bundle, tooltips } };
}

/** One globals object per type, so renders that share a type share the object (and its parse). */
function typedFrom(shared: MarkupGlobals) {
  const cache = new Map<string, ScopedMarkupGlobals>();
  return (type: string | undefined, allowBaseEnhanced: boolean) => {
    const key = `${type}:${allowBaseEnhanced}`;
    let globals = cache.get(key);
    if (!globals) cache.set(key, (globals = { ...shared, type, allowBaseEnhanced }));
    return globals;
  };
}

/** Lower-priority sheet work starts only after the newest editor/preview paint. */
function SteppingCompendium({
  base,
  hash,
  loading,
  steps,
  previewPaint,
}: {
  base: Tooltip;
  hash: number;
  loading: boolean;
  steps: boolean;
  previewPaint: PreviewPaint;
}) {
  const ready = useStore(previewPaint, (state) => state.hash === hash) && !loading;
  // From the gesture's first frame: the pane hides the entry it still shows at once. After a
  // single step it follows the preview; a longer gesture shows it at its end.
  const active =
    useSteppingActivity((state) => steps && state.active && !(ready && mayRestOn(state, hash))) ||
    loading;
  const [painted, setPainted] = useState(base);
  // `ready` comes from a task after the preview's paint, so the sheet can start right away.
  useEffect(() => {
    if (ready) startTransition(() => setPainted(base));
  }, [base, ready]);
  return (
    <CompendiumPanel
      base={painted}
      target={base.hash}
      stepping={active || !ready || painted !== base}
    />
  );
}

/** The reports are asked for only after the preview's paint, as the sheet. */
function PaintedReports({
  previewPaint,
  ...props
}: Omit<Parameters<typeof ReportsPane>[0], 'ready'> & { previewPaint: PreviewPaint }) {
  const ready = useStore(previewPaint, (state) => state.hash === props.hash);
  return <ReportsPane {...props} ready={ready} />;
}

/** One line of context under the preview; the full text is the tooltip. */
function NoteRow({ text, actions }: { text: string; actions?: ReactNode }) {
  return (
    <PanelRow
      label={
        <span title={text} data-entry-text>
          {text}
        </span>
      }
      actions={actions}
      className={styles.noteRow}
    />
  );
}
