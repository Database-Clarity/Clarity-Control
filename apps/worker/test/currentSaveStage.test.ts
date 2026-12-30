import { generateKeyPairSync, verify } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  currentSaveIntent,
  currentSaveMaxParts,
  currentSavePackedMaxParts,
  currentSavePackedPartBytes,
  currentSavePartBytes,
  currentSaveStagePaths as paths,
  currentSaveStageRecord,
  currentSaveStartsPerHour,
  currentSaveStartWindow,
  type CurrentSaveStageRecord,
} from '@clarity/core';
import { newUlid } from '../src/schedule/store.js';
import { Fixture, makePrivateKey, tooltip } from './fixture.js';

const keys = generateKeyPairSync('ed25519');
const route = '/save/stage';
const content = Buffer.alloc(currentSavePartBytes, 32).toString('base64');
let appKey: string;
let f: Fixture;
let requestId: string;
beforeAll(async () => {
  appKey = await makePrivateKey();
});
beforeEach(() => {
  f = new Fixture(appKey);
  requestId = newUlid();
  f.env.PUBLISH_SIGNING_KEY = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  f.moveData({ '.publisher/PIN': { publisherVersion: 1 } });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('stores bounded parts in sequence, and signs the immutable source only at finalization', async () => {
  expect((await f.request(route, 'POST', { requestId, part: 1, content })).status).toBe(409);
  expect((await f.request(route, 'POST', { requestId, part: 0, content })).status).toBe(200);
  expect(f.current()[paths.part(requestId, 0)]).toBe(content);
  expect(f.current()[paths.kick(requestId)]).toBeUndefined();
  const sourceCommit = f.dataHead;
  expect((await f.request(route, 'POST', { requestId, parts: 2, digest })).status).toBe(409);
  expect((await f.request(route, 'POST', { requestId, parts: 1, digest }, 2)).status).toBe(404);
  expect((await f.request(route, 'POST', { requestId, parts: 1, digest })).status).toBe(202);
  const record = currentSaveStageRecord.parse(f.current()[paths.record(requestId)]);
  if (record.status !== 'queued') throw new Error('Expected a queued save');
  const { payload, sig } = record.envelope;
  expect(verify(null, Buffer.from(payload), keys.publicKey, Buffer.from(sig, 'base64'))).toBe(true);
  expect(currentSaveIntent.parse(JSON.parse(payload))).toMatchObject({
    requestId,
    sourceCommit,
    digest,
    parts: 1,
  });
  expect(f.current()['tooltips/123.json']).toEqual(tooltip());
  expect(f.current()[paths.kick(requestId)]).toEqual({ requestId });
  expect(f.current()[paths.usage(1)]).toMatchObject({ active: null, starts: [expect.any(Number)] });
  expect((await f.request(route, 'POST', { requestId, part: 1, content })).status).toBe(409);
});

const packedContent = Buffer.alloc(currentSavePackedPartBytes, 32).toString('base64');
const digest = 'a'.repeat(64);

it('queues a packed save that fits one part with a single commit', async () => {
  f.moveData({ '.publisher/PIN': { publisherVersion: 5 } });
  const sourceCommit = f.dataHead;
  const input = { requestId, part: 0, content: packedContent, packed: true, digest };
  const response = await f.request(route, 'POST', input);
  expect([response.status, await response.json()]).toEqual([202, { queued: true }]);
  expect(f.commits).toHaveLength(1);
  const record = currentSaveStageRecord.parse(f.current()[paths.record(requestId)]);
  if (record.status !== 'queued') throw new Error('Expected a queued save');
  const { payload, sig } = record.envelope;
  expect(verify(null, Buffer.from(payload), keys.publicKey, Buffer.from(sig, 'base64'))).toBe(true);
  expect(JSON.parse(payload)).toMatchObject({ requestId, sourceCommit, digest, parts: 1 });
  expect(f.current()[paths.part(requestId, 0)]).toBe(packedContent);
  expect(f.current()[paths.kick(requestId)]).toEqual({ requestId });
  // It counts for the hourly limit like any other save.
  expect(f.current()[paths.usage(1)]).toMatchObject({ active: null, starts: [expect.any(Number)] });
  expect((await f.request(route, 'POST', input)).status).toBe(409);
  expect(f.commits).toHaveLength(1);
});

it('lets a packed save of one request replace an upload, and keeps the hourly limit', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  f.moveData({ '.publisher/PIN': { publisherVersion: 5 } });
  expect((await f.request(route, 'POST', { requestId, part: 0, content })).status).toBe(200);
  const save = { part: 0, content: packedContent, packed: true, digest };
  const next = newUlid();
  expect((await f.request(route, 'POST', { requestId: next, ...save })).status).toBe(202);
  expect(f.current()[paths.record(requestId)]).toBeUndefined();
  expect(f.current()[paths.part(requestId, 0)]).toBeUndefined();
  expect(f.current()[paths.record(next)]).toMatchObject({ status: 'queued' });
  const starts = Array<number>(currentSaveStartsPerHour).fill(Date.now() - 1_000);
  f.moveData({ [paths.usage(1)]: { active: null, starts } });
  const head = f.dataHead;
  const refused = await f.request(route, 'POST', { requestId: newUlid(), ...save });
  expect(refused.status).toBe(429);
  expect(await refused.json()).toMatchObject({ details: { retryAt: expect.any(Number) } });
  expect(f.dataHead).toBe(head);
});

it('takes packed parts only in order, and queues with the last one', async () => {
  f.moveData({ '.publisher/PIN': { publisherVersion: 5 } });
  const send = async (part: number, more = {}) =>
    (await f.request(route, 'POST', { requestId, part, content, packed: true, ...more })).status;
  expect(await send(1, { digest })).toBe(409);
  expect(await send(0)).toBe(200);
  expect(await send(2, { digest })).toBe(409);
  expect(await send(0)).toBe(409);
  expect(f.current()[paths.kick(requestId)]).toBeUndefined();
  expect(await send(1, { digest })).toBe(202);
  expect(f.commits).toHaveLength(2);
  expect(f.current()[paths.record(requestId)]).toMatchObject({ status: 'queued', parts: 2 });
});

it('stores nothing of a packed upload that the installed publisher cannot unpack', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const plain = { requestId, part: 0, content: packedContent };
  const input = { ...plain, packed: true };
  for (const publisherVersion of [1, 3, 4]) {
    f.moveData({ '.publisher/PIN': { publisherVersion } });
    for (const more of [{}, { digest }])
      expect((await f.request(route, 'POST', { ...input, ...more })).status).toBe(422);
  }
  f.moveData({ '.publisher/PIN': { publisherVersion: 5 } });
  // A plain part keeps its size, and only a packed one brings the digest.
  expect((await f.request(route, 'POST', plain)).status).toBe(400);
  expect((await f.request(route, 'POST', { ...plain, content, digest })).status).toBe(400);
  const tooLarge = Buffer.alloc(currentSavePackedPartBytes + 1).toString('base64');
  expect((await f.request(route, 'POST', { ...input, content: tooLarge })).status).toBe(400);
  const beyond = { ...input, part: currentSavePackedMaxParts, digest };
  expect((await f.request(route, 'POST', beyond)).status).toBe(413);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(f.commits).toHaveLength(0);
});

it('replaces the active upload on the same account and keeps another account’s upload', async () => {
  const other = newUlid();
  const replacement = newUlid();
  expect((await f.request(route, 'POST', { requestId, part: 0, content })).status).toBe(200);
  expect((await f.request(route, 'POST', { requestId, part: 1, content })).status).toBe(200);
  expect((await f.request(route, 'POST', { requestId: other, part: 0, content }, 2)).status).toBe(
    200,
  );
  expect(
    (await f.request(route, 'POST', { requestId: replacement, part: 0, content })).status,
  ).toBe(200);
  expect(f.current()[paths.record(requestId)]).toBeUndefined();
  expect(f.current()[paths.part(requestId, 0)]).toBeUndefined();
  expect(f.current()[paths.part(requestId, 1)]).toBeUndefined();
  expect(f.current()[paths.part(other, 0)]).toEqual(content);
  expect(f.current()[paths.usage(1)]).toMatchObject({
    active: { requestId: replacement, parts: 1 },
  });
  expect((await f.request(route, 'POST', { requestId, part: 2, content })).status).toBe(409);
  expect(
    (await f.request(route, 'POST', { requestId, parts: 2, digest: 'a'.repeat(64) })).status,
  ).toBe(409);
});

it('accepts the last allowed part and logs both oversized upload and finalization refusals', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const parts = currentSaveMaxParts - 1;
  f.moveData({
    [paths.record(requestId)]: {
      requester: { id: 1, login: 'alice' },
      status: 'uploading',
      parts,
      updatedAt: new Date().toISOString(),
    },
    [paths.usage(1)]: { starts: [Date.now()], active: { requestId, parts } },
  });
  expect((await f.request(route, 'POST', { requestId, part: parts, content })).status).toBe(200);
  const head = f.dataHead;
  for (const input of [
    { part: currentSaveMaxParts, content },
    { parts: currentSaveMaxParts + 1, digest: 'a'.repeat(64) },
  ]) {
    const response = await f.request(route, 'POST', { requestId, ...input });
    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      error: expect.stringMatching(/16 MiB.*drafts are kept/i),
    });
  }
  expect(f.dataHead).toBe(head);
  expect(warn).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenCalledWith('Current save staging guard', {
    guard: 'part ceiling',
    requesterId: 1,
  });
});

it('counts only recent starts and keeps the active upload when a new start exceeds the budget', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const now = Date.now();
  const starts = [
    now - 3_700_000,
    ...Array<number>(currentSaveStartsPerHour - 1).fill(now - 1_000),
  ];
  f.moveData({ [paths.usage(1)]: { active: null, starts } });
  expect((await f.request(route, 'POST', { requestId, part: 0, content })).status).toBe(200);
  const head = f.dataHead;
  const response = await f.request(route, 'POST', { requestId: newUlid(), part: 0, content });
  expect(response.status).toBe(429);
  expect(await response.json()).toMatchObject({
    error: expect.stringContaining('Your drafts are kept'),
    // When the oldest start of this hour leaves the window.
    details: { retryAt: now - 1_000 + currentSaveStartWindow },
  });
  expect(f.dataHead).toBe(head);
  expect(f.current()[paths.part(requestId, 0)]).toBe(content);
  expect(warn).toHaveBeenCalledWith('Current save staging guard', {
    guard: 'starts per hour',
    requesterId: 1,
  });
  expect((await f.request(route, 'POST', { requestId, part: 1, content })).status).toBe(200);
});

it('checks permissions, the publisher version, and the exact decoded part bound', async () => {
  const upload = { requestId, part: 0, content };
  expect((await f.request(route, 'POST', upload, 50)).status).toBe(403);
  const tooLarge = Buffer.alloc(currentSavePartBytes + 1).toString('base64');
  expect((await f.request(route, 'POST', { ...upload, content: tooLarge })).status).toBe(400);
  f.moveData({ '.publisher/PIN': { capabilities: [] } });
  expect((await f.request(route, 'POST', upload)).status).toBe(422);
  expect(f.commits).toHaveLength(0);
});

it('returns an immutable acknowledgement only to the submitting account', async () => {
  const commit = f.dataHead;
  const record: CurrentSaveStageRecord = {
    requester: { id: 1, login: 'alice' },
    updatedAt: new Date().toISOString(),
    status: 'saved',
    commit,
    savedAt: Date.now(),
  };
  f.moveData({ [paths.record(requestId)]: record });
  const status = await f.request(`${route}?requestId=${requestId}`);
  expect(await status.json()).toEqual({ status: 'saved', commit, savedAt: record.savedAt });
  expect((await f.request(`${route}?requestId=${requestId}`, 'GET', undefined, 2)).status).toBe(
    404,
  );
});

it('refuses globals before the upload until the installed publisher can land them', async () => {
  // A names-only PIN that stages saves but predates globalsSaveV1 reads as version 0.
  f.moveData({ '.publisher/PIN': { capabilities: ['currentSaveStagingV1'] } });
  const head = f.dataHead;
  const globals = await f.request(route, 'POST', { requestId, part: 0, content, globals: true });
  expect(globals.status).toBe(422);
  expect(f.dataHead).toBe(head);
  f.moveData({ '.publisher/PIN': { publisherVersion: 1 } });
  expect(
    (await f.request(route, 'POST', { requestId, part: 0, content, globals: true })).status,
  ).toBe(200);
});
