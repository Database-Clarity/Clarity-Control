import { expect, it } from 'vitest';
import { draftSize } from './size';
import { draftState, matchesDraft, waitingDrafts } from './model';
import { byHash, dataFor, realDrafts, savedTooltip } from './testData.testSupport';

const rows = (data = dataFor(), rejected = {}) => waitingDrafts(data, byHash(), rejected);

it('puts real drafts in the group their two texts and their note say', () => {
  const groups: Record<string, number[]> = {};
  for (const { group, hash } of rows()) (groups[group] ??= []).push(hash);
  for (const list of Object.values(groups)) list.sort((a, b) => a - b);
  expect(groups).toEqual({
    // A value, a value in a tag, and a value that becomes a base/enhanced pair.
    numbers: [566815328, 1882549863, 2674202880, 4208512211],
    small: [90392189, 136852797, 1763668984, 2804762401],
    large: [456628589, 818211479, 941997506],
    // The first one changes a number only, but its note asks the owner.
    call: [48578555, 861489047],
    new: [realDrafts.at(-1)!.hash],
  });
  expect([...new Set(rows().map(({ group }) => group))]).toEqual([
    'numbers',
    'small',
    'large',
    'call',
    'new',
  ]);
});
it('keeps the order of the finder inside a group', () => {
  const numbers = rows().filter(({ group }) => group === 'numbers');
  const categories = numbers.map(({ category }) => category.id);
  expect(new Set(categories).size).toBe(2);
  expect(categories).toEqual(
    [...categories].sort((a, b) => categories.indexOf(a) - categories.indexOf(b)),
  );
});
it('calls a changed unit, sign, word, link, or import an edit', () => {
  expect(draftSize('Lasts 5 seconds.', 'Lasts 6.5 seconds.')).toBe('numbers');
  expect(draftSize('Lasts 5 seconds.', 'Lasts 5% seconds.')).toBe('small');
  expect(draftSize('Lasts 5 seconds.', 'Lasts 5 minutes.')).toBe('small');
  expect(draftSize('Lasts ? seconds.', 'Lasts 5 seconds.')).toBe('small');
  expect(draftSize('import main from 12', 'import main from 13')).toBe('small');
  expect(draftSize('a b c d e f g', 'h i j k l m n')).toBe('large');
});
it('does not count an element that is only added, or a symbol that becomes a tag', () => {
  const numbers = (before: string, after: string) =>
    expect(draftSize(`Deals 5 ${before} twice.`, `Deals 6 ${after} twice.`)).toBe('numbers');
  numbers('Arc damage', '<arc/>Arc damage');
  numbers('Arc damage', '<arc Arc /> damage');
  numbers('<solar/>Scorch', '<solar Scorch />');
  numbers("<strand/>'Grapple Tangle'", "<strand 'Grapple Tangle' />");
  numbers('<void Volatile /> Rounds', '<void Volatile Rounds />');
  numbers('<void/>Volatile Rounds', '<void Volatile Rounds />');
  numbers("Jolt's", "<arc Jolt />'s");
  numbers('Jolts', '<arc Jolt />s');
  numbers('stacks, <solar/>40 Scorch', 'stacks, 40 <solar Scorch />');
  numbers('<stasis/><pve 40 /> <pvp [20] /> Slow', '<pve 40 /> <pvp [20] /> <stasis Slow />');
  const words = 'one two three four five six seven';
  expect(draftSize(`${words} old`, `<arc ${words} /> new`)).toBe('small');
});
it('counts another element, and a removed symbol or tag', () => {
  const small = (before: string, after: string) =>
    expect(draftSize(`Deals 5 ${before} twice.`, `Deals 5 ${after} twice.`)).toBe('small');
  small('<stasis/>Strand damage', '<strand Strand /> damage');
  small('<solar Scorch />', '<strand Scorch />');
  small('<solar/>Scorch', 'Scorch');
  small('<solar Scorch />', 'Scorch');
  small('<void Volatile Rounds />', '<void Volatile /> Rounds');
  small('<solar/>Solar Ignition', '<solar Ignition />');
  small('<arc/>Jolt and Blind', 'Jolt and <arc Blind />');
  small('Jolt', '<arc Jolt />s');
  // A tag that holds no word.
  small('<solar 40 />', '<arc 40 />');
  small('<solar 40 />', '40');
  // A symbol that stands for no word.
  small('5: 10', '5: <arc/>: 10');
});
it('counts a line break that goes, but not a space', () => {
  expect(draftSize('Kills grant it.\n\nLasts 5 seconds.', 'Kills grant it. Lasts 6 seconds.')).toBe(
    'small',
  );
  expect(draftSize('Deals 5  damage.', 'Deals 6 damage.')).toBe('numbers');
  // A tag never goes over a line's end.
  expect(draftSize('Apply Scorch\nJolt for 5s', 'Apply <solar Scorch\nJolt /> for 6s')).toBe(
    'small',
  );
  const link = (value: number) => `https://a.example/b\n${value} damage`;
  expect(draftSize(link(5), link(6))).toBe('numbers');
});
it('reads a symbol before a long run of amounts in no time', () => {
  const row = `| <arc/>${'12.5%|'.repeat(3000)} |`;
  const start = performance.now();
  expect(draftSize(row, row.replace('12', '13'))).toBe('numbers');
  expect(performance.now() - start).toBeLessThan(2000);
});
it('lists a draft only for the saved text it was written for, and not once it is rejected', () => {
  const data = dataFor();
  const [changed, rejected, , kept] = realDrafts;
  data.bundle.tooltips[changed!.hash] = savedTooltip(changed!.hash, 'Reworded since');
  const first = realDrafts.at(-1)!;
  data.bundle.tooltips[first.hash] = savedTooltip(first.hash, 'Written since');
  const left = rows(data, {
    [rejected!.hash]: rejected!.createdAt,
    // An older draft of this tooltip was rejected, not this one.
    [kept!.hash]: '2026-01-01T00:00:00.000Z',
  }).map(({ hash }) => hash);
  expect(left).toHaveLength(realDrafts.length - 3);
  expect(left).toContain(kept!.hash);
  for (const { hash } of [changed!, rejected!, first]) expect(left).not.toContain(hash);
});
it('finds by name, note, and hash, in one group and one category', () => {
  const all = rows();
  const found = (query: string, group = '', category = '') =>
    all.filter((row) => matchesDraft(row, { query, group, category })).map(({ hash }) => hash);
  expect(found('flinch')).toEqual([]);
  expect(found('sprint time is 1.2')).toEqual([2674202880]);
  expect(found('90392189')).toEqual([90392189]);
  expect(found('90392189', 'numbers')).toEqual([]);
  expect(found('', 'call')).toHaveLength(2);
  expect(found('', 'numbers', 'perks').length + found('', 'numbers', 'other').length).toBe(4);
});
it('tells an accepted draft from an edit of the person', () => {
  const data = dataFor();
  const row = rows(data)[0]!;
  const base = data.bundle.tooltips[row.hash]!;
  const local = (english: string, more = {}) => ({
    base,
    next: { ...base, ...more, text: { en: { ...base.text.en!, text: english } } },
    changedAt: '',
  });
  expect(draftState(row, undefined, data)).toBe('waiting');
  expect(draftState(row, local(row.draft.english), data)).toBe('accepted');
  expect(draftState(row, local(`${row.draft.english} More`), data)).toBe('own');
  // The same text with another change beside it is more than the draft.
  const linked = { associated: [{ hash: 5, kind: 'related' }] };
  expect(draftState(row, local(row.draft.english, linked) as never, data)).toBe('own');
});
