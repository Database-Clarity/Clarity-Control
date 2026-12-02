import { languages, merge3, usesEnglishFallback, type Lang, type Tooltip } from '@clarity/core';
import type { Change } from '../api';
import { noImpactApplies, stampRevisions } from './enrichers/metadata';
import { expectedSubmission } from './recovery';

/** Per changed tooltip, the languages whose live text after this save is the English text. */
export type LiveFallback = Record<number, Lang[]>;

/**
 * The languages whose English form needs validation alongside their authored text. Use the save's
 * own stamps and immediate number fallback. Before cut-over, retain the legacy save-time check.
 * Pure and cheap (no catalogue reads): run per save on the main thread to key the validation.
 */
export function liveFallback(
  changes: readonly Change[],
  now: string,
  noTranslationImpact: boolean,
  saved?: Readonly<Record<number, Tooltip>>,
  ageRule = false,
): LiveFallback {
  const result: LiveFallback = {};
  for (const { hash, base, next, translationRevisions } of changes) {
    // Number fallback can apply to translations without a recorded English source.
    if (
      !languages.some(
        (lang) =>
          lang !== 'en' &&
          (ageRule
            ? !!(base?.text[lang] || next.text[lang])
            : (base?.text[lang]?.sourceUpdatedAt !== undefined ||
              next.text[lang]?.sourceUpdatedAt !== undefined)),
      )
    )
      continue;
    let stamped;
    try {
      stamped = stampRevisions(
        base ?? undefined,
        next,
        '',
        now,
        noTranslationImpact,
        translationRevisions,
      );
    } catch {
      continue; // A translation without English: validation refuses the save anyway.
    }
    if ((translationRevisions || ageRule) && base) {
      const head = saved?.[hash] ?? base;
      const revised = languages.filter((lang) => lang !== 'en' && translationRevisions?.[lang]);
      const merged = head === base ? { ok: true as const, merged: stamped } : merge3(base, head, stamped);
      stamped = merged.ok ? expectedSubmission(head, merged.merged, revised) : head;
    }
    const live = languages.filter((lang) =>
      usesEnglishFallback(stamped, lang, ageRule ? 'validation' : undefined),
    );
    if (live.length) result[hash] = live;
  }
  return result;
}

/** Whether the "No translation impact" tick would change anything in this save. */
export function noImpactAvailable(changes: readonly Change[]): boolean {
  return changes.some(({ base, next }) => noImpactApplies(base ?? undefined, next));
}
