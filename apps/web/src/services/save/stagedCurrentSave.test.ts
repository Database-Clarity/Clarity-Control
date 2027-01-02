import { createHash, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentSavePackedPartBytes, currentSavePartBytes } from '@clarity/core';
import type { SaveResult } from '../api';
import { tooltip } from './fixtures.testSupport';

vi.mock('../apiAuth', async (original) => ({
  ...(await original<typeof import('../apiAuth')>()),
  apiRequest: (path: string, init?: RequestInit) => fetch(`https://api.example${path}`, init),
}));

type Sent = {
  part?: number;
  content?: string;
  packed?: true;
  parts?: number;
  digest?: string;
};
let sent: Sent[];
let refuse: (sent: Sent) => number | undefined;
let stageCurrentSave: typeof import('./stagedCurrentSave').stageCurrentSave;
beforeEach(async () => {
  sent = [];
  refuse = () => undefined;
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Response.json({ status: 'failed', error: 'Stop here.' });
    const input = JSON.parse(String(init.body)) as Sent;
    // POST /save/seen
    if (!('requestId' in input)) return new Response('{}');
    sent.push(input);
    const status = refuse(input);
    if (status) return Response.json({ error: 'Refused' }, { status });
    if (input.digest) return Response.json({ queued: true }, { status: 202 });
    return Response.json({ accepted: input.part });
  });
  // What the page learned about the server lasts until it is loaded again.
  vi.resetModules();
  ({ stageCurrentSave } = await import('./stagedCurrentSave'));
});
afterEach(() => vi.unstubAllGlobals());

const change = (text: string) => ({
  hash: 123,
  base: tooltip,
  next: { ...tooltip, text: { en: { ...tooltip.text.en!, text } } },
});
/** `random` characters that gzip can only halve. */
const changes = (random: number) => [change(randomBytes(random / 2).toString('hex'))];
const progress = vi.fn();
const queueing = vi.fn();
function stage(random: number, id = '01KDA0000000000000000000AA'): Promise<SaveResult> {
  progress.mockClear();
  queueing.mockClear();
  const all = changes(random);
  return stageCurrentSave(
    id,
    all,
    'Edit',
    false,
    () => true,
    progress,
    queueing,
    () => {},
  );
}
const uploaded = (parts: readonly Sent[]) =>
  Buffer.concat(parts.flatMap(({ content }) => (content ? Buffer.from(content, 'base64') : [])));
const digestOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

it('sends a save that fits one packed part in the one request that queues it', async () => {
  expect(await stage(60_000)).toEqual({ kind: 'retry', error: 'Stop here.' });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ part: 0, packed: true });
  const bytes = uploaded(sent);
  expect(sent[0]!.digest).toBe(digestOf(bytes));
  expect(JSON.parse(gunzipSync(bytes).toString())).toMatchObject({ changes: [{ hash: 123 }] });
  expect(queueing.mock.calls).toEqual([[true]]);
  expect(progress.mock.calls).toEqual([[null]]);
});

it('sends a larger save in packed parts, and queues it with the last one', async () => {
  await stage(300_000);
  expect(sent.map(({ part, digest }) => [part, !!digest])).toEqual([
    [0, false],
    [1, false],
    [2, true],
  ]);
  const sizes = sent.map(({ content }) => Buffer.from(content!, 'base64').length);
  expect(sizes.slice(0, 2)).toEqual([currentSavePackedPartBytes, currentSavePackedPartBytes]);
  const bytes = uploaded(sent);
  expect(sent[2]!.digest).toBe(digestOf(bytes));
  expect(() => JSON.parse(gunzipSync(bytes).toString())).not.toThrow();
});

it.each([
  ['an older Worker', 400],
  ['an older Worker, for which the part is too large,', 413],
  ['a Worker with an older publisher', 422],
])('sends plain parts to %s, now and in later saves', async (_label, status) => {
  refuse = ({ packed }) => (packed ? status : undefined);
  for (const random of [60_000, 300_000]) {
    vi.resetModules();
    ({ stageCurrentSave } = await import('./stagedCurrentSave'));
    sent = [];
    // The caller stages it again under a new id (currentSave.ts).
    expect(await stage(random)).toEqual({ kind: 'stage' });
    expect(sent).toHaveLength(1);
    for (const id of ['01KDA0000000000000000000AB', '01KDA0000000000000000000AC']) {
      sent = [];
      expect(await stage(random, id)).toMatchObject({ kind: 'retry' });
      const parts = sent.slice(0, -1);
      expect(parts.map(({ part }) => part)).toEqual(parts.map((_, index) => index));
      expect(sent.every((each) => !('packed' in each))).toBe(true);
      const bytes = uploaded(parts);
      expect(parts).toHaveLength(Math.ceil(bytes.length / currentSavePartBytes));
      expect(sent.at(-1)).toMatchObject({ parts: parts.length, digest: digestOf(bytes) });
      expect(JSON.parse(bytes.toString())).toMatchObject({ message: 'Edit' });
    }
  }
});

/** What a browser sees when Cloudflare stops the Worker (error 1102). */
const stopped = {
  'an answer that never comes': () => {
    throw new TypeError('Failed to fetch');
  },
  "Cloudflare's own page": () =>
    new Response('<html>Error 1102</html>', {
      status: 503,
      headers: { 'Content-Type': 'text/html' },
    }),
  'an answer that breaks off after "safe"': () =>
    new Response('{"safe":true}\n', { headers: { 'Content-Type': 'application/x-ndjson' } }),
};
describe.each(Object.entries(stopped))('after %s for the last part', (_label, answer) => {
  const id = '01KDA0000000000000000000AA';
  /** The Worker's rules: parts in order, and an id is queued once. */
  function server(stops: ('before' | 'after')[], asked: () => void = () => {}) {
    const state = { parts: 0, queued: 0, posts: [] as Sent[] };
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'POST') {
        asked();
        return state.queued
          ? Response.json({ status: 'failed', error: 'Stop here.' })
          : Response.json({ error: 'Save request was not found' }, { status: 404 });
      }
      const input = JSON.parse(String(init.body)) as Sent & { requestId?: string };
      if (!input.requestId) return new Response('{}');
      expect(input.requestId).toBe(id);
      state.posts.push(input);
      const stop = input.digest ? stops.shift() : undefined;
      if (stop === 'before') return answer();
      if (state.queued || input.part !== state.parts)
        return Response.json({ error: 'This save was already queued' }, { status: 409 });
      state.parts++;
      if (!input.digest) return Response.json({ accepted: input.part });
      state.queued++;
      return stop ? answer() : Response.json({ queued: true }, { status: 202 });
    });
    return state;
  }
  beforeEach(() => {
    const { setTimeout: later } = globalThis;
    vi.stubGlobal('setTimeout', (run: () => void) => later(run, 0));
  });
  const run = (random: number) => stage(random).catch((error: unknown) => error);

  it.each([60_000, 300_000])('sends it again with the same id (%i characters)', async (size) => {
    const state = server(['before', 'before']);
    expect(await run(size)).toEqual({ kind: 'retry', error: 'Stop here.' });
    expect(state.queued).toBe(1);
    const last = state.posts.filter(({ digest }) => digest);
    expect(last).toHaveLength(3);
    expect(last[2]).toEqual(last[0]);
    expect(state.posts.filter(({ digest }) => !digest)).toHaveLength(last[0]!.part!);
  });

  it('sends nothing again when the save was queued', async () => {
    const state = server(['after']);
    expect(await run(60_000)).toEqual({ kind: 'retry', error: 'Stop here.' });
    expect(state).toMatchObject({ queued: 1, posts: { length: 1 } });
  });

  it('takes a refused second try as queued when the first one was only slow', async () => {
    const state = server(['before']);
    const fetched = fetch;
    // The first try gets through after the page has asked.
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && state.posts.length === 1) state.queued = 1;
      return fetched(url, init);
    });
    expect(await run(60_000)).toEqual({ kind: 'retry', error: 'Stop here.' });
    expect(state).toMatchObject({ queued: 1, posts: { length: 2 } });
  });

  it('gives up after three tries, and still asks first at the next Retry', async () => {
    const state = server(['before', 'before', 'before']);
    expect(await run(60_000)).toBeInstanceOf(Error);
    expect(state).toMatchObject({ queued: 0, posts: { length: 3 } });
    // currentSave.ts keeps the drafts, and asks about this id before it sends anything.
    expect(queueing.mock.calls).toEqual([[true], [true], [true]]);
  });
});

it('stops when a later packed part is refused, and says when a save was surely not queued', async () => {
  refuse = ({ part }) => (part === 1 ? 422 : undefined);
  await expect(stage(300_000)).rejects.toThrow('Refused');
  expect(sent).toHaveLength(2);
  expect(queueing).not.toHaveBeenCalled();
  // Still packed: that was no older server.
  for (const [status, calls] of [
    [401, [[true], [false]]],
    [429, [[true], [false]]],
    [409, [[true]]],
    [502, [[true]]],
  ] as const) {
    refuse = () => status;
    await expect(stage(60_000)).rejects.toThrow();
    expect(sent.at(-1)!.packed).toBe(true);
    expect(queueing.mock.calls).toEqual(calls);
  }
});
