import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { DriftEntry } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { WordDiff } from '../../ui/diff';
import { When } from '../../ui/When';
import { DiffCaption } from '../history/DiffView';
import { canonicalHash } from '../navigation/catalog';
import { GroupJoinControl } from './GroupJoinControl';
import { sameNameEntry } from './review';
import styles from './Status.module.scss';

/** The first of the changes that read the same: an enhanced version usually repeats its base. */
const distinct = (changes: DriftEntry[], key: (change: DriftEntry) => string) =>
  changes.filter((change, at) => changes.findIndex((other) => key(other) === key(change)) === at);

/** What Bungie changed in one entry: a new name first, then the description. */
export function DriftChange({ changes, data }: { changes: DriftEntry[]; data: EditorData }) {
  const renames = distinct(
    changes.filter(({ renamed }) => renamed),
    ({ tooltip, name }) => JSON.stringify([tooltip.bungieSnapshot?.name, name]),
  );
  const rewrites = distinct(
    changes.filter(({ rewritten }) => rewritten),
    ({ tooltip, description }) =>
      JSON.stringify([tooltip.bungieSnapshot?.description, description]),
  );
  const renamed = renames[0]?.tooltip.hash;
  const twin = useMemo(
    () => (renamed === undefined ? undefined : sameNameEntry(renamed, data)),
    [renamed, data],
  );
  // The entry itself has the new name, and the other one has a text to share.
  const own = renames.find(({ tooltip }) => tooltip.hash === canonicalHash(tooltip.hash, data));
  const joinable = own && twin !== undefined && !!data.bundle.tooltips[twin]?.text.en?.text.trim();
  const isEnhanced = (hash: number) => hash !== canonicalHash(hash, data);
  return (
    <>
      {renames.map(({ tooltip, name }) => (
        <p key={tooltip.hash}>
          Replaced or renamed? {tooltip.bungieSnapshot?.name} → <strong>{name}</strong>{' '}
          <span className={styles.muted}>
            ({isEnhanced(tooltip.hash) && 'Enhanced, '}stored{' '}
            <When value={tooltip.bungieSnapshot?.snapshotAt} fallback="none" />)
          </span>
        </p>
      ))}
      {twin !== undefined && (
        <div className={styles.withAction}>
          <span>
            Another entry already has this name:{' '}
            <Link to={`/t/${twin}`}>{data.items[twin]?.name ?? twin}</Link> ({twin})
          </span>
          {joinable && (
            <GroupJoinControl
              member={own.tooltip.hash}
              canonical={twin}
              oldName={own.tooltip.bungieSnapshot?.name ?? own.name}
              data={data}
            />
          )}
        </div>
      )}
      {rewrites.map(({ tooltip, description }) => (
        <div key={tooltip.hash} className={styles.change}>
          <DiffCaption
            beforeLabel={
              <>
                Snapshot <When value={tooltip.bungieSnapshot?.snapshotAt} fallback="none" />
              </>
            }
            afterLabel="Bungie now"
            tag={isEnhanced(tooltip.hash) ? 'Enhanced' : undefined}
            toggle={false}
          />
          <WordDiff before={tooltip.bungieSnapshot?.description ?? ''} after={description} />
        </div>
      ))}
    </>
  );
}
