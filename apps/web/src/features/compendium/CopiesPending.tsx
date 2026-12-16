import type { ReactNode } from 'react';
import { retryCopies, useDataStore } from '../../stores/data';

/** Stands where saved Compendium copies would show while they load, or after that failed. */
export function CopiesPending() {
  const failed = useDataStore((state) => state.copies === 'failed');
  return failed ? (
    <p role="alert">
      The saved Compendium copies did not load.{' '}
      <button type="button" onClick={retryCopies}>
        Retry
      </button>
    </p>
  ) : (
    <p role="status">Loading the saved Compendium copies…</p>
  );
}

/** For a page that compares whole saved tooltips. */
export function WithCopies({ children }: { children: ReactNode }) {
  const ready = useDataStore((state) => state.copies === 'ready');
  return ready ? children : <CopiesPending />;
}
