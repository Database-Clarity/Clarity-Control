import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { isTerminal } from '../../services/publisher/opStore';
import { publishDriver } from './publisher';
import { usePublishState } from './publishDriver';
import { describeOp, foreignWaiting, groupPublishes } from './publishStatus';
import { describeFailure, useOutputFailures } from './outputFailures';
import { exactDate, formatDate } from '../../services/format/date';
import { useSyncedSettings } from '../../stores/settings';
import type { Bundle } from '../../services/bundle';
import styles from './Review.module.scss';

/** Refreshes relative times and the Retry threshold while a request is outstanding. */
function useNow(running: boolean): number {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 15_000);
    return () => clearInterval(timer);
  }, [running]);
  return Date.now();
}

/** A line's text. One that needs attention opens to its full reason (touch and keys have no hover). */
function LineText({
  title,
  attention,
  children,
}: {
  title: string;
  attention: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((current) => !current);
  return (
    <span
      className={styles.activityText}
      title={title}
      {...(attention
        ? {
            role: 'button',
            tabIndex: 0,
            'aria-expanded': open,
            'data-open': open || undefined,
            onClick: toggle,
            onKeyDown: (event: KeyboardEvent) => {
              if (event.key !== 'Enter' && event.key !== ' ') return;
              event.preventDefault();
              toggle();
            },
          }
        : {})}
    >
      {children}
    </span>
  );
}

/**
 * One dense line per publish this account started (newest last), plus one line for requests other
 * editors have queued that nobody has picked up, and for maintainers one per reason app files did
 * not build. Rendered only for editors/maintainers with the publisher flag on. Lines keep a fixed grid (chip | text | action) so a status change never
 * moves anything: long reasons clamp and carry the full text in the tooltip.
 */
export function PublishActivity({ queue }: { queue: Bundle['publishQueue'] }) {
  const { ops, notes, storageError } = usePublishState();
  const failures = useOutputFailures();
  const running = ops.some((op) => !isTerminal(op.status)) || Boolean(queue?.length);
  const now = useNow(running);
  const settings = useSyncedSettings();
  // Lines read "2 minutes ago" (short, and it ages without a request); tooltips carry the exact time.
  const when = (ms: number) => formatDate(ms, { ...settings, timeDisplay: 'relative' }, { now });
  const exact = (ms: number) => exactDate(ms, { ...settings, timeDisplay: 'datetime' });
  const own = new Set(ops.map((op) => op.opId));
  const others = foreignWaiting(queue, own, now);
  if (!ops.length && !others && !storageError && !failures.length) return null;
  return (
    <section className={styles.activity} aria-label="Publish activity">
      {storageError && <p role="alert">{storageError}</p>}
      {/* Polite: "Publishing, safe to close" and each outcome are announced as they change. */}
      <ul aria-live="polite">
        {failures.map((failure) => {
          const { lead, detail } = describeFailure(failure, exact);
          return (
            <li
              key={`${failure.scope} ${failure.retry} ${failure.reason}`}
              data-tone="bad"
              data-status="outputs"
            >
              <span className={styles.activityChip}>Failed</span>
              <LineText title={`${lead} ${detail}`} attention>
                <b>{lead}</b> {detail}
              </LineText>
              <span className={styles.activityAction}>
                {failure.runUrl && (
                  <a
                    href={failure.runUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`See the run: ${lead}`}
                  >
                    See run
                  </a>
                )}
              </span>
            </li>
          );
        })}
        {groupPublishes(ops, now).map(({ op, members, liveCount, checking }) => {
          const pending = members.find((member) => member.status === 'pending');
          const active = pending ?? members.find((member) => member.status === 'created');
          const note = active
            ? notes[active.opId]
            : members.map((member) => notes[member.opId]).find(Boolean);
          const view = describeOp(op, note, now, when, checking, liveCount);
          const startedAt = exact(op.groupCreatedAt ?? op.createdAt);
          return (
            <li key={op.opId} data-tone={view.tone} data-status={op.status}>
              <span className={styles.activityChip}>{view.chip}</span>
              <LineText
                title={`${view.lead} (${startedAt}) — ${view.detail}`}
                attention={view.tone === 'warn' || view.tone === 'bad'}
              >
                <b>{view.lead}</b> {view.detail}
              </LineText>
              <span className={styles.activityAction}>
                {view.waiting && pending && (
                  <button
                    type="button"
                    onClick={() => void publishDriver.kickWaiting(pending.opId)}
                  >
                    Retry
                  </button>
                )}
                {view.finished && (
                  <button
                    type="button"
                    aria-label={`Dismiss publish from ${startedAt}`}
                    onClick={() => {
                      for (const member of members) void publishDriver.dismiss(member.opId);
                    }}
                  >
                    Dismiss
                  </button>
                )}
              </span>
            </li>
          );
        })}
        {others && (
          <li data-tone="warn" data-status="foreign">
            <span className={styles.activityChip}>Waiting</span>
            <span
              className={styles.activityText}
              title={`${others.count} publish request${others.count === 1 ? '' : 's'} from other editors waiting since ${exact(others.since)}`}
            >
              <b>
                {others.count} publish request{others.count === 1 ? '' : 's'} waiting
              </b>{' '}
              · queued {when(others.since)}.
            </span>
            <span className={styles.activityAction}>
              <button type="button" onClick={() => void publishDriver.kickRemote(others.opId)}>
                Retry
              </button>
            </span>
          </li>
        )}
      </ul>
    </section>
  );
}
