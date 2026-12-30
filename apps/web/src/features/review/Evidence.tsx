import type { ReactNode } from 'react';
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
  /** The cell, or null where this change has none; undefined where nobody ever sees one. */
  cell?: ReactNode;
  /** The text stands alone, without an older version to compare it with. */
  plain?: boolean;
  /** No saver line above the text. */
  global?: boolean;
}) {
  return (
    <div
      className={styles.evidence}
      data-cell={cell === undefined ? undefined : ''}
      data-plain={plain ? '' : undefined}
      data-global={global ? '' : undefined}
    >
      <div>{children}</div>
      {cell !== undefined && <div className={styles.cell}>{cell}</div>}
    </div>
  );
}
