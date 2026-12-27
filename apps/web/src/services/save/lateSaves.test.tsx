// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import type { SaveReceipt } from '../draftStorage';
import { editorData, tooltip } from './fixtures.testSupport';
import { browserId, useLateSaves, type LateSave } from './lateSaves';
import { useLateSaveText } from './lateSaveText';

const mocks = vi.hoisted(() => ({
  seen: vi.fn<(ids: string[]) => void>(),
  receipts: vi.fn(async (): Promise<unknown[]> => []),
}));
vi.mock('../apiAuth', async (original) => ({
  ...(await original<typeof import('../apiAuth')>()),
  apiRequest: async (_: string, init: RequestInit) => {
    mocks.seen((JSON.parse(String(init.body)) as { ids: string[] }).ids);
    return new Response('{}');
  },
}));
vi.mock('../draftStorage', async (original) => ({
  ...(await original<typeof import('../draftStorage')>()),
  readSaveReceipts: mocks.receipts,
}));

let root: Root;
let host: HTMLDivElement;
/** This tab remembers what it has shown, so each test has ids of its own. */
let a = '';
let b = '';
const late = (value: Partial<LateSave> = {}): LateSave => ({
  id: a,
  at: 1,
  keys: ['123'],
  more: 0,
  browser: 'elsewhere',
  ended: 'changed',
  reason: null,
  ...value,
});
const show = async (...saves: LateSave[]) => {
  await act(async () => {
    await useLateSaves.getState().adopt(saves, '1', () => true);
  });
  return host.textContent;
};
const draft = { base: tooltip, next: tooltip };
const Probe = () => createElement('p', null, useLateSaveText());

const stored = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
};
beforeEach(async () => {
  stored.clear();
  a = crypto.randomUUID();
  b = crypto.randomUUID();
  vi.stubGlobal('localStorage', localStorage);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.seen.mockClear();
  mocks.receipts.mockReset().mockResolvedValue([]);
  const data = editorData();
  const named = Object.fromEntries(
    ['Alpha', 'Beta', 'Gamma', 'Delta'].map((name, index) => [
      123 + index,
      { ...data.items[123], hash: 123 + index, name },
    ]),
  );
  useDataStore.setState({ data: { ...data, items: named as never } });
  useDraftStore.setState({ drafts: {}, hydrated: true, error: null, owner: '1' });
  useLateSaves.setState({ saves: [] });
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(createElement(Probe)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('says which tooltips were not saved, why, and that the text is in another browser', async () => {
  expect(await show()).toBe('');
  expect(await show(late())).toBe(
    'Not saved: Alpha (somebody else changed it first). The text is still a draft in the browser where you saved it.',
  );
  expect(
    await show(late({ keys: ['123', '124', '125'], ended: 'failed', reason: 'The data moved.' })),
  ).toBe(
    'Not saved: Alpha, Beta, and Gamma (The data moved). The texts are still drafts in the browser where you saved them.',
  );
  expect(await show(late({ keys: ['123', '124', '125'], more: 1233 }))).toContain(
    'Alpha, Beta, and 1,234 more (somebody else changed one of them first)',
  );
  // Without a known outcome it never says that the text was not saved.
  const lost = await show(late({ ended: 'lost' }));
  expect(lost).toMatch(/^Maybe not saved: Alpha \(how it ended is not known\)\./);
  expect(lost).not.toContain('Not saved');
  expect(await show(late({ ended: 'lost', reason: 'the server had a problem' }))).toMatch(
    /^Maybe not saved: Alpha \(the server had a problem\)\./,
  );
  expect(mocks.seen).not.toHaveBeenCalled();
});

it('says that the draft is here, and is done once that draft is gone', async () => {
  // Only a save makes the id, so that a new address takes over the one that belongs to its drafts.
  await show(late());
  expect(browserId()).toBeNull();
  const mine = late({ browser: browserId(true), keys: ['123', '124'] });
  useDraftStore.setState({ hydrated: false });
  // Drafts are still loading: nothing is known, so nothing is answered.
  expect(await show(mine)).toBe('');
  expect(mocks.seen).not.toHaveBeenCalled();
  await act(async () => useDraftStore.setState({ drafts: { 123: draft }, hydrated: true }));
  expect(host.textContent).toBe(
    'Not saved: Alpha (somebody else changed it first). The draft is still here: review and save again.',
  );
  // Another browser's failure of the same tooltip is a different text.
  expect(await show(mine, late({ id: b }))).toContain('Some of the texts are still drafts here');
  await act(async () => useDraftStore.setState({ drafts: {} }));
  expect(host.textContent).toContain('in the browser where you saved it');
  expect(mocks.seen.mock.calls).toEqual([[[a]]]);
  expect(useLateSaves.getState().saves.map(({ id }) => id)).toEqual([b]);
});

it('goes away when dismissed, or when the tooltips are saved again here', async () => {
  await show(late({ keys: ['123', '124'] }), late({ id: b, keys: ['123'] }));
  await act(async () => useLateSaves.getState().saved([123]));
  expect(host.textContent).toMatch(/^Not saved: Beta \(/);
  expect(mocks.seen.mock.calls).toEqual([[[b]]]);
  await act(async () => useLateSaves.getState().seen());
  expect(host.textContent).toBe('');
  expect(mocks.seen.mock.calls.at(-1)).toEqual([[a]]);
  // An answer that was on its way meanwhile does not bring it back.
  expect(await show(late())).toBe('');
});

it('counts as seen only once somebody looks at the page', async () => {
  const look = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await show(late());
  act(() => useLateSaves.getState().seen([a]));
  expect(host.textContent).toBe('');
  expect(mocks.seen).not.toHaveBeenCalled();
  look.mockRestore();
  document.dispatchEvent(new Event('visibilitychange'));
  document.dispatchEvent(new Event('visibilitychange'));
  expect(mocks.seen.mock.calls).toEqual([[[a]]]);
});

it('waits for the recovery of a large save of this browser, and drops an answer that came too late', async () => {
  mocks.receipts.mockResolvedValue([{ stageId: a } as SaveReceipt]);
  useDraftStore.setState({ drafts: { 123: draft } });
  expect(await show(late({ browser: browserId(true) }))).toBe('');
  expect(mocks.seen).not.toHaveBeenCalled();
  // Recovery had nothing to say about it.
  act(() => useLateSaves.getState().pass(a));
  expect(host.textContent).toContain('Not saved: Alpha');
  expect(await show(late({ browser: browserId() }))).toContain('Not saved: Alpha');
  act(() => useLateSaves.setState({ saves: [] }));
  await act(() => useLateSaves.getState().adopt([late()], '1', () => false));
  expect(host.textContent).toBe('');
});
