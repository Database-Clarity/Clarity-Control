// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import type { WorkQueue } from './model';

vi.mock('../ai/archive', () => ({ postArchivedProposal: vi.fn() }));

const tooltip = (text: string): Tooltip => ({
  hash: 10,
  associated: [],
  text: { en: { text, updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'x' } },
});
const drafts = (text: string) => ({ 10: { base: tooltip('Saved'), next: tooltip(text) } }) as never;
const queue = {
  source: 'drafts',
  items: [{ key: 'a', hash: 10, name: 'Ten' }],
  origin: { path: '/', restore: { updates: true } },
} as unknown as WorkQueue;

/** The app as a page load starts it: only the browser's storage and the unsaved draft are left. */
async function open(text = 'Saved') {
  vi.resetModules();
  const [{ createRoot }, { useQueueKept }, hunks, { useDraftStore }] = await Promise.all([
    import('react-dom/client'),
    import('./useQueue'),
    import('../ai/hunkStore'),
    import('../../stores/drafts'),
  ]);
  const { act: run } = await import('react');
  useDraftStore.setState({ hydrated: true, owner: 'ann', drafts: drafts(text) });
  let kept = false;
  const Probe = () => {
    kept = useQueueKept(queue)(queue.items[0]!);
    return null;
  };
  const root = createRoot(document.createElement('div'));
  await run(async () => root.render(<Probe />));
  const count = (left: number) => hunks.reportHunkCount(10, left);
  return {
    kept: () => kept,
    store: useDraftStore,
    /** Loads a correction of two changes. */
    load: () =>
      run(async () => {
        useDraftStore.setState({ drafts: drafts('Corrected') });
        hunks.startProposal(10, {
          model: 'm',
          guideSha: 'g',
          proposed: 'Corrected',
          changes: [1, 2].map((id) => ({ id, old: `o${id}`, new: `n${id}` })),
          stored: { createdAt: 'c', mismatchNote: '' },
        });
        count(2);
      }),
    decide: (id: number, decision: 'kept' | 'undone', left: number) =>
      run(async () => {
        hunks.recordDecisions([id], decision, 'Corrected');
        count(left);
      }),
    /** Another tab stores its list; this one hears of it. */
    elsewhere: (entries: string[]) =>
      run(async () => {
        localStorage.setItem('clarity-kept-drafts:v1', JSON.stringify(entries));
        window.dispatchEvent(new StorageEvent('storage', { key: 'clarity-kept-drafts:v1' }));
      }),
    set: (state: object) => run(async () => useDraftStore.setState(state)),
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

it('is not kept while nothing was decided, also after a reload', async () => {
  const page = await open();
  await page.load();
  expect(page.kept()).toBe(false);
  expect((await open('Corrected')).kept()).toBe(false);
});

it('is not kept with one change kept and one still open, also after a reload', async () => {
  const page = await open();
  await page.load();
  await page.decide(1, 'kept', 1);
  expect(page.kept()).toBe(false);
  expect((await open('Corrected')).kept()).toBe(false);
});

it('is kept once every change was decided, also after a reload and a hand edit on top', async () => {
  const page = await open();
  await page.load();
  await page.decide(1, 'kept', 1);
  await page.decide(2, 'undone', 0);
  expect(page.kept()).toBe(true);
  const reloaded = await open('Corrected');
  expect(reloaded.kept()).toBe(true);
  await reloaded.set({ drafts: drafts('Corrected, and typed') });
  expect(reloaded.kept()).toBe(true);
  // Loaded again after a discard, and not decided yet.
  await reloaded.set({ drafts: {} });
  await reloaded.load();
  expect((await open('Corrected')).kept()).toBe(false);
});

it('a hand edit alone decides nothing about the correction', async () => {
  expect((await open('Typed')).kept()).toBe(false);
});

it("keeps an account's answer through an account switch, and shows it to no other", async () => {
  const page = await open();
  await page.load();
  await page.decide(1, 'kept', 1);
  await page.decide(2, 'kept', 0);
  await page.set({ drafts: {}, hydrated: false, owner: 'bob' });
  await page.set({ drafts: drafts('Corrected'), hydrated: true });
  expect(page.kept()).toBe(false);
  expect((await open('Corrected')).kept()).toBe(true);
});

it('shows a correction kept in another tab', async () => {
  const page = await open('Corrected');
  expect(page.kept()).toBe(false);
  await page.elsewhere(['ann:10']);
  expect(page.kept()).toBe(true);
});

it('drops what another tab kept once it is discarded and loaded again here', async () => {
  const page = await open('Corrected');
  // The other tab's entry, before this tab has heard of it.
  localStorage.setItem('clarity-kept-drafts:v1', JSON.stringify(['ann:10', 'ann:11']));
  await page.set({ drafts: {} });
  await page.load();
  expect(JSON.parse(localStorage.getItem('clarity-kept-drafts:v1')!)).toEqual(['ann:11']);
  expect((await open('Corrected')).kept()).toBe(false);
});
