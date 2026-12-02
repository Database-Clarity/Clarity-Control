import { languages, type Lang } from '../languages.js';
import { appendEnglishSuccessor } from '../englishSuccessors.js';
import type { LangText, Tooltip } from '../schemas.js';
import { sameFieldValue } from './fields.js';

/**
 * Composing different English with a translation of a later revision must not show it current.
 * Mark only those future sources just outdated; preserve real age gaps and the 90-day fallback.
 * This applies to batch composition and resolution, never ordinary saves.
 */
export function boundTranslationSources(tooltip: Tooltip): Tooltip {
  if (!tooltip.text.en) return tooltip;
  const englishAt = Date.parse(tooltip.text.en.updatedAt);
  const text = { ...tooltip.text };
  for (const lang of languages) {
    const entry = text[lang];
    if (lang !== 'en' && entry?.sourceUpdatedAt && Date.parse(entry.sourceUpdatedAt) > englishAt)
      text[lang] = { ...entry, sourceUpdatedAt: new Date(englishAt - 1).toISOString() };
  }
  return { ...tooltip, text };
}

const sameSource = (a: LangText | undefined, b: LangText | undefined) =>
  a?.sourceUpdatedAt === b?.sourceUpdatedAt && a?.text === b?.text;

/** Install the proposal's source identities on the destination timeline at the accepted event. */
export function reconcileScheduledSources(
  base: Tooltip | null,
  onto: Tooltip | null,
  proposed: Tooltip,
  tooltip: Tooltip,
  effectiveAt?: string,
  composedEnglish = tooltip.text.en,
  sourceHead = onto,
  upcoming = false,
): { ok: true; tooltip: Tooltip } | { ok: false; reason: string; language: Lang } {
  const text = { ...tooltip.text };
  if (composedEnglish) text.en = composedEnglish;
  else delete text.en;
  if (!effectiveAt && !upcoming)
    return { ok: true, tooltip: boundTranslationSources({ ...tooltip, text }) };

  const source = (document: Tooltip | null) => document?.text.en?.updatedAt;
  const destinationSource = source(onto);
  const proposalSource = source(proposed);
  const active = text.en?.updatedAt;
  const from = tooltip.text.en?.updatedAt;
  let englishSuccessors = onto?.englishSuccessors;
  const remember = (revision: string | undefined, at = effectiveAt) => {
    englishSuccessors = appendEnglishSuccessor(englishSuccessors, revision, active, at);
  };
  // The destination may still use the base's source even though Upcoming moved on months ago.
  // Keep the accepted first change on this timeline and date the new transition here.
  for (const [revision, at] of Object.entries(base?.englishSuccessors ?? {})) remember(revision, at);
  remember(destinationSource);
  for (const [revision, at] of Object.entries(proposed.englishSuccessors ?? {}))
    remember(revision, upcoming ? at : effectiveAt);
  remember(source(base));
  const converged =
    proposed.text.en &&
    text.en?.text === proposed.text.en.text &&
    !sameFieldValue('text.en', base?.text.en, proposed.text.en);
  if (!converged) remember(proposalSource);

  for (const lang of languages) {
    if (lang === 'en') continue;
    const entry = text[lang];
    if (!entry) continue;
    const isStaged = !sameSource(entry, onto?.text[lang]) && sameSource(entry, proposed.text[lang]);
    const revision = entry.sourceUpdatedAt;
    if (revision && revision === active) continue;
    if (isStaged && active && revision && (revision === from || (converged && revision === proposalSource))) {
      text[lang] = { ...entry, sourceUpdatedAt: active };
      continue;
    }
    if (revision && (revision === source(sourceHead) || Object.hasOwn(sourceHead?.englishSuccessors ?? {}, revision)))
      remember(revision, sourceHead?.englishSuccessors?.[revision]);
    if (
      isStaged &&
      !upcoming &&
      (!revision || !Object.hasOwn(englishSuccessors ?? {}, revision)) &&
      !sameSource(entry, base?.text[lang])
    )
      return {
        ok: false,
        language: lang,
        reason: `Tooltip ${tooltip.hash}: the staged ${lang} source revision is not recognized. Rebase the batch.`,
      };
  }
  const { englishSuccessors: _untrusted, ...document } = tooltip;
  void _untrusted;
  return { ok: true, tooltip: { ...document, text, ...(englishSuccessors && { englishSuccessors }) } };
}
