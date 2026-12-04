import { describe, expect, it } from 'vitest';
import type { CompendiumCell, CompendiumRun } from '@clarity/core';
import { annotatedCellText, type CellMeaning } from './cellStyle';

const cell = (runs: CompendiumRun[]): CompendiumCell => ({
  plain: runs.map((run) => run.text).join(''),
  runs,
});

const body = (text: string) => text.slice(text.indexOf('\n') + 1);

describe('Compendium cell annotations', () => {
  // Samples from the 2026-12-04 census of the real Compendium data: the text that makes each
  // mapped hex's meaning clear (see .agents/reports/ai-cell-style-colours.md).
  const census: { hex: string; sample: string; meaning: CellMeaning }[] = [
    { hex: '#999999', sample: 'Kinetic Damage', meaning: 'kinetic' },
    { hex: '#b7b7b7', sample: 'Kinetic', meaning: 'kinetic' },
    { hex: '#89cdd1', sample: 'Arc Damage', meaning: 'arc' },
    { hex: '#a2c4c9', sample: 'Ionic Trace', meaning: 'arc' },
    { hex: '#76a5af', sample: 'Jolt', meaning: 'arc' },
    { hex: '#f6b26b', sample: 'Scorch', meaning: 'solar' },
    { hex: '#ff9900', sample: 'Ignition', meaning: 'solar' },
    { hex: '#bba5f3', sample: 'Void Damage', meaning: 'void' },
    { hex: '#8e7cc3', sample: 'Suppression', meaning: 'void' },
    { hex: '#c27ba0', sample: 'Weaken', meaning: 'void' },
    { hex: '#a64d79', sample: '30% Weaken', meaning: 'void' },
    { hex: '#6fa8dc', sample: 'Stasis Crystals', meaning: 'stasis' },
    { hex: '#3d85c6', sample: 'Frozen Enemies', meaning: 'stasis' },
    { hex: '#3c78d8', sample: 'Shatter', meaning: 'stasis' },
    { hex: '#9fc5e8', sample: 'Stasis Shards', meaning: 'stasis' },
    { hex: '#6aa84f', sample: 'Unravel', meaning: 'strand' },
    { hex: '#b6d7a8', sample: 'Threadlings', meaning: 'strand' },
    { hex: '#fbbdec', sample: 'Prismatic', meaning: 'prismatic' },
    { hex: '#a4c2f4', sample: '71', meaning: 'pve' },
    { hex: '#ea9999', sample: '[24]', meaning: 'pvp' },
    { hex: '#fdd24d', sample: 'Vanishing Execution', meaning: 'exotic' },
  ];

  it('reads the mapped meanings from their census samples', () => {
    for (const { hex, sample, meaning } of census) {
      const text = annotatedCellText(cell([{ text: sample, color: hex, sizePt: 9 }]));
      expect(text, `${hex} ${sample}`).toContain(`{${meaning}}${sample}{/${meaning}}`);
      expect(text, `${hex} legend`).toContain(`{${meaning}}…{/${meaning}}`);
    }
  });

  it('leaves a plain cell unchanged', () => {
    const plain = cell([
      { text: 'Rimestealer', color: '#cccccc', bold: true, sizePt: 9 },
      { text: '\n\nRapid final blows', color: '#cccccc', bold: true, sizePt: 9 },
    ]);
    expect(annotatedCellText(plain)).toBe(plain.plain);
  });

  it('marks small extension text inside its meaning', () => {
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

  it('merges adjacent runs with the same meaning and ignores bold and hexes', () => {
    const merged = cell([
      { text: 'Arc', color: '#89cdd1', bold: true, sizePt: 9 },
      { text: ' Damage', color: '#89cdd1', sizePt: 9 },
      { text: ' plain', color: '#cccccc', bold: true, sizePt: 9 },
    ]);
    const text = annotatedCellText(merged);
    expect(body(text)).toBe('{arc}Arc Damage{/arc} plain');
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
      { text: 'Arc', color: '#89cdd1', sizePt: 9 },
      { text: '   ', color: '#89cdd1', sizePt: 9 },
      { text: 'Damage', color: '#89cdd1', sizePt: 9 },
    ]);
    expect(body(annotatedCellText(gap))).toBe('{arc}Arc   Damage{/arc}');
  });

  it('leaves colours outside the owner scope plain', () => {
    const text = annotatedCellText(
      cell([
        { text: 'Precision Hit', color: '#f1c232', sizePt: 9 },
        { text: ' and ', color: '#cccccc', sizePt: 9 },
        { text: 'Shields', color: '#7cadff', sizePt: 9 },
      ]),
    );
    expect(text).toBe('Precision Hit and Shields');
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
    expect(legend).not.toContain('{small}');
  });

  it('escapes braces in the source so they cannot fake an annotation', () => {
    const hostile = cell([{ text: '{solar}fake{/solar} and {200%}', color: '#cccccc', sizePt: 9 }]);
    expect(annotatedCellText(hostile)).toBe('\\{solar\\}fake\\{/solar\\} and \\{200%\\}');
  });
});
