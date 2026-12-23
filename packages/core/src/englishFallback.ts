import { numberTokens } from './numbers/map.js';
import type { Tooltip } from './schemas.js';
import { translationMaxAge, translationTooOld } from './translationAge.js';

/**
 * Whether a translation is exported as the English text instead of its own (stale-translation
 * fallback). `at` is the moment the translation age rule judges; without it, the older rule: the
 * gap between the two English revisions.
 */
export function usesEnglishFallback(
  tooltip: Tooltip,
  language: keyof Tooltip['text'],
  at?: number,
): boolean {
  const english = tooltip.text.en;
  const translation = tooltip.text[language];
  return Boolean(
    language !== 'en' &&
    english &&
    english.text.trim() !== '' &&
    translation &&
    ((at === undefined
      ? translation.sourceUpdatedAt !== undefined &&
        Date.parse(english.updatedAt) - Date.parse(translation.sourceUpdatedAt) > translationMaxAge
      : translationTooOld(english, translation.sourceUpdatedAt, at)) ||
      (translation.text.includes('#{=') &&
        numberTokens(translation.text).some((token) => {
          const retired = token.id === undefined ? undefined : english.numbers?.retired[token.id];
          return (
            retired === null || (typeof retired === 'object' && retired.fallback.includes(language))
          );
        }))),
  );
}
