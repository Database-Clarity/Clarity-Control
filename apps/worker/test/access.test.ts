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
  // The guidance route answers only for the real repository's name.
  fixture.env.GITHUB_OWNER = 'Database-Clarity';
  fixture.env.GITHUB_REPO = 'Live-Clarity-Database';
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
  '/compendium/agent-guidance',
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

it('refuses with 502 when the permissions file is missing', async () => {
  fixture.moveData({ 'config/permissions.json': undefined });
  for (const path of ['/me', '/settings', '/snippets/team'])
    expect((await reads(path)).status).toBe(502);
});

it('starts the history list beside the access check and hides it from a removed person', async () => {
  const upstream = globalThis.fetch;
  let release: (() => void) | undefined;
  let listed = false;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    // The access read is held until the list has started: one after the other would hang here.
    if (url === graphql) await new Promise<void>((done) => (listed ? done() : (release = done)));
    if (url.includes('/commits?')) {
      listed = true;
      release?.();
    }
    return upstream(input, init);
  });
  expect((await fixture.request('/history/123')).status).toBe(200);
  const removed = await fixture.request('/history/123', 'GET', undefined, 5);
  expect(removed.status).toBe(403);
  expect(await removed.text()).not.toContain('initial');
  expect((await fixture.request('/history/123?page=0')).status).toBe(400);
  expect((await fixture.request('/history/123?page=0', 'GET', undefined, 5)).status).toBe(403);
});

it('answers a failed early history read after the access check', async () => {
  const upstream = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
    /\/commits\?|\/contents\/tooltips/.test(String(input))
      ? new Response('{}', { status: 500 })
      : upstream(input, init),
  );
  const version = `/history/123?commit=${fixture.dataHead}`;
  for (const path of ['/history/123', version]) {
    expect((await fixture.request(path)).status).toBe(502);
    expect((await fixture.request(path, 'GET', undefined, 5)).status).toBe(403);
  }
  vi.stubGlobal('fetch', upstream);
  expect(await (await fixture.request(version)).json()).toMatchObject({ tooltip: tooltip() });
});
