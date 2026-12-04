import { describe, expect, it } from 'vitest';
import type { CompendiumCell, CompendiumRun } from '@clarity/core';
import { annotatedCellText, type CellTag } from './cellStyle';

const cell = (runs: CompendiumRun[]): CompendiumCell => ({
  plain: runs.map((run) => run.text).join(''),
  runs,
});

const body = (text: string) => text.slice(text.indexOf('\n') + 1);

/**
 * Every colour in the 2026-12-04 census of the real grid (4,158 cells, 44,493 runs, 255
 * hexes), grouped by what the drafter should read: one of the owner's meanings, one of the
 * ten colour names, or body/default text (never passed). Samples are in
 * .agents/reports/ai-cell-colours.md.
 */
const census: Record<CellTag | 'body', string[]> = {
  kinetic: ['#b7b7b7'],
  arc: ['#a2c4c9', '#76a5af'],
  solar: ['#f6b26b', '#ff9900'],
  void: ['#bba5f3', '#c27ba0', '#8e7cc3', '#a64d79'],
  stasis: ['#6fa8dc', '#3d85c6', '#9fc5e8', '#3c78d8'],
  strand: ['#6aa84f', '#b6d7a8'],
  prismatic: ['#fbbdec'],
  pve: ['#a4c2f4'],
  pvp: ['#ea9999'],
  exotic: ['#fdd24d'],
  red: [
    '#e06666',
    '#dd7e6b',
    '#cc4125',
    '#cf735c',
    '#ff4747',
    '#fe4e40',
    '#c88e8e',
    '#e6b8af',
    '#cc4360',
    '#bc3942',
    '#d85050',
    '#c67676',
    '#df4545',
    '#ca3633',
    '#fa2d22',
    '#e37683',
    '#d23232',
    '#d87273',
    '#f4cccc',
    '#d8a4b3',
    '#cc0000',
    '#ea4335',
    '#d63e30',
    '#e2593e',
    '#c8614c',
    '#d86445',
    '#cf404e',
    '#c31b2c',
    '#bd4038',
    '#e18181',
    '#eb532c',
    '#f93551',
    '#ff0000',
    '#c75a52',
    '#cd6c59',
    '#bd4343',
    '#d19387',
    '#a1838b',
    '#c54229',
    '#e84a4a',
    '#e47272',
    '#e4b4a8',
  ],
  orange: [
    '#e0a261',
    '#f9cb9c',
    '#e8cc94',
    '#e69138',
    '#c7a067',
    '#ceaa6c',
    '#c47651',
    '#c39b68',
    '#b79888',
    '#ffb247',
    '#e4b253',
    '#cdaf8b',
    '#dbaa94',
    '#deab62',
    '#fce5cd',
    '#b7815f',
    '#f0c96c',
    '#f9be67',
    '#ec6e34',
    '#d6653c',
    '#e5c784',
    '#ff8554',
    '#c9ae75',
    '#f5732c',
    '#a86629',
    '#ca8e6b',
  ],
  yellow: [
    '#ffd966',
    '#f1c232',
    '#ccae3b',
    '#ffe599',
    '#ccbe98',
    '#c2a037',
    '#fff2cc',
    '#d2b851',
    '#cab171',
    '#8c924f',
    '#e8b903',
    '#9da640',
    '#d7d56e',
    '#cae36b',
    '#d4c75b',
    '#cdb262',
    '#cdca86',
    '#d8c270',
    '#c3ae72',
    '#d2bb6b',
    '#beb782',
    '#ffde7d',
    '#b7b368',
    '#c0a03e',
    '#c7ae3b',
    '#ceae33',
    '#dfbc45',
    '#ae924d',
  ],
  green: [
    '#63d275',
    '#93c47d',
    '#91c88e',
    '#94b4a3',
    '#5bb661',
    '#70d27a',
    '#72b84e',
    '#38ad69',
    '#7abf75',
    '#6cc093',
    '#d9ead3',
    '#b3ccb7',
    '#afd290',
    '#61a465',
    '#81cf82',
    '#41c556',
    '#86ad75',
    '#b4c8ad',
    '#63d297',
    '#34a853',
    '#61aa85',
    '#38761d',
    '#018d3b',
    '#7adaa6',
    '#b5d8a4',
    '#4de365',
    '#5ba66a',
  ],
  teal: [
    '#89cdd1',
    '#79bec3',
    '#85b7b9',
    '#d0e0e3',
    '#61cbd9',
    '#8dc0b3',
    '#6cd1af',
    '#86bdbb',
    '#96d5de',
    '#5ac9ec',
    '#5fa387',
    '#85cab7',
    '#4eb1a9',
    '#7ccddf',
    '#8fd9d9',
    '#45818e',
    '#5db69e',
    '#73ccb8',
    '#58c0b0',
    '#5ebea4',
    '#b1c0c3',
    '#9ad8f3',
    '#5abac0',
    '#7eccd1',
    '#42c0c1',
    '#67c9cf',
    '#57bb8a',
    '#134f5c',
    '#88e5e5',
    '#2d3d3d',
    '#27b97c',
    '#4fa4a8',
    '#bce4ec',
    '#a4cac5',
  ],
  blue: [
    '#7cadff',
    '#6d9eeb',
    '#868bcd',
    '#2b3b49',
    '#2d3b49',
    '#7c84e2',
    '#cfe2f3',
    '#c9daf8',
    '#adb0e0',
    '#4a86e8',
    '#6ba5ca',
    '#96a9dd',
    '#c5d7f0',
    '#6796f4',
    '#7da2ff',
    '#58a1f3',
    '#708ffe',
    '#0b5394',
    '#8f97f4',
    '#1155cc',
    '#57839f',
    '#6bb1f6',
    '#a8afff',
    '#1c4587',
    '#365b9d',
  ],
  purple: [
    '#b4a7d6',
    '#a481e1',
    '#bbb1d7',
    '#c06fd6',
    '#b185de',
    '#9593bc',
    '#d9d2e9',
    '#c874ff',
    '#b68acf',
    '#e774f9',
    '#674ea7',
    '#cfbff5',
    '#522f65',
    '#2c2134',
    '#351c75',
    '#72709e',
  ],
  pink: [
    '#d5a6bd',
    '#d183bf',
    '#f46af0',
    '#bf6cc1',
    '#ffa7e9',
    '#ead1dc',
    '#ff00ff',
    '#ffc4f0',
    '#b95fb9',
    '#ff81ff',
    '#ff66f2',
  ],
  brown: [
    '#b45f06',
    '#492b2b',
    '#49422b',
    '#bf9000',
    '#a61c00',
    '#85200c',
    '#990000',
    '#372a25',
    '#b85f02',
  ],
  grey: ['#999999', '#666666'],
  body: [
    '#cccccc',
    '#d9d9d9',
    '#bfbfbf',
    '#f3f3f3',
    '#bebab6',
    '#c3bec0',
    '#cabcb5',
    '#1e2021',
    '#353c45',
    '#ffffff',
    '#efefef',
    '#a09fa4',
    '#a7a7a7',
    '#000000',
    '#434343',
    '#3b3833',
  ],
};

/** Probe a hex inside a cell whose body text is #cccccc, so only the hex's tag can appear. */
function probe(hex: string): string {
  return annotatedCellText(
    cell([
      { text: 'Default text ', color: '#cccccc', sizePt: 9 },
      { text: 'probe', color: hex, sizePt: 9 },
    ]),
  );
}

describe('Compendium cell annotations', () => {
  it('classifies every census hex as exactly one meaning, colour name, or body', () => {
    const hexes = Object.values(census).flat();
    expect(hexes).toHaveLength(255);
    expect(new Set(hexes).size).toBe(hexes.length);
    for (const [kind, group] of Object.entries(census)) {
      for (const hex of group) {
        const expected =
          kind === 'body' ? 'Default text probe' : `Default text {${kind}}probe{/${kind}}`;
        expect(body(probe(hex)), `${hex} ${kind}`).toBe(expected);
      }
    }
  });

  it('keeps a meaning colour on its meaning tag', () => {
    const text = annotatedCellText(cell([{ text: 'Scorch', color: '#f6b26b', sizePt: 9 }]));
    expect(body(text)).toBe('{solar}Scorch{/solar}');
    expect(text).toContain('{solar}…{/solar} = the sheet’s Solar colour');
  });

  it('names an unmapped colour from the fixed list', () => {
    const text = annotatedCellText(
      cell([
        { text: 'Default text ', color: '#cccccc', sizePt: 9 },
        { text: 'Super', color: '#ffd966', sizePt: 9 },
        { text: ' and ', color: '#cccccc', sizePt: 9 },
        { text: 'Shield HP', color: '#7cadff', sizePt: 9 },
      ]),
    );
    expect(body(text)).toBe('Default text {yellow}Super{/yellow} and {blue}Shield HP{/blue}');
    expect(text).not.toMatch(/#[0-9a-f]{6}/);
  });

  it('never passes the body text colour', () => {
    const text = annotatedCellText(
      cell([
        { text: 'Rimestealer', color: '#cccccc', bold: true, sizePt: 9 },
        { text: '\n\nRapid final blows', color: '#ffffff', sizePt: 9 },
      ]),
    );
    expect(text).toBe('Rimestealer\n\nRapid final blows');

    const dominant = annotatedCellText(cell([{ text: 'Shield HP', color: '#7cadff', sizePt: 9 }]));
    expect(dominant).toBe('Shield HP');
  });

  it('treats the split Arc teal as a colour name', () => {
    const text = annotatedCellText(
      cell([
        { text: 'Default text ', color: '#cccccc', sizePt: 9 },
        { text: 'Melee', color: '#89cdd1', sizePt: 9 },
      ]),
    );
    expect(body(text)).toBe('Default text {teal}Melee{/teal}');
    expect(text).not.toContain('{arc}');
  });

  it('treats the split Kinetic grey as {grey} unless it is the body colour', () => {
    const named = annotatedCellText(
      cell([
        { text: 'Default text ', color: '#cccccc', sizePt: 9 },
        { text: 'Blind', color: '#999999', sizePt: 9 },
      ]),
    );
    expect(body(named)).toBe('Default text {grey}Blind{/grey}');

    const dominant = annotatedCellText(cell([{ text: 'Blind', color: '#999999', sizePt: 9 }]));
    expect(dominant).toBe('Blind');
  });

  it('marks small extension text inside its tag', () => {
    const styled = cell([
      { text: 'Every source of Scorch shows ', color: '#cccccc', sizePt: 9 },
      { text: 'Ember of Ashes', color: '#f6b26b', sizePt: 9 },
      { text: "' benefit: x40", color: '#cccccc', sizePt: 9 },
      { text: '+20', color: '#f6b26b', sizePt: 7 },
      { text: '.', color: '#cccccc', sizePt: 9 },
    ]);
    const text = annotatedCellText(styled);
    expect(text.startsWith('Annotations: ')).toBe(true);
    expect(body(text)).toBe(
      'Every source of Scorch shows {solar}Ember of Ashes{/solar}' +
        "' benefit: x40{solar}{small}+20{/small}{/solar}.",
    );
  });

  it('merges adjacent runs with the same tag and ignores bold and hexes', () => {
    const merged = cell([
      { text: 'Default text ', color: '#cccccc', sizePt: 9 },
      { text: 'Arc', color: '#89cdd1', bold: true, sizePt: 9 },
      { text: ' Damage', color: '#89cdd1', sizePt: 9 },
      { text: ' plain', color: '#cccccc', bold: true, sizePt: 9 },
    ]);
    const text = annotatedCellText(merged);
    expect(body(text)).toBe('Default text {teal}Arc Damage{/teal} plain');
    expect(text).not.toContain('{b}');
    expect(text).not.toMatch(/#[0-9a-f]{6}/);
  });

  it('never tags whitespace-only runs or legends a blank cell', () => {
    const blank = cell([
      { text: '   ', color: '#89cdd1', sizePt: 9 },
      { text: '\n', color: '#89cdd1', sizePt: 9 },
    ]);
    expect(annotatedCellText(blank)).toBe('   \n');

    const gap = cell([
      { text: 'Default text ', color: '#cccccc', sizePt: 9 },
      { text: 'Arc', color: '#89cdd1', sizePt: 9 },
      { text: '   ', color: '#89cdd1', sizePt: 9 },
      { text: 'Damage', color: '#89cdd1', sizePt: 9 },
    ]);
    expect(body(annotatedCellText(gap))).toBe('Default text {teal}Arc   Damage{/teal}');
  });

  it('does not call an enhanced ↑ value exotic', () => {
    const text = annotatedCellText(cell([{ text: '↑+15', color: '#fdd24d', sizePt: 9 }]));
    expect(text).toBe('↑+15');
  });

  it('names only the annotations the cell uses', () => {
    const text = annotatedCellText(cell([{ text: '30%', color: '#ea9999', sizePt: 9 }]));
    const legend = text.slice(0, text.indexOf('\n'));
    expect(legend).toContain('{pvp}');
    expect(legend).not.toContain('{solar}');
    expect(legend).not.toContain('{red}');
    expect(legend).not.toContain('{small}');
    expect(legend).not.toContain('Colour names are');
  });

  it('says colour names are the sheet’s highlighting when one is used', () => {
    const text = annotatedCellText(
      cell([
        { text: 'Default text ', color: '#cccccc', sizePt: 9 },
        { text: 'Super', color: '#ffd966', sizePt: 9 },
      ]),
    );
    const legend = text.slice(0, text.indexOf('\n'));
    expect(legend).toContain(
      'Colour names are the sheet’s own highlighting, without a documented meaning.',
    );
  });

  it('escapes braces in the source so they cannot fake an annotation', () => {
    const hostile = cell([{ text: '{solar}fake{/solar} and {200%}', color: '#cccccc', sizePt: 9 }]);
    expect(annotatedCellText(hostile)).toBe('\\{solar\\}fake\\{/solar\\} and \\{200%\\}');
  });
});
