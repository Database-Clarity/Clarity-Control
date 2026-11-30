import { historicalCategoryKey } from '@clarity/core';
import { presentCategories } from './categoryLabels';
import type { Category, Item } from './generatorSchema';

/** Keep stable category identities for matching and Finder presentation across generator pins. */
export function presentGeneratorCatalog(categories: Category[], items: Record<string, Item>) {
  return {
    categories: presentCategories(
      categories.map((category) => ({ ...category, id: historicalCategoryKey(category.id) })),
    ),
    items: Object.fromEntries(
      Object.entries(items).map(([hash, item]) => {
        const categoryId = historicalCategoryKey(item.categoryId);
        return [hash, categoryId === item.categoryId ? item : { ...item, categoryId }];
      }),
    ),
  };
}
