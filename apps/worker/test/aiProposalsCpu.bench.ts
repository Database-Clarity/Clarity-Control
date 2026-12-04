// CPU of POST /ai/proposals (S6) in Node: a local proxy for the Workers FREE plan's 10 ms CPU
// limit, by the aiRelayCpu method. Not part of the suite:
//   npx vitest run --config <a config including this file>
// The GitHub and SQLite time are measured and subtracted (network I/O on Workers), so the
// remaining wall time of a request is its CPU time. Cold = the first call in a fresh process
// (installation token, HMAC key derivation, grant parse); warm = the next 20.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import type { Permissions } from '@clarity/core';
import { Fixture, makePrivateKey } from './fixture.js';
import worker from '../src/index.js';
import { signToken } from '../src/crypto.js';
import { ARCHIVE_OWNER_GITHUB_ID } from '../src/ai.js';
import type { SettingsDatabase, SettingsStatement } from '../src/settings.js';

it('measures POST /ai/proposals CPU', { timeout: 600_000 }, async () => {
  const fixture = new Fixture(await makePrivateKey());
  fixture.env.AI_KEY_SECRET = 'ai-key-secret-for-the-cpu-bench-0123456789';
  const users: Permissions['users'] = {
    '1': { login: 'alice', role: 'maintainer' },
    [String(ARCHIVE_OWNER_GITHUB_ID)]: { login: 'StardustD2', role: 'maintainer' },
  };
  fixture.moveData({ 'config/permissions.json': { users } });
  const db = new DatabaseSync(':memory:');
  for (const name of ['0001_user_settings.sql', '0005_ai_keys.sql', '0006_ai_proposals.sql'])
    db.exec(readFileSync(new URL(`../migrations/settings/${name}`, import.meta.url), 'utf8'));
  let upstreamMs = 0;
  const binding: SettingsDatabase = {
    prepare(sql) {
      let values: (string | number | null)[] = [];
      const statement: SettingsStatement = {
        bind(...bound) {
          values = bound;
          return statement;
        },
        async first<T>() {
          const start = performance.now();
          try {
            return (db.prepare(sql).get(...values) ?? null) as T | null;
          } finally {
            upstreamMs += performance.now() - start;
          }
        },
        async run() {
          const start = performance.now();
          try {
            return { meta: { changes: Number(db.prepare(sql).run(...values).changes) } };
          } finally {
            upstreamMs += performance.now() - start;
          }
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
      return await github(input, init);
    } finally {
      upstreamMs += performance.now() - start;
    }
  });
  const token = await signToken(
    {
      id: ARCHIVE_OWNER_GITHUB_ID,
      login: 'StardustD2',
      purpose: 'session',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    fixture.env.SESSION_SECRET,
  );
  const memberToken = await signToken(
    { id: 1, login: 'alice', purpose: 'session', exp: Math.floor(Date.now() / 1000) + 3600 },
    fixture.env.SESSION_SECRET,
  );
  const tooltip = 'Adds a small amount of Super energy on hit.'.repeat(40).slice(0, 2_000);
  const row = JSON.stringify({
    hash: 123,
    model: 'claude-sonnet-5-5',
    guideSha: 'a'.repeat(40),
    proposed: tooltip,
    saved: tooltip,
    changes: [
      {
        old: tooltip.slice(0, 400),
        new: tooltip.slice(0, 420),
        decision: 'kept',
        note: 'Kept the tone.',
      },
      {
        old: tooltip.slice(400, 900),
        new: tooltip.slice(400, 940),
        decision: 'undone',
        note: 'Wrong noun.',
      },
      {
        old: tooltip.slice(900, 1_500),
        new: tooltip.slice(900, 1_540),
        decision: 'kept',
        note: '',
      },
    ],
    note: 'The draft missed the set bonus entirely.',
  });
  let relay = worker;
  async function call() {
    const response = await relay.fetch(
      new Request('https://api.example/ai/proposals', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: fixture.env.SITE_ORIGIN,
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(row)),
        },
        body: row,
      }),
      fixture.env,
      { waitUntil: () => undefined },
    );
    await response.arrayBuffer();
    return response.status;
  }
  async function measure() {
    upstreamMs = 0;
    const start = performance.now();
    const status = await call();
    const ms = performance.now() - start - upstreamMs;
    expect(status).toBe(201);
    return ms;
  }
  async function measureKeys() {
    upstreamMs = 0;
    const start = performance.now();
    const response = await relay.fetch(
      new Request('https://api.example/ai/keys', {
        headers: { Authorization: `Bearer ${token}`, Origin: fixture.env.SITE_ORIGIN },
      }),
      fixture.env,
      { waitUntil: () => undefined },
    );
    await response.arrayBuffer();
    const ms = performance.now() - start - upstreamMs;
    expect(response.status).toBe(200);
    return ms;
  }
  async function measureSettings() {
    upstreamMs = 0;
    const start = performance.now();
    const response = await relay.fetch(
      new Request('https://api.example/settings', {
        headers: { Authorization: `Bearer ${memberToken}`, Origin: fixture.env.SITE_ORIGIN },
      }),
      fixture.env,
      { waitUntil: () => undefined },
    );
    await response.arrayBuffer();
    const ms = performance.now() - start - upstreamMs;
    expect(response.status).toBe(200);
    return ms;
  }
  const results: Record<string, unknown> = {
    note: 'Node CPU proxy; GitHub and SQLite time subtracted; body read to the end',
    bodyBytes: Buffer.byteLength(row),
  };
  // A cold isolate: fresh Worker modules (installation token, key derivation, team cache).
  vi.resetModules();
  relay = (await import('../src/index.js')).default;
  results.coldFirstCall = +(await measure()).toFixed(2);
  // The same cold start for GET /settings: the existing route the spec compares fixed work with.
  vi.resetModules();
  relay = (await import('../src/index.js')).default;
  results.coldSettings = +(await measureSettings()).toFixed(2);
  // Cold GET /ai/keys: the AI account HMAC and team read without this route's body parse.
  vi.resetModules();
  relay = (await import('../src/index.js')).default;
  results.coldKeys = +(await measureKeys()).toFixed(2);
  const head = await measure();
  const warm: number[] = [];
  for (let index = 0; index < 20; index++) warm.push(await measure());
  warm.sort((a, b) => a - b);
  const pick = (q: number) => warm[Math.min(warm.length - 1, Math.ceil(q * warm.length) - 1)]!;
  results.headMoved = +head.toFixed(2);
  results.warmP50 = +pick(0.5).toFixed(2);
  results.warmP90 = +pick(0.9).toFixed(2);
  results.warmMax = +warm.at(-1)!.toFixed(2);
  console.log(JSON.stringify(results, null, 2));
  if (process.env.AI_CPU_OUT)
    writeFileSync(process.env.AI_CPU_OUT, JSON.stringify(results, null, 2));
});
