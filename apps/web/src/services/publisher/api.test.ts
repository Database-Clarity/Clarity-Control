import {
  globalsInPlacePublishContract,
  publishContentDigest,
  translationPublishReasons,
} from '@clarity/core';
import { expect, it, vi } from 'vitest';
import { apiRequest } from '../api';
import { getPublishStatus, getTranslationStatus, postPublish, postTranslations } from './api';

vi.mock('../api', () => ({ apiRequest: vi.fn() }));

it('retries the same large selection upload and queues only its manifest', async () => {
  const hashes = Array.from({ length: 1001 }, (_, i) => i);
  const body = {
    opId: 'op',
    selection: 'whole' as const,
    impact: 'inspect' as const,
    hashes,
    expected: Object.fromEntries(hashes.map((hash) => [hash, 'a'.repeat(64)])),
  };
  const saved = new Map<number, unknown[]>();
  let sealed: unknown;
  let lost = false;
  vi.mocked(apiRequest).mockImplementation(async (_path, options) => {
    const input = JSON.parse(String(options?.body));
    if ('part' in input) {
      if (saved.has(input.part)) expect(input.rows).toEqual(saved.get(input.part));
      else saved.set(input.part, input.rows);
      if (input.part === 1 && !lost) {
        lost = true;
        return Response.json({}, { status: 503 });
      }
      return Response.json({ opId: body.opId, part: input.part }, { status: 202 });
    }
    sealed = input;
    return Response.json({ opId: body.opId, status: 'pending' }, { status: 202 });
  });
  const progress = vi.fn();
  try {
    await expect(postPublish(body, false, undefined, progress)).rejects.toMatchObject({
      status: 503,
    });
    await expect(postPublish(body, false, undefined, progress)).resolves.toEqual({
      status: 'pending',
    });
    expect([...saved.values()].map((chunk) => chunk.length)).toEqual([500, 500, 1]);
    expect(sealed).toEqual({
      opId: body.opId,
      impact: 'inspect',
      staged: {
        parts: 3,
        root: await publishContentDigest(
          await Promise.all([...saved.values()].map(publishContentDigest)),
        ),
        tooltips: 1001,
        globals: 0,
      },
    });
    expect(progress).toHaveBeenLastCalledWith(1001, 1001);
  } finally {
    vi.mocked(apiRequest).mockReset();
  }
});

it('keeps the switched contract on a tooltip-only request and checks its response identity', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({ opId: 'other', status: 'pending' }, { status: 202 }),
  );
  const body = { opId: 'op', hashes: [10], expected: { 10: 'digest' } };
  await expect(postPublish(body, true)).rejects.toMatchObject({ status: 502 });
  expect(apiRequest).toHaveBeenLastCalledWith(
    `/publish?contract=${globalsInPlacePublishContract}`,
    expect.objectContaining({ body: JSON.stringify(body) }),
  );
});

it('ignores receipt outcomes for a different selection', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({ opId: 'op', result: { status: 'done', globals: ['other'] } }),
  );
  const body = {
    opId: 'op',
    hashes: [],
    expected: {},
    globals: [{ id: 'selected', expected: 'digest' }],
  };
  await expect(postPublish(body)).resolves.toMatchObject({ status: 'done', globals: undefined });
});

it.each([
  ['ConsumerOutputRejected: Missing export Old', 'Missing export Old'],
  ['Requester revoked', undefined],
])('reads fail-closed refusals from a same-intent receipt (%s)', async (error, refusal) => {
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({ opId: 'op', result: { status: 'rejected', error } }),
  );
  await expect(
    postPublish({ opId: 'op', hashes: [10], expected: { 10: 'digest' } }),
  ).resolves.toEqual(refusal ? { status: 'rejected', refusal } : { status: 'rejected' });
});

it('returns the named terminal reason for a changed selection', async () => {
  const reason = 'Saved text changed after review for Demo Perk.';
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({
      opId: 'op',
      result: { status: 'rejected', code: 'selected-rows-changed', error: reason },
    }),
  );
  await expect(
    postPublish({ opId: 'op', hashes: [10], expected: { 10: 'digest' } }),
  ).resolves.toEqual({
    status: 'rejected',
    refusal: reason,
    regroupable: false,
  });
});

const translations = {
  opId: 'op',
  scope: 'translations' as const,
  rows: [],
};
it('reads a translators’ refusal by row, in the shared reason text only', async () => {
  const rows = [
    { kind: 'tooltip', hash: 10, lang: 'de', reason: 'english-pending', message: 'internal' },
    { kind: 'global', id: 'g_refill-0001', lang: 'de', reason: 'unknown-code' },
  ];
  const refused = [{ key: '10:de', error: translationPublishReasons['english-pending'] }];
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({ opId: 'op', result: { status: 'rejected', rows } }),
  );
  await expect(postTranslations(translations)).resolves.toEqual({
    status: 'rejected',
    rows: refused,
  });
  expect(apiRequest).toHaveBeenLastCalledWith(
    '/publish?contract=translation-publish-v1',
    expect.objectContaining({ body: JSON.stringify(translations) }),
  );
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({ error: 'Refused', details: { rows } }, { status: 409 }),
  );
  await expect(postTranslations(translations)).rejects.toMatchObject({
    status: 409,
    rows: refused,
  });
});

it('asks for a translators’ operation with its contract, and never adopts another one', async () => {
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({ operations: [{ opId: 'op', status: 'unknown' }] }),
  );
  await expect(getTranslationStatus('op')).resolves.toEqual({ status: 'unknown' });
  expect(apiRequest).toHaveBeenLastCalledWith(
    '/publish/status?opId=op&contract=translation-publish-v1',
    expect.anything(),
  );
  // The reasons of its refused rows come with the status, without another POST.
  const rows = [{ kind: 'tooltip', hash: 10, lang: 'de', reason: 'review-changed' }];
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({ operations: [{ opId: 'op', status: 'rejected', rows }] }),
  );
  await expect(getTranslationStatus('op')).resolves.toEqual({
    status: 'rejected',
    rows: [{ key: '10:de', error: translationPublishReasons['review-changed'] }],
  });
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({ operations: [{ opId: 'other', status: 'done' }] }),
  );
  await expect(getTranslationStatus('op')).rejects.toMatchObject({ status: 502 });
  vi.mocked(apiRequest).mockResolvedValueOnce(
    Response.json({ opId: 'other', status: 'pending' }, { status: 202 }),
  );
  await expect(postTranslations(translations)).rejects.toMatchObject({ status: 502 });
});

it('reads a pending request past the Worker retries as stalled', async () => {
  const answer = (operation: object) =>
    vi.mocked(apiRequest).mockResolvedValueOnce(Response.json({ operations: [operation] }));
  answer({ opId: 'op', status: 'pending', stalled: true });
  await expect(getPublishStatus('op')).resolves.toBe('stalled');
  answer({ opId: 'op', status: 'pending' });
  await expect(getPublishStatus('op')).resolves.toBe('pending');
  answer({ opId: 'op', status: 'pending', stalled: true });
  await expect(getTranslationStatus('op')).resolves.toEqual({ status: 'pending', stalled: true });
});

it.each([
  { status: 409, error: 'Tooltip 10 changed since review' },
  { status: 502, error: 'Upstream request failed' },
  { status: 409, error: 'Operation refused', details: { code: 'operation-refused' } },
])(
  'preserves Worker errors and optional retry details ($status $error)',
  async ({ status, error, details }) => {
    vi.mocked(apiRequest).mockResolvedValueOnce(
      Response.json(details ? { error, details } : { error }, { status }),
    );
    await expect(
      postPublish({ opId: 'op', hashes: [10], expected: { 10: 'digest' } }),
    ).rejects.toMatchObject({
      status,
      message: error,
      fromWorker: true,
      code: details?.code,
    });
  },
);
