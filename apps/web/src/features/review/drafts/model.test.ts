import { expect, it } from 'vitest';
import { draftSize, onlyLeavesOut } from './size';
import { draftGroupIds, draftState, matchesDraft, waitingDrafts } from './model';
import {
  byHash,
  dataFor,
  durationDraft,
  prismaticCopy,
  realDrafts,
  savedTooltip,
} from './testData.testSupport';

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
it('puts added durations and Prismatic copies in groups of their own, before the edits', () => {
  const list = [
    ...realDrafts,
    durationDraft,
    prismaticCopy,
    // These ask the owner.
    { ...durationDraft, hash: 4102, mismatchNote: 'Added the duration. Owner: 10 or 12?' },
    { ...durationDraft, hash: 4103, question: 'Is it 10 or 12 seconds?' },
    { ...prismaticCopy, hash: 4104, question: 'Does it keep the Fragment?' },
    // It changes a word of the original.
    {
      ...prismaticCopy,
      hash: 4101,
      english: prismaticCopy.english.replace('Entering', 'Touching'),
    },
  ];
  const found = waitingDrafts(dataFor(list), byHash(list), {});
  expect([...new Set(found.map(({ group }) => group))]).toEqual([...draftGroupIds]);
  const groupOf = (hash: number) => found.find((row) => row.hash === hash)!.group;
  expect(groupOf(durationDraft.hash)).toBe('durations');
  expect(groupOf(prismaticCopy.hash)).toBe('copies');
  expect(groupOf(4101)).toBe('new');
  for (const hash of [4102, 4103, 4104]) expect(groupOf(hash)).toBe('call');
  const asked = found.filter((row) =>
    matchesDraft(row, { query: 'keep the fragment', group: '', category: '' }),
  );
  expect(asked.map(({ hash }) => hash)).toEqual([4104]);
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
  expect(draftSize('Starts in 5 seconds.', 'Starts in 5 minutes.')).toBe('small');
  expect(draftSize('Starts in ? seconds.', 'Starts in 5 seconds.')).toBe('small');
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
it('sorts an added, removed, or changed time phrase as "Durations only"', () => {
  const durations = (before: string, after: string) => {
    expect(draftSize(before, after)).toBe('durations');
    expect(draftSize(after, before)).toBe('durations');
  };
  const added = (phrase: string, end = '.') =>
    durations(`Kills grant <void Devour />${end}`, `Kills grant <void Devour />${phrase}${end}`);
  added(' for 10 seconds');
  added(' for 7s', ' and heal you.');
  added(' for <pve 9 /> <pvp [3] /> seconds', ' on hit.');
  added(' for up to ? seconds', ':\n• 5 Range');
  added(' for <enhanced/>${7+#d} seconds', ', and heal you.');
  added(' for {{5}{<enhanced/> 6}} seconds');
  added(' for 10 seconds (15 with <void Echo of Persistence />)');
  added(
    ' for <pve 10 /> <pvp [5] /> seconds (<pve 15 /> <pvp [7] /> with <strand Thread of Continuity />)',
  );
  added(' for 5 seconds', ' to you and allies.');
  added(', lasting 4 seconds');
  durations('Grants <arc Jolt />.', 'Grants <arc Jolt />. Lasts 10 seconds.');
  durations('Lasts ? seconds.', 'Lasts 5 seconds.');
  durations('Lasts for 5s.', 'Lasts for 5s (7 with <void Echo of Persistence />).');
  // Numbers and element tags may change beside it.
  expect(
    draftSize('Grants 5 HP and Jolt.', 'Grants 6 HP and <arc Jolt /> for <pvp [5] /> seconds.'),
  ).toBe('durations');
});
it('takes no other time for a duration', () => {
  const small = (before: string, after: string) => {
    expect(draftSize(before, after)).toBe('small');
    expect(draftSize(after, before)).toBe('small');
  };
  small('Two kills grant it.', 'Two kills within 3 seconds grant it.');
  small('Deals 5 damage.', 'Deals 5 damage every 0.5 seconds.');
  small('Grants it.', 'Grants it. 5 second cooldown.');
  small('Damage dealt in combat.', 'Damage dealt within the last 5 seconds in combat.');
  small('Sprinting grants it.', 'Sprinting for 2.5 seconds grants it.');
  small('Hits after being airborne,', 'Hits after being airborne for 0.5 seconds,');
  small('It cannot trigger again.', 'It cannot trigger again for 5 seconds.');
  small('Aiming at it grants Jolt.', 'Aiming at it for 2 seconds grants Jolt.');
  small('Hold [Reload] to load a round.', 'Hold [Reload] for 1 second to load a round.');
  small('Damage a target to gain Jolt.', 'Damage a target for 3 seconds to gain Jolt.');
  small('When standing still, grants Jolt.', 'When standing still for 2 seconds, grants Jolt.');
  small('Aiming down sights, you gain it.', 'Aiming down sights for 2 seconds, you gain it.');
  small('While Amplified, grants Jolt.', 'While Amplified for 2 seconds, grants Jolt.');
  small('Stay in it to allow it.', 'Stay in it for 3 seconds to allow it.');
  small('Without taking damage, you heal.', 'Without taking damage for 5 seconds, you heal.');
  small(
    'for 5 seconds (7 with Echo of Persistance).',
    'for 5 seconds (7 with Echo of Persistence).',
  );
});
it('does not count a time phrase among the changed words of an edit', () => {
  const words = 'Kills grant <void Devour />, which heals you.';
  const more =
    'Final blows grant <void Devour /> for <pve 9 /> <pvp [3] /> seconds, which heals you.';
  expect(draftSize(words, more)).toBe('small');
  expect(draftSize(words, `${more} One two three four five.`)).toBe('large');
});
it('knows a text that only leaves parts of another one out', () => {
  const from =
    'While Amplified, grants Jolt. Lasts 5s (7 with Echo). Also heals, blinds, or slows you.';
  const only = (text: string) => onlyLeavesOut(from, text);
  expect(only('Grants Jolt. Lasts 5s. Also heals you.')).toBe(true);
  expect(only('While Amplified, grants Jolt, heals, blinds, or slows you.')).toBe(true);
  expect(only('While Amplified, grants Jolt and heals you.')).toBe(true);
  expect(only(from)).toBe(true);
  // Another number, word, or order, and "and" for "or".
  expect(only('Grants Jolt. Lasts 6s.')).toBe(false);
  expect(only('Grants Jolt to you.')).toBe(false);
  expect(only('Lasts 5s. Grants Jolt.')).toBe(false);
  expect(only('While Amplified, grants Jolt. Also heals, blinds, and slows you.')).toBe(false);
  expect(only('While Amplified, and grants Jolt.')).toBe(false);
});
it('takes a cut that gives a value another meaning for no mere cut', () => {
  const real =
    'Kills grant <void Devour /> for 11 seconds (17 seconds with <void Echo of Persistence />), and heal you.';
  const cut = (from: string, text: string) => onlyLeavesOut(from, text);
  expect(cut(real, 'Kills grant <void Devour /> for 11 seconds, and heal you.')).toBe(true);
  expect(cut(real, 'Kills grant <void Devour /> for 17 seconds, and heal you.')).toBe(false);
  const damage = 'Deals <pve 10 /> <pvp [5] /> damage.';
  expect(cut(damage, 'Deals 10 damage.')).toBe(true);
  expect(cut(damage, 'Deals 5 damage.')).toBe(false);
  expect(cut('• <pve 10 /> <pvp [?] /> damage', '• ? damage')).toBe(false);
  expect(cut('Applies <pve x20 /> <pvp [x10] /> Slow.', 'Applies x10 Slow.')).toBe(false);
  expect(cut('Heals {{10}{<enhanced/> 12}} HP.', 'Heals 12 HP.')).toBe(false);
  expect(cut('Heals 8? HP.', 'Heals 8 HP.')).toBe(false);
  expect(cut('Heals 8?', 'Heals 8')).toBe(false);
  expect(cut('Grants 10% damage.', 'Grants 10 damage.')).toBe(false);
  expect(cut('Does not stun Bosses.', 'Does stun Bosses.')).toBe(false);
  expect(cut('These do not stack.', 'These stack.')).toBe(false);
  expect(cut('These don’t stack.', 'These stack.')).toBe(false);
  expect(cut('Casting no longer consumes it.', 'Casting consumes it.')).toBe(false);
  expect(cut('Unless Amplified, heals.', 'Amplified, heals.')).toBe(false);
  expect(cut('Grants 5 Range and 10 Handling.', 'Grants 5 Range.')).toBe(true);
  expect(cut('Grants 5 Range and 10 Handling.', 'Grants 5 Handling.')).toBe(false);
  expect(cut('15% Range and 10% Handling', '15% Handling')).toBe(false);
  expect(cut('Heals allies, but not enemies.', 'Heals allies and enemies.')).toBe(false);
  // Whole sentences and lines may go before a value.
  expect(cut('Grants 5 HP. 10 Range on kill.', '10 Range on kill.')).toBe(true);
  expect(cut('Grants:\n• 5 HP\n• 10 Range', 'Grants:\n• 10 Range')).toBe(true);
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
