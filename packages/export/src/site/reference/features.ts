import {
  configurableFormatVersion,
  exportLanguages,
  iconSymbols,
  itemKeys,
  symbolIds,
} from '../../v2/vocabulary.js';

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
export const features: Feature[] = [
  feature(
    'text',
    'Plain text, including bullets. No HTML is interpreted.',
    { text: '• Bullets are text.' },
    '• Bullets are text.',
  ),
  ...(['bold', 'exotic', 'pve', 'pvp'] as const).map((style) =>
    feature(
      'style-' + style,
      `${style} on a part or a whole line.`,
      { text: style === 'pvp' ? '[15%]' : '30%', style: [style] },
      style === 'pvp' ? '[15%]' : '30%',
    ),
  ),
  feature(
    'line-style',
    'A style applies to the whole line.',
    { style: ['bold'], parts: [{ text: 'A bold line.' }] },
    'A bold line.',
  ),
  feature(
    'symbol',
    'The 16 game symbols. Use the accessible name when artwork is unavailable.',
    { parts: iconSymbols.flatMap((symbol) => [{ symbol }, { text: symbol + ' ' }]) },
    iconSymbols.map((symbol) => '[' + symbol + ']').join(' '),
  ),
  feature('symbol-arrow', 'A value changes into another value.', { symbol: 'arrow' }, '→'),
  feature(
    'symbol-enhanced-arrow',
    'An enhanced value. The text keeps its original glyph.',
    { symbol: 'enhancedArrow', text: '🡅' },
    '🡅',
  ),
  feature(
    'element',
    'Text carries an element tint. The matching symbol is a separate preceding part.',
    { text: 'Scorch', element: 'solar' },
    'Scorch',
  ),
  feature(
    'link',
    'A labelled web address. Reject unsafe URL schemes.',
    { text: 'Clarity', link: 'https://d2clarity.com' },
    'Clarity (https://d2clarity.com)',
  ),
  feature(
    'note',
    'Extra lines for a word. Nested notes are written inline.',
    { text: 'refills', note: [{ parts: [{ text: 'Refills the magazine from reserves.' }] }] },
    'refills (Refills the magazine from reserves.)',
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
            ? { symbol: id, ...(id === 'enhancedArrow' ? { text: '🡅' } : {}) }
            : { text: '30%', style: [id] },
      fallback:
        id === 'elementText'
          ? 'Scorch'
          : id === 'arrow'
            ? '→'
            : id === 'enhancedArrow'
              ? '🡅'
              : symbolDescription[id]
                ? '[' + id + ']'
                : '30%',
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
              ? { text: '30%', style: [value] }
              : group === 'elements'
                ? { text: 'Scorch', element: value }
                : value,
          fallback: group === 'styles' ? '30%' : group === 'elements' ? 'Scorch' : value,
        })),
      ]),
    ),
  };
}

const keyExamples: Record<string, unknown> = {
  format: configurableFormatVersion,
  shape: 'lines',
  languages: ['en'],
  descriptions: [{ en: [{ parts: [{ text: 'Research.' }] }] }],
  perks: { '1001': { name: 'Example perk', description: 0 } },
  description: 0,
  name: 'Example perk',
  parentHash: 1001,
  parentItem: 'Example item',
  category: 'weapon-trait',
  edited: { en: { at: '2026-11-18T00:00:00.000Z', by: 'Clarity' } },
  buildsOn: [1002],
  references: [1003],
  'edited.<lang>.at': '2026-11-18T00:00:00.000Z',
  'edited.<lang>.by': 'Clarity',
  parts: [{ text: 'Research.' }],
  spacer: true,
  style: ['bold'],
  text: 'Research.',
  symbol: 'solar',
  element: 'solar',
  link: 'https://d2clarity.com',
  note: [{ parts: [{ text: 'A note.' }] }],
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
          element: { enum: ['kinetic', 'arc', 'solar', 'void', 'stasis', 'strand', 'prismatic'] },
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
