import { isSetBonusType } from '@clarity/core/setBonus';
import { currentCategoryKey, isHistoryOnlyCategory } from '@clarity/core';
import { isAliasStub, type IntermediatePerks } from '../converter/index.js';

export type CatalogItem = {
  categoryId: string;
  definitionType?: string;
  sandboxPerkHashes?: readonly number[];
};

/** Generator catalog supplied by the caller. The engine never fetches it. */
export type Catalog = {
  items: Readonly<Record<string, CatalogItem | undefined>>;
  categories: readonly { id: string }[];
};

export const isSandboxItem = (item: CatalogItem) =>
  item.definitionType === 'DestinySandboxPerkDefinition' || isSetBonusType(item.categoryId);

export type CategoryAvailability = {
  id: string;
  inventoryItems: boolean;
  sandboxPerks: boolean;
  /** No entry in the supplied database has authored English text for this category. */
  empty: boolean;
};

export function categoryAvailability(catalog: Catalog, perks: IntermediatePerks) {
  const result = new Map<string, CategoryAvailability>(
    catalog.categories
      .map(({ id }) => currentCategoryKey(id))
      .filter((id) => !isHistoryOnlyCategory(id))
      .map((id) => [id, { id, inventoryItems: false, sandboxPerks: false, empty: true }]),
  );
  for (const item of Object.values(catalog.items)) {
    if (!item) continue;
    const category = result.get(currentCategoryKey(item.categoryId));
    if (!category) continue;
    if (isSandboxItem(item)) category.sandboxPerks = true;
    else {
      category.inventoryItems = true;
      if (item.sandboxPerkHashes?.length) category.sandboxPerks = true;
    }
  }
  for (const [hash, raw] of Object.entries(perks)) {
    if (Number(hash) < 50) continue;
    const alias = isAliasStub(raw) ? raw : undefined;
    const owner = alias?.aliasKind === 'sandbox' ? String(alias.aliasOf) : hash;
    const item = catalog.items[owner];
    if (!item) continue;
    const category = result.get(currentCategoryKey(item.categoryId));
    if (!category) continue;
    if (alias?.aliasKind === 'sandbox') category.sandboxPerks = true;
    const source = alias ? perks[alias.aliasOf] : raw;
    if (source && !isAliasStub(source) && source.editor.en?.main.trim()) category.empty = false;
  }
  return [...result.values()];
}
