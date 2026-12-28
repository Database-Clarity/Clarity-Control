import { LoadingSkeleton, useSkeletonVisible } from '../../../ui/Skeleton';
import { LoadBoundary } from '../../../ui/LoadBoundary';
import {
  displayRevision,
  displayText,
  reportRejectReasons,
  type Lang,
  type MarkupGlobals,
} from '@clarity/core';
import {
  createContext,
  lazy,
  Suspense,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import type { User } from '../../../services/api';
import { errorMessage } from '../../../services/http';
import { exactDate } from '../../../services/format/date';
import { useSyncedSettings } from '../../../stores/settings';
import { Dialog } from '../../../ui/Dialog';
import { Popover } from '../../../ui/Popover';
import { RightPane, RightPaneHeader } from '../../../ui/RightPane';
import { phoneQuery, useMedia } from '../../../ui/useMedia';
import { languageLabel } from '../../../languageLabels';
import { ReportScreenshots } from '../ReportScreenshots';
import { MarkupSnippet } from '../../preview/TooltipPreview';
import previewStyles from '../../preview/TooltipPreview.module.scss';
import {
  deleteReport,
  postReportAction,
  ReportsHttpError,
  type PaneAction,
  type PaneReport,
  type RejectReason,
} from './api';
import { HighlightLayer } from './HighlightLayer';
import { openCount, refreshReportsIndex, useReportsIndex } from './indexStore';
import { resolveNote } from './previewText';
import {
  isActive,
  reportAccessIsCurrent,
  reportsKey,
  useReportActivity,
  useTooltipReports,
  type ReportUndo,
} from './reportsCache';

export { useReportActivity };
import { useReportsTab } from './tabStore';
import { useReportHighlights, type HighlightTarget, type NoteTarget } from './useReportHighlights';
import { reportCatalog } from '../public/catalogCache';
import { renderReportDraft, type ReportRender } from '../public/tooltipRender';
import type { ReportCatalog } from '../../../services/reports';
import { counterpartOf, sameRendition, versionLabel } from '../public/versions';
import type { ReportCompareNote } from '../public/ReportCompare';
import { categoryLabels } from './categories';
import { useAdvanceSetting } from '../../compendium/advanceSetting';
import styles from './ReportsPane.module.scss';

export { categoryLabels };

const ReportCompare = lazy(() =>
  import('../public/ReportCompare').then((module) => ({ default: module.ReportCompare })),
);

const rejectReasons = Object.entries(reportRejectReasons) as [RejectReason, string][];
const statusLabels: Record<PaneReport['status'], string> = {
  open: 'open',
  triaged: 'triaged',
  fixed: 'fixed',
  closed: 'closed',
  rejected: 'rejected',
  duplicate: 'duplicate',
  spam: 'spam',
  withdrawn: 'withdrawn',
};
const pastTense: Partial<Record<PaneAction['action'], string>> = {
  triage: 'triaged',
  claim: 'claimed',
  reopen: 'reopened',
  close: 'closed',
  reject: 'rejected',
  duplicate: 'marked duplicate',
  spam: 'marked spam',
  respond: 'response sent',
};

export function age(seconds: number, now = Date.now() / 1000): string {
  const delta = Math.max(0, now - seconds);
  if (delta < 3600) return `${Math.max(1, Math.floor(delta / 60))} min`;
  if (delta < 86400) return `${Math.floor(delta / 3600)} h`;
  return `${Math.floor(delta / 86400)} d`;
}

export interface ReportsPaneProps {
  hash: number;
  lang: Lang;
  user: User;
  /** The text the base preview shows (drafts included) and its globals: the pane's own copy. */
  text: string;
  globals: MarkupGlobals;
  /** The enhanced versions the preview can show, as rendered: a note anchors to the one viewed. */
  variants?: readonly PaneVariant[];
  /** Where the page renders its preview (inline or in the shell column). Read, never changed. */
  previewHost: RefObject<HTMLElement | null>;
  /** A navigation burst is running: show the count only, start nothing. */
  suspended: boolean;
  /** The preview painted this tooltip: fetches and highlights may start. */
  ready: boolean;
}

/** A Reports page lane, by the status its reports have. */
export type PaneLane = 'open' | 'triaged' | 'fixed';
const paneLanes: readonly string[] = ['open', 'triaged', 'fixed'];

/**
 * The Reports page around the pane's body: the lane it decides in, and how it moves on. The body
 * then shows the tooltip beside its reports, lists the lane's reports with the live ones, and
 * puts the lane's decisions (with their keys) in its bar.
 */
export interface PaneQueue {
  lane: PaneLane;
  /** Reports this tooltip has in the lane, as the list says: a cached list that disagrees reloads once. */
  expected: number;
  /** Capture the list before a decision. Reconcile when `n` reports leave for `to`. */
  prepareMove(): (to: PaneLane | null, n: number) => void;
  /** The next (1) or previous (-1) tooltip in the list, its reports focused. */
  onStep(delta: 1 | -1): void;
  onOpenEditor(): void;
  /** Focus the list (←). */
  onFocusList(): void;
  /** Focus the reports once they are there (the page moved here by keyboard or a click). */
  focus: boolean;
  /** The reports took the focus asked for. */
  onFocused(): void;
}

const noRef = { current: null };

/** The Reports page's open tooltip: the pane's own body, with the page's lane and keys. */
export function ReportsDetail({
  hash,
  lang,
  user,
  text,
  globals,
  queue,
}: {
  hash: number;
  lang: Lang;
  user: User;
  text: string;
  globals: MarkupGlobals;
  queue: PaneQueue;
}) {
  return (
    <ReportsBodyMemo
      key={`${hash}:${lang}`}
      hash={hash}
      lang={lang}
      user={user}
      text={text}
      globals={globals}
      variants={noVariants}
      previewHost={noRef}
      suspended={false}
      ready
      typing={false}
      queue={queue}
    />
  );
}

/**
 * The Reports tab: this tooltip's reports in this language, their notes, evidence, and the trust
 * signal, one action bar for the selected report, and highlights on the rendered preview. Mounted
 * only while the tab is open; the label count comes from the index, so a tooltip with no open
 * reports costs no request.
 */
export function ReportsPane(props: ReportsPaneProps) {
  // Typing changes the text (and the page's globals object) on every key; the pane takes them
  // once typing pauses, so a key costs these hooks and one memo comparison, and the highlights
  // pause meanwhile.
  const latest = props.variants ?? noVariants;
  const text = useSettled(props.text, Object.is);
  const globals = useSettled(props.globals, Object.is);
  const variants = useSettled(latest, sameVariants);
  const typing =
    text !== props.text || globals !== props.globals || !sameVariants(variants, latest);
  return (
    <ReportsPaneMemo {...props} text={text} globals={globals} variants={variants} typing={typing} />
  );
}

/** One enhanced version as the preview renders it. */
export interface PaneVariant {
  hash: number;
  text: string;
  globals: MarkupGlobals;
}
const noVariants: readonly PaneVariant[] = [];
const sameVariants = (a: readonly PaneVariant[], b: readonly PaneVariant[]) =>
  a === b ||
  (a.length === b.length &&
    a.every(
      (view, i) =>
        view.hash === b[i]!.hash && view.text === b[i]!.text && view.globals === b[i]!.globals,
    ));

/** The tooltip whose text a report quotes: the base, or the enhanced version it was made on. */
const quotedHash = (report: PaneReport, base: number) =>
  report.variant === 'base' ? base : report.viewed_hash;

type PaneProps = ReportsPaneProps & {
  variants: readonly PaneVariant[];
  typing: boolean;
  queue?: PaneQueue;
};

const ReportsPaneMemo = memo(function ReportsPaneInner(props: PaneProps) {
  const { hash, lang, suspended } = props;
  const entry = useTooltipReports((state) => state.entries[reportsKey(hash, lang)]);
  const load = useTooltipReports((state) => state.load);
  const count = useReportsIndex((state) => openCount(state.open, hash, lang));
  const phone = useMedia(phoneQuery);
  return (
    <RightPane
      label="Reports"
      busy={entry?.loading}
      entryText
      className={styles.pane}
      header={
        <RightPaneHeader title="Reports">
          {/* A phone's header row would hold only this; Retry covers a failed load there. */}
          {!phone && (
            <button
              type="button"
              className={styles.tool}
              disabled={suspended || entry?.loading}
              title="Load this tooltip's reports again"
              onClick={() => {
                void load(hash, lang, true, count);
                refreshReportsIndex();
              }}
            >
              Reload
            </button>
          )}
        </RightPaneHeader>
      }
    >
      <ReportsBodyMemo key={`${hash}:${lang}`} {...props} />
      <HighlightLayerMemo />
    </RightPane>
  );
});

/** A value, held while it keeps changing: the latest one once it has been still for 400 ms. */
function useSettled<T>(value: T, same: (a: T, b: T) => boolean) {
  const [settled, setSettled] = useState(value);
  const fresh = same(value, settled);
  useEffect(() => {
    if (fresh) return;
    const timer = setTimeout(() => setSettled(value), 400);
    return () => clearTimeout(timer);
  }, [value, fresh]);
  return settled;
}

const HighlightLayerMemo = memo(HighlightLayer);

function ReportsBody({
  hash,
  lang,
  user,
  text,
  globals,
  variants,
  previewHost,
  suspended,
  ready,
  typing,
  queue,
}: PaneProps) {
  const count = useReportsIndex((state) => openCount(state.open, hash, lang));
  const indexFailed = useReportsIndex((state) => state.failed && !state.open);
  const entry = useTooltipReports((state) => state.entries[reportsKey(hash, lang)]);
  const load = useTooltipReports((state) => state.load);
  const loadMore = useTooltipReports((state) => state.loadMore);
  const [showResolved, setShowResolved] = useState(false);
  const reports = entry?.reports ?? null;
  const lane = queue?.lane;
  // On the Reports page a lane's own reports are listed with the live ones (the Fixed lane's are
  // not live); the rest wait behind "Show resolved" as in the pane.
  const listed = useCallback(
    (report: PaneReport) => isActive(report) || report.status === lane,
    [lane],
  );
  const active = useMemo(() => reports?.filter(listed) ?? [], [reports, listed]);
  const resolved = useMemo(
    () => reports?.filter((report) => !listed(report)) ?? [],
    [reports, listed],
  );
  // The index moved since these reports were fetched and now disagrees with them: fetch again
  // (once per index change; a list the index still disagrees with is kept as it is).
  const indexStale =
    reports !== null && count !== null && entry?.indexCount !== count && active.length !== count;
  // The page's list says how many this lane holds: a session copy that disagrees loads again,
  // once per visit.
  const recheck = useRef(Boolean(queue));
  const laneCount = lane ? (reports?.filter((report) => report.status === lane).length ?? 0) : 0;
  const stale = queue
    ? recheck.current && reports !== null && !entry?.loading && laneCount !== queue.expected
    : indexStale;
  // Once the copy agrees, later decisions change it locally: no reload for those.
  useEffect(() => {
    if (reports && !stale) recheck.current = false;
  }, [reports, stale]);
  // Recheck a previously fetched list even if the count dropped to zero after access changed.
  const tabRefresh = useReportsTab((state) => state.refreshPending);
  const refreshPending = !queue && tabRefresh;
  const wanted =
    Boolean(queue) ||
    refreshPending ||
    stale ||
    (count === null ? !indexFailed || showResolved : count > 0 || showResolved);
  const settled = !suspended && ready;
  useEffect(() => {
    if (!settled || !wanted || entry?.loading || (entry?.error && !refreshPending)) return;
    if (reports && !stale && !refreshPending) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // After the stepper settled and the preview painted: one frame later, off the paint.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        if (refreshPending) {
          useReportsTab.getState().refreshDone();
          refreshReportsIndex();
        }
        recheck.current = false;
        void load(hash, lang, stale || refreshPending, count);
      }, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [
    settled,
    wanted,
    reports,
    stale,
    refreshPending,
    entry?.loading,
    entry?.error,
    load,
    hash,
    lang,
    count,
  ]);

  const shown = useMemo(
    () => (showResolved ? [...active, ...resolved] : active),
    [active, resolved, showResolved],
  );
  const selectedId = entry?.selectedId;
  const setSelected = (id: string) => useTooltipReports.getState().select(hash, lang, id);
  const selected =
    shown.find((report) => report.id === selectedId) ??
    (lane && shown.find((report) => report.status === lane)) ??
    shown[0] ??
    null;
  // The editor's pane opening on the page's selection: a resolved or Fixed report is shown (the
  // resolved ones once) and scrolled to, not replaced by the newest live one.
  const handedOff = useRef(!selectedId);
  useEffect(() => {
    if (queue || handedOff.current || !reports || !selectedId) return;
    const target = reports.find((report) => report.id === selectedId);
    if (!target) return;
    handedOff.current = true;
    if (!listed(target)) setShowResolved(true);
    requestAnimationFrame(() =>
      list.current
        ?.querySelector<HTMLElement>(`[data-report="${selectedId}"]`)
        ?.scrollIntoView?.({ block: 'nearest' }),
    );
  }, [queue, reports, selectedId, listed]);
  // On the page, the report it chose is stored, so the editor's pane opens on the same one.
  useEffect(() => {
    if (queue && selected && entry && selected.id !== selectedId)
      useTooltipReports.getState().select(hash, lang, selected.id);
  }, [queue, selected, entry, selectedId, hash, lang]);
  // Ticked reports (this tooltip only: the body is keyed per tooltip, so ticks never carry over).
  const [ticks, setTicks] = useState<ReadonlySet<string>>(() => new Set());
  const ticked = useMemo(
    () => shown.filter((report) => ticks.has(report.id) && isDecidable(report, lane)),
    [shown, ticks, lane],
  );
  const toggleTick = useCallback((id: string) => {
    setTicks((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const decidable = shown.filter((report) => isDecidable(report, lane));
  // Rows are mounted a page at a time (a pile after a patch can hold hundreds): more as the end
  // comes into view, and always through the selected one (keys, a highlight click, End).
  const [rowLimit, setRowLimit] = useState(rowPage);
  const rendered = Math.max(rowLimit, shown.findIndex((report) => report.id === selected?.id) + 1);
  const tickAll = () =>
    setTicks((previous) =>
      decidable.every((report) => previous.has(report.id))
        ? new Set()
        : new Set(decidable.map((report) => report.id)),
    );

  // Badge numbers: the open reports' notes that sit on today's text of the version they were made
  // on, in list order (a stale or whole-tooltip note has no highlight, so no number). Resolved
  // reports get note states too, so a quote whose text is gone reads as changed.
  const contexts = useMemo(
    () => [{ hash, text, globals }, ...variants.filter((view) => view.hash !== hash)],
    [hash, text, globals, variants],
  );
  const hasReports = (reports?.length ?? 0) > 0;
  const [comparison, setComparison] = useState<{
    hash: number;
    lang: Lang;
    catalog: ReportCatalog;
    base: ReportRender;
    enhanced: ReportRender;
  }>();
  useEffect(() => {
    if (!settled || !hasReports) return;
    let live = true;
    void reportCatalog()
      .then(async (catalog) => {
        const other = counterpartOf(catalog, hash);
        if (other === undefined) return;
        const { loadReportRender } = await import('../public/tooltipRender');
        // The editor keeps showing a translation of any age; only the Feedback page follows apps.
        const saved = { ...catalog, english: undefined };
        const [base, enhanced] = await Promise.all([
          loadReportRender(hash, lang, saved),
          loadReportRender(other, lang, saved),
        ]);
        if (
          live &&
          base &&
          enhanced &&
          base.lang === lang &&
          enhanced.lang === lang &&
          base.item.variant === 'base'
        )
          setComparison({ hash, lang, catalog, base, enhanced });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [hash, lang, settled, hasReports]);
  const stored = comparison?.hash === hash && comparison.lang === lang ? comparison : undefined;
  const originalDisplay = useDisplays(contexts, settled && hasReports);
  const compared = useMemo(() => {
    if (!stored || queue) return stored;
    const draftOf = (rendition: ReportRender) => {
      const current =
        contexts.find((context) => context.hash === rendition.viewed) ??
        contexts.find((context) =>
          sameRendition(stored.catalog, context.hash, rendition.item.variant, rendition.item),
        );
      const value = current && originalDisplay?.get(current.hash);
      if (current && value)
        return renderReportDraft(
          rendition,
          current.hash,
          current.text,
          current.globals,
          value.text,
          value.rev,
        );
    };
    const base = draftOf(stored.base);
    const enhanced = draftOf(stored.enhanced);
    return base && enhanced ? { ...stored, base, enhanced } : undefined;
  }, [stored, queue, contexts, originalDisplay]);
  const display = useMemo(() => {
    if (!queue || !compared) return originalDisplay;
    const all = new Map(originalDisplay);
    for (const render of [compared.base, compared.enhanced])
      all.set(render.viewed, { text: render.display, rev: render.rev });
    return all;
  }, [originalDisplay, compared, queue]);
  const noteHash = useCallback(
    (report: PaneReport, note: PaneReport['notes'][number]) => {
      const source = note.source?.viewed_hash ?? quotedHash(report, hash);
      if (!compared || display?.has(source)) return source;
      const variant = note.source?.variant ?? report.variant;
      return (
        [compared.base, compared.enhanced].find((rendition) =>
          sameRendition(compared.catalog, source, variant, rendition.item),
        )?.viewed ?? source
      );
    },
    [compared, display, hash],
  );
  const numbered = useMemo(() => {
    const targets: NoteTarget[] = [];
    if (!display) return targets;
    let number = 0;
    for (const report of active) {
      for (const note of report.notes) {
        const variant = noteHash(report, note);
        const today = display.get(variant);
        if (!today) continue;
        const kind = resolveNote(today.text, today.rev, report, note).kind;
        if (kind === 'exact' || kind === 'moved')
          targets.push({ report, note, number: ++number, variant });
      }
    }
    return targets;
  }, [active, display, noteHash]);
  const numberOf = (report: PaneReport, n: number) =>
    numbered.find((target) => target.report.id === report.id && target.note.n === n)?.number;

  // The pane's own copy of the tooltip when the preview is not on screen (toggle, phone, or a
  // collapsed preview column): the highlights need a rendering to sit on.
  const previewVisible = usePreviewVisible(previewHost);
  const copy = useRef<HTMLDivElement>(null);
  // The copy is the base text: it carries the base's marks (a variant's show on its own preview).
  const showCopy =
    Boolean(queue) || (!previewVisible && numbered.some((target) => target.variant === hash));
  const targets = useCallback(() => {
    const found: HighlightTarget[] = [];
    const host = previewHost.current;
    if (host)
      for (const element of host.querySelectorAll(`.${previewStyles.description}`)) {
        if (element.closest(`.${previewStyles.associated}`)) continue;
        // Each preview body names the tooltip it renders; Compare's diff names none.
        const variant = Number(
          element.closest('[data-preview-hash]')?.getAttribute('data-preview-hash'),
        );
        if (variant) found.push({ element, variant });
      }
    if (copy.current)
      found.push({ element: copy.current.firstElementChild ?? copy.current, variant: hash });
    return found;
  }, [previewHost, hash]);
  const list = useRef<HTMLDivElement>(null);
  const rebuild = useReportHighlights({
    key: `pane:${hash}:${lang}`,
    targets,
    notes: numbered,
    selected: selected?.id ?? null,
    // Registered ranges make Chrome re-check every highlight on each DOM change (a frame per
    // key while typing): the marks pause while the text changes and return once it settles.
    enabled: settled && !typing && numbered.length > 0,
    onSelect: (id) => {
      setSelected(id);
      list.current?.querySelector<HTMLElement>(`[data-report="${id}"]`)?.scrollIntoView({
        block: 'nearest',
      });
    },
  });
  useEffect(() => {
    rebuild.current();
  }, [showCopy, previewVisible, rebuild]);

  // Alt+R or the header entry: focus the first report once it is there. On the Reports page,
  // the page asks (it moved here by keyboard).
  const tabFocus = useReportsTab((state) => state.focusPending);
  const focusPending = queue ? queue.focus : tabFocus;
  const hasRows = shown.length > 0;
  useEffect(() => {
    if (queue) {
      if (focusPending && hasRows) {
        list.current?.focus({ preventScroll: true });
        queue.onFocused();
      }
      return;
    }
    if (!focusPending) return;
    if (hasRows) list.current?.focus();
    // Nothing to focus once this tooltip has answered (no reports, or an error): drop the request
    // rather than steal focus later.
    else if (!wanted || reports || entry?.error) useReportsTab.getState().focusDone();
    else return;
    useReportsTab.getState().focusDone();
  }, [queue, focusPending, hasRows, wanted, reports, entry?.error]);

  // The last decision's line and its Undo, shared with the next tooltip the page moves to.
  const scope = queue ? 'queue' : reportsKey(hash, lang);
  const activity = useReportActivity((state) => (state.scope === scope ? state : null));
  const message = activity?.message ?? '';
  const undo = activity?.undo ?? null;
  const setMessage = (text: string) => useReportActivity.getState().show(scope, text, null);
  const remove = useTooltipReports((state) => state.remove);
  const [pending, setPending] = useState<string | null>(null);
  const advanceMs = useAdvanceSetting((state) => state.ms);
  const advanceTimer = useRef<ReturnType<typeof setTimeout>>();
  const pendingMove = useRef<{
    lane: PaneLane;
    undoing: boolean;
    run(): void;
    resume(restored: ReadonlySet<string>): void;
  } | null>(null);
  useEffect(
    () => () => {
      clearTimeout(advanceTimer.current);
      const move = pendingMove.current;
      pendingMove.current = null;
      if (!move?.undoing) move?.run();
    },
    [],
  );
  /**
   * One decision on one or more reports of this tooltip: each sent on its own with the version it
   * expects, in order. A partial result says which went through and why the others did not.
   */
  async function decide(
    targets: readonly PaneReport[],
    actionFor: (report: PaneReport) => PaneAction | null,
    expected?: (report: PaneReport) => number,
    undoing?: ReportUndo,
  ): Promise<string | null> {
    const jobs = targets.flatMap((report) => {
      const action = actionFor(report);
      return action ? [{ report, action }] : [];
    });
    if (!jobs.length) return null;
    const where = undoing ?? { hash, lang };
    const here = where.hash === hash && where.lang === lang;
    const current = reportAccessIsCurrent(reportsKey(where.hash, where.lang));
    const activityVersion = useReportActivity.getState().resetVersion;
    const heldMove = undoing && here ? pendingMove.current : null;
    if (heldMove) {
      clearTimeout(advanceTimer.current);
      heldMove.undoing = true;
    } else if (!undoing) {
      pendingMove.current?.run();
    }
    const reconcile = queue?.prepareMove();
    setPending(jobs[0]!.report.id);
    setMessage('');
    const done: { before: PaneReport; report: PaneReport; action: PaneAction; version: number }[] =
      [];
    let problem: string | null = null;
    let conflict = false;
    for (const { report, action } of jobs) {
      try {
        const result = await postReportAction(
          report.id,
          expected?.(report) ?? report.version,
          action,
        );
        if (!current()) break;
        const patch: Partial<PaneReport> = { status: result.status, version: result.version };
        if (action.action === 'claim') patch.claimed_by = user.login;
        if (action.action === 'reject') patch.closed_note = action.reason;
        if (result.reopened_at !== undefined) patch.reopened_at = result.reopened_at;
        if (result.reopened_from !== undefined) patch.reopened_from = result.reopened_from;
        if (result.response) patch.response = result.response;
        if (action.action === 'duplicate') patch.duplicate_of = action.of;
        // Spam deletes the screenshots for good (Undo restores the status only): drop them here
        // too, which unmounts the thumbnails and revokes their blobs, including reads in flight.
        if (action.action === 'spam') patch.files_count = 0;
        useTooltipReports.getState().update(where.hash, where.lang, report.id, patch);
        done.push({
          before: report,
          report: { ...report, ...patch },
          action,
          version: result.version,
        });
      } catch (error) {
        if (!current()) break;
        conflict = error instanceof ReportsHttpError && error.status === 409;
        problem = conflict
          ? `${report.id}: ${(error as Error).message}. Reloaded.`
          : `${report.id}: ${errorMessage(error)}`;
        break;
      }
    }
    setPending(null);
    if (!current()) return 'Report access changed.';
    if (conflict) void load(where.hash, where.lang, true, where.hash === hash ? count : null);
    if (done.length) refreshReportsIndex();
    const verb = pastTense[jobs[0]!.action.action] ?? 'changed';
    const first = done[0];
    const summary =
      jobs.length === 1
        ? first
          ? `${first.report.id} ${pastTense[first.action.action] ?? first.report.status}.`
          : ''
        : done.length === jobs.length
          ? `${done.length} reports ${verb}.`
          : `${done.length} of ${jobs.length} ${verb}; the rest were not changed.`;
    const text = [summary, problem].filter(Boolean).join(' ');
    // Undo is the reverse action with the version it expects. A triage is undone by a reopen the
    // Worker allows only to whoever triaged it, while nothing else changed; claim has none.
    const undoable = done.filter(({ action }) =>
      ['triage', 'reject', 'duplicate', 'close', 'spam'].includes(action.action),
    );
    const latestActivity = useReportActivity.getState();
    if (latestActivity.resetVersion === activityVersion) {
      latestActivity.show(
        scope,
        text,
        undoable.length
          ? {
              hash: where.hash,
              lang: where.lang,
              items: undoable.map(({ report, version }) => ({ report, version })),
              label:
                undoable.length === 1 && undoable[0]!.action.action === 'spam'
                  ? `${undoable[0]!.report.id} marked spam; its screenshots are deleted. Undo restores the status only.`
                  : text,
            }
          : null,
      );
    }
    if (done.length) setTicks(new Set());
    if (heldMove) {
      heldMove.resume(
        new Set(done.flatMap(({ report }) => (report.status === heldMove.lane ? [report.id] : []))),
      );
    } else if (undoing) {
      reconcile?.(null, 0);
    } else if (queue && reconcile) {
      // Any status change out of the lane (Claim included) moves the lane.
      const leaving = done.filter(
        ({ before, report }) => before.status === queue.lane && report.status !== queue.lane,
      );
      if (leaving.length)
        moveOn(
          leaving.map(({ report }) => report),
          queue.lane,
          reconcile,
          current,
        );
      else if (done.length) reconcile(null, 0);
    }
    if (conflict) return 'The report changed. Review the latest version and try again.';
    return problem;
  }
  const act = (report: PaneReport, action: PaneAction, expected = report.version) =>
    decide(
      [report],
      () => action,
      () => expected,
    );
  /**
   * After a decision on the Reports page: past the pause, the next report this lane still holds
   * on this tooltip, or (none left) the list moves on as the row leaves.
   */
  function moveOn(
    left: readonly PaneReport[],
    lane: PaneLane,
    reconcile: ReturnType<PaneQueue['prepareMove']>,
    current: () => boolean,
  ) {
    let remaining = left;
    const advanceAt = Date.now() + advanceMs;
    // The lane follows the decision whatever happens to the selection meanwhile: a move still
    // pending when this body goes (a key during the pause) runs then.
    const move = {
      lane,
      undoing: false,
      run() {
        if (pendingMove.current === move) {
          clearTimeout(advanceTimer.current);
          pendingMove.current = null;
        }
        if (!current()) return;
        const to = remaining[0]?.status as PaneLane | undefined;
        reconcile(to && paneLanes.includes(to) ? to : null, remaining.length);
      },
      resume(restored: ReadonlySet<string>) {
        move.undoing = false;
        remaining = remaining.filter((report) => !restored.has(report.id));
        if (pendingMove.current === move && remaining.length) schedule();
        else move.run();
      },
    };
    const schedule = () => {
      clearTimeout(advanceTimer.current);
      advanceTimer.current = setTimeout(
        () => {
          if (current()) {
            const latest =
              useTooltipReports.getState().entries[reportsKey(hash, lang)]?.reports ?? [];
            const order = latest.filter(listed);
            const from = order.findIndex((report) => report.id === remaining.at(-1)!.id);
            const next =
              order.slice(from + 1).find((report) => report.status === lane) ??
              order.find((report) => report.status === lane);
            if (next) setSelected(next.id);
          }
          move.run();
        },
        Math.max(0, advanceAt - Date.now()),
      );
    };
    pendingMove.current = move;
    schedule();
  }
  function skip() {
    if (!queue || !selected) return;
    const from = shown.findIndex((report) => report.id === selected.id);
    const next = shown.slice(from + 1).find((report) => report.status === queue.lane);
    if (next) {
      setSelected(next.id);
      list.current
        ?.querySelector<HTMLElement>(`[data-report="${next.id}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    } else queue.onStep(1);
  }
  function undoLast() {
    if (!undo) return;
    void decide(
      undo.items.map(({ report }) => report),
      () => ({ action: 'reopen' }),
      (report) => undo.items.find((item) => item.report.id === report.id)!.version,
      undo,
    );
  }
  const [confirmDelete, setConfirmDelete] = useState<PaneReport | null>(null);
  async function removeReport(report: PaneReport) {
    const current = reportAccessIsCurrent(reportsKey(hash, lang));
    const activityVersion = useReportActivity.getState().resetVersion;
    const reconcile = queue?.prepareMove();
    setPending(report.id);
    try {
      await deleteReport(report.id);
      if (!current()) return;
      remove(hash, lang, report.id);
      if (useReportActivity.getState().resetVersion === activityVersion)
        setMessage(`${report.id} deleted.`);
      refreshReportsIndex();
      // Its lane loses it; one shown here from another lane has that lane read again.
      reconcile?.(null, report.status === queue?.lane ? 1 : 0);
    } catch (error) {
      // Settled after the session changed: nothing of it belongs to the new one.
      if (current() && useReportActivity.getState().resetVersion === activityVersion)
        setMessage(`${report.id}: ${errorMessage(error)}`);
    } finally {
      setPending(null);
      setConfirmDelete(null);
    }
  }

  function onListKey(event: KeyboardEvent) {
    // Only keys pressed on the list itself: a dialog opened from a row (the screenshot lightbox,
    // portalled but still a React child) or a control inside a row keeps its own keys.
    if (!shown.length || event.defaultPrevented || event.target !== event.currentTarget) return;
    const at = Math.max(
      0,
      shown.findIndex((report) => report.id === selected?.id),
    );
    const to =
      event.key === 'ArrowDown'
        ? Math.min(shown.length - 1, at + 1)
        : event.key === 'ArrowUp'
          ? Math.max(0, at - 1)
          : event.key === 'Home' || event.key === 'PageUp'
            ? 0
            : event.key === 'End' || event.key === 'PageDown'
              ? shown.length - 1
              : -1;
    // The Reports page: past either end the next or previous tooltip; ← back to the list. Its
    // letter keys are the page's (they press the bar's buttons).
    if (queue && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const edge =
        (event.key === 'ArrowDown' && at === shown.length - 1) ||
        (event.key === 'ArrowUp' && at === 0);
      if (edge || event.key === 'ArrowLeft') {
        event.preventDefault();
        if (event.key === 'ArrowLeft') queue.onFocusList();
        else queue.onStep(event.key === 'ArrowDown' ? 1 : -1);
        return;
      }
    }
    if (to >= 0) {
      event.preventDefault();
      setSelected(shown[to]!.id);
      list.current
        ?.querySelector<HTMLElement>(`[data-report="${shown[to]!.id}"]`)
        ?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (queue || event.altKey || event.ctrlKey || event.metaKey || !selected || pending) return;
    if (event.key === 't' && selected.status === 'open') {
      event.preventDefault();
      void act(selected, { action: 'triage' });
    } else if (event.key === 'u' && undo) {
      event.preventDefault();
      undoLast();
    } else if (event.key === ' ' && isDecidable(selected, lane)) {
      event.preventDefault();
      toggleTick(selected.id);
    }
  }

  const listId = useId();
  const maintainer = user.role === 'maintainer';
  const loadingFirst = wanted && !reports && !entry?.error;
  const reportsSkeleton = useSkeletonVisible(loadingFirst && settled, `${hash}:${lang}`, true);
  const compareNotes = compared
    ? numbered.flatMap<ReportCompareNote>(({ report, note, variant, number }) => {
        const source =
          variant === compared.base.viewed
            ? compared.base
            : variant === compared.enhanced.viewed
              ? compared.enhanced
              : undefined;
        if (!source) return [];
        const resolved = resolveNote(source.display, source.rev, report, note);
        if (resolved.kind !== 'exact' && resolved.kind !== 'moved') return [];
        return [
          {
            id: `${report.id}-${note.n}`,
            category: 'other',
            text: note.text,
            mark: { start: resolved.start, end: resolved.end },
            source: { viewed_hash: variant, variant: source.item.variant },
            sourceLabel: note.source && versionLabel(note.source.variant),
            number,
          },
        ];
      })
    : [];
  const copyView = compared ? (
    <LoadBoundary what="the comparison">
      <Suspense fallback={null}>
        <ReportCompare
          base={compared.base}
          enhanced={compared.enhanced}
          primary={hash}
          notes={compareNotes}
          onMarked={(id) => {
            const target = numbered.find(({ report, note }) => `${report.id}-${note.n}` === id);
            if (!target) return;
            setSelected(target.report.id);
            list.current
              ?.querySelector<HTMLElement>(`[data-report="${target.report.id}"]`)
              ?.scrollIntoView({ block: 'nearest' });
          }}
        />
      </Suspense>
    </LoadBoundary>
  ) : (
    showCopy && (
      <div className={styles.copy} ref={copy}>
        {text ? (
          <MarkupSnippet text={text} lang={lang} globals={globals} />
        ) : (
          <p className={styles.muted}>No text in {languageLabel(lang)}.</p>
        )}
      </div>
    )
  );
  const targets2 = ticked.length > 1 ? ticked : selected ? [selected] : [];
  const reportsView = (
    <>
      {previewVisible && numbered.length > 0 && (
        <p className={styles.hint}>Highlights in the preview · click one to select its report</p>
      )}
      {entry?.error && (
        <p className={styles.error} role="alert">
          Cannot load reports: {entry.error}{' '}
          <button
            type="button"
            className={styles.linkButton}
            onClick={() => void load(hash, lang, true, count)}
          >
            Retry
          </button>
        </p>
      )}
      {indexFailed && count === null && !reports && (
        <p className={styles.muted}>Report counts are unavailable right now.</p>
      )}
      {!entry?.error && ((loadingFirst && settled) || reportsSkeleton) && (
        <LoadingSkeleton
          label="Loading reports…"
          shape="rows"
          count={count ?? 3}
          visible={reportsSkeleton}
        />
      )}
      {!settled && !reports && count !== null && count > 0 && (
        <p className={styles.empty}>
          {count} open {count === 1 ? 'report' : 'reports'}
        </p>
      )}
      {!loadingFirst && !active.length && !entry?.error && (
        <p className={styles.empty}>No open reports in {languageLabel(lang)}</p>
      )}
      <div
        ref={list}
        className={styles.list}
        role="listbox"
        aria-label="Reports"
        aria-activedescendant={selected ? `${listId}-${selected.id}` : undefined}
        tabIndex={shown.length ? 0 : -1}
        onKeyDown={onListKey}
        hidden={!shown.length || (!entry?.error && (loadingFirst || reportsSkeleton))}
        style={!entry?.error && (loadingFirst || reportsSkeleton) ? { display: 'none' } : undefined}
      >
        {shown.slice(0, rendered).map((report, index) => (
          <ReportRow
            key={report.id}
            id={`${listId}-${report.id}`}
            report={report}
            selected={report.id === selected?.id}
            first={index === active.length && index > 0}
            numberOf={(n) => numberOf(report, n)}
            onSelect={() => setSelected(report.id)}
            tick={
              isDecidable(report, lane)
                ? { on: ticks.has(report.id), toggle: () => toggleTick(report.id) }
                : undefined
            }
          />
        ))}
        {reports && (shown.length > rendered || entry?.cursor) && (
          <LoadMore
            onVisible={() =>
              shown.length > rendered ? setRowLimit(rendered + rowPage) : void loadMore(hash, lang)
            }
            busy={entry?.loadingMore}
            at={rendered + (reports?.length ?? 0)}
          />
        )}
      </div>
      {(resolved.length > 0 || (reports === null && !showResolved && count === 0)) && (
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => setShowResolved((value) => !value)}
        >
          {showResolved
            ? 'Hide resolved reports'
            : reports === null
              ? 'Show resolved reports'
              : `Show ${resolved.length} resolved`}
        </button>
      )}
    </>
  );
  const barView = (
    <div
      className={styles.bar}
      role="group"
      aria-label="Report actions"
      // The live region stays mounted for announcements; with nothing in it the bar has no chrome.
      data-empty={(!selected && !undo && !message) || undefined}
    >
      <p className={styles.status} role="status" aria-live="polite">
        {undo ? (
          <>
            {undo.label}{' '}
            {/* The page's bar holds Undo for a selected report; with none (the decided one is
                hidden now) the line keeps it, with its key. */}
            {(!queue || !selected) && (
              <button
                type="button"
                className={styles.linkButton}
                disabled={Boolean(pending)}
                data-keys={queue ? 'u' : undefined}
                onClick={undoLast}
              >
                Undo
              </button>
            )}
          </>
        ) : (
          message
        )}
      </p>
      {selected && (
        <ActionBar
          key={selected.id}
          report={selected}
          targets={targets2}
          others={shown.filter(
            (report) =>
              report.id !== selected.id &&
              !['duplicate', 'withdrawn', 'spam'].includes(report.status),
          )}
          login={user.login}
          maintainer={maintainer}
          busy={pending !== null}
          onAction={(action) => act(selected, action)}
          onDecide={(actionFor, keyboardReject) => {
            // Reject can replace its opener when the next report becomes selected.
            if (
              keyboardReject &&
              queue &&
              active.some((report) => isActive(report) && !targets2.includes(report))
            )
              list.current?.focus({ preventScroll: true });
            return decide(targets2, actionFor);
          }}
          onDelete={() => setConfirmDelete(selected)}
          onClearTicks={() => setTicks(new Set())}
          onTickAll={decidable.length > 1 ? tickAll : undefined}
          queue={
            queue && {
              lane: queue.lane,
              canUndo: Boolean(undo) && !pending,
              onUndo: undoLast,
              onSkip: skip,
              onOpenEditor: queue.onOpenEditor,
            }
          }
        />
      )}
      {selected && !queue && (
        <p className={styles.keys} aria-hidden="true">
          ↑↓ select · T triage · Space tick · U undo · Alt+R opens this tab
        </p>
      )}
    </div>
  );
  return (
    <DisplayContext.Provider value={display ? { displays: display, noteHash } : null}>
      <div className={styles.body} data-queue={queue ? '' : undefined}>
        {queue ? (
          <div className={styles.columns}>
            {copyView}
            <div className={styles.reportsColumn}>{reportsView}</div>
          </div>
        ) : (
          <>
            {copyView}
            {reportsView}
          </>
        )}
        {barView}
        {confirmDelete && (
          <Dialog
            title={`Delete ${confirmDelete.id}?`}
            compact
            busy={pending !== null}
            onClose={() => setConfirmDelete(null)}
            footer={
              <>
                <button type="button" data-autofocus onClick={() => setConfirmDelete(null)}>
                  Cancel
                </button>
                <button type="button" onClick={() => void removeReport(confirmDelete)}>
                  Delete report
                </button>
              </>
            }
          >
            <p>
              The report, its notes, its history, and its screenshots are removed for good. This
              cannot be undone.
            </p>
          </Dialog>
        )}
      </div>
    </DisplayContext.Provider>
  );
}

/** Whether the page's preview is on screen (a hidden or collapsed one measures 0 × 0). */
function usePreviewVisible(host: RefObject<HTMLElement | null>) {
  const [visible, setVisible] = useState(false);
  const watched = useRef<{ element: HTMLElement | null; observer?: ResizeObserver }>({
    element: null,
  });
  // The host element changes when the preview moves between the column and the page, so check
  // after every render, but subscribe again only for a different element.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const element = host.current;
    if (watched.current.element === element && watched.current.observer) return;
    watched.current.observer?.disconnect();
    watched.current = { element };
    if (!element) {
      setVisible(false);
      return;
    }
    const rect = element.getBoundingClientRect();
    setVisible(rect.width > 0 && rect.height > 0);
    // The observer's own box: no layout read on each resize (the preview grows as you type).
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setVisible(entry.contentRect.width > 0 && entry.contentRect.height > 0);
    });
    observer.observe(element);
    watched.current.observer = observer;
  });
  useEffect(() => () => watched.current.observer?.disconnect(), []);
  return visible;
}

function Trust({ report }: { report: PaneReport }) {
  if (report.trust === 'anonymous')
    return (
      <span
        className={styles.trust}
        data-trust="anonymous"
        title="Anonymous report: counts for much less"
      >
        ○&nbsp;anonymous
      </span>
    );
  const login = report.reporter_login ?? 'account';
  if (report.trust === 'role')
    return (
      <span className={styles.trust} data-trust="role" title="Filed by a role holder">
        ◆&nbsp;{login}
      </span>
    );
  return (
    <span
      className={styles.trust}
      data-trust="account"
      title="Signed-in reporter; accepted = fixed or closed"
    >
      ●&nbsp;{login}
    </span>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};
const safeLink = (url: string | null | undefined) =>
  url && /^https:\/\//i.test(url) && hostOf(url) ? url : undefined;

function ReportRow({
  id,
  report,
  selected,
  first,
  numberOf,
  onSelect,
  tick,
}: {
  id: string;
  report: PaneReport;
  selected: boolean;
  /** The first resolved report: a rule above it. */
  first: boolean;
  numberOf(n: number): number | undefined;
  onSelect(): void;
  /** Its tick box (Space), for deciding several at once; absent when it cannot be decided. */
  tick?: { on: boolean; toggle(): void };
}) {
  const settings = useSyncedSettings();
  const variant =
    report.variant === 'base'
      ? null
      : report.variant === 'enhanced'
        ? 'Enhanced'
        : 'Tooltip override';
  const source = safeLink(report.source_url);
  const history = report.status === 'withdrawn' ? null : report.reporter_history;
  const quiet = [
    report.claimed_by && `Claimed by ${report.claimed_by}`,
    report.same_count > 0 && `Same issue ×${report.same_count + 1}`,
    history && `${history.filed} filed, ${history.accepted} accepted`,
  ].filter(Boolean);
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      data-report={report.id}
      data-first-resolved={first || undefined}
      className={styles.report}
      onClick={onSelect}
    >
      <div className={styles.reportHead}>
        {tick && (
          <input
            type="checkbox"
            className={styles.tick}
            checked={tick.on}
            tabIndex={-1}
            aria-label={`Tick ${report.id}`}
            title="Tick (Space)"
            data-keys={selected ? 'space' : undefined}
            onClick={(event) => event.stopPropagation()}
            onChange={tick.toggle}
          />
        )}
        <span className={styles.id}>{report.id}</span>
        <span className={styles.statusText} data-status={report.status}>
          {statusLabels[report.status]}
        </span>
        <span className={styles.category}>
          {categoryLabels[report.category] ?? report.category}
        </span>
        {variant && <span className={styles.meta}>{variant}</span>}
        {report.seen_lang && report.seen_lang !== report.lang && (
          <span className={styles.meta}>
            Reported for {languageLabel(report.seen_lang as Lang)} ·{' '}
            {languageLabel(report.lang as Lang)} fallback
          </span>
        )}
        <span className={styles.right}>
          <span className={styles.meta} title={exactDate(report.created_at * 1000, settings)}>
            {age(report.created_at)}
          </span>
          <Trust report={report} />
        </span>
      </div>
      {report.status === 'withdrawn' ? (
        <p className={styles.muted}>Withdrawn by the reporter; the text is removed.</p>
      ) : (
        <>
          {report.notes.map((note) => (
            <NoteView key={note.n} report={report} note={note} number={numberOf(note.n)} />
          ))}
          {report.note && (
            <div className={styles.overall}>
              <span className={styles.meta}>Overall note</span>
              <p className={styles.noteText}>{report.note}</p>
            </div>
          )}
          {(report.links.length > 0 || source || report.files_count > 0) && (
            <div className={styles.evidence}>
              {report.files_count > 0 && (
                <ReportScreenshots id={report.id} count={report.files_count} />
              )}
              {report.links.map((link) => {
                const href = safeLink(link);
                return (
                  <span key={link} className={styles.link}>
                    Video:{' '}
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {link.replace(/^https:\/\//, '')}
                      </a>
                    ) : (
                      link
                    )}{' '}
                    <span className={styles.meta}>({hostOf(link)})</span>
                  </span>
                );
              })}
              {report.source_url && (
                <span className={styles.link}>
                  Source:{' '}
                  {source ? (
                    <a href={source} target="_blank" rel="noopener noreferrer">
                      {report.source_url.replace(/^https:\/\//, '')}
                    </a>
                  ) : (
                    report.source_url
                  )}
                </span>
              )}
            </div>
          )}
        </>
      )}
      {report.duplicate_of && <p className={styles.muted}>Duplicate of {report.duplicate_of}</p>}
      {report.reopened_at && (
        <p className={styles.muted}>
          Reopened {age(report.reopened_at)} ago
          {report.reopened_from && ` · was ${statusLabels[report.reopened_from]}`}
        </p>
      )}
      {report.closed_note && (report.status === 'rejected' || report.reopened_at) && (
        <p className={styles.muted}>
          {isActive(report) ? 'Previous verdict' : 'Verdict'}
          {' · '}
          {rejectReasons.find(([reason]) => reason === report.closed_note)?.[1] ??
            report.closed_note}
        </p>
      )}
      {report.response && (
        <div className={styles.overall}>
          <span className={styles.meta}>Response from {report.response.by}</span>
          <p className={styles.noteText}>{report.response.text}</p>
        </div>
      )}
      {quiet.length > 0 && <p className={styles.quiet}>{quiet.join(' · ')}</p>}
    </div>
  );
}

/** The note's place in today's text, from the core resolver (same text the preview renders). */
function NoteView({
  report,
  note,
  number,
}: {
  report: PaneReport;
  note: PaneReport['notes'][number];
  number: number | undefined;
}) {
  const category =
    note.category !== report.category ? (categoryLabels[note.category] ?? note.category) : null;
  const metadata = [note.source && versionLabel(note.source.variant), category]
    .filter(Boolean)
    .join(' · ');
  const whole = note.whole || !note.exact;
  return (
    <div className={styles.note}>
      <span
        className={styles.number}
        data-empty={number === undefined || undefined}
        aria-hidden={number === undefined || undefined}
      >
        {number ?? ''}
      </span>
      <div className={styles.noteBody}>
        {whole ? (
          <span className={styles.quoteLine}>
            <span className={styles.whole}>Whole tooltip</span>
            {metadata && <span className={styles.meta}> · {metadata}</span>}
          </span>
        ) : (
          <NoteQuote report={report} note={note} metadata={metadata} />
        )}
        {note.text && <p className={styles.noteText}>{note.text}</p>}
      </div>
    </div>
  );
}

function NoteQuote({
  report,
  note,
  metadata,
}: {
  report: PaneReport;
  note: PaneReport['notes'][number];
  metadata: string;
}) {
  const state = useNoteState(report, note);
  if (state === 'stale')
    return (
      <span className={styles.stale}>
        <strong>Text changed since this report.</strong> Original:{' '}
        <q className={styles.quote}>{note.exact}</q>
        {metadata && <span className={styles.meta}> · {metadata}</span>}
      </span>
    );
  return (
    <span className={styles.quoteLine}>
      <q className={styles.quote}>{note.exact}</q>
      {state === 'moved' && <span className={styles.meta}> · moved</span>}
      {metadata && <span className={styles.meta}> · {metadata}</span>}
    </span>
  );
}

type Display = { text: string; rev: string };

/** Today's display text and revision of the base and each enhanced version, for note states. */
const DisplayContext = createContext<{
  displays: Map<number, Display>;
  noteHash(report: PaneReport, note: PaneReport['notes'][number]): number;
} | null>(null);

function useNoteState(report: PaneReport, note: PaneReport['notes'][number]) {
  const context = useContext(DisplayContext);
  // Not computed yet, or a version the preview cannot show now: the quote, with no verdict.
  const today = context?.displays.get(context.noteHash(report, note));
  if (!today) return 'unknown';
  return resolveNote(today.text, today.rev, report, note).kind;
}

/** Each version's display text, once per text change (core displayText, the selectors' basis). */
function useDisplays(contexts: readonly PaneVariant[], enabled: boolean) {
  const previous = useRef<{ hash: number; text: string }[] | null>(null);
  const displays = useMemo(() => {
    if (!enabled) return null;
    const next = contexts.map((context) => ({
      hash: context.hash,
      text: displayText(context.text, context.globals),
    }));
    // The same display texts (new globals or variant objects with the same result): keep the
    // computed map, so the notes and numbers do not blank while it is recomputed.
    const last = previous.current;
    if (
      last?.length === next.length &&
      last.every((entry, i) => entry.hash === next[i]!.hash && entry.text === next[i]!.text)
    )
      return last;
    return (previous.current = next);
  }, [contexts, enabled]);
  const [value, setValue] = useState<{
    source: typeof displays;
    map: Map<number, Display>;
  } | null>(null);
  useEffect(() => {
    if (displays === null) return;
    let live = true;
    void Promise.all(
      displays.map(({ hash, text }) =>
        displayRevision(text).then((rev) => [hash, { text, rev }] as const),
      ),
    ).then((entries) => {
      if (live) setValue({ source: displays, map: new Map(entries) });
    });
    return () => {
      live = false;
    };
  }, [displays]);
  return value?.source === displays ? value.map : null;
}

/** The Reports page's part of the bar: its lane, Skip, Undo, and Open in editor. */
interface BarQueue {
  lane: PaneLane;
  canUndo: boolean;
  onUndo(): void;
  onSkip(): void;
  onOpenEditor(): void;
}

/** A key's letter on its button (the Reports page; every key has a visible button). */
const Key = ({ k }: { k: string }) => (
  <kbd className={styles.key} aria-hidden="true">
    {k}
  </kbd>
);

function ActionBar({
  report,
  targets,
  others,
  login,
  maintainer,
  busy,
  onAction,
  onDecide,
  onDelete,
  onClearTicks,
  onTickAll,
  queue,
}: {
  report: PaneReport;
  /** What the decision buttons act on: the ticked reports (two or more), else the selected one. */
  targets: readonly PaneReport[];
  others: PaneReport[];
  login: string;
  maintainer: boolean;
  busy: boolean;
  onAction(action: PaneAction): Promise<string | null>;
  onDecide(
    actionFor: (report: PaneReport) => PaneAction | null,
    keyboardReject?: boolean,
  ): Promise<string | null>;
  onDelete(): void;
  onClearTicks(): void;
  /** Tick (or untick) every report the bar can decide (A); absent with fewer than two. */
  onTickAll?(): void;
  queue?: BarQueue;
}) {
  const [responding, setResponding] = useState(false);
  const [response, setResponse] = useState('');
  const [responseError, setResponseError] = useState<string | null>(null);
  const responseId = useId();
  const phone = useMedia(phoneQuery);
  // Phones: Duplicate of… in ⋯ turns the menu into the desktop picker's target list.
  const [picking, setPicking] = useState(false);
  const live = isActive(report);
  if (report.status === 'withdrawn' && !queue)
    return <p className={styles.scope}>{report.id} · withdrawn</p>;
  const many = targets.length > 1;
  const n = many ? ` ${targets.length}` : '';
  const lane = queue?.lane;
  const canReopen = !live && (report.status !== 'spam' || maintainer);
  // The page's solid button (Enter): Triage in To triage, Open in editor in the other lanes.
  const solidOpens = Boolean(queue && lane !== 'open');
  const triage = !many
    ? live && report.status === 'open'
    : targets.some((t) => t.status === 'open');
  // To triage keeps Claim in ⋯ (it is not a triage decision); To fix shows it with its key.
  const claimShown = live && report.claimed_by !== login && !many && (!queue || lane === 'triaged');
  const more: { label: string; run(): void; danger?: boolean; keep?: boolean }[] = [];
  if (!many) {
    if (queue && lane === 'open' && live && report.claimed_by !== login)
      more.push({ label: 'Claim', run: () => void onAction({ action: 'claim' }) });
    if (live || report.status === 'fixed')
      more.push({ label: 'Close', run: () => void onAction({ action: 'close' }) });
    if (report.status !== 'spam' && report.status !== 'withdrawn')
      more.push({
        label: 'Respond…',
        run: () => {
          setResponseError(null);
          setResponding(true);
        },
      });
    if (live && maintainer)
      more.push({ label: 'Spam', run: () => void onAction({ action: 'spam' }), danger: true });
    if (maintainer) more.push({ label: 'Delete…', run: onDelete, danger: true });
  }
  const duplicateChoices = many ? targets : others;
  const duplicateList = (close: () => void) => (
    <ul className={styles.menu}>
      {duplicateChoices.map((other) => (
        <li key={other.id}>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              close();
              // Ticked: keep the chosen report, the other ticked ones are its duplicates.
              if (many)
                void onDecide((target) =>
                  target.id !== other.id && isActive(target)
                    ? { action: 'duplicate', of: other.id }
                    : null,
                );
              else void onAction({ action: 'duplicate', of: other.id });
            }}
          >
            {many && 'Keep '}
            <span className={styles.id}>{other.id}</span>{' '}
            {categoryLabels[other.category] ?? other.category}
          </button>
        </li>
      ))}
    </ul>
  );
  // Phones: the thumb bar holds the solid decision, Reject, Skip, and ⋯; the rest move into ⋯.
  const slim = Boolean(queue) && phone;
  const thumb: typeof more = [];
  if (slim) {
    if (claimShown) thumb.push({ label: 'Claim', run: () => void onAction({ action: 'claim' }) });
    if ((many || live) && duplicateChoices.length > 0)
      thumb.push({
        label: many ? 'Duplicates of…' : 'Duplicate of…',
        run: () => setPicking(true),
        keep: true,
      });
    if (canReopen && !many)
      thumb.push({ label: 'Reopen', run: () => void onAction({ action: 'reopen' }) });
    if (onTickAll && !many) thumb.push({ label: 'Tick all', run: onTickAll });
    if (queue!.canUndo) thumb.push({ label: 'Undo', run: queue!.onUndo });
  }
  const menu = [...thumb, ...more];
  return (
    <>
      <p className={styles.scope}>
        {many ? (
          <>
            {targets.length} reports ticked ·{' '}
            <button type="button" className={styles.linkButton} onClick={onClearTicks}>
              Clear
            </button>
          </>
        ) : (
          <>
            {report.id} · {statusLabels[report.status]}
          </>
        )}
      </p>
      <span className={styles.actions}>
        {solidOpens && (
          <button
            type="button"
            className={`${styles.action} ${styles.solid}`}
            data-keys="enter e"
            onClick={queue!.onOpenEditor}
          >
            Open in editor <Key k="⏎" />
          </button>
        )}
        {triage && (
          <button
            type="button"
            className={`${styles.action} ${queue && lane === 'open' ? styles.solid : ''}`}
            disabled={busy}
            title="Triage (T)"
            data-keys={queue && lane === 'open' ? 'enter t' : 't'}
            onClick={() =>
              void onDecide((target) => (target.status === 'open' ? { action: 'triage' } : null))
            }
          >
            Triage{n}
            {queue && lane === 'open' && <Key k="⏎" />}
          </button>
        )}
        {claimShown && !slim && (
          <button
            type="button"
            className={styles.action}
            disabled={busy}
            data-keys="c"
            onClick={() => onAction({ action: 'claim' })}
          >
            Claim
            {queue && <Key k="C" />}
          </button>
        )}
        {(many || live) && (
          <span data-keys="r" className={styles.wrap}>
            <Popover
              label="Reject reason"
              className={styles.action}
              flush
              width={208}
              trigger={
                <>
                  Reject{n} {queue && <Key k="R" />}
                  <span className={styles.caret}>▾</span>
                </>
              }
            >
              {(close) => (
                <ul className={styles.menu}>
                  {rejectReasons.map(([reason, label]) => (
                    <li key={reason}>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={(event) => {
                          close();
                          void onDecide(
                            (target) => (isActive(target) ? { action: 'reject', reason } : null),
                            event.detail === 0,
                          );
                        }}
                      >
                        {label}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Popover>
          </span>
        )}
        {(many || live) && duplicateChoices.length > 0 && !slim && (
          <span data-keys="d" className={styles.wrap}>
            <Popover
              label={many ? 'Keep which report' : 'Duplicate of'}
              className={styles.action}
              flush
              width={288}
              trigger={
                <>
                  {many ? 'Duplicates of…' : 'Duplicate of…'} {queue && <Key k="D" />}
                </>
              }
            >
              {(close) => duplicateList(close)}
            </Popover>
          </span>
        )}
        {canReopen && !many && !slim && (
          <button
            type="button"
            className={styles.action}
            disabled={busy}
            onClick={() => onAction({ action: 'reopen' })}
          >
            Reopen
          </button>
        )}
        {onTickAll && !many && !slim && (
          <button type="button" className={styles.action} data-keys="a" onClick={onTickAll}>
            Tick all
            {queue && <Key k="A" />}
          </button>
        )}
        {queue && (
          <button type="button" className={styles.action} data-keys="s" onClick={queue.onSkip}>
            Skip <Key k="S" />
          </button>
        )}
        {queue && !slim && (
          <button
            type="button"
            className={styles.action}
            data-keys="u"
            disabled={!queue.canUndo}
            onClick={queue.onUndo}
          >
            Undo <Key k="U" />
          </button>
        )}
        {menu.length > 0 && (
          <Popover
            label="More report actions"
            className={styles.action}
            flush
            width={176}
            triggerLabel="More report actions"
            trigger={<>⋯</>}
            onOpenChange={(open) => {
              if (!open) setPicking(false);
            }}
          >
            {(close) =>
              picking ? (
                duplicateList(close)
              ) : (
                <ul className={styles.menu}>
                  {menu.map((item) => (
                    <li key={item.label}>
                      <button
                        type="button"
                        disabled={busy}
                        data-danger={item.danger || undefined}
                        onClick={() => {
                          if (!item.keep) close();
                          item.run();
                        }}
                      >
                        {item.label}
                      </button>
                    </li>
                  ))}
                </ul>
              )
            }
          </Popover>
        )}
      </span>
      {responding && (
        <Dialog
          title={`Respond to ${report.id}`}
          busy={busy}
          onClose={() => setResponding(false)}
          footer={
            <>
              <button
                type="button"
                className={styles.action}
                disabled={busy || !response.trim()}
                onClick={async () => {
                  const problem = await onAction({ action: 'respond', text: response.trim() });
                  if (problem) {
                    setResponseError(problem);
                  } else {
                    setResponse('');
                    setResponding(false);
                  }
                }}
              >
                Send response
              </button>
              <button
                type="button"
                className={styles.action}
                disabled={busy}
                onClick={() => setResponding(false)}
              >
                Cancel
              </button>
            </>
          }
        >
          <label htmlFor={responseId}>Response from {login}</label>
          <textarea
            id={responseId}
            className={styles.responseField}
            value={response}
            rows={4}
            maxLength={1000}
            disabled={busy}
            onChange={(event) => {
              setResponse(event.target.value);
              setResponseError(null);
            }}
          />
          {responseError && <p role="alert">{responseError}</p>}
        </Dialog>
      )}
    </>
  );
}

/** Report rows mounted at first, and added each time the end of the list comes into view. */
const rowPage = 15;

/** A report the bar can decide and tick (the Fixed lane has no several-at-once decisions). */
function isDecidable(report: PaneReport, lane: PaneLane | undefined) {
  return lane !== 'fixed' && isActive(report);
}

/** The end of a long list: the next page loads once this comes into view. */
function LoadMore({
  onVisible,
  busy,
  at,
}: {
  onVisible(): void;
  busy?: boolean;
  /** Rows shown and loaded: after each growth the end is checked again (it may still be in view). */
  at: number;
}) {
  const element = useRef<HTMLParagraphElement>(null);
  const latest = useRef(onVisible);
  latest.current = onVisible;
  useEffect(() => {
    const target = element.current;
    if (!target || typeof IntersectionObserver === 'undefined') return;
    // A little ahead of the end, so the next rows are there before the reader reaches it.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current();
      },
      { rootMargin: '0px 0px 400px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [busy, at]);
  return (
    <p ref={element} className={styles.muted}>
      {busy ? (
        'Loading more reports…'
      ) : (
        <button type="button" className={styles.linkButton} onClick={onVisible}>
          Load more reports
        </button>
      )}
    </p>
  );
}

const ReportsBodyMemo = memo(ReportsBody);
