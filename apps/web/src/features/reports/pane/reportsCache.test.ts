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
import { reportsKey, useTooltipReports } from './reportsCache';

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

  it('drops previously fetched reports when access is revoked', async () => {
    useTooltipReports.getState().setOwner('4:translator:de');
    const load = useTooltipReports.getState().load(42, 'de');
    pending[0]!([{ id: 'r-aaaaaaaa' }]);
    await load;
    const refresh = useTooltipReports.getState().load(42, 'de', true);
    pending[1]!(new ReportsHttpError(403, 'Permission denied'));
    await refresh;
    expect(useTooltipReports.getState().entries[reportsKey(42, 'de')]).toMatchObject({
      reports: null,
      error: 'Permission denied',
    });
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
});
