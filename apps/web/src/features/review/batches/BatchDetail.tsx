import { memo, useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { errorMessage } from '../../../services/http';
import { Link } from 'react-router-dom';
import { contentHash, mergeTextWithMarkers, type Tooltip } from '@clarity/core';
import {
  existsField,
  fieldValue,
  isOpenStatus,
  resolveActivation,
  type ActivationChoice,
  type ActivationConflict,
  type Batch,
} from '@clarity/core/schedule';
import { useAuthStore } from '../../../stores/auth';
import { useDataStore } from '../../../stores/data';
import { zonedNotBefore } from '../../../services/format/date';
import {
  endBatchSchedule,
  kickBatch,
  readBatchStatus,
  readBatchSavedChanges,
  retryBatchRequest,
  readArchivedEvents,
  rebaseMember,
  removeFromBatch,
  resolveActivationConflict,
  scheduleBatch,
  type BatchEvent,
  type BatchRequest,
} from '../../../services/scheduled/api';
import { workspaceShortcutsBlocked } from '../../../ui/interaction';
import { canPushLive } from '../../auth/permissions';
import { stampEnglish } from '../../../services/save/enrichers/metadata';
import { itemFor } from '../../navigation/catalog';
import { TooltipDiff } from '../../history/TooltipDiff';
import { TooltipCompendiumCause } from '../CompendiumCause';
import { RawSwitch } from '../../history/DiffView';
import {
  actor,
  eventLabel,
  fieldLabel,
  failureSettled,
  fieldList,
  fixedSinceFailure,
  isOverdue,
  isPreparation,
  memberView,
  outcomeLines,
  resultLabel,
  statusChip,
  translationCoverage,
  type IndexEntry,
  type MemberView,
} from './model';
import { refreshBatches, retryBatch, useBatches } from './store';
import { ScheduleDialog } from './ScheduleDialog';
import { adoptCurrent, adoptRefusalCurrent } from './adoptCurrent';
import { PlainValues } from './PlainValues';
import { Refusal } from './Refusal';
import { useNames } from './names';
import styles from './Batches.module.scss';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const at = (iso: string) => zonedNotBefore(iso);
/** The 2-minute pre-due window: advisory only (the claim fence is the guard). */
const soonMs = 2 * 60_000;

/** `until`: the batch revision a request made; the line goes once that request has settled. */
interface Notice {
  text: string;
  until?: number;
}

type Action = 'schedule' | 'now' | 'unschedule' | 'cancel' | 'kick' | 'retry';

/**
 * One batch: status and revisions, the not-before line, the task strip, the change list (diff vs
 * current saved, first publications, stale fields as conflict blocks with Rebase), activation
 * conflicts (Apply upcoming / Keep current), the result, and the audit events.
 */
export function BatchDetail({ entry }: { entry: IndexEntry }) {
  const load = useBatches((state) => state.loads[entry.id]);
  const data = useDataStore((state) => state.data);
  const user = useAuthStore((state) => state.user);
  const names = useNames();
  const detail = load && 'detail' in load ? load.detail : undefined;
  // Writes wait until the detail is read at the listed revision: never act on an older batch.
  const fresh = load?.state === 'ready' && load.revision === entry.revision;
  const [pending, setPending] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [error, setError] = useState<unknown>(null);
  // An in-place confirmation approves the revision it was opened on (code review round 2): its
  // write sends that revision, and a newer listed revision drops it with a note.
  const [confirm, setConfirm] = useState<{ action: Action; revision: number } | null>(null);
  // The Schedule dialog approves the revision it was opened on (members and first publications
  // frozen with it); a newer listed revision disables it (ScheduleDialog `latest`).
  const [dialog, setDialog] = useState<{
    batch: Batch;
    first: number[];
    savedChangesDigest?: string;
  } | null>(null);
  const request = useBatchRequest(detail?.batch, detail?.head);
  const views = useMemo(
    () =>
      detail && data
        ? detail.members.map((member) => {
            const view = memberView(
              member,
              data.bundle.tooltips[member.hash] ?? null,
              member.hash in data.bundle.pushed,
            );
            // Published or cancelled: nothing rebases any more. Fields current kept at activation
            // are the activation conflicts above.
            return isOpenStatus(detail.batch.status) ? view : { ...view, stale: [] };
          })
        : [],
    [detail, data],
  );
  const shownRevision = detail?.batch.revision;
  useEffect(() => {
    if (!confirm || shownRevision === undefined || confirm.revision === shownRevision) return;
    setConfirm(null);
    setNotice({
      text: `${entry.name} changed while you were confirming (rev ${confirm.revision} → rev ${shownRevision}). Review it and choose again.`,
    });
  }, [confirm, shownRevision, entry.name]);
  const requestSettled =
    notice?.until !== undefined &&
    detail !== undefined &&
    detail.batch.revision >= notice.until &&
    detail.batch.status !== 'preparing';
  useEffect(() => {
    if (requestSettled) setNotice(null);
  }, [requestSettled]);
  // The pressed button is gone once its question shows, so Escape is heard on the page.
  const asking = confirm !== null;
  useEffect(() => {
    if (!asking) return;
    const keydown = (event: KeyboardEvent) => {
      // An open dialog takes Escape first.
      if (event.key !== 'Escape' || workspaceShortcutsBlocked(event)) return;
      event.preventDefault();
      setConfirm(null);
    };
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, [asking]);
  if (!detail)
    return load?.state === 'failed' ? (
      <p role="alert" className={styles.note}>
        {load.error}{' '}
        <button type="button" className={styles.textButton} onClick={() => retryBatch(entry.id)}>
          Retry
        </button>
      </p>
    ) : (
      <p className={styles.note}>Loading {entry.name}…</p>
    );
  const batch = detail.batch;
  const manage = canPushLive(user);
  const stale = views.filter((view) => view.stale.length);
  const first = views.filter((view) => view.first).map((view) => view.member.hash);
  const overdue = isOverdue(batch);
  const chip = statusChip(batch);
  const coverage = translationCoverage(detail.members);
  const preparation = batch.preparation ?? null;
  // Retry: an infrastructure failure, or a preparation still not ready past its time. Translators
  // may retry only their own save requests (contract: POST /retry).
  const retryable =
    preparation !== null &&
    ((batch.status === 'needs_attention' && request?.request?.retryable === true) ||
      (batch.status === 'preparing' && overdue));
  const ownRetry =
    !manage &&
    retryable &&
    user?.role === 'translator' &&
    preparation?.kind === 'save' &&
    request?.request?.requesterId === Number(user.id);

  async function run(
    label: string,
    write: () => Promise<unknown>,
    done: string | ((result: unknown) => Notice),
  ) {
    if (pending) return;
    setPending(label);
    setError(null);
    setNotice(null);
    setConfirm(null);
    try {
      const result = await write();
      setNotice(typeof done === 'string' ? { text: done } : done(result));
    } catch (reason) {
      setError(reason);
    } finally {
      // Refusals too: "The batch changed" means the detail should show the batch as it is now.
      await refreshBatches();
      setPending(null);
    }
  }

  const blocked = !fresh || Boolean(pending);
  const savedChangesDigest =
    user?.schedulePreparation &&
    batch.status === 'needs_attention' &&
    preparation?.kind === 'schedule'
      ? request?.savedChanges && request.request?.savedChangesDigest
      : undefined;
  const scheduleBlock = !detail.members.length
    ? 'Add a tooltip to the batch first.'
    : stale.length
      ? `Rebase ${plural(stale.length, 'stale tooltip')} first.`
      : null;
  const scheduler = [...batch.events]
    .reverse()
    .find((event) => event.action === 'schedule' || event.action === 'reschedule');

  return (
    <section aria-label={`Batch ${batch.name}`} data-batch={batch.id} data-status={batch.status}>
      <div className={styles.identity}>
        <h2>{batch.name}</h2>
        <span className={styles.chip} data-tone={chip.tone}>
          {chip.label}
        </span>
        <span className={styles.identityEnd}>
          <span className={styles.muted}>
            rev {batch.revision} · content {batch.contentRevision}
          </span>
        </span>
      </div>
      <StatusLines batch={batch} overdue={overdue} names={names} />
      {preparation && (
        <PreparationLines
          batch={batch}
          request={request}
          overdue={overdue}
          names={names}
          savedChangesDigest={savedChangesDigest}
          includeDisabled={!manage || blocked || Boolean(stale.length)}
          onInclude={() => {
            setError(null);
            setNotice(null);
            setDialog({ batch, first, savedChangesDigest });
          }}
        />
      )}
      {!preparation && batch.lastPreparationFailure && isOpenStatus(batch.status) && (
        <FailedSaveLines
          failure={batch.lastPreparationFailure}
          request={request}
          batch={batch}
          members={detail.members.map(({ hash }) => hash)}
          names={names}
        />
      )}
      <p className={styles.line}>
        Created by <Handle login={batch.createdBy.login} /> {at(batch.createdAt)}
        {scheduler && (
          <>
            {' '}
            · {scheduler.action === 'reschedule' ? 'rescheduled' : 'scheduled'} by{' '}
            <Handle login={scheduler.by.login} />
          </>
        )}
        {coverage.needed > 0 && (
          <>
            {' '}
            · upcoming translations {coverage.ready}/{coverage.needed} ready
          </>
        )}
      </p>
      {(manage || ownRetry) && (
        <TaskStrip
          batch={batch}
          manage={manage}
          retryable={retryable}
          overdue={overdue}
          blocked={blocked}
          scheduleBlock={scheduleBlock}
          pending={pending}
          confirm={confirm?.revision === batch.revision ? confirm.action : null}
          members={detail.members.length}
          onConfirm={(action) => setConfirm(action ? { action, revision: batch.revision } : null)}
          onSchedule={() => {
            setError(null);
            setNotice(null);
            setDialog({ batch, first });
          }}
          onNow={() =>
            void run(
              'now',
              () =>
                scheduleBatch(
                  batch.id,
                  confirm?.action === 'now' ? confirm.revision : batch.revision,
                  'now',
                  batch.zone ?? 'UTC',
                ),
              (result) => {
                const { batch: next, queued } = result as Awaited<ReturnType<typeof scheduleBatch>>;
                return queued
                  ? {
                      text: `${batch.name}: Schedule requested. It publishes once its changes are prepared.`,
                      until: next.revision,
                    }
                  : { text: `${batch.name} is queued to publish now.` };
              },
            )
          }
          onRetry={() =>
            preparation &&
            void run(
              'retry',
              () => retryBatchRequest(batch.id, batch.revision, preparation.requestId),
              (result) => ({
                text: `${batch.name}: preparation requested again.`,
                until: (result as Awaited<ReturnType<typeof retryBatchRequest>>).batch.revision,
              }),
            )
          }
          onEnd={(action) =>
            void run(
              action,
              () =>
                endBatchSchedule(
                  batch.id,
                  confirm?.action === action ? confirm.revision : batch.revision,
                  action,
                ),
              action === 'cancel'
                ? `${batch.name} cancelled. Nothing from it will publish.`
                : preparation?.returnStatus === 'draft'
                  ? `${batch.name} is back to draft; the queued save was not applied, and its drafts stay.`
                  : `${batch.name} unscheduled: back to draft.`,
            )
          }
          onKick={() =>
            void run('kick', () => kickBatch(batch.id), 'Kicked: the publisher was asked to run.')
          }
        />
      )}
      {!fresh && load && load.state !== 'failed' && (
        <p className={styles.note} role="status">
          The batch changed; reading revision {entry.revision}…
        </p>
      )}
      {load?.state === 'failed' && (
        <p role="alert" className={styles.note}>
          {load.error}{' '}
          <button type="button" className={styles.textButton} onClick={() => retryBatch(entry.id)}>
            Retry
          </button>
        </p>
      )}
      {notice && (
        <p role="status" className={styles.notice}>
          {notice.text}
        </p>
      )}
      {error !== null && <Refusal error={error} names={names} />}
      {detail.conflicts.length > 0 && (
        <section aria-label="Activation conflicts" className={styles.section}>
          <h3>Activation conflicts ({detail.conflicts.length})</h3>
          <p className={styles.line}>
            The batch published, but current changed these fields meanwhile, so current was kept.
            Publishing these tooltips waits until each is resolved.
          </p>
          {detail.conflicts.map((conflict) => (
            <ConflictResolver
              key={conflict.hash}
              batch={batch}
              conflict={conflict}
              manage={manage}
              blocked={blocked}
              names={names}
            />
          ))}
        </section>
      )}
      <BatchChanges
        batch={batch}
        views={views}
        memberCount={detail.members.length}
        staleCount={stale.length}
        conflicts={detail.conflicts}
        manage={manage}
        blocked={blocked}
        names={names}
      />
      <Events batch={batch} head={detail.head} />
      {dialog && (
        <ScheduleDialog
          batch={dialog.batch}
          latest={batch}
          firstPublications={dialog.first}
          savedChangesDigest={dialog.savedChangesDigest}
          names={names}
          onClose={() => {
            setDialog(null);
            void refreshBatches();
          }}
          onDone={(text, until) => {
            setDialog(null);
            setNotice({ text, until });
            void refreshBatches();
          }}
        />
      )}
    </section>
  );
}

/** Spec "Editor UX" Status: Scheduled → Publishing → Published | Draft with the last failure. */
function StatusLines({
  batch,
  overdue,
  names,
}: {
  batch: Batch;
  overdue: boolean;
  names: (hash: number) => string;
}) {
  const result = batch.result;
  const due = batch.notBefore ? Date.parse(batch.notBefore) : null;
  const soon =
    batch.status === 'scheduled' && due !== null && due - Date.now() <= soonMs && !overdue;
  const cancel =
    batch.status === 'cancelled'
      ? [...batch.events].reverse().find((event) => event.action === 'cancel')
      : undefined;
  return (
    <>
      {batch.status === 'cancelled' ? (
        <p className={styles.line} data-status-line>
          Cancelled
          {cancel && (
            <>
              {' '}
              {at(cancel.at)} by <Handle login={cancel.by.login} />
            </>
          )}
          : nothing in it publishes.
        </p>
      ) : (
        <p className={styles.line} data-not-before>
          {batch.notBefore
            ? `Not published before ${at(batch.notBefore)}${batch.zone ? ` (chosen in ${batch.zone})` : ''}`
            : 'No time set'}
          {soon && ' · about to publish'}
        </p>
      )}
      {batch.status === 'publishing' && batch.claim && (
        <p className={styles.line} data-status-line>
          Publishing: started {at(batch.claim.claimedAt)}
          {overdue && '; still running past its time. Kick asks the publisher to run again.'}
        </p>
      )}
      {batch.status === 'scheduled' && overdue && (
        <p className={styles.warnLine} data-status-line>
          Overdue: the publisher has not started yet. It publishes as soon as it runs; Kick asks it
          to run now.
        </p>
      )}
      {batch.status === 'published' && result && (
        <p className={styles.line} data-status-line>
          {resultLabel(result.status)}{' '}
          {result.landedAt && (
            <>
              {at(result.landedAt)} (
              {result.landedAtSource === 'cas'
                ? 'publisher clock for the live write'
                : 'first observed after an interrupted run'}
              )
            </>
          )}
          {result.recordedAt && <> · recorded {at(result.recordedAt)}</>}
          {result.liveCommit && <> · live {result.liveCommit.slice(0, 8)}</>}
        </p>
      )}
      {(batch.status === 'draft' || (batch.status === 'needs_attention' && !batch.preparation)) &&
        result && (
          <div className={styles.failed} data-status-line>
            <p>
              {batch.status === 'needs_attention'
                ? result.error || resultLabel(result.status)
                : `Last run failed: ${resultLabel(result.status)}${result.error ? `: ${result.error}` : ''}`}
            </p>
            {outcomeLines(result).length > 0 && (
              <ul>
                {outcomeLines(result).map((line) => {
                  const hash = Number(line.split(' ', 1)[0]);
                  return <li key={line}>{`${names(hash)} ${line}`}</li>;
                })}
              </ul>
            )}
            {batch.status === 'draft' && result.status === 'stale' && (
              <p>Rebase the stale tooltips below, then schedule again.</p>
            )}
          </div>
        )}
    </>
  );
}

interface RequestRead {
  revision: number;
  request: BatchRequest | null;
  savedChanges?: Awaited<ReturnType<typeof readBatchSavedChanges>>;
  error?: string;
}

/**
 * The request behind a preparing or failed batch (reasons, last attempt, workflow), from GET
 * /batches/:id/status once per batch revision: the outstanding request while preparing or needing
 * attention, else the request lastPreparationFailure names. Nothing is read otherwise.
 */
function useBatchRequest(batch: Batch | undefined, head: string | undefined): RequestRead | null {
  const [read, setRead] = useState<RequestRead | null>(null);
  const failure = batch && !batch.preparation ? batch.lastPreparationFailure : null;
  const active = Boolean(batch?.preparation || failure);
  const id = batch?.id;
  const revision = batch?.revision;
  const asked = batch?.preparation?.requestId ?? failure?.requestId;
  useEffect(() => {
    if (!active || !id || revision === undefined) return;
    const controller = new AbortController();
    void readBatchStatus(id, controller.signal, asked)
      .then(async ({ batch: stored, request }) => {
        if (controller.signal.aborted || stored.revision !== revision) return;
        setRead({ revision, request });
        if (head && request?.savedChangesDigest) {
          const savedChanges = await readBatchSavedChanges(
            head,
            id,
            request.requestId,
            request.savedChangesDigest,
          );
          if (!controller.signal.aborted) setRead({ revision, request, savedChanges });
        }
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted)
          setRead((before) => ({
            revision,
            request: before?.revision === revision ? before.request : null,
            error: errorMessage(reason),
          }));
      });
    return () => controller.abort();
  }, [id, revision, active, asked, head]);
  return active && read?.revision === revision ? read : null;
}

const unpublishedReason =
  'This field has saved changes that are not published yet; publish them first';

/** Request reasons, one line each: "Name (hash) English: reason". */
function ReasonList({
  reasons,
  names,
  canInclude = false,
}: {
  reasons: NonNullable<BatchRequest['reasons']>;
  names: (hash: number) => string;
  canInclude?: boolean;
}) {
  if (!reasons.length) return null;
  return (
    <ul aria-label="Reasons">
      {reasons.map(({ hash, fields, reason }, index) => {
        const unpublished = hash !== undefined && (canInclude || reason === unpublishedReason);
        const name = hash === undefined ? null : `${names(hash)} (${hash})`;
        return (
          <li key={index}>
            {unpublished ? <Link to={`/t/${hash}`}>{name}</Link> : name}
            {fields?.length ? `${name ? ' ' : ''}${fieldList(fields)}` : ''}
            {name || fields?.length ? ': ' : ''}
            {canInclude && reason === unpublishedReason
              ? 'This field includes saved changes awaiting publication.'
              : reason === unpublishedReason
                ? 'Publish the saved changes for this tooltip from Review → Saved before scheduling again.'
                : reason}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A background save the preparer refused while the batch kept going (owner exception: a
 * translator save into a scheduled batch). FAILED, never Saved: the batch keeps its accepted
 * version and target; the submitted edits were not applied and stay as the saver's drafts.
 */
function FailedSaveLines({
  failure,
  request,
  batch,
  members,
  names,
}: {
  failure: NonNullable<Batch['lastPreparationFailure']>;
  request: RequestRead | null;
  batch: Batch;
  members: readonly number[];
  names: (hash: number) => string;
}) {
  const record = request?.request ?? null;
  const { rebased, removed } = fixedSinceFailure(batch);
  // After a rebase or removal, the listed reasons decide whether the failure still stands.
  if (!request && rebased.size + removed.size > 0) return null;
  if (failureSettled(batch, members, record?.reasons ?? [])) return null;
  return (
    <div className={`${styles.failed} ${styles.attention}`} data-status-line data-failed-save>
      <p>
        Save failed {at(failure.at)}: nothing from it was applied
        {batch.status !== 'draft' ? '; the batch stays scheduled with its accepted changes' : ''}.
        The submitted edits stay as drafts on the device that saved them.
      </p>
      {record?.reasons?.length ? (
        <ReasonList reasons={record.reasons} names={names} />
      ) : (
        <p>{failure.reason}</p>
      )}
      {record?.workflowUrl && (
        <p className={styles.muted}>
          <a href={record.workflowUrl} target="_blank" rel="noreferrer">
            Workflow run ↗
          </a>
        </p>
      )}
    </div>
  );
}

/** Preparing / Needs attention: what was requested, exact reasons, last attempt, and the run. */
function PreparationLines({
  batch,
  request,
  overdue,
  names,
  savedChangesDigest,
  includeDisabled,
  onInclude,
}: {
  batch: Batch;
  request: RequestRead | null;
  overdue: boolean;
  names: (hash: number) => string;
  savedChangesDigest?: string;
  includeDisabled: boolean;
  onInclude(): void;
}) {
  const preparation = batch.preparation;
  if (!preparation) return null;
  const record = request?.request ?? null;
  const what =
    preparation.kind === 'schedule'
      ? 'Schedule requested'
      : preparation.returnStatus === 'scheduled'
        ? 'Translation save queued'
        : 'Save queued';
  const run = record?.workflowUrl && (
    <>
      {' '}
      ·{' '}
      <a href={record.workflowUrl} target="_blank" rel="noreferrer">
        Workflow run ↗
      </a>
    </>
  );
  const attempt = (
    <>
      {record ? `last attempt ${at(record.updatedAt)}` : `requested ${at(preparation.requestedAt)}`}{' '}
      · attempt {record?.attempt ?? preparation.attempt}
    </>
  );
  const unread = request?.error ? (
    <p className={styles.line} role="alert">
      Request details could not be read: {request.error}
    </p>
  ) : null;
  if (batch.status === 'preparing')
    return (
      <>
        <p className={overdue ? styles.warnLine : styles.line} data-status-line data-preparation>
          Preparing: {what.toLowerCase()} · {attempt}
          {run}
          {overdue
            ? '. Past its time and not ready, so nothing publishes yet; Retry asks again.'
            : '. Nothing changes in the batch until the changes are prepared.'}
        </p>
        {unread}
      </>
    );
  const reasons = request?.savedChanges
    ? request.savedChanges.map((member) => ({
        ...member,
        reason: member.reason ?? unpublishedReason,
      }))
    : (record?.reasons ?? []);
  return (
    <div className={`${styles.failed} ${styles.attention}`} data-status-line data-preparation>
      <p>
        Needs attention: the{' '}
        {preparation.kind === 'schedule'
          ? 'requested schedule'
          : preparation.returnStatus === 'scheduled'
            ? 'queued translation save'
            : 'queued save'}{' '}
        could not be prepared.{' '}
        {!record
          ? request?.error
            ? ''
            : 'Reading the request details…'
          : record.retryable
            ? 'The run failed for an infrastructure reason; Retry sends the same request again.'
            : savedChangesDigest
              ? 'Review the listed saved changes before scheduling again.'
              : `Nothing in the batch changed. Press ${preparation.returnStatus === 'scheduled' ? 'Unschedule' : 'Edit'} to make it a draft again, do what is listed here, and ${preparation.kind === 'schedule' ? 'schedule' : 'save'} again.`}
      </p>
      <ReasonList reasons={reasons} names={names} canInclude={Boolean(savedChangesDigest)} />
      {savedChangesDigest && !includeDisabled && (
        <button type="button" onClick={onInclude}>
          Include these saved changes in this batch
        </button>
      )}
      <p className={styles.muted}>
        {attempt}
        {run}
      </p>
      {unread}
    </div>
  );
}

function TaskStrip({
  batch,
  manage,
  retryable,
  overdue,
  blocked,
  scheduleBlock,
  pending,
  confirm,
  members,
  onConfirm,
  onSchedule,
  onNow,
  onEnd,
  onKick,
  onRetry,
}: {
  batch: Batch;
  /** Maintainers and editors; otherwise only a translator's own Retry shows. */
  manage: boolean;
  retryable: boolean;
  overdue: boolean;
  blocked: boolean;
  scheduleBlock: string | null;
  pending: string | null;
  confirm: Action | null;
  members: number;
  onConfirm(action: Action | null): void;
  onSchedule(): void;
  onNow(): void;
  onEnd(action: 'unschedule' | 'cancel'): void;
  onKick(): void;
  onRetry(): void;
}) {
  const editable = batch.status === 'draft' || batch.status === 'scheduled';
  const preparation = isPreparation(batch.status) ? batch.preparation : null;
  const publishRefused = batch.status === 'needs_attention' && !preparation;
  if (!editable && !overdue && !preparation && !publishRefused) return null;
  const busy = (label: string, text: string) => (pending === label ? `${text}...` : text);
  const retry = retryable && (
    <button type="button" className={styles.primary} disabled={blocked} onClick={onRetry}>
      {busy('retry', 'Retry')}
    </button>
  );
  if (!manage)
    return retry ? (
      <div className={styles.strip} role="group" aria-label="Request actions">
        {retry}
      </div>
    ) : null;
  // In-place confirmations replace the strip's other actions, next to their trigger.
  if (confirm === 'cancel')
    return (
      <div className={styles.strip} role="group" aria-label="Confirm cancel">
        <span className={styles.confirmText}>
          Cancel {batch.name}? It stops for good: nothing in it publishes, and it cannot be
          reopened.
        </span>
        <button
          type="button"
          className={styles.danger}
          disabled={blocked}
          onClick={() => onEnd('cancel')}
        >
          {busy('cancel', 'Cancel batch')}
        </button>
        <button type="button" onClick={() => onConfirm(null)}>
          Keep batch
        </button>
      </div>
    );
  if (confirm === 'now')
    return (
      <div className={styles.strip} role="group" aria-label="Confirm publish now">
        <span className={styles.confirmText}>
          Publish {plural(members, 'tooltip')} live now, through the publisher?
        </span>
        <button type="button" className={styles.primary} disabled={blocked} onClick={onNow}>
          {busy('now', 'Publish now')}
        </button>
        <button type="button" onClick={() => onConfirm(null)}>
          Back
        </button>
      </div>
    );
  // Preparing / Needs attention: the request's own actions. Unschedule (a schedule, or a save to a
  // scheduled batch) and Edit (a draft save) both return the batch to draft; edits stay local.
  if (preparation || publishRefused) {
    const toDraft = preparation?.returnStatus === 'scheduled' ? 'Unschedule' : 'Edit';
    return (
      <div className={styles.strip} role="group" aria-label="Request actions">
        {retry}
        <button
          type="button"
          disabled={blocked}
          title={
            publishRefused
              ? 'Back to draft with the proposed changes'
              : toDraft === 'Edit'
                ? 'Back to draft; your submitted edits stay as local drafts'
                : 'Back to draft; nothing publishes until you schedule again'
          }
          onClick={() => onEnd('unschedule')}
        >
          {busy('unschedule', toDraft)}
        </button>
        <button
          type="button"
          className={styles.dangerQuiet}
          disabled={blocked}
          onClick={() => onConfirm('cancel')}
        >
          Cancel batch…
        </button>
      </div>
    );
  }
  return (
    <div className={styles.strip} role="group" aria-label="Batch actions">
      {editable && (
        <>
          <button
            type="button"
            className={styles.primary}
            disabled={blocked || Boolean(scheduleBlock)}
            title={scheduleBlock ?? undefined}
            onClick={onSchedule}
          >
            {batch.status === 'scheduled' ? 'Reschedule…' : 'Schedule…'}
          </button>
          <button
            type="button"
            disabled={blocked || Boolean(scheduleBlock)}
            title={scheduleBlock ?? undefined}
            onClick={() => onConfirm('now')}
          >
            {busy('now', 'Publish now')}
          </button>
          {batch.status === 'scheduled' && (
            <button type="button" disabled={blocked} onClick={() => onEnd('unschedule')}>
              {busy('unschedule', 'Unschedule')}
            </button>
          )}
        </>
      )}
      {overdue && batch.status !== 'preparing' && (
        <button type="button" disabled={blocked} onClick={onKick}>
          {busy('kick', 'Kick')}
        </button>
      )}
      {editable && (
        <button
          type="button"
          className={styles.dangerQuiet}
          disabled={blocked}
          onClick={() => onConfirm('cancel')}
        >
          Cancel batch…
        </button>
      )}
      {scheduleBlock && editable && <span className={styles.stripNote}>{scheduleBlock}</span>}
    </div>
  );
}

/** Fields a rebase or resolution must decide, against `current` now (core decides). */
function decisionFields(base: Tooltip | null, current: Tooltip | null, proposed: Tooltip) {
  try {
    const result = resolveActivation({ base, current, proposed, choices: {} });
    return result.ok ? [] : result.missing;
  } catch {
    return [];
  }
}

/** A text field both sides changed, as the editor's conflict block: mine = batch, theirs = current. */
function TextBlock({ base, mine, theirs }: { base: string; mine: string; theirs: string }) {
  const merged = mergeTextWithMarkers(base, mine, theirs).text;
  let part: 'both' | 'mine' | 'theirs' = 'both';
  return (
    <pre className={styles.block}>
      {merged.split(/\r?\n/).map((line, index) => {
        if (/^<{7}/.test(line)) {
          part = 'mine';
          return (
            <span key={index} className={styles.blockMarker}>
              Batch (mine)
            </span>
          );
        }
        if (/^={7}\s*$/.test(line) && part === 'mine') {
          part = 'theirs';
          return (
            <span key={index} className={styles.blockMarker}>
              Current (theirs)
            </span>
          );
        }
        if (/^>{7}/.test(line) && part === 'theirs') {
          part = 'both';
          return <span key={index} className={styles.blockRule} aria-hidden="true" />;
        }
        return (
          <span key={index} className={part === 'both' ? undefined : styles[part]}>
            {line || ' '}
          </span>
        );
      })}
    </pre>
  );
}

function FieldValues({
  field,
  base,
  mine,
  theirs,
}: {
  field: string;
  base: Tooltip | null;
  mine: Tooltip | null;
  theirs: Tooltip | null;
}) {
  if (field === existsField)
    return (
      <p className={styles.line}>
        {theirs === null
          ? 'Current no longer has this tooltip; the batch would recreate it.'
          : 'Current created this tooltip after the batch staged it.'}
      </p>
    );
  const read = (tooltip: Tooltip | null) => (tooltip ? fieldValue(tooltip, field) : undefined);
  if (field.startsWith('text.')) {
    const text = (tooltip: Tooltip | null) => {
      const value = read(tooltip) as { text?: string } | undefined;
      return value?.text ?? '';
    };
    return <TextBlock base={text(base)} mine={text(mine)} theirs={text(theirs)} />;
  }
  return <PlainValues field={field} mine={mine} theirs={theirs} />;
}

function Choices({
  fields,
  choices,
  labels,
  disabled,
  readOnly = false,
  onChoose,
  render,
}: {
  fields: string[];
  choices: Record<string, ActivationChoice>;
  labels: [string, string];
  disabled: boolean;
  /** Show the values only: nobody here can choose (wrong status or role). */
  readOnly?: boolean;
  onChoose(field: string, choice: ActivationChoice): void;
  render(field: string): ReactNode;
}) {
  const group = useId();
  return (
    <>
      {fields.map((field) => (
        <fieldset key={field} className={styles.choice}>
          <legend>{fieldLabel(field)}</legend>
          {render(field)}
          {!readOnly && (
            <span className={styles.choiceButtons}>
              {(['upcoming', 'current'] as const).map((value, index) => (
                <label key={value}>
                  <input
                    type="radio"
                    name={`${group}-${field}`}
                    checked={choices[field] === value}
                    disabled={disabled}
                    onChange={() => onChoose(field, value)}
                  />
                  {labels[index]}
                </label>
              ))}
            </span>
          )}
        </fieldset>
      ))}
    </>
  );
}

function BatchChanges({
  batch,
  views,
  memberCount,
  staleCount,
  conflicts,
  manage,
  blocked,
  names,
}: {
  batch: Batch;
  views: readonly MemberView[];
  memberCount: number;
  staleCount: number;
  conflicts: readonly ActivationConflict[];
  manage: boolean;
  blocked: boolean;
  names(hash: number): string;
}) {
  const [openMembers, setOpenMembers] = useState<ReadonlySet<number>>(() => new Set());
  const anyMemberOpen = views.some(({ member }) => openMembers.has(member.hash));
  const toggleMember = useCallback((hash: number) => {
    setOpenMembers((previous) => {
      const next = new Set(previous);
      if (!next.delete(hash)) next.add(hash);
      return next;
    });
  }, []);
  return (
    <section aria-label="Changes" className={styles.section}>
      <div className={styles.changesHead}>
        <h3>
          Changes ({memberCount})
          {staleCount > 0 && <span className={styles.staleCount}> · {staleCount} stale</span>}
        </h3>
        {views.length > 0 && (
          <div className={styles.changesControls}>
            <RawSwitch />
            <button
              type="button"
              onClick={() =>
                setOpenMembers(new Set(anyMemberOpen ? [] : views.map(({ member }) => member.hash)))
              }
            >
              {anyMemberOpen ? 'Collapse all' : 'Expand all'}
            </button>
          </div>
        )}
      </div>
      {!views.length && (
        <p className={styles.note}>
          {isOpenStatus(batch.status) ? 'No tooltips in this batch yet.' : 'No tooltips.'}
        </p>
      )}
      <ul className={styles.members}>
        {views.map((view) => (
          <MemberRow
            key={view.member.hash}
            view={view}
            batch={batch}
            manage={manage}
            blocked={blocked}
            name={names(view.member.hash)}
            open={openMembers.has(view.member.hash)}
            onToggle={toggleMember}
            conflicted={conflicts.some((conflict) => conflict.hash === view.member.hash)}
          />
        ))}
      </ul>
    </section>
  );
}

const MemberRow = memo(function MemberRow({
  view,
  batch,
  manage,
  blocked,
  name,
  open,
  onToggle,
  conflicted,
}: {
  view: MemberView;
  batch: Batch;
  manage: boolean;
  blocked: boolean;
  name: string;
  open: boolean;
  onToggle(hash: number): void;
  /** Current kept fields of this tooltip at activation (Activation conflicts). */
  conflicted: boolean;
}) {
  const data = useDataStore((state) => state.data);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [choices, setChoices] = useState<Record<string, ActivationChoice>>({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { member, current, stale } = view;
  const item = data ? itemFor(member.hash, data) : undefined;
  const draft = batch.status === 'draft';
  const [extra, setExtra] = useState<string[]>([]);
  const needed = useMemo(() => {
    const now = stale.length ? decisionFields(member.base, current, member.proposed) : [];
    return [...new Set([...now, ...extra])];
  }, [stale, member, current, extra]);
  const missing = needed.filter((field) => !choices[field]);

  async function write(action: () => Promise<unknown>) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(reason);
    } finally {
      await refreshBatches();
      setPending(false);
    }
  }

  function rebase() {
    void write(async () => {
      const result = resolveActivation({
        base: member.base,
        current,
        proposed: member.proposed,
        choices,
      });
      if (!result.ok) {
        // An answer can open a question about a translation whose numbers it changes.
        setExtra(result.missing);
        throw new Error(result.reason ?? `Choose for ${fieldList(result.missing)} first.`);
      }
      if (!result.tooltip)
        throw new Error('Nothing left to publish: remove this tooltip from the batch instead.');
      try {
        // A chosen upcoming English can be older than current's: stamp it as a save would (the
        // Worker refuses a kept or older English revision on rebase).
        const login = useAuthStore.getState().user?.login ?? '';
        const next = stampEnglish(current, result.tooltip, login, new Date().toISOString());
        await rebaseMember(batch.id, batch.revision, member.hash, current, next);
        // The answers belong to this rebase. A later one asks again.
        setChoices({});
        setExtra([]);
      } catch (error) {
        // Current moved: take the Worker's, and the choices made against the old one are void.
        if (adoptRefusalCurrent(member.hash, error)) setChoices({});
        throw error;
      }
    });
  }

  const names = () => name;
  return (
    <li
      className={styles.member}
      data-member={member.hash}
      data-stale={stale.length > 0 || undefined}
    >
      <div className={styles.memberHead}>
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={open}
          onClick={() => onToggle(member.hash)}
        >
          <span className={styles.chevron} aria-hidden="true" />
          <span className={styles.memberName}>{name}</span>
        </button>
        <span className={styles.memberInfo}>
          <span className={styles.muted}>{member.hash}</span>
          <span className={styles.memberFields}>
            {fieldList(view.changed) || 'no field changes'}
          </span>
          {view.first && (
            <small className={styles.mark} title="Never published: the whole tooltip publishes">
              First publication
            </small>
          )}
          {stale.length > 0 && (
            <small className={styles.markWarn} title="Current changed under the batch">
              Stale: {fieldList(stale)}
            </small>
          )}
          {conflicted && (
            <small className={styles.markWarn} title="See Activation conflicts above">
              Activation conflict
            </small>
          )}
        </span>
        <span className={styles.memberEnd}>
          <Link to={`/t/${member.hash}`}>Open ↗</Link>
          {manage && draft && !confirmRemove && (
            <button
              type="button"
              disabled={blocked || pending}
              onClick={() => setConfirmRemove(true)}
            >
              Remove
            </button>
          )}
        </span>
      </div>
      {confirmRemove && (
        <div className={styles.strip} role="group" aria-label={`Confirm removing ${name}`}>
          <span className={styles.confirmText}>
            Remove {name} from the batch? Its staged change is dropped.
          </span>
          <button
            type="button"
            className={styles.danger}
            disabled={blocked || pending}
            onClick={() =>
              void write(() => removeFromBatch(batch.id, batch.revision, [member.hash])).then(() =>
                setConfirmRemove(false),
              )
            }
          >
            {pending ? 'Removing...' : 'Remove'}
          </button>
          <button type="button" disabled={pending} onClick={() => setConfirmRemove(false)}>
            Keep
          </button>
        </div>
      )}
      {view.first && open && (
        <p className={styles.line}>First publication: publishes the whole tooltip.</p>
      )}
      {stale.length > 0 && (
        <div className={styles.stale} data-stale-block>
          <p className={styles.line}>
            Current changed {fieldList(stale)} after this tooltip joined the batch.
            {draft
              ? manage
                ? ' Choose a side for each, then Rebase: the batch then builds on current.'
                : ''
              : batch.status === 'scheduled'
                ? ' Unschedule the batch to rebase it.'
                : ' This run refuses it; rebase once the batch is back in draft.'}
          </p>
          <Choices
            fields={needed.length ? needed : stale}
            choices={choices}
            labels={['Keep batch', 'Use current']}
            disabled={!manage || !draft || blocked || pending}
            readOnly={!manage || !draft}
            onChoose={(field, choice) => setChoices({ ...choices, [field]: choice })}
            render={(field) => (
              <FieldValues
                field={field}
                base={member.base}
                mine={member.proposed}
                theirs={current}
              />
            )}
          />
          {manage && draft && (
            <div className={styles.strip}>
              <button
                type="button"
                className={styles.primary}
                disabled={blocked || pending || missing.length > 0}
                title={missing.length ? `Choose for ${fieldList(missing)}` : undefined}
                onClick={rebase}
              >
                {pending ? 'Rebasing...' : 'Rebase'}
              </button>
            </div>
          )}
        </div>
      )}
      {error !== null && <Refusal error={error} names={names} />}
      {open && (
        <div className={styles.diff}>
          <TooltipDiff
            before={current}
            current={view.upcoming}
            item={item}
            beforeLabel="Current"
            afterLabel={`Upcoming · ${batch.name}`}
            toggle={false}
            compendium={
              view.upcoming.compendium && current?.text.en?.text !== view.upcoming.text.en?.text ? (
                <TooltipCompendiumCause
                  before={current}
                  current={view.upcoming}
                  beforeName="the current version"
                />
              ) : undefined
            }
          />
        </div>
      )}
    </li>
  );
});

function ConflictResolver({
  batch,
  conflict,
  manage,
  blocked,
  names,
}: {
  batch: Batch;
  conflict: ActivationConflict;
  manage: boolean;
  blocked: boolean;
  names: (hash: number) => string;
}) {
  const current = useDataStore((state) => state.data?.bundle.tooltips[conflict.hash] ?? null);
  const [choices, setChoices] = useState<Record<string, ActivationChoice>>({});
  const [extra, setExtra] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const needed = useMemo(() => {
    const now = decisionFields(conflict.base, current, conflict.proposed);
    return [...new Set([...(now.length ? now : conflict.fields), ...extra])];
  }, [conflict, current, extra]);
  const missing = needed.filter((field) => !choices[field]);
  const automatic = conflict.changed.filter((field) => !needed.includes(field));

  async function resolve() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const expected = current ? await contentHash(current) : null;
      const result = await resolveActivationConflict(batch.id, conflict.hash, expected, choices);
      // The resolution is current saved now (null: current was kept as it is).
      if (result.tooltip) adoptCurrent(conflict.hash, result.tooltip, result.commit);
    } catch (reason) {
      // Current moved: take the Worker's (the conflict re-renders against it); old choices are void.
      if (adoptRefusalCurrent(conflict.hash, reason)) setChoices({});
      const refused = reason as { missing?: string[] };
      if (refused.missing?.length) setExtra(refused.missing);
      setError(reason);
    } finally {
      await refreshBatches();
      setPending(false);
    }
  }

  return (
    <div className={styles.stale} data-conflict={conflict.hash}>
      <p className={styles.line}>
        <b>{names(conflict.hash)}</b> <span className={styles.muted}>{conflict.hash}</span>
        {automatic.length > 0 && <> · applies automatically: {fieldList(automatic)}</>}
      </p>
      <Choices
        fields={needed}
        choices={choices}
        labels={['Apply upcoming', 'Keep current']}
        disabled={!manage || blocked || pending}
        readOnly={!manage}
        onChoose={(field, choice) => setChoices({ ...choices, [field]: choice })}
        render={(field) => (
          <FieldValues
            field={field}
            base={conflict.base}
            mine={conflict.proposed}
            theirs={current}
          />
        )}
      />
      {manage && (
        <div className={styles.strip}>
          <button
            type="button"
            className={styles.primary}
            disabled={blocked || pending || missing.length > 0}
            title={missing.length ? `Choose for ${fieldList(missing)}` : undefined}
            onClick={() => void resolve()}
          >
            {pending ? 'Resolving...' : 'Resolve'}
          </button>
        </div>
      )}
      {error !== null && <Refusal error={error} names={names} />}
    </div>
  );
}

const shownEvents = 8;

/** "@login" that never breaks across lines. */
function Handle({ login }: { login: string }) {
  return <span className={styles.handle}>{actor(login)}</span>;
}

function Events({ batch, head }: { batch: Batch; head: string }) {
  const [all, setAll] = useState(false);
  const [older, setOlder] = useState<BatchEvent[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The first event ever is the creation: anything else first means older events were archived.
  const archived = batch.events[0]?.action !== 'create';
  const events = [...(older ?? []), ...batch.events].reverse();
  const visible = all ? events : events.slice(0, shownEvents);
  async function loadOlder() {
    setLoading(true);
    setError(null);
    try {
      setOlder(await readArchivedEvents(head, batch.id));
      setAll(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoading(false);
    }
  }
  return (
    <section aria-label="Audit events" className={styles.section}>
      <h3>
        Events ({events.length}
        {archived && !older ? '+' : ''})
      </h3>
      <ol className={styles.events}>
        {visible.map((event, index) => (
          <li key={`${event.at}-${event.revision}-${index}`}>
            <span className={styles.muted}>{at(event.at)}</span> <Handle login={event.by.login} />{' '}
            {eventLabel(event.action)}
            {event.hashes?.length ? ` · ${plural(event.hashes.length, 'tooltip')}` : ''}
            {event.notBefore ? ` · for ${at(event.notBefore)}` : ''}
            <span className={styles.muted}> · rev {event.revision}</span>
          </li>
        ))}
      </ol>
      <p className={styles.line}>
        {!all && events.length > shownEvents && (
          <button type="button" className={styles.textButton} onClick={() => setAll(true)}>
            Show all {events.length}
          </button>
        )}{' '}
        {archived && !older && (
          <button
            type="button"
            className={styles.textButton}
            disabled={loading}
            onClick={() => void loadOlder()}
          >
            {loading ? 'Loading older events...' : 'Load older events'}
          </button>
        )}
      </p>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
