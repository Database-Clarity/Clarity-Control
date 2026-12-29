import { expect, it } from 'vitest';
import type { MarkupGlobals } from '@clarity/core';
import { changedBits, changedTags } from './changedBits';
import { realDrafts } from './testData.testSupport';

const globals = { variables: '', titles: '', imports: {} } as unknown as MarkupGlobals;
const line = (before: string, after: string) =>
  changedBits(before, after, globals).map(
    ({ lead, before, after, tail, joined, enhanced }) =>
      `${joined ? '+ ' : ''}${enhanced ? 'Enhanced: ' : ''}${lead} [${before}] [${after}] ${tail}`,
  );
const real = (hash: number) => {
  const { basedOn, english } = realDrafts.find((draft) => draft.hash === hash)!;
  return line(basedOn!, english);
};

it('shows the changed values of real drafts with the words around them', () => {
  expect(real(2674202880)).toEqual([
    'Sprint is granted [50%] [58.3%] ',
    '+ faster [(1s→0.5s).] [(1.2s→0.5s).] ',
  ]);
  expect(real(90392189)).toEqual(['Fires two [] [tracking] Void']);
});
it('names an enhanced value apart, without repeating the words around it', () => {
  expect(
    line(
      'Grants {{20}{<enhanced/>25}} Range for 5 seconds.',
      'Grants {{21}{<enhanced/>27}} Range for 5 seconds.',
    ),
  ).toEqual(['Grants [20] [21] Range', 'Enhanced:  [25] [27] ']);
});
it('shows an enhanced change of its own with the values of a base change', () => {
  expect(
    line(
      'Grants 5 Range on every kill, and lasts {{9}{<enhanced/>5}} seconds.',
      'Grants 4 Range on every kill, and lasts {{9}{<enhanced/>4}} seconds.',
    ),
  ).toEqual(['Grants [5] [4] Range', 'Enhanced: kill, and lasts [5] [4] seconds.']);
});
it('has nothing to show when only the markup changes', () => {
  expect(line('Deals **10** damage.', 'Deals **10**  damage.')).toEqual([]);
});
it('shows what changes in the note of a word, which has the same name before and after', () => {
  const debuffed = (weaken: string) =>
    `Kills against <void/><title Void Debuffed [debuffs] /> enemies heal.\n\ntitle debuffs (\nVoid Debuffs are <void Weaken />${weaken}, and <void Volatile />.\n)`;
  expect(line(debuffed(''), debuffed(' for <pve 6 /> <pvp [3] /> seconds'))).toEqual([
    'Void Debuffs are [Weaken,] [Weaken for 6 [3] seconds,] and',
  ]);
  expect(line(debuffed(''), `Also: ${debuffed('')}`)).toEqual([' [] [Also:] Kills']);
});
it('names every changed element tag, which has no text of its own', () => {
  expect(
    changedTags(
      '<solar/>Scorch, <solar/>40 Scorch, <stasis/>Strand, <arc Jolt />, Arc, and <void/>Void.',
      '<solar Scorch />, 40 <solar Scorch />, <strand Strand />, <arc Jolt />, <arc Arc />, and Void.',
    ),
  ).toEqual({
    added: ['Scorch (Solar)', 'Scorch (Solar)', 'Strand (Strand)', 'Arc (Arc)'],
    removed: ['Strand (Stasis)', 'Void (Void)'],
  });
  const none = { added: [], removed: [] };
  expect(changedTags('Lasts 5 seconds.', 'Lasts 6 seconds.')).toEqual(none);
  expect(changedTags('<solar/>40 Scorch', '<solar/>45 Scorch')).toEqual(none);
  expect(changedTags('<stasis/><pvp [50 Slow] /> for', '<stasis/><pvp [60 Slow] /> for')).toEqual(
    none,
  );
  expect(changedTags('for 2s', '<stasis/><pvp [60 Slow] /> for 2s').added).toEqual([
    'Slow (Stasis)',
  ]);
  // A symbol that stands for no word goes, and a tag of its element comes elsewhere.
  expect(changedTags('5: <arc/>: 10. Jolt it', '5: : 10. <arc Jolt /> it')).toEqual({
    added: ['Jolt (Arc)'],
    removed: ['(Arc)'],
  });
});
