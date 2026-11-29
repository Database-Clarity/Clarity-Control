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

export const demoHash = '-2';
export const demoName = 'Reload drill';
export const showcaseName = 'Feature showcase';
export const longDemoHash = '-5';
const fieldGuide = [
  'Start each drill with a full magazine and enough ammo in reserves for two reloads.',
  'Fire at the first target until the magazine is half empty. Reload and record the time from the last shot to the moment the ammo counter updates.',
  'Return to the same position before moving to the second target. Fire and reload again without sprinting or swapping weapons.',
  'Repeat the sequence after a final blow to compare the same reload with the speed bonus active.',
  'Some perks activate only while the weapon is held. If you swap between attempts, check the HUD before recording a result.',
  'Timing can vary with animation cancels. Use the same input sequence for every attempt and record interrupted reloads separately.',
  'Compare the middle result across three complete attempts. Keep the weapon, magazine, and reserve ammo consistent.',
  'A refill can add ammo to the magazine without playing a reload animation. Record refills separately from manual reloads.',
  'If the target disappears mid-drill, start a new attempt from the first step.',
  'Write down the magazine size and whether the perk was active on the final shot so you can compare later runs.',
];

// Page examples only. These hashes and relationships never enter the published perk files.
export const displayFixture = {
  [demoHash]: {
    hash: -2,
    name: demoName,
    category: 'weapon-trait',
    references: [-4, -3],
    related: [-7],
    descriptions: {
      en: [
        {
          parts: [
            { text: 'After a final blow, ' },
            {
              text: 'refill',
              note: [{ parts: [{ text: 'Move ammo from reserves into the magazine.' }] }],
            },
            { text: ' the magazine.' },
          ],
        },
        { parts: [{ text: 'Reload speed: ', style: ['bold'] }, { text: '+20%.' }] },
        {
          parts: [
            { text: 'See ' },
            { text: 'Clarity', link: 'https://d2clarity.com' },
            { text: ' for more.' },
          ],
        },
      ],
    },
  },
  '-3': {
    hash: -3,
    name: 'Extended magazine',
    category: 'weapon-perk',
    descriptions: { en: [{ parts: [{ text: 'Increases magazine capacity.' }] }] },
  },
  '-4': {
    hash: -4,
    name: 'Quick reload',
    category: 'weapon-trait',
    references: [-3],
    descriptions: {
      en: [
        {
          parts: [
            { text: 'Reloads are faster while ' },
            { text: 'active', note: [{ parts: [{ text: 'For 5 seconds after a final blow.' }] }] },
            { text: '.' },
          ],
        },
      ],
    },
  },
  [longDemoHash]: {
    hash: -5,
    name: 'Reload field test',
    category: 'weapon-trait-enhanced',
    references: [-6, -4],
    related: [],
    descriptions: {
      en: [{ parts: [{ text: 'Measure reload time before and after a final blow.' }] }],
    },
  },
  '-6': {
    hash: -6,
    name: 'Field test procedure',
    descriptions: {
      en: fieldGuide.flatMap((text, index) => [
        ...(index ? [{ spacer: true }] : []),
        { parts: [{ text }] },
      ]),
    },
  },
  '-7': {
    hash: -7,
    name: 'Reserve check',
    descriptions: { en: [{ parts: [{ text: 'Check the reserve ammo count before reloading.' }] }] },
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
