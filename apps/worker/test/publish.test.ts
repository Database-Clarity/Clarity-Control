import { createHash, generateKeyPairSync, createPublicKey } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  clearedReviewHash,
  inactiveRemovalHash,
  publishImpactCapability,
  publishImpactPagePath,
  publishImpactProgressPath,
  publishImpactRowsDigest,
  publishContentDigest,
  publishSelectionPartPath,
  stagedPublishCapability,
  publishMonth,
  publishableHash,
  wholeSelectionCapability,
  type PublishPayload,
} from '@clarity/core';
import { Fixture, makePrivateKey, config, tooltip } from './fixture.js';
import worker from '../src/index.js';
import { Publisher } from '../../../scripts/publisher/publisher.js';
import type { Repository } from '../../../scripts/publisher/git.js';

vi.mock('../../../config/publisher.json', () => ({ default: { enabled: true } }));

const A = '01K95H00000000000000000001';
const requestPath = `publish/requests/${A}.json`;
const logPath = `publish/log/${publishMonth(A)}/${A}.json`;
const time = [...A.slice(0, 10)].reduce(
  (n, c) => n * 32 + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(c),
  0,
);
const value = { opId: A, hashes: [123], expected: { 123: 'a'.repeat(64) } };
let appKey: string;
let f: Fixture;
beforeAll(async () => {
  appKey = await makePrivateKey();
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: time });
  f = new Fixture(appKey);
  value.expected[123] = await publishableHash(tooltip(), f.aliases);
  f.env.PUBLISH_SIGNING_KEY = generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const envelope = () => f.current()[requestPath] as { payload: string; sig: string };
const payload = () => JSON.parse(envelope().payload) as PublishPayload;

it('accepts immutable selection parts before queuing one staged inspection', async () => {
  f.moveData({
    '.publisher/PIN': {
      capabilities: [wholeSelectionCapability, publishImpactCapability, stagedPublishCapability],
    },
  });
  const url = '/publish?upload=selection';
  const rows = Array.from({ length: 1001 }, (_, index) => ({
    hash: 1000 + index,
    expected: 'a'.repeat(64),
  }));
  const chunks = [rows.slice(0, 500), rows.slice(500, 1000), rows.slice(1000)];
  for (const [part, rows] of chunks.entries()) {
    expect((await f.request(url, 'POST', { opId: A, part, rows }, 2)).status).toBe(202);
    expect(f.current()[publishSelectionPartPath(2, A, part)]).toEqual(rows);
    expect(f.current()[requestPath]).toBeUndefined();
  }
  expect((await f.request(url, 'POST', { opId: A, part: 0, rows: chunks[0] }, 2)).status).toBe(202);
  expect((await f.request(url, 'POST', { opId: A, part: 0, rows: chunks[1] }, 2)).status).toBe(409);
  const staged = {
    parts: chunks.length,
    root: await publishContentDigest(await Promise.all(chunks.map(publishContentDigest))),
    tooltips: rows.length,
    globals: 0,
  };
  const complete = { opId: A, staged, impact: 'inspect' };
  expect((await f.request(url, 'POST', complete, 2)).status).toBe(202);
  expect(JSON.parse(envelope().payload)).toMatchObject({ staged, impact: 'inspect' });
  expect((await f.request(url, 'POST', complete, 2)).status).toBe(202);
  expect(f.current()['publish/accounts/2.json']).toBeUndefined();
  const status = `/publish/status?opId=${A}`;
  f.moveData({
    [publishImpactProgressPath(A)]: { request: envelope(), pages: 0, total: 0, compared: 4096 },
  });
  expect(await (await f.request(status, 'GET', undefined, 2)).json()).toEqual({
    operations: [{ opId: A, status: 'pending', progress: { pages: 0, total: 0, compared: 4096 } }],
  });
  f.moveData({
    [publishImpactProgressPath(A)]: { request: envelope(), pages: 33, total: 51 },
  });
  expect(await (await f.request(status, 'GET', undefined, 2)).json()).toEqual({
    operations: [{ opId: A, status: 'pending', progress: { pages: 32, total: 51 } }],
  });
  expect(await (await f.request(status, 'GET', undefined, 1)).json()).toEqual({
    operations: [{ opId: A, status: 'unknown' }],
  });
});

it('fences impact previews by publisher capability and returns bounded results to the requester', async () => {
  const request = { ...value, impact: 'inspect' as const, selection: 'whole' as const };
  f.moveData({ '.publisher/PIN': { capabilities: [wholeSelectionCapability] } });
  expect((await f.request('/publish', 'POST', request, 2)).status).toBe(409);
  expect(f.current()[requestPath]).toBeUndefined();
  f.moveData({
    '.publisher/PIN': { capabilities: [wholeSelectionCapability, publishImpactCapability] },
  });
  expect((await f.request('/publish', 'POST', request, 2)).status).toBe(202);
  expect(payload().impact).toBe('inspect');
  expect(Object.keys(f.current()).some((path) => path.startsWith('publish/accounts/'))).toBe(false);
  const impact = { approval: { opId: A, scope: 'b'.repeat(64) }, total: 0, page: 0, rows: [] };
  f.moveData({
    [logPath]: {
      request: envelope(),
      intentDigest: payload().intentDigest,
      result: {
        status: 'done',
        impact,
        impactPageDigests: [await publishImpactRowsDigest([])],
        impactTime: time,
      },
    },
  });
  const url = `/publish/status?opId=${A}`;
  expect(await (await f.request(url, 'GET', undefined, 2)).json()).toEqual({
    operations: [{ opId: A, status: 'done', impact }],
  });
  expect(await (await f.request(url, 'GET', undefined, 1)).json()).toEqual({
    operations: [{ opId: A, status: 'unknown' }],
  });
});

it('returns only pages whose contents match the recorded impact', async () => {
  f.moveData({
    '.publisher/PIN': { capabilities: [wholeSelectionCapability, publishImpactCapability] },
  });
  const request = { ...value, impact: 'inspect', selection: 'whole' };
  expect((await f.request('/publish', 'POST', request, 2)).status).toBe(202);
  const rows = Array.from({ length: 81 }, (_, hash) => ({
    hash,
    name: `Tooltip ${hash}`,
    dependent: true,
    descriptions: ['dim'],
    metadata: [],
  }));
  const approval = { opId: A, scope: 'b'.repeat(64) };
  const first = { approval, total: 81, page: 0, rows: rows.slice(0, 80) };
  const second = { approval, total: 81, page: 1, rows: rows.slice(80) };
  const secondPath = publishImpactPagePath(A, 1);
  f.moveData({
    [logPath]: {
      request: envelope(),
      intentDigest: payload().intentDigest,
      result: {
        status: 'done',
        impact: first,
        impactPageDigests: await Promise.all(
          [first, second].map(({ rows }) => publishImpactRowsDigest(rows)),
        ),
      },
    },
    [secondPath]: second,
  });
  const url = `/publish/status?opId=${A}&impactPage=1`;
  expect(await (await f.request(url, 'GET', undefined, 2)).json()).toEqual({
    operations: [{ opId: A, status: 'done', impact: second }],
  });
  expect(await (await f.request(url, 'GET', undefined, 1)).json()).toEqual({
    operations: [{ opId: A, status: 'unknown' }],
  });
  f.moveData({ [secondPath]: { ...second, rows: first.rows.slice(0, 1) } });
  expect(await (await f.request(url, 'GET', undefined, 2)).json()).toEqual({
    operations: [{ opId: A, status: 'done' }],
  });
});

it('signs full canonical bytes; public endpoint round-trips with the actual publisher verifier', async () => {
  const response = await f.request('/publish', 'POST', value, 2);
  expect(response.status).toBe(202);
  expect(f.subrequests).toBe(7);
  const count = f.subrequests;
  const keyResponse = await worker.fetch(new Request('https://api.example/publish/key'), f.env, {
    waitUntil() {},
  });
  const key = (await keyResponse.json()) as { publicKey: string; fingerprint: string };
  expect(f.subrequests).toBe(count);
  expect(key.fingerprint).toBe(
    createHash('sha256')
      .update(createPublicKey(key.publicKey).export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  );
  expect(JSON.stringify(key)).not.toContain('PRIVATE');
  let signed = JSON.stringify(envelope());
  // verifyRequest only needs a blob reader; no repository transport or writes.
  const unused = (): never => {
    throw new Error('Unexpected verifier repository operation');
  };
  const git: Repository = {
    blob: () => signed,
    head: unused,
    commitParents: unused,
    tree: unused,
    writeBlob: unused,
    commit: unused,
    cas: unused,
    ancestor: unused,
    history: unused,
    additions: unused,
  };
  const verifier = new Publisher(git, {
    repo: 'test-org/scratch',
    dataBranch: f.env.DATA_BRANCH,
    liveBranch: f.env.LIVE_BRANCH,
    publicKey: key.publicKey,
    keyFingerprint: key.fingerprint,
    publisherSha: '',
    generatorSha: '',
    aliases: {},
    facts: {},
    now: () => time,
    runUrl: '',
  });
  const permissions = { blob: JSON.stringify(config) };
  git.blob = (oid) => (oid === 'permission' ? permissions.blob : signed);
  const tree = { 'config/permissions.json': 'permission' };
  expect((await verifier.verifyRequest('signed', A, tree)).requester.id).toBe(2);
  const original = envelope();
  for (const change of [
    { liveBranch: 'live' },
    { repo: 'evil/repo' },
    { requester: { id: 1, login: 'alice' } },
    { createdAt: new Date(time + 1).toISOString() },
    { expected: { 123: 'b'.repeat(64) } },
  ]) {
    signed = JSON.stringify({ ...original, payload: JSON.stringify({ ...payload(), ...change }) });
    await expect(verifier.verifyRequest('signed', A, tree)).rejects.toThrow('signature');
  }
  signed = JSON.stringify({ payload: original.payload, sig: Buffer.alloc(64).toString('base64') });
  await expect(verifier.verifyRequest('signed', A, tree)).rejects.toThrow('signature');
  signed = JSON.stringify(original);
  permissions.blob = JSON.stringify({ users: { '2': { login: 'bob', role: 'trial' } } });
  await expect(verifier.verifyRequest('signed', A, tree)).rejects.toThrow('revoked');
});

it.each([3, 4, 99])('rejects non-editor numeric id %s even with an editor login', async (id) => {
  expect((await f.request('/publish', 'POST', value, id)).status).toBe(403);
  expect((await f.request(`/publish/status?opId=${A}`, 'GET', undefined, id)).status).toBe(403);
  expect((await f.request('/publish/kick', 'POST', { opId: A }, id)).status).toBe(403);
  expect(f.commits).toHaveLength(0);
});

it('uses numeric permission keys, never the stored login', async () => {
  f.moveData({
    'config/permissions.json': { users: { '99': { login: 'alice', role: 'editor' } } },
  });
  expect((await f.request('/publish', 'POST', value)).status).toBe(403);
});

it('lost 202 at a different time returns original 202 and immutable request; conflicts are 409', async () => {
  expect((await f.request('/publish', 'POST', value)).status).toBe(202);
  const first = structuredClone(envelope());
  const h = f.dataHead;
  vi.setSystemTime(time + 3 * 86400000);
  expect((await f.request('/publish', 'POST', value)).status).toBe(202);
  expect(f.dataHead).toBe(h);
  expect(envelope()).toEqual(first);
  expect(
    (await f.request('/publish', 'POST', { ...value, expected: { 123: 'b'.repeat(64) } })).status,
  ).toBe(409);
  const result = { status: 'done', outcomes: [{ hash: 123, status: 'published' }] };
  const files = { ...f.current() };
  delete files[requestPath];
  files[logPath] = { intentDigest: payload().intentDigest, result };
  f.moveData(files);
  delete f.current()[requestPath];
  expect(await (await f.request('/publish', 'POST', value)).json()).toEqual({ opId: A, result });
});

it.each([true, false])(
  'create timeout reconciles authoritative head (landed=%s)',
  async (landed) => {
    const fetch = f.fetch.bind(f);
    let injected = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/git/refs/heads/') && !injected) {
          injected = true;
          if (landed) await fetch(input, init);
          else {
            f.subrequests++;
          }
          throw new Error('Timeout');
        }
        return fetch(input, init);
      }),
    );
    expect((await f.request('/publish', 'POST', value)).status).toBe(202);
    expect(f.subrequests).toBe(landed ? 8 : 11);
    expect(Object.keys(f.current()).filter((p) => p.startsWith('publish/requests/'))).toEqual([
      requestPath,
    ]);
  },
);

it('delayed create after RECORD loses its stale parent and returns the recorded result', async () => {
  const fetch = f.fetch.bind(f);
  let once = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/git/refs/heads/') && !once) {
        once = true;
        const created = [...f.snapshots.values()].find((v) => v[requestPath])![requestPath] as {
          payload: string;
        };
        f.moveData({
          [logPath]: {
            intentDigest: JSON.parse(created.payload).intentDigest,
            result: { status: 'done' },
          },
        });
        // Let the fixture enforce the stale-parent rejection, just as GitHub does.
      }
      return fetch(input, init);
    }),
  );
  const response = await f.request('/publish', 'POST', value);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ opId: A, result: { status: 'done' } });
  expect(f.current()[requestPath]).toBeUndefined();
  expect(f.subrequests).toBe(8);
});

it('exhausts races with final reconciliation, at most 13 requests (design cap 13, global cap 48)', async () => {
  const advance = () => {
    f.moveData();
    f.beforePatch = advance;
  };
  f.beforePatch = advance;
  expect((await f.request('/publish', 'POST', value)).status).toBe(503);
  expect(f.subrequests).toBe(13);
  expect(f.subrequests).toBeLessThanOrEqual(13);
  expect(f.current()[requestPath]).toBeUndefined();
});

it('rechecks authorization after a create race', async () => {
  f.beforePatch = () => f.moveData({ 'config/permissions.json': { users: {} } });
  expect((await f.request('/publish', 'POST', value)).status).toBe(403);
  expect(f.current()[requestPath]).toBeUndefined();
});

it('rejects stale creation, extra targets, missing digests and oversize input before writing', async () => {
  vi.setSystemTime(time + 2 * 86400000);
  expect((await f.request('/publish', 'POST', value)).status).toBe(400);
  for (const invalid of [
    { ...value, liveBranch: 'live' },
    { ...value, expected: {} },
    { ...value, opId: '../invalid' },
  ]) {
    expect((await f.request('/publish', 'POST', invalid)).status).toBe(400);
  }
  expect((await f.request('/publish', 'POST', { extra: 'x'.repeat(307201) })).status).toBe(413);
  expect(f.commits).toHaveLength(0);
});

it('fails closed without the enable-time signing key, and bounds truncated metadata without fallbacks', async () => {
  delete f.env.PUBLISH_SIGNING_KEY;
  expect((await f.request('/publish', 'POST', value)).status).toBe(503);
  expect(f.commits).toHaveLength(0);
  f.truncateGraphql = true;
  const before = f.subrequests;
  expect((await f.request('/publish', 'POST', value)).status).toBe(502);
  expect(f.subrequests - before).toBe(2);
});

it("PUBLISH-502: a first publish survives GitHub's NOT_FOUND errors for absent files", async () => {
  // Live shape on 2026-11-14 (editor-data 20b0e803): a new opId has no request or log file and
  // config/sandbox-pointers.json is absent; GitHub answers each with null data AND a NOT_FOUND
  // error, which the read used to turn into "GitHub batch read failed" (HTTP 502, no write).
  expect(f.current()['config/sandbox-pointers.json']).toBeUndefined();
  const graphql = vi.fn<(body: string) => void>();
  const forward = f.fetch.bind(f);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await forward(input, init);
    if (String(input).endsWith('/graphql')) graphql(await response.clone().text());
    return response;
  });
  const response = await f.request('/publish', 'POST', value, 2);
  expect(response.status).toBe(202);
  expect(graphql.mock.calls.some(([text]) => text.includes('"NOT_FOUND"'))).toBe(true);
  expect(f.current()[requestPath]).toBeDefined();
  // Status for an id the Worker never saw reads the same absent files: "unknown", not 502.
  const unseen = '01K95H00000000000000000009';
  expect(await (await f.request(`/publish/status?opId=${unseen}`)).json()).toEqual({
    operations: [{ opId: unseen, status: 'unknown' }],
  });
});

it('PUBLISH-502: any other GraphQL error still fails the read closed, before any write', async () => {
  const errors: unknown[] = [
    { type: 'FORBIDDEN', path: ['repository', 'ref', 'target', 'o1'], message: 'no' },
    // NOT_FOUND naming a field that did resolve (permissions are present).
    { type: 'NOT_FOUND', path: ['repository', 'ref', 'target', 'o0'], message: 'odd' },
    // NOT_FOUND on the ref or repository, not on one file.
    { type: 'NOT_FOUND', path: ['repository', 'ref'], message: 'no branch' },
    { type: 'NOT_FOUND', message: 'no path' },
    { type: 'NOT_FOUND', path: ['repository', 'ref', 'target', 'nope'], message: 'unknown alias' },
    'not an object',
  ];
  for (const error of errors) {
    f.graphqlErrors = [error];
    const response = await f.request('/publish', 'POST', value, 2);
    expect(response.status, JSON.stringify(error)).toBe(502);
    expect(await response.json()).toEqual({ error: 'GitHub batch read failed' });
  }
  // A null field the query never selected, with a matching NOT_FOUND: still not a missing file.
  f.graphqlErrors = [
    { type: 'NOT_FOUND', path: ['repository', 'ref', 'target', 'notRequested'], message: 'x' },
  ];
  f.graphqlTargetExtras = { notRequested: null };
  const response = await f.request('/publish', 'POST', value, 2);
  expect(response.status).toBe(502);
  expect(f.writes).toHaveLength(0);
  expect(f.current()[requestPath]).toBeUndefined();
});

it('PUBLISH-502: an absent config/permissions.json still refuses publish, status, and kick', async () => {
  // Absent files now read as null instead of failing the whole GraphQL read, so this refusal rests
  // on the permissions parse: pin it.
  await f.request('/publish', 'POST', value, 2);
  const writes = f.writes.length;
  f.moveData({ 'config/permissions.json': undefined });
  const B = '01K95H00000000000000000002';
  for (const [path, method, body] of [
    ['/publish', 'POST', { ...value, opId: B }],
    [`/publish/status?opId=${A}`, 'GET', undefined],
    ['/publish/kick', 'POST', { opId: A }],
  ] as const) {
    const response = await f.request(path, method, body, 2);
    expect(response.status, path).toBe(502);
    expect(await response.json(), path).toEqual({ error: 'Invalid upstream data' });
  }
  expect((await f.request('/exports/projects', 'GET', undefined, 1)).status).toBe(502);
  expect(f.writes).toHaveLength(writes);
  expect(f.current()[`publish/requests/${B}.json`]).toBeUndefined();
});

it('status is fixed, bounded to one id and two subrequests; kick is pending-only and three', async () => {
  await f.request('/publish', 'POST', value);
  let before = f.subrequests;
  expect(await (await f.request(`/publish/status?opId=${A}`)).json()).toEqual({
    operations: [{ opId: A, status: 'pending' }],
  });
  expect(f.subrequests - before).toBe(2);
  expect((await f.request(`/publish/status?${Array(2).fill(`opId=${A}`).join('&')}`)).status).toBe(
    400,
  );
  before = f.subrequests;
  expect((await f.request('/publish/kick', 'POST', { opId: A }, 2)).status).toBe(202);
  expect(f.subrequests - before).toBe(3);
  expect(f.writes[0]).toMatchObject({ branch: f.env.DATA_BRANCH });
  f.moveData({
    [logPath]: {
      intentDigest: payload().intentDigest,
      result: { status: 'rejected', error: 'private details' },
    },
  });
  expect((await f.request('/publish/kick', 'POST', { opId: A })).status).toBe(409);
  expect(await (await f.request(`/publish/status?opId=${A}`)).json()).toEqual({
    operations: [{ opId: A, status: 'rejected' }],
  });
  expect(f.writes).toHaveLength(1);
});
it('final create timeout that landed is reconciled before returning', async () => {
  f.beforePatch = () => f.moveData();
  const fetch = f.fetch.bind(f);
  let patches = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fetch(input, init);
      if (String(input).includes('/git/refs/heads/') && ++patches === 2)
        throw new Error('Final write response lost');
      return response;
    }),
  );
  expect((await f.request('/publish', 'POST', value)).status).toBe(202);
  expect(f.subrequests).toBe(13);
  expect(envelope()).toBeDefined();
});
it('status/kick query request IDs only; kick also avoids downloading a large terminal log', async () => {
  f.moveData({ [requestPath]: { payload: 'x'.repeat(300 * 1024), sig: 'test' } });
  const queries: string[] = [];
  const fetch = f.fetch.bind(f);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/graphql')) queries.push(JSON.parse(String(init?.body)).query);
      return fetch(input, init);
    }),
  );
  expect(await (await f.request(`/publish/status?opId=${A}`)).json()).toEqual({
    operations: [{ opId: A, status: 'pending' }],
  });
  expect((await f.request('/publish/kick', 'POST', { opId: A })).status).toBe(202);
  expect(queries[0]).toContain('o1:file(path:$p1){object{... on Blob{oid}}}');
  expect(queries[1]).toContain('o1:file(path:$p1){object{... on Blob{oid}}}');
  expect(queries[1]).toContain('o2:file(path:$p2){object{... on Blob{oid}}}');
  f.moveData({
    [logPath]: {
      request: { payload: 'x'.repeat(300 * 1024) },
      intentDigest: 'a'.repeat(64),
      result: {
        status: 'done',
        outcomes: Array.from({ length: 3000 }, (_, hash) => ({
          hash,
          status: 'published',
          digest: 'a'.repeat(64),
        })),
      },
    },
  });
  expect((await f.request('/publish/kick', 'POST', { opId: A })).status).toBe(409);
  expect(await (await f.request(`/publish/status?opId=${A}`)).json()).toEqual({
    operations: [{ opId: A, status: 'done' }],
  });
  const before = f.subrequests;
  expect((await f.request(`/publish/status?${Array(20).fill(`opId=${A}`).join('&')}`)).status).toBe(
    400,
  );
  expect(f.subrequests).toBe(before);
});

it('isolates cached signing keys by exact secret and rejects removed or invalid keys', async () => {
  const key = async () =>
    worker.fetch(new Request('https://api.example/publish/key'), f.env, { waitUntil() {} });
  const original = f.env.PUBLISH_SIGNING_KEY;
  const a = (await (await key()).json()) as { fingerprint: string };
  f.env.PUBLISH_SIGNING_KEY = generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
  const b = (await (await key()).json()) as { fingerprint: string };
  expect(a.fingerprint).not.toBe(b.fingerprint);
  f.env.PUBLISH_SIGNING_KEY = undefined;
  expect((await key()).status).toBe(503);
  f.env.PUBLISH_SIGNING_KEY = 'invalid';
  expect((await key()).status).toBe(503);
  f.env.PUBLISH_SIGNING_KEY = original;
  expect(((await (await key()).json()) as { fingerprint: string }).fingerprint).toBe(a.fingerprint);
});

it('does not sign an expected digest for paired text that was not scanned', async () => {
  const expected = await publishableHash(tooltip('{{a}{b}}'), f.aliases);
  const response = await f.request('/publish', 'POST', { ...value, expected: { 123: expected } });
  expect(response.status).toBe(409);
  expect(f.current()[requestPath]).toBeUndefined();
  expect(f.writes).toHaveLength(0);
});
it('rechecks digest binding at the new data head after a create race', async () => {
  f.beforePatch = () => f.moveData({ 'tooltips/123.json': tooltip('different plain text') });
  const response = await f.request('/publish', 'POST', value);
  expect(response.status).toBe(409);
  expect(f.current()[requestPath]).toBeUndefined();
});

it('refuses signing an empty tooltip even with its exact digest', async () => {
  const empty = { ...tooltip(), text: {} };
  f.moveData({ 'tooltips/123.json': empty });
  const response = await f.request(
    '/publish',
    'POST',
    {
      ...value,
      expected: { 123: await publishableHash(empty, f.aliases) },
    },
    2,
  );
  expect(response.status).toBe(422);
  expect(f.current()[requestPath]).toBeUndefined();
});

it('refuses signing a written tooltip whose association points at a link-only record', async () => {
  const next = { ...tooltip(), associated: [{ hash: 125, kind: 'related' as const }] };
  f.moveData({
    'tooltips/123.json': next,
    'tooltips/125.json': { ...tooltip(), hash: 125, text: {} },
  });
  const response = await f.request(
    '/publish',
    'POST',
    { ...value, expected: { 123: await publishableHash(next, f.aliases) } },
    2,
  );
  expect(response.status).toBe(422);
  expect(f.current()[requestPath]).toBeUndefined();
});

const cleared = {
  ...tooltip(),
  text: { en: { ...tooltip().text.en!, text: '' }, de: { ...tooltip().text.en!, text: 'Text' } },
};
async function clearPublished(over: Record<string, unknown> = {}) {
  f.moveData({
    '.publisher/PIN': { capabilities: ['inactiveMoves', 'clearedRemovals'] },
    'tooltips/123.json': cleared,
    'live/tooltips/123.json': tooltip(),
    'live/pushed.json': { 123: await publishableHash(tooltip(), f.aliases) },
    ...over,
  });
  const marker = await publishableHash(tooltip(), f.aliases);
  return { ...value, expected: { 123: await clearedReviewHash(cleared, marker) } };
}
const inPlace = (capabilities: string[]) => ({
  '.publisher/PIN': { capabilities: ['inactiveMoves', 'globalsInPlaceV1', ...capabilities] },
  'config/globals-in-place.json': {
    state: 'active',
    destination: f.env.LIVE_BRANCH,
    legacyData: 'a'.repeat(40),
    legacyLive: 'a'.repeat(40),
    migratedLive: 'a'.repeat(40),
  },
});

it('never gives a publisher from before cleared removals one of them', async () => {
  const url = '/publish?contract=shared-definitions-v1';
  const input = await clearPublished(inPlace([]));
  const refused = await f.request(url, 'POST', input, 2);
  expect(refused.status).toBe(409);
  expect(await refused.text()).toContain('clearedRemovals');
  expect(f.current()[requestPath]).toBeUndefined();
  // Its other rows go through, and a current publisher needs no extra read.
  f.moveData({ ...inPlace([]), 'tooltips/123.json': tooltip() });
  expect((await f.request(url, 'POST', value, 2)).status).toBe(202);
});

it('signs a cleared row on an active globals fence without another read', async () => {
  const url = '/publish?contract=shared-definitions-v1';
  const input = await clearPublished(inPlace(['clearedRemovals']));
  expect((await f.request(url, 'POST', input, 2)).status).toBe(202);
  const cost = f.subrequests;
  f = new Fixture(appKey);
  f.env.PUBLISH_SIGNING_KEY = generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
  f.moveData(inPlace(['clearedRemovals']));
  expect((await f.request(url, 'POST', value, 2)).status).toBe(202);
  expect(f.subrequests).toBe(cost);
});

it('signs the removal of a cleared published tooltip with one extra read', async () => {
  const input = await clearPublished();
  const response = await f.request('/publish', 'POST', input, 2);
  expect(response.status).toBe(202);
  // The ordinary signing test counts 7.
  expect(f.subrequests).toBe(8);
  expect(payload()).toMatchObject({ hashes: [123], expected: input.expected });
});

it.each([
  ['an older publisher', { '.publisher/PIN': { capabilities: ['inactiveMoves'] } }, 409],
  ['another published version', { 'live/pushed.json': { 123: 'b'.repeat(64) } }, 409],
  ['text typed back', { 'tooltips/123.json': tooltip() }, 409],
  ['a version published without English', { 'live/tooltips/123.json': { ...cleared } }, 409],
  ['an unreadable published version', { 'live/tooltips/123.json': { hash: 123 } }, 409],
  ['no published version', { 'live/pushed.json': {} }, 409],
] as const)('refuses the removal of a cleared tooltip for %s', async (_name, over, status) => {
  const input = await clearPublished(over);
  expect((await f.request('/publish', 'POST', input, 2)).status).toBe(status);
  expect(f.current()[requestPath]).toBeUndefined();
});

it('refuses a second removal, and a translation of a removed tooltip', async () => {
  const removed = { 'live/pushed.json': { 123: await inactiveRemovalHash(123) } };
  const input = await clearPublished(removed);
  expect((await f.request('/publish', 'POST', input, 2)).status).toBe(409);
  const own = { ...value, expected: { 123: await publishableHash(cleared, f.aliases) } };
  expect((await f.request('/publish', 'POST', own, 2)).status).toBe(409);
  expect(f.current()[requestPath]).toBeUndefined();
});

it.each(['import', 'association'] as const)(
  'refuses publishing a reader of a cleared tooltip by %s, with or without its removal',
  async (kind) => {
    const reader = {
      ...tooltip(kind === 'import' ? 'import main from 123' : 'Own text'),
      hash: 125,
      associated: kind === 'association' ? [{ hash: 123, kind: 'related' as const }] : [],
    };
    const input = await clearPublished({ 'tooltips/125.json': reader });
    const expected = { ...input.expected, 125: await publishableHash(reader, f.aliases) };
    for (const hashes of [[125], [123, 125], [125, 123]]) {
      const response = await f.request(
        '/publish',
        'POST',
        {
          ...input,
          hashes,
          expected: Object.fromEntries(hashes.map((hash) => [hash, expected[hash as 123 | 125]])),
        },
        2,
      );
      expect(response.status).toBe(422);
      expect(await response.text()).toMatch(/(imports|associates) cleared tooltip 123/);
    }
    expect(f.current()[requestPath]).toBeUndefined();
  },
);

it('allows signing an intentionally emptied reserved global library', async () => {
  const global = {
    ...tooltip(),
    hash: 2,
    text: {},
    custom: { name: 'Variables', categoryId: 'global' },
  };
  f.moveData({ 'tooltips/2.json': global });
  const response = await f.request(
    '/publish',
    'POST',
    { ...value, hashes: [2], expected: { 2: await publishableHash(global, f.aliases) } },
    2,
  );
  expect(response.status).toBe(202);
  expect(f.current()[requestPath]).toBeDefined();
});

it.each(['native', 'transitive'] as const)(
  'signs a reference without walking the target draft (%s)',
  async (mode) => {
    const root = { ...tooltip(), associated: [{ hash: 125, kind: 'related' as const }] };
    f.moveData({
      'tooltips/123.json': root,
      'tooltips/125.json': {
        ...tooltip(mode === 'native' ? '{{base|enhanced}}' : 'Written draft'),
        hash: 125,
        associated: mode === 'transitive' ? [{ hash: 126, kind: 'related' as const }] : [],
      },
      'tooltips/126.json': { ...tooltip(), hash: 126, text: {} },
    });
    expect(
      (
        await f.request(
          '/publish',
          'POST',
          { ...value, expected: { 123: await publishableHash(root, f.aliases) } },
          2,
        )
      ).status,
    ).toBe(202);
    expect(f.current()[requestPath]).toBeDefined();
  },
);

it('refuses Exotic publication with an old PIN, and accepts a capable PIN', async () => {
  const tagged = tooltip('<exo/* keep */tic Gjallarhorn />');
  f.moveData({
    'tooltips/123.json': tagged,
    '.publisher/PIN': { capabilities: ['elementTags', 'markupBraces'] },
  });
  const body = { ...value, expected: { 123: await publishableHash(tagged, f.aliases) } };
  const refused = await f.request('/publish', 'POST', body);
  expect(refused.status).toBe(422);
  expect((await refused.json()).error).toContain('exoticTags');
  expect(f.current()[requestPath]).toBeUndefined();
  f.moveData({ '.publisher/PIN': { capabilities: ['exoticTags'] } });
  expect((await f.request('/publish', 'POST', body)).status).toBe(202);
});

it('refuses element-tagged text unless the publisher PIN at the data head declares elementTags', async () => {
  const tagged = tooltip('Gain <solar Scorch />.');
  f.moveData({ 'tooltips/123.json': tagged });
  const body = { ...value, expected: { 123: await publishableHash(tagged, f.aliases) } };
  const refused = await f.request('/publish', 'POST', body);
  expect(refused.status).toBe(422);
  expect((await refused.json()).error).toContain(`can't be published`);
  expect(f.current()[requestPath]).toBeUndefined();
  f.moveData({
    '.publisher/PIN': {
      sourceSha: 'a'.repeat(40),
      sha256: 'b'.repeat(64),
      capabilities: ['elementTags'],
    },
  });
  const before = f.subrequests;
  expect((await f.request('/publish', 'POST', body)).status).toBe(202);
  // The PIN rides in the publish snapshot read: no extra subrequest (7, as above, minus the token).
  expect(f.subrequests - before).toBeLessThanOrEqual(7);
  expect(envelope()).toBeDefined();
});
