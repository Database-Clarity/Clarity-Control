import { useEffect, type ReactNode } from 'react';
import { useAuthStore } from '../../stores/auth';
import { apiUrl } from '../../services/api';
import type { ImportFailure } from '../../services/compendium';
import { useCompendiumStore } from './store';
import { When } from '../../ui/When';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import { Popover } from '../../ui/Popover';
import styles from './CompendiumTab.module.scss';

function ImportFailureDetails({
  failure,
  lastGood,
}: {
  failure: ImportFailure;
  lastGood: string | null;
}) {
  return (
    <div className={styles.importDetails}>
      <p>
        The last import (<When value={failure.failedAt} />){' '}
        {!failure.refused
          ? `${failure.reason}.`
          : failure.tabs
            ? `refused the sheet. These tabs are gone, or lost over a fifth of their rows: ${failure.tabs}.`
            : 'refused the sheet: a tab is gone, or lost over a fifth of its rows.'}{' '}
        The published data stays as it was
        {lastGood && (
          <>
            {' '}
            at the last good import (<When value={lastGood} />)
          </>
        )}
        .
      </p>
      {failure.refused && (
        <p>
          If that was a mistake, put the rows back in the sheet. If it was on purpose, start the
          import on GitHub with &quot;allow_shrink&quot; on.
        </p>
      )}
      <p>
        The import is tried again every hour.{' '}
        <a href={failure.runUrl} target="_blank" rel="noreferrer">
          See the run
        </a>
      </p>
    </div>
  );
}

export function CompendiumFreshness({ parityAction }: { parityAction?: ReactNode }) {
  const {
    data,
    error,
    loading,
    refreshing,
    refreshMessage,
    successfulCheckAt,
    importFailure,
    load,
    loadCheckStatus,
    refresh,
  } = useCompendiumStore();
  const user = useAuthStore((state) => state.user);
  const canRefresh = !!apiUrl && (user?.role === 'editor' || user?.role === 'maintainer');
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (canRefresh) void loadCheckStatus();
  }, [canRefresh, loadCheckStatus]);
  return (
    <section className={styles.freshness} aria-label="Compendium freshness">
      <div className={styles.freshnessTimes}>
        {data && (
          <p>
            Content updated <When value={data.fetchedAt} />
          </p>
        )}
        {canRefresh && (
          <p className={styles.lastCheck}>
            {/* Holds the place before the answer and under a failure, so nothing moves. */}
            <span className={successfulCheckAt && !importFailure ? undefined : styles.placeholder}>
              Last successful check <When value={successfulCheckAt ?? data?.fetchedAt} />
            </span>
            {importFailure && (
              <span>
                <Popover
                  label="Compendium import"
                  trigger={importFailure.refused ? 'Sheet refused' : 'Import failing'}
                  className={styles.importFailure}
                  width={400}
                >
                  <ImportFailureDetails failure={importFailure} lastGood={successfulCheckAt} />
                </Popover>{' '}
                since <When value={successfulCheckAt ?? importFailure.failedAt} />
              </span>
            )}
          </p>
        )}
      </div>
      {error && <InlineAlert>{plainError(error)}</InlineAlert>}
      <div className={styles.freshnessActions}>
        {parityAction}
        <div className={styles.freshnessActions}>
          {canRefresh && (
            <button type="button" disabled={refreshing} onClick={() => void refresh()}>
              {refreshing ? 'Refreshing Compendium...' : 'Refresh Compendium'}
            </button>
          )}
          <button type="button" disabled={loading} onClick={() => void load(true)}>
            Reload published data
          </button>
        </div>
      </div>
      {refreshMessage && <p role="status">{refreshMessage}</p>}
    </section>
  );
}
