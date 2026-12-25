import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare, Response as WorkerResponse } from 'miniflare';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { withDataVersion } from '@clarity/core';
import { signToken } from '../src/crypto.js';
import { Fixture, makePrivateKey, tooltip } from './fixture.js';

// The built Worker in Cloudflare's runtime. A cut connection itself goes unnoticed there, so a
// second Worker stands in for Cloudflare's edge: it calls the first, and drops the call.
const edge = `export default {
  async fetch(request, env) {
    const closed = new AbortController();
    const answer = env.API.fetch(request, { signal: closed.signal })
      .then((response) => response.arrayBuffer())
      .catch(() => undefined);
    await Promise.race([answer, env.CLOSED.fetch('http://closed')]);
    closed.abort();
    return new Response();
  },
};`;
let runtime: Miniflare;
let db: Awaited<ReturnType<Miniflare['getD1Database']>>;
let fixture: Fixture;
let key: string;
/** The write to GitHub during which the page closes. */
let during: string;
let reached: () => void;
/** The write GitHub answers with an error. */
let failing: string | undefined;
let closes: Promise<void>;

beforeAll(async () => {
  key = await makePrivateKey();
  fixture = new Fixture(key);
  const { outputFiles } = await build({
    entryPoints: ['apps/worker/src/index.ts'],
    bundle: true,
    write: false,
    format: 'esm',
    target: 'es2022',
    logLevel: 'error',
  });
  const shared = { modules: true, compatibilityDate: '2025-11-01' };
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      cf: false,
      telemetry: { enabled: false },
      workers: [
        {
          ...shared,
          name: 'edge',
          script: edge,
          serviceBindings: {
            API: 'api',
            CLOSED: async () => {
              await closes;
              return new WorkerResponse();
            },
          },
        },
        {
          ...shared,
          name: 'api',
          script: outputFiles[0]!.text,
          compatibilityFlags: ['global_fetch_strictly_public', 'enable_request_signal'],
          bindings: JSON.parse(JSON.stringify(fixture.env)) as Record<string, string>,
          d1Databases: { SETTINGS_DB: 'settings' },
          async outboundService(request) {
            const body = request.method === 'GET' ? undefined : await request.text();
            const answer = await fixture.fetch(request.url, {
              method: request.method,
              headers: [...request.headers],
              ...(body && { body }),
            });
            const step = `${request.method} ${new URL(request.url).pathname}`;
            if (step.includes(during)) {
              reached();
              await pause(500);
            }
            if (failing && step.includes(failing)) return new WorkerResponse('', { status: 500 });
            return new WorkerResponse(await answer.text(), { status: answer.status });
          },
        },
      ],
    }),
  );
  await runtime.ready;
  db = await runtime.getD1Database('SETTINGS_DB', 'api');
  const migration = new URL('../migrations/settings/0008_save_notes.sql', import.meta.url);
  await db.prepare(readFileSync(migration, 'utf8').replace(/^--.*$/gm, '')).run();
}, 60_000);
afterAll(async () => {
  await runtime?.dispose();
  vi.unstubAllGlobals();
});
beforeEach(async () => {
  failing = undefined;
  await db.prepare('DELETE FROM save_notes').run();
  fixture = new Fixture(key);
  closes = new Promise((resolve) => (reached = resolve));
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const notedPath = () => `/save?note=${crypto.randomUUID()}&keys=123`;
const notes = async () =>
  (await db.prepare('SELECT keys, ended, reason FROM save_notes').all()).results;
async function sendSave(path: string, base: ReturnType<typeof tooltip>) {
  const token = await signToken(
    { id: 1, login: 'alice', purpose: 'session', exp: Math.floor(Date.now() / 1000) + 3600 },
    fixture.env.SIGN_IN_SECRET,
  );
  return runtime.dispatchFetch(`https://api.example${withDataVersion(path, 'POST')}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Origin: fixture.env.SITE_ORIGIN },
    body: JSON.stringify({
      changes: [{ hash: 123, base, next: tooltip('changed') }],
      message: 'Edit',
    }),
  });
}

it.each([
  ['a conflict', () => tooltip('stale'), 'POST /graphql', { ended: 'changed', reason: null }],
  [
    'GitHub refusing the write',
    () => tooltip(),
    'POST /repos/test-org/scratch/git/trees',
    // It may have taken the write all the same: the next visit looks.
    { ended: null, reason: 'the server had a problem' },
  ],
])('keeps %s for the next visit when the page has closed', { timeout: 30_000 }, async (...row) => {
  const [, base, step, outcome] = row;
  during = step;
  if (outcome.reason) failing = step;
  await (await sendSave(notedPath(), base())).arrayBuffer();
  await pause(2000);
  expect(fixture.commits).toHaveLength(0);
  expect(await notes()).toEqual([{ keys: '["123"]', ...outcome }]);
});

it.each([
  ['the tree', 'POST /repos/test-org/scratch/git/trees'],
  ['the commit', 'POST /repos/test-org/scratch/git/commits'],
  ['the branch', 'PATCH /repos/test-org/scratch/git/refs/heads/'],
])('lands a save once when its page closes during %s', { timeout: 30_000 }, async (_, write) => {
  during = write;
  // Without a note, and with one: it is gone once the save has landed.
  for (const path of ['/save', notedPath()]) {
    fixture = new Fixture(key);
    closes = new Promise((resolve) => (reached = resolve));
    await (await sendSave(path, tooltip())).arrayBuffer();
    await pause(2000);
    expect(fixture.current()['tooltips/123.json']).toMatchObject({
      text: { en: { text: 'changed' } },
    });
    expect(fixture.commits).toHaveLength(1);
    expect(fixture.commits[0]).toMatchObject({ author: { name: 'alice' } });
    expect(await notes()).toEqual([]);
  }
});

it('writes nothing when the page closes before the whole save has arrived', async () => {
  const half = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"changes":[{"hash":123,'));
      controller.error(new Error('The connection was lost'));
    },
  });
  expect((await fixture.request('/save', 'POST', half)).status).toBe(502);
  await Promise.all(fixture.pending);
  expect(fixture.commits).toHaveLength(0);
});

it('finishes every kind of write, but lets a request to an AI provider stop with its page', async () => {
  const kept = async (path: string, method = 'POST') => {
    fixture.pending = [];
    await fixture.request(path, method, method === 'GET' ? undefined : {});
    return fixture.pending.length;
  };
  for (const path of [
    '/save',
    '/save?phase=land',
    '/save/stage',
    '/publish',
    '/batches',
    '/ai/proposals',
  ])
    expect(await kept(path), path).toBe(1);
  expect(await kept('/marks', 'PUT')).toBe(1);
  expect(await kept('/me', 'GET')).toBe(0);
  expect(await kept('/ai/relay/1/v1/messages')).toBe(0);
});
