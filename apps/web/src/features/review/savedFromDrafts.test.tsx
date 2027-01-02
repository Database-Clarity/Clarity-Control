// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useAuthStore } from '../../stores/auth';
import type { PendingTooltip } from './model';
import { useDraftStore } from '../../stores/drafts';
import { acceptedDraft, rememberAccepted, useSavedFromDrafts } from './savedFromDrafts';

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
      [1, { text: 'Accepted' }],
      [3, { text: 'Accepted' }],
      [4, { text: 'Taken back' }],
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

it('forgets what a draft was accepted over once its edit is saved or discarded', () => {
  useAuthStore.setState({ user: { id: 1, login: 'one', role: 'editor' } as never });
  useDraftStore.setState({ drafts: { 7: {} as never }, hydrated: true, owner: '1' });
  const draft = { text: 'Accepted', unsaved: { before: 'Saved', associated: [] } };
  rememberAccepted([[7, draft]]);
  expect(acceptedDraft(7)).toEqual(draft);
  useDraftStore.setState({ drafts: {} });
  // A new edit of the same tooltip is not compared with the old draft.
  useDraftStore.setState({ drafts: { 7: {} as never } });
  expect(acceptedDraft(7)).toBeUndefined();
});

it('forgets it too when the edit went while this tab was reloading', () => {
  useAuthStore.setState({ user: { id: 1, login: 'one', role: 'editor' } as never });
  const draft = { text: 'Accepted', unsaved: { before: 'Saved', associated: [] } };
  // Nothing is known before the account's stored drafts are read.
  useDraftStore.setState({ drafts: {}, hydrated: false, owner: null });
  rememberAccepted([
    [7, draft],
    [8, draft],
  ]);
  useDraftStore.setState({ hydrated: true });
  expect(acceptedDraft(7)).toEqual(draft);
  // Another account's edit of the same tooltip goes with that account, not with this one's.
  useDraftStore.setState({ drafts: { 7: {} as never }, owner: '2' });
  useDraftStore.setState({ drafts: {}, hydrated: false, owner: '1' });
  expect(acceptedDraft(7)).toEqual(draft);
  useDraftStore.setState({ drafts: { 8: {} as never }, hydrated: true });
  expect(acceptedDraft(7)).toBeUndefined();
  expect(acceptedDraft(8)).toEqual(draft);
});
