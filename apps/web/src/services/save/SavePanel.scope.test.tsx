// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { SaveController } from './SavePanel';
import { useSaveState } from './state';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { editorData, english } from './fixtures.testSupport';

// The real validation pipeline: only the network and chrome are replaced.
const mocks = vi.hoisted(() => ({ save: vi.fn(), validate: vi.fn() }));
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  apiUrl: 'https://api.example',
  save: mocks.save,
}));
vi.mock('../session', () => ({ sessionToken: () => 'token-a' }));
vi.mock('./SaveSummary', () => ({
  SaveSummary: ({ issues }: { issues: { message: string }[] }) =>
    createElement('p', null, issues.map(({ message }) => message).join()),
}));
vi.mock('../../features/navigation/ShellOverlay', () => ({
  ShellOverlay: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));
vi.mock('../../ui/Dialog', () => ({
  Dialog: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) =>
    createElement('div', null, children, footer),
}));

const alice = { id: 1, login: 'alice', role: 'editor' as const };
const unwritten: Tooltip = { hash: 123, text: {}, associated: [] };
let root: Root;
let host: HTMLDivElement;

const saveButton = () =>
  [...host.querySelectorAll('button')].find((b) => b.hasAttribute('data-save-primary'))!;
async function open(base: Tooltip, next: Tooltip) {
  await act(async () =>
    useSaveState.setState({
      locked: true,
      review: {
        changes: [{ hash: 123, base, next }],
        submitted: { 123: { base, next } },
      },
    }),
  );
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.save.mockReset();
  mocks.validate.mockReset();
  mocks.validate.mockImplementation(async (changes, data, fallback, clearing) => {
    const { validateChanges } = await import('./validation');
    return validateChanges(changes, data, fallback, clearing);
  });
  useAuthStore.setState({ user: alice, token: 'token-a', loading: false });
  useDataStore.setState({ data: editorData() });
  useDraftStore.setState({
    drafts: {},
    hydrated: true,
    error: null,
    generation: 3,
    flush: async () => {},
  });
  useSaveState.getState().close();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useSaveState.getState().close();
});

describe('save review validates only the text the change edits', () => {
  const render = () => act(async () => root.render(createElement(SaveController)));

  it('does not block a link-only change on a tooltip whose English is empty', async () => {
    await render();
    await open(unwritten, { ...unwritten, associated: [{ hash: 30, kind: 'related' as const }] });
    expect(saveButton().disabled).toBe(false);
    expect(host.textContent).not.toContain('must not be empty');
  });

  it.each([true, false])(
    'lets an editor clear published English (published: %s)',
    async (published) => {
      const base: Tooltip = { ...unwritten, text: { en: english } };
      const data = editorData();
      if (published) data.bundle.pushed = { 123: 'a'.repeat(64) };
      useDataStore.setState({ data });
      await render();
      await open(base, { ...base, text: { en: { ...english, text: '' } } });
      expect(saveButton().disabled).toBe(!published);
    },
  );

  it('blocks editing English to an error', async () => {
    const base: Tooltip = { ...unwritten, text: { en: english } };
    await render();
    await open(base, { ...base, text: { en: { ...english, text: 'import main from 999' } } });
    expect(saveButton().disabled).toBe(true);
  });
});

describe('a save with a global', () => {
  const id = 'g_damage0001';
  const base: Tooltip = {
    hash: 2,
    associated: [],
    custom: { name: 'Damage', categoryId: 'globals' },
    text: { en: { ...english, text: '15%' } },
  };
  const next = { ...base, text: { en: { ...english, text: '20%' } } };
  const openGlobal = () =>
    act(async () => {
      useDraftStore.setState({ drafts: { [id]: { base, next } } });
      useSaveState.setState({
        locked: true,
        review: {
          changes: [{ hash: 2, global: id, base, next }],
          submitted: { [id]: { base, next } },
        },
      });
    });

  it('says that the page can be closed while a large save lands', async () => {
    await act(async () => root.render(createElement(SaveController)));
    await openGlobal();
    mocks.save.mockReturnValue(new Promise(() => {}));
    await act(async () => saveButton().click());
    expect(mocks.save.mock.calls[0]![0]).toEqual([{ hash: 2, global: id, base, next }]);
    expect(host.textContent).not.toContain('You can close this page now');
    await act(async () =>
      useSaveState.setState(({ progress }) => ({ progress: { ...progress, phase: 'landing' } })),
    );
    expect(host.textContent).toContain('You can close this page now. The save lands by itself');
  });

  it('names a refused global', async () => {
    const { SaveRefusal } = await import('../api');
    await act(async () => root.render(createElement(SaveController)));
    await openGlobal();
    mocks.save.mockRejectedValue(new SaveRefusal(id, 'Not today.'));
    await act(async () => saveButton().click());
    expect(host.textContent).toContain('Damage');
    expect(host.textContent).toContain('Not today');
  });
});

vi.mock('./validationWorker', () => ({ requestSaveValidation: mocks.validate }));

it('blocks while pending, discards stale completions, and fails closed on errors', async () => {
  const completions: ((issues: unknown[]) => void)[] = [];
  mocks.validate.mockImplementation(() => new Promise((resolve) => completions.push(resolve)));
  await act(async () => root.render(createElement(SaveController)));
  await open(unwritten, { ...unwritten, associated: [{ hash: 30, kind: 'related' as const }] });
  expect(host.textContent).toContain('Validating…');
  const button = saveButton();
  expect(button.disabled).toBe(true);
  await act(async () => button.click());
  expect(mocks.save).not.toHaveBeenCalled();
  await act(async () => useDataStore.setState({ data: editorData() }));
  await act(async () => completions[0]([]));
  expect(host.textContent).toContain('Validating…');
  await act(async () =>
    completions[1]([
      { severity: 'error', hash: 123, lang: 'en', message: 'blocked', from: 0, to: 0 },
    ]),
  );
  expect(saveButton().disabled).toBe(true);
  // Replacing the review snapshot immediately invalidates the old result.
  mocks.validate.mockRejectedValue(new Error('Worker unavailable'));
  await open(unwritten, { ...unwritten, associated: [{ hash: 31, kind: 'related' as const }] });
  expect(saveButton().disabled).toBe(true);
  expect(host.textContent).toContain('Worker unavailable');
});
it('ignores a completion after closing and validates a later review', async () => {
  let complete!: (issues: unknown[]) => void;
  mocks.validate.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  await act(async () => root.render(createElement(SaveController)));
  await open(unwritten, { ...unwritten, associated: [{ hash: 30, kind: 'related' as const }] });
  const close = host.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
  await act(async () => close.click());
  await act(async () => complete([]));
  expect(host.querySelector('[data-save-primary]')).toBeNull();
  await open(unwritten, { ...unwritten, associated: [{ hash: 31, kind: 'related' as const }] });
  expect(saveButton().disabled).toBe(false);
});
it('checks nothing while a save is under way, and checks again when it fails', async () => {
  let fail!: (error: Error) => void;
  mocks.save.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  const warning = { severity: 'warning', hash: 123, lang: 'en', message: 'Look again', from: 0 };
  mocks.validate.mockResolvedValue([warning]);
  await act(async () => root.render(createElement(SaveController)));
  const next = { ...unwritten, associated: [{ hash: 30, kind: 'related' as const }] };
  useDraftStore.setState({ drafts: { 123: { base: unwritten, next } } });
  await open(unwritten, next);
  await act(async () => saveButton().click());
  expect(mocks.save).toHaveBeenCalledTimes(1);
  const before = mocks.validate.mock.calls.length;
  // As a save that lands does: the data is new while the review is still open.
  const data = editorData();
  await act(async () => useDataStore.setState({ data }));
  expect(mocks.validate).toHaveBeenCalledTimes(before);
  expect(host.textContent).toContain('Look again');
  expect(saveButton().disabled).toBe(true);
  let complete!: (issues: unknown[]) => void;
  mocks.validate.mockReturnValue(new Promise((resolve) => (complete = resolve)));
  await act(async () => fail(new Error('Connection lost')));
  // The new data has not been checked: no Retry before the answer.
  expect(mocks.validate.mock.calls.slice(before).map(([, against]) => against)).toEqual([data]);
  expect(saveButton().disabled).toBe(true);
  await act(async () => complete([]));
  expect(saveButton().disabled).toBe(false);
});
