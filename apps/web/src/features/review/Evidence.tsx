import type { ReactNode } from 'react';
import { useAuthStore } from '../../stores/auth';
import styles from './Review.module.scss';

/**
 * What an open change is judged by: its text comparison, and the Compendium cell behind it. In a
 * wide pane the cell stands beside the text (Review.module.scss), in a narrow one below it.
 */
export function Evidence({
  children,
  cell,
  plain,
  global,
}: {
  children: ReactNode;
  /** Where this change has none, its place stays empty; a translator never sees one. */
  cell?: ReactNode;
  /** The text stands alone, without an older version to compare it with. */
  plain?: boolean;
  /** No saver line above the text. */
  global?: boolean;
}) {
  const cells = useAuthStore((state) => state.user?.role !== 'translator');
  return (
    <div
      className={styles.evidence}
      data-cell={cells ? '' : undefined}
      data-plain={plain ? '' : undefined}
      data-global={global ? '' : undefined}
    >
      <div>{children}</div>
      {cells && <div className={styles.cell}>{cell}</div>}
    </div>
  );
}
