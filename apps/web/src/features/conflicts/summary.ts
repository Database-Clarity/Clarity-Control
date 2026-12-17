import { countConflicts, languages, type Lang, type Tooltip } from '@clarity/core';
import { changeKey, draftKey, isGlobalKey, type DraftKey } from '../../services/draftKeys';
import type { Drafts } from '../../services/draftStorage';

/** What is still open for one tooltip: marker blocks per language and non-text fields to choose. */
export interface ConflictSummary {
  hash: number;
  /** The stable ID when this is a global. */
  global?: string;
  markers: number;
  byLanguage: Partial<Record<Lang, number>>;
  rows: number;
  total: number;
}

export function markersIn(tooltip: Tooltip): Partial<Record<Lang, number>> {
  const out: Partial<Record<Lang, number>> = {};
  for (const lang of languages) {
    const found = countConflicts(tooltip.text[lang]?.text ?? '');
    if (found > 0) out[lang] = found;
  }
  return out;
}

export function summarize(
  key: DraftKey,
  draft: Tooltip | undefined,
  unresolvedRows: number,
): ConflictSummary {
  const byLanguage = draft ? markersIn(draft) : {};
  const markers = Object.values(byLanguage).reduce((sum, count) => sum + count, 0);
  return {
    ...(isGlobalKey(key) ? { hash: draft?.hash ?? 0, global: key } : { hash: key }),
    markers,
    byLanguage,
    rows: unresolvedRows,
    total: markers + unresolvedRows,
  };
}

/** Every tooltip with something open, from the drafts and the sessions' unresolved rows. */
export function openConflicts(
  drafts: Drafts,
  unresolvedRows: Readonly<Record<DraftKey, number>>,
): ConflictSummary[] {
  return [...new Set([...Object.keys(drafts), ...Object.keys(unresolvedRows)])]
    .map((key) => summarize(draftKey(key), drafts[key]?.next, unresolvedRows[key] ?? 0))
    .filter((summary) => summary.total > 0)
    .sort((a, b) => a.hash - b.hash || String(changeKey(a)).localeCompare(String(changeKey(b))));
}
