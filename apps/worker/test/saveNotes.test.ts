import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { currentSaveStagePaths as paths, type Tooltip } from '@clarity/core';
import { GitHub } from '../src/github.js';
import { HttpError } from '../src/http.js';
import { purgeSaveNotes } from '../src/saveNotes.js';
import type { SettingsDatabase, SettingsStatement } from '../src/settings.js';
import { newUlid } from '../src/schedule/store.js';
import { Fixture, makePrivateKey, tooltip } from './fixture.js';
import { settingsDb, settingsMigration } from './settingsDb.js';

const key = await makePrivateKey();
const browser = '00000000-0000-4000-8000-000000000001';
const minute = 60_000;
let f: Fixture;
let store: ReturnType<typeof settingsDb>;
/** Holds a note's own write back until it settles. */
let slow: Promise<void> | undefined;
let queries: string[];

beforeEach(() => {
  f = new Fixture(key);
  store = settingsDb('0008_save_notes');
  store.db.exec(settingsMigration('0004_publish_acks'));
  // GitHub takes longer than the database, as it does live.
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return f.fetch(...args);
  });
  slow = undefined;
  queries = [];
  const wrap = (sql: string, statement: SettingsStatement): SettingsStatement => ({
    bind: (...values) => wrap(sql, statement.bind(...values)),
    first: () => (queries.push(sql), statement.first()),
    async run() {
      queries.push(sql);
      if (sql.startsWith('INSERT INTO save_notes')) await slow;
      return statement.run();
    },
  });
  f.env.SETTINGS_DB = {
    prepare: (sql) => wrap(sql, store.binding.prepare(sql)),
  } satisfies SettingsDatabase;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const change = (next: Tooltip = tooltip('mine'), base: Tooltip | null = tooltip()) => ({
  changes: [{ hash: next.hash, base, next }],
  message: 'Edit',
});
const note = (keys = '123', id: string = crypto.randomUUID(), more = 0) =>
  `note=${id}&keys=${keys}&more=${more}&browser=${browser}`;
const rows = () =>
  store.db.prepare('SELECT * FROM save_notes ORDER BY at, id').all() as Record<string, unknown>[];
const settled = async () => {
  while (f.pending.length) await f.pending.shift();
};
/** The three parts of a streamed answer. */
async function read(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toContain('application/x-ndjson');
  const lines = (await response.text()).split('\n');
  const safe = lines[0] === '{"safe":true}';
  const head = JSON.parse(lines[safe ? 1 : 0]!) as { status: number; date: string };
  expect(Date.parse(head.date)).toBeGreaterThan(0);
  return { safe, status: head.status, body: JSON.parse(lines.slice(safe ? 2 : 1).join('\n')) };
}
interface Late {
  id: string;
  keys: string[];
  more: number;
  ended: string;
  reason: string | null;
}
const late = async (id = 1) =>
  ((await (await f.request('/publish/mine', 'GET', undefined, id)).json()) as { saves: Late[] })
    .saves;
async function save(query = note(), body: unknown = change(), id = 1) {
  const answer = await read(await f.request(`/save?${query}`, 'POST', body, id));
  await settled();
  return answer;
}
const age = (ms: number) => store.db.prepare('UPDATE save_notes SET at = at - ?').run(ms);
/** A commit as GitHub's history lists it. */
const logged = (id: number, message: string) => ({
  sha: '1'.repeat(40),
  author: { login: 'renamed' },
  commit: {
    author: {
      name: 'renamed',
      email: `${id}+earlier@users.noreply.github.com`,
      date: '2026-12-25T00:00:00Z',
    },
    message,
  },
});

it('says safe once, before the same answer as ever, and forgets a save that landed', async () => {
  const slowly = fetch;
  const plain = new Fixture(key);
  const usual = await plain.request('/save', 'POST', change());
  expect(usual.headers.get('Content-Type')).toContain('application/json');
  const expected = (await usual.json()) as object;
  vi.stubGlobal('fetch', slowly);
  const answer = await save();
  expect(answer).toMatchObject({ safe: true, status: 200 });
  expect({ ...answer.body, savedAt: 0 }).toEqual({ ...expected, savedAt: 0 });
  expect(f.commits.map(({ message, author }) => ({ message, author }))).toEqual(
    plain.commits.map(({ message, author }) => ({ message, author })),
  );
  // As many requests to GitHub, and two writes to the database.
  expect(f.subrequests).toBe(plain.subrequests);
  expect(queries.map((sql) => sql.split(' ', 1)[0])).toEqual(['INSERT', 'DELETE', 'UPDATE']);
  expect(rows()).toEqual([]);
});

it('stores who, when, and which tooltips, but no text, while the save runs', async () => {
  let during: ReturnType<typeof rows> = [];
  f.beforePatch = () => (during = rows());
  await save(note('123,g_12345678', undefined, 1234));
  expect(during).toMatchObject([
    { keys: '["123","g_12345678"]', more: 1234, browser, ended: null, reason: null },
  ]);
  expect(during[0]!.account_id).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(during)).not.toMatch(/mine|original|alice/);
});

it('answers as before when the page asks for no note, or for one it cannot have', async () => {
  for (const query of [
    '',
    'note=nope&keys=123',
    `note=${crypto.randomUUID()}&keys=`,
    `note=${crypto.randomUUID()}&keys=1%22`,
  ]) {
    const response = await f.request(`/save${query && `?${query}`}`, 'POST', change());
    expect(response.headers.get('Content-Type')).toContain('application/json');
    expect(response.status).toBe(200);
  }
  await settled();
  expect(queries).toEqual([]);
  delete f.env.SETTINGS_DB;
  expect((await f.request(`/save?${note()}`, 'POST', change())).status).toBe(200);
});

it('notes nothing for a plan, or for a request that is no save', async () => {
  const stage = await f.request(`/save/stage?requestId=${newUlid()}&${note()}`);
  expect(stage.headers.get('Content-Type')).toContain('application/json');
  const plan = await f.request(`/save?phase=plan&${note()}`, 'POST', change());
  expect(plan.headers.get('Content-Type')).toContain('application/json');
  await settled();
  expect(queries).toEqual([]);
});

it('saves without the words when the note cannot be written', async () => {
  // It still answers an older failure.
  await save(note(), change(tooltip('mine'), tooltip('stale')));
  age(1000);
  store.db.exec(`CREATE TRIGGER full BEFORE INSERT ON save_notes
    BEGIN SELECT RAISE(ABORT, 'full'); END`);
  expect(await save()).toMatchObject({ safe: false, status: 200 });
  expect(rows()).toEqual([]);
  store = settingsDb('0004_publish_acks');
  f = new Fixture(key);
  f.env.SETTINGS_DB = store.binding;
  expect(await save()).toMatchObject({ safe: false, status: 200 });
  expect(f.commits).toHaveLength(1);
});

it('writes no note for a request without a sign-in, or with one that is too large', async () => {
  const url = `https://api.example/save?dataVersion=1&${note()}`;
  const { default: worker } = await import('../src/index.js');
  const response = await worker.fetch(
    new Request(url, { method: 'POST', body: JSON.stringify(change()) }),
    f.env,
    { waitUntil: () => {} },
  );
  expect(response.status).toBe(401);
  const large = await f.request(`/save?${note()}`, 'POST', { pad: 'x'.repeat(2_000_001) });
  expect(large.status).toBe(413);
  await settled();
  expect(queries).toEqual([]);
});

it('never says safe, notes, or saves while a part of the request is missing', async () => {
  const text = JSON.stringify(change());
  let upload!: ReadableStreamDefaultController<Uint8Array>;
  const half = () =>
    new ReadableStream<Uint8Array>({
      start(controller) {
        upload = controller;
        controller.enqueue(new TextEncoder().encode(text.slice(0, 40)));
      },
    });
  let answered = false;
  const waiting = f.request(`/save?${note()}`, 'POST', half()).then((response) => {
    answered = true;
    return response;
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect([answered, queries.length, f.commits.length]).toEqual([false, 0, 0]);
  upload.enqueue(new TextEncoder().encode(text.slice(40)));
  upload.close();
  expect(await read(await waiting)).toMatchObject({ safe: true, status: 200 });

  await settled();
  queries = [];
  const cut = f.request(`/save?${note()}`, 'POST', half());
  await new Promise((resolve) => setTimeout(resolve, 50));
  upload.error(new Error('The connection was lost'));
  expect((await cut).status).toBe(502);
  await settled();
  expect([queries.length, f.commits.length]).toEqual([0, 1]);
});

it.each([
  ['a quick success', change(), []],
  ['a quick refusal', change(tooltip('mine'), tooltip('stale')), [{ ended: 'changed' }]],
])('writes the ending after the note, also for %s with no page left', async (_, body, left) => {
  let release!: () => void;
  slow = new Promise((resolve) => (release = resolve));
  const response = await f.request(`/save?${note()}`, 'POST', body);
  // The page goes: its answer is never read to the end.
  await response.body!.cancel();
  await vi.waitFor(() => expect(f.graphqlCalls).toBeGreaterThan(0));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(rows()).toEqual([]);
  release();
  await settled();
  expect(rows()).toMatchObject(left);
  expect(rows()).toHaveLength(left.length);
});

it('answers a refusal only once its note is there for the page to take back', async () => {
  let release!: () => void;
  slow = new Promise((resolve) => (release = resolve));
  let answered = false;
  const answer = f
    .request(`/save?${note()}`, 'POST', change(tooltip('mine'), tooltip('stale')))
    .then(read)
    .finally(() => (answered = true));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(answered).toBe(false);
  release();
  expect(await answer).toMatchObject({ safe: true, status: 409 });
});

it('lets the data decide when GitHub took the save and still answered with an error', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const update = GitHub.prototype.commit;
  vi.spyOn(GitHub.prototype, 'commit').mockRejectedValueOnce(new HttpError(502, 'GitHub is away'));
  await save();
  age(4 * minute);
  expect(await late()).toMatchObject([{ ended: 'lost', reason: 'the server had a problem' }]);
  store.db.exec('DELETE FROM save_notes');

  vi.spyOn(GitHub.prototype, 'commit').mockImplementationOnce(async function (
    this: GitHub,
    ...args
  ) {
    await update.apply(this, args);
    throw new HttpError(502, 'GitHub ref update failed (502)');
  });
  expect(await save()).toMatchObject({ safe: true, status: 502 });
  expect(rows()).toMatchObject([{ ended: null, reason: 'the server had a problem' }]);
  // Nobody hears "not saved" before it is known.
  expect(await late()).toEqual([]);
  age(4 * minute);
  f.history = f.commits.map(({ message }) => logged(1, String(message)));
  expect(await late()).toEqual([]);
  expect(rows()).toEqual([]);
});

it.each([
  [
    'Data branch kept moving; reload and retry your save',
    'Another save came in at the same moment',
  ],
  ['Update the installed publisher first', 'Update the installed publisher first'],
])('says why a save was turned away: %s', async (message, reason) => {
  vi.spyOn(GitHub.prototype, 'commit').mockRejectedValueOnce(new HttpError(409, message));
  await save();
  expect(await late()).toMatchObject([{ ended: 'failed', reason }]);
});

it('keeps why a save was refused, without quoted text, for its own account only', async () => {
  expect(await save(note(), change(tooltip('mine'), tooltip('stale')), 2)).toMatchObject({
    safe: true,
    status: 409,
    body: { conflicts: [{ hash: 123 }] },
  });
  expect(await late(2)).toMatchObject([{ keys: ['123'], more: 0, ended: 'changed', reason: null }]);
  expect(await save(note(), change(tooltip('mine', '2026-09-01T00:00:00Z')), 2)).toMatchObject({
    status: 422,
    body: { error: expect.stringContaining('must be newer') },
  });
  expect((await late(2)).map(({ reason }) => reason)).toContain(
    'Tooltip 123: the new English revision must be newer than the stored one',
  );
  expect(await late(1)).toEqual([]);

  store.db.exec('DELETE FROM save_notes');
  vi.spyOn(GitHub.prototype, 'commit').mockRejectedValueOnce(
    new HttpError(422, `Tooltip 123 (en) contains "a "secret" text", which can't be saved`),
  );
  await save();
  expect(await late()).toMatchObject([
    { ended: 'failed', reason: `Tooltip 123 (en) contains "…", which can't be saved` },
  ]);
});

it('shows a failure until it is seen, and only its own account can answer it', async () => {
  const id = crypto.randomUUID();
  await save(note('123', id), change(tooltip('mine'), tooltip('stale')));
  expect((await f.request('/save/seen', 'POST', { ids: [id] }, 2)).status).toBe(200);
  expect(await late()).toHaveLength(1);
  expect((await f.request('/save/seen', 'POST', { ids: ['x'] })).status).toBe(400);
  expect((await f.request('/save/seen', 'POST', { ids: [id] })).status).toBe(200);
  expect(await late()).toEqual([]);
  expect(rows()).toEqual([]);
});

it('forgets older failures of the tooltips a later save landed, and keeps the rest', async () => {
  const stale = change(tooltip('mine'), tooltip('stale'));
  await save(note('123'), stale);
  await save(note('123,456'), stale);
  await save(note('123', undefined, 5), stale);
  await save(note('456'), stale);
  await save(note('123'), stale, 2);
  age(1000);
  await save(note('123'));
  expect((await late()).map(({ keys, more }) => [keys, more])).toEqual(
    expect.arrayContaining([
      [['456'], 0],
      [[], 5],
      [['456'], 0],
    ]),
  );
  expect(await late()).toHaveLength(3);
  expect(await late(2)).toHaveLength(1);
});

it('leaves the note of a save that may still run to its own outcome', async () => {
  vi.spyOn(GitHub.prototype, 'commit').mockReturnValueOnce(new Promise(() => {}));
  await f.request(`/save?${note('123')}`, 'POST', change());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  f.pending = [];
  age(1000);
  await save(note('123,456'));
  expect(rows()).toMatchObject([{ keys: '["123"]', ended: null }]);
  age(4 * minute);
  await save(note('123'));
  expect(rows()).toEqual([]);
});

it('still reports the rest of a save the server failed, after one tooltip was saved again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(GitHub.prototype, 'commit').mockRejectedValueOnce(new HttpError(502, 'No'));
  await save(note('123,456'));
  age(1000);
  await save(note('123'));
  age(4 * minute);
  f.history = f.commits.map(({ message }) => logged(1, String(message)));
  expect(await late()).toMatchObject([{ keys: ['456'], ended: 'lost' }]);
});

it('looks up a save without an outcome only when none can come, and never calls it unsaved', async () => {
  vi.spyOn(GitHub.prototype, 'commit').mockReturnValue(new Promise(() => {}));
  const id = crypto.randomUUID();
  await f.request(`/save?${note('123', id)}`, 'POST', change());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  const lookup = vi.spyOn(GitHub.prototype, 'result');
  // It may still be running.
  expect(await late()).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();

  age(4 * minute);
  lookup.mockRejectedValueOnce(new Error('GitHub is away'));
  expect(await late()).toEqual([]);
  expect(rows()).toMatchObject([{ ended: null }]);

  f.history = [
    logged(2, 'Edit\n\nClarity-Changed: 123=en'),
    logged(1, 'Edit\n\nClarity-Changed: 1234=en'),
  ];
  expect(await late()).toMatchObject([{ id, ended: 'lost', reason: null }]);
  const [asked] = lookup.mock.calls.at(-1)!;
  const query = new URL(asked, 'https://github.example').searchParams;
  expect(Date.parse(query.get('until')!)).toBeLessThan(Date.now() + 2 * minute);
  expect(Date.parse(query.get('since')!)).toBeLessThan(Date.now() - 4 * minute);
  // Its outcome is stored: the next visit does not ask GitHub again.
  lookup.mockClear();
  expect(await late()).toHaveLength(1);
  expect(lookup).not.toHaveBeenCalled();

  store.db.exec('UPDATE save_notes SET ended = NULL');
  f.history = [logged(1, 'Edit\n\nClarity-Changed: 9=en;123=en,compendium')];
  expect(await late()).toEqual([]);
  expect(rows()).toEqual([]);
  // A global is found by its own line.
  await f.request(`/save?${note('g_12345678')}`, 'POST', change());
  await vi.waitFor(() => expect(rows()).toHaveLength(1));
  age(4 * minute);
  f.history = [logged(1, 'Edit\n\nClarity-Changed: none\nClarity-Globals: g_12345678=en')];
  expect(await late()).toEqual([]);
  expect(rows()).toEqual([]);
});

it('notes a large save with its last part, and takes its outcome from the publisher', async () => {
  const requestId = newUlid();
  f.moveData({ '.publisher/PIN': { publisherVersion: 1 } });
  const content = btoa('x');
  const part = await f.request('/save/stage', 'POST', { requestId, part: 0, content });
  expect(await part.json()).toEqual({ accepted: 0 });
  expect(rows()).toEqual([]);
  const queue = { requestId, parts: 1, digest: 'a'.repeat(64) };
  const query = note('123,124', requestId, 700);
  // Without a signing key the server fails. The publisher's record would tell if it was queued.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const refused = await read(await f.request(`/save/stage?${query}`, 'POST', queue));
  await settled();
  expect(refused.status).toBeGreaterThanOrEqual(500);
  expect(await late()).toEqual([]);
  age(4 * minute);
  expect(await late()).toMatchObject([{ id: requestId, ended: 'lost', more: 700 }]);
  store.db.exec('DELETE FROM save_notes');
  const { privateKey } = generateKeyPairSync('ed25519');
  f.env.PUBLISH_SIGNING_KEY = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const queued = await read(await f.request(`/save/stage?${query}`, 'POST', queue));
  await settled();
  expect(queued).toMatchObject({ safe: true, status: 202, body: { queued: true } });
  // Its outcome is the publisher's to tell.
  expect(rows()).toMatchObject([{ id: requestId, ended: null }]);
  expect(await late()).toEqual([]);

  const outcome = (value: object) => {
    store.db.exec('UPDATE save_notes SET ended = NULL, reason = NULL');
    f.moveData({
      [paths.record(requestId)]: {
        requester: { id: 1, login: 'alice' },
        updatedAt: new Date().toISOString(),
        ...value,
      },
    });
    return late();
  };
  const envelope = { payload: '{}', sig: `${'A'.repeat(86)}==` };
  expect(await outcome({ status: 'queued', parts: 1, envelope })).toEqual([]);
  expect(await outcome({ status: 'conflicts' })).toMatchObject([{ ended: 'changed' }]);
  expect(await outcome({ status: 'failed', error: 'Tooltip 123: no' })).toMatchObject([
    { ended: 'failed', reason: 'Tooltip 123: no' },
  ]);
  expect(await outcome({ status: 'saved', commit: f.dataHead, savedAt: 1 })).toEqual([]);
  expect(rows()).toEqual([]);

  // A day later the record is gone. The data still knows, however late the publisher was.
  f.moveData({ [paths.record(requestId)]: undefined });
  const gone = async () => {
    await read(await f.request(`/save/stage?${note('123', newUlid())}`, 'POST', {}));
    await settled();
    store.db.exec('UPDATE save_notes SET ended = NULL, reason = NULL');
    age(50 * 60 * minute);
    return late();
  };
  const lookup = vi.spyOn(GitHub.prototype, 'result');
  expect(await gone()).toMatchObject([{ ended: 'lost', reason: null }]);
  const asked = new URL(lookup.mock.calls.at(-1)![0], 'https://github.example').searchParams;
  expect([asked.get('author'), asked.get('until')]).toEqual(['alice', null]);
  store.db.exec('DELETE FROM save_notes');
  f.history = [logged(1, 'Edit\n\nClarity-Changed: 123=en')];
  expect(await gone()).toEqual([]);
});

it('keeps at most 50 notes per account, and none past 30 days', async () => {
  const fill = store.db.prepare(
    `INSERT INTO save_notes (account_id, id, at, keys, more, ended)
     SELECT account_id, ?, at, '["9"]', 0, 'failed' FROM save_notes LIMIT 1`,
  );
  await save(note(), change(tooltip('mine'), tooltip('stale')));
  for (let i = 1; i < 50; i++) fill.run(crypto.randomUUID());
  expect(await save(note(), change(tooltip('mine'), tooltip('stale')))).toMatchObject({
    safe: false,
    status: 409,
  });
  expect(rows()).toHaveLength(50);
  expect((await late()).length).toBe(50);
  await purgeSaveNotes(f.env);
  expect(rows()).toHaveLength(50);
  age(30 * 24 * 60 * minute);
  // Every hour.
  const { default: worker } = await import('../src/index.js');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  worker.scheduled!({ cron: '0 * * * *' }, f.env, { waitUntil: () => {} });
  await vi.waitFor(() => expect(rows()).toEqual([]));
});

it('reads the notes once per visit', async () => {
  await save(note(), change(tooltip('mine'), tooltip('stale')));
  queries = [];
  const before = f.subrequests;
  await late();
  expect(queries.filter((sql) => sql.includes('save_notes'))).toHaveLength(1);
  expect(f.subrequests - before).toBeLessThanOrEqual(2);
});
