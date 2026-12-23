import { baseEnhancedPublishMessage } from './markup/baseEnhanced.js';
import { historicalCategoryKey } from './categoryKeys.js';
import { lowerConsumerMarkup } from './markup/braces.js';
import { languages } from './languages.js';
import type { LegacyCatalog, LegacyFacts, LegacyMetadata, LegacyPerk } from './legacy.js';
import {
  isTextlessDescription,
  tooltipSchema,
  type Tooltip,
  type TooltipInput,
} from './schemas.js';
import { resolveAlias, type Aliases } from './aliases.js';
import { associationHash, projectAssociations, type AssociationInput } from './associations.js';
import type { AliasGroups } from './aliasGroups.js';
import { validateTextWithReads } from './validation/index.js';
import { numberTokens, numberValues, resolveNumberTokens } from './numbers/map.js';
import { validateNumberTooltip } from './validation/numbers.js';
import { translationMaxAge, translationTooOld } from './translationAge.js';
import {
  bindInPlaceLocalVariables,
  globalsInPlaceLibraryText,
  MissingGlobalTranslation,
  protectCommentedGlobalImports,
  resolveGlobalsInPlace,
  type GlobalsInPlaceOptions,
} from './globals/inPlace.js';

function exportFacts(facts: LegacyFacts | undefined): Partial<LegacyFacts> {
  if (!facts) return {};
  return {
    name: facts.name,
    type: facts.type,
    ...(facts.isEnhancedOrigin ? { isEnhancedOrigin: true } : {}),
    ...(facts.itemHash === undefined ? {} : { itemHash: facts.itemHash }),
    ...(facts.itemName === undefined ? {} : { itemName: facts.itemName }),
  };
}

export { translationMaxAge };
/**
 * Whether a translation is exported as the English text instead of its own (stale-translation
 * fallback). `at` is the moment the translation age rule judges; without it, the older rule: the
 * gap between the two English revisions.
 */
export function usesEnglishFallback(
  tooltip: Tooltip,
  language: keyof Tooltip['text'],
  at?: number,
): boolean {
  const english = tooltip.text.en;
  const translation = tooltip.text[language];
  return Boolean(
    language !== 'en' &&
    english &&
    english.text.trim() !== '' &&
    translation &&
    ((at === undefined
      ? translation.sourceUpdatedAt !== undefined &&
        Date.parse(english.updatedAt) - Date.parse(translation.sourceUpdatedAt) > translationMaxAge
      : translationTooOld(english, translation.sourceUpdatedAt, at)) ||
      (translation.text.includes('#{=') &&
        numberTokens(translation.text).some((token) => {
          const retired = token.id === undefined ? undefined : english.numbers?.retired[token.id];
          return (
            retired === null || (typeof retired === 'object' && retired.fallback.includes(language))
          );
        }))),
  );
}
export type LegacyEntry = LegacyMetadata &
  Pick<LegacyPerk, 'hash' | 'editor'> &
  Partial<LegacyFacts> & {
    associated?: AssociationInput[];
  };
/** An alias references its canonical tooltip; it carries only its own catalog facts, if any. */
export type LegacyAliasStub = Partial<LegacyFacts> & {
  hash: number;
  aliasOf: number;
  aliasKind: 'sandbox' | 'frame' | 'name';
};
export type LegacyExportEntry = LegacyEntry | LegacyAliasStub;

export function isLegacyAliasStub(entry: LegacyExportEntry): entry is LegacyAliasStub {
  return 'aliasOf' in entry;
}

/** The stub exportLegacy writes for alias `alias` (facts from the catalog; frames require them). */
function aliasStub(
  alias: string,
  aliases: Aliases,
  catalog: LegacyCatalog | undefined,
): LegacyAliasStub | undefined {
  const entry = aliases[alias];
  if (!entry) return undefined;
  const facts = catalog?.[alias];
  if (catalog && (entry.kind === 'frame' || entry.kind === 'name') && !facts) {
    throw new Error(`Missing manifest facts for ${entry.kind} alias ${alias}`);
  }
  return {
    hash: Number(alias),
    aliasOf: resolveAlias(Number(alias), aliases),
    aliasKind: entry.kind,
    ...exportFacts(facts),
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/**
 * Until its own first publish, a member a maintainer removed from an alias group keeps its live
 * stub, and stubs that resolve through it keep reading the entry that stub shows: unrelated
 * publishes never leave a window without its text (root 2026-11-23). That entry is not always the
 * group it was removed from: it may have left a group it joined before that group's entry
 * published. Only a removed member whose live row is still its name stub qualifies, and
 * mergeLivePerks writes no stub without a live target record.
 */
function withUnpublishedRemovals(
  aliases: Aliases,
  removed: AliasGroups['removed'],
  live: Readonly<Record<string, unknown>>,
  entries: Readonly<Record<string, LegacyExportEntry>>,
  catalog: LegacyCatalog | undefined,
): Aliases {
  const view: Aliases = { ...aliases };
  for (const hash of Object.keys(removed ?? {})) {
    const row = live[hash];
    if (!isRecord(row) || row.aliasKind !== 'name') continue;
    if (Object.hasOwn(entries, hash) || Object.hasOwn(aliases, hash)) continue;
    const shown = Number(row.aliasOf);
    // Never block a publish over a retained stub: no manifest facts, or a pointer back to itself.
    if ((catalog && !catalog[hash]) || resolveAlias(shown, view) === Number(hash)) continue;
    view[hash] = { to: shown, kind: 'name' };
  }
  return view;
}

/**
 * Grouped perks whose live row still shows another published text than the entry they now resolve
 * to: their own, or their former main entry's. Each maps to the hash whose text its row shows.
 */
export function waitingRows(
  aliases: Aliases,
  live: Readonly<Record<string, unknown>>,
): Map<number, number> {
  const waiting = new Map<number, number>();
  for (const [key, { kind }] of Object.entries(aliases)) {
    const row = live[key];
    if (!isRecord(row) || (kind !== 'name' && row.aliasKind !== 'name')) continue;
    const shown = 'aliasOf' in row ? Number(row.aliasOf) : Number(key);
    if (shown !== resolveAlias(Number(key), aliases)) waiting.set(Number(key), shown);
  }
  return waiting;
}

/**
 * Whether a live row stays byte-identical, because it is, or resolves through, a perk that
 * - no longer fits its group (composeAliases leaves it out): it keeps its former main entry's text
 *   until a maintainer takes it out of the group or it publishes its own, or
 * - waits for its new main entry (waitingRows), which this publish does not export. Only a publish
 *   of that entry, which Review lists, changes what apps show for the perk.
 */
function keptRows(
  groups: AliasGroups['groups'] | undefined,
  /** The saved groups' aliases: they alone say which entry a perk waits for. */
  aliases: Aliases,
  /** Those with the members that left a group but keep its stub: what hangs off a kept row. */
  shown: Aliases,
  live: Readonly<Record<string, unknown>>,
  entries: Readonly<Record<string, unknown>>,
  merged: Readonly<Record<string, unknown>>,
): (key: string) => boolean {
  const kept = new Set(
    Object.entries(groups ?? {}).flatMap(([main, { members }]) =>
      members.filter(
        (hash) =>
          hash !== Number(main) &&
          (aliases[hash]?.kind !== 'name' || aliases[hash].to !== Number(main)),
      ),
    ),
  );
  for (const [hash, text] of waitingRows(aliases, live)) {
    const main = resolveAlias(hash, aliases);
    if (Object.hasOwn(entries, main)) continue;
    kept.add(hash);
    // A sandbox pick of the perk names the new main entry directly: its pointer waits too.
    for (const [key, pointer] of Object.entries(live))
      if (
        isRecord(pointer) &&
        pointer.aliasOf === text &&
        resolveAlias(Number(key), aliases) === main
      )
        kept.add(Number(key));
    // A new main entry keeps its pointer to the former one until its own first publish.
    const row = live[main];
    if (isRecord(row) && row.aliasKind === 'name' && row.aliasOf === hash) kept.add(main);
  }
  return (key) => {
    const row = live[key];
    if (!kept.size || !isRecord(row)) return false;
    const target = 'aliasOf' in row ? merged[String(row.aliasOf)] : row;
    if (!isRecord(target) || 'aliasOf' in target) return false;
    let hash: number | undefined = Number(key);
    while (hash !== undefined && !kept.has(hash)) hash = shown[hash]?.to;
    return hash !== undefined;
  };
}

/** The hash whose text a live pointer shows, through other pointers; none if it ends nowhere. */
function shownText(
  row: Record<string, unknown>,
  merged: Readonly<Record<string, unknown>>,
): number | undefined {
  const seen = new Set<unknown>();
  let hash = row.aliasOf;
  for (;;) {
    const target = merged[String(hash)];
    if (!isRecord(target) || seen.has(hash)) return undefined;
    if (!('aliasOf' in target)) return Number(hash);
    seen.add(hash);
    hash = target.aliasOf;
  }
}

/**
 * Whether a live stub outlives a recompute that has no stub for it: the game's item list (the
 * catalog) no longer has the perk, the entry whose text it shows, or the one it goes through. Only a
 * reviewed removal takes such a row out. A sandbox perk has no catalog entry of its own.
 */
function lostStub(
  key: string,
  row: unknown,
  merged: Readonly<Record<string, unknown>>,
  { aliases, catalog }: { aliases: Aliases; catalog: LegacyCatalog },
): boolean {
  if (!isRecord(row) || row.aliasOf === undefined) return false;
  return (
    shownText(row, merged) !== undefined &&
    ((row.aliasKind !== 'sandbox' && !catalog[key]) ||
      !catalog[String(row.aliasOf)] ||
      (!!aliases[key] && !catalog[aliases[key].to]))
  );
}

/**
 * The live perks after an export (root 2026-11-13): exported entries replace their keys, and every
 * key the sandbox picks file names (`picks`: picks, "no tooltip", and undone tombstones) is
 * RECOMPUTED from `aliases` (the generator's plus the picks, core mergeSandboxPointers): the pick's
 * stub if picked, else the generator's own stub for that key if it has one, else absent. A stub is
 * written only while its target is a live canonical record (as exportLegacy writes stubs only for
 * exported tooltips); a key that holds its own tooltip record is never touched. Keys the file does
 * not name are untouched, so without a picks file this is `{ ...live, ...entries }`, v2's bytes.
 */
export function mergeLivePerks(
  live: Readonly<Record<string, unknown>>,
  entries: Readonly<Record<string, LegacyExportEntry>>,
  picks?: { keys: Iterable<string>; aliases: Aliases; catalog?: LegacyCatalog },
  groups?: { aliases: Aliases; catalog: LegacyCatalog },
  /** The alias group config's removed members (see withUnpublishedRemovals). */
  removed?: AliasGroups['removed'],
  /** The alias group config's groups (see keptRows). */
  grouped?: AliasGroups['groups'],
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...live, ...entries };
  const current = () => groups?.aliases ?? picks?.aliases ?? {};
  const composed = current();
  if (removed) {
    const keep = <T extends { aliases: Aliases; catalog?: LegacyCatalog }>(view: T): T => ({
      ...view,
      aliases: withUnpublishedRemovals(view.aliases, removed, live, entries, view.catalog),
    });
    picks &&= keep(picks);
    groups &&= keep(groups);
  }
  const keeps = keptRows(grouped, composed, current(), live, entries, merged);
  for (const key of picks?.keys ?? []) {
    if (Object.hasOwn(entries, key) || keeps(key)) continue;
    const current = merged[key];
    if (isRecord(current) && !('aliasOf' in current)) continue;
    const stub = aliasStub(key, picks!.aliases, picks!.catalog);
    const target = stub && merged[String(stub.aliasOf)];
    if (stub && isRecord(target) && !('aliasOf' in target)) merged[key] = stub;
    else delete merged[key];
  }
  // Only an explicit group snapshot enables name reconciliation. Ungroup leaves an empty
  // config, so former name stubs disappear until a reviewed export restores their own text.
  // Never restore archived/draft text, or flatten an obsolete stub into an authored record.
  if (groups) {
    const keys = new Set([
      ...Object.keys(live).filter((key) => {
        const entry = live[key];
        return (
          isRecord(entry) &&
          'aliasOf' in entry &&
          (entry.aliasKind === 'name' ||
            (groups.aliases[key] && resolveAlias(Number(key), groups.aliases) !== entry.aliasOf))
        );
      }),
      ...Object.keys(groups.aliases).filter((key) => groups.aliases[key]?.kind === 'name'),
    ]);
    const unmatched: string[] = [];
    for (const key of keys) {
      if (Object.hasOwn(entries, key) || keeps(key)) continue;
      const stub = aliasStub(key, groups.aliases, groups.catalog);
      const target = stub && merged[String(stub.aliasOf)];
      if (stub && isRecord(target) && !('aliasOf' in target)) merged[key] = stub;
      else unmatched.push(key);
    }
    const lost = new Set(unmatched.filter((key) => lostStub(key, merged[key], merged, groups)));
    // A pointer of a perk Bungie removed whose entry became a pointer in this publish follows it,
    // as every pointer shows its entry's text. Only its own published removal takes it out.
    for (const [key, row] of Object.entries(merged)) {
      if (!isRecord(row) || row.aliasOf === undefined) continue;
      if (groups.catalog[key] && !lost.has(key)) continue;
      const shown = shownText(row, merged);
      if (shown !== undefined && shown !== row.aliasOf) merged[key] = { ...row, aliasOf: shown };
    }
    for (const key of unmatched) if (!lost.has(key)) delete merged[key];
  }
  return merged;
}

export interface LegacyExportOptions {
  globalsInPlace?: GlobalsInPlaceOptions;
  /** Review uses the same resolved language and globals, with authored presentation intact. */
  preserveMarkupForPreview?: boolean;
  /** Set only after the publishing target and its bound TEST engine have been verified. */
  testNativeBaseEnhanced?: boolean;
  /** The proof uses the same selected source and fallback flag, with shared references intact. */
  preserveGlobalReferencesForProof?: boolean;
  onGlobalsFallback?: (hash: number, fallback: MissingGlobalTranslation) => void;
}

export function exportLegacy(
  tooltips: readonly TooltipInput[],
  now: number,
  catalog?: LegacyCatalog,
  aliases: Aliases = {},
  options?: LegacyExportOptions,
): Record<string, LegacyExportEntry> {
  if (!Number.isFinite(now) || now < 0 || !Number.isInteger(now)) {
    throw new TypeError('now must be nonnegative integer epoch milliseconds');
  }
  const entries: Record<string, LegacyExportEntry> = {};
  const canonical: Record<string, LegacyEntry> = {};
  const omitted = new Set<number>();
  const holdNativeMarkup = !options?.preserveMarkupForPreview && !options?.testNativeBaseEnhanced;
  for (const input of tooltips) {
    const tooltip = tooltipSchema.parse(input);
    const numberIssue = validateNumberTooltip(tooltip)[0];
    if (numberIssue)
      throw new Error(`Tooltip ${tooltip.hash} (${numberIssue.lang}): ${numberIssue.message}`);
    // Reserved global libraries are required converter inputs, even when a library is empty.
    if (isTextlessDescription(tooltip)) {
      omitted.add(tooltip.hash);
      continue;
    }
    // Native variant publication requires the verified TEST converter.
    if (
      holdNativeMarkup &&
      Object.values(tooltip.text).some((translation) => translation?.text.includes('{{'))
    ) {
      throw new Error(baseEnhancedPublishMessage);
    }
    if (resolveAlias(tooltip.hash, aliases) !== tooltip.hash) {
      throw new Error(`Alias ${tooltip.hash} cannot have its own tooltip`);
    }
    if (canonical[tooltip.hash]) throw new Error(`Duplicate tooltip hash: ${tooltip.hash}`);
    const english = tooltip.text.en;
    const editor: LegacyEntry['editor'] = {};
    const shared = options?.globalsInPlace;
    const libraryText = shared ? globalsInPlaceLibraryText(tooltip.hash) : undefined;
    const descriptions: NonNullable<LegacyEntry['updateTracker']>['descriptions'] = {
      ...tooltip.legacy?.updateTracker?.descriptions,
    };
    for (const language of languages) {
      const translation = tooltip.text[language];
      if (!translation) continue;
      const rule = language === 'en' ? undefined : shared?.translationAge?.(tooltip.hash, language);
      const globals = rule?.options ?? shared;
      let englishFallback = usesEnglishFallback(tooltip, language, rule?.at);
      let exported = englishFallback && english ? english : translation;
      // Lower element-tagged text and delimited variables for the converter. Keep the
      // enhanced arrow marker through variant selection so it renders independently of globals.
      let resolved =
        exported.text.includes('#{=') && english
          ? resolveNumberTokens(exported.text, numberValues(english, language))
          : exported.text;
      if (libraryText === undefined) {
        let source = resolved;
        if (globals) {
          try {
            try {
              // Text that goes out in English reads the shared texts in English as well.
              source = resolveGlobalsInPlace(
                resolved,
                rule && englishFallback ? 'en' : language,
                globals,
              );
              if (language !== 'en' && !englishFallback) {
                const imported = globals.importFallback?.(source, language);
                if (imported) throw imported;
              }
            } catch (cause) {
              if (
                !(cause instanceof MissingGlobalTranslation) ||
                language === 'en' ||
                !english?.text.trim()
              )
                throw cause;
              englishFallback = true;
              exported = english;
              resolved = english.text.includes('#{=')
                ? resolveNumberTokens(english.text, numberValues(english, 'en'))
                : english.text;
              source = resolveGlobalsInPlace(resolved, 'en', globals);
              options?.onGlobalsFallback?.(tooltip.hash, cause);
            }
            if (holdNativeMarkup && source.includes('{{'))
              throw new Error(baseEnhancedPublishMessage);
            if (options?.preserveGlobalReferencesForProof)
              source = protectCommentedGlobalImports(bindInPlaceLocalVariables(resolved, globals));
          } catch (cause) {
            const message = cause instanceof Error ? cause.message : String(cause);
            throw new Error(`Tooltip ${tooltip.hash} (${language}): ${message}`, { cause });
          }
        }
        const text = options?.preserveMarkupForPreview ? source : lowerConsumerMarkup(source);
        editor[language] = {
          main: text,
          secondary: text,
          ...(englishFallback ? { englishFallback: true } : {}),
        };
      } else if (libraryText) {
        editor[language] = { main: libraryText, secondary: '' };
      }
      const old = tooltip.legacy?.updateTracker?.descriptions[language];
      descriptions[language] = {
        lastUpdate: Date.parse(exported.updatedAt),
        ...(exported.updatedBy !== '' || old?.updatedBy !== undefined
          ? { updatedBy: exported.updatedBy }
          : {}),
      };
    }
    if (libraryText && !editor.en) editor.en = { main: libraryText, secondary: '' };
    const facts =
      catalog?.[tooltip.hash] ??
      (tooltip.custom
        ? { name: tooltip.custom.name, type: historicalCategoryKey(tooltip.custom.categoryId) }
        : undefined);
    if (catalog && !facts) throw new Error(`Missing manifest facts for tooltip ${tooltip.hash}`);
    const associated = projectAssociations(
      tooltip.associated.filter(({ hash }) => resolveAlias(hash, aliases) !== tooltip.hash),
      aliases,
    );
    canonical[tooltip.hash] = entries[tooltip.hash] = {
      ...tooltip.legacy,
      ...exportFacts(facts),
      hash: tooltip.hash,
      ...(associated.length ? { associated } : {}),
      editor,
      uploadedBy: tooltip.legacy?.uploadedBy ?? '',
      lastUpload: tooltip.legacy?.lastUpload ?? now,
      inLiveDatabase: tooltip.legacy?.inLiveDatabase ?? false,
      uploadToLive: tooltip.legacy?.uploadToLive ?? false,
      updateTracker: { ...tooltip.legacy?.updateTracker, descriptions },
    };
  }
  // Check the real resolver's reads, including nested imports and global title bodies.
  // Never silently turn an import of an omitted record into a dangling consumer reference.
  if (omitted.size) {
    for (const language of languages) {
      const imports = Object.fromEntries(
        Object.entries(canonical).map(([hash, entry]) => [
          hash,
          entry.editor[language]?.main ?? '',
        ]),
      );
      for (const alias of Object.keys(aliases)) {
        const target = resolveAlias(Number(alias), aliases);
        if (canonical[target]) imports[alias] = imports[target] ?? '';
      }
      for (const entry of Object.values(canonical)) {
        if (entry.associated?.some((target) => omitted.has(associationHash(target))))
          throw new Error(`Tooltip ${entry.hash} associates an empty tooltip`);
        const text = entry.editor[language]?.main;
        if (text === undefined) continue;
        const { reads } = validateTextWithReads(
          text,
          language,
          {
            imports,
            variables: imports[2] ?? '',
            titles: imports[3] ?? '',
          },
          false,
          entry.hash,
          aliases,
        );
        for (const hash of reads.imports.values()) {
          if (omitted.has(hash))
            throw new Error(`Tooltip ${entry.hash} imports empty tooltip ${hash}`);
        }
      }
    }
  }
  for (const alias of Object.keys(aliases)) {
    const target = resolveAlias(Number(alias), aliases);
    if (!canonical[target]) continue;
    entries[alias] = aliasStub(alias, aliases, catalog)!;
  }
  return entries;
}
