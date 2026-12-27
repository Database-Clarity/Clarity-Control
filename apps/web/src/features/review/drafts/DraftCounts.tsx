import type { DraftRow, DraftState } from './model';
import styles from './Drafts.module.scss';

const count = new Intl.NumberFormat('en');

export const acceptedCount = (
  rows: readonly DraftRow[],
  stateOf: (row: DraftRow) => DraftState,
): number => rows.filter((row) => stateOf(row) === 'accepted').length;

/** "1,117 drafts waiting · 61 accepted": the page's head line and the phone sheet's title line. */
export function DraftCounts({ total, accepted }: { total: number; accepted: number }) {
  const waiting = total - accepted;
  return (
    <>
      <span className={styles.segment}>
        <b>{count.format(waiting)}</b> {waiting === 1 ? 'draft' : 'drafts'} waiting
      </span>
      {accepted > 0 && (
        <>
          {' '}
          <span className={styles.segment}>
            · <b>{count.format(accepted)}</b> accepted
          </span>
        </>
      )}
    </>
  );
}
