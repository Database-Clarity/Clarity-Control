import { afterEach, expect, it, vi } from 'vitest';
import {
  compendiumRefreshStatus,
  loadCompendium,
  requestCompendiumRefresh,
} from '../../services/compendium';
import { useAuthStore } from '../../stores/auth';
import { useCompendiumStore } from './store';

vi.mock('../../services/compendium', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/compendium')>()),
  compendiumRefreshStatus: vi.fn(),
  loadCompendium: vi.fn(),
  requestCompendiumRefresh: vi.fn(),
}));

const initial = useCompendiumStore.getInitialState();
const previous = { fetchedAt: '2026-11-28T08:00:00Z', tabs: [] };
const run = {
  id: 2,
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-11-29T07:45:00Z',
  html_url: 'https://example.com/run',
};
const checked = '2026-11-29T07:50:00Z';
afterEach(() => {
  useCompendiumStore.setState(initial, true);
  vi.resetAllMocks();
});

it.each([true, false])(
  'advances the check on unchanged success (reload failure: %s)',
  async (failReload) => {
    useCompendiumStore.setState({ data: previous, successfulCheckAt: previous.fetchedAt });
    vi.mocked(requestCompendiumRefresh).mockResolvedValue({
      requestedAt: run.created_at,
      runId: 2,
    });
    vi.mocked(compendiumRefreshStatus).mockResolvedValue({
      run,
      successfulCheckAt: checked,
    });
    if (failReload) vi.mocked(loadCompendium).mockRejectedValue(new Error('503'));
    else vi.mocked(loadCompendium).mockResolvedValue(previous);

    await useCompendiumStore.getState().refresh();

    expect(loadCompendium).toHaveBeenCalledTimes(1);
    expect(useCompendiumStore.getState()).toMatchObject({
      data: previous,
      successfulCheckAt: checked,
      refreshMessage: failReload
        ? 'Compendium check succeeded.'
        : 'Compendium is up to date; the successful refresh found no content changes.',
      error: failReload ? 'Cannot reload published Compendium data: 503' : null,
      refreshing: false,
    });
  },
);

it.each([
  { ...run, status: 'queued', conclusion: null },
  { ...run, conclusion: 'failure' },
])('recovers the previous completion on a fresh load with $status/$conclusion', async (latest) => {
  vi.mocked(compendiumRefreshStatus).mockResolvedValue({ run: latest, successfulCheckAt: checked });

  await useCompendiumStore.getState().loadCheckStatus();

  expect(compendiumRefreshStatus).toHaveBeenCalledWith(true);
  expect(useCompendiumStore.getState().successfulCheckAt).toBe(checked);
});

it('retains the displayed completion through stale status, an older API, and a failed refresh', async () => {
  useCompendiumStore.setState({ data: previous, successfulCheckAt: checked });
  const status = vi.mocked(compendiumRefreshStatus);
  status.mockResolvedValueOnce({ run, successfulCheckAt: '2026-11-29T06:00:00Z' });
  status.mockResolvedValueOnce({ run });
  status.mockResolvedValueOnce({ run: { ...run, conclusion: 'failure' }, successfulCheckAt: null });
  vi.mocked(requestCompendiumRefresh).mockResolvedValue({ requestedAt: run.created_at, runId: 2 });

  const { loadCheckStatus, refresh } = useCompendiumStore.getState();
  await loadCheckStatus();
  expect(useCompendiumStore.getState().successfulCheckAt).toBe(checked);
  await loadCheckStatus();
  expect(useCompendiumStore.getState().successfulCheckAt).toBe(checked);
  await refresh();

  expect(loadCompendium).not.toHaveBeenCalled();
  expect(useCompendiumStore.getState()).toMatchObject({
    data: previous,
    successfulCheckAt: checked,
    refreshMessage: null,
    error: 'Compendium refresh failed: Refresh failure; see https://example.com/run',
    refreshing: false,
  });
});

const importFailure = {
  refused: true,
  reason: 'ended as "failure"',
  failedAt: '2026-11-29T07:46:00Z',
  runUrl: run.html_url,
};

it('keeps why the last import failed until a later answer or a successful refresh clears it', async () => {
  const status = vi.mocked(compendiumRefreshStatus);
  const { loadCheckStatus, refresh } = useCompendiumStore.getState();
  status.mockResolvedValueOnce({ run, successfulCheckAt: checked, failure: importFailure });
  await loadCheckStatus();
  expect(useCompendiumStore.getState()).toMatchObject({
    importFailure,
    successfulCheckAt: checked,
  });
  status.mockRejectedValueOnce(new Error('offline'));
  await loadCheckStatus();
  expect(useCompendiumStore.getState().importFailure).toEqual(importFailure);
  status.mockResolvedValueOnce({ run, successfulCheckAt: checked });
  await loadCheckStatus();
  expect(useCompendiumStore.getState().importFailure).toBeNull();

  useCompendiumStore.setState({ importFailure });
  status.mockResolvedValueOnce({ run, successfulCheckAt: checked });
  vi.mocked(requestCompendiumRefresh).mockResolvedValue({ requestedAt: run.created_at, runId: 2 });
  vi.mocked(loadCompendium).mockResolvedValue(previous);
  await refresh();
  expect(useCompendiumStore.getState().importFailure).toBeNull();
});

it('asks why after a refresh started by hand failed', async () => {
  const status = vi.mocked(compendiumRefreshStatus);
  const failedRun = { ...run, conclusion: 'failure' };
  status.mockResolvedValueOnce({ run: failedRun, successfulCheckAt: null });
  status.mockResolvedValueOnce({
    run: failedRun,
    successfulCheckAt: checked,
    failure: importFailure,
  });
  vi.mocked(requestCompendiumRefresh).mockResolvedValue({ requestedAt: run.created_at, runId: 2 });
  await useCompendiumStore.getState().refresh();
  expect(status).toHaveBeenLastCalledWith(true);
  expect(useCompendiumStore.getState()).toMatchObject({ importFailure, refreshing: false });
});

/** A status answer that arrives when the test says so. */
function heldStatus() {
  let answer!: (value: Awaited<ReturnType<typeof compendiumRefreshStatus>>) => void;
  vi.mocked(compendiumRefreshStatus).mockReturnValueOnce(new Promise((done) => (answer = done)));
  return (value: Parameters<typeof answer>[0]) => answer(value);
}

it('drops a status answer that a later question or a refresh has overtaken', async () => {
  const { loadCheckStatus, refresh } = useCompendiumStore.getState();
  const stale = { run, successfulCheckAt: null, failure: importFailure };
  const slow = heldStatus();
  const first = loadCheckStatus();
  vi.mocked(compendiumRefreshStatus).mockResolvedValueOnce({ run, successfulCheckAt: checked });
  await loadCheckStatus();
  slow(stale);
  await first;
  expect(useCompendiumStore.getState().importFailure).toBeNull();

  const slower = heldStatus();
  const second = loadCheckStatus();
  vi.mocked(compendiumRefreshStatus).mockResolvedValue({ run, successfulCheckAt: checked });
  vi.mocked(requestCompendiumRefresh).mockResolvedValue({ requestedAt: run.created_at, runId: 2 });
  vi.mocked(loadCompendium).mockResolvedValue(previous);
  await refresh();
  slower(stale);
  await second;
  expect(useCompendiumStore.getState().importFailure).toBeNull();
});

it.each([null, { id: 2, login: 'bob', role: 'translator' }])(
  'forgets the import status, also one on its way, when the user becomes %o',
  async (user) => {
    const auth = useAuthStore.getState();
    try {
      useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'editor' } as never });
      useCompendiumStore.setState({ data: previous, successfulCheckAt: checked, importFailure });
      const slow = heldStatus();
      const pending = useCompendiumStore.getState().loadCheckStatus();
      useAuthStore.setState({ user: user as never });
      const forgotten = { data: previous, successfulCheckAt: null, importFailure: null };
      expect(useCompendiumStore.getState()).toMatchObject(forgotten);
      slow({ run, successfulCheckAt: checked, failure: importFailure });
      await pending;
      expect(useCompendiumStore.getState()).toMatchObject(forgotten);
    } finally {
      useAuthStore.setState(auth);
    }
  },
);
