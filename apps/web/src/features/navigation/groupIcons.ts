import type { Item } from '../../services/generator';
import { exoticArmourCategory, exoticPiece, type GroupedSection } from './catalog';
import armour from './exotic-armor-icons.json';
import weapons from './exotic-weapon-icons.json';

// DestinyInventoryItemDefinition, manifest 245114.26.10.13.2000-1-bnet.66137.
// The keys are the equipped, socketed artifacts (the ids used by the artifact groups).
const artifacts: Readonly<Record<string, string | undefined>> = {
  '1014202826': 'd567549c87bb8fb18c1972027341a5f4.jpg',
  '23349941': '51d5606acfeda827603f33b4c562270f.jpg',
  '3821685388': 'e95e1ed79044d40ba6f32092cc2a3179.jpg',
  '1770364095': 'fe806a8c8e4ef23813ec195d74bb74f7.jpg',
  '2180638678': '564591352b31aab76307d09689d8c6f3.jpg',
  '3518286241': '95227d27dee5447e7c59b8f9f482bd63.jpg',
  '1504442987': 'd710c0340c78b1eecd6821bd5dd104ce.jpg',
};

/**
 * A group's own icon. Weapon and artifact group ids are their inventory definition hashes.
 * Synthetic groups such as All artifacts have no icon.
 */
export function groupIcon(grouped: GroupedSection, id: string): string | undefined {
  if (grouped.grouping === 'artifact') {
    const file = artifacts[id];
    return file ? `/common/destiny2_content/icons/${file}` : undefined;
  }
  if (grouped.grouping !== 'weapon') return undefined;
  const file = (weapons.icons as Record<string, string | undefined>)[id];
  return file ? `${weapons.source.prefix}${file}` : undefined;
}

/**
 * An Exotic Armor perk's piece icon (exotic-armor-icons.json) when the perk's owners are one piece
 * (every owner hash carries the same name; two definitions of one piece share their icon). A perk
 * on several pieces (Aeon Safe/Soul/Swift) or outside Exotic Armor returns undefined. When owners
 * are absent, itemHash identifies the piece. A piece missing from the file returns '' (an empty
 * box), never another item's icon.
 */
export function exoticPieceIcon(item: Item): string | undefined {
  if (item.categoryId !== exoticArmourCategory) return undefined;
  const owners = item.owners?.length ? item.owners : item.itemHash ? [item.itemHash] : [];
  if (!owners.length) return '';
  const names = new Set(owners.map((owner) => item.ownerNames?.[owner]?.trim() || String(owner)));
  if (names.size > 1) return undefined;
  const files = armour.icons as Record<string, string | undefined>;
  const owner = [...owners].sort((a, b) => a - b).find((hash) => files[hash]);
  return owner === undefined ? '' : `${armour.source.prefix}${files[owner]}`;
}

/**
 * The preview header's piece icon, beside the piece row: only when that row names a piece (a perk
 * whose piece the data does not name has an empty row and no piece icon).
 */
export function previewPieceIcon(item: Item): string | undefined {
  return exoticPiece(item) ? exoticPieceIcon(item) : undefined;
}

/**
 * An Exotic Armor row's icon: the piece's icon (exoticPieceIcon) when the perk belongs to one
 * piece, else the perk's own icon. Every other category returns undefined: the row's own icon.
 */
export function exoticArmourRowIcon(item: Item): string | undefined {
  if (item.categoryId !== exoticArmourCategory) return undefined;
  return exoticPieceIcon(item) ?? item.icon;
}
