// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { createDraftStore, useDraftStore } from '../../stores/drafts';
import { SaveRefusal, type Change } from '../api';
import { createIndexedDbStorage } from '../draftStorage';
import { editorData, tooltip } from './fixtures.testSupport';
import { openDraftSaveReview } from './openReview';
import { SaveController } from './SavePanel';
import { useSaveState } from './state';

/** A save review that is open here, while the other tab goes on with the same drafts. */
const mocks = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock('../api', async (original) => ({
  ...(await original<typeof import('../api')>()),
  apiUrl: 'https://api.example',
  save: mocks.save,
}));
vi.mock('../session', () => ({ sessionToken: () => 'token-a' }));
vi.mock('../../features/ai/archive', () => ({ postArchivedProposal: vi.fn() }));
vi.mock('./pipeline', () => ({
  permissionError: () => null,
  prepareChanges: async (changes: unknown) => changes,
}));
vi.mock('./validationWorker', () => ({ requestSaveValidation: async () => [] }));
vi.mock('./SaveSummary', () => ({ SaveSummary: () => null }));
vi.mock('../../features/navigation/ShellOverlay', () => ({
  ShellOverlay: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));

const [first, second, third] = [123, 789, 790].map((hash): Tooltip => ({ ...tooltip, hash })) as [
  Tooltip,
  Tooltip,
  Tooltip,
];
const outdated = 'Close this review, then open it again.';
let host: HTMLDivElement;
let root: Root;
let account = 100;
let other: ReturnType<typeof createDraftStore>;
const here = () => useDraftStore.getState();
/** Lets both tabs store, hear of it, and read. */
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 60))));
const saveButton = () =>
  [...host.querySelectorAll('button')].find((b) => b.hasAttribute('data-save-primary'))!;
const save = async () => {
  await act(async () => saveButton().click());
  await settle();
};
const sent = () =>
  mocks.save.mock.calls.map(([changes]) => (changes as Change[]).map(({ hash }) => hash));

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.save.mockReset();
  mocks.save.mockImplementation(async (changes: Change[]) => ({
    kind: 'saved',
    commit: 'c'.repeat(40),
    tooltips: changes.map(({ next }) => next),
  }));
  const id = ++account;
  useAuthStore.setState({
    user: { id, login: 'alice', role: 'editor' },
    token: 'token-a',
    loading: false,
  });
  const data = editorData();
  useDataStore.setState({
    data: {
      ...data,
      bundle: { ...data.bundle, tooltips: { 123: first, 789: second, 790: third } },
    },
    copies: 'ready',
  });
  useSaveState.getState().close();
  await here().activate(id);
  here().edit(first, 'en', 'First', 'alice');
  here().edit(second, 'en', 'Second', 'alice');
  await here().flush();
  other = createDraftStore(createIndexedDbStorage('tooltips', `other tab ${id}`));
  await other.getState().activate(id);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () =>
    root.render(createElement(MemoryRouter, null, createElement(SaveController))),
  );
  await act(async () => openDraftSaveReview());
  await settle();
  expect(saveButton().disabled).toBe(false);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await other.getState().activate(null);
});

it('does not save a draft that was discarded in the other tab', async () => {
  other.getState().discard(123);
  await settle();
  await save();
  expect(sent()).toEqual([]);
  expect(host.textContent).toContain(outdated);
  // As the message says: the new review holds what is left.
  await act(async () => useSaveState.getState().close());
  await act(async () => openDraftSaveReview());
  await settle();
  await save();
  expect(sent()).toEqual([[789]]);
  expect(here().drafts).toEqual({});
});

it('does not save the older text of a draft that was edited in the other tab', async () => {
  other.getState().edit(first, 'en', 'First, corrected', 'alice');
  await settle();
  await save();
  expect(sent()).toEqual([]);
  expect(host.textContent).toContain(outdated);
  expect(here().drafts[123]!.next.text.en!.text).toBe('First, corrected');
});

it('saves although the other tab changed another tooltip, or stored the same text again', async () => {
  const { updatedAt } = here().drafts[123]!.next.text.en!;
  other.getState().edit(third, 'en', 'Third', 'alice');
  await vi.waitFor(() => expect(new Date().toISOString() > updatedAt).toBe(true));
  other.getState().edit(first, 'en', 'First', 'bob');
  await settle();
  expect(here().drafts[123]!.next.text.en!.updatedAt).not.toBe(updatedAt);
  await save();
  expect(sent()).toEqual([[123, 789]]);
  expect(here().drafts[790]!.next.text.en!.text).toBe('Third');
});

it('lets Retry send the same drafts again after a lost answer', async () => {
  mocks.save.mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await save();
  expect(host.textContent).toContain('Could not reach');
  other.getState().edit(third, 'en', 'Third', 'alice');
  await settle();
  await save();
  expect(sent()).toEqual([
    [123, 789],
    [123, 789],
  ]);
  expect(Object.keys(here().drafts)).toEqual(['790']);
});

it.each([
  ['the server refused a row', new SaveRefusal(789, 'Not today.')],
  ['the server failed', new Error('API HTTP 503: Try again.')],
  ['the answer was lost', new TypeError('Failed to fetch')],
])('does not let Retry save a discarded draft after %s', async (_why, error) => {
  mocks.save.mockRejectedValueOnce(error);
  await save();
  other.getState().discard(123);
  await settle();
  await save();
  expect(sent()).toHaveLength(1);
  expect(host.textContent).toContain(outdated);
  expect(Object.keys(here().drafts)).toEqual(['789']);
});
