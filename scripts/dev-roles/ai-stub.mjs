/**
 * Stub AI providers for the dev-roles sandbox (AI spec N23): the Worker's relay reaches these
 * instead of the network, so AI flows run with no real key. Anthropic rows always call
 * api.anthropic.com; the OpenAI-style stub sits at a fixed public-looking host with a path
 * prefix, which the relay's host rules accept. A key containing "reject" answers 401, so the
 * error states can be exercised too.
 */
export const stubOpenAiBase = 'https://ai-stub.example.com/v1';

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

const sse = (events) =>
  new Response(
    events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
    {
      headers: { 'content-type': 'text/event-stream; charset=utf-8', 'request-id': 'req_stub' },
    },
  );
const reply = JSON.stringify({ english: 'Stub reply.', associations: [] });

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
  if (request.method === 'POST') await request.arrayBuffer();
  if (anthropic && request.method === 'GET' && url.pathname === '/v1/models')
    return Response.json(anthropicModels);
  if (anthropic && request.method === 'POST' && url.pathname === '/v1/messages')
    return sse([
      [
        'message_start',
        {
          type: 'message_start',
          message: {
            id: 'msg_stub',
            model: 'claude-stub-5',
            usage: { input_tokens: 10, output_tokens: 0 },
          },
        },
      ],
      [
        'content_block_start',
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      ],
      [
        'content_block_delta',
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: reply } },
      ],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      [
        'message_delta',
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } },
      ],
      ['message_stop', { type: 'message_stop' }],
    ]);
  if (!anthropic && request.method === 'GET' && url.pathname === '/v1/models')
    return Response.json({ object: 'list', data: [{ id: 'stub-chat', object: 'model' }] });
  if (!anthropic && request.method === 'POST' && url.pathname === '/v1/chat/completions')
    return new Response(
      `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'req_stub' } },
    );
  return Response.json(
    { type: 'error', error: { type: 'not_found_error', message: 'Not found' } },
    { status: 404 },
  );
}
