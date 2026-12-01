import { create } from 'zustand';
import { errorMessage } from '../../../services/http';
import { ReportsHttpError } from '../pane/api';
import { useReportActivity } from '../pane/reportsCache';
import { fetchListPage, lanes, type LaneId, type ListPage, type ListRow } from './listApi';

/** Revalidate on focus at most this often (as the marker index does). */
export const laneRevalidateMs = 300_000;

export interface LaneData {
  /** Every row of the lane, every page loaded; null until the first load finishes. */
  rows: ListRow[] | null;
  pages: ListPage[];
  loading: boolean;
  error: string | null;
  checkedAt: number;
}

export type Order = 'most' | 'oldest' | 'category';
export type Reporter = '' | 'account' | 'role';

/** What the page shows: kept for the session, so the tab returns to it. */
export interface QueueView {
  lane: LaneId;
  query: string;
  kind: string;
  language: string;
  reporter: Reporter;
  order: Order;
  /** The open row per lane (`hash:lang`). */
  selected: Partial<Record<LaneId, string>>;
  /** Collapsed category groups (By category). */
  collapsed: readonly string[];
}

export const defaultView: QueueView = {
  lane: 'open',
  query: '',
  kind: '',
  language: '',
  reporter: '',
  order: 'most',
  selected: {},
  collapsed: [],
};

const emptyLane: LaneData = { rows: null, pages: [], loading: false, error: null, checkedAt: 0 };

interface QueueState {
  /** The session the lanes belong to (the marker index's owner key). */
  owner: string | null;
  lanes: Record<LaneId, LaneData>;
  view: QueueView;
  setOwner(owner: string | null): void;
  load(lane: LaneId, force?: boolean): Promise<void>;
  /** Revalidate every lane already loaded (after a decision, Refresh, or window focus). */
  revalidate(force?: boolean): void;
  setView(patch: Partial<QueueView>): void;
  /**
   * After a decision: `n` reports of `hash:lang` left lane `from` (and joined `to`, when that
   * lane has the row already). A row with nothing left leaves its lane. The revalidation that
   * follows brings the Worker's own counts.
   */
  moved(hash: number, lang: string, from: LaneId, to: LaneId | null, n?: number): void;
}

const controllers = new Map<LaneId, AbortController>();
/**
 * The list's exact scroll offset per lane, kept as it scrolls (outside the view state, so
 * scrolling renders nothing) and put back when the page returns.
 */
export const listScroll = new Map<LaneId, number>();
const blank = (): Record<LaneId, LaneData> => ({
  open: emptyLane,
  triaged: emptyLane,
  fixed: emptyLane,
});

export const useReportsQueue = create<QueueState>((set, get) => ({
  owner: null,
  lanes: blank(),
  view: defaultView,
  setOwner(owner) {
    if (get().owner === owner) return;
    for (const controller of controllers.values()) controller.abort();
    controllers.clear();
    listScroll.clear();
    set({ owner, lanes: blank(), view: defaultView });
  },
  async load(lane, force = false) {
    const { owner } = get();
    const current = get().lanes[lane];
    if (!owner || current.loading) return;
    if (!force && current.rows && Date.now() - current.checkedAt < laneRevalidateMs) return;
    const controller = new AbortController();
    controllers.set(lane, controller);
    const patch = (next: Partial<LaneData>) =>
      set((state) => ({ lanes: { ...state.lanes, [lane]: { ...state.lanes[lane], ...next } } }));
    patch({ loading: true, error: null });
    try {
      // Every page in turn (no limit the user can hit), each revalidated by its own ETag.
      const previous = new Map(current.pages.map((page) => [page.from, page]));
      const pages: ListPage[] = [];
      const seen = new Set<string>();
      let from = '';
      for (;;) {
        seen.add(from);
        const before = previous.get(from);
        const result = await fetchListPage(lane, from, before?.etag, controller.signal);
        const page = result.unchanged ? before! : result;
        pages.push(page);
        if (!page.next || seen.has(page.next)) break;
        from = page.next;
      }
      if (controller.signal.aborted || get().owner !== owner) return;
      const unchanged =
        pages.length === current.pages.length &&
        pages.every((page, i) => page === current.pages[i]);
      patch({
        rows: unchanged && current.rows ? current.rows : pages.flatMap((page) => page.rows),
        pages,
        loading: false,
        checkedAt: Date.now(),
      });
    } catch (error) {
      if (controller.signal.aborted || get().owner !== owner) return;
      // Denied (access gone): drop the rows this session may no longer read.
      const denied =
        error instanceof ReportsHttpError && (error.status === 401 || error.status === 403);
      // The last decision's line and Undo may name rows this session can no longer read.
      if (denied) useReportActivity.getState().reset();
      patch({
        loading: false,
        error: errorMessage(error),
        checkedAt: Date.now(),
        ...(denied ? { rows: null, pages: [] } : {}),
      });
    } finally {
      if (controllers.get(lane) === controller) controllers.delete(lane);
    }
  },
  revalidate(force = true) {
    for (const lane of lanes)
      if (get().lanes[lane].rows || get().lanes[lane].error) void get().load(lane, force);
  },
  setView(patch) {
    set((state) => ({ view: { ...state.view, ...patch } }));
  },
  moved(hash, lang, from, to, n = 1) {
    set((state) => {
      const shift = (lane: LaneId, delta: number) => {
        const data = state.lanes[lane];
        if (!data.rows) return data;
        const at = data.rows.findIndex((row) => row.owner_hash === hash && row.lang === lang);
        if (at < 0) return data;
        const row = data.rows[at]!;
        const reports = row.reports + delta;
        const rows =
          reports > 0
            ? data.rows.map((other, i) => (i === at ? { ...row, reports } : other))
            : data.rows.filter((_, i) => i !== at);
        return { ...data, rows };
      };
      const next = { ...state.lanes, [from]: shift(from, -n) };
      if (to) next[to] = shift(to, n);
      return { lanes: next };
    });
  },
}));

export const rowKey = (hash: number, lang: string) => `${hash}:${lang}`;
