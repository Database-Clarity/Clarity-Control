/**
 * Lets the editor's AI drafting use the Claude Code on this PC, with its subscription. It answers
 * the two OpenAI-style requests the editor already knows: the model list, and one streamed chat
 * call. README.md says how to start it, and what protects it.
 */
import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const port = 47811;
const editorOrigin = 'https://control.d2clarity.com';
const maxBody = 2_000_000;
const maxCalls = 2;
const maxMinutes = 10;
const freeFor = 5 * 60_000;

/** Claude Code's own names for the newest model of each kind, so this list never gets old. */
const models = { opus: 'Claude Opus', sonnet: 'Claude Sonnet', haiku: 'Claude Haiku' };
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The only variables Claude Code gets. Everything else stays out, above all ANTHROPIC_API_KEY and
 * the other ways to a paid account.
 */
const passedOn = ['PATH', 'SystemRoot', 'USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH'];
passedOn.push('APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP');
export function cleanEnv(from = process.env) {
  const env = Object.fromEntries(
    passedOn.filter((name) => from[name]).map((name) => [name, from[name]]),
  );
  return {
    ...env,
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_FAST_MODE: '1', // Fast mode is billed on top of the plan.
    CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1',
  };
}

/** No tools, MCP servers, settings, hooks, plugins, or saved session. Both values are from our lists. */
export const claudeArgs = (model, effort) => [
  ...['-p', '--model', model, '--effort', effort],
  ...['--tools', '', '--strict-mcp-config', '--setting-sources', '', '--safe-mode'],
  ...['--disable-slash-commands', '--no-session-persistence'],
  ...['--input-format', 'stream-json', '--output-format', 'stream-json'],
  ...['--verbose', '--include-partial-messages'],
];

/** A problem the person reads in the editor. */
class Problem extends Error {
  constructor(message, status = 503) {
    super(message);
    this.status = status;
  }
}

/** Starts the tool without a shell in a new empty folder; calls `onLine` for each line it prints. */
async function start(command, args, input, signal, onLine) {
  const folder = mkdtempSync(join(tmpdir(), 'clarity-ai-'));
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(command[0], [...command.slice(1), ...args], {
        cwd: folder,
        env: cleanEnv(),
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
        signal,
      });
      child.on('error', (error) => {
        if (error.code === 'ENOENT') reject(new Problem('Claude Code was not found on this PC.'));
        else if (!child.pid) reject(error);
      });
      child.on('close', resolve);
      child.stdin.on('error', () => {}); // It ended before it read everything.
      child.stdin.end(input);
      // Not readline: that also splits at U+2028, which a reply may contain.
      let rest = '';
      child.stdout.setEncoding('utf8').on('data', (part) => {
        const lines = (rest + part).split('\n');
        rest = lines.pop();
        lines.forEach(onLine);
      });
      child.stdout.on('end', () => rest && onLine(rest));
    });
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** Refuses anything but a subscription; returns the account's email, which no reply may contain. */
async function checkSignIn(command, signal) {
  let text = '';
  await start(command, ['auth', 'status'], '', signal, (line) => (text += line));
  let status = {};
  try {
    status = JSON.parse(text);
  } catch {
    // Not signed in, as far as we can tell.
  }
  const subscription =
    status.loggedIn === true &&
    status.authMethod === 'claude.ai' &&
    status.apiProvider === 'firstParty' &&
    ['pro', 'max', 'team', 'enterprise'].includes(status.subscriptionType);
  if (!subscription)
    throw new Problem('Claude Code on this PC is not signed in with a subscription.');
  return typeof status.email === 'string' ? status.email : '';
}

/** One question to Claude. `onText` gets the answer in pieces; the result has the token counts. */
async function ask(command, { model, effort, system, prompt }, signal, onText, onThinking) {
  const ender = new AbortController();
  const plan = { known: false, resetsAt: 0, rejected: false };
  let started = false;
  let stop = null;
  let usage = {};
  let problem = null;
  const fail = (message) => {
    problem ??= new Problem(message);
    ender.abort();
  };
  const input = [
    {
      type: 'control_request',
      request_id: 'start',
      request: { subtype: 'initialize', systemPrompt: system },
    },
    { type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null },
  ];
  await start(
    command,
    claudeArgs(model, effort),
    input.map((line) => JSON.stringify(line) + '\n').join(''),
    AbortSignal.any([signal, ender.signal]),
    (line) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (ender.signal.aborted) return;
      if (event.type === 'control_response' && event.response?.subtype !== 'success')
        fail('This version of Claude Code does not accept the drafting instructions.');
      else if (event.type === 'system' && event.subtype === 'init') {
        // The tool says itself what it starts with. Anything but "nothing" ends the call.
        if (event.tools?.length !== 0 || event.mcp_servers?.length !== 0)
          fail('Claude Code started with tools, so the draft was stopped.');
        else if (event.apiKeySource !== 'none')
          fail('Claude Code would use an API key, so the draft was stopped.');
        else started = true;
      } else if (event.type === 'rate_limit_event') {
        const info = event.rate_limit_info ?? {};
        plan.known = true;
        plan.rejected = info.status === 'rejected';
        plan.resetsAt = Number(info.resetsAt) || 0;
        const off = info.overageEnabled === false || info.overageStatus === 'rejected';
        if (!off || info.isUsingOverage) fail(extraUsage);
      } else if (event.type === 'stream_event') {
        const { type, delta, message } = event.event ?? {};
        if (!started) fail('Claude Code did not say how it started, so the draft was stopped.');
        else if (type === 'message_start') usage = { ...message?.usage };
        else if (type === 'content_block_delta' && delta?.type === 'text_delta') onText(delta.text);
        else if (type === 'content_block_delta' && delta?.type === 'thinking_delta') onThinking();
        else if (type === 'message_delta' && delta?.stop_reason) {
          stop = delta.stop_reason;
          usage = { ...usage, ...event.event.usage };
          // Claude Code would go on by itself after a cut or refused reply. The editor decides that.
          if (stop !== 'end_turn') ender.abort();
        }
      } else if (event.type === 'result' && event.is_error)
        problem ??= new Problem(
          plan.rejected
            ? `The limit of your Claude plan is reached.${resetText(plan.resetsAt)}`
            : `Claude Code: ${String(event.result || event.subtype).slice(0, 300)}`,
        );
    },
  );
  if (problem) throw problem;
  if (!stop && !signal.aborted) throw new Problem('Claude Code ended without a reply.');
  return { stop, usage, plan };
}
const resetText = (seconds) => {
  const style = { dateStyle: 'medium', timeStyle: 'short' };
  return seconds ? ` It resets on ${new Date(seconds * 1000).toLocaleString('en-GB', style)}.` : '';
};
const extraUsage =
  'Extra usage is on in your Claude account, so a draft could cost money. Turn it off in the usage settings on claude.ai, and try again.';

/** The editor's request as one question, or a Problem. Nothing else in it is read. */
function question(body) {
  const { model, reasoning_effort: effort = 'medium', messages } = body ?? {};
  if (typeof model !== 'string' || !Object.hasOwn(models, model))
    throw new Problem('This model is not on the list.', 400);
  if (!efforts.includes(effort)) throw new Problem('This effort is not on the list.', 400);
  if (!Array.isArray(messages) || !messages.every((item) => typeof item?.content === 'string'))
    throw new Problem('The request has no readable messages.', 400);
  const system = messages.filter((item) => item.role === 'system');
  const rest = messages.filter((item) => item.role !== 'system');
  if (!system.length || !rest.length) throw new Problem('The request is not complete.', 400);
  const prompt =
    rest.length === 1
      ? rest[0].content
      : rest
          .map((item) => `${item.role === 'assistant' ? 'You' : 'The editor'}:\n${item.content}`)
          .join('\n\n');
  return { model, effort, system: system.map((item) => item.content).join('\n\n'), prompt };
}

async function readBody(req) {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > maxBody) throw new Problem('The request is too long.', 413);
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new Problem('The request is not JSON.', 400);
  }
}

export function createHelper({ code, devPort = 0, command = ['claude'], listenPort = port }) {
  const origins = devPort ? [editorOrigin, `http://127.0.0.1:${devPort}`] : [editorOrigin];
  const expected = Buffer.from(`Bearer ${code}`);
  let calls = 0;
  // When Claude last said that extra usage is off. If that is long ago, a tiny question goes ahead
  // of the real one, and `ask` stops everything when extra usage is on.
  let freeAt = 0;
  let failures = 0;
  const tiny = { model: 'haiku', effort: 'low', system: 'Answer OK.', prompt: 'OK?' };

  /** `ask`, which remembers the news about extra usage. A failure counts more than good news. */
  async function askAndNote(asked, signal, onText = () => {}, onThinking = () => {}) {
    const since = Date.now();
    const before = failures;
    try {
      const reply = await ask(command, asked, signal, onText, onThinking);
      if (asked === tiny && !reply.plan.known) throw new Problem(noPlanNews);
      // Another draft can have failed in the meantime: then the next one asks again.
      if (reply.plan.known && failures === before) freeAt = since;
      return reply;
    } catch (error) {
      failures++;
      freeAt = 0;
      throw error;
    }
  }

  const json = (res, status, value) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };

  async function chat(req, res) {
    const asked = question(await readBody(req));
    if (calls >= maxCalls)
      throw new Problem(`This PC already works on ${maxCalls} drafts. Wait for one to end.`, 429);
    calls++;
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(maxMinutes * 60_000)]);
    const send = (value) => res.write(`data: ${JSON.stringify(value)}\n\n`);
    const part = (delta, finish_reason = null) =>
      send({ choices: [{ index: 0, delta, finish_reason }] });
    try {
      const email = await checkSignIn(command, signal);
      if (Date.now() - freeAt > freeFor) await askAndNote(tiny, signal);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.flushHeaders();
      let text = '';
      const { stop, usage } = await askAndNote(
        asked,
        signal,
        (piece) => {
          text += piece;
          part({ content: piece });
        },
        () => part({ reasoning_content: ' ' }),
      );
      if (signal.aborted) throw new Problem(`The draft took longer than ${maxMinutes} minutes.`);
      // Claude Code tells the model the account's email and the folder. Neither belongs in a draft.
      // The reply is JSON, so a letter can also be written as \u0040. Both readings count.
      const read = text.replace(/\\(?:u([0-9a-f]{4})|(.))/gi, (_all, hex, other) =>
        hex ? String.fromCharCode(parseInt(hex, 16)) : other,
      );
      const plain = (value) => value.toLowerCase().replace(/[\\/]+/g, '/');
      const secrets = [email, homedir()].filter(Boolean).map(plain);
      if (secrets.some((item) => plain(text).includes(item) || plain(read).includes(item)))
        throw new Problem('The draft contained private details of this PC, so it was dropped.');
      const cached = usage.cache_read_input_tokens ?? 0;
      const thinking = usage.output_tokens_details?.thinking_tokens;
      const reasons = { end_turn: 'stop', max_tokens: 'length' };
      part(stop === 'refusal' ? { refusal: 'declined' } : {}, reasons[stop] ?? stop);
      send({
        choices: [],
        usage: {
          prompt_tokens:
            (usage.input_tokens ?? 0) + cached + (usage.cache_creation_input_tokens ?? 0),
          completion_tokens: usage.output_tokens ?? 0,
          prompt_tokens_details: { cached_tokens: cached },
          ...(typeof thinking === 'number'
            ? { completion_tokens_details: { reasoning_tokens: thinking } }
            : {}),
        },
      });
      res.end('data: [DONE]\n\n');
    } finally {
      calls--;
    }
  }

  const server = createServer({ requireHostHeader: false }, async (req, res) => {
    const { origin, host, authorization = '' } = req.headers;
    // Not our editor: hang up without a word.
    if (!origins.includes(origin) || host !== `127.0.0.1:${listenPort}`)
      return req.socket.destroy();
    res.setHeader('access-control-allow-origin', origin);
    res.setHeader('vary', 'Origin');
    try {
      // A browser asks first, and cannot send the code with that question.
      if (req.method === 'OPTIONS') {
        res.setHeader('access-control-allow-methods', 'GET, POST');
        res.setHeader('access-control-allow-headers', 'authorization, content-type');
        res.setHeader('access-control-allow-private-network', 'true');
        return res.writeHead(204).end();
      }
      const given = Buffer.from(authorization);
      if (given.length !== expected.length || !timingSafeEqual(given, expected))
        throw new Problem('The pairing code is wrong. Enter it again in Settings.', 401);
      if (req.method === 'GET' && req.url === '/v1/models') {
        const reasoning = { supported_efforts: efforts, default_effort: 'medium' };
        const data = Object.entries(models).map(([id, name]) => ({ id, name, reasoning }));
        return json(res, 200, { data });
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') return await chat(req, res);
      throw new Problem('Not found.', 404);
    } catch (error) {
      const message = error instanceof Problem ? error.message : 'The helper had a problem.';
      if (res.destroyed) return;
      if (res.headersSent) return res.end(`data: ${JSON.stringify({ error: { message } })}\n\n`);
      res.setHeader('connection', 'close');
      json(res, error.status ?? 500, { error: { message } });
    }
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  // Node would answer these itself, before the checks above.
  for (const event of ['checkContinue', 'checkExpectation'])
    server.on(event, (req) => req.socket.destroy());
  server.maxConnections = 20;
  return server;
}
const noPlanNews = 'Claude Code did not say whether extra usage is off, so the draft was stopped.';

/** The pairing code stays the same after a restart. `--new-code` makes another one. */
const codeFile = join(
  process.env.LOCALAPPDATA ?? homedir(),
  'clarity-local-ai',
  'pairing-code.txt',
);
function savedCode() {
  try {
    return readFileSync(codeFile, 'utf8').trim();
  } catch {
    return ''; // The first start.
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const saved = savedCode();
  const keep = saved.length >= 20 && !process.argv.includes('--new-code');
  const code = keep ? saved : randomBytes(18).toString('base64url');
  // `--dev` lets the local editor in too; `--dev=5188` when that runs on another port.
  const dev = process.argv.find((arg) => /^--dev(=\d+)?$/.test(arg));
  const devPort = dev ? Number(dev.split('=')[1] ?? 5187) : 0;
  createHelper({ code, devPort })
    .on('error', (error) => {
      const taken = error.code === 'EADDRINUSE';
      console.error(taken ? 'The helper is already running.' : error.message);
      if (taken) console.log(`Pairing code: ${saved}\nStop the helper first to get a new code.`);
      process.exitCode = 1;
    })
    .listen(port, '127.0.0.1', () => {
      mkdirSync(dirname(codeFile), { recursive: true });
      writeFileSync(codeFile, code, { mode: 0o600 });
      console.log(`The helper is ready. Keep this window open.\nPairing code: ${code}`);
    });
}
