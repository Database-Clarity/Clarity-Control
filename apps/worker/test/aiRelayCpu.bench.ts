// CPU of the AI relay (GET /ai/relay/:keyId/models, POST /ai/relay/:keyId/messages|chat) in Node:
// a local proxy for the Workers FREE plan's 10 ms CPU limit, by the managersCpu method. Not part
// of the suite:
//   npx vitest run --config <a config including this file>   (AI_CPU_OUT=<json> optional)
// Upstream time is measured and subtracted (the GitHub fixture, the dev:roles stub provider, and
// the in-process SQLite that stands in for D1, which is network I/O on Workers), so a request's
// remaining wall time is its CPU time. The reply body is read to the end inside the measurement.
// Cold = the first call in a fresh process (installation token, key derivation, grant parse);
// head = the first call after the data branch moved (grant cache miss); warm = the next 20.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { aiAccessPath } from '@clarity/core/aiAccess';
import type { Permissions } from '@clarity/core';
import { aiStub, stubOpenAiBase } from '../../../scripts/dev-roles/ai-stub.mjs';
import { Fixture, makePrivateKey } from './fixture.js';
import worker from '../src/index.js';
import { signToken } from '../src/crypto.js';
import type { SettingsDatabase, SettingsStatement } from '../src/settings.js';

it('measures AI relay CPU', { timeout: 600_000 }, async () => {
  const fixture = new Fixture(await makePrivateKey());
  fixture.env.AI_KEY_SECRET = 'ai-key-secret-for-the-cpu-bench-0123456789';
  // A large team: 200 accounts, 50 of them granted.
  const users: Permissions['users'] = { '1': { login: 'alice', role: 'maintainer' } };
  const grants: Record<string, 'own-key'> = {};
  for (let id = 10; id < 210; id++) {
    users[String(id)] =
      id < 160
        ? { login: `t${id}`, role: 'translator', languages: ['de'] }
        : { login: `e${id}`, role: 'editor' };
    if (id % 4 === 0) grants[String(id)] = 'own-key';
  }
  fixture.moveData({
    'config/permissions.json': { users },
    [aiAccessPath]: { schemaVersion: 1, users: grants },
  });
  const db = new DatabaseSync(':memory:');
  for (const name of ['0001_user_settings.sql', '0005_ai_keys.sql'])
    db.exec(readFileSync(new URL(`../migrations/settings/${name}`, import.meta.url), 'utf8'));
  let upstreamMs = 0;
  const timed = <T>(run: () => T): T => {
    const start = performance.now();
    try {
      return run();
    } finally {
      upstreamMs += performance.now() - start;
    }
  };
  const binding: SettingsDatabase = {
    prepare(sql) {
      let values: (string | number | null)[] = [];
      const statement: SettingsStatement = {
        bind(...bound) {
          values = bound;
          return statement;
        },
        async first<T>() {
          return timed(() => (db.prepare(sql).get(...values) ?? null) as T | null);
        },
        async run() {
          return timed(() => ({
            meta: { changes: Number(db.prepare(sql).run(...values).changes) },
          }));
        },
      };
      return statement;
    },
  };
  fixture.env.SETTINGS_DB = binding;
  const github = fixture.fetch.bind(fixture);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const start = performance.now();
    try {
      const request = new Request(input, { ...init, ...(init?.body ? { duplex: 'half' } : {}) });
      const stubbed = await aiStub(request);
      if (stubbed) {
        // The stub's reply, already in memory, as the provider's stream would arrive.
        const bytes = new Uint8Array(await stubbed.arrayBuffer());
        return new Response(bytes, { status: stubbed.status, headers: stubbed.headers });
      }
      return await github(input, init);
    } finally {
      upstreamMs += performance.now() - start;
    }
  });
  const token = await signToken(
    { id: 12, login: 't12', purpose: 'session', exp: Math.floor(Date.now() / 1000) + 3600 },
    fixture.env.SESSION_SECRET,
  );
  let relay = worker;
  async function call(path: string, body?: string) {
    const response = await relay.fetch(
      new Request(`https://api.example${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: fixture.env.SITE_ORIGIN,
          Accept: body === undefined ? 'application/json' : 'text/event-stream',
          ...(body === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': String(body.length) }),
        },
        ...(body === undefined ? {} : { body }),
      }),
      fixture.env,
      { waitUntil: () => undefined },
    );
    await response.arrayBuffer();
    return response.status;
  }
  async function measure(path: string, body?: string) {
    upstreamMs = 0;
    const start = performance.now();
    const status = await call(path, body);
    const ms = performance.now() - start - upstreamMs;
    expect(status).toBe(200);
    return ms;
  }
  async function addKey(value: object) {
    const response = await worker.fetch(
      new Request('https://api.example/ai/keys', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, Origin: fixture.env.SITE_ORIGIN },
        body: JSON.stringify({ ...value, spendLimit: true }),
      }),
      fixture.env,
      { waitUntil: () => undefined },
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as { key: { id: string } }).key.id;
  }
  // A ~60 KB request body: the largest context pack the spec expects.
  const pack = JSON.stringify({
    model: 'claude-stub-5',
    stream: true,
    max_tokens: 16000,
    system: [{ type: 'text', text: 'x'.repeat(60_000) }],
    messages: [{ role: 'user', content: 'Draft.' }],
  });
  const cases: [string, () => Promise<string>, string | undefined][] = [];
  const results: Record<string, unknown> = {
    note: 'Node CPU proxy; GitHub, provider stub, and SQLite time subtracted; reply read to the end',
    team: Object.keys(users).length,
    grants: Object.keys(grants).length,
    packBytes: pack.length,
  };
  const anthropic = await addKey({
    kind: 'anthropic',
    label: 'A',
    key: 'sk-ant-bench-0000',
    defaultModel: '',
  });
  // A cold isolate: fresh Worker modules (no installation token, derived keys, session key, or
  // grant cache), the stored key row kept in D1.
  vi.resetModules();
  relay = (await import('../src/index.js')).default;
  results.coldFirstCall = await measure(`/ai/relay/${anthropic}/messages`, pack);
  // The same cold start for GET /settings (session, installation token, permissions read, one D1
  // row, AES-GCM): the existing route the spec compares the relay's fixed work with.
  vi.resetModules();
  relay = (await import('../src/index.js')).default;
  results.coldSettings = await measure('/settings');
  const openai = await addKey({
    kind: 'openai',
    label: 'O',
    baseUrl: stubOpenAiBase,
    key: 'sk-bench-1111',
    defaultModel: '',
  });
  cases.push(
    ['messages', async () => `/ai/relay/${anthropic}/messages`, pack],
    ['chat', async () => `/ai/relay/${openai}/chat`, pack],
    ['models', async () => `/ai/relay/${anthropic}/models`, undefined],
  );
  for (const [name, path, body] of cases) {
    fixture.moveData({ 'tooltips/9.json': { name } });
    const head = await measure(await path(), body);
    const warm: number[] = [];
    for (let i = 0; i < 20; i++) warm.push(await measure(await path(), body));
    warm.sort((a, b) => a - b);
    const pick = (q: number) => warm[Math.min(warm.length - 1, Math.ceil(q * warm.length) - 1)]!;
    results[name] = {
      headMoved: +head.toFixed(2),
      warmP50: +pick(0.5).toFixed(2),
      warmP90: +pick(0.9).toFixed(2),
      warmMax: +warm.at(-1)!.toFixed(2),
    };
  }
  results.coldFirstCall = +(results.coldFirstCall as number).toFixed(2);
  results.coldSettings = +(results.coldSettings as number).toFixed(2);
  console.log(JSON.stringify(results, null, 2));
  if (process.env.AI_CPU_OUT)
    writeFileSync(process.env.AI_CPU_OUT, JSON.stringify(results, null, 2));
});
