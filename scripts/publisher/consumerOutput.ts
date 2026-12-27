import {
  enhancedPairPublishMessage,
  associationHash,
  projectAssociations,
  type Association,
  type AssociationInput,
  engineSupportsDormantAssociations,
  engineSupportsElementTags,
  engineSupportsEnhancedSymbol,
  exportEngineCapabilitiesPath,
  exportEnginePath,
  exportEnginePinPath,
  findElementTags,
  languages,
  lowerConsumerMarkup,
  missingElementTagsEngineCapability,
  missingEnhancedEngineCapability,
  sharedEnhancedEnglish,
  type EnhancedPublishPair,
  missingDormantAssociationsEngineCapability,
  type Aliases,
  type PublishImpactChange,
} from '../../packages/core/src/index.js';
import {
  legacyPresets,
  type LegacyInput,
  type LegacyPreset,
  type buildLegacy,
} from '../../packages/export/src/legacy.js';
import type { Repository, Tree } from './git.js';
import { publishedAssociationTarget } from '../../packages/core/src/associationPublication.js';

type Perks = LegacyInput['perks'];

export function projectedAssociations(
  perks: Perks,
  source: number,
  associated: readonly Association[],
  aliases: Aliases = {},
): AssociationInput[] {
  return projectAssociations(
    associated.flatMap((entry) => {
      const target = publishedAssociationTarget(perks, entry.hash, aliases);
      return target === undefined || target === source ? [] : [{ hash: target, kind: entry.kind }];
    }),
  );
}

export function setProjectedAssociations(
  perks: Perks,
  hash: number,
  associated: AssociationInput[],
): void {
  const row = perks[hash];
  if (!row || !('editor' in row)) return;
  if (sameAssociations(row.associated ?? [], associated)) return;
  const changed = { ...row };
  if (associated.length) changed.associated = associated;
  else delete changed.associated;
  perks[hash] = changed;
}

export function sameAssociations(
  before: readonly AssociationInput[],
  after: readonly AssociationInput[],
  compareKind = true,
): boolean {
  const kind = (entry: AssociationInput) => (typeof entry === 'number' ? 'related' : entry.kind);
  return (
    before.length === after.length &&
    before.every((entry, index) => {
      const next = after[index]!;
      return (
        associationHash(entry) === associationHash(next) &&
        (!compareKind || kind(entry) === kind(next))
      );
    })
  );
}

/**
 * Keep published material which cannot be reconstructed from a saved tooltip alone.
 * This projects a legacy parent into a candidate. It never reads a saved reader.
 */
export function preservePublishedConsumerData(
  previous: LegacyInput['perks'],
  candidate: LegacyInput['perks'],
): LegacyInput['perks'] {
  for (const [hash, current] of Object.entries(candidate)) {
    const old = previous[hash];
    if (!old || !('editor' in old) || !('editor' in current)) continue;
    let output = current;

    if (old !== current) {
      const descriptions = current.updateTracker?.descriptions;
      const credits = languages.flatMap((language) => {
        const credit = old.updateTracker?.descriptions?.[language];
        return credit &&
          !old.editor[language] &&
          !current.editor[language] &&
          !descriptions?.[language]
          ? [[language, credit] as const]
          : [];
      });
      if (credits.length)
        output = {
          ...output,
          updateTracker: {
            ...current.updateTracker,
            descriptions: { ...descriptions, ...Object.fromEntries(credits) },
          },
        };
    }

    for (const language of Object.keys(old.editor) as (keyof typeof old.editor)[]) {
      const reader = old.editor[language];
      const next = current.editor[language];
      if (
        !reader ||
        !next ||
        next.main !== reader.main ||
        next.secondary !== reader.secondary ||
        next.englishFallback !== reader.englishFallback
      )
        continue;
      const source = /^import secondary from (\d+) *$/.exec(reader.secondary)?.[1];
      if (!source) continue;
      // The old caller-context `import self` rendered this reader's published main.
      // A bare import of the source's main already renders the new derived secondary.
      if (reader.main.trim() === `import main from ${source}`) continue;
      const importLanguage = reader.englishFallback ? 'en' : language;
      const oldSource = previous[source];
      const nextSource = candidate[source];
      const oldPart = oldSource && 'editor' in oldSource && oldSource.editor[importLanguage];
      const nextPart = nextSource && 'editor' in nextSource && nextSource.editor[importLanguage];
      if (
        oldPart &&
        /^import self *$/.test(oldPart.secondary) &&
        nextPart &&
        nextPart.main === nextPart.secondary &&
        nextPart.secondary.trim() !== 'import self'
      ) {
        output = {
          ...output,
          editor: { ...output.editor, [language]: { ...next, secondary: reader.main } },
        };
      }
    }
    if (output !== current) candidate[hash] = output;
  }
  return candidate;
}

/** The installed converter's output before the downstream job's fresh Bungie manifest filter. */
export function comparePublishImpact(
  convert: typeof buildLegacy,
  before: LegacyInput,
  after: LegacyInput,
  selected: ReadonlySet<number>,
  resolveConsumer: (
    preset: LegacyPreset,
    compare: () => ConsumerImpact,
    previouslyCompared: number,
  ) => ConsumerImpact = (_preset, compare) => compare(),
): PublishImpactChange[] {
  const changed = new Map<number, PublishImpactChange>();
  let compared = 0;
  for (const preset of legacyPresets) {
    const result = resolveConsumer(preset, () => compareConsumer(preset), compared);
    compared += result.compared;
    for (const row of result.rows) {
      const prior = changed.get(row.hash);
      if (prior) {
        prior.descriptions.push(...row.descriptions);
        prior.metadata.push(...row.metadata);
      } else {
        changed.set(row.hash, {
          ...row,
          descriptions: [...row.descriptions],
          metadata: [...row.metadata],
        });
      }
    }
  }
  // Put unexpected text changes on unselected rows above metadata, even on short displays.
  return [...changed.values()].sort(
    (a, b) =>
      Number(b.dependent && !!b.descriptions.length) -
        Number(a.dependent && !!a.descriptions.length) ||
      Number(!!b.descriptions.length) - Number(!!a.descriptions.length) ||
      a.hash - b.hash,
  );

  function compareConsumer(preset: LegacyPreset): ConsumerImpact {
    const old = JSON.parse(Buffer.from(convert(before, preset)).toString()) as Record<
      string,
      ConsumerRow
    >;
    const next = JSON.parse(Buffer.from(convert(after, preset)).toString()) as Record<
      string,
      ConsumerRow
    >;
    const result: ConsumerImpact = { compared: 0, rows: [] };
    for (const { keys, differences } of compareConsumerRows(old, next)) {
      result.compared += keys;
      for (const { key, text, metadata } of differences) {
        const hash = Number(key);
        result.rows.push({
          hash,
          name: (
            next[key]?.name ??
            old[key]?.name ??
            after.perks[key]?.name ??
            before.perks[key]?.name ??
            `Tooltip ${key}`
          ).slice(0, 160),
          dependent: !selected.has(hash),
          descriptions: text ? [preset] : [],
          metadata: metadata ? [preset] : [],
        });
      }
    }
    return result;
  }
}

export interface ConsumerImpact {
  compared: number;
  rows: PublishImpactChange[];
}

type ConsumerRow = { name?: string; descriptions?: unknown };

/** A replacement source must actually supply both variants on the destination's exact engine. */
export function proveRewrittenEnhancedPairOutputs(
  convert: typeof buildLegacy,
  input: LegacyInput,
  pairs: readonly EnhancedPublishPair[],
) {
  const english = (value: unknown) => {
    if (typeof value === 'string') return value.trim();
    if (value && typeof value === 'object' && Object.keys(value).length)
      return JSON.stringify(value);
    return undefined;
  };
  for (const pair of pairs) {
    const base = input.perks[pair.base];
    const enhanced = input.perks[pair.enhanced];
    if (
      !base ||
      !('editor' in base) ||
      !base.editor.en?.main ||
      !enhanced ||
      !('editor' in enhanced) ||
      !sharedEnhancedEnglish(pair, enhanced.editor.en?.main)
    )
      throw new Error(enhancedPairPublishMessage(pair));
  }
  for (const preset of legacyPresets) {
    const rows = JSON.parse(new TextDecoder().decode(convert(input, preset))) as Record<
      number,
      { descriptions?: { en?: unknown } }
    >;
    for (const pair of pairs) {
      const base = english(rows[pair.base]?.descriptions?.en);
      const enhanced = english(rows[pair.enhanced]?.descriptions?.en);
      if (!base || !enhanced || base === enhanced)
        throw new Error(
          `${enhancedPairPublishMessage(pair)} Could not prove both versions in ${preset}.`,
        );
    }
  }
}

function* compareConsumerRows(old: Record<string, ConsumerRow>, next: Record<string, ConsumerRow>) {
  let keys = 0;
  let differences: { key: string; text: boolean; metadata: boolean }[] = [];
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (JSON.stringify(old[key]) !== JSON.stringify(next[key])) {
      const { descriptions: oldText, ...oldMetadata } = old[key] ?? {};
      const { descriptions: newText, ...newMetadata } = next[key] ?? {};
      differences.push({
        key,
        text: JSON.stringify(oldText) !== JSON.stringify(newText),
        metadata: JSON.stringify(oldMetadata) !== JSON.stringify(newMetadata),
      });
    }
    if (++keys === 512) {
      yield { keys, differences };
      keys = 0;
      differences = [];
    }
  }
  if (keys) yield { keys, differences };
}

export function requireEnhancedEngine(repo: Pick<Repository, 'blob'>, tree: Tree): void {
  const record = tree[exportEngineCapabilitiesPath];
  if (
    !engineSupportsEnhancedSymbol(
      record ? repo.blob(record) : undefined,
      tree[exportEnginePath],
      tree[exportEnginePinPath],
    )
  )
    throw new Error(missingEnhancedEngineCapability);
}

export function requireDormantAssociationsEngine(repo: Pick<Repository, 'blob'>, tree: Tree): void {
  const record = tree[exportEngineCapabilitiesPath];
  if (
    !engineSupportsDormantAssociations(
      record ? repo.blob(record) : undefined,
      tree[exportEnginePath],
      tree[exportEnginePinPath],
    )
  )
    throw new Error(missingDormantAssociationsEngineCapability);
}

export function requireElementTagsEngine(repo: Pick<Repository, 'blob'>, tree: Tree): void {
  const record = tree[exportEngineCapabilitiesPath];
  if (
    !engineSupportsElementTags(
      record ? repo.blob(record) : undefined,
      tree[exportEnginePath],
      tree[exportEnginePinPath],
    )
  )
    throw new Error(missingElementTagsEngineCapability);
}

/** Reject authored tokens the export engine cannot lower for the legacy files. */
export function unloweredEntry(entries: Record<string, unknown>): string | undefined {
  const strings = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(strings)
        : [];
  const unlowered = (text: string) =>
    /[\uE000\uE001]/.test(text) ||
    findElementTags(lowerConsumerMarkup(text)).length > 0 ||
    text.includes('#{');
  for (const [hash, entry] of Object.entries(entries))
    if (strings(entry).some(unlowered)) return hash;
  return undefined;
}
