import { isSetBonusType, setBonusHoldMessage } from '@clarity/core';

/**
 * While the bundle does not say that set bonuses are released, they stay in the review queue as
 * saved changes, but are never selectable or published. The Worker refuses them as well.
 */
export const heldSetBonus = (categoryId: string): { unpublishable?: string } =>
  isSetBonusType(categoryId) ? { unpublishable: `${setBonusHoldMessage}.` } : {};
