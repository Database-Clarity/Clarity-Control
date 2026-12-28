import {
  clearedEnglishMessage,
  clearsEnglish,
  countConflicts,
  emptyEnglishMessage,
  hasTooltipText,
  languageLineIssues,
  languageLineMessage,
  languages,
  maskConflicts,
  merge3,
  resolveAlias,
  validateGlobalAdditions,
  validateTextWithReads,
  validateTooltip,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import { blockEndIssues } from '../../features/editor/blockEnd';
import { languageLabel } from '../../languageLabels';
import { publishedEnglish } from '../publishedEnglish';
import { usesEnglishFallback } from '../translationAge';
import type { EditorData } from '../../stores/data';
import type { Change } from '../api';
import { saveDependencies } from './dependencies';
import { globalIssues, splitGlobals, type SaveIssue } from './globalChanges';
import type { LiveFallback } from './fallback';
import { removedImport, removedImportMessage } from './removedImport';

/** The tooltip with conflict blocks reduced to "mine", so validation sees real text only. */
function withoutMarkers(tooltip: Tooltip): Tooltip {
  if (!languages.some((lang) => countConflicts(tooltip.text[lang]?.text ?? '') > 0)) return tooltip;
  const text: Tooltip['text'] = {};
  for (const lang of languages) {
    const entry = tooltip.text[lang];
    if (entry) text[lang] = { ...entry, text: maskConflicts(entry.text) };
  }
  return { ...tooltip, text };
}

/** One error per language that still carries conflict markers: saving them would publish them. */
export function conflictMarkerIssues(changes: Change[]): SaveIssue[] {
  return changes.flatMap(({ next, global }) =>
    languages.flatMap((lang) => {
      const found = countConflicts(next.text[lang]?.text ?? '');
      return found > 0
        ? [
            {
              severity: 'error' as const,
              message: `${found === 1 ? '1 unresolved conflict' : `${found} unresolved conflicts`} (<<<<<<< markers). Resolve ${found === 1 ? 'it' : 'them'} in the editor before saving.`,
              from: 0,
              to: 0,
              hash: next.hash,
              lang,
              ...(global && { global }),
            },
          ]
        : [];
    }),
  );
}

export const noTooltipYet =
  'This item has no tooltip yet. Add a Compendium link or write English text before saving.';

/**
 * The live form of a tooltip (EXPORT-FALLBACK-VALIDATION): each language in `fallback` holds the
 * English text, which live output exports for it. Validation checks a change's live forms: the
 * draft's after this save (fallback.liveFallback, on the save's own stamps) against the base's
 * (its real stamps), so text whose live form stays the same only blocks when it reads something
 * this save changes, by the usual rule.
 */
export function liveForm(tooltip: Tooltip, fallback: readonly Lang[] | undefined): Tooltip {
  const english = tooltip.text.en;
  if (!fallback?.length || !english) return tooltip;
  const text = { ...tooltip.text };
  for (const lang of fallback) {
    const entry = text[lang];
    if (entry) text[lang] = { ...entry, text: english.text };
  }
  return { ...tooltip, text };
}
const liveBase = (base: Tooltip) =>
  liveForm(
    base,
    languages.filter((lang) => usesEnglishFallback(base, lang)),
  );

export const fallbackNote = (lang: Lang) =>
  `After this save, live ${languageLabel(lang)} output uses the English text: the translation is more than 90 days of English revisions behind.`;

/**
 * An import of a line that English has removed says so, in the server's words. It is an error for
 * English and for a new use. A translation that used it before keeps the published line for now.
 */
function explainRemoved(
  issue: SaveIssue,
  before: Readonly<Record<number, Tooltip>>,
  after: Readonly<Record<number, Tooltip>>,
  data: EditorData,
): SaveIssue {
  const { hash, lang, message } = issue;
  const removed = removedImport(message, before, after, data);
  if (!removed) return issue;
  const isNew =
    removed.usedBy(after[hash]?.text[lang]?.text) &&
    !removed.usedBy(before[hash]?.text[lang]?.text);
  return {
    ...issue,
    message: removedImportMessage(removed.name),
    ...(lang !== 'en' && !isNew && { severity: 'warning' as const }),
  };
}

/**
 * What the edit does to exported lines (core languageLines.ts), against the English it began with.
 * A newer saved English can have settled an issue since: the Worker merges onto it, so that merge
 * decides here too. A conflict and an issue only the merge has are left to the Worker: its answer
 * to a conflict opens the view that settles it, and the English may be a batch's by then.
 */
function exportedLineIssues(base: Tooltip | null, next: Tooltip, saved: Tooltip | undefined) {
  const issues = languageLineIssues(base?.text, next.text);
  if (!issues.length || !base || !saved) return issues;
  const merged = merge3(base, saved, next);
  if (!merged.ok) return [];
  const kept = new Set(
    languageLineIssues(saved.text, merged.merged.text).map((issue) => JSON.stringify(issue)),
  );
  return issues.filter((issue) => kept.has(JSON.stringify(issue)));
}

const batchLineNote =
  'The batch refuses this translation unless the English in the batch matches it.';

export function validateChanges(
  changes: Change[],
  data: EditorData,
  fallback: LiveFallback = {},
  /** Whether this save may clear the English text of a published tooltip. */
  clearing = false,
  /** Tooltips that the batch of this save already has: their English there can be another one. */
  inBatch: readonly number[] = [],
): SaveIssue[] {
  const globals = splitGlobals(changes, data, withoutMarkers);
  const markers = conflictMarkerIssues(changes.filter((change) => change.global));
  if (globals) ({ changes, data } = globals);
  const tooltips = { ...data.bundle.tooltips };
  for (const change of changes) {
    if (resolveAlias(change.hash, data.aliases) !== change.hash) {
      throw new Error(
        `Tooltip ${change.hash} is an alias. Recover its draft into the canonical tooltip first.`,
      );
    }
    tooltips[change.hash] = liveForm(withoutMarkers(change.next), fallback[change.hash]);
  }
  // Restore draft bases for the before snapshot, including recovered drafts and new tooltips.
  const before = { ...data.bundle.tooltips };
  for (const change of changes) {
    if (change.base) {
      const base = withoutMarkers(change.base);
      const saved = before[change.hash];
      if (!saved || languages.some((lang) => saved.text[lang]?.text !== base.text[lang]?.text))
        before[change.hash] = base;
    } else delete before[change.hash];
  }
  Object.assign(tooltips, globals?.after);
  const dependencies = saveDependencies(
    changes,
    before,
    tooltips,
    data,
    fallback,
    globals?.changed,
  );
  const issues = changes.flatMap(({ base, next: unmasked }) => {
    const next = tooltips[unmasked.hash]!;
    const live = base && liveBase(withoutMarkers(base));
    const raw = withoutMarkers(unmasked);
    return [
      ...(next.hash > 3 &&
      base &&
      !hasTooltipText(base) &&
      hasTooltipText(next) &&
      !next.text.en?.text.trim()
        ? [
            {
              hash: next.hash,
              lang: 'en' as const,
              severity: 'error' as const,
              message: 'Write English text before adding translations to this tooltip',
              from: 0,
              to: 0,
            },
          ]
        : []),
      ...conflictMarkerIssues([{ hash: unmasked.hash, base, next: unmasked }]),
      ...exportedLineIssues(
        base && withoutMarkers(base),
        raw,
        data.bundle.tooltips[next.hash],
      ).map((issue) => ({
        hash: next.hash,
        lang: issue.lang,
        severity: inBatch.includes(next.hash) ? ('warning' as const) : ('error' as const),
        message: `${languageLineMessage(issue)}${inBatch.includes(next.hash) ? ` ${batchLineNote}` : ''}`,
        from: 0,
        to: 0,
      })),
      ...languages.flatMap((lang) =>
        blockEndIssues(raw.text[lang]?.text ?? '').map((issue) => ({
          ...issue,
          hash: next.hash,
          lang,
        })),
      ),
      ...validateGlobalAdditions({ base: live, next }, tooltips),
      // An error blocks if the tooltip's text there is edited, or if the text uses something this
      // same save changes (an imported document, a global it mentions): then the save may have
      // caused it. Any other error in unchanged text only warns, so a link-only change on a
      // tooltip with unwritten English is never refused.
      ...validateTooltip(next, (lang) => dependencies.globalsFor(next.hash, lang), live, {
        aliases: data.aliases,
        affectedBy: (reads) => dependencies.affectedBy(reads, next.hash),
      })
        .map((issue) =>
          !base && issue.lang === 'en' && issue.message === emptyEnglishMessage
            ? { ...issue, message: noTooltipYet }
            : clearing &&
                issue.lang === 'en' &&
                issue.message === emptyEnglishMessage &&
                clearsEnglish(base, next) &&
                publishedEnglish(data, next.hash)
              ? { ...issue, severity: 'warning' as const, message: clearedEnglishMessage }
              : issue,
        )
        .filter(
          (issue) =>
            !(
              next.compendium &&
              !hasTooltipText(next) &&
              (!base || !hasTooltipText(base)) &&
              issue.message === noTooltipYet
            ),
        )
        .map((issue) =>
          fallback[next.hash]?.includes(issue.lang)
            ? { ...issue, message: `${issue.message} ${fallbackNote(issue.lang)}` }
            : issue,
        ),
      // A translation edited in a language that still falls back (a markup-only edit keeps its
      // stamps) is not live, but is checked as edited text, as before.
      ...(fallback[next.hash] ?? [])
        .filter((lang) => base && raw.text[lang]?.text !== withoutMarkers(base).text[lang]?.text)
        .flatMap((lang) =>
          validateTextWithReads(
            raw.text[lang]?.text ?? '',
            lang,
            dependencies.globalsFor(next.hash, lang),
            false,
            next.hash,
            data.aliases,
          ).issues.map((issue) => ({ ...issue, hash: next.hash, lang })),
        ),
    ];
  });
  return [
    ...issues.map((issue) => explainRemoved(issue, before, tooltips, data)),
    ...dependencies.outsideIssues(),
    ...markers,
    ...(globals ? globalIssues(globals, tooltips, data, dependencies.globalsFor) : []),
  ];
}
