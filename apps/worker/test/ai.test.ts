import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiAccessPath, anthropicVersion } from '@clarity/core/aiAccess';
import { blobOid, config, Fixture, makePrivateKey, sha } from './fixture.js';
import worker from '../src/index.js';
import { signToken } from '../src/crypto.js';
import { aiAccountId, decryptKey, normaliseBaseUrl } from '../src/ai.js';
import type { SettingsDatabase, SettingsStatement } from '../src/settings.js';

const secret = 'ai-key-secret-0123456789abcdef-0123456789';
const providerKey = 'sk-ant-TESTKEY-not-real-1234';
const openaiKey = 'sk-or-TESTKEY-not-real-5678';
const invalid = '__INVALID_JSON__';
let privateKey: string;
let fixture: Fixture;
let db: DatabaseSync;
let failDb = false;
let run = 0;
const migrations = ['0001_user_settings.sql', '0005_ai_keys.sql'].map((name) =>
  readFileSync(new URL(`../migrations/settings/${name}`, import.meta.url), 'utf8'),
);
const binding: SettingsDatabase = {
  prepare(sql) {
    if (failDb) throw new Error('D1 down');
    let values: (string | number | null)[] = [];
    const statement: SettingsStatement = {
      bind(...bound) {
        values = bound;
        return statement;
      },
      async first<T>() {
        return (db.prepare(sql).get(...values) ?? null) as T | null;
      },
      async run() {
        return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } };
      },
    };
    return statement;
  },
};

interface Upstream {
  url: string;
  method: string;
  headers: Headers;
  body: string;
  signal?: AbortSignal | null;
}
let upstream: Upstream[];
let reply: () => Response;
let logged: string[];

beforeAll(async () => {
  privateKey = await makePrivateKey();
});
beforeEach(() => {
  fixture = new Fixture(privateKey);
  // Heads are content addresses: the relay caches per head, so no two tests reuse one.
  fixture.sequence = 1000 * ++run;
  fixture.env.AI_KEY_SECRET = secret;
  db = new DatabaseSync(':memory:');
  for (const sql of migrations) db.exec(sql);
  fixture.env.SETTINGS_DB = binding;
  failDb = false;
  upstream = [];
  reply = () =>
    new Response('{"ok":true}', { headers: { 'content-type': 'application/json; charset=utf-8' } });
  const github = fixture.fetch.bind(fixture);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        url.hostname === 'api.anthropic.com' ||
        url.hostname === 'opencode.ai' ||
        url.hostname.endsWith('example.com')
      ) {
        upstream.push({
          url: url.href,
          method: init?.method ?? 'GET',
          headers: new Headers(init?.headers),
          body: init?.body ? await new Response(init.body).text() : '',
          signal: init?.signal,
        });
        if (init?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
        return reply();
      }
      // A grant file stored as the marker reads as text that is not JSON.
      const response = await github(input, init);
      const text = await response.text();
      const quoted = JSON.stringify(JSON.stringify(invalid));
      const based = Buffer.from(JSON.stringify(invalid)).toString('base64');
      return new Response(
        text
          .replaceAll(quoted, '"{not json"')
          .replaceAll(based, Buffer.from('{not json').toString('base64')),
        { status: response.status, headers: response.headers },
      );
    }),
  );
  logged = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(
        args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' '),
      );
    });
});
afterEach(() => {
  // No key and no request body ever reaches console output.
  expect(logged.join('\n')).not.toMatch(/TESTKEY|secret-prompt/);
  db.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function call(
  path: string,
  {
    method = 'GET',
    body,
    id = 1,
    headers = {},
    signal,
    length = true,
  }: {
    method?: string;
    body?: unknown;
    id?: number;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    length?: boolean;
  } = {},
) {
  const token = await signToken(
    {
      id,
      login: config.users[String(id)]?.login ?? 'unknown',
      purpose: 'session',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    fixture.env.SESSION_SECRET,
  );
  const text =
    body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
  return worker.fetch(
    new Request(`https://api.example${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: fixture.env.SITE_ORIGIN,
        ...(text !== undefined && length
          ? { 'Content-Length': String(Buffer.byteLength(text)) }
          : {}),
        ...headers,
      },
      ...(text === undefined ? {} : { body: text }),
      ...(signal ? { signal } : {}),
    }),
    fixture.env,
    { waitUntil: (promise) => fixture.pending.push(promise) },
  );
}

const anthropic = {
  kind: 'anthropic',
  label: 'Mine',
  key: providerKey,
  defaultModel: 'claude-sonnet-5-5',
  spendLimit: true,
};
const openai = {
  kind: 'openai',
  label: 'Router',
  baseUrl: 'https://ai.example.com/api/v1',
  key: openaiKey,
  defaultModel: '',
  spendLimit: true,
};
const openCodeGo = { ...openai, label: 'Go', baseUrl: 'https://opencode.ai/inference/go/v1' };
async function addKey(value: object = anthropic, id = 1): Promise<string> {
  const response = await call('/ai/keys', { method: 'POST', body: value, id });
  expect(response.status).toBe(200);
  return ((await response.json()) as { key: { id: string } }).key.id;
}
const grant = (users: Record<string, string>) =>
  fixture.moveData({ [aiAccessPath]: { schemaVersion: 1, users } });

describe('AI grants', () => {
  it('lets maintainers in without a grant file and refuses everyone else', async () => {
    expect((await call('/ai/keys')).status).toBe(200);
    for (const id of [2, 3, 4, 5]) expect((await call('/ai/keys', { id })).status).toBe(403);
    expect((await call('/ai/relay/' + 'a'.repeat(32) + '/models', { id: 2 })).status).toBe(403);
  });

  it('follows the grant file at the current head on every call', async () => {
    grant({ '2': 'own-key' });
    expect((await call('/ai/keys', { id: 2 })).status).toBe(200);
    const key = await addKey(anthropic, 2);
    expect((await call(`/ai/relay/${key}/models`, { id: 2 })).status).toBe(200);
    grant({});
    expect((await call('/ai/keys', { id: 2 })).status).toBe(403);
    expect((await call(`/ai/relay/${key}/models`, { id: 2 })).status).toBe(403);
    expect(upstream).toHaveLength(1);
  });

  it('refuses a granted id that is no longer on the team', async () => {
    grant({ '2': 'own-key', '7': 'own-key' });
    expect((await call('/ai/keys', { id: 7 })).status).toBe(403);
    const users = { ...config.users };
    delete users['2'];
    fixture.moveData({ 'config/permissions.json': { users } });
    expect((await call('/ai/keys', { id: 2 })).status).toBe(403);
  });

  it('reads a missing, invalid, or non-JSON grant file as no grants, never an error', async () => {
    for (const value of [undefined, { schemaVersion: 2, users: {} }, { users: 'x' }, invalid]) {
      fixture.moveData({ [aiAccessPath]: value });
      expect((await call('/ai/keys', { id: 2 })).status).toBe(403);
      expect((await call('/ai/keys')).status).toBe(200);
      for (const id of [1, 2]) {
        const me = await fixture.request('/me', 'GET', undefined, id);
        expect(me.status).toBe(200);
        expect(((await me.json()) as { ai: unknown }).ai).toBe(id === 1 ? 'own-key' : null);
      }
    }
  });

  it('reports the grant on /me', async () => {
    grant({ '3': 'own-key' });
    const ai = async (id: number) =>
      ((await (await fixture.request('/me', 'GET', undefined, id)).json()) as { ai: unknown }).ai;
    expect(await ai(1)).toBe('own-key');
    expect(await ai(2)).toBeNull();
    expect(await ai(3)).toBe('own-key');
    // The grant comes with the permissions read: no extra GitHub call for anyone.
    const reads = async (id: number) => {
      const before = fixture.subrequests;
      await ai(id);
      return fixture.subrequests - before;
    };
    const maintainer = await reads(1);
    expect(await reads(2)).toBe(maintainer);
    expect(await reads(3)).toBe(maintainer);
  });
});

describe('AI keys', () => {
  it('stores keys encrypted and never returns, echoes, or logs the key', async () => {
    const id = await addKey();
    const openId = await addKey(openai);
    const listed = await call('/ai/keys');
    const text = await listed.clone().text();
    expect(text).not.toContain('TESTKEY');
    expect(((await listed.json()) as { keys: unknown[] }).keys).toEqual([
      {
        id,
        kind: 'anthropic',
        label: 'Mine',
        baseUrl: 'https://api.anthropic.com/v1/',
        last4: '1234',
        defaultModel: 'claude-sonnet-5-5',
        defaultEffort: '',
        createdAt: expect.any(String),
      },
      expect.objectContaining({
        id: openId,
        baseUrl: 'https://ai.example.com/api/v1/',
        last4: '5678',
      }),
    ]);
    const rows = db.prepare('SELECT * FROM user_ai_keys').all() as {
      account_id: string;
      id: string;
      iv: string;
      ct: string;
    }[];
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(JSON.stringify(row)).not.toMatch(/TESTKEY|Mine|anthropic/);
    // Bound to account_id:id: another account or another id cannot decrypt the row.
    const row = rows.find((entry) => entry.id === id)!;
    const account = await aiAccountId(secret, 1);
    expect(row.account_id).toBe(account);
    expect((await decryptKey(secret, account, id, row))?.key).toBe(providerKey);
    expect(await decryptKey(secret, await aiAccountId(secret, 2), id, row)).toBeNull();
    expect(await decryptKey(secret, account, openId, row)).toBeNull();
    // A row moved to another account reads as unreadable there, never as that account's key.
    grant({ '2': 'own-key' });
    db.prepare('UPDATE user_ai_keys SET account_id = ? WHERE id = ?').run(
      await aiAccountId(secret, 2),
      id,
    );
    const moved = (await (await call('/ai/keys', { id: 2 })).json()) as { keys: unknown[] };
    expect(moved.keys).toEqual([{ id, unreadable: true }]);
  });

  it('validates every field without echoing values', async () => {
    const bad = [
      { ...anthropic, label: 'two\nlines' },
      { ...anthropic, label: 'x'.repeat(41) },
      { ...anthropic, label: '' },
      { ...anthropic, key: `${providerKey}\r\nX-Evil: 1` },
      { ...anthropic, key: 'k'.repeat(513) },
      { ...anthropic, key: 'sk ant spaced' },
      { ...anthropic, defaultModel: 'm'.repeat(101) },
      { ...anthropic, spendLimit: false },
      { ...anthropic, spendLimit: undefined },
      { ...anthropic, extra: 1 },
      { ...openai, baseUrl: `https://ai.example.com/${'p'.repeat(200)}` },
      { ...openai, baseUrl: undefined },
      { ...anthropic, kind: 'other' },
    ];
    for (const value of bad) {
      const response = await call('/ai/keys', { method: 'POST', body: value });
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain('TESTKEY');
    }
    expect(db.prepare('SELECT count(*) AS n FROM user_ai_keys').get()).toEqual({ n: 0 });
  });

  it('changes only the label, default model, and default effort; the key and host stay bound', async () => {
    const id = await addKey(openai);
    const put = (body: unknown) => call(`/ai/keys/${id}`, { method: 'PUT', body });
    expect(
      (await put({ label: 'New', defaultModel: 'gpt-x', defaultEffort: 'high' })).status,
    ).toBe(200);
    expect(
      (await put({ label: 'New', defaultModel: 'x', baseUrl: 'https://evil.example.com/v1' }))
        .status,
    ).toBe(400);
    expect((await put({ label: 'New', defaultModel: 'x', key: 'sk-other-key-1234' })).status).toBe(
      400,
    );
    expect(
      (await put({ label: 'New', defaultModel: 'x', defaultEffort: 'x'.repeat(21) })).status,
    ).toBe(400);
    // An edit that does not mention the effort keeps the stored one.
    expect((await put({ label: 'New', defaultModel: 'gpt-x' })).status).toBe(200);
    const [key] = ((await (await call('/ai/keys')).json()) as { keys: Record<string, string>[] })
      .keys;
    expect(key).toMatchObject({
      label: 'New',
      defaultModel: 'gpt-x',
      defaultEffort: 'high',
      baseUrl: 'https://ai.example.com/api/v1/',
      last4: '5678',
    });
    expect(
      (
        await call(`/ai/keys/${'b'.repeat(32)}`, {
          method: 'PUT',
          body: { label: 'a', defaultModel: '' },
        })
      ).status,
    ).toBe(404);
    expect((await call('/ai/keys/not-an-id', { method: 'DELETE' })).status).toBe(404);
  });

  it('deletes only the caller own rows', async () => {
    const id = await addKey();
    grant({ '2': 'own-key' });
    expect(await (await call(`/ai/keys/${id}`, { method: 'DELETE', id: 2 })).json()).toEqual({
      deleted: false,
    });
    expect(await (await call(`/ai/keys/${id}`, { method: 'DELETE' })).json()).toEqual({
      deleted: true,
    });
    expect(db.prepare('SELECT count(*) AS n FROM user_ai_keys').get()).toEqual({ n: 0 });
  });

  it('caps an account at 10 keys inside the INSERT, also for parallel requests', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => call('/ai/keys', { method: 'POST', body: anthropic })),
    );
    expect(results.filter((response) => response.status === 200)).toHaveLength(10);
    expect(results.filter((response) => response.status === 400)).toHaveLength(2);
  });

  it('answers 503 without AI_KEY_SECRET and never falls back to SESSION_SECRET', async () => {
    delete fixture.env.AI_KEY_SECRET;
    expect((await call('/ai/keys')).status).toBe(503);
    expect((await call('/ai/keys', { method: 'POST', body: anthropic })).status).toBe(503);
    expect((await call(`/ai/relay/${'a'.repeat(32)}/models`)).status).toBe(503);
    fixture.env.AI_KEY_SECRET = 'too-short';
    expect((await call('/ai/keys')).status).toBe(503);
  });

  it('keeps key rows readable when SESSION_SECRET rotates', async () => {
    const id = await addKey();
    fixture.env.SESSION_SECRET = 'a-rotated-session-secret-0123456789abcdef';
    const { keys } = (await (await call('/ai/keys')).json()) as { keys: { id: string }[] };
    expect(keys.map((key) => key.id)).toEqual([id]);
    expect((await call(`/ai/relay/${id}/models`)).status).toBe(200);
  });
});

describe('host rules', () => {
  const env = () => fixture.env;
  it.each([
    'http://ai.example.com/v1',
    'https://ai.example.com:8443/v1',
    'https://user:pw@ai.example.com/v1',
    'https://ai.example.com/v1?x=1',
    'https://ai.example.com/v1#x',
    'https://ai.example.com/v1/../admin',
    'https://ai.example.com/v1/%2e%2e/admin',
    'https://ai.example.com\\v1',
    'https://127.0.0.1/v1',
    'https://2130706433/v1',
    'https://0x7f.1/v1',
    'https://0177.0.0.1/v1',
    'https://[::1]/v1',
    'https://[::ffff:127.0.0.1]/v1',
    'https://localhost/v1',
    'https://localhost./v1',
    'https://foo.localhost/v1',
    'https://printer.local/v1',
    'https://db.internal/v1',
    'https://intranet/v1',
    'https://ai.example.com./v1',
    'https://api.example/v1',
    'https://editor.example/v1',
    'https://EDITOR.example/v1',
    'https://ai.example.com//v1',
    'not a url',
  ])('refuses %s', (raw) => {
    expect(() => normaliseBaseUrl(raw, env(), 'api.example')).toThrow('Invalid base URL');
  });

  it('refuses every address of this Worker whichever one the request came to', () => {
    const own = {
      ...env(),
      OAUTH_CALLBACK_URLS: 'https://api.own.example/auth/callback',
      API_HOSTS: ' data.own.example, ',
    };
    for (const ownHost of ['api.example', 'api.own.example', 'data.own.example'])
      for (const host of [
        'api.example',
        'api.own.example',
        'API.own.example',
        'data.own.example',
        'a1b2c3d4-api.example',
      ])
        expect(() => normaliseBaseUrl(`https://${host}/v1`, own, ownHost)).toThrow(
          'Invalid base URL',
        );
    expect(normaliseBaseUrl('https://other.own.example/v1', own, 'api.example')).toBe(
      'https://other.own.example/v1/',
    );
  });

  it('keeps the path prefix and ends it with exactly one slash', () => {
    expect(normaliseBaseUrl('https://openrouter.ai/api/v1', env(), 'w')).toBe(
      'https://openrouter.ai/api/v1/',
    );
    expect(normaliseBaseUrl('https://opencode.ai/zen/v1/', env(), 'w')).toBe(
      'https://opencode.ai/zen/v1/',
    );
    expect(normaliseBaseUrl('https://API.OpenAI.com/v1///', env(), 'w')).toBe(
      'https://api.openai.com/v1/',
    );
    expect(normaliseBaseUrl('https://ai.example.com', env(), 'w')).toBe('https://ai.example.com/');
  });

  it('re-checks the stored base URL on every relay call', async () => {
    const id = await addKey(openai);
    fixture.env.SITE_ORIGINS = 'https://ai.example.com';
    expect((await call(`/ai/relay/${id}/models`)).status).toBe(400);
    expect(upstream).toHaveLength(0);
  });
});

describe('relay', () => {
  const sse =
    'event: message_start\ndata: {"type":"message_start"}\n\nevent: message_stop\ndata: {}\n\n';
  const prompt = JSON.stringify({
    model: 'm',
    stream: true,
    messages: [{ role: 'user', content: 'secret-prompt' }],
  });

  it('sends only the allowlisted headers and the body untouched', async () => {
    const id = await addKey();
    const response = await call(`/ai/relay/${id}/messages`, {
      method: 'POST',
      body: prompt,
      headers: {
        Accept: 'text/event-stream',
        Cookie: 'c=1',
        Referer: 'https://editor.example/x',
        'X-Forwarded-For': '1.2.3.4',
        'anthropic-beta': 'something',
      },
    });
    expect(response.status).toBe(200);
    const [sent] = upstream;
    expect(sent!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(sent!.method).toBe('POST');
    expect(sent!.body).toBe(prompt);
    expect([...sent!.headers.keys()].sort()).toEqual([
      'accept',
      'anthropic-version',
      'content-type',
      'user-agent',
      'x-api-key',
    ]);
    expect(sent!.headers.get('user-agent')).toBe('clarity-control/1.0');
    expect(sent!.headers.get('x-api-key')).toBe(providerKey);
    expect(sent!.headers.get('anthropic-version')).toBe(anthropicVersion);
    expect(sent!.headers.get('accept')).toBe('text/event-stream');
    expect(JSON.stringify([...sent!.headers])).not.toMatch(/Bearer|editor\.example/);
    expect(await response.text()).not.toContain('TESTKEY');
  });

  it('joins OpenAI-style ops under the stored path prefix with a bearer key', async () => {
    const id = await addKey(openai);
    expect((await call(`/ai/relay/${id}/chat`, { method: 'POST', body: prompt })).status).toBe(200);
    expect((await call(`/ai/relay/${id}/models`)).status).toBe(200);
    expect(upstream.map((entry) => entry.url)).toEqual([
      'https://ai.example.com/api/v1/chat/completions',
      'https://ai.example.com/api/v1/models',
    ]);
    expect([...upstream[0]!.headers.keys()].sort()).toEqual([
      'authorization',
      'content-type',
      'user-agent',
    ]);
    expect(upstream[0]!.headers.get('authorization')).toBe(`Bearer ${openaiKey}`);
    expect(upstream[1]!.method).toBe('GET');
    expect((await call(`/ai/relay/${id}/messages`, { method: 'POST', body: prompt })).status).toBe(
      400,
    );
    const anthropicId = await addKey();
    expect(
      (await call(`/ai/relay/${anthropicId}/chat`, { method: 'POST', body: prompt })).status,
    ).toBe(400);
    expect((await call(`/ai/relay/${anthropicId}/models`)).status).toBe(200);
    expect(upstream.at(-1)!.url).toBe('https://api.anthropic.com/v1/models?limit=1000');
  });

  it('gives opencode.ai a session id and a fixed user agent, and no session header elsewhere', async () => {
    const id = await addKey(openCodeGo);
    const post = (query: string) =>
      call(`/ai/relay/${id}/chat${query}`, {
        method: 'POST',
        body: prompt,
        headers: { 'X-OpenCode-Session': 'from-the-browser', Cookie: 'c=1' },
      });
    expect((await post('?session=run-1234abcd')).status).toBe(200);
    expect((await post('')).status).toBe(200);
    expect((await post('?session=bad%20value')).status).toBe(200);
    expect((await call(`/ai/relay/${id}/models?session=run-1234abcd`)).status).toBe(200);
    const other = await addKey(openai);
    expect(
      (await call(`/ai/relay/${other}/chat?session=run-1234abcd`, {
        method: 'POST',
        body: prompt,
      })).status,
    ).toBe(200);
    const lookalike = await addKey({
      ...openCodeGo,
      label: 'Lookalike',
      baseUrl: 'https://opencode.ai.evil.example.com/v1',
    });
    expect(
      (await call(`/ai/relay/${lookalike}/chat?session=run-1234abcd`, {
        method: 'POST',
        body: prompt,
      })).status,
    ).toBe(200);
    const [asked, missing, invalid, models, custom, fake] = upstream;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    expect(asked!.url).toBe('https://opencode.ai/inference/go/v1/chat/completions');
    expect(asked!.headers.get('x-opencode-session')).toBe('run-1234abcd');
    expect(asked!.headers.get('user-agent')).toBe('clarity-control/1.0');
    expect(asked!.headers.get('cookie')).toBeNull();
    expect([...asked!.headers.keys()].sort()).toEqual([
      'authorization',
      'content-type',
      'user-agent',
      'x-opencode-session',
    ]);
    // A missing or unusable session value gets a fresh UUID; only POST calls carry it.
    expect(missing!.headers.get('x-opencode-session')).toMatch(uuid);
    expect(invalid!.headers.get('x-opencode-session')).toMatch(uuid);
    expect(models!.method).toBe('GET');
    expect(models!.headers.get('x-opencode-session')).toBeNull();
    expect(custom!.headers.get('x-opencode-session')).toBeNull();
    // A lookalike host is not opencode.ai, so it gets no session header either.
    expect(fake!.url).toBe('https://opencode.ai.evil.example.com/v1/chat/completions');
    expect(fake!.headers.get('x-opencode-session')).toBeNull();
  });

  it('requires Content-Length within 256 KB without reading the body', async () => {
    const id = await addKey();
    const missing = await call(`/ai/relay/${id}/messages`, {
      method: 'POST',
      body: prompt,
      length: false,
    });
    expect(missing.status).toBe(411);
    const big = await call(`/ai/relay/${id}/messages`, {
      method: 'POST',
      body: prompt,
      headers: { 'Content-Length': String(256 * 1024 + 1) },
    });
    expect(big.status).toBe(413);
    expect(upstream).toHaveLength(0);
    // GET models has no body and needs no Content-Length.
    expect((await call(`/ai/relay/${id}/models`)).status).toBe(200);
  });

  it('streams the reply through untouched with only the allowlisted headers', async () => {
    const id = await addKey();
    reply = () =>
      new Response(sse, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'request-id': 'req_1',
          'x-request-id': 'xr_1',
          'retry-after': '3',
          'set-cookie': 'a=1',
          'x-internal': 'y',
          location: 'https://x',
        },
      });
    const response = await call(`/ai/relay/${id}/messages`, { method: 'POST', body: prompt });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(sse);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('request-id')).toBe('req_1');
    expect(response.headers.get('x-request-id')).toBe('xr_1');
    expect(response.headers.get('retry-after')).toBe('3');
    expect(response.headers.get('x-ai-relay')).toBe('upstream');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(response.headers.get('x-internal')).toBeNull();
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('access-control-expose-headers')).toBe(
      'retry-after, request-id, x-request-id, x-ai-relay, Date',
    );
  });

  it('passes provider errors through marked as upstream', async () => {
    const id = await addKey();
    for (const status of [400, 401, 403, 429, 529]) {
      reply = () =>
        new Response('{"type":"error"}', {
          status,
          headers: { 'content-type': 'application/json' },
        });
      const response = await call(`/ai/relay/${id}/messages`, { method: 'POST', body: prompt });
      expect(response.status).toBe(status);
      expect(response.headers.get('x-ai-relay')).toBe('upstream');
    }
  });

  it('turns other content types and redirects into a 502 naming the provider status', async () => {
    const id = await addKey();
    for (const [status, type] of [
      [200, 'text/html'],
      [404, 'text/plain'],
      [302, 'application/json'],
      [200, 'application/javascript'],
    ] as const) {
      reply = () =>
        new Response('<script>x</script>', {
          status,
          headers: { 'content-type': type, location: 'https://x' },
        });
      const response = await call(`/ai/relay/${id}/messages`, { method: 'POST', body: prompt });
      expect(response.status).toBe(502);
      expect(response.headers.get('x-ai-relay')).toBeNull();
      expect(await response.json()).toEqual({
        error: 'The AI provider sent an unexpected reply',
        upstreamStatus: status,
      });
    }
  });

  it('ends the upstream call when the browser cancels', async () => {
    const id = await addKey();
    let cancelled = false;
    reply = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('event: ping\n\n'));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { headers: { 'content-type': 'text/event-stream' } },
      );
    const response = await call(`/ai/relay/${id}/messages`, { method: 'POST', body: prompt });
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect(cancelled).toBe(true);
    // Before the reply starts: the browser's abort reaches the upstream fetch.
    const controller = new AbortController();
    controller.abort();
    const aborted = await call(`/ai/relay/${id}/messages`, {
      method: 'POST',
      body: prompt,
      signal: controller.signal,
    }).catch((error: unknown) => error);
    expect(upstream.at(-1)!.signal?.aborted).toBe(true);
    expect(aborted instanceof Response ? aborted.status : 'aborted').not.toBe(200);
  });

  it('caps calls per hour and per day atomically, and never runs uncapped', async () => {
    const id = await addKey();
    const account = await aiAccountId(secret, 1);
    const hour = Math.floor(Date.now() / 3_600_000);
    const day = Math.floor(Date.now() / 86_400_000);
    const set = (h: number, hc: number, d: number, dc: number) =>
      db
        .prepare('INSERT OR REPLACE INTO ai_usage VALUES (?, ?, ?, ?, ?)')
        .run(account, h, hc, d, dc);
    const status = async () => (await call(`/ai/relay/${id}/models`)).status;
    set(hour, 299, day, 299);
    expect(await status()).toBe(200);
    expect(await status()).toBe(429);
    expect(db.prepare('SELECT hour_count, day_count FROM ai_usage').get()).toEqual({
      hour_count: 300,
      day_count: 300,
    });
    set(hour - 1, 300, day, 1499);
    expect(await status()).toBe(200);
    expect(db.prepare('SELECT hour_count, day_count FROM ai_usage').get()).toEqual({
      hour_count: 1,
      day_count: 1500,
    });
    expect(await status()).toBe(429);
    set(hour - 30, 300, day - 1, 1500);
    expect(await status()).toBe(200);
    set(hour, 0, day, 0);
    const parallel = await Promise.all(Array.from({ length: 5 }, () => status()));
    expect(parallel.every((value) => value === 200)).toBe(true);
    expect(db.prepare('SELECT hour_count FROM ai_usage').get()).toEqual({ hour_count: 5 });
    const before = upstream.length;
    failDb = true;
    expect(await status()).toBe(503);
    expect(upstream).toHaveLength(before);
  });

  it('refuses a key of another account and unknown ids', async () => {
    const id = await addKey();
    grant({ '2': 'own-key' });
    expect((await call(`/ai/relay/${id}/models`, { id: 2 })).status).toBe(404);
    expect((await call('/ai/relay/not-an-id/models')).status).toBe(404);
    expect((await call(`/ai/relay/${id}/other`, { method: 'POST', body: prompt })).status).toBe(
      404,
    );
    expect((await call(`/ai/relay/${id}/models`, { method: 'POST', body: prompt })).status).toBe(
      404,
    );
    expect(upstream).toHaveLength(0);
  });
});

describe('Team save and grants', () => {
  const load = async () =>
    (await (await fixture.request('/permissions')).json()) as {
      revision: string;
      permissions: typeof config;
      ai: { revision: string | null; users: Record<string, string> };
    };
  const save = (value: unknown) => fixture.request('/permissions', 'PUT', value);

  it('writes grants with permissions, checks their revision, and drops people off the team', async () => {
    const first = await load();
    expect(first.ai).toEqual({ revision: null, users: {} });
    const saved = await save({
      revision: first.revision,
      permissions: first.permissions,
      ai: { revision: null, users: { '2': 'own-key', '1': 'own-key', '9': 'own-key' } },
    });
    expect(saved.status).toBe(200);
    const body = (await saved.json()) as { ai: { revision: string; users: object } };
    // Maintainers are never listed; ids not on the team are dropped.
    expect(body.ai.users).toEqual({ '2': 'own-key' });
    expect(fixture.current()[aiAccessPath]).toEqual({
      schemaVersion: 1,
      users: { '2': 'own-key' },
    });
    expect(body.ai.revision).toBe(blobOid(fixture.current()[aiAccessPath]));
    // A save from a tab that loaded the old grant file is refused.
    const second = await load();
    const stale = await save({
      revision: second.revision,
      permissions: second.permissions,
      ai: { revision: null, users: {} },
    });
    expect(stale.status).toBe(409);
    expect(fixture.current()[aiAccessPath]).toEqual({
      schemaVersion: 1,
      users: { '2': 'own-key' },
    });
  });

  it('keeps stored grants for an older client but drops removed people and their keys', async () => {
    grant({ '2': 'own-key', '3': 'own-key' });
    await addKey(anthropic, 2);
    await addKey(anthropic, 3);
    const loaded = await load();
    const users = { ...loaded.permissions.users };
    delete users['3'];
    const saved = await save({
      revision: loaded.revision,
      permissions: { ...loaded.permissions, users },
    });
    expect(saved.status).toBe(200);
    expect(fixture.current()[aiAccessPath]).toEqual({
      schemaVersion: 1,
      users: { '2': 'own-key' },
    });
    const accounts = (
      db.prepare('SELECT account_id FROM user_ai_keys').all() as { account_id: string }[]
    ).map((row) => row.account_id);
    expect(accounts).toEqual([await aiAccountId(secret, 2)]);
  });

  it('deletes key rows of an untick and of a maintainer moved to another role', async () => {
    fixture.moveData({
      'config/permissions.json': {
        users: { ...config.users, '6': { login: 'erin', role: 'maintainer' } },
      },
    });
    grant({ '2': 'own-key' });
    await addKey(anthropic, 2);
    await addKey(anthropic, 6);
    await addKey(anthropic, 1);
    const loaded = await load();
    const saved = await save({
      revision: loaded.revision,
      permissions: {
        ...loaded.permissions,
        users: { ...loaded.permissions.users, '6': { login: 'erin', role: 'editor' } },
      },
      ai: { revision: loaded.ai.revision, users: {} },
    });
    expect(saved.status).toBe(200);
    const accounts = (
      db.prepare('SELECT account_id FROM user_ai_keys').all() as { account_id: string }[]
    ).map((row) => row.account_id);
    expect(accounts).toEqual([await aiAccountId(secret, 1)]);
    expect((await call('/ai/keys', { id: 6 })).status).toBe(403);
  });

  it('a failed key delete never fails the save', async () => {
    grant({ '2': 'own-key' });
    const loaded = await load();
    failDb = true;
    const saved = await save({
      revision: loaded.revision,
      permissions: loaded.permissions,
      ai: { revision: loaded.ai.revision, users: {} },
    });
    expect(saved.status).toBe(200);
  });

  it('writes no grant file when nothing about grants changed', async () => {
    const loaded = await load();
    expect(
      (await save({ revision: loaded.revision, permissions: loaded.permissions, ai: loaded.ai }))
        .status,
    ).toBe(200);
    expect(aiAccessPath in fixture.current()).toBe(false);
  });

  it('the manager route removes the grant with the account in the same commit', async () => {
    fixture.moveData({
      'config/permissions.json': {
        users: {
          ...config.users,
          '4': { login: 'dan', role: 'translator', languages: ['de'], manages: ['de'] },
          '8': { login: 'frank', role: 'translator', languages: ['de'] },
        },
      },
    });
    grant({ '8': 'own-key', '2': 'own-key' });
    const head = fixture.dataHead;
    const removed = await fixture.request('/translators/de/8', 'DELETE', undefined, 4);
    expect(removed.status).toBe(200);
    expect(fixture.commitParents.get(fixture.dataHead)).toEqual([head]);
    expect(fixture.current()[aiAccessPath]).toEqual({
      schemaVersion: 1,
      users: { '2': 'own-key' },
    });
    expect(sha(1)).not.toBe(fixture.dataHead);
  });
});
