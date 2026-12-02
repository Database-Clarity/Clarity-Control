import { resolveAlias, type Aliases } from '../aliases.js';
import { historicalCategoryKey } from '../categoryKeys.js';
import { usesEnglishFallback } from '../exportLegacy.js';
import { languages, type Lang } from '../languages.js';
import { showcaseTooltipHash } from '../markup/showcase.js';
import { numberTokens } from '../numbers/map.js';
import type { Tooltip } from '../schemas.js';
import { translationAge } from '../translationAge.js';

export interface DriftEntry {
  tooltip: Tooltip;
  description: string;
}

export function bungieDrift(
  tooltips: readonly Tooltip[],
  items: Readonly<Record<string, { inGameDescription: string }>>,
  aliases: Aliases = {},
): { changed: DriftEntry[]; missingSnapshots: number } {
  const changed: DriftEntry[] = [];
  let missingSnapshots = 0;
  for (const tooltip of tooltips) {
    if (resolveAlias(tooltip.hash, aliases) !== tooltip.hash) continue;
    const item = items[tooltip.hash];
    if (!item) continue;
    if (!tooltip.bungieSnapshot) missingSnapshots++;
    else if (tooltip.bungieSnapshot.description !== item.inGameDescription) {
      changed.push({ tooltip, description: item.inGameDescription });
    }
  }
  changed.sort((a, b) => a.tooltip.hash - b.tooltip.hash);
  return { changed, missingSnapshots };
}

export interface OutdatedTranslation {
  tooltip: Tooltip;
  language: Lang;
  sourceUpdatedAt: string;
  ageMs?: number;
  deadline?: number;
  exportedInEnglish?: boolean;
}

export function outdatedTranslations(
  tooltips: readonly Tooltip[],
  selectedLanguages: readonly Lang[] = languages,
  aliases: Aliases = {},
  evaluationAt?: number,
): OutdatedTranslation[] {
  const selected = new Set(selectedLanguages);
  const entries: OutdatedTranslation[] = [];
  for (const tooltip of tooltips) {
    if (resolveAlias(tooltip.hash, aliases) !== tooltip.hash || !tooltip.text.en) continue;
    for (const language of languages) {
      if (language === 'en' || !selected.has(language)) continue;
      const sourceUpdatedAt = tooltip.text[language]?.sourceUpdatedAt;
      if (!sourceUpdatedAt) continue;
      if (Date.parse(tooltip.text.en.updatedAt) > Date.parse(sourceUpdatedAt)) {
        const state = translationStateOf(tooltip, language, evaluationAt);
        entries.push({
          tooltip,
          language,
          sourceUpdatedAt,
          ageMs: state.ageMs,
          ...(state.deadline !== undefined && { deadline: state.deadline }),
          exportedInEnglish: state.exportedInEnglish,
        });
      }
    }
  }
  return entries.sort(
    (a, b) =>
      (b.ageMs ?? -1) - (a.ageMs ?? -1) ||
      a.tooltip.hash - b.tooltip.hash ||
      a.language.localeCompare(b.language),
  );
}

export type TranslationState = 'missing' | 'outdated' | 'current';

export interface TranslationQueueEntry {
  tooltip: Tooltip;
  language: Lang;
  state: TranslationState;
  /** Removed English numbers still referenced by this translation. */
  reason?: 'numbers';
  /** Elapsed time since the first English change after this source, when known. */
  ageMs?: number;
  /** The translation is eligible for timed fallback strictly after this UTC instant. */
  deadline?: number;
  ageUnknown?: true;
  /** Only for `outdated`: the English revision the translation was based on, when known. */
  sourceUpdatedAt?: string;
  /** An unfreezable retired number makes the next publication use English. */
  numberFallback?: true;
  /** The pre-fence resolver's inferred output. After cut-over, use the bundle's committed flags. */
  exportedInEnglish?: boolean;
}

const stateRank: Record<TranslationState, number> = { outdated: 0, missing: 1, current: 2 };

/**
 * Every tooltip × selected non-English language with its translation state.
 * `missing` = English exists but there is no saved translation; `outdated` has an older source
 * revision or references a removed English number. Everything else (including translations without
 * a known source revision) is `current`. Aliases, archived tooltips, and tooltips without English
 * text are never listed.
 * Order: outdated (longest elapsed age first), then missing, then current; ties by hash, language.
 */
export function translationQueue(
  tooltips: readonly Tooltip[],
  selectedLanguages: readonly Lang[] = languages,
  aliases: Aliases = {},
  evaluationAt?: number,
): TranslationQueueEntry[] {
  const selected = new Set(selectedLanguages);
  const entries: TranslationQueueEntry[] = [];
  for (const tooltip of tooltips) {
    if (!isTranslatable(tooltip, aliases)) continue;
    for (const language of languages) {
      if (language === 'en' || !selected.has(language)) continue;
      entries.push({ tooltip, language, ...translationStateOf(tooltip, language, evaluationAt) });
    }
  }
  return entries.sort(
    (a, b) =>
      stateRank[a.state] - stateRank[b.state] ||
      (b.ageMs ?? -1) - (a.ageMs ?? -1) ||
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
  evaluationAt?: number,
): Omit<TranslationQueueEntry, 'tooltip' | 'language'> {
  const english = tooltip.text.en!;
  const translation = tooltip.text[language];
  if (!translation) return { state: 'missing' };
  const sourceUpdatedAt = translation.sourceUpdatedAt;
  const behind = !!sourceUpdatedAt && Date.parse(english.updatedAt) > Date.parse(sourceUpdatedAt);
  const retired = english.numbers?.retired;
  const removedNumbers =
    retired &&
    numberTokens(translation.text).some(({ id }) => id !== undefined && Object.hasOwn(retired, id));
  if (evaluationAt === undefined) {
    if (!removedNumbers && !behind) return { state: 'current' };
    return {
      state: 'outdated',
      ...(removedNumbers ? { reason: 'numbers' as const } : {}),
      ageMs: behind ? Date.parse(english.updatedAt) - Date.parse(sourceUpdatedAt) : 0,
      sourceUpdatedAt,
      exportedInEnglish: usesEnglishFallback(tooltip, language),
    };
  }
  const age = translationAge(
    english.updatedAt,
    sourceUpdatedAt,
    tooltip.englishSuccessors,
    evaluationAt,
  );
  if (removedNumbers || behind || age)
    return {
      state: 'outdated',
      ...(removedNumbers ? { reason: 'numbers' as const } : {}),
      sourceUpdatedAt,
      ...(age ? { ageMs: age.elapsedMs, deadline: age.deadline } : {}),
      ...((behind || !sourceUpdatedAt) && !age ? { ageUnknown: true as const } : {}),
      ...(usesEnglishFallback(tooltip, language, 'validation')
        ? { numberFallback: true as const }
        : {}),
    };
  return sourceUpdatedAt ? { state: 'current' } : { state: 'current', ageUnknown: true };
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
