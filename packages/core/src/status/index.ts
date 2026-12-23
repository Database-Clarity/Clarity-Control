import { resolveAlias, type Aliases } from '../aliases.js';
import { historicalCategoryKey } from '../categoryKeys.js';
import { usesEnglishFallback } from '../exportLegacy.js';
import { firstEnglishChange } from '../translationAge.js';
import { languages, type Lang } from '../languages.js';
import { showcaseTooltipHash } from '../markup/showcase.js';
import { numberTokens } from '../numbers/map.js';
import type { Tooltip } from '../schemas.js';

export interface DriftEntry {
  tooltip: Tooltip;
  /** The game's current name and description, and which of them differ from the snapshot. */
  name: string;
  description: string;
  renamed: boolean;
  rewritten: boolean;
}

export function bungieDrift(
  tooltips: readonly Tooltip[],
  items: Readonly<Record<string, { name: string; inGameDescription: string }>>,
  aliases: Aliases = {},
): {
  changed: DriftEntry[];
  /** Tooltips with English text and no stored name or description: a change to it goes unseen. */
  missingSnapshots: number;
} {
  const changed: DriftEntry[] = [];
  let missingSnapshots = 0;
  for (const tooltip of tooltips) {
    if (tooltip.hash === showcaseTooltipHash) continue;
    if (resolveAlias(tooltip.hash, aliases) !== tooltip.hash) continue;
    const item = items[tooltip.hash];
    if (!item) continue;
    const snapshot = tooltip.bungieSnapshot;
    if (snapshot?.name === undefined && tooltip.text.en?.text.trim()) missingSnapshots++;
    if (!snapshot) continue;
    const { name, inGameDescription: description } = item;
    const renamed = snapshot.name !== undefined && snapshot.name !== name;
    const rewritten = snapshot.description !== description;
    if (renamed || rewritten) changed.push({ tooltip, name, description, renamed, rewritten });
  }
  changed.sort((a, b) => a.tooltip.hash - b.tooltip.hash);
  return { changed, missingSnapshots };
}

export interface OutdatedTranslation {
  tooltip: Tooltip;
  language: Lang;
  sourceUpdatedAt: string;
  ageMs: number;
  exportedInEnglish: boolean;
}

export function outdatedTranslations(
  tooltips: readonly Tooltip[],
  selectedLanguages: readonly Lang[] = languages,
  aliases: Aliases = {},
): OutdatedTranslation[] {
  const selected = new Set(selectedLanguages);
  const entries: OutdatedTranslation[] = [];
  for (const tooltip of tooltips) {
    if (resolveAlias(tooltip.hash, aliases) !== tooltip.hash || !tooltip.text.en) continue;
    for (const language of languages) {
      if (language === 'en' || !selected.has(language)) continue;
      const sourceUpdatedAt = tooltip.text[language]?.sourceUpdatedAt;
      if (!sourceUpdatedAt) continue;
      const ageMs = Date.parse(tooltip.text.en.updatedAt) - Date.parse(sourceUpdatedAt);
      if (ageMs > 0) {
        entries.push({
          tooltip,
          language,
          sourceUpdatedAt,
          ageMs,
          exportedInEnglish: usesEnglishFallback(tooltip, language),
        });
      }
    }
  }
  return entries.sort(
    (a, b) =>
      b.ageMs - a.ageMs || a.tooltip.hash - b.tooltip.hash || a.language.localeCompare(b.language),
  );
}

export type TranslationState = 'missing' | 'outdated' | 'current';

export interface TranslationQueueEntry {
  tooltip: Tooltip;
  language: Lang;
  state: TranslationState;
  /** Removed English numbers still referenced by this translation. */
  reason?: 'numbers';
  /**
   * Only for `outdated`: English revision gap in ms (0 when only numbers are flagged). By the
   * translation age rule, the time since English first changed.
   */
  ageMs?: number;
  /** Only for `outdated`: the English revision the translation was based on, when known. */
  sourceUpdatedAt?: string;
  /** Only for `outdated`: English is exported instead (stale source or an unfreezable number). */
  exportedInEnglish?: boolean;
}

const stateRank: Record<TranslationState, number> = { outdated: 0, missing: 1, current: 2 };

/**
 * Every tooltip × selected non-English language with its translation state.
 * `missing` = English exists but there is no saved translation; `outdated` has an older source
 * revision or references a removed English number. Everything else (including translations without
 * a known source revision) is `current`. Aliases, archived tooltips, and tooltips without English
 * text are never listed.
 * Order: outdated (largest gap first), then missing, then current; ties by hash, language.
 */
export function translationQueue(
  tooltips: readonly Tooltip[],
  selectedLanguages: readonly Lang[] = languages,
  aliases: Aliases = {},
  at?: number,
): TranslationQueueEntry[] {
  const selected = new Set(selectedLanguages);
  const entries: TranslationQueueEntry[] = [];
  for (const tooltip of tooltips) {
    if (!isTranslatable(tooltip, aliases)) continue;
    for (const language of languages) {
      if (language === 'en' || !selected.has(language)) continue;
      entries.push({ tooltip, language, ...translationStateOf(tooltip, language, at) });
    }
  }
  return entries.sort(
    (a, b) =>
      stateRank[a.state] - stateRank[b.state] ||
      (b.ageMs ?? 0) - (a.ageMs ?? 0) ||
      a.tooltip.hash - b.tooltip.hash ||
      a.language.localeCompare(b.language),
  );
}

/** Whether a tooltip can be translated at all: canonical, live, and with English text. */
export function isTranslatable(tooltip: Tooltip, aliases: Aliases = {}): boolean {
  return (
    tooltip.hash !== showcaseTooltipHash &&
    resolveAlias(tooltip.hash, aliases) === tooltip.hash &&
    !!tooltip.text.en?.text.trim() &&
    !tooltip.archive
  );
}

/**
 * The state of one translatable tooltip in one non-English language (see `translationQueue`).
 * Call only for tooltips that pass `isTranslatable`.
 */
export function translationStateOf(
  tooltip: Tooltip,
  language: Lang,
  at?: number,
): Omit<TranslationQueueEntry, 'tooltip' | 'language'> {
  const english = tooltip.text.en!;
  const translation = tooltip.text[language];
  if (!translation) return { state: 'missing' };
  const sourceUpdatedAt = translation.sourceUpdatedAt;
  const ageMs = sourceUpdatedAt ? Date.parse(english.updatedAt) - Date.parse(sourceUpdatedAt) : 0;
  const changed = at === undefined ? undefined : firstEnglishChange(english, sourceUpdatedAt);
  const retired = english.numbers?.retired;
  const removedNumbers =
    retired &&
    numberTokens(translation.text).some(({ id }) => id !== undefined && Object.hasOwn(retired, id));
  if (removedNumbers || ageMs > 0 || changed !== undefined)
    return {
      state: 'outdated',
      ...(removedNumbers ? { reason: 'numbers' as const } : {}),
      ageMs: Math.max(0, at !== undefined && changed !== undefined ? at - changed : ageMs),
      sourceUpdatedAt,
      exportedInEnglish: usesEnglishFallback(tooltip, language, at),
    };
  return { state: 'current' };
}

/**
 * Real custom tooltips use the reserved hashes 1-3, which are never tracked. A custom override on a
 * manifest hash comes from switching an attachment between categories, so its authored text still
 * has to surface in Archive when the item leaves the manifest.
 */
const attachmentSwitchCategories: ReadonlySet<string> = new Set([
  'weapon-attachment',
  'attachment-effect',
]);

export interface ArchiveItem {
  categoryId: string;
  baseHash?: number;
  enhancedHash?: number;
  enhancedHashes?: number[];
}

/** Pure detection only: absence never writes archival metadata. */
export function removedFromManifest(
  tooltips: readonly Tooltip[],
  items: Readonly<Record<string, ArchiveItem>> | null | undefined,
  aliases: Aliases = {},
  inactiveHashes: ReadonlySet<number> = new Set(),
): { paused: boolean; removed: Tooltip[]; returned: Tooltip[] } {
  if (!items || !Object.keys(items).length) return { paused: true, removed: [], returned: [] };
  const presentMembers = new Set<number>();
  for (const [hash, item] of Object.entries(items)) {
    presentMembers.add(resolveAlias(Number(hash), aliases));
    for (const member of [item.baseHash, item.enhancedHash, ...(item.enhancedHashes ?? [])]) {
      if (member !== undefined) presentMembers.add(member);
    }
  }
  const tracked = tooltips.filter(
    (tooltip) =>
      tooltip.hash > 3 &&
      (!tooltip.custom ||
        attachmentSwitchCategories.has(historicalCategoryKey(tooltip.custom.categoryId))) &&
      !inactiveHashes.has(tooltip.hash) &&
      items[tooltip.hash]?.categoryId !== 'inactive-placeholder' &&
      tooltip.archive?.lastSeen.categoryId !== 'inactive-placeholder',
  );
  const missing = tracked.filter(
    (tooltip) =>
      !items[tooltip.hash] &&
      !presentMembers.has(tooltip.hash) &&
      !presentMembers.has(resolveAlias(tooltip.hash, aliases)),
  );
  // Previously confirmed removals are not a new simultaneous disappearance.
  const newlyMissing = missing.filter((tooltip) => !tooltip.archive);
  if (newlyMissing.length > tracked.length * 0.05)
    return { paused: true, removed: [], returned: [] };
  return {
    paused: false,
    removed: missing,
    returned: tracked.filter((tooltip) => tooltip.archive && items[tooltip.hash]),
  };
}
