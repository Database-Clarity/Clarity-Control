import { historicalCategoryKey, type Tooltip } from '@clarity/core';
import type { Item } from '../../services/generatorSchema';

/** Items and tooltips only, so publisher builds can read items without the Finder's modules. */
export interface ItemCatalog {
  items: Record<string, Item>;
  bundle: { tooltips: Record<string, Tooltip> };
}

export function tooltipFor(hash: number, data: ItemCatalog): Tooltip {
  return data.bundle.tooltips[hash] ?? { hash, text: {}, associated: [] };
}

export function itemFor(hash: number, data: ItemCatalog): Item | undefined {
  const item = data.items[hash];
  if (item) return item;
  const custom = data.bundle.tooltips[hash]?.custom;
  if (!custom) return undefined;
  return {
    hash,
    ...custom,
    categoryId: historicalCategoryKey(custom.categoryId),
    icon: '',
    inGameDescription: '',
  };
}
