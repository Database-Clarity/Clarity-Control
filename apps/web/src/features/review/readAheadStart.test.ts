// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EditorData } from '../../stores/data';

vi.mock('../../services/history', () => ({ getPushedVersion: () => new Promise(() => {}) }));
vi.mock('./fingerprints', () => ({
  prepareFingerprintWorker: () => {},
  fingerprintDigests: async (tooltips: { hash: number }[]) =>
    tooltips.map(({ hash }) => ({ hash: `saved-${hash}`, bare: `bare-${hash}` })),
}));

const data = (pushed: string) =>
  ({
    bundle: {
      tooltips: {
        100: {
          hash: 100,
          text: { en: { text: 'Saved', updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'x' } },
          associated: [],
        },
      },
      pushed: { 100: pushed },
    },
    items: { 100: { name: 'Perk', categoryId: 'perk' } },
    aliases: {},
    categories: [],
  }) as unknown as EditorData;
/** One for each run that began; a run goes on until its signal is aborted. */
let runs: AbortController[];
const live = () => runs.filter(({ signal }) => !signal.aborted);
const rest = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function open() {
  vi.resetModules();
  runs = [];
  vi.stubGlobal(
    'AbortController',
    class extends AbortController {
      constructor() {
        super();
        runs.push(this);
      }
    },
  );
  vi.stubGlobal('Worker', class {});
  vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 5));
  const { useAuthStore } = await import('../../stores/auth');
  const { useDataStore } = await import('../../stores/data');
  const { useReviewSession } = await import('./session');
  await import('./model');
  return { useAuthStore, useDataStore, useReviewSession };
}
let stores: Awaited<ReturnType<typeof open>>;
beforeEach(async () => {
  stores = await open();
  stores.useAuthStore.setState({ user: { id: 1, login: 'm', role: 'maintainer' } as never });
});
afterEach(() => {
  live().forEach((run) => run.abort());
  vi.unstubAllGlobals();
});

it('keeps one run at a time, and newer data or a sign-out ends it', async () => {
  const { useAuthStore, useDataStore, useReviewSession } = stores;
  // The new data confirms an own publish: that session change prepares the same data again.
  useReviewSession.setState({
    acknowledgments: { 100: { digest: 'published', previous: 'before' } },
  });
  useDataStore.setState({ data: data('published') });
  await vi.waitFor(() => expect(runs).toHaveLength(2), 5000);
  expect(live()).toHaveLength(1);
  const [first] = live();
  useDataStore.setState({ data: data('other') });
  expect(first!.signal.aborted).toBe(true);
  await vi.waitFor(() => expect(live()).toHaveLength(1), 5000);
  useAuthStore.setState({ user: null });
  expect(live()).toHaveLength(0);
});

it('waits for the Compendium copies', async () => {
  const { useDataStore } = stores;
  useDataStore.setState({ data: data('other'), copies: 'loading' });
  await rest(150);
  expect(runs).toHaveLength(0);
  useDataStore.setState({ copies: 'ready' });
  await vi.waitFor(() => expect(live()).toHaveLength(1), 5000);
});
