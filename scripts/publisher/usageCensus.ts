import type { AliasItems } from '../../packages/core/src/index.js';
import { bundleGlobalUsages } from '../../apps/web/src/features/globals/usages.js';

type Data = Parameters<typeof bundleGlobalUsages>[0];
type Entries = Parameters<typeof bundleGlobalUsages>[1];
let lastCensus:
  { items: AliasItems; key: string; usages: ReturnType<typeof bundleGlobalUsages> } | undefined;

/**
 * Which texts use each global. One run builds the bundle up to three times, mostly from the same
 * texts, so the last answer stands while every input is the same. `tooltips` holds the path and
 * blob of each tooltip file: the same blobs are the same texts.
 */
export function usageCensus(data: Data, entries: Entries, tooltips: [string, string][]) {
  const key = JSON.stringify([tooltips, data.aliases, data.bundle.aliasGroups ?? null, entries]);
  if (lastCensus?.key !== key || lastCensus.items !== data.items)
    lastCensus = { items: data.items, key, usages: bundleGlobalUsages(data, entries) };
  return lastCensus.usages;
}
