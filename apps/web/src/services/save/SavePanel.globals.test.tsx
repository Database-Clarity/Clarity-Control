// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { globalsUnavailableMessage, type Tooltip } from '@clarity/core';
import type { Change } from '../api';
import { editorData, tooltip } from './fixtures.testSupport';

const mocks = vi.hoisted(() => ({ save: vi.fn(), stage: vi.fn() }));
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  apiUrl: 'https://worker.example',
  save: mocks.save,
}));
vi.mock('./stagedCurrentSave', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./stagedCurrentSave')>()),
  stageCurrentSave: mocks.stage,
}));
vi.mock('../session', () => ({ sessionToken: () => 'token-a' }));
vi.mock('./pipeline', () => ({
  permissionError: () => null,
  validateChanges: () => [],
  prepareChanges: async (changes: unknown) => changes,
}));
vi.mock('./validationWorker', () => ({ requestSaveValidation: async () => [] }));
vi.mock('./SaveSummary', () => ({ SaveSummary: () => null }));
vi.mock('../../features/navigation/ShellOverlay', () => ({
  ShellOverlay: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));
vi.mock('../../ui/Dialog', () => ({
  Dialog: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) =>
    createElement('div', null, children, footer),
}));

const id = 'g_damage0001';
const cell = (text: string) => ({ text, updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'alice' });
const variable = (name: string, text = '15%'): Tooltip => ({
  hash: 2,
  custom: { name, categoryId: 'globals' },
  associated: [],
  text: { en: cell(text) },
});
const worded = (base: Tooltip, text: string): Tooltip => ({ ...base, text: { en: cell(text) } });
const other: Tooltip = { ...tooltip, hash: 200, text: { en: cell('T200') } };

let root: Root;
let host: HTMLDivElement;
beforeAll(() => {
  vi.stubEnv('VITE_API_URL', 'https://worker.example/');
  vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
});
afterAll(() => vi.unstubAllEnvs());
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  mocks.save.mockReset();
  mocks.stage.mockReset();
});

async function open(changes: Change[]) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const { SaveController } = await import('./SavePanel');
  const { useSaveState } = await import('./state');
  const { SaveRefusal } = await import('../api');
  const { useAuthStore } = await import('../../stores/auth');
  const { useDataStore } = await import('../../stores/data');
  const { useDraftStore } = await import('../../stores/drafts');
  useSaveState.getState().close();
  useAuthStore.setState({
    user: { id: 1, login: 'alice', role: 'editor' },
    token: 'token-a',
    loading: false,
  });
  useDataStore.setState({ data: editorData() });
  const submitted = Object.fromEntries(
    changes.map(({ hash, global, base, next }) => [global ?? hash, { base: base ?? next, next }]),
  );
  useDraftStore.setState({
    drafts: submitted,
    hydrated: true,
    error: null,
    generation: 3,
    owner: '1',
    external: false,
    flush: async () => {},
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(SaveController)));
  await act(async () => useSaveState.setState({ locked: true, review: { changes, submitted } }));
  const settle = async (done: () => boolean) => {
    for (let i = 0; i < 300 && !done(); i++)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
  };
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((node) => node.textContent === text);
  const save = async () => {
    const primary = host.querySelector<HTMLButtonElement>('[data-save-primary]')!;
    await settle(() => !primary.disabled);
    await act(async () => primary.click());
  };
  const keys = () =>
    useSaveState.getState().review!.changes.map(({ hash, global }) => global ?? hash);
  return { settle, button, save, keys, SaveRefusal };
}

it('leaves out the rows that use the new name of a refused global, and says which', async () => {
  const view = await open([
    { hash: 2, global: id, base: variable('Damage'), next: variable('Harm') },
    { hash: 123, base: tooltip, next: worded(tooltip, 'Now #Harm.') },
    { hash: 200, base: other, next: worded(other, 'Still plain.') },
  ]);
  mocks.stage.mockRejectedValue(new view.SaveRefusal(id, 'Harm: not now'));
  await view.save();
  await view.settle(() => !!view.button('Review remaining changes'));
  await act(async () => view.button('Review remaining changes')!.click());
  expect(view.keys()).toEqual([200]);
  expect(host.textContent).toContain(
    'Also left out, because they use a new name of a global that is left out:',
  );
  expect(host.textContent).toContain('Their drafts are kept.');
});

it('offers to save the tooltips alone while globals cannot be saved', async () => {
  const view = await open([
    { hash: 2, global: id, base: variable('Damage'), next: variable('Damage', '20%') },
    { hash: 123, base: tooltip, next: worded(tooltip, 'Edited.') },
  ]);
  mocks.save.mockRejectedValue(new Error(globalsUnavailableMessage));
  await view.save();
  await view.settle(() => !!view.button('Save the tooltips only'));
  expect(view.button('Review remaining changes')).toBeUndefined();
  await act(async () => view.button('Save the tooltips only')!.click());
  expect(view.keys()).toEqual([123]);
});

it('says why a save with a global has no batch to go to', async () => {
  await open([{ hash: 2, global: id, base: variable('Damage'), next: variable('Damage', '20%') }]);
  expect(host.textContent).toContain('Globals cannot go into a batch: this save goes to Current.');
});
