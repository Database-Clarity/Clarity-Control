import { languages } from './languages.js';
import type { Tooltip } from './schemas.js';

/** The translations of `tooltip`'s own English follow it when it gets another revision. */
export function moveTranslationSources(tooltip: Tooltip, to: string): Tooltip {
  const from = tooltip.text.en?.updatedAt;
  const text = { ...tooltip.text };
  for (const lang of languages) {
    const entry = text[lang];
    if (lang !== 'en' && entry && entry.sourceUpdatedAt === from)
      text[lang] = { ...entry, sourceUpdatedAt: to };
  }
  return { ...tooltip, text };
}
