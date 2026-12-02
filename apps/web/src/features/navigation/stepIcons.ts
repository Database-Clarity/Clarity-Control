import type { EditorData } from '../../stores/data';
import { weaponOwners } from '../preview/weaponOwners';
import { canonicalHash, itemFor, type GroupedSection } from './catalog';
import { finderIconUrl } from './FinderIcon';
import { exoticArmourRowIcon, groupIcon, previewPieceIcon } from './groupIcons';
import type { Entry } from './stepping';

// Keep a small window of images alive so a rapid reversal can reuse the decoded icons.
const recentIcons = new Map<string, HTMLImageElement>();
const maxIcons = 64;

function warmIcon(icon: string | undefined) {
  const url = finderIconUrl(icon);
  if (!url || recentIcons.has(url)) return;

  const image = new Image();
  image.fetchPriority = 'low';
  image.src = url;
  void image.decode?.().catch(() => undefined);
  recentIcons.set(url, image);
  if (recentIcons.size > maxIcons) recentIcons.delete(recentIcons.keys().next().value!);
}

export function warmStepIcons(
  data: EditorData,
  entries: readonly Entry[],
  index: number,
  grouped: GroupedSection | undefined,
  group: string,
) {
  const warmEntry = (entry: Entry | undefined) => {
    if (!entry) return;
    const item = itemFor(entry.hash, data);
    if (item) warmIcon(exoticArmourRowIcon(item) ?? item.icon);
    const previewItem = itemFor(canonicalHash(entry.hash, data), data);
    if (previewItem) {
      warmIcon(previewItem.icon);
      warmIcon(previewPieceIcon(previewItem));
      weaponOwners(previewItem)?.forEach((owner) => warmIcon(owner.icon));
    }
  };

  // Four entries give icons a head start even when wheel notches come a frame or two apart.
  for (let distance = 1; distance <= 4; distance += 1) {
    warmEntry(entries[index + distance]);
    warmEntry(entries[index - distance]);
  }

  const groupIndex = grouped?.groupIndex.get(group);
  if (!grouped || groupIndex === undefined) return;
  for (const neighbor of [grouped.groups[groupIndex + 1], grouped.groups[groupIndex - 1]]) {
    if (!neighbor) continue;
    warmIcon(groupIcon(grouped, neighbor.id));
    warmEntry(neighbor.entries[0]);
  }
}
