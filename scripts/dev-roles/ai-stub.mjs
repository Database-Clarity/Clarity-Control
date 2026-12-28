/**
 * Stub AI providers for the dev-roles sandbox (AI spec N23): the Worker's relay reaches these
 * instead of the network, so AI flows run with no real key. Anthropic rows always call
 * api.anthropic.com; the OpenAI-style stub sits at a fixed public-looking host with a path
 * prefix, which the relay's host rules accept. A key containing "reject" answers 401, so the
 * error states can be exercised too.
 *
 * `CLARITY_STUB_AI_DELAY_MS` makes a stream arrive like a real one: the response waits that long
 * before its headers, then every event follows one pace apart (thinking deltas first), so the
 * Draft popover's live phases can be seen. `CLARITY_STUB_AI_REPAIR=1` sends invalid markup on the
 * first call of a run and a valid reply to its repair, so the second-call phase can be exercised.
 * `CLARITY_STUB_AI_REPLY=<file>` answers with the recorded result in that JSON file.
 */
import { readFileSync } from 'node:fs';

export const stubOpenAiBase = 'https://ai-stub.example.com/v1';

const pace = Math.max(0, Number(process.env.CLARITY_STUB_AI_DELAY_MS ?? 0) || 0);
const repair = process.env.CLARITY_STUB_AI_REPAIR === '1';
const recorded = process.env.CLARITY_STUB_AI_REPLY;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const anthropicModels = {
  data: [
    {
      type: 'model',
      id: 'claude-stub-5',
      display_name: 'Claude Stub 5',
      created_at: '2026-01-01T00:00:00Z',
      capabilities: {
        thinking: { types: { adaptive: { supported: true } } },
        effort: { supported: true },
      },
    },
    {
      type: 'model',
      id: 'deepseek-stub-flash',
      display_name: 'DeepSeek V4.1 Flash (stub)',
      created_at: '2026-01-01T00:00:00Z',
      capabilities: {
        thinking: { types: { adaptive: { supported: true } } },
        effort: { supported: true },
      },
    },
    {
      type: 'model',
      id: 'claude-stub-old',
      display_name: 'Claude Stub (old)',
      created_at: '2025-01-01T00:00:00Z',
      capabilities: {
        thinking: { types: { adaptive: { supported: false } } },
        effort: { supported: false },
      },
    },
  ],
  has_more: false,
  first_id: 'claude-stub-5',
  last_id: 'claude-stub-old',
};

const chunk = (text, size = 12) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [];
const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const data = (value) => `data: ${JSON.stringify(value)}\n\n`;

/** The reply body for one POST; invalid unless the request already carries a repair. */
function answer(bad = false) {
  if (!bad && recorded) return readFileSync(recorded, 'utf8');
  return JSON.stringify({
    english: bad ? 'import main from 999' : 'Stub reply.',
    reasons: bad ? [] : [{ at: 'Stub reply.', why: 'The stub always writes this.' }],
    doubts: [],
    comment: '',
  });
}

/** A body that arrives event by event when a pace is set, or in one piece. */
async function stream(blocks, headers) {
  if (!pace) return new Response(blocks.join(''), { headers });
  await sleep(pace);
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(controller) {
        try {
          for (const block of blocks) {
            controller.enqueue(encoder.encode(block));
            await sleep(pace);
          }
          controller.close();
        } catch {
          // The reader went away (Cancel): stop quietly.
        }
      },
    }),
    { headers },
  );
}

/** The stub's answer, or undefined when `request` is not for a stub provider. */
export async function aiStub(request) {
  const url = new URL(request.url);
  const anthropic = url.origin === 'https://api.anthropic.com';
  if (!anthropic && !url.href.startsWith(`${stubOpenAiBase}/`)) return undefined;
  const key = anthropic
    ? request.headers.get('x-api-key')
    : request.headers.get('authorization')?.replace(/^Bearer /, '');
  if (!key || key.includes('reject'))
    return Response.json(
      { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } },
      { status: 401 },
    );
  let body = '';
  if (request.method === 'POST') body = await request.text();
  const bad = repair && !body.includes('<previous_attempt>');
  if (anthropic && request.method === 'GET' && url.pathname === '/v1/models')
    return Response.json(anthropicModels);
  if (anthropic && request.method === 'POST' && url.pathname === '/v1/messages') {
    const reply = answer(bad);
    const blocks = [
      event('message_start', {
        type: 'message_start',
        message: {
          id: 'msg_stub',
          model: 'claude-stub-5',
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      }),
      event('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '' },
      }),
      ...chunk('Checking the entry and its associated facts.').map((text) =>
        event('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking: text },
        }),
      ),
      event('content_block_stop', { type: 'content_block_stop', index: 0 }),
      event('content_block_start', {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'text', text: '' },
      }),
      ...chunk(reply).map((text) =>
        event('content_block_delta', {
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'text_delta', text },
        }),
      ),
      event('content_block_stop', { type: 'content_block_stop', index: 1 }),
      event('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 12 },
      }),
      event('message_stop', { type: 'message_stop' }),
    ];
    return stream(blocks, {
      'content-type': 'text/event-stream; charset=utf-8',
      'request-id': 'req_stub',
    });
  }
  if (!anthropic && request.method === 'GET' && url.pathname === '/v1/models')
    return Response.json({ object: 'list', data: [{ id: 'stub-chat', object: 'model' }] });
  if (!anthropic && request.method === 'POST' && url.pathname === '/v1/chat/completions') {
    const reply = answer(bad);
    const blocks = [
      ...chunk('Checking the entry and its associated facts.').map((reasoning_content) =>
        data({ choices: [{ index: 0, delta: { reasoning_content } }] }),
      ),
      ...chunk(reply).map((content) => data({ choices: [{ index: 0, delta: { content } }] })),
      data({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      data({
        choices: [],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 12,
          completion_tokens_details: { reasoning_tokens: 8 },
        },
      }),
      'data: [DONE]\n\n',
    ];
    return stream(blocks, {
      'content-type': 'text/event-stream; charset=utf-8',
      'x-request-id': 'req_stub',
    });
  }
  return Response.json(
    { type: 'error', error: { type: 'not_found_error', message: 'Not found' } },
    { status: 404 },
  );
}
