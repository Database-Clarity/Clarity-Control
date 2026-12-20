import { useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { DriftEntry } from '@clarity/core';
import { apiUrl } from '../../services/api';
import { errorMessage } from '../../services/http';
import { reviewSaveChanges, useSaveState } from '../../services/save/state';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { canEditTooltipFields } from '../auth/permissions';
import { GroupDriftList } from './GroupDriftList';
import { ItemListLine } from './ItemListLine';
import { DriftChange } from './DriftChange';
import { driftedEntries, matchesDrift, reviewedChanges } from './review';
import { driftItem } from '../queue/rows';
import type { DriftRestore } from '../queue/sources';
import { returnedState, useRestoredScroll, WorkThroughBar } from '../queue/WorkThroughBar';
import bar from '../queue/WorkThroughBar.module.scss';
import styles from './Status.module.scss';
import { useLeftQueue } from '../queue/useQueue';

export function DriftPage() {
  useLeftQueue();
  const data = useDataStore((state) => state.data);
  const user = useAuthStore((state) => state.user);
  // Leave from a work-through queue brings the filter, selection, and scroll back.
  const returned = returnedState<DriftRestore>(useLocation().state);
  const [query, setQuery] = useState(returned?.query ?? '');
  const [selected, setSelected] = useState<ReadonlySet<number>>(
    () => new Set(returned?.selected ?? []),
  );
  const anchor = useRef<HTMLDivElement>(null);
  useRestoredScroll(anchor, returned?.scroll, Boolean(data));
  const locked = useSaveState((state) => state.locked);
  const [error, setError] = useState<string | null>(null);
  const result = useMemo(() => data && driftedEntries(data), [data]);
  const canReview = Boolean(apiUrl && canEditTooltipFields(user));
  if (!data || !result) return <div ref={anchor} />;
  const entries = result.entries.filter((entry) => matchesDrift(entry, query));
  const renamed = result.entries.filter((entry) => entry.renamed).length;

  const queueItems = entries.map(driftItem);
  function toggle(hash: number, on: boolean) {
    setSelected((old) => {
      const next = new Set(old);
      if (on) next.add(hash);
      else next.delete(hash);
      return next;
    });
  }

  function markReviewed(changes: DriftEntry[]) {
    setError(null);
    try {
      reviewSaveChanges(reviewedChanges(changes, new Date().toISOString()));
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  return (
    <article className={styles.page}>
      <header className={styles.head}>
        <h1>Bungie drift</h1>
        <p>
          {result.entries.length} changed in the game, {renamed} replaced or renamed.
        </p>
        <ItemListLine />
      </header>
      <GroupDriftList data={data} />
      <p className={styles.muted}>
        {result.missingSnapshots > 0 &&
          (result.missingSnapshots === 1
            ? '1 tooltip with English text has no stored game name or description yet, so changes to it are not listed. '
            : `${result.missingSnapshots} tooltips with English text have no stored game name or description yet, so changes to them are not listed. `)}
        An English save stores the current game name and description. This view uses saved tooltips,
        not local drafts.
      </p>
      {!canReview && (
        <p className={styles.muted}>
          Sign in as a maintainer, editor or trial editor to mark changes reviewed.
        </p>
      )}
      <div className={styles.filters} ref={anchor}>
        <label>
          Filter by name or hash
          <input value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
      </div>
      <WorkThroughBar
        source="drift"
        selected={queueItems.filter((item) => selected.has(item.hash))}
        shown={queueItems}
        restore={{ query, selected: [...selected] } satisfies Omit<DriftRestore, 'scroll'>}
        onClear={() => setSelected(new Set())}
        anchor={anchor}
      />
      {error && (
        <p role="alert">
          {error}{' '}
          <button type="button" onClick={() => void useDataStore.getState().load()}>
            Reload editor data
          </button>
        </p>
      )}
      {!entries.length && <p>No changes{query ? ' match this filter' : ''}.</p>}
      {entries.map(({ hash, name, changes }) => (
        <section key={hash} className={styles.card}>
          <h2 className={styles.cardTitle}>
            <label className={bar.select}>
              <input
                type="checkbox"
                checked={selected.has(hash)}
                aria-label={`Select ${name}`}
                onChange={(event) => toggle(hash, event.target.checked)}
              />
            </label>
            <Link to={`/t/${hash}`}>{name}</Link> <small>({hash})</small>
          </h2>
          <DriftChange changes={changes} data={data} />
          <button
            type="button"
            disabled={!canReview || locked}
            onClick={() => markReviewed(changes)}
          >
            Mark reviewed
          </button>
        </section>
      ))}
    </article>
  );
}
