// Their own files, not the package's index: the Feedback site's first script reads this one.
import { historicalCategoryKey } from '../../../../../packages/core/src/categoryKeys';
import { showcaseName } from '@clarity/core/markup/showcase';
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

/**
 * What a category's second dropdown groups by: a weapon (exotic owner), an activity (plug), or
 * an artifact (the current artifacts whose sockets offer the perk).
 */
export type Grouping = 'weapon' | 'activity' | 'artifact' | 'mark';
const activityModCategory = 'armor-mod-activity';
const artifactPerkCategory = 'armor-mod-seasonal';
export const groupings: Readonly<Record<string, Grouping>> = {
  [exoticWeaponsCategory]: 'weapon',
  [activityModCategory]: 'activity',
  [artifactPerkCategory]: 'artifact',
};
export const groupingLabels: Readonly<Record<Grouping, { all: string; group: string }>> = {
  mark: { all: 'All mark types', group: 'Mark type' },
  weapon: { all: 'All exotic weapons', group: 'Weapon' },
  activity: { all: 'All activities', group: 'Activity' },
  artifact: { all: 'All artifacts', group: 'Artifact' },
};

/** The Finder's presentation category for a generator or report catalog ID. */
export function finderCategoryId(categoryId: string): string {
  const id = historicalCategoryKey(categoryId);
  return Object.hasOwn(exoticWeaponKinds, id) ? exoticWeaponsCategory : id;
}
