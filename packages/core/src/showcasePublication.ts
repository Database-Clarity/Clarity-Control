import { markupImports } from './markup/prepare.js';
import { resolveAlias, type Aliases } from './aliases.js';
import { projectAssociations, type AssociationInput } from './associations.js';
import { parseMarkup } from './markup/parse.js';
import {
  showcaseCategory,
  showcaseGlobals,
  showcaseName,
  showcasePublicationCapability,
  showcaseTooltipHash,
} from './markup/showcase.js';
import type { Tooltip } from './schemas.js';

export type PublishedShowcase = {
  name: string;
  text: string;
  /**
   * Its saved associated tooltips, in order. The engine leaves out those that are not published, so
   * this list needs no update when another tooltip is published or removed.
   */
  associated?: AssociationInput[];
};

export function importsShowcase(text: string, aliases: Aliases = {}): boolean {
  return text.includes('import ') && markupImports(text.replace(/\r/g, '')).some((line) => {
    const target = / from (\d+) *$/.exec(line)?.[1];
    return target !== undefined &&
      (Number(target) === showcaseTooltipHash || resolveAlias(Number(target), aliases) === showcaseTooltipHash);
  });
}

export function pinSupportsShowcase(pin: unknown): boolean {
  const capabilities = (pin as { capabilities?: unknown } | null)?.capabilities;
  return Array.isArray(capabilities) && capabilities.includes(showcasePublicationCapability);
}

/** The sample's text renders on its own in any export, regardless of the file's category or language. */
export function projectShowcase(tooltip: Tooltip, aliases: Aliases = {}): PublishedShowcase {
  const text = tooltip.text.en?.text;
  if (
    tooltip.hash !== showcaseTooltipHash ||
    tooltip.custom?.name !== showcaseName ||
    tooltip.custom?.categoryId !== showcaseCategory
  )
    throw new Error('Restore the reserved Feature showcase name and category before saving.');
  if (!text?.trim() || Object.keys(tooltip.text).length !== 1)
    throw new Error(
      'Keep one non-empty English version in the Feature showcase and remove any translations.',
    );
  const extra = [
    tooltip.compendium && 'a Compendium link',
    tooltip.bungieSnapshot && 'a Bungie snapshot',
    tooltip.archive && 'archive data',
    tooltip.legacy && 'legacy item data',
  ].filter(Boolean);
  if (extra.length)
    throw new Error(
      `The Feature showcase contains ${extra.join(', ')}. Copy your English edit, discard the draft, and paste the edit into a clean showcase.`,
    );
  if (markupImports(text).length || text.includes('#{='))
    throw new Error(
      'Replace imports and English number references with local declarations in the Feature showcase.',
    );
  for (const type of ['Weapon Trait', showcaseGlobals.type]) {
    const { diagnostics, lines } = parseMarkup(text, { ...showcaseGlobals, type });
    if (diagnostics.length || !lines.length)
      throw new Error(
        'Check the markup and keep visible text in both the Base and Enhanced previews.',
      );
  }
  const associated = projectAssociations(tooltip.associated, aliases);
  return { name: showcaseName, text, ...(associated.length ? { associated } : {}) };
}
