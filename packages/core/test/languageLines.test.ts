import { expect, it } from 'vitest';
import { combinedLineIssues, languageLineIssues } from '../src/languageLines.js';

const text = (...names: string[]) => ({
  text: ['Text.', ...names.map((name) => `export ${name} (\nLine\n)`)].join('\n'),
});
const issues = (before: string[] | undefined, after: string[], english: string[]) =>
  languageLineIssues(before && { en: text(...english), de: text(...before) }, {
    en: text(...english),
    de: { text: `${text(...after).text}\nMehr.` },
  }).map(({ change, name }) => `${change} ${name}`);

it('lets a translation follow the exported lines of English, and no more', () => {
  expect(issues([], ['Info'], [])).toEqual(['added Info']);
  expect(issues(undefined, ['Info'], [])).toEqual(['added Info']);
  expect(issues([], ['Info'], ['Info'])).toEqual([]);
  expect(issues(['Info'], [], ['Info'])).toEqual(['dropped Info']);
  expect(issues(['Info'], [], [])).toEqual([]);
  // A new name for a line that English still has is both.
  expect(issues(['Info'], ['Auskunft'], ['Info'])).toEqual(['added Auskunft', 'dropped Info']);
  // The name that English gave it is the way out.
  expect(issues(['Info'], ['Detail'], ['Detail'])).toEqual([]);
});

it('leaves alone what was already wrong, unchanged text, and a cleared translation', () => {
  expect(issues(['Left'], ['Left'], [])).toEqual([]);
  expect(issues([], [], ['Info'])).toEqual([]);
  const saved = { en: text('Info'), de: text('Info') };
  expect(languageLineIssues(saved, { en: text(), de: text('Info') })).toEqual([]);
  expect(languageLineIssues(saved, { en: text('Info'), de: { text: '' } })).toEqual([]);
  expect(languageLineIssues(saved, { en: text('Info') })).toEqual([]);
  expect(languageLineIssues(undefined, { en: text('Info') })).toEqual([]);
});

it('sees a line that a lone carriage return hides from one of its readers', () => {
  const change = (before: string, after: string, english = text('Info')) =>
    languageLineIssues(
      { en: english, de: { text: before } },
      { en: english, de: { text: after } },
    ).map(({ change, name }) => `${change} ${name}`);
  const line = 'export Info (\nZeile\n)';
  expect(change(line, `${line}\nZ\rexport Evil (\nx\n)`)).toEqual(['added Evil']);
  expect(
    change(line, 'export Two (\nx\n)\nex\rport Info (\nZeile\n)', text('Info', 'Two')),
  ).toEqual(['dropped Info']);
  // The only export of the text, broken by the return in its first word.
  expect(change('Mehr.', 'T\nex\rport Evil (\nx\n)')).toEqual(['added Evil']);
  expect(change(line, 'export Info (\nZeile\n\r)')).toEqual(['dropped Info']);
  expect(change(line, 'Mehr.\r\nexport Info (\r\nZeile\r\n)\r\n')).toEqual([]);
});

it('trusts the pair of a batch only where the batch changes English', () => {
  const both = { en: text('Info'), de: text('Info') };
  const dropped = { en: text('Info'), de: text() };
  const issues = (base: typeof both) =>
    combinedLineIssues(both, { base: { text: base }, proposed: { text: dropped } }, dropped);
  expect(issues({ en: text(), de: text('Info') })).toEqual([]);
  // Its German followed an English of Current that has the line again.
  expect(issues(both)).toEqual([{ lang: 'de', name: 'Info', change: 'dropped' }]);
});

it('knows a hidden export', () => {
  const hidden = { text: 'export hidden Info (\nLine\n)' };
  expect(languageLineIssues({ en: hidden, de: hidden }, { en: hidden, de: text() })).toEqual([
    { lang: 'de', name: 'Info', change: 'dropped' },
  ]);
});
