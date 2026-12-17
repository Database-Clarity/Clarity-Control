import { categoryMarkupType, languages, type Lang } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import type { Drafts } from '../../services/draftStorage';
import { canonicalHash, tooltipFor, variantHashes } from '../navigation/catalog';
import {
  baseText,
  categoryOf,
  isRemoved,
  matchesBase,
  ownText,
  variantForm,
  type VariantForm,
} from './variantForm';

export { variantForm, variantMatchesBase, type VariantForm } from './variantForm';

/** The variants of a base (its enhanced versions), without the base itself. */
export function enhancedVariants(hash: number, data: EditorData): number[] {
  const base = canonicalHash(hash, data);
  return variantHashes(base, data).filter((variant) => variant !== base);
}

/** The variants of `base` that keep text of their own ("Edit enhanced"), in catalog order. */
export function overrideVariants(base: number, data: EditorData): number[] {
  return enhancedVariants(base, data).filter(
    (variant) => variantForm(base, variant, data) === 'override',
  );
}

export interface EnhancedRender {
  text: string;
  type: string | undefined;
  form: VariantForm;
}

const renders = new WeakMap<EditorData, WeakMap<Drafts, Map<string, EnhancedRender>>>();
const noDrafts: Drafts = {};

/**
 * What the variant shows in `lang`: derived variants are the base text read with the variant's
 * own type; overrides keep their own text and type. Unsaved drafts count (the preview must show
 * what the editor holds), and the result is cached per data bundle and drafts snapshot, so the
 * page can ask on every render. Whether a variant is derived stays a property of the stored data:
 * typing in the base never turns a derived version into an override.
 */
export function enhancedRender(
  base: number,
  variant: number,
  lang: Lang,
  data: EditorData,
  drafts: Drafts = noDrafts,
): EnhancedRender {
  let byDrafts = renders.get(data);
  if (!byDrafts) renders.set(data, (byDrafts = new WeakMap()));
  let cache = byDrafts.get(drafts);
  if (!cache) byDrafts.set(drafts, (cache = new Map()));
  const key = `${base}:${variant}:${lang}`;
  let result = cache.get(key);
  if (!result) {
    const form = variantForm(base, variant, data);
    const textOf = (hash: number) =>
      (drafts[hash]?.next ?? tooltipFor(hash, data)).text[lang]?.text ?? '';
    result = {
      text: form === 'derived' ? textOf(base) : textOf(variant),
      type: categoryMarkupType(categoryOf(variant, data)),
      form,
    };
    cache.set(key, result);
  }
  return result;
}

/**
 * A real base -> enhanced pair: the variant's category is its base's category plus " Enhanced"
 * ("Weapon Trait" -> "Weapon Trait Enhanced") or the generator supplies an explicit category pair.
 */
export function isEnhancedPair(base: number, variant: number, data: EditorData): boolean {
  if (isEnhancedCategoryPair(base, variant, data)) return true;
  const type = categoryOf(variant, data)?.legacyType;
  const baseType = categoryOf(base, data)?.legacyType;
  return Boolean(type && baseType && type === `${baseType} Enhanced`);
}

/**
 * Enhanced parts, origin traits, and mods use the generator-linked base categories
 * (mods can belong to parts too).
 * The generator resolves name, plug category, and socket-context ambiguity; never infer a link here.
 */
const enhancedCategoryPairs: Readonly<Record<string, readonly string[]>> = {
  'weapon-perk-enhanced': ['weapon-perk'],
  'weapon-trait-origin-enhanced': ['weapon-trait-origin'],
  'weapon-mod-enhanced': ['weapon-mod', 'weapon-perk'],
};
function isEnhancedCategoryPair(base: number, variant: number, data: EditorData): boolean {
  const variantCategory = data.items[variant]?.categoryId;
  return (
    variantCategory !== undefined &&
    variantCategory in enhancedCategoryPairs &&
    enhancedCategoryPairs[variantCategory]!.includes(data.items[base]?.categoryId ?? '')
  );
}

/** The enhanced versions of a base proper, for the finder's mark and the Base | Enhanced views. */
export function enhancedPairs(hash: number, data: EditorData): number[] {
  const base = canonicalHash(hash, data);
  return enhancedVariants(base, data).filter((variant) => isEnhancedPair(base, variant, data));
}

/**
 * A same-name copy with no text in any language while its base has some. These are being turned
 * into alias groups (separate design), so no override UI is offered for them.
 */
export function isBlankCopy(base: number, variant: number, data: EditorData): boolean {
  const blank = languages.every((lang) => ownText(variant, lang, data).trim() === '');
  return blank && languages.some((lang) => baseText(base, lang, data).trim() !== '');
}

/**
 * Variants with text of their own that "Edit enhanced" can open; blank copies are left out. One
 * removed from its group opens for maintainers while its text still reads like the base's, so they
 * can make it differ; after that it opens like any other.
 */
export function editableOverrides(base: number, data: EditorData, maintainer = false): number[] {
  return overrideVariants(base, data).filter((variant) =>
    isRemoved(variant, data)
      ? maintainer || !matchesBase(base, variant, data)
      : !isBlankCopy(base, variant, data),
  );
}

export interface OverrideTarget {
  hash: number;
  name: string;
  /** A real enhanced version of the base; otherwise another copy with text of its own. */
  enhanced: boolean;
}

/** The button that opens a version with text of its own. */
export const editLabel = (target: OverrideTarget, several: boolean) =>
  target.enhanced
    ? `Edit enhanced${several ? `: ${target.name}` : ''}`
    : `Edit separately: ${target.name}`;

/** What the page previews next to the base: real enhanced pairs and editable overrides. */
export function previewedVariants(base: number, data: EditorData): number[] {
  const overrides = new Set(editableOverrides(base, data));
  return enhancedVariants(base, data).filter(
    (variant) => overrides.has(variant) || isEnhancedPair(base, variant, data),
  );
}

const enhancedCategories = new WeakMap<EditorData, ReadonlySet<string>>();

/** Category scope comes from real catalogue pairs, including both ends of each pair. */
export function categoriesWithEnhanced(data: EditorData): ReadonlySet<string> {
  let categories = enhancedCategories.get(data);
  if (!categories) {
    const found = new Set<string>();
    for (const item of Object.values(data.items)) {
      const base = canonicalHash(item.hash, data);
      if (base === item.hash || !isEnhancedPair(base, item.hash, data)) continue;
      const baseCategory = data.items[base]?.categoryId;
      if (baseCategory) found.add(baseCategory);
      found.add(item.categoryId);
    }
    categories = found;
    enhancedCategories.set(data, categories);
  }
  return categories;
}
