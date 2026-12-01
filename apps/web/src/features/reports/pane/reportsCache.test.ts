import { beforeEach, describe, expect, it, vi } from 'vitest';

const pending = vi.hoisted(() => [] as ((value: unknown) => void)[]);
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  fetchTooltipReports: () =>
    new Promise((resolve, reject) => {
      pending.push((value) =>
        value instanceof Error
          ? reject(value)
          : resolve(Array.isArray(value) ? { reports: value, cursor: null } : value),
      );
    }),
}));

import { ReportsHttpError } from './api';
import {
  reportAccessIsCurrent,
  reportsKey,
  undoMs,
  useReportActivity,
  useTooltipReports,
} from './reportsCache';

beforeEach(() => {
  pending.length = 0;
  useTooltipReports.getState().setOwner(null);
});

describe('report bodies cache', () => {
  it('a response for a signed-out or other session never fills the new one', async () => {
    useTooltipReports.getState().setOwner('1:maintainer::a');
    const load = useTooltipReports.getState().load(42, 'en');
    // Sign-out (or another account) clears the cache before the old response lands.
    useTooltipReports.getState().setOwner(null);
    pending[0]!([]);
    await load;
    expect(useTooltipReports.getState().entries[reportsKey(42, 'en')]).toBeUndefined();
  });

  it('keeps entries for the same session and clears them for another', async () => {
    useTooltipReports.getState().setOwner('1:maintainer::a');
    const load = useTooltipReports.getState().load(42, 'en');
    pending[0]!([]);
    await load;
    expect(useTooltipReports.getState().entries[reportsKey(42, 'en')]?.reports).toEqual([]);
    useTooltipReports.getState().setOwner('1:maintainer::a');
    expect(useTooltipReports.getState().entries[reportsKey(42, 'en')]).toBeDefined();
    useTooltipReports.getState().setOwner('1:translator:de:b');
    expect(useTooltipReports.getState().entries).toEqual({});
  });

  it('drops denied data and invalidates earlier work even after a retry', async () => {
    useTooltipReports.getState().setOwner('4:translator:de');
    const { load } = useTooltipReports.getState();
    const key = reportsKey(42, 'de');
    const initial = load(42, 'de');
    pending[0]!([{ id: 'r-aaaaaaaa' }]);
    await initial;
    const wasAllowed = reportAccessIsCurrent(key);
    const superseded = load(42, 'de', true);
    const refresh = load(42, 'de', true);
    pending[2]!(new ReportsHttpError(403, 'Permission denied'));
    await refresh;
    pending[1]!([{ id: 'r-aaaaaaaa' }]);
    await superseded;
    expect(useTooltipReports.getState().entries[key]).toMatchObject({
      reports: null,
      error: 'Permission denied',
    });
    const retry = load(42, 'de', true);
    pending[3]!([{ id: 'r-aaaaaaaa' }]);
    await retry;
    expect(wasAllowed()).toBe(false);
    expect(reportAccessIsCurrent(key)()).toBe(true);
  });
});

describe('reports past the first page', () => {
  it('appends the next page while a cursor remains, and stops when it is gone', async () => {
    useTooltipReports.getState().setOwner('1:maintainer::a');
    const load = useTooltipReports.getState().load(42, 'en');
    pending[0]!({ reports: [{ id: 'r-aaaaaaaa', version: 1 }], cursor: 'c1' });
    await load;
    const more = useTooltipReports.getState().loadMore(42, 'en');
    pending[1]!({
      reports: [
        { id: 'r-aaaaaaaa', version: 1 },
        { id: 'r-bbbbbbbb', version: 1 },
      ],
      cursor: null,
    });
    await more;
    const entry = useTooltipReports.getState().entries[reportsKey(42, 'en')];
    expect(entry?.reports?.map((report) => report.id)).toEqual(['r-aaaaaaaa', 'r-bbbbbbbb']);
    expect(entry?.cursor).toBeNull();
    await useTooltipReports.getState().loadMore(42, 'en');
    expect(pending).toHaveLength(2);
  });

  it.each([
    { reports: [{ id: 'r-bbbbbbbb', version: 1 }], cursor: null },
    new ReportsHttpError(403, 'Permission denied'),
  ])('ignores a continuation superseded by a reload with the same cursor (%o)', async (answer) => {
    useTooltipReports.getState().setOwner('1:maintainer::a');
    const { load, loadMore } = useTooltipReports.getState();
    const first = { reports: [{ id: 'r-aaaaaaaa', version: 1 }], cursor: 'c1' };
    const initial = load(42, 'en');
    pending[0]!(first);
    await initial;
    const more = loadMore(42, 'en');
    const refresh = load(42, 'en', true);
    pending[2]!(first);
    await refresh;
    pending[1]!(answer);
    await more;
    expect(useTooltipReports.getState().entries[reportsKey(42, 'en')]).toMatchObject({
      ...first,
      error: null,
      loadingMore: false,
    });
  });
});

describe('access and the last decision', () => {
  it('a denied next page drops the reports, as a denied first page does', async () => {
    useTooltipReports.getState().setOwner('1:maintainer::a');
    const load = useTooltipReports.getState().load(42, 'en');
    pending[0]!({ reports: [{ id: 'r-aaaaaaaa', version: 1 }], cursor: 'c1' });
    await load;
    const more = useTooltipReports.getState().loadMore(42, 'en');
    pending[1]!(new ReportsHttpError(403, 'Permission denied'));
    await more;
    expect(useTooltipReports.getState().entries[reportsKey(42, 'en')]).toMatchObject({
      reports: null,
      cursor: null,
    });
  });

  it('Undo expires once, after 5 s, with nothing mounted; a session change clears it at once', () => {
    vi.useFakeTimers();
    try {
      const undo = { hash: 42, lang: 'en', items: [], label: 'r-aaaaaaaa triaged.' };
      useReportActivity.getState().show('queue', 'r-aaaaaaaa triaged.', undo);
      vi.advanceTimersByTime(undoMs - 1);
      expect(useReportActivity.getState().undo).toBe(undo);
      vi.advanceTimersByTime(1);
      expect(useReportActivity.getState().undo).toBeNull();
      useReportActivity.getState().show('queue', 'again', { ...undo });
      useTooltipReports.getState().setOwner('1:maintainer::b');
      expect(useReportActivity.getState()).toMatchObject({ undo: null, message: '' });
    } finally {
      vi.useRealTimers();
    }
  });
});
