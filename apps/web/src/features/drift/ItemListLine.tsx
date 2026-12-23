import { useCallback, useEffect, useRef, useState } from 'react';
import { apiUrl } from '../../services/api';
import { errorMessage } from '../../services/http';
import { itemListStatus, type ItemListStatus } from '../../services/itemListRefresh';
import { useAuthStore } from '../../stores/auth';
import { When } from '../../ui/When';
import styles from './Status.module.scss';

/** A run takes about a minute. */
const pollMs = 15_000;

const messages = {
  current: 'up to date with Bungie',
  running: 'refreshing now',
  waiting: 'new Bungie version, refresh starts within the hour',
  'bungie-unavailable': 'Bungie is not answering',
};

/** Maintainers: whether the generator's item list matches Bungie's live version. */
export function ItemListLine() {
  const maintainer = useAuthStore((state) => state.user?.role === 'maintainer');
  return maintainer && apiUrl ? <Line /> : null;
}

function Line() {
  const [status, setStatus] = useState<ItemListStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const latest = useRef(0);
  const check = useCallback(async (start: boolean) => {
    const request = ++latest.current;
    setBusy(true);
    const [next, failure] = await itemListStatus(start).then(
      (value) => [value, null] as const,
      (cause: unknown) => [null, errorMessage(cause)] as const,
    );
    // A later question has its own answer.
    if (request !== latest.current) return;
    setStatus(next);
    setError(failure);
    setBusy(false);
  }, []);
  useEffect(() => void check(false), [check]);
  const running = status?.state === 'running';
  // Each answer sets up the next question, so two are never under way.
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => void check(false), pollMs);
    return () => clearTimeout(timer);
  }, [status, running, check]);

  return (
    <div className={styles.itemList}>
      <p role="status">
        Item list:{' '}
        {error ? (
          <span className={styles.warning}>{error}</span>
        ) : !status ? (
          'checking...'
        ) : status.state === 'failed' ? (
          <>
            <span className={styles.warning}>refresh failed, {status.reason}</span>. Next try{' '}
            <When value={status.retryAt} nowrap />.{' '}
            <a href={status.runUrl ?? undefined} target="_blank" rel="noreferrer">
              See the run
            </a>
          </>
        ) : (
          <>
            {status.state === 'waiting' && status.retryAt ? (
              <>
                new Bungie version, next refresh <When value={status.retryAt} nowrap />
              </>
            ) : (
              messages[status.state]
            )}
            , checked <When value={status.checkedAt} nowrap />
          </>
        )}
      </p>
      <button type="button" disabled={busy || running} onClick={() => void check(true)}>
        Refresh now
      </button>
    </div>
  );
}
