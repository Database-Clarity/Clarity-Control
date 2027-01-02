import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeArgs, cleanEnv, createHelper } from './helper.mjs';

/**
 * The helper with a stand-in for Claude Code: a script that notes how it was started, and answers
 * with the lines in `plan.json`. No test reaches the real tool.
 */
const folder = mkdtempSync(join(tmpdir(), 'local-ai-test-'));
const file = (name) => join(folder, name);
const fake = `
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
const plan = JSON.parse(readFileSync(${JSON.stringify(file('plan.json'))}, 'utf8'));
const args = process.argv.slice(2);
if (args[0] === 'auth') console.log(JSON.stringify(plan.auth));
else {
  let input = '';
  for await (const part of process.stdin) input += part;
  appendFileSync(${JSON.stringify(file('starts.txt'))}, JSON.stringify({ args, input, files: readdirSync('.'), env: Object.keys(process.env) }) + '\\n');
  while (plan.gate && !existsSync(plan.gate)) await new Promise((next) => setTimeout(next, 20));
  for (const line of plan.lines) console.log(JSON.stringify(line));
  if (plan.hang) setInterval(() => {}, 1000);
}`;
const auth = {
  loggedIn: true,
  authMethod: 'claude.ai',
  apiProvider: 'firstParty',
  subscriptionType: 'max',
  email: 'person@example.com',
};
const init = { type: 'system', subtype: 'init', tools: [], mcp_servers: [], apiKeySource: 'none' };
const text = (value) => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text: value } },
});
const end = (stop_reason = 'end_turn') => ({
  type: 'stream_event',
  event: {
    type: 'message_delta',
    delta: { stop_reason },
    usage: { input_tokens: 2, cache_read_input_tokens: 30, output_tokens: 7 },
  },
});
const limits = (info = {}) => ({
  type: 'rate_limit_event',
  rate_limit_info: { status: 'allowed', overageEnabled: false, isUsingOverage: false, ...info },
});
const done = { type: 'result', is_error: false };

const origin = 'https://control.d2clarity.com';
const code = 'the-right-pairing-code';
const listenPort = 47899;
const plan = (lines, more = {}) =>
  writeFileSync(file('plan.json'), JSON.stringify({ auth, lines, ...more }));
const starts = () =>
  readFileSync(file('starts.txt'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

let server;
beforeAll(() => writeFileSync(file('fake.mjs'), fake));
beforeEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  writeFileSync(file('starts.txt'), '');
  plan([init, text('{"english":'), text('"Hi"}'), end(), limits(), done]);
  server = createHelper({ code, listenPort, command: [process.execPath, file('fake.mjs')] });
  await new Promise((resolve) => server.listen(listenPort, '127.0.0.1', resolve));
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(folder, { recursive: true, force: true });
});

const good = { origin, host: `127.0.0.1:${listenPort}`, authorization: `Bearer ${code}` };
const draft = {
  model: 'haiku',
  reasoning_effort: 'low',
  messages: [
    { role: 'system', content: 'The rules' },
    { role: 'user', content: 'The entry' },
  ],
};
/** One raw request; `hungUp` when the helper closed the line without an answer. */
const call = (path, { method = 'GET', headers = good, body } = {}) =>
  new Promise((resolve) => {
    const req = request({
      host: '127.0.0.1',
      port: listenPort,
      path,
      method,
      headers,
      agent: false,
    });
    req.on('response', (res) => {
      let data = '';
      res.on('data', (part) => (data += part));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data }));
    });
    req.on('error', () => resolve({ hungUp: true }));
    req.end(body);
  });
const chat = (body = draft) =>
  call('/v1/chat/completions', { method: 'POST', body: JSON.stringify(body) });

afterEach(() => vi.restoreAllMocks());

describe('who gets an answer', () => {
  it.each([
    ['another origin', { ...good, origin: 'https://evil.example' }],
    ['a look-alike origin', { ...good, origin: `${origin}.evil.example` }],
    ['no origin', { host: good.host, authorization: good.authorization }],
    ['the dev origin without --dev', { ...good, origin: 'http://127.0.0.1:5187' }],
    ['an Expect header from elsewhere', { ...good, origin: 'null', expect: '100-continue' }],
    ['another host', { ...good, host: `evil.example:${listenPort}` }],
    ['localhost by name', { ...good, host: `localhost:${listenPort}` }],
  ])('hangs up on %s', async (_name, headers) => {
    for (const method of ['GET', 'OPTIONS'])
      expect(await call('/v1/models', { method, headers })).toEqual({ hungUp: true });
  });

  it('refuses a wrong code, and lets only our editor read that', async () => {
    const reply = await call('/v1/models', { headers: { ...good, authorization: 'Bearer wrong' } });
    expect(reply.status).toBe(401);
    expect(reply.headers['access-control-allow-origin']).toBe(origin);
  });

  it('lists the models and their levels', async () => {
    const { data } = JSON.parse((await call('/v1/models')).data);
    expect(data.map((model) => model.id)).toEqual(['opus', 'sonnet', 'haiku']);
    expect(data[0].reasoning.supported_efforts).toContain('xhigh');
  });
});

describe('one draft', () => {
  it('streams the answer with its tokens, and starts the tool with fixed arguments', async () => {
    const { status, data } = await chat();
    expect(status).toBe(200);
    expect(data).toContain('"content":"\\"Hi\\"}"');
    expect(data).toContain('"finish_reason":"stop"');
    expect(data).toContain('"prompt_tokens":32,"completion_tokens":7');
    expect(data.endsWith('data: [DONE]\n\n')).toBe(true);
    const [check, real] = starts();
    expect(check.input).toContain('OK?');
    expect(real.args).toEqual(claudeArgs('haiku', 'low'));
    expect(real.args[real.args.indexOf('--tools') + 1]).toBe('');
    expect(real.input).toContain('The rules');
    expect(real.files).toEqual([]);
    // The check for extra usage runs once.
    await chat();
    expect(starts()).toHaveLength(3);
  });

  it.each([
    ['an unknown model', { ...draft, model: 'opus --tools Bash' }, 400],
    ['a model that is not text', { ...draft, model: ['haiku'] }, 400],
    ['a model name every object has', { ...draft, model: 'constructor' }, 400],
    ['an unknown effort', { ...draft, reasoning_effort: '--mcp-config' }, 400],
    ['messages that are not text', { ...draft, messages: [{ role: 'user', content: {} }] }, 400],
    ['a huge body', { ...draft, extra: 'x'.repeat(2_100_000) }, 413],
  ])('refuses %s before it starts anything', async (_name, body, status) => {
    const reply = await chat(body);
    expect(reply.hungUp || reply.status === status).toBe(true);
    expect(starts()).toEqual([]);
  });

  it.each([
    ['an API key', { authMethod: 'api_key' }],
    ['another provider', { apiProvider: 'bedrock' }],
    ['no login', { loggedIn: false }],
    ['no plan', { subscriptionType: null }],
  ])('does not run with %s', async (_name, change) => {
    plan([init, end(), limits(), done], { auth: { ...auth, ...change } });
    const reply = await chat();
    expect(reply.status).toBe(503);
    expect(reply.data).toContain('not signed in with a subscription');
    expect(starts()).toEqual([]);
  });

  it.each([
    ['extra usage is on', [init, end(), limits({ overageEnabled: true }), done], 'Extra usage'],
    ['the tool says nothing about it', [init, end(), done], 'did not say'],
    ['the tool starts with tools', [{ ...init, tools: ['Bash'] }, end(), limits()], 'with tools'],
    ['the tool does not say how it started', [text('Hi'), end(), limits()], 'how it started'],
    ['the tool found an API key', [{ ...init, apiKeySource: 'env' }, end()], 'API key'],
  ])('stops when %s', async (_name, lines, message) => {
    plan(lines);
    const reply = await chat();
    expect(reply.status).toBe(503);
    expect(reply.data).toContain(message);
    expect(starts()).toHaveLength(1);
  });

  it('says when the plan has reached its limit', async () => {
    await chat();
    const over = limits({ status: 'rejected', resetsAt: 1_799_053_200 });
    plan([init, over, { type: 'result', is_error: true, result: 'limit' }]);
    expect((await chat()).data).toContain('The limit of your Claude plan is reached. It resets on');
  });

  it('asks again after 5 minutes, so that extra usage turned on later costs nothing', async () => {
    await chat();
    plan([init, text('Hi'), end(), limits({ overageEnabled: true }), done]);
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
    expect((await chat()).data).toContain('Extra usage');
    expect(starts()).toHaveLength(3);
    expect(starts()[2].input).toContain('OK?');
  });

  it('sends only the tiny question again after it has heard that extra usage is on', async () => {
    await chat();
    plan([init, text('Hi'), end(), limits({ overageEnabled: true }), done]);
    await chat();
    expect((await chat()).data).toContain('Extra usage');
    expect(starts().map(({ input }) => input.includes('OK?'))).toEqual([true, false, false, true]);
  });

  it.each([
    ['a draft', true],
    ['the tiny question', false],
  ])('keeps the warning of %s when another draft ends well', async (name, primed) => {
    const gate = file(`${name}.gate`);
    const well = [init, text('Hi'), end(), limits(), done];
    const warned = [init, text('Hi'), end(), limits({ overageEnabled: true }), done];
    if (primed) await chat();
    const count = starts().length;
    // The first waits at the gate. The second runs completely in the meantime.
    plan(primed ? well : warned, { gate });
    const first = chat();
    await expect.poll(() => starts().length).toBe(count + 1);
    plan(primed ? warned : well);
    const second = await chat();
    writeFileSync(gate, '');
    expect([await first, second].filter((r) => r.data.includes('Extra usage'))).toHaveLength(1);
    plan(well);
    await chat();
    const tiny = starts().map(({ input }) => input.includes('OK?'));
    expect(tiny).toEqual(
      primed ? [true, false, false, false, true, false] : [true, true, false, true, false],
    );
  });

  it('takes the input tokens from the start, and leaves unknown thinking out', async () => {
    const usage = { input_tokens: 5, cache_read_input_tokens: 6, cache_creation_input_tokens: 7 };
    const first = { type: 'stream_event', event: { type: 'message_start', message: { usage } } };
    const last = end();
    last.event.usage = { output_tokens: 9 };
    plan([init, first, text('a\u2028b'), last, limits(), done]);
    const { data } = await chat();
    expect(data).toContain('"prompt_tokens":18,"completion_tokens":9');
    expect(data).toContain('a\u2028b');
    expect(data).not.toContain('reasoning_tokens');
  });

  it.each([
    ['plainly', ['Write to Person@', 'example.com']],
    ['with JSON escapes', ['Write to person\\u0040example', '\\u002Ecom']],
    [
      'in a folder that looks like an escape',
      [JSON.stringify('C:\\Users\\u1234\\x')],
      'C:\\Users\\u1234',
    ],
  ])(
    'drops a draft with private details, written %s',
    async (_name, pieces, email = auth.email) => {
      plan([init, ...pieces.map(text), end(), limits(), done], { auth: { ...auth, email } });
      const { data } = await chat();
      expect(data).toContain('private details');
      expect(data).not.toContain('[DONE]');
    },
  );

  it('ends the tool when the editor leaves, and takes two drafts at a time', async () => {
    await chat();
    plan([init, text('Hi')], { hang: true });
    const open = [0, 1].map(
      () =>
        new Promise((resolve) => {
          const options = { host: '127.0.0.1', port: listenPort, method: 'POST', headers: good };
          const req = request({ ...options, path: '/v1/chat/completions', agent: false });
          req.on('error', () => {});
          req.on('response', (res) => res.once('data', () => resolve(req)).on('error', () => {}));
          req.end(JSON.stringify(draft));
        }),
    );
    const requests = await Promise.all(open);
    expect((await chat()).status).toBe(429);
    requests.forEach((req) => req.destroy());
    plan([init, text('Hi'), end(), limits(), done]);
    await expect.poll(async () => (await chat()).status, { timeout: 10_000 }).toBe(200);
  });
});

it('passes no key or switch of the tool on', () => {
  const env = cleanEnv({
    PATH: 'p',
    ANTHROPIC_API_KEY: 'k',
    ANTHROPIC_AUTH_TOKEN: 't',
    ANTHROPIC_BASE_URL: 'u',
    CLAUDE_CODE_USE_BEDROCK: '1',
    NODE_OPTIONS: '--require x',
  });
  expect(Object.keys(env).filter((name) => /ANTHROPIC|BEDROCK|NODE_OPTIONS/.test(name))).toEqual(
    [],
  );
  expect(env.PATH).toBe('p');
});
