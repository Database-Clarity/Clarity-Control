import { expect, it } from 'vitest';
import { enhancedDiff, presentDiff, renderedDiff, type DiffLine } from './renderedDiff';
import { spansOf, withEnhancedValues } from './enhancedValues';
import { unreadRows } from './readBack.testSupport';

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

it.each([
  // A: a word that only Enhanced removes or replaces.
  ['Lasts 5s. Extra text.', 'Lasts 5s.{{ Extra text.}{}}', 'Lasts 5s. [-Extra text.]', 'Lasts 5s.'],
  [
    'Deals {{big}{big}} hits.',
    'Deals {{big}{huge}} hits.',
    'Deals [-big] hits.',
    'Deals [+huge] hits.',
  ],
  // B: a style of the whole line.
  ['Deals 5 now.', '{{}{<yellow/>}}Deals 5 now.', '[-Deals 5 now.]', '[+Deals 5 now.]'],
  // C: an arrow.
  ['Has {{<enhanced/>5}{<enhanced/>5}}.', 'Has {{<enhanced/>5}{5}}.', 'Has [-🡅]5.', 'Has 5.'],
])(
  'keeps every mark where only the enhanced version changes: %s → %s',
  (before, after, old, now) => {
    const { diff } = withEnhancedValues(
      presentDiff(renderedDiff(before, after, globals)),
      enhancedDiff(before, after, globals),
      'enhanced',
    );
    expect([diff.before.map(read), diff.after.map(read)]).toEqual([[old], [now]]);
  },
);

it('lists such a change below when the base line changes too', () => {
  expect(compare('Deals {{5}{6}} now.', '{{}{<yellow/>}}Deals {{7}{6}} now.').rest).toEqual([
    ['[-Deals 6 now.]', '[+Deals 6 now.]'],
  ]);
  expect(
    compare('Has {{<enhanced/>5}{<enhanced/>5}} for 3s.', 'Has {{<enhanced/>5}{5}} for 4s.').rest,
  ).toHaveLength(1);
});

it('marks the words of a line that only the enhanced version drops or adds', () => {
  const dropped = 'Deals 5 damage.\n{{Extra line.}{}}';
  const kept = 'Deals 5 damage.\nExtra line.';
  // The base changes elsewhere: the line is listed below.
  const other = (text: string) => text.replace('5', '6');
  expect(compare(kept, other(dropped)).rest).toEqual([['[-Extra line.]', null]]);
  expect(compare(dropped, other(kept)).rest).toEqual([[null, '[+Extra line.]']]);
  // Only Enhanced changes: the line itself has the mark, and not only its break.
  const shown = (before: string, after: string) =>
    withEnhancedValues(
      presentDiff(renderedDiff(before, after, globals)),
      enhancedDiff(before, after, globals),
      'enhanced',
    ).diff;
  expect(shown(kept, dropped).before.map(read)).toContain('[-Extra line.]');
  expect(shown(dropped, kept).after.map(read)).toContain('[+Extra line.]');
});

it('lets a reader learn every change of the enhanced version', () => {
  let seed = 11;
  const pick = (from: string[]) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return from[(seed >>> 16) % from.length];
  };
  const parts = [
    ['', '', '', '<yellow/>', '<center/>'],
    ['5', '6', '7', '5%', '5% [3%]', '<enhanced/>6', '<enhanced/>5', '5|6', '<bold 5 />'],
    ['damage', 'damage', 'big damage', '<yellow damage />', '<title damage [G] />'],
    ['', '', ' Extra text.', ' Lasts 5s.'],
    ['', 'Extra line.', 'Grants 5 Range.', 'Grants 6 Range.'],
  ];
  const make = () => parts.map(pick);
  const change = (from: string[], times: number) => {
    const next = [...from];
    for (; times > 0; times--) {
      const at = Number(pick(['0', '1', '2', '3', '4']));
      next[at] = pick(parts[at]);
    }
    return next;
  };
  const text = (base: string[], enhanced: string[]) => {
    const [style, value, word, tail, line] = base.map((part, index) =>
      part === enhanced[index] ? part : `{{${part}}{${enhanced[index]}}}`,
    );
    return `${style}Deals ${value} ${word} now.${tail}\n${line}\ntitle G (\nFast 5\n)`;
  };
  let rows = 0;
  const check = (before: string, after: string) => {
    const result = unreadRows(before, after, globals);
    rows += result.rows;
    expect(result.unread, `${before}\n→\n${after}`).toEqual([]);
  };
  for (let round = 0; round < 300; round++) {
    const base = make();
    const enhanced = change(base, 2);
    check(text(base, enhanced), text(round % 2 ? base : change(base, 1), change(enhanced, 1)));
  }
  // A line that a version may lack before or after, while its value changes in the other one.
  const lines = ['', 'Grants 5% range.', 'Grants 6% range.'];
  for (const a of lines)
    for (const b of lines)
      for (const c of lines)
        for (const d of lines) check(`{{${a}}{${b}}}\nLasts 3s.`, `{{${c}}{${d}}}\nLasts 3s.`);
  // Two such lines, which the two versions can pair in different ways.
  const joined = ['Grants 5% range. Reload is faster.', 'Grants 5% range.\nReload is faster.'];
  const either = () => {
    const line = () => pick([...lines, ...joined, 'Grants 5% speed.', 'Grants range.']);
    return `{{${line()}}{${line()}}}`;
  };
  for (let round = 0; round < 300; round++)
    check(`${either()}\n${either()}`, `${either()}\n${either()}`);
  // Only Enhanced splits or joins a line, and the base text changes elsewhere.
  for (const [from, to] of [joined, [...joined].reverse()])
    check(`Lasts 5s.\nenhanced (\n${from}\n)`, `Lasts 6s.\nenhanced (\n${to}\n)`);
  expect(rows).toBeGreaterThan(500);
});

it('keeps a multiplication sign with its value', () => {
  expect(compare('Deals {{×1.5}{×2}} damage, x{{2}{3}} stacks.').before).toEqual([
    'Deals ×1.5 {×2} damage, x2 {x3} stacks.',
  ]);
});
