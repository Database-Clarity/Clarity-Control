import { useState } from 'react';
import { apiUrl } from '../../services/api';
import { errorMessage } from '../../services/http';
import { reviewSaveChanges, useSaveState } from '../../services/save/state';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { canEditTooltipFields } from '../auth/permissions';
import { DriftChange } from '../drift/DriftChange';
import { reviewedChanges } from '../drift/review';
import type { QueueItem } from './model';
import { entryDrift } from './sources';
import styles from './QueueControl.module.scss';

/**
 * Bungie drift's finishing action in the editor: the in-game name and description's
 * change since the saved snapshot, and Mark reviewed (the same save the Drift list makes: only
 * the snapshot).
 */
export default function DriftPanel({ item }: { item: QueueItem }) {
  const data = useDataStore((state) => state.data);
  const user = useAuthStore((state) => state.user);
  const locked = useSaveState((state) => state.locked);
  const [error, setError] = useState('');
  if (!data) return null;
  if (!data.bundle.tooltips[item.hash] || !data.items[item.hash])
    return <p className={styles.panelNote}>This tooltip is no longer in the manifest.</p>;
  const changes = entryDrift(item.hash, data);
  if (!changes.length)
    return (
      <p className={styles.panelNote}>
        Reviewed: the saved snapshot matches the in-game name and description.
      </p>
    );
  const canReview = Boolean(apiUrl && canEditTooltipFields(user));
  return (
    <div className={styles.panel}>
      <div className={styles.diff}>
        <DriftChange changes={changes} data={data} />
      </div>
      {error && <p role="alert">{error}</p>}
      <div className={styles.panelActions}>
        <button
          type="button"
          disabled={!canReview || locked}
          title={
            canReview
              ? 'Save the new in-game name and description as the reviewed snapshot (no text changes)'
              : 'Sign in as a maintainer, editor or trial editor to mark changes reviewed'
          }
          onClick={() => {
            setError('');
            try {
              reviewSaveChanges(reviewedChanges(changes, new Date().toISOString()));
            } catch (cause) {
              setError(errorMessage(cause));
            }
          }}
        >
          Mark reviewed
        </button>
        <span className={styles.panelNote}>Uses the saved tooltip, not this draft.</span>
      </div>
    </div>
  );
}
