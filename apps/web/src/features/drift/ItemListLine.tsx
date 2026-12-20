import { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../../services/api';
import { errorMessage } from '../../services/http';
import { itemListStatus, type ItemListStatus } from '../../services/itemListRefresh';
import { useAuthStore } from '../../stores/auth';
import { When } from '../../ui/When';
import styles from './Status.module.scss';

/** A run takes about a minute. */
const pollMs = 15_000;

function message({ state, reason }: ItemListStatus) {
  if (state === 'current') return 'up to date with Bungie';
  if (state === 'running') return 'refreshing now';
  if (state === 'bungie-unavailable') return 'Bungie is not answering, so nothing to compare with';
  if (state === 'failed') return `refresh failed, ${reason}`;
  return reason
    ? `refresh failed, ${reason}; it will be tried again`
    : 'Bungie has a new version; the refresh starts within the hour';
}

/** Maintainers: whether the generator's item list matches Bungie's live version. */
export function ItemListLine() {
  const maintainer = useAuthStore((state) => state.user?.role === 'maintainer');
  return maintainer && apiUrl ? <Line /> : null;
}

function Line() {
  const [status, setStatus] = useState<ItemListStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const check = useCallback(async (start: boolean) => {
    setBusy(true);
    try {
      setStatus(await itemListStatus(start));
      setError(null);
    } catch (cause) {
      setStatus(null);
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => void check(false), [check]);
  const running = status?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void check(false), pollMs);
    return () => clearInterval(timer);
  }, [running, check]);

  return (
    <div className={styles.itemList}>
      <p role="status">
        Item list:{' '}
        {error ? (
          <span className={styles.warning}>{error}</span>
        ) : !status ? (
          'checking...'
        ) : (
          <>
            <span className={status.reason ? styles.warning : undefined}>{message(status)}</span>
            {status.runUrl && (
              <>
                {' '}
                <a href={status.runUrl} target="_blank" rel="noreferrer">
                  See the run
                </a>
              </>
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
