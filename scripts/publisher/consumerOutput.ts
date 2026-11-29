import {
  engineSupportsEnhancedSymbol,
  exportEngineCapabilitiesPath,
  exportEnginePath,
  exportEnginePinPath,
  findElementTags,
  languages,
  missingEnhancedEngineCapability,
  type PublishImpactChange,
} from '../../packages/core/src/index.js';
import {
  legacyPresets,
  type LegacyInput,
  type buildLegacy,
} from '../../packages/export/src/legacy.js';
import type { Repository, Tree } from './git.js';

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
  onConsumer?: (compared: number, affected: number) => void,
): PublishImpactChange[] {
  const changed = new Map<string, PublishImpactChange>();
  let compared = 0;
  for (const preset of legacyPresets) {
    const old = JSON.parse(Buffer.from(convert(before, preset)).toString()) as Record<
      string,
      ConsumerRow
    >;
    const next = JSON.parse(Buffer.from(convert(after, preset)).toString()) as Record<
      string,
      ConsumerRow
    >;
    for (const { keys, differences } of compareConsumerRows(old, next)) {
      compared += keys;
      for (const { key, text, metadata } of differences) {
        const hash = Number(key);
        const row = changed.get(key) ?? {
          hash,
          name: (
            next[key]?.name ??
            old[key]?.name ??
            after.perks[key]?.name ??
            before.perks[key]?.name ??
            `Tooltip ${key}`
          ).slice(0, 160),
          dependent: !selected.has(hash),
          descriptions: [],
          metadata: [],
        };
        if (text) row.descriptions.push(preset);
        if (metadata) row.metadata.push(preset);
        changed.set(key, row);
      }
    }
    onConsumer?.(compared, changed.size);
  }
  // Put unexpected text changes on unselected rows above metadata, even on short displays.
  return [...changed.values()].sort(
    (a, b) =>
      Number(b.dependent && !!b.descriptions.length) -
        Number(a.dependent && !!a.descriptions.length) ||
      Number(!!b.descriptions.length) - Number(!!a.descriptions.length) ||
      a.hash - b.hash,
  );
}

type ConsumerRow = { name?: string; descriptions?: unknown };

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

/** Reject authored tokens the legacy consumer cannot render. */
export function unloweredEntry(entries: Record<string, unknown>): string | undefined {
  const strings = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : value && typeof value === 'object'
        ? Object.values(value).flatMap(strings)
        : [];
  const unlowered = (text: string) =>
    /[\uE000\uE001]/.test(text) || findElementTags(text).length > 0 || text.includes('#{');
  for (const [hash, entry] of Object.entries(entries))
    if (strings(entry).some(unlowered)) return hash;
  return undefined;
}
