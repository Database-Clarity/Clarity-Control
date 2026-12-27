/**
 * Armour set bonuses (owner 2026-11-11). Their tooltips are keyed by the sandbox perk hash and use
 * the generator's `armor-set-bonus` category. The legacy files show them with the legacy type name
 * below. They publish only to production, with a converter and a publisher that release them
 * (`publishHoldsRelease`). Without both they are held: editors write and save them, but nothing
 * publishes them (`isHeldSetBonus`).
 */
export const setBonusCategoryId = 'armor-set-bonus';
/** The type name set bonuses have in the legacy files. */
export const setBonusLegacyType = 'Armor Set Bonus';
export const setBonusHoldMessage =
  'Set bonuses need the new converter and publisher, and can be published only to production';

/** A category id or legacy type (`type`, `categoryId`) that names a set bonus. */
export const isSetBonusType = (type: unknown): boolean =>
  type === setBonusCategoryId || type === setBonusLegacyType;

/**
 * Whether a tooltip is held back from pushing: its generator type (`facts.type`), or its custom
 * category when it has no generator entry, is a set bonus. Same precedence as `exportLegacy`.
 */
export const isHeldSetBonus = (
  tooltip: { custom?: { categoryId: string } },
  facts?: { type?: unknown },
): boolean => isSetBonusType(facts ? facts.type : tooltip.custom?.categoryId);
