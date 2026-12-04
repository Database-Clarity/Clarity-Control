import type { ContextPack } from './contextPack';
import type { AnthropicEffort } from '../../services/ai/keys';

/**
 * The two provider adapters (spec 6). The browser builds the whole provider request body; the
 * Worker relay adds the key and the provider headers (anthropic-version: ANTHROPIC_VERSION from
 * @clarity/core, one shared value, N16) and passes both directions through untouched. Each
 * adapter reads its stream into one buffer, never into the editor: a reply is used only once it
 * has ended cleanly.
 */
export type Op = 'messages' | 'chat';

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ModelReply {
  text: string;
  usage: Usage;
  /** The provider's own stop reason (`end_turn`, `stop`, `max_tokens`, `length`, `refusal`, …). */
  stopReason: string | null;
  /** Set when the stream ended with its end event (Anthropic `message_stop`, OpenAI `[DONE]`). */
  ended: boolean;
  refusal?: { category: string | null };
}

/** The proposal the model returns (spec 6; association rows arrive with S4). */
export const resultSchema = {
  type: 'object',
  properties: {
    english: { type: 'string', description: 'The complete tooltip text in Clarity markup.' },
    notes: {
      type: 'string',
      description: 'Short plain-text notes for the editor (source doubts), or an empty string.',
    },
  },
  required: ['english', 'notes'],
  additionalProperties: false,
} as const;

export interface Proposal {
  english: string;
  notes: string;
}

/** Anthropic Messages: stable pack as cached system blocks, the entry as one user message. */
export function anthropicBody(pack: ContextPack, model: string, effort: AnthropicEffort = 'medium') {
  return {
    model,
    max_tokens: 16000,
    stream: true,
    system: [{ type: 'text', text: pack.stable, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: pack.entry }],
    thinking: { type: 'adaptive' },
    output_config: { effort, format: { type: 'json_schema', schema: resultSchema } },
  };
}

/**
 * OpenAI-style chat: the same stable prefix first (automatic prefix caching). `structured` only
 * when the model list says the model takes `response_format` (OpenRouter's
 * `supported_parameters`, N18); otherwise the pack's own JSON instructions carry the shape.
 * No `reasoning_effort` at all when none is chosen ("provider default").
 */
export function chatBody(
  pack: ContextPack,
  model: string,
  structured: boolean,
  effort?: string,
) {
  return {
    model,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: 'system', content: pack.stable },
      { role: 'user', content: pack.entry },
    ],
    ...(effort ? { reasoning_effort: effort } : {}),
    ...(structured
      ? {
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'tooltip_proposal', strict: true, schema: resultSchema },
          },
        }
      : {}),
  };
}

export class StreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StreamError';
  }
}

/** Server-sent events: yields each event's name and parsed JSON data (`[DONE]` as the string). */
async function* events(body: ReadableStream<Uint8Array>) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const parse = function* (block: string) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!data.length) return;
    const raw = data.join('\n');
    if (raw === '[DONE]') yield { event, data: '[DONE]' as const };
    else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new StreamError('The reply was not readable.');
      }
      yield { event, data: parsed as Record<string, unknown> };
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += value.replace(/\r\n?/g, '\n');
    let split: number;
    while ((split = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      yield* parse(block);
    }
    if (done) break;
  }
  if (buffer.trim()) yield* parse(buffer);
}

const count = (value: unknown) => (typeof value === 'number' && value >= 0 ? value : 0);
const providerMessage = (data: Record<string, unknown>) => {
  const error = data.error as { message?: unknown } | undefined;
  return typeof error?.message === 'string' ? error.message : 'The provider reported an error.';
};

export async function readAnthropicStream(body: ReadableStream<Uint8Array>): Promise<ModelReply> {
  const reply: ModelReply = {
    text: '',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    stopReason: null,
    ended: false,
  };
  for await (const { event, data } of events(body)) {
    if (data === '[DONE]') continue;
    const type = (data.type as string | undefined) ?? event;
    if (type === 'error') throw new StreamError(providerMessage(data));
    if (type === 'message_start') {
      const usage = (data.message as { usage?: Record<string, unknown> } | undefined)?.usage ?? {};
      reply.usage.input = count(usage.input_tokens);
      reply.usage.cacheRead = count(usage.cache_read_input_tokens);
      reply.usage.cacheWrite = count(usage.cache_creation_input_tokens);
      reply.usage.output = count(usage.output_tokens);
    } else if (type === 'content_block_delta') {
      const delta = data.delta as { type?: string; text?: unknown } | undefined;
      if (delta?.type === 'text_delta' && typeof delta.text === 'string') reply.text += delta.text;
    } else if (type === 'message_delta') {
      const delta = data.delta as
        { stop_reason?: unknown; stop_details?: { category?: unknown } | null } | undefined;
      if (typeof delta?.stop_reason === 'string') reply.stopReason = delta.stop_reason;
      if (reply.stopReason === 'refusal') {
        const category = delta?.stop_details?.category;
        reply.refusal = { category: typeof category === 'string' ? category : null };
      }
      const usage = (data.usage as Record<string, unknown> | undefined) ?? {};
      if ('output_tokens' in usage) reply.usage.output = count(usage.output_tokens);
      if ('input_tokens' in usage) reply.usage.input = count(usage.input_tokens);
      if ('cache_read_input_tokens' in usage)
        reply.usage.cacheRead = count(usage.cache_read_input_tokens);
      if ('cache_creation_input_tokens' in usage)
        reply.usage.cacheWrite = count(usage.cache_creation_input_tokens);
    } else if (type === 'message_stop') reply.ended = true;
  }
  return reply;
}

export async function readChatStream(body: ReadableStream<Uint8Array>): Promise<ModelReply> {
  const reply: ModelReply = {
    text: '',
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    stopReason: null,
    ended: false,
  };
  for await (const { data } of events(body)) {
    if (data === '[DONE]') {
      reply.ended = true;
      continue;
    }
    if (data.error) throw new StreamError(providerMessage(data));
    const choice = (data.choices as Record<string, unknown>[] | undefined)?.[0];
    const delta = choice?.delta as { content?: unknown; refusal?: unknown } | undefined;
    if (typeof delta?.content === 'string') reply.text += delta.content;
    if (typeof delta?.refusal === 'string' && delta.refusal) reply.refusal = { category: null };
    if (typeof choice?.finish_reason === 'string') reply.stopReason = choice.finish_reason;
    const usage = data.usage as Record<string, unknown> | null | undefined;
    if (usage) {
      const details = usage.prompt_tokens_details as Record<string, unknown> | undefined;
      reply.usage = {
        input: count(usage.prompt_tokens),
        output: count(usage.completion_tokens),
        cacheRead: count(details?.cached_tokens),
        cacheWrite: 0,
      };
    }
  }
  if (reply.refusal) reply.stopReason = 'refusal';
  return reply;
}

/** Whether a reply ended normally (spec 10): anything else is discarded, never repaired. */
export function finished(reply: ModelReply): 'ok' | 'cut' | 'refusal' {
  if (reply.stopReason === 'refusal' || reply.refusal) return 'refusal';
  if (!reply.ended) return 'cut';
  return reply.stopReason === 'end_turn' || reply.stopReason === 'stop' ? 'ok' : 'cut';
}

/** The proposal JSON from a finished reply; null when it is not the agreed shape. */
export function parseProposal(text: string): Proposal | null {
  // Plain-JSON providers sometimes fence the object; nothing else is stripped.
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*\n?/, '')
    .replace(/\n?```$/, '');
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const { english, notes } = value as Record<string, unknown>;
  if (typeof english !== 'string') return null;
  // The editor stores \n: a reply with \r\n would put its hunks past the text.
  return {
    english: english.replace(/\r\n?/g, '\n'),
    notes: typeof notes === 'string' ? notes : '',
  };
}
