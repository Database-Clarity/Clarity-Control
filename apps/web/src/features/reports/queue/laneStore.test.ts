import { beforeEach, describe, expect, it, vi } from 'vitest';

const pages = vi.hoisted(
  () =>
    [] as {
      status: string;
      from: string;
      etag: string | undefined;
      answer: unknown;
    }[],
);
const answers = vi.hoisted(() => new Map<string, unknown>());
vi.mock('./listApi', async (original) => ({
  ...(await original<typeof import('./listApi')>()),
  fetchListPage: vi.fn(async (status: string, from: string, etag: string | undefined) => {
    const answer =
      answers.get(`${status}:${from}:${etag ?? ''}`) ?? answers.get(`${status}:${from}`);
    pages.push({ status, from, etag, answer });
    if (answer instanceof Error) throw answer;
    return answer;
  }),
}));

import { ReportsHttpError } from '../pane/api';
import { useReportsQueue } from './laneStore';
import type { ListRow } from './listApi';

const row = (owner_hash: number, reports: number, lang = 'en'): ListRow => ({
  owner_hash,
  lang,
  reports,
  created_at: 1,
  has_role: false,
  has_account: false,
});
const page = (from: string, rows: ListRow[], next: string | null, etag: string) => ({
  unchanged: false,
  from,
  rows,
  next,
  etag,
});

beforeEach(() => {
  pages.length = 0;
  answers.clear();
  useReportsQueue.getState().setOwner(null);
  useReportsQueue.getState().setOwner('a');
});

describe('Reports lanes', () => {
  it('loads every page of a lane in turn and revalidates each by its ETag', async () => {
    answers.set('open:', page('', [row(1, 3)], '1:en', '"p1"'));
    answers.set('open:1:en', page('1:en', [row(2, 1)], null, '"p2"'));
    await useReportsQueue.getState().load('open');
    expect(useReportsQueue.getState().lanes.open.rows?.map((r) => r.owner_hash)).toEqual([1, 2]);
    // Nothing moved: both pages answer 304 and the rows stay the same object.
    const before = useReportsQueue.getState().lanes.open.rows;
    answers.set('open::"p1"', { unchanged: true });
    answers.set('open:1:en:"p2"', { unchanged: true });
    await useReportsQueue.getState().load('open', true);
    expect(pages.slice(2).map(({ from, etag }) => [from, etag])).toEqual([
      ['', '"p1"'],
      ['1:en', '"p2"'],
    ]);
    expect(useReportsQueue.getState().lanes.open.rows).toBe(before);
  });

  it('drops a response for an account that signed out meanwhile', async () => {
    let release!: (value: unknown) => void;
    answers.set('open:', new Promise((resolve) => (release = resolve)));
    const load = useReportsQueue.getState().load('open');
    useReportsQueue.getState().setOwner('b');
    release(page('', [row(1, 3)], null, '"p1"'));
    await load;
    expect(useReportsQueue.getState().lanes.open.rows).toBeNull();
  });

  it('a decision moves the count locally and a row with nothing left leaves its lane', async () => {
    answers.set('open:', page('', [row(1, 2), row(2, 1)], null, '"o"'));
    answers.set('triaged:', page('', [row(1, 4)], null, '"t"'));
    await useReportsQueue.getState().load('open');
    await useReportsQueue.getState().load('triaged');
    useReportsQueue.getState().moved(2, 'en', 'open', 'triaged');
    useReportsQueue.getState().moved(1, 'en', 'open', 'triaged');
    const { lanes } = useReportsQueue.getState();
    expect(lanes.open.rows?.map((r) => [r.owner_hash, r.reports])).toEqual([[1, 1]]);
    expect(lanes.triaged.rows?.map((r) => [r.owner_hash, r.reports])).toEqual([[1, 5]]);
  });

  it('does not subtract a decision from pages that already reflect it', async () => {
    const { load, moved } = useReportsQueue.getState();
    answers.set('open:', page('', [row(1, 2)], null, 'before'));
    await load('open');
    const before = useReportsQueue.getState().lanes;
    answers.set('open:', page('', [row(1, 1)], null, 'after'));
    await load('open', true);
    moved(1, 'en', 'open', null, 1, before);
    expect(useReportsQueue.getState().lanes.open.rows).toEqual([row(1, 1)]);
  });

  it('replaces an older read and validates an optimistic count against fresh rows', async () => {
    const { load, moved } = useReportsQueue.getState();
    answers.set('open:', page('', [row(1, 2)], null, 'before'));
    await load('open');
    let finish!: (value: unknown) => void;
    answers.set('open::before', new Promise((resolve) => (finish = resolve)));
    const old = load('open', true);
    // Another report arrived and the aggregate stayed the same after the decision.
    moved(1, 'en', 'open', null, 1);
    expect(useReportsQueue.getState().lanes.open.rows).toEqual([row(1, 1)]);
    await load('open', true, true);
    expect(pages.at(-1)?.etag).toBeUndefined();
    finish(page('', [row(1, 3)], null, 'stale'));
    await old;
    expect(useReportsQueue.getState().lanes.open.rows).toEqual([row(1, 2)]);
  });
});

describe('Reports lanes after access is lost', () => {
  it('a denied revalidation drops the rows this session may no longer read', async () => {
    answers.set('open:', page('', [row(1, 3)], null, '"p1"'));
    await useReportsQueue.getState().load('open');
    expect(useReportsQueue.getState().lanes.open.rows).toHaveLength(1);
    answers.set('open::"p1"', new ReportsHttpError(403, 'Permission denied'));
    await useReportsQueue.getState().load('open', true);
    expect(useReportsQueue.getState().lanes.open).toMatchObject({ rows: null, pages: [] });
  });
});
