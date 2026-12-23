import { beforeEach, expect, it, vi } from 'vitest';
import { findConflictBlocks, resolveConflictMarkers, type Lang, type Tooltip } from '@clarity/core';
import { getHistory, getVersion } from '../../services/history';
import { rebaseConflict } from './rebase';
import { withReturning } from './returning';

vi.mock('../../services/history', () => ({ getHistory: vi.fn(), getVersion: vi.fn() }));

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const make = (text: string, minute: number, lang: Lang = 'en'): Tooltip => ({
  hash: 10,
  associated: [],
  text: {
    en: { text: 'English', updatedAt: at(0), updatedBy: 'a' },
    [lang]: { text, updatedAt: at(minute), updatedBy: 'a' },
  },
});
/** What the server saved, oldest first. */
const history = (...saves: Tooltip[]) => {
  vi.mocked(getHistory).mockResolvedValue({
    page: 1,
    commits: saves
      .map((_, index) => ({ commit: String(index), author: 'a', date: at(index), message: 'Save' }))
      .reverse(),
  });
  vi.mocked(getVersion).mockImplementation(async (_, commit) => ({
    commit,
    tooltip: saves[Number(commit)]!,
  }));
};
const merge = async (base: Tooltip, head: Tooltip, next: Tooltip, lang: Lang = 'en') => {
  const conflict = { hash: 10, base, head, next, fields: [`text.${lang}`] };
  const rebased = rebaseConflict(await withReturning(conflict))!;
  return { markers: rebased.markers, text: rebased.next.text[lang]!.text };
};

beforeEach(() => vi.resetAllMocks());

it.each(['en', 'de'] as const)('asks before a removed %s line comes back', async (lang) => {
  const base = make('one\ntwo\nthree', 0, lang);
  const mine = make('one\ntwo\nthree\nmy line', 1, lang);
  const head = make('one changed\ntwo\nthree', 2, lang);
  history(base, mine, head);
  const { markers, text } = await merge(base, head, mine, lang);
  expect(markers).toBe(1);
  const [block] = findConflictBlocks(text);
  expect(block).toBeDefined();
  // Both whole texts stand in the question: mine with their other change, and theirs.
  expect(text).toContain('one changed\ntwo\nthree\nmy line\n=======\none changed\ntwo\nthree\n');
});

it('asks when a replaced line was put back, and beside another clash', async () => {
  const base = make('one\ntwo\nthree', 0);
  const mine = make('mine\ntwo\nthree', 1);
  history(base, mine, make('one\ntwo\nthree', 2));
  expect((await merge(base, make('one\ntwo\nthree', 2), mine)).markers).toBe(1);

  const both = make('one\ntwo\nmy three\nmy line', 1);
  const head = make('one changed\ntwo\ntheir three', 2);
  history(base, make('one\ntwo\nthree\nmy line', 1), head);
  const { markers, text } = await merge(base, head, both);
  expect(markers).toBe(1);
  // Mine still has their other change.
  expect(resolveConflictMarkers(text, 'mine')).toBe('one changed\ntwo\nmy three\nmy line');
  expect(resolveConflictMarkers(text, 'theirs')).toBe('one changed\ntwo\ntheir three');
});

it.each([
  ['emptied the text', 'one', 'one\nmy line', ''],
  ['left a blank line', 'one', 'one\n\nmy line', 'one\n'],
  ['left a blank line after two paragraphs', 'p1\n\np2', 'p1\n\np2\n\nmy', 'p1\n\np2\n'],
  ['kept CRLF line ends', 'one\r\ntwo', 'one\r\ntwo\r\nmy', 'one\r\ntwo\r\n'],
  ['left a blank line, and mine replaced one', 'one\n\ntwo', 'one\n\nmine', 'one\n'],
])('asks one question when they %s', async (_, start, mineText, theirs) => {
  const [base, mine, head] = [make(start, 0), make(mineText, 1), make(theirs, 2)];
  history(base, mine, head);
  const { markers, text } = await merge(base, head, mine);
  expect(markers).toBe(1);
  expect(findConflictBlocks(text)).toHaveLength(1);
  expect(resolveConflictMarkers(text, 'theirs')).toBe(theirs);
  expect(resolveConflictMarkers(text, 'mine')).toContain(mineText.split('\n').at(-1));
});

it('asks when they removed the translation', async () => {
  const base = make('eins', 0, 'de');
  const mine = make('eins\nmeine', 1, 'de');
  const head = make('', 2, 'de');
  delete head.text.de;
  history(base, mine, head);
  expect((await merge(base, head, mine, 'de')).markers).toBe(1);
});

it('merges as before when my line is new, or the history cannot be read', async () => {
  const base = make('one\ntwo\nthree', 0);
  const mine = make('one\ntwo\nthree\nmy line', 1);
  const head = make('one changed\ntwo\nthree', 2);
  const merged = { markers: 0, text: 'one changed\ntwo\nthree\nmy line' };
  history(base, head);
  expect(await merge(base, head, mine)).toEqual(merged);
  history(base, mine, head);
  vi.mocked(getVersion).mockRejectedValue(new Error('offline'));
  expect(await merge(base, head, mine)).toEqual(merged);
  vi.mocked(getHistory).mockRejectedValue(new Error('offline'));
  expect(await merge(base, head, mine)).toEqual(merged);
});

it('asks the history nothing when no new line of mine is missing from the saved text', async () => {
  const base = make('one\ntwo\nthree', 0);
  const head = make('one changed\ntwo\nthree', 2);
  await merge(base, head, make('one\ntwo', 1));
  await merge(base, head, make('one changed\ntwo', 1));
  expect(getHistory).not.toHaveBeenCalled();
});
