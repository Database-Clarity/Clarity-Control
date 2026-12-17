import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assertNoGlobalAggregates, globalAggregateRefusal } from '../src/services/globalsFlag';
import { fixtureHead, globalFixtureSnapshot } from './globals-entries-fixture';
import {
  aggregateGlobalRoute,
  identityDefinitions,
  globalIdOf,
} from '../src/stores/globalIdentities';

const entry = globalFixtureSnapshot.entries[0];
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('authenticated globals transport', () => {
  let fetch: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VITE_API_URL', 'https://worker.example/');
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem() {}, removeItem() {} });
    fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  const transport = async () =>
    (await import('../src/services/globalsHttp')).createGlobalsHistory();

  it('reads the W history pages and one version by commit', async () => {
    const commit = 'c'.repeat(40);
    fetch.mockResolvedValueOnce(
      reply({
        kind: 'ok',
        value: {
          head: fixtureHead(1),
          page: 2,
          commits: [{ commit, author: 'A', login: 'a', avatar: null, date: null, message: 'Save' }],
        },
      }),
    );
    expect((await (await transport()).history(entry.id, 2)).kind).toBe('ok');
    expect(fetch.mock.calls[0][0]).toBe(
      `https://worker.example/globals/${entry.id}/history?page=2`,
    );
    fetch.mockResolvedValueOnce(
      reply({ kind: 'ok', value: { head: fixtureHead(1), commit, entry } }),
    );
    expect(await (await transport()).historyVersion(entry.id, commit)).toMatchObject({
      kind: 'ok',
      value: { entry },
    });
    expect(fetch.mock.calls[1][0]).toBe(
      `https://worker.example/globals/${entry.id}/history?commit=${commit}`,
    );
  });

  it('asks once and leaves the next try to the person', async () => {
    fetch.mockResolvedValueOnce(reply({ kind: 'retry', message: 'Busy' }, 503));
    expect(await (await transport()).history(entry.id, 1)).toEqual({
      kind: 'retry',
      message: 'Busy',
    });
    fetch.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const offline = await (await transport()).history(entry.id, 1);
    expect(offline.kind !== 'ok' && offline.message).toContain('Could not reach the server');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('refuses a version of another entry', async () => {
    const other = { ...entry, id: 'g_other00001' };
    fetch.mockResolvedValueOnce(
      reply({ kind: 'ok', value: { head: fixtureHead(1), commit: 'c'.repeat(40), entry: other } }),
    );
    expect((await (await transport()).historyVersion(entry.id, 'c'.repeat(40))).kind).toBe(
      'invalid',
    );
  });

  it('refuses oversized, malformed, and signed-out responses before using them', async () => {
    fetch.mockResolvedValueOnce(
      new Response(`{"kind":"ok","value":"${'x'.repeat(70_000)}"}`, { status: 200 }),
    );
    expect(await (await transport()).history(entry.id, 1)).toEqual({
      kind: 'invalid',
      message: 'The globals response is too large.',
    });
    fetch.mockResolvedValueOnce(reply({ kind: 'ok', value: { head: fixtureHead(1) } }));
    expect((await (await transport()).history(entry.id, 1)).kind).toBe('invalid');
    fetch.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    expect((await (await transport()).history(entry.id, 1)).kind).toBe('forbidden');
  });
});

describe('raw aggregate save refusal', () => {
  it('maps export catalogue identities and routes without confusing cross-kind names', () => {
    const identities = {
      g_export0001: {
        kind: 'exports' as const,
        name: 'Shared',
        definitions: { en: 'Export body' },
      },
      g_title00001: { kind: 'titles' as const, name: 'Shared', definitions: { en: 'Title body' } },
    };
    expect(identityDefinitions(identities).find((entry) => entry.kind === 'exports')).toMatchObject(
      { hash: 1, name: 'Shared' },
    );
    expect(globalIdOf(identities, 'exports', 'Shared')).toBe('g_export0001');
    expect(aggregateGlobalRoute('/globals/g_export0001', '?lang=de', identities)).toEqual({
      hash: 1,
      search: '?lang=de&global=Shared',
    });
  });
  it('refuses hashes 1, 2, and 3 only with globals on', () => {
    expect(() => assertNoGlobalAggregates([1, 2], true)).toThrow(globalAggregateRefusal);
    expect(() => assertNoGlobalAggregates([3], true)).toThrow(globalAggregateRefusal);
    expect(() => assertNoGlobalAggregates([1], true)).toThrow(globalAggregateRefusal);
    expect(() => assertNoGlobalAggregates([10], true)).not.toThrow();
    expect(() => assertNoGlobalAggregates([1, 2, 3], false)).not.toThrow();
  });
});
