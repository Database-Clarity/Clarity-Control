import type { ReactNode } from 'react';
import styles from './CountList.module.scss';

/** One choice: its name, an optional small bar, and its numbers (zero dimmed). */
export interface CountRow {
  id: string;
  label: string;
  /** An undefined count is an empty cell (the column does not apply). */
  counts: readonly (number | undefined)[];
  bar?: ReactNode;
  /** The row's accessible name and hover text, when the numbers need words ("6 outdated"). */
  title?: string;
}

/** A group of rows under a caption line: its name and one caption per number column. */
export interface CountSection {
  title?: string;
  captions?: readonly string[];
  rows: readonly CountRow[];
}

const format = new Intl.NumberFormat('en');

/**
 * A filter list with number columns (Management → Team, Translations): one row is chosen at a
 * time and filters the list beside it; the numbers make it the overview as well. Rows are
 * buttons with aria-pressed, in sections with right-aligned caption lines. `bar` reserves a
 * column for a small progress bar beside the numbers.
 */
export function CountList({
  label,
  sections,
  value,
  onChange,
  columns,
  bar = false,
  className,
}: {
  label: string;
  sections: readonly CountSection[];
  value: string | null;
  onChange(id: string): void;
  /** How many number columns every row has. */
  columns: number;
  bar?: boolean;
  className?: string;
}) {
  const template = `minmax(0, 1fr)${bar ? ' var(--count-bar)' : ''}${' var(--count-col, 4rem)'.repeat(columns)}`;
  return (
    <div
      className={className ? `${styles.list} ${className}` : styles.list}
      role="group"
      aria-label={label}
      style={{ ['--count-columns' as string]: template }}
    >
      {sections.map((section, index) => (
        <div key={section.title ?? index} className={styles.section}>
          {(section.title || section.captions) && (
            <div className={styles.caption} aria-hidden="true">
              <span>{section.title}</span>
              {bar && <span />}
              {Array.from({ length: columns }, (_, column) => (
                <span key={column}>{section.captions?.[column]}</span>
              ))}
            </div>
          )}
          {section.rows.map((row) => (
            <button
              key={row.id}
              type="button"
              className={styles.row}
              aria-pressed={row.id === value}
              aria-label={row.title}
              title={row.title}
              onClick={() => onChange(row.id)}
            >
              <span className={styles.name}>{row.label}</span>
              {bar && <span className={styles.bar}>{row.bar}</span>}
              {Array.from({ length: columns }, (_, column) => {
                const count = row.counts[column];
                return (
                  <span key={column} data-zero={count === 0 ? '' : undefined}>
                    {count === undefined ? '' : format.format(count)}
                  </span>
                );
              })}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * The small progress bar: translated, then outdated, on a track (missing). Decorative: the
 * numbers beside it are always printed, and the row's name carries them in words.
 */
export function ProgressBar({
  translated,
  outdated,
  missing,
  className,
}: {
  translated: number;
  outdated: number;
  missing: number;
  className?: string;
}) {
  const total = translated + outdated + missing;
  const share = (value: number) => (total ? `${(value / total) * 100}%` : '0%');
  return (
    <span
      className={className ? `${styles.progress} ${className}` : styles.progress}
      aria-hidden="true"
    >
      <span data-part="translated" style={{ width: share(translated) }} />
      <span data-part="outdated" style={{ width: share(outdated) }} />
    </span>
  );
}
