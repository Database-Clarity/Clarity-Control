import { describe, expect, it } from 'vitest';
import {
  anthropicBody,
  chatBody,
  finished,
  parseProposal,
  readAnthropicStream,
  readChatStream,
  StreamError,
} from './adapters';
import { anthropicStream, chatStream, proposalJson } from './stubProvider.testSupport';

const pack = { stable: 'STABLE', entry: 'ENTRY' };

describe('request bodies', () => {
  it('Anthropic: cached stable system block, adaptive thinking, medium effort, JSON schema', () => {
    const body = anthropicBody(pack, 'claude-opus-5-5');
    expect(body.system).toEqual([
      { type: 'text', text: 'STABLE', cache_control: { type: 'ephemeral' } },
    ]);
    expect(body.messages).toEqual([{ role: 'user', content: 'ENTRY' }]);
    expect(body.thinking).toEqual({ type: 'adaptive' });
    expect(body.output_config.effort).toBe('medium');
    expect(anthropicBody(pack, 'claude-opus-5-5', 'xhigh').output_config.effort).toBe('xhigh');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body.stream).toBe(true);
    expect('temperature' in body).toBe(false);
  });

  it('chat: response_format only for models that list it (N18), usage always asked for', () => {
    expect(chatBody(pack, 'm', true)).toHaveProperty('response_format.type', 'json_schema');
    const plain = chatBody(pack, 'm', false);
    expect('response_format' in plain).toBe(false);
    expect(plain.stream_options).toEqual({ include_usage: true });
    expect(plain.messages[0]).toEqual({ role: 'system', content: 'STABLE' });
    expect(chatBody(pack, 'm', false, 'high')).toHaveProperty('reasoning_effort', 'high');
    expect('reasoning_effort' in chatBody(pack, 'm', false, '')).toBe(false);
  });
});

describe('stream readers', () => {
  const clockFrom = (...times: number[]) => {
    let index = 0;
    return () => times[index++] ?? times[times.length - 1]!;
  };

  it('Anthropic: joins the text and takes the exact usage', async () => {
    const reply = await readAnthropicStream(
      anthropicStream({
        text: proposalJson('Hello'),
        usage: { input: 50, output: 20, cacheRead: 3000, cacheWrite: 0 },
      }),
    );
    expect(parseProposal(reply.text)).toEqual({ english: 'Hello', notes: '' });
    expect(reply.usage).toEqual({ input: 50, output: 20, cacheRead: 3000, cacheWrite: 0 });
    expect(finished(reply)).toBe('ok');
  });

  it('Anthropic: thinking is timed before the first text delta, from the injected clock', async () => {
    const deltas: [string, string][] = [];
    const reply = await readAnthropicStream(
      anthropicStream({ reasoning: 'The duration is long.', text: proposalJson('Hello') }),
      { clock: clockFrom(100, 250, 400), onDelta: (kind, text) => deltas.push([kind, text]) },
    );
    expect(reply.timing).toEqual({ firstReasoning: 100, firstAnswer: 250, end: 400 });
    expect(deltas[0]![0]).toBe('reasoning');
    expect(deltas.filter(([kind]) => kind === 'answer').length).toBeGreaterThan(0);
  });

  it('chat: reasoning-then-content marks are timed, and reasoning tokens are kept', async () => {
    const reply = await readChatStream(
      chatStream({
        reasoning: 'Think first.',
        text: proposalJson('Hi'),
        usage: { input: 10, output: 30, cacheRead: 4 },
        reasoningTokens: 24,
      }),
      { clock: clockFrom(1000, 2000, 3000) },
    );
    expect(reply.timing).toEqual({ firstReasoning: 1000, firstAnswer: 2000, end: 3000 });
    expect(reply.usage).toEqual({
      input: 10,
      output: 30,
      cacheRead: 4,
      cacheWrite: 0,
      reasoning: 24,
    });
  });

  it('chat: content-only leaves the reasoning mark unset', async () => {
    const reply = await readChatStream(chatStream({ text: proposalJson('Hi') }), {
      clock: clockFrom(500, 900),
    });
    expect(reply.timing).toEqual({ firstAnswer: 500, end: 900 });
    expect(reply.usage.reasoning).toBeUndefined();
  });

  it('Anthropic: max_tokens, a missing message_stop, and a refusal are not finished', async () => {
    expect(
      finished(await readAnthropicStream(anthropicStream({ text: '{', stop: 'max_tokens' }))),
    ).toBe('cut');
    expect(finished(await readAnthropicStream(anthropicStream({ text: '{}', cut: true })))).toBe(
      'cut',
    );
    const refused = await readAnthropicStream(
      anthropicStream({ text: '', stop: 'refusal', category: 'cyber' }),
    );
    expect(finished(refused)).toBe('refusal');
    expect(refused.refusal).toEqual({ category: 'cyber' });
  });

  it('Anthropic: an error event mid-stream is a stream error', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
          ),
        );
        controller.close();
      },
    });
    await expect(readAnthropicStream(body)).rejects.toEqual(new StreamError('Overloaded'));
  });

  it('chat: joins the text, reads usage, and needs [DONE] and finish_reason stop', async () => {
    const reply = await readChatStream(
      chatStream({ text: proposalJson('Hi'), usage: { input: 10, output: 5, cacheRead: 4 } }),
    );
    expect(reply.usage).toEqual({ input: 10, output: 5, cacheRead: 4, cacheWrite: 0 });
    expect(finished(reply)).toBe('ok');
    expect(finished(await readChatStream(chatStream({ text: '{}', stop: 'length' })))).toBe('cut');
    expect(finished(await readChatStream(chatStream({ text: '{}', cut: true })))).toBe('cut');
  });
});

describe('parseProposal', () => {
  it('accepts the object, also fenced, and nothing else', () => {
    expect(parseProposal('```json\n{"english":"A","notes":"n"}\n```')).toEqual({
      english: 'A',
      notes: 'n',
    });
    expect(parseProposal('Here you go: {"english":"A"}')).toBeNull();
    expect(parseProposal('{"text":"A"}')).toBeNull();
  });

  it("turns \\r\\n and \\r line breaks into the editor's \\n", () => {
    expect(parseProposal(JSON.stringify({ english: 'a\r\nB\rc', notes: '' }))?.english).toBe(
      'a\nB\nc',
    );
  });
});
