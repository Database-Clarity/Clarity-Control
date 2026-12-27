import type { ReactNode } from 'react';
import { sameCell, type CompendiumCell, type Tooltip } from '@clarity/core';
import {
  SkeletonLine,
  SkeletonRegion,
  skeletonLineWidths,
  skeletonTextShape,
  type SkeletonTextShape,
} from '../../ui/Skeleton';
import { isPendingLink } from '../../services/pendingCopy';
import { When } from '../../ui/When';
import { CellScale, type CompendiumDiffMode } from './CompendiumDiff';
import styles from './Compendium.module.scss';

const shapes = new WeakMap<CompendiumCell, SkeletonTextShape>();
const entries = new Map<
  number,
  { revision?: string; before?: SkeletonTextShape; after: SkeletonTextShape; differs: boolean }
>();
function shapeFor(cell: CompendiumCell) {
  let shape = shapes.get(cell);
  if (!shape) {
    let characters = 0,
      bold = 0;
    for (const run of cell.runs) {
      characters += run.text.length;
      if (run.bold) bold += run.text.length;
    }
    shape = skeletonTextShape(cell.plain, characters ? bold / characters : 0);
    shapes.set(cell, shape);
  }
  return shape;
}

/** Retain counts, not rendered text or geometry, for entries already painted. */
export function rememberPaneSkeleton(
  hash: number,
  revision: string | undefined,
  before: CompendiumCell | undefined,
  after: CompendiumCell | undefined,
) {
  if (!after) return;
  if (entries.size >= 64) entries.delete(entries.keys().next().value!);
  entries.set(hash, {
    revision,
    before: before && shapeFor(before),
    after: shapeFor(after),
    differs: !!before && !sameCell(before, after),
  });
}

function Cell({
  shape,
  textWidth,
  scale,
}: {
  shape?: SkeletonTextShape;
  textWidth: number;
  scale: number;
}) {
  const lines = shape ? skeletonLineWidths(shape, textWidth) : [92, 78, 85, 60, 0, 92, 78, 55];
  return (
    <CellScale scale={scale}>
      <SkeletonRegion className={styles.skeletonCell}>
        {lines.map((width, index) => (
          <SkeletonLine key={index} width={width} />
        ))}
      </SkeletonRegion>
    </CellScale>
  );
}

export function CompendiumPaneSkeleton({
  base,
  link,
  draft,
  before: incomingBefore,
  after,
  expectComparison = false,
  sourceFetchedAt,
  width,
  scale,
  remPx,
  mode,
  phone,
  canEdit,
  canReview,
  roomy,
  diffControl,
}: {
  base: Tooltip;
  link: Tooltip['compendium'];
  draft: boolean;
  /** The incoming comparison's earlier cell, when the pane already knows it. */
  before?: CompendiumCell;
  after?: CompendiumCell;
  /** The entry has approval evidence, so its loaded pane will most likely compare. */
  expectComparison?: boolean;
  sourceFetchedAt?: string;
  width?: number;
  scale: number;
  remPx: number;
  mode: CompendiumDiffMode;
  phone: boolean;
  canEdit: boolean;
  canReview: boolean;
  roomy: boolean;
  diffControl: ReactNode;
}) {
  const cached = entries.get(base.hash);
  const previous = cached?.revision === sourceFetchedAt ? cached : undefined;
  const snapshot = link && !isPendingLink(link) ? shapeFor(link.snapshot) : undefined;
  const current = after ? shapeFor(after) : (previous?.after ?? snapshot);
  const before =
    snapshot ?? (incomingBefore ? shapeFor(incomingBefore) : previous?.before) ?? undefined;
  // The loaded pane reserves the view switch (narrow panes) for every comparison, and the
  // legend only when the cells differ.
  const comparison = !!before || expectComparison;
  const differs =
    incomingBefore && after ? !sameCell(incomingBefore, after) : (previous?.differs ?? false);
  const twoColumns = comparison && mode === 'before-after';
  const bodyWidth = width && width > 0 ? width : 384;
  const columnWidth = twoColumns && !phone ? (bodyWidth - remPx) / 2 : bodyWidth;
  // Shape widths use 10pt source units; pane and column geometry stay unscaled.
  const textWidth = Math.max(32, (columnWidth - 2 * 0.8 * remPx * (scale / 100)) / (scale / 100));
  // The loaded pane puts this line first for a link and last (under the actions) otherwise.
  const meta = (
    <p key="meta" className={styles.meta}>
      {link && (
        <>
          <span data-entry-text>
            {draft && !base.compendium ? 'Draft snapshot' : 'Snapshot'}{' '}
            <When value={link.snapshotAt} />
          </span>{' '}
        </>
      )}
      {sourceFetchedAt && (
        <span>
          Content updated <When value={sourceFetchedAt} />
        </span>
      )}
    </p>
  );
  return (
    <div className={styles.zoom} data-scale={scale} data-pane-skeleton="true">
      {link && meta}
      {!link && (
        <SkeletonRegion key="match" className={styles.skeletonStatus}>
          <SkeletonLine width={40} />
        </SkeletonRegion>
      )}
      <SkeletonRegion key="status" className={styles.skeletonStatus}>
        <SkeletonLine width={58} />
        {/* The sheet source link sits on its own line under the notice. Reserved before the
            match is known too: a matched entry (the common case) shows it, and an entry with no
            row loses the whole sheet cell anyway. */}
        <SkeletonLine width={46} />
      </SkeletonRegion>
      {comparison && !roomy && <div className={styles.diffModes}>{diffControl}</div>}
      {comparison && differs && mode === 'changes' && (
        <SkeletonRegion key="legend" className={styles.key}>
          <SkeletonLine width={85} />
        </SkeletonRegion>
      )}
      {twoColumns ? (
        <div key="comparison" className={styles.comparison}>
          <section>
            <h4>Snapshot</h4>
            <Cell scale={scale} shape={before ?? current} textWidth={textWidth} />
          </section>
          <section>
            <h4>Current</h4>
            <Cell scale={scale} shape={current} textWidth={textWidth} />
          </section>
        </div>
      ) : (
        <Cell scale={scale} key="cell" shape={current} textWidth={textWidth} />
      )}
      {link && canReview && (
        <div className={styles.actions}>
          <button type="button" disabled>
            Mark as reviewed
          </button>
        </div>
      )}
      {!link && after && canEdit && (
        <div className={styles.actions}>
          <button type="button" disabled>
            Accept match (local draft)
          </button>
        </div>
      )}
      {link && canEdit && (
        <div className={styles.actions}>
          {draft && (
            <button type="button" disabled>
              Review &amp; save draft
            </button>
          )}
          <button type="button" disabled>
            Unlink (local draft)
          </button>
        </div>
      )}
      {!link && meta}
    </div>
  );
}
