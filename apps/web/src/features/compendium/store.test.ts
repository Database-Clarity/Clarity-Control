import { afterEach, expect, it, vi } from 'vitest';
import {
  compendiumRefreshStatus,
  loadCompendium,
  requestCompendiumRefresh,
} from '../../services/compendium';
import { useCompendiumStore } from './store';

vi.mock('../../services/compendium', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/compendium')>()),
  compendiumRefreshStatus: vi.fn(),
  loadCompendium: vi.fn(),
  requestCompendiumRefresh: vi.fn(),
}));

const initial = useCompendiumStore.getInitialState();
afterEach(() => {
  useCompendiumStore.setState(initial, true);
  vi.resetAllMocks();
});

it('records a successful check when published data cannot be reloaded', async () => {
  const previous = { fetchedAt: '2026-11-28T08:00:00Z', tabs: [] };
  const checked = '2026-11-29T07:50:00Z';
  useCompendiumStore.setState({ data: previous, successfulCheckAt: previous.fetchedAt });
  vi.mocked(requestCompendiumRefresh).mockResolvedValue({ requestedAt: checked, runId: 2 });
  vi.mocked(compendiumRefreshStatus).mockResolvedValue({
    id: 2,
    status: 'completed',
    conclusion: 'success',
    created_at: checked,
    html_url: 'https://example.com/run',
  });
  vi.mocked(loadCompendium).mockRejectedValue(new Error('503'));

  await useCompendiumStore.getState().refresh();

  expect(loadCompendium).toHaveBeenCalledTimes(1);
  expect(useCompendiumStore.getState()).toMatchObject({
    data: previous,
    successfulCheckAt: checked,
    refreshMessage: 'Compendium check succeeded.',
    error: 'Cannot reload published Compendium data: 503',
    refreshing: false,
  });
});
