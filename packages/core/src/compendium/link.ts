import { setBonusCell } from './setBonus.js';
import { reviewedCompendiumLink, reviewedCompendiumRules } from './reviewed.js';
import { resolveAlias } from '../aliases.js';
import { historicalCategoryKey } from '../categoryKeys.js';
import type { Aliases } from '../aliases.js';
import type { Tooltip } from '../schemas.js';
import {
  compendiumIdentifiers,
  compendiumNameVariants,
  compendiumPreferredTabs,
  isTrackedCompendiumTab,
} from './config.js';
import {
  compendiumIdentifierLookup,
  compendiumSimilarity,
  compendiumMatches,
  combineCompendiumMatches,
  normaliseCompendiumName,
  resolveCompendiumLink,
  snapshotCompendium,
  type CompendiumCandidate,
  type CompendiumMatch,
} from './resolve.js';
import type { CompendiumData } from './types.js';

export interface CompendiumItem {
  hash: number;
  name: string;
  categoryId: string;
  itemName?: string;
  baseHash?: number;
  setName?: string;
  pieceCount?: 2 | 4;
  hiddenFromEditor?: boolean;
  inGameDescription?: string;
}
export interface AutoLinkResult {
  hash: number;
  name: string;
  category: string;
  next?: Tooltip;
  reason: 'linked' | 'ambiguous' | 'unmatched' | 'no-equivalent' | 'alias';
  candidates: CompendiumCandidate[];
}
export function autoLinkCompendium(
  tooltip: Tooltip,
  items: Record<string, CompendiumItem>,
  aliases: Aliases,
  data: CompendiumData,
  now: string,
  tooltips: Record<string, Tooltip> = {},
  // Batch consumers can share their existing alias-family index. Other callers
  // retain the ordinary scan, including callers with mutable catalog inputs.
  indexedFamily?: readonly CompendiumItem[],
): AutoLinkResult {
  const item = items[tooltip.hash];
  const name = item?.name ?? tooltip.custom?.name ?? String(tooltip.hash);
  const category = historicalCategoryKey(
    item?.categoryId ?? tooltip.custom?.categoryId ?? 'unknown',
  );
  const result = { hash: tooltip.hash, name, category, candidates: [] };
  if (resolveAlias(tooltip.hash, aliases) !== tooltip.hash) return { ...result, reason: 'alias' };
  if (item?.hiddenFromEditor || (category === 'armor-mod-general' && /^Set Bonus:/.test(name)))
    return { ...result, reason: 'no-equivalent' };
  if (tooltip.hash <= 3) return { ...result, reason: 'no-equivalent' };
  if (tooltip.compendium) {
    const resolved = resolveCompendiumLink(tooltip.compendium, data);
    if ('row' in resolved) return { ...result, reason: 'linked' };
    return 'candidates' in resolved
      ? { ...result, reason: 'ambiguous', candidates: resolved.candidates }
      : { ...result, reason: 'unmatched' };
  }
  if (reviewedCompendiumRules[tooltip.hash]) {
    const compendium = reviewedCompendiumLink(tooltip, items, aliases, data, now, tooltips);
    return compendium
      ? { ...result, reason: 'linked', next: { ...tooltip, compendium } }
      : { ...result, reason: 'unmatched' };
  }
  if (category === 'armor-set-bonus') {
    if (!item?.setName || !item.pieceCount) return { ...result, reason: 'unmatched' };
    const matches: CompendiumMatch[] = data.tabs
      .filter((tab) => tab.gid === '1287885342' && isTrackedCompendiumTab(tab.name))
      .flatMap((tab) =>
        tab.rows.flatMap((row) => {
          if (
            !compendiumIdentifiers(row.name).some(
              (name) => normaliseCompendiumName(name) === normaliseCompendiumName(item.setName!),
            )
          )
            return [];
          const cell = setBonusCell(row.cell, item.pieceCount!);
          return cell ? [{ tab, row: { ...row, cell }, setBonusPieces: item.pieceCount }] : [];
        }),
      );
    return matches.length === 1
      ? {
          ...result,
          reason: 'linked',
          next: { ...tooltip, compendium: snapshotCompendium(matches[0], now) },
        }
      : {
          ...result,
          reason: matches.length ? 'ambiguous' : 'unmatched',
          candidates: matches.map((match) => ({ ...match, similarity: 1 })),
        };
  }
  const family =
    indexedFamily ??
    Object.values(items).filter((entry) => resolveAlias(entry.hash, aliases) === tooltip.hash);
  const base = item?.baseHash === undefined ? undefined : items[item.baseHash];
  const names = new Set(
    [
      ...compendiumNameVariants(category, name),
      item?.itemName,
      base?.name,
      base?.itemName,
      ...family.flatMap((entry) => [entry.name, entry.itemName]),
    ].filter((value): value is string => !!value),
  );
  const normalized = new Set([...names].map(normaliseCompendiumName));
  const all = compendiumMatches(data);
  const preferred = compendiumPreferredTabs(category, name);
  // Inside a matching index the four identifier passes below become lookups over
  // every row, restricted to the same tab, in the same row order.
  const lookup = compendiumIdentifierLookup(data, all);
  function indexed(gid: string | undefined): CompendiumMatch[] {
    const pick = (map: Map<string, number[]>, keys: Iterable<string>) => {
      const positions = new Set<number>();
      for (const key of keys) for (const position of map.get(key) ?? []) positions.add(position);
      return [...positions]
        .sort((a, b) => a - b)
        .map((position) => all[position])
        .filter(({ tab }) => gid === undefined || tab.gid === gid);
    };
    const direct = pick(lookup!.raw, [name]);
    if (direct.length) return direct;
    const normalizedDirect = pick(lookup!.normalized, [normaliseCompendiumName(name)]);
    if (normalizedDirect.length) return normalizedDirect;
    const exact = pick(lookup!.raw, names);
    return exact.length ? exact : pick(lookup!.normalized, normalized);
  }
  function matches(rows: readonly CompendiumMatch[]): CompendiumMatch[] {
    const direct = rows.filter(({ row }) =>
      compendiumIdentifiers(row.name).some((identifier) => identifier === name),
    );
    if (direct.length) return direct;
    const normalizedName = normaliseCompendiumName(name);
    const normalizedDirect = rows.filter(({ row }) =>
      compendiumIdentifiers(row.name).some(
        (identifier) => normaliseCompendiumName(identifier) === normalizedName,
      ),
    );
    if (normalizedDirect.length) return normalizedDirect;
    const exact = rows.filter(({ row }) =>
      compendiumIdentifiers(row.name).some((identifier) => names.has(identifier)),
    );
    return exact.length
      ? exact
      : rows.filter(({ row }) =>
          compendiumIdentifiers(row.name).some((identifier) =>
            normalized.has(normaliseCompendiumName(identifier)),
          ),
        );
  }
  let found: CompendiumMatch[] = [];
  for (const gid of preferred) {
    found = lookup ? indexed(gid) : matches(all.filter(({ tab }) => tab.gid === gid));
    if (found.length) break;
  }
  if (!found.length) found = lookup ? indexed(undefined) : matches(all);
  if (
    found.length &&
    found.every(
      ({ tab, row }) => tab.gid === found[0].tab.gid && row.nameNorm === found[0].row.nameNorm,
    )
  ) {
    found = all.filter(
      ({ tab, row }) => tab.gid === found[0].tab.gid && row.nameNorm === found[0].row.nameNorm,
    );
  }
  const combined = combineCompendiumMatches(found);
  if (combined)
    return {
      ...result,
      reason: 'linked',
      next: { ...tooltip, compendium: snapshotCompendium(combined, now) },
    };
  const english = tooltip.text.en?.text ?? '';
  const candidates = (found.length ? found : all)
    .map((match) => ({
      ...match,
      similarity: compendiumSimilarity(english, match.row.cell.plain, found.length ? 0 : 0.6),
    }))
    .filter((candidate) => found.length || candidate.similarity >= 0.6)
    .sort(
      (a, b) =>
        b.similarity - a.similarity ||
        a.tab.gid.localeCompare(b.tab.gid) ||
        a.row.rowIndex - b.row.rowIndex,
    )
    .slice(0, 3);
  return {
    ...result,
    reason: found.length
      ? 'ambiguous'
      : category.startsWith('ghost-')
        ? 'no-equivalent'
        : 'unmatched',
    candidates,
  };
}
