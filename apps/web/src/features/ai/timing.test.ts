import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftTimingReport, postDraftTiming, type DraftTimingInput } from './timing';
import type { ReplyTiming } from './adapters';
import type { AiKey } from './relay';
import type { DraftResult } from './run';

const request = vi.hoisted(() => vi.fn());
vi.mock('../../services/apiAuth', () => ({ apiRequest: request }));

const stored = {
  id: 'k1',
  last4: 'abcd',
  defaultModel: '',
  defaultEffort: '',
  createdAt: '2026-12-01T00:00:00Z',
};
const anthropic: AiKey = { ...stored, kind: 'anthropic', label: 'Mine', baseUrl: '' };
const openRouter: AiKey = {
  ...stored,
  id: 'k2',
  kind: 'openai',
  label: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
};
const usage = { input: 812, output: 140, cacheRead: 6_400, cacheWrite: 0, reasoning: 60 };
type FinishedDraft = Exclude<DraftResult, { kind: 'cancelled' }>;

const ok = (timings: readonly ReplyTiming[], repaired = false): FinishedDraft => ({
  kind: 'ok',
  proposal: { english: 'Proposed.', notes: '' },
  usage: [usage],
  repaired,
  timings,
});

const input = (overrides: Partial<DraftTimingInput> = {}): DraftTimingInput => ({
  key: anthropic,
  model: 'claude-opus-5-5',
  effort: 'medium',
  hash: 123,
  result: ok([
    {
      requestStart: 1_000,
      headers: 1_700,
      firstReasoning: 2_000,
      firstAnswer: 4_400,
      end: 9_000,
    },
  ]),
  ...overrides,
});

const settle = async () => {
  for (let index = 0; index < 4; index++) await Promise.resolve();
};

beforeEach(() => {
  request.mockReset();
  request.mockResolvedValue(new Response(null, { status: 204 }));
});
afterEach(() => vi.restoreAllMocks());

describe('draft timing report', () => {
  it('reuses the marks and usage the timing line already shows', () => {
    expect(draftTimingReport(input())).toEqual({
      provider: 'anthropic',
      preset: 'Anthropic',
      model: 'claude-opus-5-5',
      effort: 'medium',
      outcome: 'ok',
      repaired: false,
      hash: 123,
      calls: [
        {
          firstByteMs: 700,
          thinkingMs: 2_400,
          writingMs: 4_600,
          totalMs: 8_000,
          inputTokens: 812,
          outputTokens: 140,
          cacheReadTokens: 6_400,
          cacheWriteTokens: 0,
          reasoningTokens: 60,
        },
      ],
    });
  });

  it('names the OpenAI-style preset and marks the repair call', () => {
    const result: FinishedDraft = {
      kind: 'ok',
      proposal: { english: 'Proposed.', notes: '' },
      usage: [usage, usage],
      repaired: true,
      timings: [
        { requestStart: 0, headers: 500, firstAnswer: 2_000, end: 3_000 },
        { requestStart: 4_000, headers: 4_300, firstAnswer: 5_000, end: 6_500 },
      ],
    };
    const report = draftTimingReport(input({ key: openRouter, result }));
    expect(report).toMatchObject({ provider: 'openai', preset: 'OpenRouter', repaired: true });
    expect(report.calls).toHaveLength(2);
    expect(report.calls[1]).toMatchObject({ firstByteMs: 300, totalMs: 2_500 });
    // No reasoning mark means no thinking time, not a measurement.
    expect(report.calls[0]).toMatchObject({ thinkingMs: null, writingMs: 1_000 });
  });

  it('counts a long silent wait as thinking when no reasoning delta arrives', () => {
    const result: FinishedDraft = {
      kind: 'ok',
      proposal: { english: 'Proposed.', notes: '' },
      usage: [{ input: 900, output: 3_538, cacheRead: 0, cacheWrite: 0 }],
      repaired: false,
      timings: [{ requestStart: 0, headers: 1_600, firstAnswer: 14_100, end: 15_500 }],
    };
    expect(draftTimingReport(input({ result })).calls[0]).toMatchObject({
      firstByteMs: 1_600,
      thinkingMs: 12_500,
      writingMs: 1_400,
      outputTokens: 3_538,
      reasoningTokens: null,
    });
  });

  it('reports a failure by its kind and leaves token counts null when the call never reported', () => {
    const result: FinishedDraft = {
      kind: 'failed',
      failure: { kind: 'cut' },
      usage: [],
      timings: [{}],
    };
    expect(draftTimingReport(input({ result }))).toMatchObject({
      outcome: 'cut',
      repaired: false,
      calls: [
        {
          firstByteMs: null,
          thinkingMs: null,
          writingMs: null,
          totalMs: null,
          inputTokens: null,
          outputTokens: null,
          reasoningTokens: null,
        },
      ],
    });
  });

  it('omits the hash when the run did not have one', () => {
    expect(draftTimingReport(input({ hash: Number.NaN }))).not.toHaveProperty('hash');
  });
});

describe('posting a draft timing report', () => {
  it('posts once as JSON with keepalive, and never awaits the UI', async () => {
    postDraftTiming(input());
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    const [path, init] = request.mock.calls[0]!;
    expect(path).toBe('/ai/timing');
    expect(init).toMatchObject({ method: 'POST', keepalive: true });
    expect(init.headers).toEqual({ 'content-type': 'application/json' });
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toEqual(draftTimingReport(input()));
    // No draft text or key material is in the report.
    expect(String(init.body)).not.toContain('Proposed.');
    expect(String(init.body)).not.toContain('abcd');
    expect(String(init.body)).not.toContain('Mine');
  });

  it('never retries and never surfaces a rejection', async () => {
    request.mockRejectedValue(new TypeError('offline'));
    expect(() => postDraftTiming(input())).not.toThrow();
    await settle();
    expect(request).toHaveBeenCalledTimes(1);
    // A synchronous throw is swallowed the same way.
    request.mockImplementationOnce(() => {
      throw new Error('no API URL');
    });
    expect(() => postDraftTiming(input())).not.toThrow();
    await settle();
  });
});
