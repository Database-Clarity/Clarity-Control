import { historicalCategoryKey, showcaseName } from '@clarity/core';
import type { Category } from '../../services/generatorSchema';

export const exoticWeaponsCategory = 'exotic-weapons';
export const exoticWeaponsSpec: Category = {
  id: exoticWeaponsCategory,
  label: 'Exotic Weapons',
  group: 'Weapons',
  order: 102,
};

export const showcaseFinderCategory: Category = {
  id: 'feature-showcase',
  label: showcaseName,
  group: '',
  order: 0,
};

/** Kind order within a weapon: Frame, Perk, Catalyst, Part. */
export const exoticWeaponKinds: Readonly<Record<string, { label: string; rank: number }>> = {
  'weapon-frame-exotic': { label: 'Frame', rank: 0 },
  'weapon-trait-exotic': { label: 'Perk', rank: 1 },
  'weapon-catalyst-exotic': { label: 'Catalyst', rank: 2 },
  'weapon-perk-exotic': { label: 'Part', rank: 3 },
};

/** The Finder's presentation category for a generator or report catalog ID. */
export function finderCategoryId(categoryId: string): string {
  const id = historicalCategoryKey(categoryId);
  return Object.hasOwn(exoticWeaponKinds, id) ? exoticWeaponsCategory : id;
}
