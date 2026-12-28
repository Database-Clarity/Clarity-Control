// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import './model';

const { batches, digests, start } = vi.hoisted(() => {
  // jsdom has no requestIdleCallback either. model.ts prepares ahead only where there are workers.
  Object.assign(globalThis, { Worker: class {} });
  return { batches: vi.fn(), digests: vi.fn(async () => []), start: vi.fn() };
});
vi.mock('./fingerprints', () => ({ prepareFingerprintWorker: start, fingerprintDigests: digests }));
vi.mock('./subview', () => ({ preloadSubviews: batches }));
vi.mock('../../services/history', () => ({ getPushedVersion: () => new Promise(() => {}) }));

afterEach(() => {
  useAuthStore.setState({ user: null });
  useDataStore.setState({ data: null, copies: 'ready' });
  document.body.innerHTML = '';
  vi.useRealTimers();
});

it('prepares Review in Safari, but only once the page has loaded', async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<main aria-busy="true"></main>';
  useAuthStore.setState({ user: { id: 1, login: 'm', role: 'maintainer' } as never });
  useDataStore.setState({
    data: {
      bundle: {
        tooltips: {
          100: {
            hash: 100,
            text: { en: { text: 'Saved', updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'x' } },
            associated: [],
          },
        },
        pushed: { 100: 'other' },
      },
      items: { 100: { name: 'Perk', categoryId: 'perk' } },
      aliases: {},
      categories: [],
    } as unknown as EditorData,
  });
  await vi.advanceTimersByTimeAsync(5000);
  expect(start).not.toHaveBeenCalled();
  expect(digests).not.toHaveBeenCalled();
  expect(batches).not.toHaveBeenCalled();
  document.body.innerHTML = '<main></main>';
  await vi.advanceTimersByTimeAsync(250);
  expect(digests).toHaveBeenCalled();
  // Its stylesheet must be there before Review opens with its rows ready.
  expect(batches).toHaveBeenCalled();
});
