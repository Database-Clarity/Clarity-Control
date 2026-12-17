import type { DatabaseSync } from 'node:sqlite';
import { convertV4MiniflareOptions, Miniflare } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { maxMarkNoteChars, type MarkAction, type Marks, type MarkType } from '@clarity/core/marks';
import {
  marksFromRows,
  marksPageSchema,
  publicDecisionsSchema,
  type DecisionRow,
  type MarkRow,
} from '@clarity/core/markRows';
import type { SettingsDatabase } from '../src/settings.js';
import { config, Fixture, makePrivateKey } from './fixture.js';
import { settingsDb, settingsMigration } from './settingsDb.js';
import {
  databaseRows,
  differences,
  exportFile,
  fileRows,
  importSql,
  readbackSql,
} from '../../../scripts/marks/import.mjs';

let key: string;
let fixture: Fixture;
let store: ReturnType<typeof settingsDb>;
let db: DatabaseSync;
const at = '2026-11-15T00:00:00Z';
const type = (id: string, scope?: MarkType['scope']): MarkType => ({
  id,
  label: `Type ${id}`,
  colour: 'amber',
  ...(scope && { scope }),
  by: 1,
  at,
});
const base: Marks = { types: [type('retest')], entries: {} };
const fileText = (marks: Marks) => JSON.stringify(marks, null, 2) + '\n';

beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  fixture = new Fixture(key);
  store = settingsDb('0007_entry_marks');
  db = store.db;
  fixture.env.SETTINGS_DB = store.binding;
  fixture.env.COMPENDIUM_DECISION_WRITES = '1';
});
afterEach(() => {
  db.close();
  vi.unstubAllGlobals();
});

async function seed(marks: Marks = base) {
  for (const statement of await importSql(fileText(marks), 'test')) db.exec(statement);
}
const get = (user = 1, after?: number) =>
  fixture.request(after ? `/marks?after=${after}` : '/marks', 'GET', undefined, user);
const put = (change: unknown, user = 1, onlyIfMissing?: boolean) =>
  fixture.request('/marks', 'PUT', { change, onlyIfMissing }, user);
async function ok(response: Promise<Response>) {
  const result = await response;
  expect(result.status, await result.clone().text()).toBe(200);
  return (await result.json()) as { by: number; at: string };
}
async function refused(response: Promise<Response>, status: number, text?: string) {
  const result = await response;
  expect(result.status).toBe(status);
  if (text) expect(await result.json()).toMatchObject({ error: expect.stringContaining(text) });
}
/** Every page, assembled as the web does. */
async function read(user = 1) {
  const marks: MarkRow[] = [];
  let types: MarkType[] = [];
  let decisions: DecisionRow[] = [];
  let after: number | undefined;
  let pages = 0;
  do {
    const response = await get(user, after);
    expect(response.status).toBe(200);
    const page = marksPageSchema.parse(await response.json());
    if (!after) {
      types = page.types!;
      decisions = page.decisions!;
    }
    marks.push(...page.marks);
    after = page.next ?? undefined;
    pages++;
  } while (after);
  return { marks: marksFromRows(types, marks, decisions), pages };
}
const seen = async (user = 1) => (await read(user)).marks;
type Log = {
  action: string;
  by_id: number;
  hash: number | null;
  type: string | null;
  old: unknown;
};
const log = () =>
  db
    .prepare(
      "SELECT action, by_id, hash, type, old FROM marks_log WHERE action <> 'import' ORDER BY id",
    )
    .all()
    .map((row) => ({ ...row, old: row.old && JSON.parse(String(row.old)) }) as Log);

const mark = { action: 'mark', hash: 123, type: 'retest', note: 'Check on Arc' } as const;
const unmark = { action: 'unmark', hash: 123, type: 'retest' } as const;
const setDecision = {
  action: 'compendium-set',
  kind: 'no-match',
  hashes: [123, 123, 4294967295],
} satisfies MarkAction;
const clearDecision = {
  action: 'compendium-clear',
  hashes: [123, 4294967295],
} satisfies MarkAction;

it('sends each role only the marks shown to it, and maintainers everything', async () => {
  const types = [
    type('everyone'),
    type('all-roles', { languages: ['de'] }),
    type('trials', { roles: ['trial', 'editor'] }),
    type('translators', { roles: ['translator'], languages: ['de'] }),
    type('nobody', { roles: [], languages: ['en'] }),
    type('no-language', { roles: ['editor', 'trial'], languages: [] }),
  ];
  const marks: Marks = {
    types,
    entries: { 7: types.map(({ id }) => ({ type: id, note: `Note ${id}`, by: 2, at })) },
    compendium: { 9: { kind: 'not-needed', by: 1, at } },
  };
  await seed(marks);
  const shown = async (user: number) => {
    const { types, entries, compendium } = await seen(user);
    expect(compendium).toEqual(marks.compendium);
    return [types.map(({ id }) => id), entries[7].map((entry) => entry.type)];
  };
  const all = types.map(({ id }) => id);
  expect(await seen(1)).toEqual(marks);
  // Editors still choose from every type; the marks of the hidden ones stay on the server.
  expect(await shown(2)).toEqual([all, ['everyone', 'all-roles', 'trials']]);
  expect(await shown(3)).toEqual([
    ['everyone', 'all-roles', 'trials'],
    ['everyone', 'all-roles', 'trials'],
  ]);
  expect(await shown(4)).toEqual([
    ['everyone', 'all-roles', 'translators'],
    ['everyone', 'all-roles', 'translators'],
  ]);
  expect(await (await get(4)).text()).not.toContain('Note trials');
  for (const user of [2, 3])
    expect(await (await get(user)).text()).not.toContain('Note no-language');
});

it('shows signed-out visitors and accounts without a role only which entry has which decision', async () => {
  await seed({
    ...base,
    entries: { 1: [{ type: 'retest', note: 'Private', by: 2, at }] },
    compendium: { 7: { kind: 'no-match', by: 1, at }, 8: { kind: 'not-needed', by: 1, at } },
  });
  fixture.moveData({
    'config/permissions.json': {
      ...config,
      partners: { 5: { login: 'partner', projects: ['dim'] } },
    },
  });
  for (const user of [5, 99]) {
    expect((await get(user)).status).toBe(403);
    expect((await put(mark, user)).status).toBe(403);
  }
  const worker = (await import('../src/index.js')).default;
  const visit = (path: string, method = 'GET') =>
    worker.fetch(new Request(`https://api.example${path}`, { method }), fixture.env, {
      waitUntil: () => undefined,
    });
  const response = await visit('/marks/decisions');
  expect(response.status).toBe(200);
  const body = (await response.json()) as object;
  expect(publicDecisionsSchema.parse(body)).toEqual(body);
  expect(body).toEqual({
    decisions: [
      [7, 'no-match'],
      [8, 'not-needed'],
    ],
  });
  expect((await visit('/marks')).status).toBe(401);
  expect((await visit('/marks', 'PUT')).status).toBe(401);
  // The answer is kept for five minutes, so a flood of visits does not use up the database.
  await ok(put({ action: 'compendium-clear', hashes: [7] }));
  expect(await (await visit('/marks/decisions')).json()).toEqual(body);
  vi.useFakeTimers({ now: Date.now() + 300_000, toFake: ['Date'] });
  try {
    expect(await (await visit('/marks/decisions')).json()).toEqual({
      decisions: [[8, 'not-needed']],
    });
  } finally {
    vi.useRealTimers();
  }
});

it('checks the permissions of the moment a held-back body arrives, not of when it began', async () => {
  await seed();
  for (const [text, removed, status] of [
    [JSON.stringify({ change: mark }), true, 403],
    ['not JSON', true, 403],
    ['not JSON', false, 400],
    [JSON.stringify({ change: mark }), false, 200],
  ] as const) {
    fixture.moveData({ 'config/permissions.json': config });
    let send!: (text: string) => void;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        send = (text) => {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        };
      },
    });
    const held = fixture.request('/marks', 'PUT', body, 2);
    // Long enough for anything the Worker would do before it has the body.
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (removed) {
      fixture.moveData({ 'config/permissions.json': { users: { 1: config.users[1] } } });
    }
    send(text);
    expect((await held).status).toBe(status);
    expect(log()).toHaveLength(status === 200 ? 1 : 0);
  }
});

it('only editors and maintainers can mark; only maintainers manage types and decisions', async () => {
  await seed();
  for (const user of [3, 4, 99]) {
    await refused(put(mark, user), 403);
    await refused(put({}, user), 403);
  }
  for (const change of [
    { action: 'create-type', id: 'new', label: 'New', colour: 'neutral' },
    { action: 'edit-type', id: 'retest', label: 'Retest', colour: 'red' },
    { action: 'remove-type', id: 'retest', force: true },
    setDecision,
    clearDecision,
  ])
    for (const user of [2, 3, 4, 99]) await refused(put(change, user), 403);
  delete fixture.env.COMPENDIUM_DECISION_WRITES;
  await refused(put(setDecision), 503);
  await refused(put(clearDecision), 503);
  expect(log()).toEqual([]);
  await ok(put(mark, 2));
  fixture.moveData({
    'config/permissions.json': { users: { 2: { login: 'bob', role: 'trial' } } },
  });
  await refused(put(unmark, 2), 403);
  expect(log()).toHaveLength(1);
});

it('marks, edits, and unmarks with the account that did it, keeping each old value in the log', async () => {
  await seed({ ...base, types: [type('retest'), type('copy')] });
  const created = await ok(put(mark, 2));
  expect(created).toEqual({ by: 2, at: expect.any(String) });
  await ok(put({ ...mark, type: 'copy', note: undefined }));
  expect((await seen()).entries[123]).toEqual([
    { type: 'retest', note: mark.note, ...created },
    { type: 'copy', by: 1, at: expect.any(String) },
  ]);
  const edited = await ok(put({ ...mark, note: 'New note' }));
  // An edited mark moves behind the entry's others.
  expect((await seen()).entries[123].map((entry) => entry.type)).toEqual(['copy', 'retest']);
  await ok(put(unmark, 2));
  await ok(put(unmark, 2));
  await ok(put({ ...unmark, type: 'copy' }));
  expect((await seen()).entries).toEqual({});
  expect(log()).toEqual([
    { action: 'mark', by_id: 2, hash: 123, type: 'retest', old: null },
    { action: 'mark', by_id: 1, hash: 123, type: 'copy', old: null },
    { action: 'mark', by_id: 1, hash: 123, type: 'retest', old: { note: mark.note, ...created } },
    { action: 'unmark', by_id: 2, hash: 123, type: 'retest', old: { note: 'New note', ...edited } },
    { action: 'unmark', by_id: 1, hash: 123, type: 'copy', old: expect.any(Object) },
  ]);
  expect(db.prepare('SELECT by_login, at FROM marks_log WHERE id = 2').get()).toEqual({
    by_login: 'bob',
    at: created.at,
  });
  // The data repository is not written.
  expect(fixture.commits).toHaveLength(0);
});

it('never makes two people changing different marks conflict; on one mark the last write wins', async () => {
  await seed({ ...base, types: [type('retest'), type('copy')] });
  const changes = Array.from({ length: 20 }, (_, index) => ({
    ...mark,
    hash: index % 10,
    type: index < 10 ? 'retest' : 'copy',
  }));
  await Promise.all(changes.map((change, index) => ok(put(change, 1 + (index % 2)))));
  expect(Object.values((await seen()).entries).flat()).toHaveLength(20);
  // Both writers started from the same state; the second one lands while the first is under way.
  store.hooks.beforeBatch = async () => {
    await ok(put({ ...mark, hash: 1, note: 'First' }, 2));
  };
  await ok(put({ ...mark, hash: 1, note: 'Second' }));
  expect((await seen()).entries[1].at(-1)).toMatchObject({ note: 'Second', by: 1 });
  expect(log().slice(-2)).toMatchObject([
    { by_id: 2, hash: 1, old: { note: mark.note } },
    { by_id: 1, hash: 1, old: { note: 'First', by: 2 } },
  ]);
});

it('keeps an existing mark when asked to only add one, also one the editor cannot see', async () => {
  await seed({
    types: [type('retest', { roles: ['translator'] })],
    entries: { 123: [{ type: 'retest', note: 'Hidden', by: 1, at }] },
  });
  expect((await seen(2)).entries).toEqual({});
  await refused(put(mark, 2, true), 409, 'Its existing mark was kept.');
  expect((await seen()).entries[123]).toMatchObject([{ note: 'Hidden' }]);
  expect(log()).toEqual([]);
  // A repeated request of the same person (its response was lost) is not a conflict.
  await ok(put({ ...mark, hash: 5 }, 2, true));
  await ok(put({ ...mark, hash: 5 }, 2, true));
  expect((await seen()).entries[5]).toHaveLength(1);
  // Without the flag too, an editor cannot replace or remove what they cannot see, only their own.
  await refused(put(mark, 2), 409, 'Its existing mark was kept.');
  await refused(put(unmark, 2), 409, 'Its existing mark was kept.');
  expect((await seen()).entries[123]).toMatchObject([{ note: 'Hidden', by: 1 }]);
  await ok(put({ ...mark, hash: 5, note: 'Changed' }, 2));
  await ok(put({ ...unmark, hash: 5 }, 2));
  expect((await seen()).entries[5]).toBeUndefined();
  await ok(put(unmark));
  expect((await seen()).entries).toEqual({});
});

it('writes nothing for a refused change, whatever the action, flag, and account', async () => {
  const types = [
    type('open'),
    type('hidden', { roles: ['translator'] }),
    type('closed', { roles: ['editor'], languages: [] }),
    type('unused'),
  ];
  const marks: Marks = {
    types,
    entries: {
      1: types.slice(0, 3).map(({ id }) => ({ type: id, note: 'Alice', by: 1, at })),
      2: types.slice(0, 3).map(({ id }) => ({ type: id, note: 'Bob', by: 2, at })),
    },
    compendium: { 1: { kind: 'no-match', by: 1, at } },
  };
  const ids = [...types.map(({ id }) => id), 'missing'];
  const changes = [
    ...ids.flatMap((type) =>
      [1, 2, 3].flatMap((hash) => [
        { action: 'mark', hash, type, note: 'New' },
        { action: 'mark', hash, type, note: 'Bob' },
        { action: 'mark', hash, type },
        { action: 'unmark', hash, type },
      ]),
    ),
    ...ids.flatMap((id) => [
      { action: 'create-type', id, label: 'New', colour: 'red' },
      { action: 'create-type', id, label: 'TYPE OPEN', colour: 'red' },
      { action: 'edit-type', id, label: 'New', colour: 'red', scope: {} },
      { action: 'edit-type', id, label: 'TYPE OPEN', colour: 'red' },
      { action: 'remove-type', id },
      { action: 'remove-type', id, force: false },
      { action: 'remove-type', id, force: true },
    ]),
    { action: 'compendium-set', kind: 'not-needed', hashes: [1, 2] },
    { action: 'compendium-clear', hashes: [1, 2] },
  ];
  const tables = () =>
    ['mark_types', 'entry_marks', 'compendium_decisions', 'marks_log'].map((table) =>
      db.prepare(`SELECT * FROM ${table}`).all(),
    );
  const counts: Record<number, number> = {};
  const fresh = async () => {
    db.close();
    store = settingsDb('0007_entry_marks');
    db = store.db;
    fixture.env.SETTINGS_DB = store.binding;
    await seed(marks);
  };
  await fresh();
  let before = tables();
  for (const writes of ['1', undefined]) {
    fixture.env.COMPENDIUM_DECISION_WRITES = writes;
    for (const user of [1, 2, 3, 99])
      for (const change of changes)
        for (const flag of [undefined, false, true]) {
          const { status } = await put(change, user, flag);
          counts[status] = (counts[status] ?? 0) + 1;
          if (status === 200) {
            await fresh();
            before = tables();
          } else expect(tables(), JSON.stringify([user, change, flag, status])).toEqual(before);
        }
  }
  expect(Object.keys(counts)).toEqual(['200', '400', '403', '409', '503']);
});

it.each([
  { roles: [], languages: ['en'] },
  { roles: ['maintainer', 'editor'], languages: [] },
] as MarkType['scope'][])('denies mark changes when either list is empty (%j)', async (scope) => {
  const stored: Marks = {
    types: [type('retest', scope)],
    entries: { 123: [{ type: 'retest', note: 'Keep this', by: 1, at }] },
  };
  await seed(stored);
  for (const user of [1, 2]) {
    await refused(put(mark, user), 403, 'Select roles and languages');
    await refused(put(unmark, user), 403, 'Select roles and languages');
  }
  expect(await seen()).toEqual(stored);
  expect(log()).toEqual([]);
});

it('creates, edits, and scopes types, and refuses duplicates and missing ones', async () => {
  const create = {
    action: 'create-type',
    id: 'retest',
    label: 'Überprüfen',
    colour: 'amber',
    scope: { roles: ['editor'] },
  } satisfies MarkAction;
  const stamp = await ok(put(create));
  const made = { id: 'retest', label: 'Überprüfen', colour: 'amber', ...stamp };
  expect((await seen()).types).toEqual([{ ...made, scope: { roles: ['editor'], languages: [] } }]);
  await refused(put(mark, 2), 403);
  await refused(put(create), 409, 'already exists');
  await refused(put({ ...create, id: 'other', label: 'ÜBERPRÜFEN' }), 400, 'Duplicate');
  const edit = { action: 'edit-type', id: 'retest', label: 'Retest', colour: 'red' } as const;
  await ok(put({ ...edit, scope: { roles: ['editor'], languages: ['en'] } }));
  // An omitted scope stays; an empty object clears it. The creator's stamp never changes.
  await ok(put({ ...edit, label: 'RETEST' }));
  expect((await seen()).types).toEqual([
    { ...made, label: 'RETEST', colour: 'red', scope: { roles: ['editor'], languages: ['en'] } },
  ]);
  await ok(put({ ...edit, scope: {} }));
  expect((await seen()).types).toEqual([{ ...made, label: 'Retest', colour: 'red' }]);
  await ok(put({ ...create, id: 'other', label: 'Other' }));
  await refused(put({ ...edit, id: 'other' }), 400, 'Duplicate');
  await refused(put({ ...edit, id: 'missing', label: 'Missing' }), 409, 'no longer exists');
  await refused(put({ ...mark, type: 'missing' }), 409, 'no longer exists');
  await refused(put({ ...unmark, type: 'missing' }), 409, 'no longer exists');
  await refused(put({ action: 'remove-type', id: 'missing' }), 409, 'no longer exists');
  expect(log().map(({ action, type }) => `${action} ${type}`)).toEqual([
    'create-type retest',
    'edit-type retest',
    'edit-type retest',
    'edit-type retest',
    'create-type other',
  ]);
  expect(log()[1].old).toEqual({ ...made, scope: { roles: ['editor'], languages: [] } });
});

it('refuses an in-use type removal unless forced, then logs the type and every mark it had', async () => {
  const marks: Marks = {
    types: [type('retest', { roles: ['editor'], languages: ['en'] }), type('copy')],
    entries: {
      1: [
        { type: 'retest', note: 'One', by: 2, at },
        { type: 'copy', by: 2, at },
      ],
      2: [{ type: 'retest', by: 1, at }],
    },
  };
  await seed(marks);
  await refused(put({ action: 'remove-type', id: 'retest' }), 409, 'in use');
  expect(await seen()).toEqual(marks);
  expect(log()).toEqual([]);
  await ok(put({ action: 'remove-type', id: 'retest', force: true }));
  expect(await seen()).toEqual({
    types: [marks.types[1]],
    entries: { 1: [{ type: 'copy', by: 2, at }] },
  });
  const entry = { action: 'remove-type', by_id: 1, type: 'retest' };
  expect(log()).toEqual([
    { ...entry, hash: null, old: marks.types[0] },
    { ...entry, hash: 1, old: { note: 'One', by: 2, at } },
    { ...entry, hash: 2, old: { note: null, by: 1, at } },
  ]);
  await ok(put({ ...unmark, hash: 1, type: 'copy' }));
  await ok(put({ action: 'remove-type', id: 'copy' }));
  // A type removed while a mark is on its way leaves neither a mark nor a log row.
  await ok(put({ action: 'create-type', id: 'late', label: 'Late', colour: 'red' }));
  db.exec('UPDATE mark_types SET scope = NULL');
  const before = log().length;
  store.hooks.beforeBatch = () => db.exec('DELETE FROM mark_types');
  await refused(put({ ...mark, type: 'late' }), 409, 'no longer exists');
  expect(await seen()).toEqual({ types: [], entries: {} });
  expect(log()).toHaveLength(before);
});

it('sets and clears decisions idempotently without touching the marks', async () => {
  const entries = { 123: [{ type: 'retest', note: 'Retest', by: 2, at }] };
  await seed({ ...base, entries });
  const first = await ok(put(setDecision));
  const decision = { kind: 'no-match', ...first };
  const compendium = { 123: decision, 4294967295: decision };
  for (const user of [1, 2, 3, 4]) expect((await seen(user)).compendium).toEqual(compendium);
  await ok(put(setDecision));
  expect((await seen()).compendium).toEqual(compendium);
  const second = await ok(put({ ...setDecision, kind: 'not-needed', hashes: [123, 5] }));
  await ok(put(clearDecision));
  await ok(put(clearDecision));
  expect(await seen()).toEqual({
    ...base,
    entries,
    compendium: { 5: { kind: 'not-needed', ...second } },
  });
  expect(log()).toEqual([
    { action: 'compendium-set', by_id: 1, hash: 123, type: 'no-match', old: null },
    { action: 'compendium-set', by_id: 1, hash: 4294967295, type: 'no-match', old: null },
    { action: 'compendium-set', by_id: 1, hash: 123, type: 'not-needed', old: decision },
    { action: 'compendium-set', by_id: 1, hash: 5, type: 'not-needed', old: null },
    {
      action: 'compendium-clear',
      by_id: 1,
      hash: 123,
      type: 'not-needed',
      old: { kind: 'not-needed', ...second },
    },
    { action: 'compendium-clear', by_id: 1, hash: 4294967295, type: 'no-match', old: decision },
  ]);
});

it('has no limit on marks, types, or decisions, and pages long lists without losing any', async () => {
  const types = Array.from({ length: 40 }, (_, index) => type(`type-${index}`));
  db.exec('BEGIN');
  for (const { id, label } of types)
    db.prepare(
      `INSERT INTO mark_types (id, label, label_key, colour, by_id, at) VALUES (?, ?, ?, 'amber', 1, ?)`,
    ).run(id, label, label.toLowerCase(), at);
  // Notes that grow in JSON (quotes, control characters, and other scripts) count as they are sent.
  const notes = ['"'.repeat(2000), '\u0001'.repeat(2000), '漢'.repeat(2000), 'Short', null];
  for (let index = 0; index < 4000; index++)
    db.prepare('INSERT INTO entry_marks (hash, type, note, by_id, at) VALUES (?, ?, ?, 1, ?)').run(
      Math.floor(index / 2),
      `type-${index % 40}`,
      index % 10 ? `Note ${index}` : notes[(index / 10) % 5],
      at,
    );
  db.exec('COMMIT');
  const hashes = Array.from({ length: 1000 }, (_, index) => 4294967295 - index);
  for (let index = 0; index < 5; index++)
    await ok(put({ ...setDecision, hashes: hashes.map((hash) => hash - index * 1000) }));
  await ok(put({ ...mark, type: 'type-0', hash: 999999 }));
  const { marks, pages } = await read();
  expect(pages).toBeGreaterThan(2);
  expect(marks.types).toHaveLength(40);
  expect(Object.values(marks.entries).flat()).toHaveLength(4001);
  expect(Object.keys(marks.compendium!)).toHaveLength(5000);
  let after: number | null = 0;
  do {
    const text = await (await get(1, after)).text();
    // Types and decisions are read beside the first page of marks, each its own database value.
    expect(Buffer.byteLength(text)).toBeLessThan(after ? 1_100_000 : 1_500_000);
    after = (JSON.parse(text) as { next: number | null }).next;
  } while (after);
  await refused(get(1, -1), 400);
  await refused(fixture.request('/marks?after=x'), 400);
});

it('fills each page as far as the notes allow, also with the most marks a page can hold', async () => {
  await seed();
  const fill = (notes: (string | null)[]) => {
    db.exec('BEGIN; DELETE FROM entry_marks');
    const insert = db.prepare(
      `INSERT INTO entry_marks (hash, type, note, by_id, at) VALUES (?, 'retest', ?, 1, ?)`,
    );
    notes.forEach((note, hash) => insert.run(hash, note, at));
    db.exec('COMMIT');
  };
  const sizes = async () => {
    const pages: number[] = [];
    let after: number | undefined;
    do {
      const page = marksPageSchema.parse(await (await get(1, after)).json());
      pages.push(page.marks.length);
      after = page.next ?? undefined;
    } while (after);
    return pages;
  };
  /** The same rule without any row limit: as many marks as weigh at most 1 MB. */
  const expected = (notes: (string | null)[]) => {
    const pages = [0];
    let size = 0;
    for (const note of notes) {
      const weight = Buffer.byteLength(JSON.stringify(note)) + 120;
      if (size + weight > 1_000_000) {
        pages.push(0);
        size = 0;
      }
      size += weight;
      pages[pages.length - 1]++;
    }
    return pages;
  };
  // The shortest possible note: exactly 8,196 marks fit, and the next one starts a page.
  const shortest = (count: number) => Array<string>(count).fill('');
  for (const [notes, pages] of [
    [shortest(8196), [8196]],
    [shortest(8197), [8196, 1]],
    [shortest(16392), [8196, 8196]],
    [Array<null>(8065).fill(null), [8064, 1]],
  ] as const) {
    fill([...notes]);
    expect(expected([...notes])).toEqual(pages);
    expect(await sizes()).toEqual(pages);
  }
  const mixed = Array.from({ length: 12_000 }, (_, index) =>
    index % 7 ? (index % 3 ? '' : null) : '"漢x'.repeat((index * 31) % 600),
  );
  fill(mixed);
  expect(expected(mixed).length).toBeGreaterThan(2);
  expect(await sizes()).toEqual(expected(mixed));
});

it('skips and doubles no mark when marks change between two pages', async () => {
  await seed();
  const insert = db.prepare(
    `INSERT INTO entry_marks (hash, type, note, by_id, at) VALUES (?, 'retest', ?, 1, ?)`,
  );
  db.exec('BEGIN');
  for (let hash = 1; hash <= 1500; hash++) insert.run(hash, 'x'.repeat(2000), at);
  db.exec('COMMIT');
  const rows: MarkRow[] = [];
  let after: number | undefined;
  let types: MarkType[] = [];
  let pages = 0;
  let gone = 0;
  do {
    const page = marksPageSchema.parse(await (await get(1, after)).json());
    types = page.types ?? types;
    rows.push(...page.marks);
    after = page.next ?? undefined;
    if (!pages++) {
      gone = page.marks.at(-1)![0];
      expect(gone).toBeLessThan(1000);
      // One mark already read and one still to come: each edited, and each removed; and two added,
      // one of them on the entry of a removed mark. The cursor's own mark goes too.
      for (const hash of [1, 1400]) await ok(put({ ...mark, hash, note: 'Edited' }));
      for (const hash of [2, gone, 1401]) await ok(put({ ...unmark, hash }));
      for (const hash of [2, 2000]) await ok(put({ ...mark, hash, note: 'Added' }));
    }
  } while (after);
  expect(pages).toBeGreaterThan(2);
  const { entries } = marksFromRows(types, rows, []);
  const now = (await seen()).entries;
  // The removed mark that was already read stays until the next load; everything else is current.
  expect(now[gone]).toBeUndefined();
  expect(entries[gone]).toHaveLength(1);
  delete entries[gone];
  expect(entries).toEqual(now);
  expect(Object.keys(entries)).toHaveLength(1500 - 2 + 1);
  expect(Object.values(entries).every((list) => list.length === 1)).toBe(true);
  for (const [hash, note] of [
    [1, 'Edited'],
    [1400, 'Edited'],
    [2, 'Added'],
    [2000, 'Added'],
  ] as const)
    expect(entries[hash][0].note).toBe(note);
});

it('bounds input, and takes the longest note in any script', async () => {
  await seed();
  for (const change of [
    { ...mark, note: 'x'.repeat(maxMarkNoteChars + 1) },
    { ...mark, by: 99 },
    { ...mark, hash: -1 },
    { ...mark, hash: 0x100000000 },
    { action: 'create-type', id: '../bad', label: 'Test', colour: 'red' },
    { action: 'create-type', id: 'new', label: 'x'.repeat(65), colour: 'red' },
    { ...setDecision, kind: 'skip' },
    { ...setDecision, hashes: [] },
    { ...setDecision, hashes: [0x100000000] },
    { ...clearDecision, by: 99 },
  ])
    await refused(put(change), 400);
  await refused(fixture.request('/marks', 'PUT', { change: mark, revision: null }), 400);
  await refused(put({ ...mark, note: 'x'.repeat(20_000) }), 413);
  expect(log()).toEqual([]);
  const note = '漢'.repeat(maxMarkNoteChars);
  await ok(put({ ...mark, note }));
  expect((await seen()).entries[123][0].note).toBe(note);
  const quoted = `'); DROP TABLE entry_marks; -- "\\ \n\u0000`;
  await ok(put({ ...mark, note: `${quoted}.` }));
  expect((await seen()).entries[123][0].note).toBe(`${quoted}.`);
  delete fixture.env.SETTINGS_DB;
  await refused(get(), 503);
});

it(
  'runs every read, write, and the import on a real D1 database',
  { timeout: 60_000 },
  async () => {
    const runtime = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        script: 'export default { fetch: () => new Response() }',
        cf: false,
        telemetry: { enabled: false },
        d1Databases: { DB: 'marks' },
      }),
    );
    try {
      const d1 = await runtime.getD1Database('DB');
      const run = (sql: string) =>
        d1.batch(unstable_splitSqlQuery(sql).map((statement) => d1.prepare(statement)));
      await run(settingsMigration('0007_entry_marks'));
      const marks: Marks = {
        types: [
          type('retest', { roles: ['editor', 'maintainer'], languages: ['en'] }),
          type('copy'),
        ],
        entries: {
          3: [
            { type: 'retest', note: `It's "quoted"; -- \\ \n漢字 😀`, by: 2, at },
            { type: 'copy', by: 1, at: '2026-11-16T10:23:02.953Z' },
          ],
          4294967295: [{ type: 'copy', note: 'Last', by: 117818418, at }],
        },
        compendium: { 7: { kind: 'no-match', by: 1, at }, 8: { kind: 'not-needed', by: 1, at } },
      };
      const text = fileText(marks);
      const readback = async () => {
        const results = await d1.batch(readbackSql.split('; ').map((sql) => d1.prepare(sql)));
        return databaseRows(JSON.stringify(results));
      };
      // Twice: a repeated import leaves no duplicates.
      for (let round = 0; round < 2; round++) {
        await run((await importSql(text, 'test')).join('\n'));
        const rows = await readback();
        expect(differences(await fileRows(text), rows)).toEqual([]);
        expect(exportFile(rows)).toBe(text);
      }
      fixture.env.SETTINGS_DB = d1 as unknown as SettingsDatabase;
      expect(await seen()).toEqual(marks);
      expect(Object.keys((await seen(4)).entries)).toEqual(['3', '4294967295']);
      await ok(put({ ...mark, hash: 3 }, 2));
      await refused(put({ ...mark, hash: 3 }, 1, true), 409);
      await ok(put({ action: 'create-type', id: 'hidden', label: 'H', colour: 'red' }));
      await ok(
        put({
          action: 'edit-type',
          id: 'hidden',
          label: 'H',
          colour: 'red',
          scope: { roles: ['trial'] },
        }),
      );
      await ok(put({ ...mark, hash: 3, type: 'hidden' }));
      await refused(put({ ...mark, hash: 3, type: 'hidden' }, 2), 409);
      await refused(put({ ...unmark, hash: 3, type: 'hidden' }, 2), 409);
      expect((await seen()).entries[3].at(-1)).toMatchObject({ type: 'hidden', by: 1 });
      await ok(put({ action: 'remove-type', id: 'hidden', force: true }));
      await ok(put({ ...unmark, hash: 3 }));
      await ok(put({ action: 'create-type', id: 'new', label: 'New', colour: 'red' }));
      await ok(put({ action: 'edit-type', id: 'new', label: 'Newer', colour: 'red', scope: {} }));
      await refused(put({ action: 'remove-type', id: 'copy' }), 409);
      await ok(put({ action: 'remove-type', id: 'copy', force: true }));
      await ok(put(setDecision));
      await ok(put({ action: 'compendium-clear', hashes: [7] }));
      const decided = await fixture.request('/marks/decisions');
      expect(await decided.json()).toEqual({
        decisions: [
          [8, 'not-needed'],
          [123, 'no-match'],
          [4294967295, 'no-match'],
        ],
      });
      const after = await seen();
      expect(after.types.map(({ id }) => id)).toEqual(['retest', 'new']);
      expect(after.entries).toEqual({});
      // People changed marks since: a repeated import is refused as a whole, unless forced.
      await expect(run((await importSql(text, 'test')).join('\n'))).rejects.toThrow(/NOT NULL/);
      expect(await seen()).toEqual(after);
      const changed = differences(await fileRows(text), await readback());
      expect(changed.some((line) => line.includes('only in the file'))).toBe(true);
      expect(changed.some((line) => line.includes('only in the database'))).toBe(true);
      await run((await importSql(text, 'test', true)).join('\n'));
      expect(differences(await fileRows(text), await readback())).toEqual([]);
    } finally {
      await runtime.dispose();
    }
  },
);
