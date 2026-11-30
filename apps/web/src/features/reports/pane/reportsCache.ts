import { create } from 'zustand';
import { errorMessage } from '../../../services/http';
import { fetchTooltipReports, ReportsHttpError, type PaneReport } from './api';

export interface ReportsEntry {
  reports: PaneReport[] | null;
  loading: boolean;
  error: string | null;
  /** The index's open count when this list was fetched (null: unknown). */
  indexCount?: number | null;
  selectedId?: string;
  /** More reports past the loaded ones (the Worker's paging); null or absent: all loaded. */
  cursor?: string | null;
  loadingMore?: boolean;
}

interface CacheState {
  /** `${hash}:${lang}` -> reports, kept for this session (the pane fetches only on open). */
  entries: Record<string, ReportsEntry>;
  /** The session the entries belong to (account, role, languages, token); another one starts over. */
  owner: string | null;
  /** Bumped on every clear: a response for an older generation is dropped. */
  generation: number;
  setOwner(owner: string | null): void;
  load(hash: number, lang: string, force?: boolean, indexCount?: number | null): Promise<void>;
  /** The next page of an entry with a cursor, appended (a tooltip with more than 200 reports). */
  loadMore(hash: number, lang: string): Promise<void>;
  /** Replace one report after an action (the Worker answered with its new status and version). */
  update(hash: number, lang: string, id: string, patch: Partial<PaneReport>): void;
  remove(hash: number, lang: string, id: string): void;
  select(hash: number, lang: string, id: string): void;
  clear(): void;
}

export const reportsKey = (hash: number, lang: string) => `${hash}:${lang}`;
const inflight = new Map<string, Promise<void>>();

export const useTooltipReports = create<CacheState>((set, get) => ({
  entries: {},
  owner: null,
  generation: 0,
  setOwner(owner) {
    if (get().owner === owner) return;
    get().clear();
    set({ owner });
  },
  load(hash, lang, force = false, indexCount = null) {
    const key = reportsKey(hash, lang);
    const generation = get().generation;
    const current = () => get().generation === generation;
    const running = inflight.get(key);
    if (running) return running;
    const entry = get().entries[key];
    if (entry?.reports && !force) return Promise.resolve();
    set((state) => ({
      entries: {
        ...state.entries,
        [key]: {
          ...entry,
          reports: entry?.reports ?? null,
          loading: true,
          error: null,
          indexCount,
        },
      },
    }));
    const promise = fetchTooltipReports(hash, lang)
      .then(({ reports, cursor }) => {
        // Signed out, another account, or cleared meanwhile: this body is not for this session.
        if (!current()) return;
        set((state) => {
          const latest = state.entries[key];
          const start = entry?.reports;
          const local = latest?.reports;
          // A reload can race an action or deletion. Keep locally newer or removed reports.
          if (start && local && start !== local) {
            const initialIds = new Set(start.map((report) => report.id));
            const localById = new Map(local.map((report) => [report.id, report]));
            reports = reports.flatMap((report) => {
              const newer = localById.get(report.id);
              if (newer && newer.version > report.version)
                return [{ ...newer, notes: report.notes }];
              return !newer && initialIds.has(report.id) ? [] : [report];
            });
          }
          return {
            entries: {
              ...state.entries,
              [key]: { ...latest, reports, cursor, loading: false, error: null, indexCount },
            },
          };
        });
      })
      .catch((error: unknown) => {
        if (!current()) return;
        const denied =
          error instanceof ReportsHttpError && (error.status === 401 || error.status === 403);
        set((state) => ({
          entries: {
            ...state.entries,
            [key]: {
              ...state.entries[key],
              reports: denied ? null : (state.entries[key]?.reports ?? null),
              loading: false,
              error: errorMessage(error),
              indexCount,
            },
          },
        }));
      })
      .finally(() => {
        if (inflight.get(key) === promise) inflight.delete(key);
      });
    inflight.set(key, promise);
    return promise;
  },
  loadMore(hash, lang) {
    const key = reportsKey(hash, lang);
    const generation = get().generation;
    const entry = get().entries[key];
    if (!entry?.reports || !entry.cursor || entry.loading || entry.loadingMore)
      return Promise.resolve();
    const from = entry.cursor;
    const patch = (next: Partial<ReportsEntry>) =>
      set((state) => {
        const latest = state.entries[key];
        return latest ? { entries: { ...state.entries, [key]: { ...latest, ...next } } } : state;
      });
    patch({ loadingMore: true });
    return fetchTooltipReports(hash, lang, from)
      .then(({ reports, cursor }) => {
        if (get().generation !== generation) return;
        const latest = get().entries[key];
        // A reload meanwhile started over: this page belongs to the list it replaced.
        if (!latest?.reports || latest.cursor !== from) return patch({ loadingMore: false });
        const known = new Set(latest.reports.map((report) => report.id));
        patch({
          reports: [...latest.reports, ...reports.filter((report) => !known.has(report.id))],
          cursor,
          loadingMore: false,
        });
      })
      .catch((error: unknown) => {
        if (get().generation !== generation) return;
        patch({ loadingMore: false, error: errorMessage(error) });
      });
  },
  update(hash, lang, id, patch) {
    const key = reportsKey(hash, lang);
    set((state) => {
      const entry = state.entries[key];
      if (!entry?.reports) return state;
      return {
        entries: {
          ...state.entries,
          [key]: {
            ...entry,
            reports: entry.reports.map((report) =>
              report.id === id ? { ...report, ...patch } : report,
            ),
          },
        },
      };
    });
  },
  remove(hash, lang, id) {
    const key = reportsKey(hash, lang);
    set((state) => {
      const entry = state.entries[key];
      if (!entry?.reports) return state;
      return {
        entries: {
          ...state.entries,
          [key]: { ...entry, reports: entry.reports.filter((report) => report.id !== id) },
        },
      };
    });
  },
  select(hash, lang, id) {
    const key = reportsKey(hash, lang);
    set((state) => {
      const entry = state.entries[key];
      if (!entry || entry.selectedId === id) return state;
      return { entries: { ...state.entries, [key]: { ...entry, selectedId: id } } };
    });
  },
  clear() {
    inflight.clear();
    set((state) => ({ entries: {}, generation: state.generation + 1 }));
  },
}));

export const activeStatuses = ['open', 'triaged'] as const;
export const isActive = (report: Pick<PaneReport, 'status'>) =>
  report.status === 'open' || report.status === 'triaged';
