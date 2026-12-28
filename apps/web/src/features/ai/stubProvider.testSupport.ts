/**
 * Tests only: a stand-in provider behind the relay (spec 14). It answers with the same stream
 * shapes the two providers send, and never needs a key.
 */

const sse = (blocks: readonly string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const block of blocks) controller.enqueue(encoder.encode(block));
      controller.close();
    },
  });

const event = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

export interface StubReply {
  text: string;
  /** Reasoning streamed before the answer (`reasoning_content` / Anthropic `thinking_delta`). */
  reasoning?: string;
  /** OpenAI-style usage's reasoning token count (part of `usage.output`). */
  reasoningTokens?: number;
  stop?: string;
  /** Leave out the end event: the connection dropped. */
  cut?: boolean;
  category?: string;
  usage?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
}

/** An Anthropic Messages stream, the text split into small deltas. */
export function anthropicStream(reply: StubReply): ReadableStream<Uint8Array> {
  const usage = reply.usage ?? { input: 1200, output: 80, cacheRead: 0, cacheWrite: 1000 };
  const pieces = reply.text.match(/[\s\S]{1,7}/g) ?? [];
  const thinking = (reply.reasoning ?? '').match(/[\s\S]{1,7}/g) ?? [];
  const textIndex = thinking.length ? 1 : 0;
  const stop = reply.stop ?? 'end_turn';
  return sse([
    event('message_start', {
      type: 'message_start',
      message: {
        usage: {
          input_tokens: usage.input,
          output_tokens: 1,
          cache_read_input_tokens: usage.cacheRead ?? 0,
          cache_creation_input_tokens: usage.cacheWrite ?? 0,
        },
      },
    }),
    ...(thinking.length
      ? [
          event('content_block_start', {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'thinking', thinking: '' },
          }),
          ...thinking.map((piece) =>
            event('content_block_delta', {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'thinking_delta', thinking: piece },
            }),
          ),
          event('content_block_stop', { type: 'content_block_stop', index: 0 }),
        ]
      : []),
    event('content_block_start', {
      type: 'content_block_start',
      index: textIndex,
      content_block: { type: 'text', text: '' },
    }),
    ...pieces.map((text) =>
      event('content_block_delta', {
        type: 'content_block_delta',
        index: textIndex,
        delta: { type: 'text_delta', text },
      }),
    ),
    event('content_block_stop', { type: 'content_block_stop', index: textIndex }),
    event('message_delta', {
      type: 'message_delta',
      delta: {
        stop_reason: stop,
        stop_details: stop === 'refusal' ? { category: reply.category ?? null } : null,
      },
      usage: { output_tokens: usage.output },
    }),
    ...(reply.cut ? [] : [event('message_stop', { type: 'message_stop' })]),
  ]);
}

/** An OpenAI-style chat stream with `stream_options.include_usage`. */
export function chatStream(reply: StubReply): ReadableStream<Uint8Array> {
  const usage = reply.usage ?? { input: 900, output: 60, cacheRead: 0 };
  const pieces = reply.text.match(/[\s\S]{1,7}/g) ?? [];
  const thinking = (reply.reasoning ?? '').match(/[\s\S]{1,7}/g) ?? [];
  const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
  return sse([
    ...thinking.map((reasoning_content) =>
      data({ choices: [{ index: 0, delta: { reasoning_content } }] }),
    ),
    ...pieces.map((content) => data({ choices: [{ index: 0, delta: { content } }] })),
    data({ choices: [{ index: 0, delta: {}, finish_reason: reply.stop ?? 'stop' }] }),
    data({
      choices: [],
      usage: {
        prompt_tokens: usage.input,
        completion_tokens: usage.output,
        prompt_tokens_details: { cached_tokens: usage.cacheRead ?? 0 },
        ...(reply.reasoningTokens === undefined
          ? {}
          : { completion_tokens_details: { reasoning_tokens: reply.reasoningTokens } }),
      },
    }),
    ...(reply.cut ? [] : ['data: [DONE]\n\n']),
  ]);
}

/** The relay's answer for a provider error (`X-AI-Relay: upstream`) or its own. */
export function errorResponse(
  status: number,
  body: unknown,
  { upstream = true, headers = {} }: { upstream?: boolean; headers?: Record<string, string> } = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...(upstream ? { 'x-ai-relay': 'upstream' } : {}),
      ...headers,
    },
  });
}

/** The model's result; the parts a test does not name are empty. */
export const proposalJson = (
  english: string,
  parts: {
    reasons?: { at: string; why: string }[];
    doubts?: string[];
    comment?: string;
    associations?: { id: string; kind: string; why: string }[];
  } = {},
) => JSON.stringify({ english, reasons: [], doubts: [], comment: '', ...parts });
