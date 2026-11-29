import { memo, useMemo } from 'react';
import type { Item } from '../../services/generator';
import { useDataStore } from '../../stores/data';
import { Popover } from '../../ui/Popover';
import { currentArtifactOwners } from '../compendium/artifactIdentity';
import { useCompendiumStore } from '../compendium/store';
import menuStyles from '../navigation/WorkspaceTabs.module.scss';
import { manifestUrl } from '../tooltip/GroupedPerks';
import { TitleAnchor } from './MarkupRenderer';
import styles from './TooltipPreview.module.scss';

function entryManifestUrl(item: Item) {
  switch (item.definitionType) {
    case 'DestinyTraitDefinition':
      return manifestUrl('Keyword', item.hash);
    case 'DestinySandboxPerkDefinition':
      return manifestUrl('Sandbox perk', item.hash);
    case 'DestinyInventoryItemDefinition':
    case undefined:
      return manifestUrl('Item', item.hash);
  }
}

export const PreviewManifest = memo(function PreviewManifest({
  hash,
  ownerHash,
  label,
}: {
  hash: number;
  ownerHash?: number;
  label?: string;
}) {
  const item = useDataStore((state) => state.data?.items[hash]);
  const ownerItem = useDataStore((state) =>
    ownerHash === undefined ? undefined : state.data?.items[ownerHash],
  );
  const catalog = useDataStore((state) =>
    ownerItem?.owners?.length || ownerItem?.itemHash !== undefined ? state.data?.items : undefined,
  );
  const source = useCompendiumStore((state) =>
    ownerItem?.categoryId === 'armor-mod-seasonal' ? state.data : null,
  );
  const owners = useMemo(() => {
    if (!ownerItem) return [];
    const ids = new Set(ownerItem.owners);
    if (ownerItem.itemHash !== undefined) ids.add(ownerItem.itemHash);
    const names = new Map(
      [...ids].map((id) => [
        id,
        ownerItem.ownerNames?.[id] ||
          (ownerItem.itemHash === id ? ownerItem.itemName : undefined) ||
          catalog?.[id]?.name,
      ]),
    );
    if (source) {
      for (const [id, name] of currentArtifactOwners(ownerItem.hash, source)) names.set(id, name);
    }
    return [...names].filter(([id]) => id > 0 && id !== hash);
  }, [hash, ownerItem, catalog, source]);
  const entryUrl = item && entryManifestUrl(item);
  if (label && owners.length) {
    return (
      <Popover
        key={hash}
        label="Manifest links"
        trigger={label}
        triggerLabel={`${label} — show manifest links`}
        triggerTitle={label}
        className={styles.manifestTrigger}
        width={288}
        flush
      >
        {entryUrl && item && (
          <a className={menuStyles.item} href={entryUrl} target="_blank" rel="noreferrer">
            {item.name} · {hash}
          </a>
        )}
        {owners.map(([id, name]) => (
          <a
            key={id}
            className={menuStyles.item}
            href={manifestUrl('Item', id)}
            target="_blank"
            rel="noreferrer"
          >
            {name || 'Owning item'} · {id}
          </a>
        ))}
      </Popover>
    );
  }
  if (entryUrl && item) {
    return (
      <a
        className={label ? styles.manifestLabel : undefined}
        href={entryUrl}
        target="_blank"
        rel="noreferrer"
        aria-label={label ? `${label} — open ${hash} on Manifest` : `Manifest for ${item.name}`}
        title={label ?? `Open ${item.name} (${hash}) on manifest.d2clarity.com`}
      >
        {label ?? 'Manifest'}
      </a>
    );
  }
  return label ? (
    <TitleAnchor part={{ text: label, title: [{ linesContent: [{ text: label }] }] }} />
  ) : null;
});
