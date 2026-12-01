// Reference decoder for format v2 files from data.d2clarity.com (MIT). Copy it into your app as is.
//
// A v2 file describes itself and stores each distinct description once, in `descriptions`; every
// perk points at its description by index:
//   { "format": 2, "shape": "lines", "languages": ["en"],
//     "descriptions": [ { "en": ... } ], "perks": { "<hash>": { "name": "...", "description": 0 } } }
// decodeV2 returns the per-hash shape older files used:
//   { "<hash>": { "hash": <number>, "name": "...", "descriptions": { "en": ... } } }
// `buildsOn` adds context; `references` points to further reading. Older published files also
// used `references` for further reading and `icon` for symbols, including in notes. For mutable
// Reference URLs, { source: 'published-reference' } reads either published symbol vocabulary.
// Historical files can also use itemHash and itemName. Both published modes read them as
// parentHash and parentItem unless preserveParentKeys is set. Use published-legacy for a file
// pinned to the old icon vocabulary.
// Perks that share a description share the same object; copy it (structuredClone) before changing it.

/** @typedef {{ source?: 'current' | 'published-legacy' | 'published-reference', preserveSymbolKey?: boolean, preserveParentKeys?: boolean }} ReadOptions */
/** @typedef {{ icon?: string, symbol?: string, note?: Line[], text?: string }} Part */
/** @typedef {{ spacer: true } | { parts: Part[] }} Line */
/** @typedef {Record<string, Line[] | string>} Descriptions */
/** @typedef {{ format: number, shape: string, languages: string[], descriptions: Descriptions[],
 * perks: Record<string, { description: number, [key: string]: unknown }> }} File */

/** @param {File} file @param {ReadOptions} [options] */
export function decodeV2(file, options) {
  const symbolKey = validateV2(file, options);
  const descriptionsByIndex =
    symbolKey === 'icon' && !options?.preserveSymbolKey && file.shape === 'lines'
      ? file.descriptions.map((description) =>
          Object.fromEntries(
            Object.entries(description).map(([language, lines]) => [
              language,
              Array.isArray(lines) ? renameSymbols(lines) : lines,
            ]),
          ),
        )
      : file.descriptions;
  /** @type {Record<string, { hash: number, descriptions: object }>} */
  const decoded = {};
  for (const [hash, perk] of Object.entries(file.perks)) {
    const { description, ...stored } = perk;
    const keys =
      options?.preserveParentKeys ||
      (!Object.hasOwn(stored, 'itemHash') && !Object.hasOwn(stored, 'itemName'))
        ? stored
        : Object.fromEntries(
            Object.entries(stored).map(([key, value]) => [
              key === 'itemHash' ? 'parentHash' : key === 'itemName' ? 'parentItem' : key,
              value,
            ]),
          );
    decoded[hash] = { hash: Number(hash), ...keys, descriptions: descriptionsByIndex[description] };
  }
  return decoded;
}

/** @param {Line[]} lines @returns {Line[]} */
function renameSymbols(lines) {
  return lines.map((line) => {
    if ('spacer' in line) return line;
    return {
      ...line,
      parts: line.parts.map(({ icon, note, ...part }) => ({
        ...part,
        ...(icon !== undefined ? { symbol: icon } : {}),
        ...(note ? { note: renameSymbols(note) } : {}),
      })),
    };
  });
}

/** @param {File} file @param {ReadOptions} [options] */
export function validateV2(file, { source = 'current' } = {}) {
  if (source !== 'current' && source !== 'published-legacy' && source !== 'published-reference')
    throw new Error(`Unknown format v2 source: ${source}`);
  if (
    file?.format !== 2 ||
    (file.shape !== 'lines' && file.shape !== 'text') ||
    !Array.isArray(file.languages) ||
    !Array.isArray(file.descriptions) ||
    !file.perks ||
    typeof file.perks !== 'object' ||
    Array.isArray(file.perks)
  )
    throw new Error('Not a format v2 file');
  /** @type {'icon' | 'symbol' | undefined} */
  let symbolKey =
    source === 'published-legacy' ? 'icon' : source === 'current' ? 'symbol' : undefined;
  let parentVocabulary = source === 'current' ? 'current' : undefined;
  const parentFields = [
    ['parentHash', 'number'],
    ['parentItem', 'string'],
    ['itemHash', 'number'],
    ['itemName', 'string'],
  ];
  let contextPerk;
  for (const [hash, perk] of Object.entries(file.perks)) {
    if (
      !Number.isInteger(perk?.description) ||
      perk.description < 0 ||
      perk.description >= file.descriptions.length
    )
      throw new Error(`Perk ${hash} points at missing description ${perk?.description}`);
    if (Object.hasOwn(perk, 'related') || (symbolKey === 'icon' && Object.hasOwn(perk, 'buildsOn')))
      throw new Error(`Perk ${hash} has association keys from a different format v2 contract`);
    for (const [key, type] of parentFields) {
      if (!Object.hasOwn(perk, key)) continue;
      const vocabulary = key.startsWith('parent') ? 'current' : 'historical';
      if (parentVocabulary !== undefined && parentVocabulary !== vocabulary)
        throw new Error(`Perk ${hash} has parent keys from a different format v2 contract`);
      parentVocabulary = vocabulary;
      const value = perk[key];
      if (typeof value !== type || (type === 'number' && !Number.isSafeInteger(value)))
        throw new Error(`Perk ${hash} has an invalid ${key}`);
    }
    const targets = new Set();
    for (const key of ['buildsOn', 'references']) {
      if (!Object.hasOwn(perk, key)) continue;
      if (key === 'buildsOn') contextPerk ??= hash;
      const list = perk[key];
      if (!Array.isArray(list) || !list.length)
        throw new Error(`Perk ${hash} has an invalid ${key} list`);
      for (const target of list) {
        if (!Number.isSafeInteger(target) || targets.has(target))
          throw new Error(`Perk ${hash} has an invalid ${key} target: ${target}`);
        if (!Object.hasOwn(file.perks, String(target)))
          throw new Error(`Perk ${hash} refers to ${target}, which is not in the file`);
        targets.add(target);
      }
    }
  }
  /** @param {'icon' | 'symbol'} key */
  const readSymbolKey = (key) => {
    if (symbolKey !== undefined && symbolKey !== key)
      throw new Error(`Part key ${key} belongs to a different format v2 contract`);
    symbolKey = key;
  };
  for (const description of file.descriptions) {
    for (const value of Object.values(description)) {
      if (file.shape === 'lines') validateLines(value, readSymbolKey);
      else if (typeof value !== 'string') throw new Error('Invalid format v2 text description');
    }
  }
  // Without glyph parts the two published contracts share the meaning of `references`.
  if (symbolKey === 'icon' && contextPerk !== undefined)
    throw new Error(`Perk ${contextPerk} has association keys from a different format v2 contract`);
  return symbolKey;
}

/** @param {Line[] | string} lines @param {(key: 'icon' | 'symbol') => void} readSymbolKey */
function validateLines(lines, readSymbolKey) {
  if (!Array.isArray(lines)) throw new Error('Invalid format v2 lines description');
  for (const line of lines) {
    if ('spacer' in line && line.spacer === true && !Object.hasOwn(line, 'parts')) continue;
    if (!('parts' in line) || !Array.isArray(line.parts) || Object.hasOwn(line, 'spacer'))
      throw new Error('Invalid format v2 line');
    for (const part of line.parts) {
      if (Object.hasOwn(part, 'icon')) readSymbolKey('icon');
      if (Object.hasOwn(part, 'symbol')) readSymbolKey('symbol');
      if (part.note !== undefined) validateLines(part.note, readSymbolKey);
    }
  }
}

/** Standalone module served by the Reference build. Keep helper declarations with their caller. */
export function referenceDecoderSource() {
  return [
    '// SPDX-License-Identifier: MIT',
    validateLines.toString(),
    validateV2.toString(),
    renameSymbols.toString(),
    `export const decodeV2 = ${decodeV2.toString()};`,
    '',
  ].join('\n');
}
