import type { EditorData } from '../../stores/data';
import { weaponOwners } from '../preview/weaponOwners';
import { canonicalHash, itemFor, type GroupedSection } from './catalog';
import { exoticArmourRowIcon, previewPieceIcon } from './groupIcons';
import type { Entry } from './stepping';

/** The pictures that the next steps show, four entries either way, and the groups beside. */
export function stepIcons(
  data: EditorData,
  entries: readonly Entry[],
  index: number,
  grouped: GroupedSection | undefined,
  group: string,
): string[] {
  const icons: string[] = [];
  const add = (icon: string | undefined) => {
    if (icon) icons.push(icon);
  };
  const addEntry = (entry: Entry | undefined) => {
    if (!entry) return;
    const item = itemFor(entry.hash, data);
    if (item) add(exoticArmourRowIcon(item) ?? item.icon);
    const previewItem = itemFor(canonicalHash(entry.hash, data), data);
    if (previewItem) {
      add(previewItem.icon);
      add(previewPieceIcon(previewItem));
      weaponOwners(previewItem)?.forEach((owner) => add(owner.icon));
    }
  };

  // Four entries give icons a head start even when wheel notches come a frame or two apart.
  for (let distance = 1; distance <= 4; distance += 1) {
    addEntry(entries[index + distance]);
    addEntry(entries[index - distance]);
  }

  const groupIndex = grouped?.groupIndex.get(group);
  if (!grouped || groupIndex === undefined) return icons;
  for (const neighbor of [grouped.groups[groupIndex + 1], grouped.groups[groupIndex - 1]]) {
    if (!neighbor) continue;
    add(neighbor.icon);
    addEntry(neighbor.entries[0]);
  }
  return icons;
}
