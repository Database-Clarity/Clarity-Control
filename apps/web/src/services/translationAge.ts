import {
  translationQueue as queueOf,
  translationStateOf as stateOf,
  usesEnglishFallback as fallsBack,
  withReplacedEnglish,
  type Aliases,
  type Lang,
  type Tooltip,
} from '@clarity/core';

/**
 * Whether a translation goes out in English, by the rule the publisher uses: by age where
 * `translationAge` is on in the loaded data, else by the gap between the English revisions (also
 * before the data has loaded). Import these here, never from core (eslint.config.js).
 *
 * A Web Worker has its own copy of this value: whoever posts to one that needs it sends
 * `translationAgeOn()` along.
 */
let on = false;
export const setTranslationAge = (value: boolean): void => {
  on = value;
};
export const translationAgeOn = (): boolean => on;
/** The moment core judges by; undefined for the older rule. */
export const judgedAt = () => (on ? Date.now() : undefined);

/**
 * `next` as it would be if it replaced `current` now, with the server's record of when the English
 * changed: batch English was written long before it goes live. Only to show, never to save.
 */
export const asIfSavedNow = (current: Tooltip | null | undefined, next: Tooltip): Tooltip =>
  withReplacedEnglish(current, next, judgedAt());

export const usesEnglishFallback = (tooltip: Tooltip, lang: Lang): boolean =>
  fallsBack(tooltip, lang, judgedAt());
/** Whether the publish digest holds the English text for `lang`: it always asks the older rule. */
export const digestShowsEnglish = (tooltip: Tooltip, lang: Lang): boolean =>
  fallsBack(tooltip, lang);
export const translationStateOf = (tooltip: Tooltip, lang: Lang) => stateOf(tooltip, lang, judgedAt());
export const translationQueue = (
  tooltips: readonly Tooltip[],
  langs?: readonly Lang[],
  aliases?: Aliases,
) => queueOf(tooltips, langs, aliases, judgedAt());
