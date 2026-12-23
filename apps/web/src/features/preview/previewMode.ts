/** The preview column's views: Base and Enhanced are what a consumer sees, Compare is a working view. */
export type PreviewMode = 'base' | 'enhanced' | 'compare';

/** Compare on a desktop (it shows both at once), Enhanced on a phone (one narrow column). */
export function defaultMode(phone: boolean): PreviewMode {
  return phone ? 'enhanced' : 'compare';
}

/** The view in effect: items without an enhanced version only have their base. */
export function effectiveMode(
  chosen: PreviewMode | null,
  phone: boolean,
  hasEnhanced: boolean,
): PreviewMode {
  return hasEnhanced ? (chosen ?? defaultMode(phone)) : 'base';
}
