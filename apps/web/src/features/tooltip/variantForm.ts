import {
  categoryMarkupType,
  languages,
  parseMarkup,
  type Aliases,
  type Lang,
  type MarkupGlobals,
} from '@clarity/core';
import type { Bundle } from '../../services/bundleSchema';
import type { Item } from '../../services/generatorSchema';
import { tooltipImports } from '../../services/tooltipImports';
import { tooltipFor } from '../navigation/catalogItem';

/**
 * Variant model D. A base tooltip owns one editor; its variants (enhanced versions) are either
 * `derived` — the variant's stored text already renders, in every language, exactly like the BASE
 * text rendered with the variant's own category type (which is how an `enhanced (` block and `#e`
 * survive only for 'Weapon Trait Enhanced') — or an `override`, which has text of its own.
 * Read-only: nothing here writes data or changes what is exported.
 */
export type VariantForm = 'derived' | 'override';

/** What deciding a variant's form reads; the editor's data, or the publisher's at a bundle head. */
export interface VariantData {
  items: Record<string, Item>;
  categories: readonly { id: string; legacyType?: string }[];
  aliases: Aliases;
  bundle: Pick<Bundle, 'tooltips' | 'aliasGroups'>;
}

export function categoryOf(variant: number, data: VariantData) {
  const categoryId = data.items[variant]?.categoryId;
  return data.categories.find((category) => category.id === categoryId);
}

const importCatalogs = new WeakMap<VariantData, Map<Lang, Record<string, string>>>();
function importsFor(data: VariantData, lang: Lang): Record<string, string> {
  let catalogs = importCatalogs.get(data);
  if (!catalogs) importCatalogs.set(data, (catalogs = new Map()));
  let imports = catalogs.get(lang);
  if (!imports) {
    imports = tooltipImports(data.bundle.tooltips, {}, lang, data.aliases);
    catalogs.set(lang, imports);
  }
  return imports;
}

function globalsFor(variant: number, lang: Lang, data: VariantData): MarkupGlobals {
  const imports = importsFor(data, lang);
  return {
    variables: imports[2] ?? '',
    titles: imports[3] ?? '',
    imports,
    type: categoryMarkupType(categoryOf(variant, data)),
  };
}

function rendered(text: string, globals: MarkupGlobals): string {
  return JSON.stringify(parseMarkup(text, globals).lines);
}

/** The base text a variant would render when derived, in `lang`. */
export function baseText(base: number, lang: Lang, data: VariantData): string {
  return tooltipFor(base, data).text[lang]?.text ?? '';
}

export function ownText(variant: number, lang: Lang, data: VariantData): string {
  return tooltipFor(variant, data).text[lang]?.text ?? '';
}

/** Whether the stored text renders like the base text in `lang`; both empty counts as equal. */
export function variantMatchesBase(
  base: number,
  variant: number,
  lang: Lang,
  data: VariantData,
): boolean {
  const own = ownText(variant, lang, data);
  const inherited = baseText(base, lang, data);
  if (own === inherited) return true;
  const globals = globalsFor(variant, lang, data);
  return rendered(own, globals) === rendered(inherited, globals);
}

const matches = new WeakMap<VariantData, Map<string, boolean>>();

/** Memoised per data bundle: the page and the preview ask on every render. */
export function matchesBase(base: number, variant: number, data: VariantData): boolean {
  let cache = matches.get(data);
  if (!cache) matches.set(data, (cache = new Map()));
  const key = `${base}:${variant}`;
  let same = cache.get(key);
  if (same === undefined) {
    same = languages.every((lang) => variantMatchesBase(base, variant, lang, data));
    cache.set(key, same);
  }
  return same;
}

export function variantForm(base: number, variant: number, data: VariantData): VariantForm {
  return !isRemoved(variant, data) && matchesBase(base, variant, data) ? 'derived' : 'override';
}

/** A maintainer took it out of its group: its text is its own, even while it reads like the base. */
export const isRemoved = (variant: number, data: VariantData) =>
  Boolean(data.bundle.aliasGroups?.removed?.[variant]);
