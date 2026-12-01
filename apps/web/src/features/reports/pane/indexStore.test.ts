import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const requests = vi.hoisted(() => [] as { path: string; init?: RequestInit }[]);
const server = vi.hoisted(() => ({
  rev: '7',
  scope: undefined as string | undefined,
  open: {} as Record<string, Record<string, number>>,
  fail: false,
  delay: null as Promise<void> | null,
}));
vi.mock('../../../services/api', async (original) => ({
  ...(await original<typeof import('../../../services/api')>()),
  apiUrl: 'https://api.test',
  apiRequest: async (path: string, init?: RequestInit) => {
    requests.push({ path, init });
    if (server.fail) return new Response('forbidden', { status: 403 });
    const etag = `"${server.rev}"`;
    if (new Headers(init?.headers).get('If-None-Match') === etag)
      return new Response(null, { status: 304, headers: { ETag: etag } });
    const response = new Response(
      JSON.stringify({ v: 1, rev: server.rev, scope: server.scope, open: server.open }),
      {
        headers: { ETag: etag, 'Content-Type': 'application/json' },
      },
    );
    if (server.delay) await server.delay;
    return response;
  },
}));

import { openCount, openPairs, reportLanguages, revalidateMs, useReportsIndex } from './indexStore';
import { reportAccessIsCurrent, useReportActivity, useTooltipReports } from './reportsCache';
import { useAuthStore } from '../../../stores/auth';

beforeEach(() => {
  requests.length = 0;
  server.rev = '7';
  server.scope = undefined;
  server.fail = false;
  server.delay = null;
  server.open = { '124726501': { en: 2, de: 1 }, '42': { en: 1 } };
  useReportsIndex.getState().reset();
  useTooltipReports.getState().setOwner(null);
  useAuthStore.setState({ user: null, token: null });
});
afterEach(() => vi.useRealTimers());

describe('reports marker index', () => {
  it('loads once, answers counts from the map, and revalidates with the ETag (304)', async () => {
    const store = useReportsIndex.getState();
    await store.load('1:editor');
    expect(requests).toHaveLength(1);
    expect(requests[0]!.init?.cache).toBe('no-store');
    expect(new Headers(requests[0]!.init?.headers).get('If-None-Match')).toBeNull();
    const { open } = useReportsIndex.getState();
    expect(openCount(open, 124726501, 'en')).toBe(2);
    expect(openCount(open, 124726501, 'fr')).toBe(0);
    expect(openCount(null, 1, 'en')).toBeNull();
    // Within five minutes a focus costs nothing.
    await useReportsIndex.getState().load('1:editor');
    expect(requests).toHaveLength(1);
    // A forced revalidation sends the ETag; 304 keeps the very same map.
    await useReportsIndex.getState().load('1:editor', true);
    expect(requests).toHaveLength(2);
    expect(new Headers(requests[1]!.init?.headers).get('If-None-Match')).toBe('"7"');
    expect(useReportsIndex.getState().open).toBe(open);
  });

  it('a deletion bumps the marker revision, so the next check replaces the counts', async () => {
    await useReportsIndex.getState().load('1:editor');
    // Delete the older of two reports: the count drops and the server's revision moves on.
    server.open = { '124726501': { en: 1, de: 1 } };
    server.rev = '8';
    await useReportsIndex.getState().load('1:editor', true);
    const { open, etag } = useReportsIndex.getState();
    expect(etag).toBe('"8"');
    expect(openCount(open, 124726501, 'en')).toBe(1);
    expect(openCount(open, 42, 'en')).toBe(0);
    // And the following check is a 304 that keeps the corrected counts.
    await useReportsIndex.getState().load('1:editor', true);
    expect(useReportsIndex.getState().open).toBe(open);
  });

  it('revalidates on a later focus only after five minutes', async () => {
    vi.useFakeTimers();
    await useReportsIndex.getState().load('1:editor');
    vi.advanceTimersByTime(revalidateMs - 1);
    await useReportsIndex.getState().load('1:editor');
    expect(requests).toHaveLength(1);
    vi.advanceTimersByTime(2);
    await useReportsIndex.getState().load('1:editor');
    expect(requests).toHaveLength(2);
  });

  it('starts over for another account; a failure leaves no markers', async () => {
    await useReportsIndex.getState().load('1:editor');
    server.open = {};
    await useReportsIndex.getState().load('2:translator');
    expect(new Headers(requests[1]!.init?.headers).get('If-None-Match')).toBeNull();
    expect(useReportsIndex.getState().open?.size).toBe(0);
  });

  it('a failed revalidation after a success drops the old counts and the ETag', async () => {
    useTooltipReports.getState().setOwner('1:editor');
    useTooltipReports.setState({ entries: { '42:en': { reports: [], loading: false, error: null } } });
    await useReportsIndex.getState().load('1:editor');
    expect(useReportsIndex.getState().open?.size).toBe(2);
    server.fail = true;
    await useReportsIndex.getState().load('1:editor', true);
    expect(useReportsIndex.getState()).toMatchObject({ open: null, etag: undefined, failed: true });
    expect(useTooltipReports.getState().entries).toEqual({});
    // Retry: a fresh request without the stale ETag restores the markers.
    server.fail = false;
    await useReportsIndex.getState().load('1:editor', true);
    expect(new Headers(requests.at(-1)!.init?.headers).get('If-None-Match')).toBeNull();
    expect(useReportsIndex.getState()).toMatchObject({ failed: false });
    expect(useReportsIndex.getState().open?.size).toBe(2);
  });

  it('keeps same-session detail work when the first marker response establishes the scope', async () => {
    const owner = '1:maintainer::0';
    useAuthStore.setState({ user: { id: 1, login: 'owner', role: 'maintainer' } });
    useTooltipReports.getState().setOwner(owner);
    const entries = { '42:en': { reports: [], loading: false, error: null } };
    useTooltipReports.setState({ entries });
    const allowed = reportAccessIsCurrent('42:en');
    const activityVersion = useReportActivity.getState().resetVersion;

    server.scope = 'all';
    await useReportsIndex.getState().load(owner);

    expect(allowed()).toBe(true);
    expect(useTooltipReports.getState().entries).toBe(entries);
    expect(useReportActivity.getState().resetVersion).toBe(activityVersion);
  });

  it('clears cached detail work when the first marker scope differs from the signed-in role', async () => {
    const owner = '1:maintainer::0';
    useAuthStore.setState({ user: { id: 1, login: 'owner', role: 'maintainer' } });
    useTooltipReports.getState().setOwner(owner);
    useTooltipReports.setState({
      entries: { '42:en': { reports: [], loading: false, error: null } },
    });
    const allowed = reportAccessIsCurrent('42:en');

    server.scope = 'ordinary';
    await useReportsIndex.getState().load(owner);

    expect(allowed()).toBe(false);
    expect(useTooltipReports.getState().entries).toEqual({});
  });

  it('ignores a prior marker response after returning to the same account', async () => {
    const owner = '1:maintainer';
    const { load, reset } = useReportsIndex.getState();
    let release!: () => void;
    server.delay = new Promise((resolve) => (release = resolve));
    server.scope = 'ordinary';
    const old = load(owner);
    reset();
    server.delay = null;
    server.scope = 'all';
    await load(owner);
    useTooltipReports.getState().setOwner(owner);
    const entries = { '42:en': { reports: [], loading: false, error: null } };
    useTooltipReports.setState({ entries });
    release();
    await old;
    expect(useReportsIndex.getState().scope).toBe('all');
    expect(useTooltipReports.getState().entries).toBe(entries);
  });

  it.each([0, 1])('clears cached bodies when scope narrows with %s unchanged open reports', async (count) => {
    const owner = '1:maintainer';
    server.scope = 'all';
    server.open = count ? { '42': { de: count } } : {};
    useTooltipReports.getState().setOwner(owner);
    await useReportsIndex.getState().load(owner);
    const entries = { '42:de': { reports: [], loading: false, error: null } };
    useTooltipReports.setState({ entries });

    server.rev = '8';
    await useReportsIndex.getState().load(owner, true);
    expect(useTooltipReports.getState().entries).toBe(entries);

    server.rev = '9';
    server.scope = 'ordinary';
    await useReportsIndex.getState().load(owner, true);
    expect(openCount(useReportsIndex.getState().open, 42, 'de')).toBe(count);
    expect(useTooltipReports.getState().entries).toEqual({});
  });

  it('translators see only their languages; others every language', () => {
    const open = new Map<number, Record<string, number>>([
      [124726501, { en: 2, de: 1 }],
      [42, { en: 1 }],
    ]);
    const translator = {
      id: 3,
      login: 't',
      role: 'translator' as const,
      languages: ['de' as const],
    };
    expect(openPairs(open, reportLanguages(translator))).toEqual([
      { hash: 124726501, lang: 'de', n: 1 },
    ]);
    expect(openPairs(open, reportLanguages({ id: 1, login: 'e', role: 'editor' }))).toHaveLength(3);
  });
});
