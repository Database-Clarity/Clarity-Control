import { expect, it } from 'vitest';
import { languageLineIssues } from '../src/languageLines.js';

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

it('knows a hidden export', () => {
  const hidden = { text: 'export hidden Info (\nLine\n)' };
  expect(languageLineIssues({ en: hidden, de: hidden }, { en: hidden, de: text() })).toEqual([
    { lang: 'de', name: 'Info', change: 'dropped' },
  ]);
});
