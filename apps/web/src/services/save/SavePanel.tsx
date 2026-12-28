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
  type MutableRefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  globalsUnavailableMessage,
  resolveCompendiumLink,
  type CompendiumData,
} from '@clarity/core';
import { apiUrl, signInAgainMessage, UnauthorizedError, type User } from '../api';
import { tryAgain } from '../apiAuth';
import { changeKey, draftKey, isGlobalKey, type DraftKey } from '../draftKeys';
import { fetchCompendiumAhead, loadCompendiumForSave } from '../compendium';
import { exactDate } from '../format/date';
import { errorMessage } from '../http';
import { sameUser, useAuthStore } from '../../stores/auth';
import { sessionToken } from '../session';
import { useDataStore } from '../../stores/data';
import { useConflictStore, useOpenConflicts, usePausedForOtherTab } from '../../stores/conflicts';
import { stagedCompendiumReview, useDraftStore } from '../../stores/drafts';
import { useSyncedSettings } from '../../stores/settings';
import { fillDraftCopies } from '../../stores/draftCopies';
import { publishLanguages } from '../../features/auth/permissions';
import { CompendiumDiff } from '../../features/compendium/CompendiumDiff';
import { SourceRef } from '../../features/compendium/SourceRef';
import { linkLocation, matchLocation } from '../../features/compendium/sourceLocation';
import { useCompendiumStore } from '../../features/compendium/store';
import { ShellOverlay } from '../../features/navigation/ShellOverlay';
import { focusOnOpen } from '../../ui/focus';
import { LoadBoundary } from '../../ui/LoadBoundary';
import styles from './SavePanel.module.scss';
import { startGlobalDraftCarryOver } from './carryGlobalDrafts';
import { outdatedReview, saveCurrent, saveRemainder, withDependents } from './currentSave';
import { conflictNotice, countRows, useSaveNotice } from './notice';
import { startSaveRecovery } from './recovery';
import { permissionError, prepareChanges } from './pipeline';
import { requestSaveValidation } from './validationWorker';
import { sameContent } from '../sameContent';
import { liveFallback, noImpactAvailable } from './fallback';
import type { SaveIssue } from './globalChanges';
import {
  cancelWaitingSave,
  useSaveProgress,
  useSaveState,
  visitSaveTooltip,
  type SaveReview,
} from './state';
import {
  combinedDraftBase,
  hasRecoveryOnlyDraft,
  openDraftSaveReview,
  recoveryOnlySaveMessage,
} from './openReview';
import { changedSources, linksCompendium, sourceKey, type ChangedSource } from './compendiumSource';
import { SaveSummary, type RowState } from './SaveSummary';
import {
  autoMessage,
  blocksOrClears,
  needsNewMark,
  refusalText,
  saveGroups,
  tooltipName,
} from './saveGroups';
import type { Destination } from '../../features/review/batches/saveDestination';
import {
  archiveConfirmedProposals,
  archiveSavedProposals,
  decideFirstMessage,
  useAiHunks,
} from '../../features/ai/hunkStore';

// Scheduled changes (P3a): the Destination row and the batch save path. The build-switch test is
// inline on the import, so a switch-OFF build has neither (I6).
const destinationChunk = () =>
  import.meta.env.VITE_SCHEDULED_ENABLED === '1'
    ? import('../../features/review/batches/Destination')
    : Promise.reject(new Error('Scheduled changes are off'));
const noHashes: number[] = [];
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
  const showNotice = useSaveNotice((state) => state.show);
  const kept = useRef<KeptSave | null>(null);
  // Conflict rows and their saved copy follow the drafts of the signed-in account.
  useEffect(() => useConflictStore.getState().start(), []);
  useEffect(startSaveRecovery, []);
  useEffect(startGlobalDraftCarryOver, []);
  useEffect(() => fillDraftCopies(useDraftStore), []);
  useLayoutEffect(() => {
    // Auth can change before the draft store finishes switching to the new owner.
    const reset = () => {
      kept.current = null;
      cancelWaitingSave();
      useSaveState.getState().close();
    };
    const auth = useAuthStore.subscribe((now, before) => {
      if (now.user?.id !== before.user?.id) reset();
    });
    const drafts = useDraftStore.subscribe((now, before) => {
      if (now.owner !== before.owner || now.generation !== before.generation) reset();
    });
    return () => {
      auth();
      drafts();
    };
  }, []);
  return review ? <SaveSession review={review} kept={kept} onSaved={showNotice} /> : null;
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
  onResolve?: (key: DraftKey) => void;
  children?: ReactNode;
}) {
  const drafts = useDraftStore((state) => state.drafts);
  const data = useDataStore((state) => state.data);
  const user = useAuthStore((state) => state.user);
  const review = useSaveState((state) => state.review);
  const visitingTooltip = useSaveState((state) => state.visitingTooltip);
  const notice = useSaveNotice((state) => state.notice);
  const dismiss = useSaveNotice((state) => state.dismiss);
  const count = Object.keys(drafts).length;
  const recoverOnly = useMemo(
    () =>
      new Set(
        Object.keys(drafts)
          .map(draftKey)
          .filter((key) => typeof key === 'number')
          .filter((hash) => combinedDraftBase(hash, data) !== undefined),
      ),
    [drafts, data],
  );
  const saveCount = count - recoverOnly.size;
  const conflicts = useOpenConflicts().filter(({ hash }) => !recoverOnly.has(hash));
  const paused = usePausedForOtherTab();
  const open = conflicts.reduce((sum, conflict) => sum + conflict.total, 0);
  const action = visitingTooltip ? (
    <button
      type="button"
      data-autofocus
      data-drafts-review
      onClick={() => {
        onReview?.();
        openDraftSaveReview();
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
        onResolve?.(changeKey(conflicts[0]!));
      }}
    >
      {open === 1 ? 'Resolve 1 conflict' : `Resolve ${open} conflicts`}
    </button>
  ) : (
    <button
      type="button"
      data-autofocus
      data-drafts-review
      disabled={!apiUrl || !user?.role || !saveCount || Boolean(review) || paused}
      onClick={() => {
        dismiss();
        onReview?.();
        openDraftSaveReview();
      }}
    >
      {saveCount > 1 ? `Review and save ${saveCount} drafts` : 'Review and save draft'}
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
      {notice && <p role="status">{notice}</p>}
      {children}
    </section>
  );
}

/**
 * What the Save popover keeps across an accidental close (owner 2026-11-28, Q6): open rows and the
 * scroll position for 10 seconds, the Save-to choice, and a typed message. All three belong to
 * one signed-in draft owner and one exact reviewed change set.
 */
const VIEW_MEMORY_MS = 10_000;
const currentDestination: Destination = { kind: 'current' };
interface KeptSave {
  owner: string;
  key: ReviewKey;
  typed: string;
  destination: Destination;
  view?: { at: number; open: ReadonlySet<string>; scroll: number };
}
function isStagedCompendiumReview(
  review: SaveReview,
  { hash, next }: SaveReview['changes'][number],
) {
  const draft = review.submitted[hash];
  // Bind the staged snapshot to the link this save actually presents.
  if (!draft || !stagedCompendiumReview(draft)) return false;
  return sameContent(draft.next.compendium, next.compendium);
}

/** What a review presents, in one order: two with the same content are the same save. */
type ReviewKey = readonly (readonly [change: SaveReview['changes'][number], staged: boolean])[];
const reviewKey = (review: SaveReview): ReviewKey =>
  [...review.changes]
    .sort((a, b) => a.hash - b.hash || (a.global ?? '').localeCompare(b.global ?? ''))
    .map((change) => [change, isStagedCompendiumReview(review, change)]);

function signedInDraftOwner() {
  const { owner } = useDraftStore.getState();
  const { user } = useAuthStore.getState();
  return user && owner === String(user.id) ? owner : null;
}

const accountChanged = (generation: number) => useDraftStore.getState().generation !== generation;

/** The Review row of the first translation a save changed that this account can publish. */
function savedTranslation(changes: SaveReview['changes'], user: User | null) {
  for (const { hash, global, base, next, translationRevisions } of changes)
    for (const lang of publishLanguages(user))
      if (
        !global &&
        (translationRevisions?.[lang] !== undefined ||
          base?.text[lang]?.text !== next.text[lang]?.text)
      )
        return { key: `${hash}:${lang}`, lang };
}

function SaveSession({
  review,
  kept,
  onSaved,
}: {
  review: SaveReview;
  kept: MutableRefObject<KeptSave | null>;
  onSaved(message: string, review?: ReturnType<typeof savedTranslation>): void;
}) {
  const data = useDataStore((state) => state.data);
  const user = useAuthStore((state) => state.user);
  const close = useSaveState((state) => state.close);
  const visitingTooltip = useSaveState((state) => state.visitingTooltip);
  const changes = review.changes;
  const owner = signedInDraftOwner();
  const generation = useDraftStore.getState().generation;
  const openConflicts = useOpenConflicts();
  const presented = useMemo(() => reviewKey(review), [review]);
  const groups = useMemo(
    () =>
      saveGroups(
        changes,
        new Set(
          changes
            .filter((change) => isStagedCompendiumReview(review, change))
            .map(({ hash }) => hash),
        ),
      ),
    [changes, review],
  );
  const auto = useMemo(
    () =>
      data
        ? autoMessage(groups, (key) =>
            tooltipName(
              key,
              data,
              changes.find((change) => change.global === key),
            ),
          )
        : '',
    [groups, data, changes],
  );
  // A hand-typed message; empty means the automatic one (clearing the field brings it back).
  const restore = () => {
    const entry =
      owner && kept.current?.owner === owner && sameContent(kept.current.key, presented)
        ? kept.current
        : null;
    const view = entry?.view && Date.now() - entry.view.at < VIEW_MEMORY_MS ? entry.view : null;
    const rows = groups.flatMap((group) => group.rows.map((row) => row.key));
    // Three changes or fewer read open; more start as a one-screen overview.
    return {
      key: presented,
      typed: entry?.typed ?? '',
      destination: entry?.destination ?? currentDestination,
      open: view?.open ?? new Set(rows.length <= 3 ? rows : []),
      initialScroll: view?.scroll ?? 0,
    };
  };
  const [settings, setSettings] = useState(restore);
  const unchanged = useMemo(() => sameContent(settings.key, presented), [settings.key, presented]);
  const active = unchanged ? settings : restore();
  if (active !== settings) setSettings(active);
  const { key, typed, destination, open, initialScroll } = active;
  const commitMessage =
    typed.trim() ||
    auto ||
    `Update ${countRows(changes.length, changes.filter((change) => change.global).length)}`;
  const toggleRows = useCallback((keys: readonly string[], value: boolean) => {
    setSettings((current) => {
      const next = new Set(current.open);
      for (const row of keys) {
        if (value) next.add(row);
        else next.delete(row);
      }
      return { ...current, open: next };
    });
  }, []);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const scroll = useRef(initialScroll);
  useLayoutEffect(() => {
    if (!sameContent(kept.current?.key, key)) kept.current = null;
    scroll.current = initialScroll;
  }, [kept, key, initialScroll]);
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
  const canRemember = () =>
    owner !== null &&
    owner === signedInDraftOwner() &&
    !accountChanged(generation) &&
    useSaveState.getState().review === review;
  const remember = () => {
    if (owner && canRemember())
      kept.current = {
        owner,
        key,
        typed,
        destination,
        view: { at: Date.now(), open, scroll: scroll.current },
      };
  };
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = scroll.current;
    // Focus starts in the message field with its text selected, ready to replace. On a touch
    // screen the field waits for a tap: opening the save review keeps the keyboard down.
    if (focusOnOpen(field.current)) field.current?.select();
  }, [visitingTooltip, key]);
  const pending = useSaveState((state) => state.inFlight);
  const linked = useMemo(() => linksCompendium(changes), [changes]);
  useEffect(() => (linked ? fetchCompendiumAhead() : undefined), [linked]);
  const rememberRef = useRef(remember);
  rememberRef.current = remember;
  const visitTooltip = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
        return;
      if (pending) event.preventDefault();
      else {
        rememberRef.current();
        visitSaveTooltip();
      }
    },
    [pending],
  );
  const [reloadRequired, setReloadRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The rows a failed save can go on without, and what the offer says. */
  const [leaveOut, setLeaveOut] = useState<{ keys: Set<DraftKey>; label: string } | null>(null);
  /** Which rows stayed behind with them, and why. */
  const [leftBehind, setLeftBehind] = useState<string | null>(null);
  const leftOut = useMemo(
    () => (leaveOut ? withDependents(changes, leaveOut.keys) : null),
    [leaveOut, changes],
  );
  const dates = useSyncedSettings();
  const progress = useSaveProgress();
  const confirmed = useMemo(() => new Set(progress.confirmed ?? []), [progress.confirmed]);
  const rowState = useCallback(
    (key: DraftKey): RowState =>
      confirmed.has(key)
        ? 'saved'
        : pending
          ? 'saving'
          : progress.phase === 'failed'
            ? 'failed'
            : undefined,
    [confirmed, pending, progress.phase],
  );
  const chooseDestination = (value: Destination) => {
    setSettings((current) => ({ ...current, destination: value }));
  };
  // Esc, ✕, or a press outside: closes, keeping the drafts. A save in flight keeps it open.
  const dismiss = () => {
    if (pending) return;
    remember();
    close();
  };
  // A scheduled-batch refusal the Destination row can foresee.
  const [destinationBlocked, setDestinationBlocked] = useState<string | null>(null);
  // The tooltips under review that the chosen batch already has.
  const [heldByBatch, setHeldByBatch] = useState(noHashes);
  // Apart from the above, which the row clears as it goes.
  const [destinationFailed, setDestinationFailed] = useState(false);
  // Maintainers and editors only (root 2026-11-14: translators get no Destination row until the
  // later destination task; trials get no batch access, Q3). The Worker stays the guard.
  const batchSaver = user?.role === 'maintainer' || user?.role === 'editor';
  const batchAvailable =
    batchSaver &&
    !changes.some(({ translationRevisions, global }) => translationRevisions || global);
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
  const inBatch = batchTarget ? heldByBatch : noHashes;
  const validationKey = useMemo(
    () => `${JSON.stringify(changes)}\n${JSON.stringify(fallback)}\n${clearing}\n${inBatch.join()}`,
    [changes, fallback, clearing, inBatch],
  );
  const [validated, setValidated] = useState<{
    data: typeof data;
    key: string;
    issues: SaveIssue[];
    error: string | null;
  } | null>(null);
  // The save under way was checked before it was sent, and the data it brings back is new. Asking
  // again then only holds up "Saved"; a save that fails asks when it ends.
  const validation =
    validated?.key === validationKey && (pending || validated.data === data) ? validated : null;
  // The pressed control is disabled while saving, which drops its focus. After a failed save it
  // comes back into the dialog, so Escape and Tab work there again. New data after a refusal
  // validates again, which disables the control once more.
  useEffect(() => {
    if (pending || !error) return;
    const dialog = list.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog || dialog.contains(document.activeElement)) return;
    const save = dialog.querySelector<HTMLElement>('[data-save-primary]:not(:disabled)');
    (save ?? dialog).focus({ preventScroll: true });
  }, [pending, error, validation]);
  useEffect(() => {
    let current = true;
    if (data && !pending) {
      void requestSaveValidation(changes, data, fallback, clearing, inBatch).then(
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
  }, [changes, clearing, data, fallback, pending, inBatch, validationKey]);
  const denied = hasRecoveryOnlyDraft(changes, review.submitted, data)
    ? recoveryOnlySaveMessage
    : permissionError(changes, user);
  // Marker blocks are also caught by validation; this covers a conflict's non-text rows.
  const unresolved = openConflicts.some((conflict) =>
    changes.some((change) => changeKey(change) === changeKey(conflict)),
  );
  const paused = usePausedForOtherTab();
  // AI changes in the editor wait for Keep or Reject before their text can be saved (spec 9.4).
  const aiCounts = useAiHunks((state) => state.counts);
  const aiUndecided = changes.reduce(
    (total, { hash, global }) => total + (global ? 0 : (aiCounts[hash] ?? 0)),
    0,
  );
  const blocked = Boolean(
    denied ||
    unresolved ||
    aiUndecided ||
    paused ||
    !validation ||
    validation?.error ||
    validation?.issues.some((issue) => issue.severity === 'error') ||
    (!changes.length && !batchTarget) ||
    (batchTarget?.kind === 'new' && !batchTarget.name.trim()) ||
    (batchTarget && (destinationBlocked || destinationFailed)),
  );
  const disabled = pending || blocked || !data || reloadRequired || needsAcknowledgement;
  async function submit() {
    if (
      !data ||
      !user ||
      useSaveState.getState().inFlight ||
      blocked ||
      reloadRequired ||
      accountChanged(generation) ||
      useSaveState.getState().review !== review
    )
      return;
    useSaveState.setState({ inFlight: true });
    setError(null);
    setLeaveOut(null);
    setLeftBehind(null);
    const drafts = useDraftStore.getState();
    let checkedSources = changedSource;
    let staged: { id: string; done: number; total: number } | undefined;
    /** The batch this save created: every retry goes to it. */
    let created: Destination | undefined;
    const rememberRemainder = (
      accepted: ReadonlySet<DraftKey>,
      retryDestination = currentDestination,
    ) => {
      const remainder = saveRemainder(review, accepted);
      if (owner && canRemember()) {
        kept.current = remainder.changes.length
          ? { owner, key: reviewKey(remainder), typed, destination: retryDestination }
          : null;
      }
      return remainder;
    };
    const retainRemainder = (accepted: ReadonlySet<DraftKey>, retryDestination?: Destination) => {
      if (!accepted.size) return;
      const remainingSources = checkedSources.filter(({ hash }) => !accepted.has(hash));
      if (acknowledged === sourceKey(checkedSources)) setAcknowledged(sourceKey(remainingSources));
      setChangedSource(remainingSources);
      useSaveState.setState({ review: rememberRemainder(accepted, retryDestination) });
    };
    const batchConfirmed = new Set<number>();
    let queued: KeptSave | null = null;
    try {
      await drafts.flush();
      if (accountChanged(generation)) return;
      const { error: notStored, external } = useDraftStore.getState();
      if (notStored)
        throw new Error(
          external
            ? 'You changed the same tooltip here and in another tab. Close this review, choose Reload or Keep mine, then save again.'
            : 'Local drafts are not safely stored. Close this review and retry draft storage.',
        );
      const outdated = outdatedReview(review, changes);
      if (outdated) throw new Error(`${outdated}.`);
      // Saving English text on a linked tooltip records the Compendium cell as reviewed. Fetch
      // the current source, at most a minute old; if it differs from what the editor was shown,
      // show the new diff and wait for an explicit tick. What was fetched and ticked is exactly
      // what gets recorded.
      let source: CompendiumData | undefined;
      if (linked) {
        source = await loadCompendiumForSave();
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
        ...(inBatch.length ? { inBatch } : {}),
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
        const reviewHashes = new Set(changes.map(({ hash }) => hash));
        // The English prepared for each tooltip; a batch confirmation archives only its hashes.
        const savedEnglish = new Map(
          prepared.map(({ hash, next }) => [hash, next.text.en?.text ?? '']),
        );
        const sentProposals = useAiHunks.getState().sessions;
        const reportBatch = (total: number, done: number, uploading = false) => {
          if (!sameSession() || useSaveState.getState().review !== review) return;
          useSaveState.setState(({ progress: latest }) => ({
            progress: {
              phase: uploading ? 'staging' : 'saving',
              done: progress.done + done,
              total: progress.done + total,
              failed: null,
              confirmed: [...new Set([...(latest.confirmed ?? []), ...batchConfirmed])],
            },
          }));
        };
        const notice = await saveReviewToBatch(
          batchTarget,
          prepared,
          commitMessage,
          review.submitted,
          sameSession,
          (staged) =>
            prepareChanges(staged, user, data, source, {
              inBatch: staged.map(({ hash }) => hash),
            }),
          (members) => {
            for (const { hash } of members) if (reviewHashes.has(hash)) batchConfirmed.add(hash);
            // A queued batch confirms here when its save actually lands; only those rows post.
            archiveConfirmedProposals(
              members.map(({ hash }) => hash),
              savedEnglish,
              sentProposals,
            );
            if (!staged) reportBatch(changes.length, batchConfirmed.size);
            // The queued path confirms after this review has closed. Only update the memory
            // created by this request, and only for the changes still awaiting confirmation.
            if (queued && kept.current === queued && sameSession()) {
              const remaining = saveRemainder(review, batchConfirmed);
              queued = remaining.changes.length
                ? { ...queued, key: reviewKey(remaining), destination: currentDestination }
                : null;
              kept.current = queued;
            }
          },
          (id, confirmed, total, uploaded) => {
            staged = { id, done: confirmed.size, total };
            for (const hash of confirmed) if (reviewHashes.has(hash)) batchConfirmed.add(hash);
            reportBatch(total, uploaded ?? confirmed.size, uploaded !== undefined);
          },
          () => {
            const current = useDataStore.getState().data;
            if (hasRecoveryOnlyDraft(changes, review.submitted, current))
              throw new Error(recoveryOnlySaveMessage);
            // What the batch confirmed so far has left the drafts because it was saved.
            const outdated = outdatedReview(
              review,
              changes.filter(({ hash }) => !batchConfirmed.has(hash)),
              true,
            );
            if (outdated) throw new Error(`${outdated}.`);
            if (current !== data || useSaveState.getState().review !== review)
              throw new Error(
                'The save snapshot changed. Review the current validation before saving.',
              );
          },
          (id) => {
            created = { kind: 'batch', id };
          },
        );
        if (accountChanged(generation) || useSaveState.getState().review !== review) return;
        if (source) useCompendiumStore.setState({ data: source });
        rememberRemainder(
          batchConfirmed,
          batchConfirmed.size ? currentDestination : (created ?? destination),
        );
        queued = kept.current;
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
      const globals = new Set(
        [...(progress.confirmed ?? []), ...result.accepted].filter(isGlobalKey),
      ).size;
      if (result.kind === 'conflicts') {
        rememberRemainder(result.accepted, result.accepted.size ? currentDestination : destination);
        const outcome = useConflictStore
          .getState()
          .begin(result.result.conflicts, result.kept, result.result.serverAt, review.submitted);
        onSaved(conflictNotice(outcome, saved));
        close();
      } else if (result.kind === 'failed') {
        retainRemainder(result.accepted);
        const unsaved = changes.filter((change) => !result.accepted.has(changeKey(change)));
        const globals = unsaved.flatMap(({ global }) => (global ? [global] : []));
        setLeaveOut(
          result.refused !== undefined
            ? { keys: new Set([result.refused]), label: 'Review remaining changes' }
            : globals.length && result.error.includes(globalsUnavailableMessage)
              ? { keys: new Set(globals), label: 'Save the tooltips only' }
              : null,
        );
        setReloadRequired(!!result.reload);
        const status = saved
          ? `Saved ${saved} of ${saved + changes.length - result.accepted.size} ${changes.some((change) => change.global) ? 'changes' : 'tooltips'}. Remaining drafts were kept.`
          : 'Nothing was confirmed as saved.';
        const refusal =
          result.refused === undefined
            ? result.error
            : refusalText(
                tooltipName(
                  result.refused,
                  data,
                  changes.find((change) => changeKey(change) === result.refused),
                ),
                result.error,
              );
        // "The server had a problem. Nothing was confirmed as saved. Try again in a minute."
        const [problem, wait] = `${refusal}.`.split(` ${tryAgain}`);
        const next = wait === undefined ? 'Retry when ready.' : tryAgain;
        const again = !result.reload && !needsNewMark(result.error);
        setError(`${problem} ${status}${again ? ` ${next}` : ''}`);
      } else {
        if (source) useCompendiumStore.setState({ data: source });
        kept.current = null;
        const skipped = result.skippedConfirmations;
        onSaved(
          `Saved ${countRows(saved, globals)}. Latest commit ${result.commit.slice(0, 8)}.${
            skipped
              ? ` Skipped ${skipped} translation confirmation${skipped === 1 ? '' : 's'}. Check whether the tooltip was archived or needs a number updated.`
              : ''
          }`,
          savedTranslation(changes, user),
        );
        close();
        archiveSavedProposals(
          new Map(
            prepared
              .filter((change) => !change.global)
              .map(({ hash, next }) => [hash, next.text.en?.text ?? '']),
          ),
        );
      }
    } catch (error) {
      if (!accountChanged(generation) && useSaveState.getState().review === review) {
        if (error instanceof UnauthorizedError) {
          onSaved(signInAgainMessage);
          close();
          void useAuthStore.getState().load();
          return;
        }
        const failure = errorMessage(error);
        const retryDestination =
          created ?? (staged ? { kind: 'batch' as const, id: staged.id } : batchTarget);
        if (!batchConfirmed.size && (created || staged) && retryDestination)
          chooseDestination(retryDestination);
        if (staged || batchConfirmed.size) {
          retainRemainder(batchConfirmed, retryDestination ?? undefined);
          useSaveState.setState(({ progress: latest }) => ({
            progress: {
              ...latest,
              phase: 'failed',
              done: progress.done + (staged?.done ?? batchConfirmed.size),
              total: progress.done + (staged?.total ?? changes.length),
              failed: failure,
            },
          }));
        }
        setError(failure);
      }
    } finally {
      if (!accountChanged(generation)) useSaveState.setState({ inFlight: false });
    }
  }
  if (visitingTooltip) return null;
  const count = changes.length;
  const errors = validation?.issues.filter(blocksOrClears) ?? [];
  const blocking = errors.filter((issue) => issue.severity === 'error').length;
  const label = pending
    ? progress.safe
      ? 'Saving, safe to close'
      : progress.phase === 'waiting'
        ? `Waiting until ${exactDate(progress.retryAt, { ...dates, timeDisplay: 'datetime' })}`
        : progress.phase === 'landing'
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
        flip
        placementScroller={list}
        className={styles.overlay}
      >
        <div className={styles.save} aria-busy={pending || undefined}>
          <header className={styles.saveHead}>
            <h2>{count === 1 ? 'Save 1 change' : `Save ${count} changes`}</h2>
            {DestinationRow && batchSaver && !batchAvailable && changes.some((c) => c.global) && (
              <p className={styles.destination}>
                Globals cannot go into a batch: this save goes to Current.
              </p>
            )}
            {DestinationRow && batchAvailable && (
              // A batch chosen before stays chosen: then Save is off, and never goes to Current.
              <LoadBoundary what="the choice of a batch" onFail={() => setDestinationFailed(true)}>
                <Suspense fallback={null}>
                  <div className={styles.destination}>
                    <DestinationRow
                      value={destination}
                      changes={changes}
                      disabled={pending}
                      onChange={chooseDestination}
                      onBlocked={setDestinationBlocked}
                      onHeld={setHeldByBatch}
                    />
                  </div>
                </Suspense>
              </LoadBoundary>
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
          {(denied ||
            validation?.error ||
            error ||
            leftBehind ||
            unresolved ||
            aiUndecided > 0 ||
            paused) && (
            <div className={styles.alerts}>
              {leftBehind && <p role="status">{leftBehind}</p>}
              {(denied || validation?.error || error) && (
                <p role="alert">{denied || validation?.error || error}</p>
              )}
              {leftOut && leftOut.size < changes.length && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => {
                    const remaining = saveRemainder(review, leftOut);
                    if (owner && canRemember())
                      kept.current = { owner, key: reviewKey(remaining), typed, destination };
                    const sources = changedSource.filter(({ hash }) => !leftOut.has(hash));
                    if (acknowledged === sourceKey(changedSource))
                      setAcknowledged(sourceKey(sources));
                    setChangedSource(sources);
                    const behind = changes.filter(
                      (change) =>
                        leftOut.has(changeKey(change)) && !leaveOut!.keys.has(changeKey(change)),
                    );
                    setLeftBehind(
                      behind.length && data
                        ? `Also left out, because they use a new name of a global that is left out: ${behind
                            .map((change) => tooltipName(changeKey(change), data, change))
                            .join(', ')}. Their drafts are kept.`
                        : null,
                    );
                    useSaveState.setState({ review: remaining });
                    setLeaveOut(null);
                    setError(null);
                  }}
                >
                  {leaveOut!.label}
                </button>
              )}
              {unresolved && <p role="alert">Resolve the open conflicts before saving.</p>}
              {aiUndecided > 0 && <p role="alert">{decideFirstMessage(aiUndecided)}</p>}
              {paused && (
                <p role="alert">
                  Another tab changed your drafts. Choose Reload or Keep mine first.
                </p>
              )}
            </div>
          )}
          {pending && (progress.phase === 'landing' || progress.phase === 'waiting') && (
            <p role="status" className={styles.landing}>
              {progress.phase === 'landing'
                ? 'You can close this page now. The save lands by itself, and your drafts clear the next time you open the editor here.'
                : 'Many large saves in the last hour. This one continues by itself: keep this page open until then.'}
            </p>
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
                aria-label="Commit message (optional)"
                maxLength={500}
                value={typed || auto}
                disabled={pending}
                onChange={(event) => {
                  const text = event.target.value;
                  setSettings((current) => ({ ...current, typed: text === auto ? '' : text }));
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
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
            <span className="sr-only" role="status">
              {pending && progress.safe ? 'Saving, safe to close' : ''}
            </span>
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
