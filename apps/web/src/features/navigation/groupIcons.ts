import type { Item } from '../../services/generator';
import { exoticArmourCategory, exoticPiece } from './catalog';

/**
 * An Exotic Armor perk's piece icon when the perk's owners are one piece
 * (every owner hash carries the same name; two definitions of one piece share their icon). A perk
 * on several pieces (Aeon Safe/Soul/Swift) or outside Exotic Armor returns undefined. When owners
 * are absent, itemHash identifies the piece. A piece without an icon returns '' (an empty
 * box), never another item's icon.
 */
export function exoticPieceIcon(item: Item): string | undefined {
  if (item.categoryId !== exoticArmourCategory) return undefined;
  const owners = item.owners?.length ? item.owners : item.itemHash ? [item.itemHash] : [];
  if (!owners.length) return '';
  const names = new Set(owners.map((owner) => item.ownerNames?.[owner]?.trim() || String(owner)));
  if (names.size > 1) return undefined;
  const icons = item.ownerIcons ?? {};
  const owner = [...owners].sort((a, b) => a - b).find((hash) => icons[hash]);
  return owner === undefined ? '' : icons[owner]!;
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
