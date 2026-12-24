import { enhancedPublishPairs, switchingEnhancedPair } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import type { PendingTooltip } from './model';
import { publishedFor, publishedRows } from './published';

/** Only Review's full publication changes English. Scoped translation rows stay independent. */
export function reviewPairCandidates(entries: readonly PendingTooltip[], data: EditorData | null) {
  if (!data) return [];
  return enhancedPublishPairs.flatMap((pair) => {
    const row = (hash: number) =>
      entries.find((entry) => entry.tooltip.hash === hash && !entry.part && !entry.lane);
    const base = row(pair.base);
    const enhanced = row(pair.enhanced);
    if (!base && !enhanced) return [];
    const english = (entry: PendingTooltip | undefined, hash: number) =>
      (entry?.tooltip ?? data.bundle.tooltips[hash])?.text.en?.text;
    const baseEnglish = english(base, pair.base);
    const enhancedEnglish = english(enhanced, pair.enhanced);
    return switchingEnhancedPair(pair, baseEnglish, enhancedEnglish, undefined)
      ? [
          {
            pair,
            baseEnglish,
            enhancedEnglish,
            hash: pair.enhanced,
            marker: enhanced ? enhanced.pushed : data.bundle.pushed[pair.enhanced],
          },
        ]
      : [];
  });
}

/** Every published text the list needs: its rows', and the other half of a switching pair. */
export function neededTexts(
  entries: readonly PendingTooltip[],
  candidates: ReturnType<typeof reviewPairCandidates>,
) {
  const rows = publishedRows(entries);
  return [...rows, ...candidates.filter(({ hash }) => !rows.some((row) => row.hash === hash))];
}

export function reviewEnhancedPairs(
  candidates: ReturnType<typeof reviewPairCandidates>,
  published: Parameters<typeof publishedFor>[0],
) {
  return candidates.flatMap(({ pair, baseEnglish, enhancedEnglish, hash, marker }) => {
    const live = publishedFor(published, hash, marker);
    // Pending or unavailable comparisons must not let one half through.
    return switchingEnhancedPair(
      pair,
      baseEnglish,
      enhancedEnglish,
      live?.status === 'ready' ? live.tooltip?.text.en?.text : undefined,
    )
      ? [pair]
      : [];
  });
}

export function completePairSelection(
  chosen: PendingTooltip[],
  pairs: ReturnType<typeof reviewEnhancedPairs>,
) {
  for (const { base, enhanced } of pairs) {
    if (
      chosen.some(({ tooltip }) => tooltip.hash === base) !==
      chosen.some(({ tooltip }) => tooltip.hash === enhanced)
    )
      chosen = chosen.filter(({ tooltip }) => tooltip.hash !== base && tooltip.hash !== enhanced);
  }
  return chosen;
}
