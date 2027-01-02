import type { ReactNode } from 'react';
import { sameCell, type CompendiumCell, type Tooltip } from '@clarity/core';
import { isPendingLink } from '../../services/pendingCopy';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { CompendiumDiff } from '../compendium/CompendiumDiff';
import { CopiesPending } from '../compendium/CopiesPending';
import { RichCell } from '../compendium/RichCell';
import { SheetCell } from '../compendium/sheetSurface';
import { CompendiumSources, sameSource } from '../history/TooltipDiff';
import styles from './Review.module.scss';

/**
 * The Compendium cell an edit answers: what it said before and what it says now. Without an older
 * copy it shows as it is, never as newly added. An unchanged cell is open beside the text, and
 * closed behind one line below it (Evidence.tsx).
 */
export function CompendiumCause({
  before,
  after,
  source,
  beforeName = 'the published version',
}: {
  /** The older copy of the cell; undefined when none is stored. */
  before: CompendiumCell | undefined;
  after: CompendiumCell;
  /** Where the cell is in the sheet. */
  source?: ReactNode;
  /** What holds the older copy, as in "the same as in the published version". */
  beforeName?: string;
}) {
  const cell = (
    <SheetCell background={after.background}>
      <RichCell cell={after} />
    </SheetCell>
  );
  if (before && sameCell(before, after)) {
    const same = `The Compendium cell is the same as in ${beforeName}`;
    return (
      <>
        <details className={`${styles.updates} ${styles.below}`}>
          <summary>{same}</summary>
          {source}
          {cell}
        </details>
        <section aria-label="Compendium cell" className={styles.beside}>
          <p className={styles.muted}>{same}</p>
          {source}
          {cell}
        </section>
      </>
    );
  }
  return (
    <section aria-label="Compendium cell">
      <h4>{before ? 'Compendium change this edit follows' : 'Compendium cell of this edit'}</h4>
      {source}
      {before ? (
        <CompendiumDiff before={before} after={after} />
      ) : (
        <>
          <p className={styles.note}>No older copy of this cell is stored to compare with.</p>
          {cell}
        </>
      )}
    </section>
  );
}

/** The cell copies two versions of a tooltip hold. Nothing without a link, or for translators. */
export function TooltipCompendiumCause({
  before,
  current,
  beforeName,
}: {
  before: Tooltip | null | undefined;
  current: Tooltip;
  beforeName?: string;
}) {
  // The copies arrive inside the same tooltip objects, so this must render again by itself.
  const copiesReady = useDataStore((state) => state.copies === 'ready');
  const allowed = useAuthStore((state) => !state.loading && state.user?.role !== 'translator');
  const from = before?.compendium,
    to = current.compendium;
  if (!allowed || !to) return null;
  if (!copiesReady && (isPendingLink(from) || isPendingLink(to))) return <CopiesPending />;
  const source = <CompendiumSources before={from} after={to} />;
  // A moved link is a change of its own: it never hides behind an unchanged cell.
  const moved = !!from && !sameSource(from, to) && sameCell(from.snapshot, to.snapshot);
  return (
    <>
      {moved && source}
      <CompendiumCause
        key={current.hash}
        before={from?.snapshot}
        after={to.snapshot}
        source={!moved && source}
        beforeName={beforeName}
      />
    </>
  );
}
