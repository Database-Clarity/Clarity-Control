import { useEffect } from 'react';
import { useAuthStore } from '../../stores/auth';
import { apiUrl } from '../../services/api';
import { useCompendiumStore } from './store';
import { When } from '../../ui/When';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';

export function CompendiumFreshness() {
  const {
    data,
    error,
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
    <section aria-label="Compendium freshness">
      {data && (
        <p>
          Content updated <When value={data.fetchedAt} />
        </p>
      )}
      {successfulCheckAt && (
        <p>
          Last successful check queued <When value={successfulCheckAt} />
        </p>
      )}
      {error && <InlineAlert>{plainError(error)}</InlineAlert>}
      {canRefresh && (
        <button type="button" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? 'Refreshing Compendium...' : 'Refresh Compendium'}
        </button>
      )}
      {refreshMessage && <p role="status">{refreshMessage}</p>}
    </section>
  );
}
