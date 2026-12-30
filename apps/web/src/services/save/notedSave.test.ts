// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { errorMessage } from '../http';
import { save, SaveRefusal, UnauthorizedError } from '../api';
import { tooltip } from './fixtures.testSupport';
import { postSave } from './notedSave';
import { stageCurrentSave } from './stagedCurrentSave';

vi.mock('../apiAuth', async (original) => {
  const actual = await original<typeof import('../apiAuth')>();
  return {
    ...actual,
    apiRequest: (path: string, init?: RequestInit) => fetch(`https://api.example${path}`, init),
  };
});

const date = 'Fri, 25 Dec 2026 10:00:00 GMT';
const line = (value: object) => `${JSON.stringify(value)}\n`;
/** The Worker's streamed answer, cut into pieces of `size` bytes. */
function streamed(text: string, size = 7, cut = false) {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new Response(
    new ReadableStream({
      pull(controller) {
        if (at < bytes.length) controller.enqueue(bytes.slice(at, (at += size)));
        else if (cut) controller.error(new TypeError('network error'));
        else controller.close();
      },
    }),
    { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } },
  );
}
const answer = (status: number, body: object, safe = true) =>
  streamed(`${safe ? line({ safe: true }) : ''}${line({ status, date })}${JSON.stringify(body)}`);

const request = vi.fn<typeof fetch>();
const seen = () =>
  request.mock.calls
    .filter(([url]) => String(url).includes('/save/seen'))
    .map(([, init]) => JSON.parse(String(init!.body)) as { ids: string[] });
const query = () => new URL(String(request.mock.calls[0]![0])).searchParams;
const changes = [{ hash: 123, base: tooltip, next: tooltip }];
const stored = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
};
beforeEach(() => {
  stored.clear();
  vi.stubGlobal('localStorage', localStorage);
  request.mockReset().mockResolvedValue(new Response('{}'));
  vi.stubGlobal('fetch', request);
});
afterEach(() => vi.unstubAllGlobals());

it('reads the words and then the usual answer, however the stream is cut into pieces', async () => {
  const named = { ...tooltip, text: { en: { ...tooltip.text.en!, text: 'Größe → 1' } } };
  for (const size of [1, 7, 100_000]) {
    const onSafe = vi.fn();
    request.mockResolvedValueOnce(
      streamed(
        line({ safe: true }) +
          line({ status: 200, date }) +
          JSON.stringify({ commit: 'landed', tooltips: [named] }),
        size,
      ),
    );
    expect(await save(changes, 'Edit', false, onSafe)).toMatchObject({
      kind: 'saved',
      commit: 'landed',
      tooltips: [named],
      savedAt: Date.parse(date),
    });
    expect(onSafe.mock.calls).toEqual([[true]]);
  }
  expect(seen()).toEqual([]);
  expect(query().get('keys')).toBe('123');
  expect(query().get('more')).toBeNull();
  expect(query().get('browser')).toBe(localStorage.getItem('clarity-save-browser'));
});

it('takes the plain answer of an older Worker, and never says safe', async () => {
  const onSafe = vi.fn();
  request.mockResolvedValueOnce(Response.json({ commit: 'landed', tooltips: [tooltip] }));
  expect(await save(changes, 'Edit', false, onSafe)).toMatchObject({ kind: 'saved' });
  request.mockResolvedValueOnce(
    Response.json({ error: 'No', details: { hash: 123 } }, { status: 422 }),
  );
  await expect(save(changes, 'Edit', false, onSafe)).rejects.toBeInstanceOf(SaveRefusal);
  expect(onSafe).not.toHaveBeenCalled();
  expect(seen()).toEqual([]);
});

it('keeps the meaning of every refusal, takes the words back, and counts it as seen', async () => {
  const onSafe = vi.fn();
  const conflict = { hash: 123, base: tooltip, head: tooltip, next: tooltip, fields: ['text.en'] };
  request.mockResolvedValueOnce(answer(409, { conflicts: [conflict] }));
  expect(await save(changes, 'Edit', false, onSafe)).toMatchObject({
    kind: 'conflicts',
    conflicts: [{ hash: 123 }],
    serverAt: Date.parse(date),
  });
  expect(onSafe.mock.calls).toEqual([[true], [false]]);
  expect(seen()).toEqual([{ ids: [query().get('note')] }]);

  request.mockResolvedValueOnce(answer(409, { error: 'Busy' }));
  expect(await save(changes, 'Edit')).toEqual({ kind: 'retry', error: 'Busy' });
  request.mockResolvedValueOnce(answer(422, { error: 'No', details: { hash: 123 } }));
  await expect(save(changes, 'Edit')).rejects.toMatchObject({ key: 123, message: 'No' });
  request.mockResolvedValueOnce(answer(401, { error: 'Sign in' }, false));
  await expect(save(changes, 'Edit')).rejects.toBeInstanceOf(UnauthorizedError);
  request.mockResolvedValueOnce(answer(502, { error: 'Internal server error' }));
  await expect(save(changes, 'Edit')).rejects.toThrow(
    'API HTTP 502: {"error":"Internal server error"}',
  );
});

it('names a connection lost in the middle as before, and leaves the outcome to the next visit', async () => {
  const lost = await save(changes, 'Edit').catch(errorMessage);
  for (const text of [
    line({ safe: true }),
    `${line({ safe: true })}${line({ status: 200, date })}{"com`,
  ]) {
    request.mockResolvedValueOnce(streamed(text, 7, true));
    expect(await save(changes, 'Edit').catch(errorMessage)).toMatch(/^Could not reach the server/);
  }
  request.mockResolvedValueOnce(streamed(line({ safe: true })));
  expect(await save(changes, 'Edit').catch(errorMessage)).toMatch(/^Could not reach the server/);
  expect(lost).toBeDefined();
  expect(seen()).toEqual([]);
});

it('lists the first tooltips of a very large save, and counts the rest', async () => {
  const keys = Array.from({ length: 2000 }, (_, index) => 4_000_000_000 + index);
  await postSave('/save?phase=land', '{}', keys, () => {});
  const listed = query().get('keys')!.split(',');
  expect(listed.slice(0, 2)).toEqual(['4000000000', '4000000001']);
  expect(listed.length + Number(query().get('more'))).toBe(2000);
  expect(String(request.mock.calls[0]![0]).length).toBeLessThan(8000);
  expect(query().get('phase')).toBe('land');
});

it('asks for the note of a large save only with its last part', async () => {
  const onSafe = vi.fn();
  const order: string[] = [];
  request.mockImplementation(async (url, init) => {
    const { searchParams, pathname } = new URL(String(url));
    if (pathname === '/save/seen') return new Response('{}');
    if (init?.method !== 'POST')
      return Response.json({ status: 'failed', error: 'Refused', details: { hash: 123 } });
    order.push(searchParams.has('note') ? 'last' : 'part');
    const { part, digest } = JSON.parse(String(init.body)) as { part: number; digest?: string };
    return digest ? answer(202, { queued: true }) : Response.json({ accepted: part });
  });
  const id = '01KDA0000000000000000000AA';
  // Random, so that it needs three parts even when it is packed.
  const text = Buffer.from(crypto.getRandomValues(new Uint8Array(65_000)));
  const big = {
    ...tooltip,
    text: { en: { ...tooltip.text.en!, text: text.toString('hex') + text.toString('base64') } },
  };
  await expect(
    stageCurrentSave(
      id,
      [{ hash: 123, base: tooltip, next: big }],
      'Edit',
      false,
      () => true,
      () => {},
      () => expect(onSafe).not.toHaveBeenCalled(),
      onSafe,
    ),
  ).rejects.toMatchObject({ key: 123 });
  expect(order).toEqual(['part', 'part', 'last']);
  expect(onSafe.mock.calls).toEqual([[true]]);
  // The page told the person how it ended.
  expect(seen()).toEqual([{ ids: [id] }]);
});
