import { stableStringify } from '../contentHash.js';
import type { Tooltip } from '../schemas.js';

/** A Compendium link without the time its copy was taken. */
export const compendiumContent = (link: Tooltip['compendium']) =>
  link ? { ...link, snapshotAt: undefined } : undefined;

const sameLink = (a: unknown, b: unknown) =>
  stableStringify(a ?? null) === stableStringify(b ?? null);

/**
 * Saving English takes the linked cells again, with a new time. Before a three-way merge, a copy
 * that differs from another side's only in that time becomes that side's copy, so the time alone
 * is never a change. Different links or cells stay as they are. The Worker and the browser both
 * merge through this, so they always find the same conflicts.
 */
export function ignoreCopyTimes(base: Tooltip, head: Tooltip, next: Tooltip) {
  if (sameLink(base.compendium, head.compendium)) return { base, next };
  const [before, theirs, mine] = [base, head, next].map(({ compendium }) =>
    compendiumContent(compendium),
  );
  const copyOf = (tooltip: Tooltip, { compendium }: Tooltip): Tooltip => {
    const copy = { ...tooltip };
    if (compendium) copy.compendium = compendium;
    else delete copy.compendium;
    return copy;
  };
  return {
    base: sameLink(before, theirs) ? copyOf(base, head) : base,
    next: sameLink(mine, theirs)
      ? copyOf(next, head)
      : sameLink(mine, before)
        ? copyOf(next, base)
        : next,
  };
}
