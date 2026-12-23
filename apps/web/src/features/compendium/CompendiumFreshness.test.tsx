// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../stores/auth';
import { CompendiumFreshness } from './CompendiumFreshness';
import { useCompendiumStore } from './store';

vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiUrl: 'https://api.example.com',
}));

const originalAuth = useAuthStore.getState();
const originalStore = useCompendiumStore.getState();
const failure = {
  refused: false,
  reason: 'stopped at "Fetch and parse all Compendium tabs"',
  failedAt: '2026-12-20T14:01:00Z',
  runUrl: 'https://example.com/run',
};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  useCompendiumStore.setState({
    data: { fetchedAt: '2026-12-17T08:00:00Z', tabs: [] },
    successfulCheckAt: null,
    importFailure: null,
    load: async () => {},
    loadCheckStatus: async () => {},
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useAuthStore.setState(originalAuth);
  useCompendiumStore.setState(originalStore);
});

async function show(role: 'editor' | 'translator', state = {}) {
  useAuthStore.setState({
    user: { id: 1, login: 'alice', role } as never,
    loading: false,
  });
  useCompendiumStore.setState(state);
  await act(async () => root.render(<CompendiumFreshness />));
}
const lines = () => [...host.querySelectorAll('section > div:first-child > p')];
/** The last check's line as a reader sees it. */
const seen = () =>
  [...lines()[1]!.children].filter((part) => !part.className.includes('placeholder'));

it('keeps the line for the last check from the start, and looks as before when nothing failed', async () => {
  await show('editor');
  expect(lines()).toHaveLength(2);
  expect(seen()).toHaveLength(0);
  await show('editor', { successfulCheckAt: '2026-12-20T12:33:00Z' });
  expect(lines()).toHaveLength(2);
  expect(seen()[0]!.textContent).toMatch(/^Last successful check /);
  expect(lines()[1]!.querySelector('button')).toBeNull();
});

it('shows a failure on that line, and says what failed with a link to the run', async () => {
  await show('editor', { successfulCheckAt: '2026-12-20T12:33:00Z', importFailure: failure });
  expect(lines()).toHaveLength(2);
  expect(seen()).toHaveLength(1);
  expect(seen()[0]!.textContent).toMatch(/^Import failing since /);
  await act(async () => lines()[1]!.querySelector('button')!.click());
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain('stopped at "Fetch and parse all Compendium tabs"');
  expect(dialog.textContent).toContain('at the last good import');
  expect(dialog.querySelector('a')!.href).toBe(failure.runUrl);
});

it('names a refused sheet and what a person has to do', async () => {
  await show('editor', { importFailure: { ...failure, refused: true } });
  expect(seen()[0]!.textContent).toMatch(/^Sheet refused since /);
  await act(async () => lines()[1]!.querySelector('button')!.click());
  const { textContent } = document.querySelector('[role="dialog"]')!;
  expect(textContent).toContain('lost over a fifth of its rows');
  expect(textContent).toContain('put the rows back');
  expect(textContent).toContain('allow_shrink');
});

it('names the refused tabs when the importer did', async () => {
  const tabs = 'Arc (59 rows before, gone now), Weapon Perks (407 rows before, 195 now)';
  await show('editor', { importFailure: { ...failure, refused: true, tabs } });
  await act(async () => lines()[1]!.querySelector('button')!.click());
  const { textContent } = document.querySelector('[role="dialog"]')!;
  expect(textContent).toContain(
    `These tabs are gone, or lost over a fifth of their rows: ${tabs}. The published data stays`,
  );
  expect(textContent).toContain('put the rows back');
});

it('tells a translator nothing about imports', async () => {
  await show('translator', { importFailure: failure });
  expect(lines()).toHaveLength(1);
});
