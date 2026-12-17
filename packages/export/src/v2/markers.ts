// Vocabulary check (spec section 5): a file's marker sets are its entry key paths with the value
// type at each path, its class names (legacy `classNames`; v2 `style`, `symbol`, and `element`
// values; per path, so part- and line-level classes differ), and the configured string markers
// (replacement tokens) it uses. Link, title (v2 `note`), and formula presence are key paths. A
// legacy build that adds, removes, or retypes any member is breaking; kept format v2 URLs follow
// site/format-change.ts. Category values also identify spelling changes for the same category;
// entries, languages, and array positions are data.
import { currentCategoryKey, historicalCategoryKey } from '@clarity/core';
import { converterSettings } from '../converter/index.js';
import type { ExportFile } from './config.js';
import { isLegacyFile } from './vocabulary.js';

const typeOf = (value: unknown) =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
const categoryPath = '$.perks.*.category';
const categoryValuePrefix = `value ${categoryPath}=`;
const categoryMarker = (key: string) => categoryValuePrefix + key;
export const isCategoryValueMarker = (marker: string) => marker.startsWith(categoryValuePrefix);

/**
 * Marker set of one output file (parsed JSON), sorted. `tokens` are the strings a text output may
 * contain by configuration (prefixes, suffixes, link and title patterns, arrow replacement).
 */
export function markerSet(file: unknown, tokens: readonly string[] = []): string[] {
  const markers = new Set<string>();
  const used = new Set<string>();
  const wanted = [...new Set(tokens.filter((token) => token.length > 0))];
  // Paths whose keys are data (hashes, languages, text indices), not vocabulary.
  const configurable = isConfigurableOutput(file);
  // Old structured files are still served on retained URLs. Their original field path matters.
  const classKeys = configurable ? ['style', 'symbol', 'icon', 'element'] : ['classNames'];
  const visit = (value: unknown, path: string, parentKey: string) => {
    markers.add(`${path}:${typeOf(value)}`);
    if (typeof value === 'string') {
      for (const token of wanted) if (!used.has(token) && value.includes(token)) used.add(token);
      if (classKeys.includes(parentKey)) markers.add(`class ${path}=${value}`);
      if (configurable && path === categoryPath) markers.add(categoryMarker(value));
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, `${path}[]`, parentKey);
      return;
    }
    if (value && typeof value === 'object') {
      const wildcard = isDataKeyed(path, configurable);
      for (const [key, child] of Object.entries(value))
        visit(child, `${path}.${wildcard ? '*' : key}`, key);
    }
  };
  visit(file, '$', '');
  for (const token of used) markers.add(`token ${JSON.stringify(token)}`);
  return [...markers].sort();
}

const isConfigurableOutput = (file: unknown) =>
  !!file && typeof file === 'object' && 'descriptions' in file && 'perks' in file;

export function isDataKeyed(path: string, configurable: boolean) {
  if (configurable)
    return path === '$.perks' || path === '$.descriptions[]' || path === '$.perks.*.edited';
  // Legacy: { "<hash>": { ..., descriptions: { "<lang>": ... } } }
  return path === '$' || path === '$.*.descriptions';
}

export type MarkerChange = { added: string[]; removed: string[] };

/** Members added or removed relative to the baseline; undefined when nothing changed. */
export function markerChange(
  baseline: readonly string[],
  current: readonly string[],
): MarkerChange | undefined {
  const before = new Set(baseline);
  const after = new Set(current);
  // A first or last row changes observed category values. Only a replacement spelling for the
  // same category changes the vocabulary of a retained URL.
  const changed = (marker: string, from: Set<string>, to: Set<string>) => {
    if (from.has(marker)) return false;
    if (!isCategoryValueMarker(marker)) return true;
    const key = marker.slice(categoryValuePrefix.length);
    const historical = historicalCategoryKey(key);
    const opposite = categoryMarker(historical === key ? currentCategoryKey(key) : historical);
    return from.has(opposite) && !to.has(opposite);
  };
  const added = current.filter((marker) => changed(marker, before, after));
  const removed = baseline.filter((marker) => changed(marker, after, before));
  return added.length || removed.length ? { added, removed } : undefined;
}

/**
 * The configured string markers of a file: what its settings may insert into text (legacy string
 * presets: class prefixes and suffixes, title and link patterns, the arrow replacement; styles:
 * replace texts, PvP brackets, and inline title or link patterns).
 */
export function outputTokens(file: ExportFile): string[] {
  if (isLegacyFile(file)) {
    const settings = converterSettings[file.preset];
    const options = settings?.toStringConverterOptions;
    return [
      ...Object.values(options?.classNames ?? {}).flatMap((pair) => pair ?? []),
      ...(options?.title ?? []),
      ...(options?.link ?? []),
      ...(settings?.enhancedArrowReplacement ? [settings.enhancedArrowReplacement] : []),
    ];
  }
  const { symbols, titles, links, pvpBrackets } = file.format;
  return [
    ...Object.values(symbols).flatMap((rule) => {
      if (rule?.mode !== 'replace') return [];
      const { text, before, after, legacySplit } = rule;
      if (text === undefined) return [before ?? '', after ?? ''];
      return legacySplit === undefined
        ? [text]
        : [text.slice(0, legacySplit), text.slice(legacySplit)];
    }),
    ...Object.values(pvpBrackets ?? {}).filter((token) => token !== undefined),
    ...(titles.mode === 'inline' ? titles.pattern : []),
    ...(links.mode === 'replace' ? links.pattern : []),
  ];
}
