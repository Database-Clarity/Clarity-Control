import { expect, it } from 'vitest';
import { spansOf } from './enhancedValues';
import { keepWords, onlySide } from './keptWords';
import { presentDiff, renderedDiff, type DiffLine } from './renderedDiff';

const globals = {
  variables: '',
  titles: 'title One (\nVoid\n)\ntitle Two (\nSecond\n)\ntitle Tagged (\n<void Void />\n)',
  imports: {},
};
/** `[-removed]` and `[+added]`; `*` is a symbol. */
const read = (line: DiffLine) =>
  spansOf(line)
    .map(({ text = '*', diffKind }) =>
      diffKind ? `[${diffKind === 'delete' ? '-' : '+'}${text}]` : text,
    )
    .join('')
    .replace(/\]\[[-+]/g, '');
function compare(before: string, after: string) {
  const raw = presentDiff(renderedDiff(before, after, globals));
  const untouched = structuredClone(raw);
  const diff = keepWords(raw);
  // The source check and the drafts list read the word diff itself.
  expect(raw).toEqual(untouched);
  return [
    diff.before.map(read).join('\n'),
    diff.after.map(read).join('\n'),
    diff.rows!.map((row) => onlySide(diff, row)).join(),
  ];
}

it.each([
  ['an element tag', '<kinetic Kinetic />', '[+*Kinetic]'],
  ['a color', '<yellow Kinetic />', '[+Kinetic]'],
  ['bold', '<bold Kinetic />', '[+Kinetic]'],
  ['a hover note', '<title Kinetic [One] />', '[+Kinetic]'],
  ['a link', '<link Kinetic [https://example.com] />', '[+Kinetic]'],
])('marks a word that only gains or loses %s on one side', (_, tagged, marked) => {
  const plain = 'Stowed. Kinetic: 10%';
  expect(compare(plain, `Stowed. ${tagged}: 10%`)).toEqual([
    plain,
    `Stowed. ${marked}: 10%`,
    'new',
  ]);
  expect(compare(`Stowed. ${tagged}: 10%`, plain)).toEqual([
    `Stowed. ${marked.replace('+', '-')}: 10%`,
    plain,
    'old',
  ]);
});

it('marks both sides where one thing replaces another on the same words', () => {
  for (const [before, after, old, now] of [
    ['<solar Kills />', '<strand Kills />', '[-*Kills]', '[+*Kills]'],
    ['<yellow Kills />', '<green Kills />', '[-Kills]', '[+Kills]'],
    ['<title Kills [One] />', '<title Kills [Two] />', '[-Kills]', '[+Kills]'],
  ])
    expect(compare(`Gain ${before} now.`, `Gain ${after} now.`)).toEqual([
      `Gain ${old} now.`,
      `Gain ${now} now.`,
      '',
    ]);
});

it('compares hover notes the same way', () => {
  expect(compare('Gain <title Kills [One] /> now.', 'Gain <title Kills [Tagged] /> now.')).toEqual([
    'Gain Kills now.',
    'Gain [+Kills] now.',
    'new',
  ]);
});

it('sees a line break that a hover note gains', () => {
  const text = (gap: string, value: number) =>
    `Gain <title Haste [G_x] /> for ${value}s.\ntitle G_x (\nOne.${gap}Two.\n)`;
  expect(compare(text('\n', 5), text('\n\n', 6)).slice(0, 2)).toEqual([
    'Gain [-Haste] for [-5s.]',
    'Gain [+Haste] for [+6s.]',
  ]);
});

it('marks a replaced value even when the same value stands on another line', () => {
  expect(
    compare('Bounce by 15% now.\nOther words.', 'Bounce by 34% now.\nOther words by 15%.'),
  ).toEqual([
    'Bounce by [-15%] now.\nOther words.',
    'Bounce by [+34%] now.\nOther words [+by 15%.]',
    ',new',
  ]);
});

it('marks only the words that change beside a new tag', () => {
  expect(compare('Kinetic Damage lasts 5 seconds.', '<kinetic Kinetic /> Damage lasts 7 seconds.'))
    // The tag is new, the value changed.
    .toEqual(['Kinetic Damage lasts [-5] seconds.', '[+*Kinetic] Damage lasts [+7] seconds.', '']);
  expect(compare('A Solar Ignition.', 'An <solar Ignition />.')).toEqual([
    '[-A Solar] Ignition.',
    '[+An *Ignition].',
    '',
  ]);
});

it('keeps a word whose punctuation moves', () => {
  expect(compare('Within a 4 meter radius.', 'Within a 4 meter radius with no falloff.')).toEqual([
    'Within a 4 meter radius.',
    'Within a 4 meter radius [+with no falloff.]',
    'new',
  ]);
  // Values are never cut.
  expect(compare('Lasts 1.2 seconds.', 'Lasts 1.25 seconds.').slice(0, 2)).toEqual([
    'Lasts [-1.2] seconds.',
    'Lasts [+1.25] seconds.',
  ]);
});

it('shows both lines in one column when the words of the old one went to another row', () => {
  const [before, after, once] = compare(
    '• 10 Range\n• 30 Reload Speed',
    '• 10 Range\n• 20 Handling\n• 30 Reload Speed',
  );
  expect(before).not.toContain('[-');
  expect(after).toContain('[+20 Handling]');
  expect(once).not.toContain('old');
  expect(
    onlySide(
      {
        before: [{ linesContent: [{ text: '• Moved' }] }],
        after: [{ linesContent: [{ text: '• New', diffKind: 'insert' }] as never }],
      },
      [0, 0],
    ),
  ).toBeUndefined();
});
