import { useEffect, type ReactNode } from 'react';
import { useAuthStore } from '../../stores/auth';
import { apiUrl } from '../../services/api';
import { useCompendiumStore } from './store';
import { When } from '../../ui/When';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import styles from './CompendiumTab.module.scss';

export function CompendiumFreshness({ parityAction }: { parityAction?: ReactNode }) {
  const {
    data,
    error,
    loading,
    refreshing,
    refreshMessage,
    successfulCheckAt,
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
        {successfulCheckAt && (
          <p title="Time the successful refresh run was created.">
            Last successful check <When value={successfulCheckAt} nativeTitle={false} />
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
