import { beforeEach, describe, expect, it, vi } from 'vitest';
import { failureMessage, runDraft, type DraftProgress, type DraftRun } from './run';
import type { AiKey } from './relay';
import {
  anthropicStream,
  chatStream,
  errorResponse,
  proposalJson,
  type StubReply,
} from './stubProvider.testSupport';

const apiRequest = vi.hoisted(() =>
  vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
);
vi.mock('../../services/apiAuth', () => ({ apiRequest }));

const stored = {
  last4: 'abcd',
  defaultModel: '',
  defaultEffort: '',
  createdAt: '2026-12-01T00:00:00Z',
};
const anthropic: AiKey = { id: 'k1', kind: 'anthropic', label: 'Mine', baseUrl: '', ...stored };
const openRouter: AiKey = {
  id: 'k2',
  kind: 'openai',
  label: 'OpenRouter',
  baseUrl: 'https://openrouter.ai/api/v1',
  ...stored,
};
const pack = { stable: 'STABLE', entry: 'ENTRY' };
// The editor's check, stood in for: a text with "<bad" fails.
const validate = (text: string) => (text.includes('<bad') ? ['Unclosed tag "<bad".'] : []);

const draft = (overrides: Partial<DraftRun> = {}) =>
  runDraft({
    key: anthropic,
    model: { id: 'claude-opus-5-5', structured: true },
    effort: 'medium',
    pack,
    validate,
    signal: new AbortController().signal,
    ...overrides,
  });

/** The stub provider's next answers, in order. */
function answers(...replies: (StubReply | Response)[]) {
  for (const reply of replies)
    apiRequest.mockImplementationOnce(async (path) =>
      reply instanceof Response
        ? reply
        : new Response(path.endsWith('/chat') ? chatStream(reply) : anthropicStream(reply), {
            headers: { 'content-type': 'text/event-stream' },
          }),
    );
}
const sentBody = (call: number) =>
  JSON.parse(apiRequest.mock.calls[call]![1]!.body as string) as Record<string, unknown>;

beforeEach(() => apiRequest.mockReset());

describe('runDraft', () => {
  it('returns a valid proposal from one call, with the exact usage', async () => {
    answers({
      text: proposalJson('Grants <bold Stasis />.', { doubts: ['Check the duration.'] }),
      usage: { input: 812, output: 140, cacheRead: 6400, cacheWrite: 0 },
    });
    const result = await draft();
    expect(result).toMatchObject({
      kind: 'ok',
      repaired: false,
      proposal: { english: 'Grants <bold Stasis />.', doubts: ['Check the duration.'] },
      usage: [{ input: 812, output: 140, cacheRead: 6400, cacheWrite: 0 }],
    });
    expect(apiRequest.mock.calls[0]![0]).toMatch(
      /^\/ai\/relay\/k1\/messages\?session=[0-9a-f-]{36}$/,
    );
    expect(sentBody(0)).toMatchObject({ model: 'claude-opus-5-5', stream: true });
  });

  it('repairs invalid markup once, on the same cached prefix, with the issues', async () => {
    answers({ text: proposalJson('Grants <bad') }, { text: proposalJson('Grants Stasis.') });
    const result = await draft();
    expect(result).toMatchObject({ kind: 'ok', repaired: true });
    expect(apiRequest).toHaveBeenCalledTimes(2);
    const repair = sentBody(1) as { system: unknown; messages: { content: string }[] };
    expect(repair.system).toEqual(sentBody(0).system);
    expect(repair.messages).toHaveLength(1);
    expect(repair.messages[0]!.content).toContain('<previous_attempt>\nGrants <bad\n');
    expect(repair.messages[0]!.content).toContain('- Unclosed tag "<bad".');
  });

  it('sends one session id for the whole run, including the repair call', async () => {
    answers({ text: proposalJson('Grants <bad') }, { text: proposalJson('Grants Stasis.') });
    expect(await draft()).toMatchObject({ kind: 'ok', repaired: true });
    const sessions = apiRequest.mock.calls.map((call) =>
      new URL(call[0]!, 'https://api.example').searchParams.get('session')!,
    );
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(sessions[1]).toBe(sessions[0]);
    // A second run is a new conversation.
    answers({ text: proposalJson('Hi.') });
    await draft();
    const next = new URL(apiRequest.mock.calls[2]![0]!, 'https://api.example').searchParams.get(
      'session',
    );
    expect(next).not.toBe(sessions[0]);
  });

  it('times both the call and its repair, and reports live phases and words', async () => {
    let now = 0;
    const clock = () => (now += 1000);
    const progress: DraftProgress = { repair: false, phase: 'waiting', words: 0 };
    answers({ text: proposalJson('Grants <bad') }, { text: proposalJson('Grants Stasis.') });
    const result = await draft({ clock, progress });
    expect(result).toMatchObject({ kind: 'ok', repaired: true });
    if (result.kind !== 'ok') return;
    // Every mark comes from the injected clock, including the headers that name the first byte.
    expect(result.timings).toEqual([
      { requestStart: 1000, headers: 2000, firstAnswer: 3000, end: 4000 },
      { requestStart: 5000, headers: 6000, firstAnswer: 7000, end: 8000 },
    ]);
    expect(progress).toEqual({ repair: true, phase: 'writing', words: expect.any(Number) });
    expect(progress.words).toBeGreaterThan(0);
  });

  it('keeps the timing of a call that fails before any reply', async () => {
    let now = 0;
    apiRequest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const result = await draft({ clock: () => (now += 1000) });
    expect(result.kind).toBe('failed');
    if (result.kind !== 'failed') return;
    expect(result.timings).toHaveLength(1);
    expect(result.timings[0]).toMatchObject({ requestStart: 1000, end: 2000 });
    expect(result.timings[0]!.headers).toBeUndefined();
  });

  it('refuses after one failed repair and keeps the text to copy', async () => {
    answers({ text: proposalJson('<bad one') }, { text: proposalJson('<bad two') });
    const result = await draft();
    expect(result).toMatchObject({
      kind: 'failed',
      failure: { kind: 'invalid', text: '<bad two', issues: ['Unclosed tag "<bad".'] },
    });
    expect(apiRequest).toHaveBeenCalledTimes(2);
    if (result.kind === 'failed')
      expect(failureMessage(result.failure)).toBe("The model's text failed markup checks.");
  });

  it('sends a reply that is not the JSON object to repair as well', async () => {
    answers({ text: 'Sure! Here is the tooltip.' }, { text: proposalJson('Fine.') });
    expect(await draft()).toMatchObject({ kind: 'ok', repaired: true });
  });

  it('never repairs a refusal or a cut reply', async () => {
    answers({ text: '', stop: 'refusal', category: 'cyber' });
    const refused = await draft();
    expect(apiRequest).toHaveBeenCalledTimes(1);
    expect(refused.kind === 'failed' && failureMessage(refused.failure)).toBe(
      'The model declined this request (cyber).',
    );
    answers({ text: '{"english":"half', stop: 'max_tokens' });
    const cut = await draft();
    expect(apiRequest).toHaveBeenCalledTimes(2);
    expect(cut.kind === 'failed' && failureMessage(cut.failure)).toBe('The reply was cut off.');
    answers({ text: proposalJson('All of it'), cut: true });
    expect(await draft()).toMatchObject({ kind: 'failed', failure: { kind: 'cut' } });
  });

  it.each([
    [
      errorResponse(401, { error: { message: 'invalid x-api-key' } }),
      'Anthropic rejected the key.',
    ],
    [
      errorResponse(400, { error: { message: 'model: <b>not found</b>' } }),
      'Anthropic refused the request: model: <b>not found</b>',
    ],
    [
      errorResponse(429, {}, { headers: { 'retry-after': '20' } }),
      'Anthropic rate limit; try again in 20 s.',
    ],
    [errorResponse(404, { error: 'no key' }, { upstream: false }), 'No AI key saved.'],
    [errorResponse(403, { error: 'forbidden' }, { upstream: false }), 'AI access was removed.'],
    [
      errorResponse(403, { error: { message: 'This account may not use model x.' } }),
      'Anthropic refused the request: This account may not use model x.',
    ],
    [errorResponse(429, { error: 'limit' }, { upstream: false }), 'AI limit reached.'],
    [errorResponse(413, {}, { upstream: false }), 'The request is too long for this model.'],
  ])('maps relay and provider errors to the spec 10 words (%#)', async (response, message) => {
    answers(response);
    const result = await draft();
    expect(result.kind === 'failed' && failureMessage(result.failure)).toBe(message);
    expect(apiRequest).toHaveBeenCalledTimes(1);
  });

  it('a network failure is a plain message', async () => {
    apiRequest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const result = await draft();
    expect(result.kind === 'failed' && failureMessage(result.failure)).toBe(
      'Network error: the request did not reach the server.',
    );
  });

  it('Cancel ends the run without a result', async () => {
    const controller = new AbortController();
    apiRequest.mockImplementationOnce(async (_, init) => {
      controller.abort();
      throw init?.signal?.reason ?? new DOMException('Aborted', 'AbortError');
    });
    expect(await draft({ signal: controller.signal })).toEqual({ kind: 'cancelled' });
  });

  it('OpenAI-style keys use the chat route and send response_format only when listed', async () => {
    answers({ text: proposalJson('Hi.') }, { text: proposalJson('Hi.') });
    await draft({ key: openRouter, model: { id: 'vendor/model', structured: false } });
    expect(apiRequest.mock.calls[0]![0]).toMatch(/^\/ai\/relay\/k2\/chat\?session=/);
    expect('response_format' in sentBody(0)).toBe(false);
    await draft({ key: openRouter, model: { id: 'vendor/model', structured: true } });
    expect('response_format' in sentBody(1)).toBe(true);
  });

  it('sends the chosen effort per kind, and nothing for Provider default', async () => {
    answers(
      { text: proposalJson('Hi.') },
      { text: proposalJson('Hi.') },
      { text: proposalJson('Hi.') },
    );
    await draft({ effort: 'xhigh' });
    expect((sentBody(0).output_config as { effort: string }).effort).toBe('xhigh');
    await draft({
      key: openRouter,
      model: { id: 'vendor/model', structured: false },
      effort: 'max',
    });
    expect(sentBody(1).reasoning_effort).toBe('max');
    await draft({
      key: openRouter,
      model: { id: 'vendor/model', structured: false },
      effort: '',
    });
    expect('reasoning_effort' in sentBody(2)).toBe(false);
  });

  it('names the OpenAI-style provider by its host', async () => {
    answers(errorResponse(401, { error: { message: 'bad key' } }));
    const result = await draft({ key: openRouter, model: { id: 'x', structured: false } });
    expect(result.kind === 'failed' && failureMessage(result.failure)).toBe(
      'openrouter.ai rejected the key.',
    );
  });
});
