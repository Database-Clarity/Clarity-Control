import { usesEnglishFallback } from '../englishFallback.js';
import type { Lang } from '../languages.js';
import type { MarkupGlobals } from '../markup/types.js';
import type { LangText, Tooltip } from '../schemas.js';
import { numberValues, resolveNumberTokens, type NumberValues } from './map.js';

export type NumberInput = NonNullable<MarkupGlobals['numberInput']>;

/** The English numbers a translation's tokens stand for, as the markup parser reads them. */
export function numberInputOf(
  english: Pick<LangText, 'text' | 'numbers'>,
  lang: Lang,
): Omit<NumberInput, 'fallback'> {
  const input = { english: english.text, lang };
  try {
    return { ...input, values: numberValues(english, lang) };
  } catch {
    const issue = 'Save English before translating its changed numbers.';
    return { ...input, values: new Map(), issue };
  }
}

/**
 * Another tooltip's text as an import reads it: its tokens are numbers of its own English. `at` is
 * the moment the translation age rule judges, where it is on (usesEnglishFallback).
 */
export function importedNumberText(
  tooltip: Tooltip,
  lang: Lang,
  text: string,
  at?: number,
  values: () => NumberValues = () => numberInputOf(tooltip.text.en!, lang).values,
): string {
  if (lang === 'en' || !text.includes('#{=')) return text;
  if (usesEnglishFallback(tooltip, lang, at)) return tooltip.text.en?.text ?? '?';
  try {
    return resolveNumberTokens(text, tooltip.text.en ? values() : new Map());
  } catch {
    return '?';
  }
}
