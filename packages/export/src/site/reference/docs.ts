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

export const referenceLabels: Record<ExportLanguage, { buildsOn: string; references: string }> = {
  en: { buildsOn: 'Builds on:', references: 'References:' },
  de: { buildsOn: 'Baut auf:', references: 'Verweise:' },
  es: { buildsOn: 'Se basa en:', references: 'Referencias:' },
  'es-mx': { buildsOn: 'Se basa en:', references: 'Referencias:' },
  fr: { buildsOn: 'S’appuie sur :', references: 'Références :' },
  it: { buildsOn: 'Si basa su:', references: 'Riferimenti:' },
  ja: { buildsOn: '前提：', references: '参照：' },
  ko: { buildsOn: '기반:', references: '참조:' },
  pl: { buildsOn: 'Opiera się na:', references: 'Odniesienia:' },
  'pt-br': { buildsOn: 'Baseia-se em:', references: 'Referências:' },
  ru: { buildsOn: 'Основано на:', references: 'Ссылки:' },
  'zh-chs': { buildsOn: '基于：', references: '参考：' },
  'zh-cht': { buildsOn: '基於：', references: '參考：' },
};

export const showcaseName = 'Feature showcase';

// These page-only links illustrate both reference groups using exact published bodies. buildsOn is
// represented by the same buildsOn and references keys as a published tooltip.
export const displayExamples = [
  { hash: 2817499044, buildsOn: [1523832109, 136456835], references: [398661035] },
  { hash: 968510818, buildsOn: [3987942396, 1523832109], references: [398661035] },
];

/**
 * Format-doc rows: what each part is for, shown with real published lines ([hash, first line,
 * last line]). A row falls back to its feature-table example when the file lacks those lines.
 */
export const partDocs: Record<string, { description: string; lines: [number, number, number?][] }> =
  {
    text: {
      description:
        'Plain text. Bullets and other typed characters are part of the text. Show it as it is; it never contains HTML.',
      lines: [[47981717, 1]],
    },
    'style-bold': {
      description: 'Words the tooltip stresses, such as an important exception.',
      lines: [[745965939, 6]],
    },
    'style-exotic': {
      description: 'The name of an Exotic item mentioned in the text.',
      lines: [[1167468626, 6]],
    },
    'style-pve': {
      description:
        'A value that applies in PvE. When the PvP value differs, it follows in brackets; show both so players can tell them apart.',
      lines: [[25156515, 4]],
    },
    'style-pvp': {
      description: 'A value that applies in PvP, written in brackets after the PvE value.',
      lines: [[25156515, 4]],
    },
    'line-style': {
      description:
        'A style on the line applies to every part in it, here a line that only covers PvE.',
      lines: [[557221067, 5]],
    },
    symbol: {
      description:
        'One of the 16 game symbols (damage types, ammo types, champions, and classes), drawn in place of text. The part has no text: use the symbol id as its accessible name, or write it in brackets when you cannot draw it.',
      lines: [[23371658, 2]],
    },
    'symbol-arrow': {
      description:
        'Shows how a value changes. Read the old value on the left and the new value on the right.',
      lines: [[-1, 5]],
    },
    'symbol-enhanced-arrow': {
      description:
        'Marks what the Enhanced version of a perk adds or raises: a whole line only Enhanced perks have, or a single value that is higher on them. It never stands between two values. Its text keeps the original 🡅 glyph for apps that only print text.',
      lines: [
        [64866129, 10],
        [23371658, 0],
      ],
    },
    element: {
      description:
        'Tints a word in its element colour. The element symbol before it is a separate part.',
      lines: [[-1, 17]],
    },
    link: {
      description: 'A word that opens a web page. Open only http, https, and mailto addresses.',
      lines: [[75282108, 2]],
    },
    note: {
      description:
        'Extra text for a word, such as what a game term means. Show it on hover or tap, or as a footnote. A note inside a note is written inline.',
      lines: [[136456835, 0]],
    },
    spacer: {
      description: 'An empty line that separates groups of lines.',
      lines: [[1523832109, 1, 3]],
    },
  };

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
>(file: T, decoded: Record<string, { descriptions: object }>) {
  const entries = Object.entries(file.perks).slice(0, 2);
  const descriptions = new Map(
    entries.map(([hash, perk]) => [perk.description, decoded[hash]!.descriptions]),
  );
  const indexes = [...descriptions.keys()];
  return {
    ...file,
    descriptions: [...descriptions.values()],
    perks: Object.fromEntries(
      entries.map(([hash, perk]) => {
        const { buildsOn, references, ...keys } = perk as typeof perk & {
          buildsOn?: number[];
          references?: number[];
        };
        const context = buildsOn?.filter((target) => entries.some(([id]) => id === String(target)));
        const further = references?.filter((target) =>
          entries.some(([id]) => id === String(target)),
        );
        return [
          hash,
          {
            ...keys,
            ...(context?.length ? { buildsOn: context } : {}),
            ...(further?.length ? { references: further } : {}),
            description: indexes.indexOf(perk.description),
          },
        ];
      }),
    ),
  };
}

export const fileKeys = [
  [
    'format',
    'Number',
    'Required',
    'The export format version. Reference files in this format carry the number 2.',
  ],
  [
    'shape',
    'String',
    'Required',
    'How tooltip text is stored. The Reference file with shape “lines” stores separate lines and styled parts. The file with shape “text” stores one string per language.',
  ],
  [
    'languages',
    'Array of ids',
    'Required',
    'The language codes this file can contain. The English Reference file lists ["en"].',
  ],
  [
    'descriptions',
    'Array of objects',
    'Required',
    'A list of tooltip descriptions. Each entry holds text by language. Perks with the same description share an entry. Weft Cutter’s English lines are under en in its description entry.',
  ],
  [
    'perks',
    'Object',
    'Required',
    'A lookup from perk hash to perk data. Look up perks["4620383"] to read Weft Cutter’s fields.',
  ],
  [
    'description',
    'Number',
    'Required',
    'The position of this perk’s text in the descriptions list, counting from zero. A value of 1 in Weft Cutter’s perk entry points to descriptions[1].',
  ],
  ['name', 'String', 'Optional', 'The perk’s English display name, such as “Weft Cutter”.'],
  [
    'parentHash',
    'Number',
    'Optional',
    'The numeric game hash of the item that carries the perk. Weft Cutter’s item hash is 1441805468 for The Navigator.',
  ],
  [
    'parentItem',
    'String',
    'Optional',
    'The display name of the item that carries the perk. Weft Cutter’s item name is “The Navigator”.',
  ],
  [
    'category',
    'String',
    'Optional',
    'Clarity’s category ID for the perk. Weft Cutter uses “exotic-weapon-trait”.',
  ],
  [
    'edited',
    'Object',
    'Optional',
    'Last-edit details grouped by the language that was edited. Weft Cutter’s English edit is under edited.en.',
  ],
  [
    'edited.<lang>.at',
    'ISO timestamp',
    'Optional',
    'When the tooltip text in that language was last edited. Weft Cutter’s English edit is recorded as 2026-01-18T20:26:33.529Z.',
  ],
  [
    'edited.<lang>.by',
    'String',
    'Optional',
    'Who last edited the tooltip text in that language. Weft Cutter’s English entry names “Hawkmoona”.',
  ],
  [
    'buildsOn',
    'Array of hashes',
    'Optional',
    'Perk hashes for context that helps explain this tooltip, in the order the author chose. Each hash points to a perk in the same file. The example on this page (Envious Arsenal builds on Reconstruction, 1523832109, and Reversal of Fortune, 136456835) is illustrative.',
  ],
  [
    'references',
    'Array of hashes',
    'Optional',
    'Perk hashes for related reading, in the order the author chose. Each hash points to a perk in the same file. The example on this page (Envious Arsenal refers to Restoration Ritual, 398661035) is illustrative.',
  ],
];

export const rendererApi = [
  [
    'decode(file, options)',
    'A parsed format v2 file. Current files need no options. Use published-reference for Reference URLs that can serve either vocabulary. Use published-legacy for historical files that use the icon key.',
    'Perks keyed by hash, with normalized symbol parts.',
  ],
  ['details(lines)', 'A lines description.', 'Numbered notes and links in reading order.'],
  [
    'renderHeader(name, itemTypeDisplayName, options)',
    'Pass the localized itemTypeDisplayName for the displayed hash. main: true for the main tooltip. iconPath: the same perk’s manifest icon path. controls: optional DOM elements.',
    'A name band with the manifest icon and type when available.',
  ],
  [
    'renderDom(lines, options)',
    'notes: popover, numbered, expand, inline, or trigger for host-handled notes. interactive: true or false. symbol(id) can provide custom artwork.',
    'Tooltip content as a DOM element.',
  ],
  [
    'renderDetails(lines, options)',
    'interactive: false writes addresses as text.',
    'An ordered list of notes and links.',
  ],
  [
    'renderText(lines, options)',
    'notes: inline, footnotes, or drop. links: address, markdown, or drop. symbols: names or drop. bold: markdown or drop.',
    'Plain text. Text-shape strings pass through unchanged.',
  ],
  [
    'references(perks, hash, language, options)',
    'nameForHash(hash): optional app name lookup when the file omits name.',
    'One level of { hash, name, lines, category? } in file order. Missing or nameless targets are omitted.',
  ],
  [
    'referenceGroups(perks, hash, language, options)',
    'nameForHash(hash): optional app name lookup.',
    'A pair of ordered lists, { buildsOn, references }. Both resolve one level within the file.',
  ],
  [
    'renderReferences(entries, options)',
    'label: the app’s heading for the group, such as its translation of “Builds on:” or “References:”. interactive: true for buttons. manifestForHash(hash): optional icon lookup for each tag.',
    'Name tags, ready for the host to attach its interactions.',
  ],
  [
    'renderReference(entry, options)',
    'interactive: false disables links. symbol(id) can provide custom symbol artwork. manifestForHash(hash) can provide the item icon and localized itemTypeDisplayName.',
    'A named tooltip with notes written inline.',
  ],
];

export const textStyles = [
  ['Structured', 'lines', 'All symbols and styles kept', 'Kept as structured parts'],
  [
    'Markdown',
    'text',
    'Game symbols become bracketed names such as [Arc], arrow →, enhanced arrow [enh], bold **text**, and element text in italics; PvE, PvP, and Exotic styles dropped',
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
  symbol: 'Game symbols',
  'symbol-arrow': 'Arrow',
  'symbol-enhanced-arrow': 'Enhanced arrow',
  element: 'Element tint',
  link: 'Link',
  note: 'Note',
  spacer: 'Spacer',
};

export const partSample = (id: string, value: unknown) =>
  id === 'symbol' ? { symbol: iconSymbols[0] } : value;
