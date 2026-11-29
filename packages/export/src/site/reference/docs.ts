import { iconSymbols, type ExportLanguage } from '../../v2/vocabulary.js';

export const languageNames: Record<ExportLanguage, string> = {
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  'es-mx': 'Español (Latinoamérica)',
  fr: 'Français',
  it: 'Italiano',
  ja: '日本語',
  ko: '한국어',
  pl: 'Polski',
  'pt-br': 'Português (Brasil)',
  ru: 'Русский',
  'zh-chs': '简体中文',
  'zh-cht': '繁體中文',
};

export const referenceLabels: Record<ExportLanguage, { keyContext: string; related: string }> = {
  en: { keyContext: 'Key context:', related: 'Related:' },
  de: { keyContext: 'Wichtiger Kontext:', related: 'Verwandt:' },
  es: { keyContext: 'Contexto clave:', related: 'Relacionados:' },
  'es-mx': { keyContext: 'Contexto clave:', related: 'Relacionados:' },
  fr: { keyContext: 'Contexte essentiel :', related: 'Éléments associés :' },
  it: { keyContext: 'Contesto essenziale:', related: 'Correlati:' },
  ja: { keyContext: '重要な補足：', related: '関連項目：' },
  ko: { keyContext: '핵심 맥락:', related: '관련 항목:' },
  pl: { keyContext: 'Kluczowy kontekst:', related: 'Powiązane:' },
  'pt-br': { keyContext: 'Contexto essencial:', related: 'Relacionados:' },
  ru: { keyContext: 'Важный контекст:', related: 'Связанное:' },
  'zh-chs': { keyContext: '关键背景：', related: '相关条目：' },
  'zh-cht': { keyContext: '關鍵背景：', related: '相關項目：' },
};

export const showcaseName = 'Feature showcase';

// These page-only links illustrate the two association layouts using exact published bodies.
export const displayExamples = [
  { hash: 2817499044, references: [1523832109, 136456835], related: [398661035] },
  { hash: 968510818, references: [3987942396, 1523832109], related: [398661035] },
];

/** Keep a line per part, including when the parent document is a decoded perk or full file. */
export function compactJson(value: unknown, depth = 0): string {
  const indent = '  '.repeat(depth);
  const childIndent = indent + '  ';
  if (Array.isArray(value)) {
    const inline = JSON.stringify(value);
    if (inline.length <= 80 && !value.some((item) => item?.parts)) return inline;
    return (
      '[\n' +
      value.map((item) => childIndent + compactJson(item, depth + 1)).join(',\n') +
      '\n' +
      indent +
      ']'
    );
  }
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const entries = Object.entries(value);
  if (!entries.length) return '{}';
  return (
    '{\n' +
    entries
      .map(([key, item]) => {
        const printed =
          key === 'parts' && Array.isArray(item)
            ? '[\n' +
              item.map((part) => childIndent + '  ' + JSON.stringify(part)).join(',\n') +
              '\n' +
              childIndent +
              ']'
            : compactJson(item, depth + 1);
        return childIndent + JSON.stringify(key) + ': ' + printed;
      })
      .join(',\n') +
    '\n' +
    indent +
    '}'
  );
}

export function fileSample<
  T extends { descriptions: unknown[]; perks: Record<string, { description: number }> },
>(file: T) {
  const entries = Object.entries(file.perks).slice(0, 2);
  const indexes = [...new Set(entries.map(([, perk]) => perk.description))];
  return {
    ...file,
    descriptions: indexes.map((index) => file.descriptions[index]),
    perks: Object.fromEntries(
      entries.map(([hash, perk]) => [
        hash,
        { ...perk, description: indexes.indexOf(perk.description) },
      ]),
    ),
  };
}

export const fileKeys = [
  ['format', 'Number', 'Required', 'File format version (2).'],
  ['shape', 'String', 'Required', 'Lines or text.'],
  ['languages', 'Array of ids', 'Required', 'Languages included in this file.'],
  ['descriptions', 'Array of objects', 'Required', 'Each distinct description appears once.'],
  ['perks', 'Object', 'Required', 'Perks keyed by hash.'],
  ['description', 'Number', 'Required', 'Zero-based index into descriptions.'],
  ['name', 'String', 'Optional', 'Perk name.'],
  ['itemHash', 'Number', 'Optional', 'Item hash.'],
  ['itemName', 'String', 'Optional', 'Item name.'],
  ['category', 'String', 'Optional', 'Perk category.'],
  ['edited', 'Object', 'Optional', 'Per-language edit metadata.'],
  ['edited.<lang>.at', 'ISO timestamp', 'Optional', 'Time of the last edit. Omitted when unknown.'],
  ['edited.<lang>.by', 'String', 'Optional', 'Editor name. Omitted when unknown.'],
  [
    'references',
    'Array of hashes',
    'Optional',
    'Key context in authored order. Historical rows with only references use them as Related.',
  ],
  [
    'related',
    'Array of hashes',
    'Optional',
    'Related perks in authored order. New rows include both arrays when they have associations, even if one array is empty.',
  ],
];

export const rendererApi = [
  ['decode(file)', 'A parsed format v2 file.', 'Perks keyed by hash.'],
  ['details(lines)', 'A lines description.', 'Numbered notes and links in reading order.'],
  [
    'renderHeader(name, itemTypeDisplayName, options)',
    'Pass the localized itemTypeDisplayName for the displayed hash. main: true for the main tooltip. iconPath: the same perk’s manifest icon path. controls: optional DOM elements.',
    'A name band with the manifest icon and type when available.',
  ],
  [
    'renderDom(lines, options)',
    'notes: popover, numbered, expand, inline, or trigger for host-handled notes. interactive: true or false. icon(id): optional artwork override.',
    'Tooltip content as a DOM element.',
  ],
  [
    'renderDetails(lines, options)',
    'interactive: false writes addresses as text.',
    'An ordered list of notes and links.',
  ],
  [
    'renderText(lines, options)',
    'notes: inline, footnotes, or drop. links: address, markdown, or drop. icons: names or drop. bold: markdown or drop.',
    'Plain text. Text-shape strings pass through unchanged.',
  ],
  [
    'references(perks, hash, language, options)',
    'nameForHash(hash): optional app name lookup when the file omits name.',
    'One level of { hash, name, lines, category? } in file order. Missing or nameless targets are omitted.',
  ],
  [
    'referenceGroups(perks, hash, language, options)',
    'nameForHash(hash): optional app name lookup. Historical reference-only rows go into Related.',
    'A pair of ordered lists, { keyContext, related }. Both resolve one level.',
  ],
  [
    'renderReferences(entries, options)',
    'label: the app’s translation of “Key context:” or “Related:”. interactive: true for buttons.',
    'A list of names, ready for the host to attach its interactions.',
  ],
  [
    'renderReference(entry, options)',
    'interactive: false disables links. icon(id): optional symbol artwork override. manifestForHash(hash): optional icon and localized itemTypeDisplayName lookup.',
    'A named tooltip with notes written inline.',
  ],
];

export const textStyles = [
  ['Structured', 'lines', 'All symbols and styles kept', 'Kept as structured parts'],
  [
    'Markdown',
    'text',
    'Icons become names, arrow →, enhanced [enh], bold **text**, and element text italicized',
    'Notes dropped and links written as [label](<address>)',
  ],
  [
    'Plain',
    'text',
    'All symbols and styles dropped except arrow →',
    'Labels kept, with note bodies and link addresses dropped',
  ],
];

export const partNames: Record<string, string> = {
  text: 'Text',
  'style-bold': 'Bold',
  'style-exotic': 'Exotic',
  'style-pve': 'PvE',
  'style-pvp': 'PvP',
  'line-style': 'Line style',
  icon: 'Game symbols',
  'icon-arrow': 'Value arrow',
  'icon-enhanced-arrow': 'Enhanced arrow',
  element: 'Element tint',
  link: 'Link',
  note: 'Note',
  spacer: 'Spacer',
};

export const partSample = (id: string, value: unknown) =>
  id === 'icon' ? { icon: iconSymbols[0] } : value;
