import {
  currentCategoryKey,
  historicalCategoryKey,
  languages,
  resolveAlias,
  showcaseTooltipHash,
} from '@clarity/core';
import type { Item } from '../../services/generatorSchema';
import { canonicalHash } from '../navigation/canonicalHash';
import { itemFor } from '../navigation/catalogItem';
import { variantForm, type VariantData } from '../tooltip/variantForm';
import type { Bundle } from '../../services/bundleSchema';

/** The editor's view of one data head, as the publisher holds it when it bundles that head. */
export interface ReportItemsInput {
  /** Generator items, in either category namespace; each needs its icon. */
  items: Readonly<Record<string, Omit<Item, 'icon'> & { icon?: unknown }>>;
  /** The generator's categories.json, as published. */
  categories: VariantData['categories'];
  /** Generator aliases composed with the accepted alias groups and sandbox picks. */
  aliases: VariantData['aliases'];
  tooltips: VariantData['bundle']['tooltips'];
  aliasGroups: VariantData['bundle']['aliasGroups'];
  /** The bundle's list of what apps show in English; absent while the translation age rule is off. */
  english?: NonNullable<Bundle['translationAge']>['english'];
}

export const reportItemsFile = 'report-items.json';
export const reportItemsWorkerFile = 'report-items.worker.json';

/**
 * The Feedback item lists: every viewable hash with the tooltip it shows, read the way the editor
 * reads it, so alias-group members are listed under their group. report-items.worker.json is the
 * Worker's subset. Both keep the generator's category ids.
 */
export function reportItemFiles(
  input: ReportItemsInput,
  sourceCommit: string,
  generatorCommit: string,
): Record<string, string> {
  // The editor's (historical) category ids for items and categories alike, like
  // presentGeneratorCatalog. A missing icon fails the build, so the previous lists stay.
  const categories = input.categories.map((c) => ({ ...c, id: historicalCategoryKey(c.id) }));
  const items: Record<string, Item> = {};
  for (const [hash, item] of Object.entries(input.items)) {
    if (typeof item.icon !== 'string') throw new Error(`Generator item ${hash} has no icon`);
    items[hash] = { ...item, icon: item.icon, categoryId: historicalCategoryKey(item.categoryId) };
  }
  const data: VariantData = {
    items,
    categories,
    aliases: input.aliases,
    bundle: { tooltips: input.tooltips, aliasGroups: input.aliasGroups },
  };
  type WorkerItem = { owner: number; langs: string[]; variant: string };
  const worker: Record<string, WorkerItem> = {};
  const picker: Record<string, WorkerItem & Record<'name' | 'icon' | 'category' | 'type', string>> =
    {};
  const keys = new Set([
    ...Object.keys(data.items),
    ...Object.keys(data.aliases),
    ...Object.keys(input.tooltips),
  ]);
  for (const key of keys) {
    const hash = Number(key);
    if (!Number.isInteger(hash) || hash < 0 || hash > 0xffffffff) throw new Error('Invalid hash');
    const owner = canonicalHash(hash, data);
    const resolved = resolveAlias(hash, data.aliases);
    if ([hash, owner, resolved].includes(showcaseTooltipHash)) continue;
    const form = resolved === owner ? 'base' : variantForm(owner, resolved, data);
    const variant =
      form === 'base' ? 'base' : form === 'derived' ? 'enhanced' : `override:${resolved}`;
    const tooltip = input.tooltips[form === 'override' ? resolved : owner];
    if (!tooltip || tooltip.archive) continue;
    const langs = languages.filter((lang) => tooltip.text[lang]?.text?.trim());
    const item = itemFor(hash, data) ?? itemFor(resolved, data) ?? itemFor(owner, data);
    if (!langs.length || !item) continue;
    const category = currentCategoryKey(item.categoryId);
    worker[hash] = { owner, langs, variant };
    picker[hash] = {
      ...worker[hash],
      name: item.name,
      icon: item.icon,
      category,
      type: categories.find(({ id }) => id === item.categoryId)?.legacyType ?? category,
    };
  }
  const file = (items: object) =>
    JSON.stringify({ v: 1, sourceCommit, generatorCommit, english: input.english, items }) + '\n';
  return { [reportItemsFile]: file(picker), [reportItemsWorkerFile]: file(worker) };
}
