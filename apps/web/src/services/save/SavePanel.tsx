import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useLayoutEffect,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { resolveCompendiumLink, type CompendiumData } from '@clarity/core';
import { apiUrl, type User } from '../api';
import { loadCompendium } from '../compendium';
import { errorMessage } from '../http';
import { sameUser, useAuthStore } from '../../stores/auth';
import { sessionToken } from '../session';
import { useDataStore } from '../../stores/data';
import {
  useConflictStore,
  useOpenConflicts,
  usePausedForOtherTab,
  type BeginResult,
} from '../../stores/conflicts';
import { useDraftStore } from '../../stores/drafts';
import { usePreviewReviewStore } from '../../stores/previewReview';
import { publishLanguages } from '../../features/auth/permissions';
import { CompendiumDiff } from '../../features/compendium/CompendiumDiff';
import { SourceRef } from '../../features/compendium/SourceRef';
import { linkLocation, matchLocation } from '../../features/compendium/sourceLocation';
import { useCompendiumStore } from '../../features/compendium/store';
import { ShellOverlay } from '../../features/navigation/ShellOverlay';
import styles from './SavePanel.module.scss';
import { saveCurrent, saveRemainder } from './currentSave';
import { useSaveNotice } from './notice';
import { startSaveRecovery } from './recovery';
import { permissionError, prepareChanges } from './pipeline';
import { requestSaveValidation } from './validationWorker';
import { liveFallback, noImpactAvailable } from './fallback';
import type { TooltipValidationIssue } from '@clarity/core';
import {
  currentOpener,
  useSaveProgress,
  useSaveState,
  visitSaveTooltip,
  type SaveReview,
} from './state';
import { openDraftSaveReview } from './openReview';
import { changedSources, linksCompendium, sourceKey, type ChangedSource } from './compendiumSource';
import { SaveSummary, type RowState } from './SaveSummary';
import { autoMessage, blocksOrClears, saveGroups, tooltipName } from './saveGroups';
import type { Destination } from '../../features/review/batches/saveDestination';

// Scheduled changes (P3a): the Destination row and the batch save path. The build-switch test is
// inline on the import, so a switch-OFF build has neither (I6).
const destinationChunk = () =>
  import.meta.env.VITE_SCHEDULED_ENABLED === '1'
    ? import('../../features/review/batches/Destination')
    : Promise.reject(new Error('Scheduled changes are off'));
const DestinationRow =
  import.meta.env.VITE_SCHEDULED_ENABLED === '1'
    ? lazy(() => destinationChunk().then((module) => ({ default: module.DestinationRow })))
    : null;

/**
 * The save session controller: always mounted by the Layout, independent of any popover, so
 * closing the drafts popover never loses a conflict, the submitted snapshot, or a result.
 */
export function SaveController() {
  const review = useSaveState((state) => state.review);
  const generation = useDraftStore((state) => state.generation);
  const showNotice = useSaveNotice((state) => state.show);
  // Conflict rows and their saved copy follow the drafts of the signed-in account.
  useEffect(() => useConflictStore.getState().start(), []);
  useEffect(startSaveRecovery, []);
  useEffect(() => {
    // A review lists one account's drafts: switching accounts closes it, keeping the drafts.
    return () => {
      if (useSaveState.getState().review) useSaveState.getState().close();
    };
  }, [generation]);
  return review ? <SaveSession review={review} onSaved={showNotice} /> : null;
}

function resumeReview() {
  const { review } = useSaveState.getState();
  const data = useDataStore.getState().data;
  if (!review || !data) return;
  const drafts = useDraftStore.getState().drafts;
  const submitted: SaveReview['submitted'] = {};
  const changes = review.changes.flatMap((change) => {
    const { hash } = change;
    if (!review.submitted[hash]) return [change];
    const draft = drafts[hash];
    if (!draft) return [];
    submitted[hash] = draft;
    return [
      {
        hash,
        base: data.bundle.tooltips[hash] ? draft.base : null,
        next: draft.next,
        translationRevisions: draft.translationRevisions,
      },
    ];
  });
  if (changes.length)
    useSaveState.setState({
      review: { changes, submitted },
      visitingTooltip: false,
      locked: true,
      ...currentOpener(),
    });
  else useSaveState.getState().close();
}

/**
 * The drafts popover or sheet body: how many drafts, the last save result, the `children` (the
 * draft rows) and the one primary action, Review and save. The review itself is the controller's;
 * `onReview` lets the host close its overlay before the native dialog opens.
 */
export function SavePanel({
  className,
  onReview,
  onResolve,
  children,
}: {
  className?: string;
  onReview?: () => void;
  /** Takes the user to a tooltip that still has conflicts to resolve. */
  onResolve?: (hash: number) => void;
  children?: ReactNode;
}) {
  const drafts = useDraftStore((state) => state.drafts);
  const user = useAuthStore((state) => state.user);
  const review = useSaveState((state) => state.review);
  const visitingTooltip = useSaveState((state) => state.visitingTooltip);
  const notice = useSaveNotice((state) => state.notice);
  const dismiss = useSaveNotice((state) => state.dismiss);
  const count = Object.keys(drafts).length;
  const conflicts = useOpenConflicts();
  const paused = usePausedForOtherTab();
  const open = conflicts.reduce((sum, conflict) => sum + conflict.total, 0);
  // Edits no Base/Enhanced preview has shown yet. Saving stays allowed: this only says so.
  const unpreviewed = usePreviewReviewStore(
    (state) => Object.values(state.entries).filter((entry) => entry.dirty > entry.reviewed).length,
  );
  const action = visitingTooltip ? (
    <button
      type="button"
      data-autofocus
      data-drafts-review
      onClick={() => {
        onReview?.();
        resumeReview();
      }}
    >
      Resume save review
    </button>
  ) : open > 0 ? (
    // Saving waits until every conflict is resolved; this takes the user to the next one.
    <button
      type="button"
      data-autofocus
      data-drafts-resolve
      onClick={() => {
        onReview?.();
        onResolve?.(conflicts[0]!.hash);
      }}
    >
      {open === 1 ? 'Resolve 1 conflict' : `Resolve ${open} conflicts`}
    </button>
  ) : (
    <button
      type="button"
      data-autofocus
      data-drafts-review
      disabled={!apiUrl || !user?.role || !count || Boolean(review) || paused}
      onClick={() => {
        dismiss();
        onReview?.();
        openDraftSaveReview();
      }}
    >
      {count > 1 ? `Review and save ${count} drafts` : 'Review and save draft'}
    </button>
  );
  // The count and the one primary action share the pinned head line, above any list, so the
  // action is reachable without scrolling at any draft count.
  return (
    <section aria-label="Save drafts" className={className}>
      <div className={styles.head}>
        <p data-summary>
          {count === 0 ? 'No local drafts' : `${count} local ${count === 1 ? 'draft' : 'drafts'}`}
        </p>
        {action}
      </div>
      {unpreviewed > 0 && (
        <p data-unpreviewed>
          {unpreviewed === 1 ? '1 change' : `${unpreviewed} changes`} not previewed. You can still
          save.
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {children}
    </section>
  );
}

/** What the user is told when somebody else saved the same tooltips first. */
export function conflictNotice(outcome: BeginResult, saved = 0): string {
  const tooltips = outcome.tooltips === 1 ? '1 tooltip' : `${outcome.tooltips} tooltips`;
  const open = outcome.markers + outcome.rows;
  const merged = outcome.merged
    ? ` ${outcome.merged} text${outcome.merged === 1 ? '' : 's'} merged automatically.`
    : '';
  const prefix = saved
    ? `Saved ${saved} tooltip(s). The remaining drafts were kept.`
    : 'Nothing was saved:';
  const changed = `${prefix} ${tooltips} changed on the server meanwhile.`;
  return open > 0
    ? `${changed} Resolve ${open === 1 ? '1 conflict' : `${open} conflicts`} in the editor, then review and save again.${merged}`
    : `${changed}${merged || ' Your edits were merged.'} Review and save again.`;
}

/**
 * What the Save popover keeps across an accidental close (owner 2026-11-28, Q6): open rows and the
 * scroll position for 10 seconds, the Save-to choice, and a typed message until those changes are
 * saved (or the set of changed tooltips differs).
 */
const VIEW_MEMORY_MS = 10_000;
const kept = {
  view: { key: '', at: 0, open: [] as string[], scroll: 0 },
  destination: { kind: 'current' } as Destination,
  message: { key: '', text: '' },
};
const changeKey = (changes: SaveReview['changes']) =>
  changes
    .map(({ hash }) => hash)
    .sort((a, b) => a - b)
    .join(',');

const accountChanged = (generation: number) => useDraftStore.getState().generation !== generation;

/** The Review row of the first translation a save changed that this account can publish. */
function savedTranslation(changes: SaveReview['changes'], user: User | null) {
  for (const { hash, base, next, translationRevisions } of changes)
    for (const lang of publishLanguages(user))
      if (
        translationRevisions?.[lang] !== undefined ||
        base?.text[lang]?.text !== next.text[lang]?.text
      )
        return { key: `${hash}:${lang}`, lang };
}

function SaveSession({
  review,
  onSaved,
}: {
  review: SaveReview;
  onSaved(message: string, review?: ReturnType<typeof savedTranslation>): void;
}) {
  const data = useDataStore((state) => state.data);
  const user = useAuthStore((state) => state.user);
  const close = useSaveState((state) => state.close);
  const visitingTooltip = useSaveState((state) => state.visitingTooltip);
  const changes = review.changes;
  const openConflicts = useOpenConflicts();
  const key = useMemo(() => changeKey(changes), [changes]);
  const groups = useMemo(() => saveGroups(changes), [changes]);
  const auto = useMemo(
    () => (data ? autoMessage(groups, (hash) => tooltipName(hash, data)) : ''),
    [groups, data],
  );
  // A hand-typed message; empty means the automatic one (clearing the field brings it back).
  const [typed, setTyped] = useState(() => (kept.message.key === key ? kept.message.text : ''));
  const type = (text: string) => {
    setTyped(text);
    kept.message = { key, text };
  };
  const commitMessage = typed.trim() || auto || `Update ${changes.length} tooltip(s)`;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    const remembered = kept.view.key === key && Date.now() - kept.view.at < VIEW_MEMORY_MS;
    if (remembered) return new Set(kept.view.open);
    const rows = groups.flatMap((group) => group.rows.map((row) => row.key));
    // Three changes or fewer read open; more start as a one-screen overview.
    return new Set(rows.length <= 3 ? rows : []);
  });
  const toggleRows = useCallback(
    (keys: readonly string[], value: boolean) =>
      setOpen((current) => {
        const next = new Set(current);
        for (const row of keys) {
          if (value) next.add(row);
          else next.delete(row);
        }
        return next;
      }),
    [],
  );
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const scroll = useRef(
    kept.view.key === key && Date.now() - kept.view.at < VIEW_MEMORY_MS ? kept.view.scroll : 0,
  );
  // The popover opens beside the control that opened it (and focus goes back there). Opened from
  // the Drafts popover (which closes), or with the opener gone, it is the header Drafts button.
  // A pane that replaces its button while the review is open leaves a stand-in at its place.
  const opener = useSaveState((state) => state.opener);
  const openerRect = useSaveState((state) => state.openerRect);
  const fromPage = !!opener && !!openerRect && !opener.closest('[data-shell-overlay]');
  const standIn = useRef<HTMLSpanElement>(null);
  const anchor = useMemo(
    () => ({
      get current(): HTMLElement | null {
        if (typeof document === 'undefined') return null;
        if (fromPage) return opener!.isConnected ? opener : standIn.current;
        return document.querySelector<HTMLElement>('[data-drafts-button]');
      },
    }),
    [opener, fromPage],
  );
  const remember = () => {
    kept.view = { key, at: Date.now(), open: [...open], scroll: scroll.current };
  };
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = scroll.current;
    // Focus starts in the message field with its text selected, ready to replace.
    field.current?.select();
  }, [visitingTooltip]);
  const [pending, setPending] = useState(false);
  const visitTooltip = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
        return;
      if (pending) event.preventDefault();
      else {
        kept.view = { key, at: Date.now(), open: [...open], scroll: scroll.current };
        visitSaveTooltip();
      }
    },
    [pending, key, open],
  );
  const [reloadRequired, setReloadRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const progress = useSaveProgress();
  const confirmed = useMemo(() => new Set(progress.confirmed ?? []), [progress.confirmed]);
  const rowState = useCallback(
    (hash: number): RowState =>
      confirmed.has(hash)
        ? 'saved'
        : pending
          ? 'saving'
          : progress.phase === 'failed'
            ? 'failed'
            : undefined,
    [confirmed, pending, progress.phase],
  );
  // Where this save goes: Current, or a batch (maintainers and editors, switch ON only). The
  // last choice is kept for the next save.
  const [destination, setDestination] = useState<Destination>(() => kept.destination);
  const chooseDestination = (value: Destination) => {
    kept.destination = value;
    setDestination(value);
  };
  // Esc, ✕, or a press outside: closes, keeping the drafts. A save in flight keeps it open.
  const dismiss = () => {
    if (pending) return;
    remember();
    close();
  };
  // A scheduled-batch refusal the Destination row can foresee.
  const [destinationBlocked, setDestinationBlocked] = useState<string | null>(null);
  // Maintainers and editors only (root 2026-11-14: translators get no Destination row until the
  // later destination task; trials get no batch access, Q3). The Worker stays the guard.
  const batchSaver = user?.role === 'maintainer' || user?.role === 'editor';
  const batchAvailable =
    batchSaver && !changes.some(({ translationRevisions }) => translationRevisions);
  const batchTarget =
    DestinationRow && batchAvailable && destination.kind !== 'current' ? destination : null;
  // "No translation impact" (TR3): editors and maintainers, direct saves only, and only when an
  // English wording change on a translated tooltip would otherwise stamp a new English revision.
  // The Worker enforces the role and records the tick in History.
  const [noImpact, setNoImpact] = useState(false);
  const impactChoice = useMemo(() => noImpactAvailable(changes), [changes]);
  const showImpact = batchSaver && !batchTarget && impactChoice;
  const noTranslationImpact = showImpact && noImpact;
  // The languages whose live output this save turns into the English fallback (validated).
  const fallback = useMemo(
    () =>
      liveFallback(changes, new Date().toISOString(), noTranslationImpact, data?.bundle.tooltips),
    [changes, noTranslationImpact, data?.bundle.tooltips],
  );
  // Linked Compendium cells that changed since they were shown, and the ones the reviewer ticked.
  const [changedSource, setChangedSource] = useState<ChangedSource[]>([]);
  const [freshSource, setFreshSource] = useState<CompendiumData | null>(null);
  const [acknowledged, setAcknowledged] = useState<string | null>(null);
  const needsAcknowledgement =
    changedSource.length > 0 && acknowledged !== sourceKey(changedSource);
  // Clearing a published tooltip's English: editors and maintainers, direct saves only.
  const clearing = batchSaver && !batchTarget;
  const validationKey = useMemo(
    () => `${JSON.stringify(changes)}\n${JSON.stringify(fallback)}\n${clearing}`,
    [changes, fallback, clearing],
  );
  const [validated, setValidated] = useState<{
    data: typeof data;
    key: string;
    issues: TooltipValidationIssue[];
    error: string | null;
  } | null>(null);
  const validation =
    validated?.data === data && validated?.key === validationKey ? validated : null;
  useEffect(() => {
    let current = true;
    if (data) {
      void requestSaveValidation(changes, data, fallback, clearing).then(
        (issues) => {
          if (current) setValidated({ data, key: validationKey, issues, error: null });
        },
        (error: unknown) => {
          if (current)
            setValidated({ data, key: validationKey, issues: [], error: errorMessage(error) });
        },
      );
    }
    return () => {
      current = false;
    };
  }, [changes, clearing, data, fallback, validationKey]);
  const denied = permissionError(changes, user);
  // Marker blocks are also caught by validation; this covers a conflict's non-text rows.
  const unresolved = openConflicts.some((conflict) =>
    changes.some((change) => change.hash === conflict.hash),
  );
  const paused = usePausedForOtherTab();
  const blocked = Boolean(
    denied ||
    unresolved ||
    paused ||
    !validation ||
    validation?.error ||
    validation?.issues.some((issue) => issue.severity === 'error') ||
    (!changes.length && !batchTarget) ||
    (batchTarget?.kind === 'new' && !batchTarget.name.trim()) ||
    (batchTarget && destinationBlocked),
  );
  const disabled = pending || blocked || !data || reloadRequired || needsAcknowledgement;
  async function submit() {
    if (!data || !user || pending || blocked || reloadRequired) return;
    setPending(true);
    setError(null);
    const drafts = useDraftStore.getState();
    const generation = drafts.generation;
    let checkedSources = changedSource;
    let staged: { id: string; confirmed: ReadonlySet<number>; total: number } | undefined;
    const retainRemainder = (accepted: ReadonlySet<number>) => {
      if (!accepted.size) return;
      const remainingSources = checkedSources.filter(({ hash }) => !accepted.has(hash));
      if (acknowledged === sourceKey(checkedSources)) setAcknowledged(sourceKey(remainingSources));
      setChangedSource(remainingSources);
      useSaveState.setState({ review: saveRemainder(review, accepted) });
    };
    try {
      await drafts.flush();
      if (accountChanged(generation)) return;
      if (useDraftStore.getState().error)
        throw new Error(
          'Local drafts are not safely stored. Close this review and retry draft storage.',
        );
      // Saving English text on a linked tooltip records the Compendium cell as reviewed. Fetch
      // the current source now; if it differs from what the editor was shown, show the new diff
      // and wait for an explicit tick. What was fetched and ticked is exactly what gets recorded.
      let source: CompendiumData | undefined;
      if (linksCompendium(changes)) {
        source = await loadCompendium(true);
        if (accountChanged(generation)) return;
        const found = changedSources(changes, useCompendiumStore.getState().data, source);
        checkedSources = found;
        setChangedSource(found);
        setFreshSource(source);
        if (found.length && acknowledged !== sourceKey(found)) {
          setError(
            'The Compendium changed since it was last shown. Review the differences below and tick the box to continue; nothing was saved.',
          );
          return;
        }
      }
      // A catalogue refresh during storage/source awaits invalidates the reviewed verdict.
      if (useDataStore.getState().data !== data || useSaveState.getState().review !== review)
        throw new Error('The save snapshot changed. Review the current validation before saving.');
      const prepared = await prepareChanges(changes, user, data, source, {
        noTranslationImpact,
        clearing,
      });
      if (useDataStore.getState().data !== data || useSaveState.getState().review !== review)
        throw new Error('The save snapshot changed. Review the current validation before saving.');
      if (accountChanged(generation)) return;
      // The request reads the session token when it is sent: refuse unless it is still the one
      // this user was loaded with (another tab may have signed in as someone else meanwhile).
      const auth = useAuthStore.getState();
      if (auth.loading || !sameUser(auth.user, user) || auth.token !== sessionToken())
        throw new Error('Your login changed. Close this review and check your role.');
      const token = auth.token;
      const sameSession = () => {
        if (accountChanged(generation)) return false;
        const now = useAuthStore.getState();
        return (
          !now.loading &&
          sameUser(now.user, user) &&
          now.token === token &&
          sessionToken() === token
        );
      };
      if (batchTarget) {
        // A batch save is several requests: each one goes out only while the session is still
        // the one checked above (settled auth, same user, same token; the draft generation lags
        // a token change while /me loads). Asked before create, after awaits, and per chunk.
        const { saveReviewToBatch } = await destinationChunk();
        const notice = await saveReviewToBatch(
          batchTarget,
          prepared,
          commitMessage,
          review.submitted,
          sameSession,
          (staged) => prepareChanges(staged, user, data, source),
          undefined,
          (id, confirmed, total, uploaded) => {
            staged = { id, confirmed, total };
            if (sameSession() && useSaveState.getState().review === review)
              useSaveState.setState({
                progress: {
                  phase: uploaded === undefined ? 'saving' : 'staging',
                  done: progress.done + (uploaded ?? confirmed.size),
                  total: progress.done + total,
                  failed: null,
                },
              });
          },
        );
        if (accountChanged(generation)) return;
        if (source) useCompendiumStore.setState({ data: source });
        kept.message = { key: '', text: '' };
        onSaved(notice);
        close();
        return;
      }
      const result = await saveCurrent({
        prepared,
        review,
        data,
        message: commitMessage,
        noTranslationImpact,
        sameSession,
        accountChanged: () => accountChanged(generation),
      });
      if (result.kind === 'interrupted') {
        if (result.commit && accountChanged(generation))
          onSaved(
            `Remote save ${result.commit.slice(0, 8)} succeeded, but you switched accounts meanwhile. The drafts stay with the account that made them: sign back in to it and reload data.`,
          );
        return;
      }
      if (accountChanged(generation) || useSaveState.getState().review !== review) return;
      const saved = progress.done + result.accepted.size;
      if (result.kind === 'conflicts') {
        const outcome = useConflictStore
          .getState()
          .begin(result.result.conflicts, result.kept, result.result.serverAt);
        onSaved(conflictNotice(outcome, saved));
        close();
      } else if (result.kind === 'failed') {
        retainRemainder(result.accepted);
        setReloadRequired(!!result.reload);
        const status = saved
          ? `Saved ${saved} of ${saved + changes.length - result.accepted.size} tooltips. Remaining drafts were kept.`
          : 'Nothing was confirmed saved.';
        setError(`${result.error}. ${status}${result.reload ? '' : ' Retry when ready.'}`);
      } else {
        if (source) useCompendiumStore.setState({ data: source });
        kept.message = { key: '', text: '' };
        const skipped = result.skippedConfirmations;
        onSaved(
          `Saved ${saved} tooltip(s). Latest commit ${result.commit.slice(0, 8)}.${
            skipped
              ? ` Skipped ${skipped} translation confirmation(s). Check whether the tooltip was archived or needs a number updated.`
              : ''
          }`,
          savedTranslation(changes, user),
        );
        close();
      }
    } catch (error) {
      if (!accountChanged(generation) && useSaveState.getState().review === review) {
        const failure = errorMessage(error);
        if (staged) {
          retainRemainder(staged.confirmed);
          setDestination({ kind: 'batch', id: staged.id });
          useSaveState.setState({
            progress: {
              phase: 'failed',
              done: progress.done + staged.confirmed.size,
              total: progress.done + staged.total,
              failed: failure,
            },
          });
        }
        setError(failure);
      }
    } finally {
      if (!accountChanged(generation)) setPending(false);
    }
  }
  if (visitingTooltip) return null;
  const count = changes.length;
  const errors = validation?.issues.filter(blocksOrClears) ?? [];
  const blocking = errors.filter((issue) => issue.severity === 'error').length;
  const label = pending
    ? progress.phase === 'landing'
      ? 'Edits are landing (usually about a minute)'
      : progress.phase === 'staging'
        ? progress.done === progress.total
          ? 'Staged edits are still landing'
          : `Staging ${progress.done} of ${progress.total}…`
        : progress.phase === 'saving' && progress.total > 1
          ? `Saving ${progress.done} of ${progress.total}…`
          : 'Saving…'
    : !validation && data
      ? 'Validating…'
      : progress.phase === 'failed' && !reloadRequired
        ? 'Retry'
        : batchTarget
          ? 'Save to batch'
          : count === 1
            ? 'Save 1 change'
            : `Save ${count} changes`;
  return (
    <>
      {fromPage &&
        createPortal(
          <span
            ref={standIn}
            aria-hidden="true"
            style={{ position: 'fixed', pointerEvents: 'none', ...openerRect }}
          />,
          document.body,
        )}
      <ShellOverlay
        open
        onClose={dismiss}
        label="Save changes"
        anchorRef={anchor}
        width={704}
        align="end"
        className={styles.overlay}
      >
        <div className={styles.save} aria-busy={pending || undefined}>
          <header className={styles.saveHead}>
            <h2>{count === 1 ? 'Save 1 change' : `Save ${count} changes`}</h2>
            {DestinationRow && batchAvailable && (
              <Suspense fallback={null}>
                <div className={styles.destination}>
                  <DestinationRow
                    value={destination}
                    changes={changes}
                    disabled={pending}
                    onChange={chooseDestination}
                    onBlocked={setDestinationBlocked}
                  />
                </div>
              </Suspense>
            )}
            <button
              type="button"
              className={styles.close}
              aria-label="Close"
              title="Close (drafts stay)"
              disabled={pending}
              onClick={dismiss}
            >
              ✕
            </button>
          </header>
          <div
            ref={list}
            className={styles.list}
            data-save-list
            onScroll={(event) => (scroll.current = event.currentTarget.scrollTop)}
          >
            {data && (
              <SaveSummary
                groups={groups}
                issues={validation?.issues ?? []}
                data={data}
                open={open}
                onOpen={toggleRows}
                rowState={rowState}
                onVisit={visitTooltip}
              />
            )}
            {changedSource.length > 0 && data && (
              <section aria-label="Compendium source changed" className={styles.sourceChanged}>
                <h3>Compendium changed since it was shown</h3>
                <p>Saving records the new text as reviewed.</p>
                {changedSource.map(({ hash, shown, fresh }) => {
                  const link = changes.find((change) => change.hash === hash)?.next.compendium;
                  const resolved = link && freshSource && resolveCompendiumLink(link, freshSource);
                  const location =
                    link &&
                    (resolved && 'row' in resolved
                      ? matchLocation(resolved, freshSource)
                      : linkLocation(link, freshSource, { stale: true }));
                  return (
                    <section key={hash} aria-label={`Compendium change for ${hash}`}>
                      <h4>
                        {tooltipName(
                          hash,
                          data,
                          changes.find((change) => change.hash === hash),
                        )}{' '}
                        <code>{hash}</code>
                      </h4>
                      {location && (
                        <p>
                          Compendium source: <SourceRef location={location} />
                        </p>
                      )}
                      <CompendiumDiff before={shown} after={fresh} />
                    </section>
                  );
                })}
                <label>
                  <input
                    type="checkbox"
                    checked={!needsAcknowledgement}
                    disabled={pending}
                    onChange={(event) =>
                      setAcknowledged(event.target.checked ? sourceKey(changedSource) : null)
                    }
                  />{' '}
                  I have reviewed these Compendium changes
                </label>
              </section>
            )}
          </div>
          {(denied || validation?.error || error || unresolved || paused) && (
            <div className={styles.alerts}>
              {(denied || validation?.error || error) && (
                <p role="alert">{denied || validation?.error || error}</p>
              )}
              {unresolved && <p role="alert">Resolve the open conflicts before saving.</p>}
              {paused && (
                <p role="alert">
                  Another tab changed your drafts. Choose Reload or Keep mine first.
                </p>
              )}
            </div>
          )}
          {showImpact && (
            <div className={styles.impact}>
              <input
                id="save-no-impact"
                type="checkbox"
                checked={noImpact}
                disabled={pending}
                aria-describedby="save-no-impact-hint"
                onChange={(event) => setNoImpact(event.target.checked)}
              />
              <label htmlFor="save-no-impact">No translation impact</label>
              <p id="save-no-impact-hint">
                For wording fixes that keep the meaning: translations stay current, and this change
                does not count toward their 90-day English fallback. History marks this save.
              </p>
            </div>
          )}
          <footer className={styles.foot}>
            {blocking > 0 && (
              <button
                type="button"
                className={styles.blocked}
                onClick={() =>
                  list.current
                    ?.querySelector('[data-save-issue][data-severity="error"]')
                    ?.scrollIntoView({ block: 'center' })
                }
              >
                {blocking === 1 ? '1 error blocks saving' : `${blocking} errors block saving`}
              </button>
            )}
            <div className={styles.message}>
              <input
                ref={field}
                data-autofocus
                aria-label="Commit message (optional)"
                maxLength={500}
                value={typed || auto}
                disabled={pending}
                onChange={(event) => type(event.target.value === auto ? '' : event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  if (!disabled) void submit();
                }}
              />
              {!typed && (
                <span className={styles.auto} title="Written from the changes; type to replace it">
                  Auto
                </span>
              )}
            </div>
            <button
              type="button"
              className={styles.primary}
              data-save-primary
              disabled={disabled}
              data-pending={pending || undefined}
              style={
                pending && progress.total > 0
                  ? ({ '--fill': `${(progress.done / progress.total) * 100}%` } as CSSProperties)
                  : undefined
              }
              onClick={() => void submit()}
            >
              {label}
            </button>
          </footer>
        </div>
      </ShellOverlay>
    </>
  );
}
