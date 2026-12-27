import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiAccessPath } from '@clarity/core/aiAccess';
import { config, Fixture, makePrivateKey } from './fixture.js';
import worker from '../src/index.js';
import { signToken } from '../src/crypto.js';
import {
  aiAccountId,
  ARCHIVE_OWNER_GITHUB_ID,
  proposalDayLimit,
  purgeAiProposals,
} from '../src/ai.js';
import type { SettingsDatabase, SettingsStatement } from '../src/settings.js';
import type { Permissions } from '@clarity/core';

const secret = 'ai-key-secret-0123456789abcdef-0123456789';
const owner = ARCHIVE_OWNER_GITHUB_ID;
let privateKey: string;
let fixture: Fixture;
let db: DatabaseSync;
let failDb = false;
let run = 0;
const migration = readFileSync(
  new URL('../migrations/settings/0006_ai_proposals.sql', import.meta.url),
  'utf8',
);
const keysMigration = readFileSync(
  new URL('../migrations/settings/0005_ai_keys.sql', import.meta.url),
  'utf8',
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

const users = (): Permissions['users'] => ({
  ...config.users,
  [String(owner)]: { login: 'StardustD2', role: 'maintainer' },
});

beforeAll(async () => {
  privateKey = await makePrivateKey();
});
beforeEach(() => {
  fixture = new Fixture(privateKey);
  fixture.sequence = 2000 * ++run;
  fixture.env.AI_KEY_SECRET = secret;
  db = new DatabaseSync(':memory:');
  db.exec(keysMigration);
  db.exec(migration);
  fixture.env.SETTINGS_DB = binding;
  failDb = false;
  fixture.moveData({ 'config/permissions.json': { users: users() } });
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const row = (extra: Record<string, unknown> = {}) => ({
  hash: 123,
  model: 'claude-sonnet-5-5',
  guideSha: 'a'.repeat(40),
  proposed: 'New text.',
  saved: 'New text.',
  changes: [{ old: 'Old text.', new: 'New text.', decision: 'kept', note: 'Kept it.' }],
  note: 'The whole draft missed the set bonus.',
  ...extra,
});

async function call(
  body: unknown = row(),
  {
    method = 'POST',
    id = owner,
    origin = fixture.env.SITE_ORIGIN,
    path = '/ai/proposals',
  }: { method?: string; id?: number; origin?: string | null; path?: string } = {},
) {
  const token = await signToken(
    {
      id,
      login: config.users[String(id)]?.login ?? 'StardustD2',
      purpose: 'session',
      exp: Math.floor(Date.now() / 1000) + 3600,
    },
    fixture.env.SIGN_IN_SECRET,
  );
  const text = method === 'GET' || method === 'HEAD' ? undefined : JSON.stringify(body);
  return worker.fetch(
    new Request(`https://api.example${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(origin === null ? {} : { Origin: origin }),
        ...(text === undefined ? {} : { 'Content-Length': String(Buffer.byteLength(text)) }),
      },
      ...(text === undefined ? {} : { body: text }),
    }),
    fixture.env,
    { waitUntil: (promise) => fixture.pending.push(promise) },
  );
}

const rows = () =>
  db.prepare('SELECT * FROM ai_proposals ORDER BY id').all() as Record<string, unknown>[];

describe('POST /ai/proposals', () => {
  it('refuses anyone but the owner, even with an AI grant or a second maintainer', async () => {
    // A granted editor: AI access, but not the owner.
    fixture.moveData({ [aiAccessPath]: { schemaVersion: 1, users: { '2': 'own-key' } } });
    expect((await call(row(), { id: 2 })).status).toBe(403);
    // Alice is a maintainer (maintainers always have AI access): still refused.
    expect((await call(row(), { id: 1 })).status).toBe(403);
    // The owner without a team entry: no grant, refused before the row is read.
    fixture.moveData({ 'config/permissions.json': { users: config.users } });
    expect((await call(row())).status).toBe(403);
    expect(rows()).toHaveLength(0);
  });

  it('stores one plain-text row under the owner account id', async () => {
    const response = await call();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ stored: true });
    const [stored] = rows();
    expect(stored).toMatchObject({
      account_id: await aiAccountId(secret, owner),
      entry_hash: 123,
      language: 'en',
      model: 'claude-sonnet-5-5',
      guide_sha: 'a'.repeat(40),
      proposed: 'New text.',
      saved: 'New text.',
      note: 'The whole draft missed the set bonus.',
    });
    expect(JSON.parse(String(stored.changes))).toEqual([
      { old: 'Old text.', new: 'New text.', decision: 'kept', note: 'Kept it.' },
    ]);
    expect(typeof stored.created).toBe('number');
  });

  it('refuses a body over the caps with 413, never cutting it', async () => {
    expect((await call(row({ proposed: 'x'.repeat(8 * 1024 + 1) }))).status).toBe(413);
    expect((await call(row({ saved: 'x'.repeat(8 * 1024 + 1) }))).status).toBe(413);
    expect((await call(row({ note: 'n'.repeat(501) }))).status).toBe(413);
    expect((await call(row({ note: 'n'.repeat(5_000) }))).status).toBe(413);
    expect(
      (
        await call(
          row({
            changes: [{ old: 'a', new: 'b', decision: 'undone', note: 'n'.repeat(501) }],
          }),
        )
      ).status,
    ).toBe(413);
    expect((await call(row({ proposed: 'x'.repeat(70_000) }))).status).toBe(413);
    expect(rows()).toHaveLength(0);
  });

  it('refuses more than 2,000 rows in one account day with 429', async () => {
    const account = await aiAccountId(secret, owner);
    const insert = db.prepare(
      `INSERT INTO ai_proposals
        (account_id, entry_hash, language, model, guide_sha, proposed, saved, changes, note, created)
      VALUES (?, 1, 'en', 'm', ?, 'p', 's', '[]', '', ?)`,
    );
    const now = Date.now();
    for (let index = 0; index < proposalDayLimit; index++) insert.run(account, 'a'.repeat(40), now);
    const response = await call();
    expect(response.status).toBe(429);
    expect(((await response.json()) as { error: string }).error).toContain('2000');
    expect(rows()).toHaveLength(proposalDayLimit);
    // Every insert counts the rows of its day: by the index alone, never over the whole archive.
    const plan = db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT count(*) FROM ai_proposals WHERE account_id = ? AND created >= ?',
      )
      .all(account, 0) as { detail: string }[];
    expect(plan.map(({ detail }) => detail)).toEqual([
      'SEARCH ai_proposals USING COVERING INDEX ai_proposals_account_created (account_id=? AND created>?)',
    ]);
  });

  it('rejects a malformed row and a foreign origin', async () => {
    expect((await call(row({ guideSha: 'not-a-sha' }))).status).toBe(400);
    expect((await call(row({ language: 'de' }))).status).toBe(400);
    expect((await call(row(), { origin: 'https://evil.example' })).status).toBe(403);
    expect((await call(undefined, { method: 'GET' })).status).toBe(404);
    expect(rows()).toHaveLength(0);
  });

  it('answers 503 without AI_KEY_SECRET or the settings database', async () => {
    fixture.env.AI_KEY_SECRET = undefined;
    expect((await call()).status).toBe(503);
    fixture.env.AI_KEY_SECRET = secret;
    fixture.env.SETTINGS_DB = undefined;
    expect((await call()).status).toBe(503);
    failDb = true;
    fixture.env.SETTINGS_DB = binding;
    // A broken D1 surfaces as an internal error, never a stored row.
    expect((await call()).status).toBe(502);
  });

  it('reports the archive flag only on the owner /me', async () => {
    const me = async (id: number) =>
      (await (await fixture.request('/me', 'GET', undefined, id)).json()) as {
        aiArchive?: boolean;
      };
    expect((await me(owner)).aiArchive).toBe(true);
    expect((await me(1)).aiArchive).toBeUndefined();
  });
});

describe('the proposal archive cron and rotation', () => {
  const insert = (created: number) =>
    db
      .prepare(
        `INSERT INTO ai_proposals
          (account_id, entry_hash, language, model, guide_sha, proposed, saved, changes, note, created)
        VALUES ('acct', 1, 'en', 'm', ?, 'p', 's', '[]', '', ?)`,
      )
      .run('a'.repeat(40), created);

  it('deletes rows older than 180 days and keeps fresher ones', async () => {
    const now = Date.now();
    insert(now - 181 * 86_400_000);
    insert(now - 179 * 86_400_000);
    await purgeAiProposals(fixture.env);
    expect(rows().map(({ created }) => created)).toEqual([now - 179 * 86_400_000]);
  });

  it('the documented rotation step empties the archive too', async () => {
    insert(Date.now());
    // Spec section 4: rotating AI_KEY_SECRET empties user_ai_keys and ai_proposals.
    db.exec('DELETE FROM user_ai_keys; DELETE FROM ai_proposals;');
    expect(rows()).toHaveLength(0);
    const before = await aiAccountId(secret, owner);
    const after = await aiAccountId('a-rotated-ai-key-secret-0123456789abcdef', owner);
    expect(after).not.toBe(before);
  });
});
