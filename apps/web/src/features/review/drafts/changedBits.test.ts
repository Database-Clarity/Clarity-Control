import { expect, it } from 'vitest';
import type { MarkupGlobals } from '@clarity/core';
import { changedBits } from './changedBits';
import { realDrafts } from './testData.testSupport';

const globals = { variables: '', titles: '', imports: {} } as unknown as MarkupGlobals;
const line = (before: string, after: string) =>
  changedBits(before, after, globals).map(
    ({ lead, before, after, tail, enhanced }) =>
      `${enhanced ? 'Enhanced: ' : ''}${lead} [${before}] [${after}] ${tail}`,
  );
const real = (hash: number) => {
  const { basedOn, english } = realDrafts.find((draft) => draft.hash === hash)!;
  return line(basedOn!, english);
};

it('shows the changed values of real drafts with the words around them', () => {
  expect(real(2674202880)).toEqual([
    'Sprint is granted [50%] [58.3%] faster',
    'faster [(1s→0.5s).] [(1.2s→0.5s).] ',
  ]);
  expect(real(90392189)).toEqual(['Fires two [] [tracking] Void']);
});
it('names an enhanced value apart, without repeating the words around it', () => {
  expect(
    line(
      'Grants {{20}{<enhanced/>25}} Range for 5 seconds.',
      'Grants {{21}{<enhanced/>27}} Range for 5 seconds.',
    ),
  ).toEqual(['Grants [20] [21] Range', 'Enhanced:  [🡅25] [🡅27] ']);
});
it('has nothing to show when only the markup changes', () => {
  expect(line('Deals **10** damage.', 'Deals **10**  damage.')).toEqual([]);
});
