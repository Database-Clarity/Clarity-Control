import { request as httpRequest } from 'node:http';
import { build } from 'esbuild';
import { convertV4MiniflareOptions, Miniflare, Response as WorkerResponse } from 'miniflare';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { withDataVersion } from '@clarity/core';
import { signToken } from '../src/crypto.js';
import { Fixture, makePrivateKey, tooltip } from './fixture.js';

// The built Worker in Cloudflare's runtime, with real connections that are cut.
let runtime: Miniflare;
let fixture: Fixture;
let key: string;
/** Stops GitHub's answer to one write until `release`; `reached` tells that it got there. */
let hold: { write: string; reached(): void; released: Promise<void> } | undefined;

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
  runtime = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: outputFiles[0]!.text,
      compatibilityDate: '2025-11-01',
      compatibilityFlags: ['global_fetch_strictly_public', 'enable_request_signal'],
      cf: false,
      telemetry: { enabled: false },
      bindings: { ...fixture.env },
      async outboundService(request) {
        const path = `${request.method} ${new URL(request.url).pathname}`;
        const waits = hold && path.includes(hold.write) ? hold : undefined;
        if (waits) hold = undefined;
        const body = request.method === 'GET' ? undefined : await request.text();
        const answer = await fixture.fetch(request.url, {
          method: request.method,
          headers: [...request.headers],
          ...(body && { body }),
        });
        waits?.reached();
        await waits?.released;
        return new WorkerResponse(await answer.text(), { status: answer.status });
      },
    }),
  );
  await runtime.ready;
}, 60_000);
afterAll(async () => {
  await runtime?.dispose();
  vi.unstubAllGlobals();
});
beforeEach(() => {
  fixture = new Fixture(key);
  hold = undefined;
});

const change = () =>
  JSON.stringify({
    changes: [{ hash: 123, base: tooltip(), next: tooltip('changed') }],
    message: 'Edit',
  });

async function open(path: string, length: number) {
  const token = await signToken(
    { id: 1, login: 'alice', purpose: 'session', exp: Math.floor(Date.now() / 1000) + 3600 },
    fixture.env.SIGN_IN_SECRET,
  );
  const client = httpRequest(new URL(withDataVersion(path, 'POST'), await runtime.ready), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Origin: fixture.env.SITE_ORIGIN,
      'Content-Length': length,
    },
  });
  client.on('error', () => {}); // The cut itself.
  return client;
}
const landed = () => ({
  text: (fixture.current()['tooltips/123.json'] as ReturnType<typeof tooltip>).text.en!.text,
  commits: fixture.commits.length,
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it.each([
  ['the tree', 'POST /repos/test-org/scratch/git/trees'],
  ['the commit', 'POST /repos/test-org/scratch/git/commits'],
  ['the branch', 'PATCH /repos/test-org/scratch/git/refs/heads/'],
])('lands a save once when its page closes during %s', { timeout: 30_000 }, async (_, write) => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const reached = new Promise<void>((resolve) => (hold = { write, reached: resolve, released }));
  const body = change();
  const client = await open('/save', Buffer.byteLength(body));
  client.end(body);
  await reached;
  client.destroy();
  // The runtime drops an unprotected request within this time (seen without waitUntil).
  await pause(500);
  release();
  await vi.waitFor(() => expect(landed().text).toBe('changed'), { timeout: 10_000 });
  await pause(500);
  expect(landed()).toEqual({ text: 'changed', commits: 1 });
  expect(fixture.commits[0]).toMatchObject({ author: { name: 'alice' } });
});

it('writes nothing when the page closes before the whole save has arrived', async () => {
  const body = change();
  const client = await open('/save', Buffer.byteLength(body));
  client.write(body.slice(0, body.length / 2));
  await pause(500);
  client.destroy();
  await pause(1000);
  expect(landed()).toEqual({ text: 'original', commits: 0 });
});
