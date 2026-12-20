import { create } from 'zustand';
import type { CompendiumData } from '@clarity/core';
import {
  compendiumRefreshStatus,
  isRequestedRun,
  loadCompendium,
  requestCompendiumRefresh,
  type ImportFailure,
} from '../../services/compendium';
import { errorMessage } from '../../services/http';

function successfulCheck(next: string | null | undefined, previous: string | null) {
  return next && (!previous || Date.parse(next) > Date.parse(previous)) ? next : previous;
}

interface CompendiumState {
  data: CompendiumData | null;
  loading: boolean;
  error: string | null;
  refreshing: boolean;
  refreshMessage: string | null;
  successfulCheckAt: string | null;
  importFailure: ImportFailure | null;
  load(force?: boolean): Promise<void>;
  loadCheckStatus(): Promise<void>;
  refresh(): Promise<void>;
}
export const useCompendiumStore = create<CompendiumState>((set, get) => ({
  data: null,
  loading: false,
  error: null,
  refreshing: false,
  refreshMessage: null,
  successfulCheckAt: null,
  importFailure: null,
  async load(force = false) {
    if (get().loading || (!force && get().data)) return;
    set({ loading: true, error: null });
    try {
      set({ data: await loadCompendium(force) });
    } catch (error) {
      set({ error: `Cannot load Compendium: ${errorMessage(error)}` });
    } finally {
      set({ loading: false });
    }
  },
  async loadCheckStatus() {
    if (get().refreshing) return;
    try {
      const { successfulCheckAt, failure } = await compendiumRefreshStatus(true);
      set((state) => ({
        importFailure: failure ?? null,
        successfulCheckAt: successfulCheck(successfulCheckAt, state.successfulCheckAt),
      }));
    } catch {
      // The published content timestamp is available even when Actions status is unavailable.
    }
  },
  async refresh() {
    if (get().refreshing) return;
    set({ refreshing: true, error: null, refreshMessage: 'Queuing Compendium refresh...' });
    const previous = get().data?.fetchedAt;
    try {
      const request = await requestCompendiumRefresh();
      const deadline = Date.now() + 15 * 60_000;
      let nextDataPoll = 0;
      while (Date.now() < deadline) {
        const { run, successfulCheckAt } = await compendiumRefreshStatus();
        const requested = run && isRequestedRun(request, run) ? run : null;
        const completed = requested?.status === 'completed';
        if (completed) {
          if (requested.conclusion !== 'success')
            throw new Error(
              `Refresh ${requested.conclusion ?? 'failed'}; see ${requested.html_url}`,
            );
          set((state) => ({
            importFailure: null,
            successfulCheckAt: successfulCheck(successfulCheckAt, state.successfulCheckAt),
          }));
        }
        if (completed || Date.now() >= nextDataPoll) {
          try {
            const data = await loadCompendium(true);
            set({ data, error: null });
            if (completed) {
              set({
                refreshMessage:
                  data.fetchedAt === previous
                    ? 'Compendium is up to date; the successful refresh found no content changes.'
                    : 'Compendium refreshed. Current cells and differences are updated.',
              });
            }
          } catch (error) {
            set({ error: `Cannot reload published Compendium data: ${errorMessage(error)}` });
            if (completed) set({ refreshMessage: 'Compendium check succeeded.' });
          }
          if (completed) return;
          nextDataPoll = Date.now() + 60_000;
        }
        if (requested) {
          set({
            refreshMessage:
              requested.status === 'in_progress'
                ? 'Fetching and parsing Compendium...'
                : 'Compendium refresh queued...',
          });
        }
        await new Promise((resolve) => setTimeout(resolve, 10_000));
      }
      throw new Error(
        'Refresh is still queued/running after 15 minutes. Check the Compendium repository Actions page before retrying.',
      );
    } catch (error) {
      set({ error: `Compendium refresh failed: ${errorMessage(error)}`, refreshMessage: null });
    } finally {
      set({ refreshing: false });
    }
    // A failed run's reason takes the place of the last check.
    if (get().error) await get().loadCheckStatus();
  },
}));
