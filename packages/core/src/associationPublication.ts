import { resolveAlias, type Aliases } from './aliases.js';
import type { LegacyExportEntry } from './exportLegacy.js';

export function hasTypedAssociations(perks: Readonly<Record<string, unknown>>): boolean {
  return Object.values(perks).some((row) => {
    const associated = (row as Partial<{ associated: unknown }> | null)?.associated;
    return (
      Array.isArray(associated) &&
      associated.some((entry) => typeof entry === 'object' && entry !== null)
    );
  });
}

export const dormantAssociationsCapability = 'dormantAssociationsV1';

export function pinProjectsDormantAssociations(pin: unknown): boolean {
  const capabilities = (pin as { capabilities?: unknown } | null)?.capabilities;
  return Array.isArray(capabilities) && capabilities.includes(dormantAssociationsCapability);
}
/** The canonical row a consumer can actually select at this publication snapshot. */
export function publishedAssociationTarget(
  perks: Readonly<Record<string, unknown>>,
  hash: number,
  aliases: Aliases = {},
): number | undefined {
  const row = perks[hash] as LegacyExportEntry | undefined;
  const target = row ? ('aliasOf' in row ? row.aliasOf : hash) : resolveAlias(hash, aliases);
  const candidate = perks[target] as LegacyExportEntry | undefined;
  if (
    target >= 50 &&
    candidate?.hash === target &&
    'editor' in candidate &&
    candidate.editor.en?.main.trim()
  )
    return target;
}
