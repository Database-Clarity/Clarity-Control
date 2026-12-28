// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useAuthStore } from '../../stores/auth';
import type { PendingTooltip } from './model';
import { rememberAccepted, useSavedFromDrafts } from './savedFromDrafts';

const entry = (hash: number, text: string, more: Partial<PendingTooltip> = {}) =>
  ({ tooltip: { hash, text: { en: { text } }, associated: [] }, ...more }) as PendingTooltip;

it('names exactly the waiting changes whose saved text was accepted in Drafts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useAuthStore.setState({ user: { id: 1, login: 'one', role: 'editor' } as never });
  const entries = [
    entry(1, 'Accepted'),
    entry(2, 'Saved by someone else'),
    entry(3, 'Changed again since'),
    entry(4, 'Taken back'),
    entry(1, 'Accepted', { lane: { lang: 'de' } } as never),
  ];
  let found: number[] = [];
  function Probe() {
    found = useSavedFromDrafts(entries).map(({ tooltip }) => tooltip.hash);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
  expect(found).toEqual([]);
  await act(async () => {
    rememberAccepted([
      [1, 'Accepted'],
      [3, 'Accepted'],
      [4, 'Taken back'],
    ]);
    rememberAccepted([[4]]);
  });
  expect(found).toEqual([1]);
  // Another account in this tab did not accept them.
  await act(async () =>
    useAuthStore.setState({ user: { id: 2, login: 'two', role: 'editor' } as never }),
  );
  expect(found).toEqual([]);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
