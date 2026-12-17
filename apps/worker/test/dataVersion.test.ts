import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dataVersion, dataVersionMessage } from '@clarity/core';
import worker from '../src/index.js';
import { Fixture, makePrivateKey, tooltip } from './fixture.js';

const key = await makePrivateKey();
let fixture: Fixture;
beforeEach(() => {
  fixture = new Fixture(key);
  vi.stubGlobal('fetch', fixture.fetch.bind(fixture));
});
afterEach(() => vi.unstubAllGlobals());

const send = (path: string, method = 'POST') =>
  worker.fetch(
    new Request(`https://api.example${path}`, {
      method,
      headers: { Origin: fixture.env.SITE_ORIGIN },
      ...(method === 'GET' ? {} : { body: '{}' }),
    }),
    fixture.env,
    { waitUntil() {} },
  );

it.each([
  '/save',
  '/save/stage',
  '/batches',
  '/batches/b1/save',
  '/globals',
  '/globals/g_aaaaaaaa/body',
  '/alias-groups',
  '/rollback/upload',
])('refuses %s without the current data version, before any I/O', async (path) => {
  for (const version of [
    '',
    '?dataVersion=',
    '?dataVersion=0',
    '?dataVersion=1x',
    '?dataVersion=-1',
  ]) {
    const response = await send(path + version);
    expect([version, response.status]).toEqual([version, 426]);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(fixture.env.SITE_ORIGIN);
    expect(await response.json()).toEqual({
      error: dataVersionMessage,
      code: 'data-version',
      kind: 'invalid',
      message: dataVersionMessage,
    });
  }
  // The next check (sign-in) answers, for this version and a newer one.
  expect((await send(`${path}?dataVersion=${dataVersion}`)).status).toBe(401);
  expect((await send(`${path}?dataVersion=${dataVersion + 1}`)).status).toBe(401);
  expect(fixture.subrequests).toBe(0);
});

it('leaves reads and other writes alone', async () => {
  for (const [path, method] of [
    ['/batches', 'GET'],
    ['/alias-groups', 'GET'],
    ['/me', 'GET'],
    ['/settings', 'PUT'],
  ] as const)
    expect((await send(path, method)).status).toBe(401);
});

it('keeps the stored link when a draft was made where the link could not be seen', async () => {
  const compendium = {
    gid: '1',
    rowKey: 'Row',
    snapshotAt: '2026-10-01T00:00:00Z',
    snapshot: { plain: 'Copy', runs: [{ text: 'Copy' }] },
  };
  fixture.moveData({ 'tooltips/123.json': { ...tooltip(), compendium } });
  const response = await fixture.request('/save', 'POST', {
    message: 'Edit',
    changes: [{ hash: 123, base: tooltip(), next: tooltip('edited') }],
  });
  expect(response.status).toBe(200);
  expect(fixture.current()['tooltips/123.json']).toMatchObject({
    text: { en: { text: 'edited' } },
    compendium,
  });
});

it('never stores a stand-in for a copy that had not loaded', async () => {
  const text = 'The saved Compendium copy is still loading.';
  const next = {
    ...tooltip('edited'),
    compendium: {
      gid: '1',
      rowKey: 'Row',
      snapshotAt: '2026-10-01T00:00:00Z',
      snapshot: { plain: text, runs: [{ text }], pendingCopy: '0'.repeat(32) },
    },
  };
  const response = await fixture.request('/save', 'POST', {
    message: 'Edit',
    changes: [{ hash: 123, base: tooltip(), next }],
  });
  expect(response.status).toBe(400);
  expect(fixture.commits).toEqual([]);
});
