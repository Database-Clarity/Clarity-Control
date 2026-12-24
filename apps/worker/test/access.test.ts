import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { translationPublishContract } from '@clarity/core';
import { settingsDb, settingsMigration } from './settingsDb.js';
import { config, Fixture, makePrivateKey, tooltip } from './fixture.js';

const switches = vi.hoisted(() => ({ enabled: true }));
vi.mock('../../../config/publisher.json', () => ({ default: switches }));

let key: string;
let fixture: Fixture;
beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  fixture = new Fixture(key);
  const { db, binding } = settingsDb('0001_user_settings');
  for (const name of ['0002_user_worklists', '0003_user_snippets', '0007_entry_marks'])
    db.exec(settingsMigration(name));
  fixture.env.SETTINGS_DB = binding;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The GitHub requests of one call, without the installation token's. */
async function reads(path: string, id = 1): Promise<{ status: number; urls: string[] }> {
  const before = vi.mocked(fetch).mock.calls.length;
  const response = await fixture.request(path, 'GET', undefined, id);
  await response.text();
  const urls = vi
    .mocked(fetch)
    .mock.calls.slice(before)
    .map(([url]) => String(url));
  return { status: response.status, urls: urls.filter((url) => !url.endsWith('/access_tokens')) };
}
const graphql = 'https://api.github.com/graphql';

it.each([
  '/me',
  '/settings',
  '/marks',
  '/worklists',
  '/snippets/mine',
  '/snippets/team',
  '/snippets/local/de',
  '/glossary/de',
])('answers %s from one GitHub read, and refuses a removed person after it', async (path) => {
  expect(await reads(path)).toEqual({ status: 200, urls: [graphql] });
  fixture.moveData({ 'config/permissions.json': { users: { '2': config.users['2'] } } });
  expect(await reads(path)).toEqual({ status: path === '/me' ? 200 : 403, urls: [graphql] });
});

it('reads the translation files only for a translator', async () => {
  fixture.env.TRANSLATION_PUBLISH = '1';
  fixture.env.PUBLISH_SIGNING_KEY = 'signing key';
  const me = `/me?contract=${translationPublishContract}`;
  expect((await reads(me, 1)).urls).toEqual([graphql]);
  expect((await reads(me, 4)).urls).toEqual([graphql, graphql]);
});

it('reads a file whole that GitHub cuts in the combined read', async () => {
  const team = { v: 1, snippets: [] };
  fixture.moveData({ 'config/snippets.json': team });
  const upstream = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await upstream(input, init);
    if (String(input) !== graphql || !String(init?.body).includes('config/snippets.json'))
      return response;
    const answer = await response.json();
    Object.assign(answer.data.repository.ref.target.o1.object, { isTruncated: true, text: '{"v' });
    return Response.json(answer);
  });
  const response = await fixture.request('/snippets/team');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ team });
  expect((await fixture.request('/snippets/team', 'GET', undefined, 5)).status).toBe(403);
});

it('refuses with 502 when the permissions file is missing', async () => {
  fixture.moveData({ 'config/permissions.json': undefined });
  for (const path of ['/me', '/settings', '/snippets/team'])
    expect((await reads(path)).status).toBe(502);
});

it('starts an old version beside the access check and hides it from a removed person', async () => {
  const upstream = globalThis.fetch;
  const version = `/history/123?commit=${fixture.dataHead}`;
  let started = 0;
  let tokens = 0;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes('/contents/tooltips/')) started++;
    if (String(input).endsWith('/access_tokens')) tokens++;
    const response = upstream(input, init);
    // The access read is held until the version has started: in turn, this request would hang.
    if (String(input) === graphql) await vi.waitFor(() => expect(started).toBe(1));
    return response;
  });
  const removed = await fixture.request(version, 'GET', undefined, 5);
  expect(removed.status).toBe(403);
  expect(tokens).toBe(1);
  expect(await removed.text()).not.toContain('original');
  expect(await (await fixture.request(version)).json()).toMatchObject({ tooltip: tooltip() });
  expect((await fixture.request('/history/123?commit=main')).status).toBe(400);
  expect((await fixture.request('/history/123?commit=main', 'GET', undefined, 5)).status).toBe(403);
});

it('refuses the same way whether an old version exists, is missing, or cannot be read', async () => {
  const upstream = globalThis.fetch;
  let broken = false;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
    broken && String(input).includes('/contents/tooltips/')
      ? new Response('{}', { status: 500 })
      : upstream(input, init),
  );
  const refusals = [];
  for (const [hash, fails, allowed] of [
    [123, false, 200],
    [124, false, 404],
    [125, true, 502],
  ] as const) {
    broken = fails;
    const version = `/history/${hash}?commit=${fixture.dataHead}`;
    const refused = await fixture.request(version, 'GET', undefined, 5);
    refusals.push([refused.status, await refused.text()]);
    expect((await fixture.request(version)).status).toBe(allowed);
  }
  expect(refusals[0]![0]).toBe(403);
  expect(refusals[1]).toEqual(refusals[0]);
  expect(refusals[2]).toEqual(refusals[0]);
});
