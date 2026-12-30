import { expect, it } from 'vitest';
import { enhancedDiff, presentDiff, renderedDiff, type DiffLine } from './renderedDiff';
import { spansOf, withEnhancedValues } from './enhancedValues';

const globals = { variables: '', titles: '', imports: {} };
/** `[-removed]`, `[+added]`, and `{enhanced}`. */
const read = (line: DiffLine) => {
  let text = '';
  for (const span of spansOf(line)) {
    let part = span.text ?? '*';
    if (span.enhanced) part = `{${part}}`;
    if (span.diffKind) part = `[${span.diffKind === 'delete' ? '-' : '+'}${part}]`;
    text += part;
  }
  return text
    .replaceAll('\u00a0', ' ')
    .replace(/\}\{/g, '')
    .replace(/\}\]\[[-+]\{/g, '')
    .replace(/\]\[[-+]/g, '');
};
function compare(before: string, after = before) {
  const enhanced = enhancedDiff(before, after, globals);
  const { diff, rest, complete } = withEnhancedValues(
    presentDiff(renderedDiff(before, after, globals)),
    enhanced,
  );
  return {
    before: diff.before.map(read),
    after: diff.after.map(read),
    rest: rest.map(([a, b]) => [
      a === null ? null : read(enhanced.before[a]),
      b === null ? null : read(enhanced.after[b]),
    ]),
    complete,
  };
}

it("shows the owner's case: the base value changes and the enhanced one stays", () => {
  const text = (base: number, more: number) =>
    `Honing for <enhanced/>\${${base}+#d} seconds.\nenhanced (\nvar d = ${more}\n)`;
  expect(compare(text(20, 3), text(21, 2))).toMatchObject({
    before: ['Honing for [-20] {🡅23} seconds.'],
    after: ['Honing for [+21] {🡅23} seconds.'],
    rest: [],
  });
});

it.each([
  ['both values', 'For {{5}{6}}s.', 'For {{7}{8}}s.', 'For [+7s {8s}.]'],
  ['the enhanced value', '{{5}{6}} uses', '{{5}{8}} uses', '5 [+{8}] uses'],
  ['the base value before a dot', 'By {{5%}{9%}}.', 'By {{7%}{9%}}.', 'By [+7%] {9%}.'],
  ['no arrow', '{{5%}{6%}} more', '{{7%}{6%}} more', '[+7%] {6%} more'],
])('marks a change of %s', (_case, before, after, shown) => {
  expect(compare(before, after).after).toEqual([shown]);
});

it.each([
  ['a list with one arrow', '{{3|6|9}{<enhanced/>4|8|12}} Range', '3|6|9 {🡅4|8|12} Range'],
  [
    'a list with an arrow per value',
    '{{3}{<enhanced/>4}}|{{6}{<enhanced/>8}} Range',
    '3 {🡅4}|6 {🡅8} Range',
  ],
  ['the unchanged start of a list', '2%|{{4%}{<enhanced/>6%}} Range', '2%|4% {🡅6%} Range'],
  ['a value that repeats as the next one', '{{5}{10}} to {{10}{20}}', '5 {10} to 10 {20}'],
  ['an arrow without another value', '{{15}{<enhanced/>15}} seconds', '{🡅}15 seconds'],
  ['text without spaces', '持续{{20}{<enhanced/>23}}秒。', '持续20 {🡅23}秒。'],
  ['a decimal comma', '{{7,5}{<enhanced/>8}} Sekunden', '7,5 {🡅8} Sekunden'],
  ['an unknown value', '{{?}{<enhanced/>2}} seconds', '? {🡅2} seconds'],
])('pairs %s', (_case, text, shown) => {
  expect(compare(text).after).toEqual([shown]);
});

it('puts both values into a hover note, and marks its term when only the note changed', () => {
  const text = (value: number) =>
    `Grants <title Haste [G_x] />.\ntitle G_x (\nLasts {{5}{${value}}} seconds.\n)`;
  const { after } = withEnhancedValues(
    presentDiff(renderedDiff(text(6), text(7), globals)),
    enhancedDiff(text(6), text(7), globals),
  ).diff;
  const term = spansOf(after[0]).find((span) => span.title)!;
  expect(read(term.title![0])).toBe('Lasts 5 {7} seconds.');
  expect(term.diffKind).toBe('insert');
});

it('leaves lines with other words, and lines of Enhanced alone, to the part below', () => {
  const text = (base: string, value: number) =>
    `Each kill grants {{${base}}{2 stacks}} at once.\nenhanced (\nLasts ${value} seconds longer.\n)`;
  expect(compare(text('a stack', 1), text('one stack', 2))).toMatchObject({
    after: ['Each kill grants [+one] stack at once.'],
    // The first row is unchanged in Enhanced, but its base line changed.
    rest: [
      ['Each kill grants 2 stacks at once.', 'Each kill grants 2 stacks at once.'],
      ['Lasts [-1] seconds longer.', 'Lasts [+2] seconds longer.'],
    ],
    complete: false,
  });
});

it('never drops a change that only the enhanced version styles', () => {
  // Beside another change, the enhanced line is listed below.
  expect(
    compare(
      'Deals {{damage}{damage}} for {{5}{6}}s.',
      'Deals {{damage}{<yellow damage />}} for {{7}{6}}s.',
    ).rest,
  ).toEqual([['Deals [-damage] for 6s.', 'Deals [+damage] for 6s.']]);
  const text = (note: string) => `Gain <title Haste [G_x] />.\ntitle G_x (\n${note}\n)`;
  expect(compare(text('Fast.'), text('{{Fast}{<yellow Fast />}}.')).rest).toHaveLength(1);
});

it('keeps every mark where only the enhanced version changes', () => {
  const shown = (before: string, after: string) => {
    const { diff } = withEnhancedValues(
      presentDiff(renderedDiff(before, after, globals)),
      enhancedDiff(before, after, globals),
      'enhanced',
    );
    return [diff.before.map(read), diff.after.map(read)];
  };
  expect(shown('Lasts 5s. Extra text.', 'Lasts 5s.{{ Extra text.}{}}')).toEqual([
    ['Lasts 5s. [-Extra text.]'],
    ['Lasts 5s.'],
  ]);
  expect(shown('Deals {{big}{big}} damage.', 'Deals {{big}{huge}} damage.')).toEqual([
    ['Deals [-big] damage.'],
    ['Deals [+huge] damage.'],
  ]);
  // A style of the whole line.
  expect(shown('Deals 5 now.', '{{}{<yellow/>}}Deals 5 now.')).toEqual([
    ['[-Deals 5 now.]'],
    ['[+Deals 5 now.]'],
  ]);
});

it('keeps a multiplication sign with its value', () => {
  expect(compare('Deals {{×1.5}{×2}} damage, x{{2}{3}} stacks.').before).toEqual([
    'Deals ×1.5 {×2} damage, x2 {x3} stacks.',
  ]);
});
