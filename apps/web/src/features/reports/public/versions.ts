import type { ReportCatalog, ReportCatalogItem } from '../../../services/reports';

/**
 * The other stored version of an enhanced pair: the base entry for an enhanced (or override)
 * entry, the first enhanced entry for a base one. `undefined` when the catalog has no counterpart.
 */
export function counterpartOf(catalog: ReportCatalog, viewed: number): number | undefined {
  const item = catalog.items[String(viewed)];
  if (!item) return undefined;
  if (item.variant !== 'base') {
    const base = catalog.items[String(item.owner)];
    return base?.variant === 'base' && item.owner !== viewed ? item.owner : undefined;
  }
  for (const [hash, other] of Object.entries(catalog.items))
    if (other.variant !== 'base' && other.owner === item.owner && Number(hash) !== viewed)
      return Number(hash);
  return undefined;
}

/** Shared hashes represent one rendition only when both the owner and variant match. */
export function sameRendition(
  catalog: ReportCatalog,
  hash: number,
  variant: string,
  rendered: ReportCatalogItem,
) {
  const item = catalog.items[String(hash)];
  return variant === rendered.variant && item?.owner === rendered.owner && item.variant === variant;
}

export const versionLabel = (variant: string) => (variant === 'base' ? 'Base' : 'Enhanced');

/** The version a report names on its receipt: only entries that have two versions name one. */
export function reportVersion(
  catalog: ReportCatalog,
  viewed: number,
  variant: string,
): string | undefined {
  return variant !== 'base' || counterpartOf(catalog, viewed) !== undefined
    ? versionLabel(variant)
    : undefined;
}
