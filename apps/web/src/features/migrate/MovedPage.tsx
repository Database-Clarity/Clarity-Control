import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../services/http';
import { downloadSnapshot, exportName } from './file';
import { newOrigin, startSender } from './protocol';
import {
  count,
  draftCount,
  isBatchBucket,
  maxMessageChars,
  serializeSnapshot,
  type Snapshot,
} from './snapshot';
import { movedStart } from './moved';
import { browserIO, clearMoved, collectSnapshot, type Collected } from './storage';
import styles from './Migrate.module.scss';

function unreadableName({ bucket, key }: Collected['unreadable'][number]): string {
  const kind = isBatchBucket(bucket) ? 'Scheduled batch' : 'Tooltip';
  const owner = bucket === 'tooltips' ? 'signed out' : `account ${bucket.split(':').at(-1)}`;
  if (key === undefined) return `${kind} drafts, ${owner}`;
  const hash = key.slice(key.lastIndexOf(':') + 1).slice(0, 20);
  return `${kind} draft ${hash}, ${owner}`;
}

type View =
  | { kind: 'checking' }
  | { kind: 'unreadable' }
  | { kind: 'cancelled' }
  | { kind: 'idle'; drafts: number; items: number }
  | { kind: 'waiting' }
  | { kind: 'sent' }
  | { kind: 'moved'; stored: Record<string, string[]>; unplaced: number; confirming: boolean }
  | { kind: 'cleared'; removed: number }
  | { kind: 'error'; message: string; drafts: number };

/**
 * Shown by the "moved" build of the old site (VITE_MOVED_MODE=1, off by default). With no local
 * drafts it goes straight to the new site; otherwise the user chooses. Nothing is removed here
 * except through the final, explicit confirmation, and then only drafts the new site confirmed.
 */
export function MovedPage() {
  const [view, setView] = useState<View>({ kind: 'checking' });
  const [unreadable, setUnreadable] = useState<Collected['unreadable']>([]);
  const sent = useRef<Snapshot>();
  const sender = useRef<ReturnType<typeof startSender>>();
  const timer = useRef<number>();
  const sentRef = useRef(false);
  const target = `${newOrigin}/${window.location.hash || '#/'}`;

  useEffect(() => {
    let live = true;
    // Started in the promise: blocked storage throws at once, and must show the message below.
    void (async () => collectSnapshot(browserIO()))().then(
      (collected) => {
        if (!live) return;
        setUnreadable(collected.unreadable);
        const start = movedStart(collected);
        if (start.kind === 'redirect') window.location.replace(target);
        else setView(start);
      },
      // A browser that cannot read its drafts must not be redirected away from them.
      (error: unknown) =>
        live &&
        setView({
          kind: 'error',
          message: `Cannot read local drafts: ${errorMessage(error)}`,
          drafts: -1,
        }),
    );
    return () => {
      live = false;
      sender.current?.stop();
      window.clearInterval(timer.current);
    };
  }, [target]);

  const prepare = async (): Promise<string> => {
    const { snapshot, unreadable } = await collectSnapshot(browserIO());
    setUnreadable(unreadable);
    sent.current = snapshot;
    const result = serializeSnapshot(snapshot, maxMessageChars);
    if (!result.ok || !result.text)
      throw new Error(result.ok ? 'Nothing to send.' : result.message);
    return result.text;
  };

  const move = () => {
    // Opened synchronously inside the click so the browser allows it; this window stays the opener.
    // The query makes a reused window load the page afresh (a hash-only change would not), so a
    // retry always meets a new receiver that announces itself.
    const popup = window.open(`${newOrigin}/?migrate=${Date.now()}#/migrate`, 'clarity-migrate');
    if (!popup) {
      setView({
        kind: 'error',
        message: 'The browser blocked the new window. Allow pop-ups, or export a file instead.',
        drafts: -1,
      });
      return;
    }
    sender.current?.stop();
    window.clearInterval(timer.current);
    sentRef.current = false;
    const started = startSender(window, popup, newOrigin, prepare(), {
      onWaiting: () => setView({ kind: 'waiting' }),
      onSent: () => {
        sentRef.current = true;
        setView({ kind: 'sent' });
      },
      onDone: (stored, unplaced) => setView({ kind: 'moved', stored, unplaced, confirming: false }),
      onRefused: (message) =>
        setView(
          message === 'Cancelled on the new site.'
            ? { kind: 'cancelled' }
            : { kind: 'error', message, drafts: -1 },
        ),
      onClosed: () =>
        setView({
          kind: 'error',
          message: sentRef.current
            ? 'The new window was closed before the merge finished. Nothing was removed here; check the new editor, or try again.'
            : 'The new window was closed before the drafts were sent. Nothing was changed.',
          drafts: -1,
        }),
    });
    sender.current = started;
    timer.current = window.setInterval(() => {
      if (started.checkClosed()) window.clearInterval(timer.current);
    }, 1000);
  };

  const exportFile = async () => {
    try {
      const { snapshot, unreadable } = await collectSnapshot(browserIO());
      setUnreadable(unreadable);
      downloadSnapshot(snapshot, exportName());
    } catch (error) {
      setView({ kind: 'error', message: errorMessage(error), drafts: -1 });
    }
  };

  const clear = async () => {
    if (view.kind !== 'moved' || !sent.current) return;
    try {
      setView({
        kind: 'cleared',
        removed: await clearMoved(sent.current, view.stored, browserIO()),
      });
    } catch (error) {
      setView({
        kind: 'error',
        message: `Could not remove the drafts: ${errorMessage(error)}`,
        drafts: -1,
      });
    }
  };

  const confirmedCount =
    view.kind === 'moved'
      ? Object.entries(view.stored).reduce(
          (sum, [bucket, hashes]) =>
            sum +
            [...new Set(hashes)].filter((hash) =>
              Object.hasOwn(sent.current?.buckets[bucket] ?? {}, hash),
            ).length,
          0,
        )
      : 0;

  return (
    <section className={styles.page} aria-labelledby="moved-title">
      <h1 id="moved-title">The editor has moved</h1>
      {view.kind === 'checking' && <p role="status">Checking for drafts in this browser…</p>}
      {view.kind === 'unreadable' && (
        <>
          <p role="status">
            There are no readable drafts in this browser. Nothing has been moved or removed.
          </p>
          <div className={styles.actions}>
            <a className={styles.primary} href={target}>
              Open new editor
            </a>
          </div>
        </>
      )}
      {view.kind === 'idle' && (
        <>
          <p>
            It now lives at <a href={target}>{newOrigin.replace('https://', '')}</a>. This browser
            holds{' '}
            {[
              view.drafts && count(view.drafts, 'unsaved draft'),
              view.items &&
                `${count(view.items, 'saved item')} (settings, review progress, and open conflicts)`,
            ]
              .filter(Boolean)
              .join(' and ')}
            , which{' '}
            {view.drafts + view.items === 1
              ? 'does not move on its own.'
              : 'do not move on their own.'}
          </p>
          <p className={styles.muted}>
            Moving makes a copy. Work already in the new editor is never replaced, and nothing is
            removed here unless you confirm it afterwards.
          </p>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={move}>
              {view.drafts ? 'Move my drafts' : 'Move my saved items'}
            </button>
            <button type="button" onClick={() => void exportFile()}>
              Export to file
            </button>
            <a href={target}>Open new editor</a>
          </div>
        </>
      )}
      {view.kind === 'waiting' && <p role="status">Waiting for the new editor window…</p>}
      {view.kind === 'sent' && <p role="status">Sent. Review and merge them in the new window.</p>}
      {view.kind === 'moved' && (
        <>
          <p role="status">
            {view.unplaced > 0
              ? `The move is finished. ${count(view.unplaced, 'item')} ${view.unplaced === 1 ? 'was' : 'were'} not merged and will stay here.`
              : sent.current && draftCount(sent.current) > 0
                ? 'The new editor now holds your drafts.'
                : 'The move is finished. Settings the new editor already had were kept.'}
          </p>
          {confirmedCount > 0 && (
            <p className={styles.muted}>
              Your drafts here are still in place. Remove them only once you have checked.
            </p>
          )}
          {view.confirming && (
            <p role="status">
              Remove {confirmedCount} moved draft{confirmedCount === 1 ? '' : 's'} from this
              browser? Only drafts you haven't edited will be removed. Edited and unreadable drafts
              are kept.
            </p>
          )}
          <div className={styles.actions}>
            {view.confirming ? (
              <>
                <button
                  type="button"
                  className={styles.primary}
                  onClick={() => setView({ ...view, confirming: false })}
                >
                  Keep them
                </button>
                <button type="button" className={styles.danger} onClick={() => void clear()}>
                  Yes, remove moved drafts
                </button>
              </>
            ) : (
              <>
                <a className={styles.primary} href={target}>
                  Open new editor
                </a>
                {confirmedCount > 0 && (
                  <button
                    type="button"
                    className={styles.danger}
                    onClick={() => setView({ ...view, confirming: true })}
                  >
                    Remove local copies…
                  </button>
                )}
              </>
            )}
          </div>
        </>
      )}
      {view.kind === 'cleared' && (
        <>
          <p role="status">
            Removed {view.removed} moved draft{view.removed === 1 ? '' : 's'} from this browser.
          </p>
          <div className={styles.actions}>
            <a href={target}>Open new editor</a>
          </div>
        </>
      )}
      {(view.kind === 'error' || view.kind === 'cancelled') && (
        <>
          <p
            role={view.kind === 'cancelled' ? 'status' : 'alert'}
            className={view.kind === 'error' ? styles.error : undefined}
          >
            {view.kind === 'cancelled'
              ? 'Move cancelled. Nothing was changed; your drafts are still here.'
              : view.message}
          </p>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={move}>
              Try again
            </button>
            <button type="button" onClick={() => void exportFile()}>
              Export to file
            </button>
            <a href={target}>Open new editor</a>
          </div>
        </>
      )}
      {unreadable.length > 0 && (
        <aside className={styles.buckets} aria-label="Unreadable drafts">
          <p>These could not be read and stay here untouched:</p>
          <ul>
            {unreadable.map((entry) => (
              <li key={`${entry.bucket} ${entry.key}`}>{unreadableName(entry)}</li>
            ))}
          </ul>
        </aside>
      )}
    </section>
  );
}
