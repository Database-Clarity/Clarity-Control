import { markupImports } from './markup/prepare.js';
import { resolveAlias, type Aliases } from './aliases.js';
import { parseMarkup } from './markup/parse.js';
import {
  showcaseCategory,
  showcaseGlobals,
  showcaseName,
  showcasePublicationCapability,
  showcaseTooltipHash,
} from './markup/showcase.js';
import type { Tooltip } from './schemas.js';

export type PublishedShowcase = { name: string; text: string };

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

/** The sample renders on its own in any export, regardless of the file's category or language. */
export function projectShowcase(tooltip: Tooltip): PublishedShowcase {
  const text = tooltip.text.en?.text;
  if (
    tooltip.hash !== showcaseTooltipHash ||
    tooltip.custom?.name !== showcaseName ||
    tooltip.custom?.categoryId !== showcaseCategory ||
    !text?.trim() ||
    Object.keys(tooltip.text).length !== 1 ||
    tooltip.associated.length ||
    tooltip.archive ||
    tooltip.compendium ||
    tooltip.bungieSnapshot ||
    tooltip.legacy
  )
    throw new Error('The Feature showcase requires its reserved identity and standalone English text.');
  if (markupImports(text).length || text.includes('#{='))
    throw new Error('Use local declarations in the Feature showcase.');
  for (const type of ['Weapon Trait', showcaseGlobals.type]) {
    const { diagnostics, lines } = parseMarkup(text, { ...showcaseGlobals, type });
    if (diagnostics.length || !lines.length)
      throw new Error('The Feature showcase must render in both base and enhanced previews.');
  }
  return { name: showcaseName, text };
}
