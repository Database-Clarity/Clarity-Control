import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config, Fixture, makePrivateKey } from './fixture.js';
import worker from '../src/index.js';
import { signToken } from '../src/crypto.js';

let privateKey: string;
let fixture: Fixture;

beforeAll(async () => {
  privateKey = await makePrivateKey();
});
beforeEach(() => {
  fixture = new Fixture(privateKey);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** One Anthropic call as the browser computes it, plus a second (repair) call. */
const report = () => ({
  provider: 'anthropic',
  preset: 'Anthropic',
  model: 'claude-opus-5-5',
  effort: 'medium',
  outcome: 'ok',
  repaired: true,
  hash: 123,
  calls: [
    {
      firstByteMs: 700,
      thinkingMs: 2_400,
      writingMs: 4_800,
      totalMs: 8_000,
      inputTokens: 10,
      outputTokens: 12,
      cacheReadTokens: 6_400,
      cacheWriteTokens: 0,
      reasoningTokens: 8,
    },
    {
      firstByteMs: 300,
      thinkingMs: 0,
      writingMs: 1_200,
      totalMs: 1_500,
      inputTokens: 20,
      outputTokens: 30,
      cacheReadTokens: 6_400,
      cacheWriteTokens: 100,
      reasoningTokens: null,
    },
  ],
});

async function call(
  value: unknown = report(),
  {
    id = 1,
    method = 'POST',
    origin = fixture.env.SITE_ORIGIN,
    raw = false,
    session = true,
    noBody = false,
  }: {
    id?: number;
    method?: string;
    origin?: string;
    raw?: boolean;
    session?: boolean;
    noBody?: boolean;
  } = {},
) {
  const text =
    noBody || value === undefined ? undefined : raw ? String(value) : JSON.stringify(value);
  const headers: Record<string, string> = { Origin: origin };
  if (session) {
    const token = await signToken(
      {
        id,
        login: config.users[String(id)]?.login ?? 'alice',
        purpose: 'session',
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      fixture.env.SIGN_IN_SECRET,
    );
    headers.Authorization = `Bearer ${token}`;
  }
  if (text !== undefined) headers['Content-Length'] = String(Buffer.byteLength(text));
  return worker.fetch(
    new Request('https://api.example/ai/timing', {
      method,
      headers,
      ...(text === undefined ? {} : { body: text }),
    }),
    fixture.env,
    { waitUntil: () => undefined },
  );
}

describe('POST /ai/timing', () => {
  it('requires a session and an AI grant before reading the body', async () => {
    expect((await call(report(), { session: false })).status).toBe(401);
    // Bob is an editor without a grant; grants are read at the current head.
    expect((await call(report(), { id: 2 })).status).toBe(403);
    // Auth comes first: an oversize body still gets 401/403, never a 413.
    const oversize = JSON.stringify({ ...report(), pad: 'x'.repeat(5_000) });
    expect((await call(oversize, { raw: true, session: false })).status).toBe(401);
    expect((await call(oversize, { raw: true, id: 2 })).status).toBe(403);
  });

  it('writes exactly the validated fields to one log line and answers 204', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const response = await call();
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(log).toHaveBeenCalledTimes(1);
    // The body carried exactly these fields; no extra key from it passes through.
    const [line] = log.mock.calls[0]!;
    expect(JSON.parse(String(line))).toEqual({ aiTiming: report() });
  });

  it('refuses extra fields and every malformed shape with 400', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const bad: unknown[] = [
      { ...report(), note: 'draft text' },
      { ...report(), calls: [] },
      { ...report(), calls: Array.from({ length: 9 }, () => report().calls[0]) },
      { ...report(), provider: 'google' },
      { ...report(), preset: 'p'.repeat(101) },
      { ...report(), outcome: 3 },
      { ...report(), repaired: 'yes' },
      { ...report(), hash: -1 },
      { ...report(), calls: [{ ...report().calls[0], firstByteMs: -1 }] },
      { ...report(), calls: [{ ...report().calls[0], reasoningTokens: 'eight' }] },
      { ...report(), calls: [{ ...report().calls[0], extra: 1 }] },
    ];
    for (const value of bad) expect((await call(value)).status).toBe(400);
    // Invalid JSON, and a number JSON cannot keep finite.
    expect((await call('{', { raw: true })).status).toBe(400);
    expect(
      (
        await call(JSON.stringify(report()).replace('"totalMs":8000', '"totalMs":1e999'), {
          raw: true,
        })
      ).status,
    ).toBe(400);
    expect(log).not.toHaveBeenCalled();
  });

  it('stores a run over 10 minutes and 600,000 tokens, and caps absurd values', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const long = { ...report().calls[0], totalMs: 660_000, inputTokens: 900_000 };
    const absurd = { ...long, totalMs: 1e15, inputTokens: 1e15 };
    expect((await call({ ...report(), calls: [long, absurd] })).status).toBe(204);
    expect(JSON.parse(String(log.mock.calls[0]![0])).aiTiming.calls).toEqual([
      long,
      { ...long, totalMs: 100_000_000, inputTokens: 100_000_000 },
    ]);
  });

  it('refuses a body over 4 KB with 413 before parsing it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const oversize = JSON.stringify({ ...report(), pad: 'x'.repeat(5_000) });
    expect((await call(oversize, { raw: true })).status).toBe(413);
    expect(log).not.toHaveBeenCalled();
  });

  it('leaves GET unmatched', async () => {
    expect((await call(undefined, { method: 'GET', noBody: true })).status).toBe(404);
  });
});
