import { useEffect, type ReactNode } from 'react';
import type { Tooltip } from '@clarity/core';
import { isPendingLink } from '../../../services/pendingCopy';
import type { DateSettings } from '../../../services/format/date';
import { useSyncedSettings } from '../../../stores/settings';
import { formatArchiveDate } from '../../archive/archiveFormat';
import { associationKindLabels } from '../../associations/associations';
import { CopiesPending } from '../../compendium/CopiesPending';
import { categoryLabel } from '../../compendium/itemClassification';
import { SourceRef } from '../../compendium/SourceRef';
import { linkLocation } from '../../compendium/sourceLocation';
import { useCompendiumStore } from '../../compendium/store';
import { useNames } from './names';
import styles from './Batches.module.scss';

/** A field besides text and the Compendium link, in words. */
function inWords(
  field: string,
  tooltip: Tooltip | null,
  names: (hash: number) => string,
  dates: DateSettings,
): string {
  if (field === 'associated')
    return (
      tooltip?.associated
        .map(({ hash, kind }) => `${names(hash)} (${associationKindLabels.en[kind]})`)
        .join(', ') || 'None'
    );
  if (field === 'custom' && tooltip?.custom)
    return `${tooltip.custom.name} (${categoryLabel(tooltip.custom.categoryId) ?? 'unknown category'})`;
  if (field === 'bungieSnapshot' && tooltip?.bungieSnapshot)
    return [tooltip.bungieSnapshot.name, tooltip.bungieSnapshot.description]
      .filter(Boolean)
      .join('\n');
  if (field === 'archive' && tooltip?.archive) {
    const { lastSeen, removedAt, successor, note } = tooltip.archive;
    return [
      `Archived as ${lastSeen.name}, removed ${formatArchiveDate(removedAt, dates)}`,
      successor === undefined ? '' : `Replaced by ${names(successor)}`,
      note,
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (field === 'legacy' && tooltip?.legacy)
    return `Kept from the old editor${tooltip.legacy.uploadedBy ? `, last uploaded by ${tooltip.legacy.uploadedBy}` : ''}`;
  return (tooltip as Record<string, unknown> | null)?.[field] === undefined ? 'None' : 'Set';
}

/** Where a Compendium link points (tab, section, range, and row) and the text it copied. */
function LinkValue({ link }: { link: Tooltip['compendium'] }) {
  const source = useCompendiumStore((state) => state.data);
  if (!link) return 'No Compendium link';
  return (
    <>
      <SourceRef location={linkLocation(link, source)} /> · row {link.rowKey}
      {'\n'}
      {link.snapshot.plain || 'No text in these cells'}
    </>
  );
}

function CompendiumValues({ mine, theirs }: { mine: Tooltip | null; theirs: Tooltip | null }) {
  // The tab's name is only in the Compendium itself.
  useEffect(() => void useCompendiumStore.getState().load(), []);
  const [a, b] = [mine?.compendium, theirs?.compendium];
  if (isPendingLink(a) || isPendingLink(b)) return <CopiesPending />;
  return (
    <>
      <Sides mine={<LinkValue link={a} />} theirs={<LinkValue link={b} />} />
      {a &&
        b &&
        a.gid === b.gid &&
        a.section === b.section &&
        a.rowKey === b.rowKey &&
        a.snapshot.plain === b.snapshot.plain && (
          <p className={styles.line}>
            The words are the same. Only their formatting or the chosen cells differ.
          </p>
        )}
    </>
  );
}

/** Both values in the conflict block's look: the batch's first, then current's. */
function Sides({ mine, theirs }: { mine: ReactNode; theirs: ReactNode }) {
  return (
    <div className={styles.block} data-values>
      <span className={styles.blockMarker}>Batch (mine)</span>
      <span className={styles.mine}>{mine}</span>
      <span className={styles.blockMarker}>Current (theirs)</span>
      <span className={styles.theirs}>{theirs}</span>
    </div>
  );
}

/** What each side holds for a field that is not language text, never as raw data. */
export function PlainValues({
  field,
  mine,
  theirs,
}: {
  field: string;
  mine: Tooltip | null;
  theirs: Tooltip | null;
}) {
  const names = useNames();
  const dates = useSyncedSettings();
  if (field === 'compendium') return <CompendiumValues mine={mine} theirs={theirs} />;
  return (
    <Sides
      mine={inWords(field, mine, names, dates)}
      theirs={inWords(field, theirs, names, dates)}
    />
  );
}
