import {
  configurableFormatVersion,
  exportLanguages,
  iconSymbols,
  itemKeys,
  symbolIds,
} from '../../v2/vocabulary.js';
import { elementNote } from './docs.js';

const symbolDescription: Record<string, string> = {
  kinetic: 'Kinetic damage',
  arc: 'Arc damage',
  solar: 'Solar damage',
  stasis: 'Stasis damage',
  void: 'Void damage',
  strand: 'Strand damage',
  prismatic: 'Prismatic',
  heavy: 'Heavy ammo',
  primary: 'Primary ammo',
  special: 'Special ammo',
  barrier: 'Barrier champion',
  overload: 'Overload champion',
  unstoppable: 'Unstoppable champion',
  hunter: 'Hunter',
  titan: 'Titan',
  warlock: 'Warlock',
};
export type Feature = {
  id: string;
  anchor: string;
  description: string;
  example: unknown;
  fallback: string;
};
const feature = (id: string, description: string, example: unknown, fallback: string): Feature => ({
  id,
  anchor: '#part-' + id,
  description,
  example,
  fallback,
});
// The small examples here and in features.json are words and values from published tooltips:
// Opening Shot, Break the Bank, Lasting Impression, Healing Rift, Killing Tally, Weighted Edge, and
// Reversal of Fortune.
const styleExamples: Record<string, string> = {
  bold: 'STILL NOT CONSIDERED "TAKEN COMBATANTS".',
  exotic: 'Wolfpack Rounds',
  pve: '40',
  pvp: '[35]',
};
const elementExamples: Record<string, string> = {
  kinetic: 'Kinetic',
  arc: 'Jolt',
  solar: 'Scorch',
  void: 'Volatile',
  stasis: 'Slow',
  strand: 'Sever',
  prismatic: 'Transcendence',
};
const refills = {
  text: 'refills',
  note: [
    {
      parts: [
        {
          text: "Loads bullets into your magazine but does not need a reload animation and doesn't trigger on-reload perks.",
        },
      ],
    },
  ],
};
const bosses = { text: 'Bosses', link: 'https://url.d2clarity.com/combatants' };
export const features: Feature[] = [
  feature(
    'text',
    'Plain text, including bullets. No HTML is interpreted.',
    { text: '• 20 Aim Assist and 25 Range' },
    '• 20 Aim Assist and 25 Range',
  ),
  ...(['bold', 'exotic', 'pve', 'pvp'] as const).map((style) =>
    feature(
      'style-' + style,
      `${style} on a part or a whole line.`,
      { text: styleExamples[style], style: [style] },
      styleExamples[style]!,
    ),
  ),
  feature(
    'line-style',
    'A style applies to the whole line.',
    { style: ['pve'], parts: [{ text: '• PVE: 10% | 20% | 30%' }] },
    '• PVE: 10% | 20% | 30%',
  ),
  feature(
    'symbol',
    'The 16 game symbols. Use the accessible name when artwork is unavailable.',
    { parts: iconSymbols.flatMap((symbol) => [{ symbol }, { text: symbol + ' ' }]) },
    iconSymbols.map((symbol) => '[' + symbol + ']').join(' '),
  ),
  feature('symbol-arrow', 'A value changes into another value.', { symbol: 'arrow' }, '→'),
  feature('symbol-enhanced-arrow', 'An enhanced value.', { symbol: 'enhancedArrow' }, '🡅'),
  feature('element', elementNote, { text: 'Scorch', element: 'solar' }, 'Scorch'),
  feature(
    'link',
    'A labelled web address. Reject unsafe URL schemes.',
    bosses,
    `${bosses.text} (${bosses.link})`,
  ),
  feature(
    'note',
    'Extra lines for a word. Nested notes are written inline.',
    refills,
    `${refills.text} (${refills.note[0]!.parts[0]!.text})`,
  ),
  feature('spacer', 'A gap between lines.', { spacer: true }, '\n'),
];
// Explicit documentation coverage: adding a vocabulary symbol without documenting it fails.
const documentedSymbols: Record<string, string> = {
  ...Object.fromEntries(Object.keys(symbolDescription).map((id) => [id, '#part-symbol'])),
  arrow: '#part-symbol-arrow',
  enhancedArrow: '#part-symbol-enhanced-arrow',
  bold: '#part-style-bold',
  exotic: '#part-style-exotic',
  pve: '#part-style-pve',
  pvp: '#part-style-pvp',
  elementText: '#part-element',
};
export function featureTable(symbols: readonly string[] = symbolIds) {
  for (const symbol of symbols)
    if (!Object.hasOwn(documentedSymbols, symbol))
      throw new Error('Undocumented symbol: ' + symbol);
  return {
    format: configurableFormatVersion,
    parts: features,
    symbols: symbols.map((id) => ({
      id,
      anchor: documentedSymbols[id],
      description: symbolDescription[id] || id,
      example:
        id === 'elementText'
          ? { text: 'Scorch', element: 'solar' }
          : symbolDescription[id] || id === 'arrow' || id === 'enhancedArrow'
            ? { symbol: id }
            : { text: styleExamples[id], style: [id] },
      fallback:
        id === 'elementText'
          ? 'Scorch'
          : id === 'arrow'
            ? '→'
            : id === 'enhancedArrow'
              ? '🡅'
              : symbolDescription[id]
                ? '[' + id + ']'
                : styleExamples[id],
    })),
    keys: [
      ...[
        'format',
        'shape',
        'languages',
        'descriptions',
        'perks',
        'description',
        ...itemKeys.filter((key) => key !== 'editedBy' && key !== 'references'),
        'buildsOn',
        'references',
      ].map((key) => [key, '#file']),
      ...['edited.<lang>.at', 'edited.<lang>.by'].map((key) => [key, '#file']),
      ...['parts', 'spacer', 'style'].map((key) => [key, '#lines']),
      ...['text', 'symbol', 'element', 'link', 'note'].map((key) => [key, '#parts']),
      ...[
        'project',
        'id',
        'path',
        'sha256',
        'bytes',
        'updatedAt',
        'status',
        'updatesUntil',
        'files',
        'notices',
      ].map((key) => [key, '#updates']),
    ].map(([id, anchor]) => ({
      id,
      anchor,
      example: keyExamples[id],
      fallback: JSON.stringify(keyExamples[id]),
    })),
    values: Object.fromEntries(
      Object.entries({
        styles: ['bold', 'exotic', 'pve', 'pvp'],
        elements: ['kinetic', 'arc', 'solar', 'void', 'stasis', 'strand', 'prismatic'],
        languages: exportLanguages,
        shape: ['lines', 'text'],
        status: ['current', 'stale', 'frozen'],
      }).map(([group, values]) => [
        group,
        values.map((value) => ({
          value,
          anchor:
            group === 'styles'
              ? '#part-style-' + value
              : group === 'elements'
                ? '#part-element'
                : group === 'languages'
                  ? '#languages'
                  : group === 'status'
                    ? '#updates'
                    : '#file',
          example:
            group === 'styles'
              ? { text: styleExamples[value], style: [value] }
              : group === 'elements'
                ? { text: elementExamples[value], element: value }
                : value,
          fallback:
            group === 'styles'
              ? styleExamples[value]
              : group === 'elements'
                ? elementExamples[value]
                : value,
        })),
      ]),
    ),
  };
}

// Weft Cutter, as published. The file has no link lists yet, so buildsOn and references only show
// the form of a list, with this perk's hash.
export const weftCutterHash = 4620383;
const weftCutter = {
  name: 'Weft Cutter',
  parentHash: 1441805468,
  parentItem: 'The Navigator',
  category: 'exotic-weapon-trait',
  edited: { en: { at: '2026-01-18T20:26:33.529Z', by: 'Hawkmoona' } },
};
const weftCutterParts = [
  { text: '20 Direct Hits on a target within 1 second of each other applies ' },
  { symbol: 'strand' },
  { text: 'Sever for 10 seconds (15 seconds with ' },
  { symbol: 'strand' },
  { text: 'Thread of Continuity) and grants you ' },
  { symbol: 'strand' },
  { text: 'Woven Mail for 10 seconds.' },
];
const keyExamples: Record<string, unknown> = {
  format: configurableFormatVersion,
  shape: 'lines',
  languages: ['en'],
  descriptions: [{ en: [{ parts: weftCutterParts }] }],
  perks: { [weftCutterHash]: { ...weftCutter, description: 0 } },
  description: 0,
  ...weftCutter,
  buildsOn: [weftCutterHash],
  references: [weftCutterHash],
  'edited.<lang>.at': weftCutter.edited.en.at,
  'edited.<lang>.by': weftCutter.edited.en.by,
  parts: weftCutterParts,
  spacer: true,
  style: ['bold'],
  text: weftCutterParts[0]!.text,
  symbol: 'strand',
  element: 'solar',
  link: bosses.link,
  note: refills.note,
  project: 'reference',
  id: 'lines',
  path: 'reference/v2/lines/en.json',
  sha256: '0'.repeat(64),
  bytes: 1234,
  updatedAt: '2026-11-18T00:00:00.000Z',
  status: 'current',
  updatesUntil: '2027-02-18T00:00:00.000Z',
  files: [],
  notices: [],
};

export function formatSchema() {
  const ref = (name: string) => ({ $ref: '#/$defs/' + name });
  const string = { type: 'string' };
  const associatedHashes = {
    type: 'array',
    minItems: 1,
    items: { type: 'integer' },
    uniqueItems: true,
  };
  const languageMap = (value: unknown) => ({
    type: 'object',
    properties: Object.fromEntries(exportLanguages.map((lang) => [lang, value])),
    additionalProperties: false,
    minProperties: 1,
  });
  const file = (shape: string) => ({
    type: 'object',
    required: ['format', 'shape', 'languages', 'descriptions', 'perks'],
    properties: {
      format: { const: configurableFormatVersion },
      shape: { const: shape },
      languages: {
        type: 'array',
        minItems: 1,
        uniqueItems: true,
        items: { enum: exportLanguages },
      },
      descriptions: { type: 'array', items: languageMap(shape === 'text' ? string : ref('lines')) },
      perks: { type: 'object', additionalProperties: ref('perk') },
    },
  });
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://data.d2clarity.com/reference/format-v2.schema.json',
    title: 'Clarity format v2 file or project index',
    oneOf: [file('lines'), file('text'), ref('index')],
    $defs: {
      style: {
        type: 'array',
        uniqueItems: true,
        items: { enum: ['bold', 'exotic', 'pve', 'pvp'] },
      },
      lines: { type: 'array', items: ref('line') },
      line: {
        oneOf: [
          {
            type: 'object',
            required: ['spacer'],
            properties: { spacer: { const: true } },
            not: { required: ['parts'] },
          },
          {
            type: 'object',
            required: ['parts'],
            properties: { parts: { type: 'array', items: ref('part') }, style: ref('style') },
            not: { required: ['spacer'] },
          },
        ],
      },
      part: {
        type: 'object',
        anyOf: [{ required: ['text'] }, { required: ['symbol'] }],
        additionalProperties: false,
        properties: {
          text: string,
          symbol: { enum: [...iconSymbols, 'arrow', 'enhancedArrow'] },
          style: ref('style'),
          element: {
            description: elementNote,
            enum: ['kinetic', 'arc', 'solar', 'void', 'stasis', 'strand', 'prismatic'],
          },
          link: string,
          note: ref('lines'),
        },
      },
      perk: {
        type: 'object',
        required: ['description'],
        additionalProperties: false,
        properties: {
          description: { type: 'integer', minimum: 0 },
          name: string,
          parentHash: { type: 'integer' },
          parentItem: string,
          category: string,
          edited: languageMap({
            type: 'object',
            properties: { at: { type: 'string', format: 'date-time' }, by: string },
          }),
          buildsOn: { ...associatedHashes, description: 'Tooltip context in authored order.' },
          references: { ...associatedHashes, description: 'Further reading in authored order.' },
        },
      },
      index: {
        type: 'object',
        required: ['project', 'name', 'files', 'notices'],
        properties: {
          project: string,
          name: string,
          notices: { type: 'array', items: { type: 'object' } },
          files: {
            type: 'array',
            items: {
              type: 'object',
              required: [
                'id',
                'format',
                'path',
                'languages',
                'sha256',
                'bytes',
                'updatedAt',
                'status',
              ],
              properties: {
                id: string,
                format: { type: 'integer', minimum: 1 },
                path: string,
                languages: { type: 'array', items: { enum: exportLanguages } },
                sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
                bytes: { type: 'integer', minimum: 0 },
                updatedAt: { type: 'string', format: 'date-time' },
                status: { enum: ['current', 'stale', 'frozen'] },
                updatesUntil: { type: 'string', format: 'date-time' },
              },
            },
          },
        },
      },
    },
  };
}
