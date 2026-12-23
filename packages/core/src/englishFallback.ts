import { numberTokens } from './numbers/map.js';
import type { Tooltip } from './schemas.js';

export const translationMaxAge = 90 * 24 * 60 * 60 * 1000;
/** Whether a translation is exported as the English text instead of its own (stale-translation fallback). */
export function usesEnglishFallback(tooltip: Tooltip, language: keyof Tooltip['text']): boolean {
  const english = tooltip.text.en;
  const translation = tooltip.text[language];
  return Boolean(
    language !== 'en' &&
    english &&
    english.text.trim() !== '' &&
    translation &&
    ((translation.sourceUpdatedAt !== undefined &&
      Date.parse(english.updatedAt) - Date.parse(translation.sourceUpdatedAt) >
        translationMaxAge) ||
      (translation.text.includes('#{=') &&
        numberTokens(translation.text).some((token) => {
          const retired = token.id === undefined ? undefined : english.numbers?.retired[token.id];
          return (
            retired === null || (typeof retired === 'object' && retired.fallback.includes(language))
          );
        }))),
  );
}
