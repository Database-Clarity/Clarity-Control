import { isSetBonusType, setBonusHoldMessage } from '@clarity/core';

/**
 * Set bonuses that the installed publisher does not release yet: they stay in the review queue as
 * saved changes, but are never selectable or published. The Worker refuses them as well.
 */
export const heldSetBonus = (categoryId: string): { unpublishable?: string } =>
  isSetBonusType(categoryId) ? { unpublishable: `${setBonusHoldMessage}.` } : {};
