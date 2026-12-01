import { isHeldSetBonus, setBonusHoldMessage, type LegacyCatalog } from '@clarity/core';
import { HttpError } from './http.js';

/**
 * The legacy rollback push keeps the hold. Its generator facts also detect generated set bonuses.
 */
export function refuseHeldSetBonuses(
  tooltips: readonly { hash: number; custom?: { categoryId: string } }[],
  facts?: LegacyCatalog,
): void {
  for (const tooltip of tooltips) {
    if (isHeldSetBonus(tooltip, facts?.[tooltip.hash])) {
      throw new HttpError(422, setBonusHoldMessage);
    }
  }
}

/** Signed admission may release custom set bonuses only with the production capability. */
export async function checkSetBonusAdmission(
  tooltips: readonly { hash: number; custom?: { categoryId: string } }[],
  released: () => Promise<boolean>,
) {
  if (tooltips.some((tooltip) => isHeldSetBonus(tooltip)) && !(await released()))
    throw new HttpError(422, setBonusHoldMessage);
}
