import type { ReportCatalog } from '../../../services/reports';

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
