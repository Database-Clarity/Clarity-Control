import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  globalDocument,
  globalsInPlacePath,
  legacyEnhancedArrowGlobalId,
  removedGlobalDocument,
  type GlobalChange,
  type GlobalRecord,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import { GitHub } from '../src/github.js';
import { pendingCauseSchema, syncSchema } from '../src/globals/model.js';
import { planGlobalChange } from '../src/globals/plan.js';
import type { Access } from '../src/permissions.js';
import { blobOid, Fixture, makePrivateKey, sha, tooltip } from './fixture.js';

const id = 'g_abcdefgh';
const path = (id: string) => `globals/entries/${id}.json`;
const stamp = '2026-10-01T00:00:00Z';
const record = (name = 'Damage', kind: GlobalRecord['kind'] = 'variables', at = id) => ({
  version: 1 as const,
  id: at,
  kind,
  name,
  revision: 'r1',
  nameHistory: [],
  definitions: {
    en: { body: 'old', revision: 'r1', updatedAt: stamp, updatedBy: 'alice' },
    de: { body: 'alt', revision: 'r1', updatedAt: stamp, updatedBy: 'dan', sourceUpdatedAt: stamp },
  } as GlobalRecord['definitions'],
});
const current = {
  version: 1,
  status: 'current',
  causeIds: [],
  causeEntries: {},
  lastFailure: null,
};
const edited = (entry: GlobalRecord, edit: (next: Tooltip) => Tooltip | void): GlobalChange => {
  const base = globalDocument(entry);
  const next = structuredClone(base);
  return { id: entry.id, base, next: edit(next) ?? next };
};
const body =
  (text: string, lang: Lang = 'en') =>
  (next: Tooltip) => {
    next.text[lang] = { text, updatedAt: '2026-10-02T00:00:00Z', updatedBy: 'me' };
  };
const without = (lang: Lang) => (next: Tooltip) => {
  delete next.text[lang];
};
const named = (name: string) => (next: Tooltip) => {
  next.custom!.name = name;
};
const removed = (next: Tooltip) => removedGlobalDocument(next, stamp);
const created = (name: string, text = '+5', hash = 2, at = 'g_created0'): GlobalChange => ({
  id: at,
  base: null,
  next: {
    hash,
    custom: { name, categoryId: 'globals' },
    associated: [],
    text: { en: { text, updatedAt: stamp, updatedBy: 'me' } },
  },
});

describe('planning one global', () => {
  const at = '2026-11-01T00:00:00Z';
  const plan = (
    change: GlobalChange,
    stored: GlobalRecord | null = record(),
    access: Access = { role: 'maintainer', login: 'alice' },
  ) => planGlobalChange(change, stored, access, access.login, at, 'r2');
  const landed = (...input: Parameters<typeof plan>) => {
    const result = plan(...input);
    if ('conflict' in result) throw new Error('Unexpected conflict');
    return result;
  };

  it('stamps the edited language itself and ignores the stamps it was sent', () => {
    const result = landed(edited(record(), body('new')));
    expect(result).toMatchObject({ langs: ['en'], changed: true, structural: false });
    expect(result.entry.definitions).toEqual({
      en: { body: 'new', revision: 'r2', updatedAt: at, updatedBy: 'alice' },
      de: record().definitions.de,
    });
  });

  it('marks a translation against the English it was written from', () => {
    const stored = record();
    stored.definitions.en = {
      body: 'newer',
      revision: 'r9',
      updatedAt: '2026-10-20T00:00:00Z',
      updatedBy: 'bob',
    };
    expect(landed(edited(record(), body('neu', 'de')), stored).entry.definitions.de).toMatchObject({
      body: 'neu',
      sourceUpdatedAt: stamp,
    });
    expect(landed(edited(stored, body('neu', 'de')), stored).entry.definitions.de).toMatchObject({
      sourceRevision: 'r9',
      sourceUpdatedAt: '2026-10-20T00:00:00Z',
    });
    const both = edited(stored, (next) => {
      body('newest')(next);
      body('neu', 'de')(next);
    });
    expect(landed(both, stored).entry.definitions.de).toMatchObject({
      sourceRevision: 'r2',
      sourceUpdatedAt: at,
    });
  });

  it.each([
    ['create', created('New'), null, ['trial', 'editor', 'maintainer']],
    ['edit English', edited(record(), body('new')), record(), ['trial', 'editor', 'maintainer']],
    ['edit German', edited(record(), body('neu', 'de')), record(), ['translator', 'maintainer']],
    ['edit French', edited(record(), body('neuf', 'fr')), record(), ['maintainer']],
    ['rename', edited(record(), named('Other')), record(), ['editor', 'maintainer']],
    ['remove English', edited(record(), without('en')), record(), ['maintainer']],
    ['remove', edited(record(), removed), record(), ['maintainer']],
  ] as const)('lets the right roles %s', (_label, change, stored, roles) => {
    for (const role of ['translator', 'trial', 'editor', 'maintainer'] as const) {
      const access: Access = {
        role,
        login: 'me',
        ...(role === 'translator' && { languages: ['de'] as Lang[] }),
      };
      const run = () => landed(change, stored, access);
      if ((roles as readonly string[]).includes(role)) expect(run).not.toThrow();
      else expect(run).toThrow('Permission denied');
    }
  });

  it('comes and goes in English only', () => {
    expect(() => landed(edited(record(), without('de')))).toThrow(
      'Damage: only English can remove a global. Keep a text for de',
    );
    const german = created('New');
    german.next.text = { de: german.next.text.en! };
    expect(() => landed(german, null)).toThrow(
      'New: a global is created in English. Write the English text first',
    );
    // German text left without English can still be edited, but no other language joins it.
    const left = record();
    delete left.definitions.en;
    expect(landed(edited(left, body('neu', 'de')), left).langs).toEqual(['de']);
    expect(() => landed(edited(left, body('neuf', 'fr')), left)).toThrow('Write the English text');
    expect(landed(edited(record(), body('neuf', 'fr'))).langs).toEqual(['fr']);
  });

  describe('a translation marked as still correct', () => {
    const newer = '2026-10-20T00:00:00Z';
    const outdated = () => {
      const stored = record();
      stored.definitions.en = { body: 'newer', revision: 'r9', updatedAt: newer, updatedBy: 'bob' };
      return stored;
    };
    const mark = (stored = outdated(), source = newer): GlobalChange => ({
      ...edited(stored, () => {}),
      translationRevisions: { de: { commit: 'a'.repeat(40), sourceUpdatedAt: source } },
    });
    const german: Access = { role: 'translator', login: 'dora', languages: ['de'] };

    it('keeps its text and belongs to the saved English', () => {
      const stored = outdated();
      const result = landed(mark(), stored, german);
      expect(result).toMatchObject({ langs: ['de'], changed: true, structural: false });
      expect(result.entry.definitions).toEqual({
        en: stored.definitions.en,
        de: {
          body: 'alt',
          revision: 'r2',
          updatedAt: at,
          updatedBy: 'dora',
          sourceRevision: 'r9',
          sourceUpdatedAt: newer,
        },
      });
      // Sent again after a lost reply.
      expect(landed(mark(), result.entry, german)).toMatchObject({ changed: false });
    });

    it('is refused without the language, and for English that is not the saved one', () => {
      for (const access of [
        { role: 'translator', login: 'me', languages: ['fr'] },
        { role: 'editor', login: 'me' },
        { role: 'trial', login: 'me' },
      ] as Access[])
        expect(() => landed(mark(), outdated(), access)).toThrow('languages you can edit');
      const changed = outdated();
      changed.definitions.en!.updatedAt = '2026-10-25T00:00:00Z';
      for (const [change, stored] of [
        [mark(), changed],
        [mark(outdated(), stamp), outdated()],
        [mark(outdated(), '2027-01-01T00:00:00Z'), outdated()],
      ] as const)
        expect(() => landed(change, stored, german)).toThrow('English changed after you opened it');
    });

    it('is refused when the translation is another one, or for a restore', () => {
      const stored = outdated();
      stored.definitions.de!.body = 'anders';
      expect(() => landed(mark(), stored, german)).toThrow('the translation changed after');
      const both = mark();
      body('neu', 'de')(both.next);
      expect(() => landed(both, outdated(), german)).toThrow('the translation changed after');
      const missing = mark();
      missing.translationRevisions = { fr: missing.translationRevisions!.de };
      expect(() => landed(missing, outdated())).toThrow('the translation changed after');
      const restore = mark();
      restore.translationRevisions!.de!.restore = true;
      expect(() => landed(restore, outdated(), german)).toThrow('invalid translation revision');
      const fresh = { ...mark(), base: null };
      expect(() => landed(fresh, null)).not.toThrow();
    });
  });

  it('conflicts on the same language, a removed global, and an ID already taken', () => {
    const stored = { ...record(), revision: 'r7' };
    stored.definitions.en = { ...stored.definitions.en!, body: 'theirs' };
    expect(plan(edited(record(), body('mine')), stored)).toMatchObject({
      conflict: { id, fields: ['text.en'], entry: stored },
    });
    expect(landed(edited(record(), body('meins', 'de')), stored).entry.definitions).toMatchObject({
      en: { body: 'theirs' },
      de: { body: 'meins' },
    });
    const gone = { ...record(), tombstone: { by: 'bob', at: stamp } };
    for (const stored of [gone, null])
      expect(plan(edited(record(), body('mine')), stored)).toMatchObject({
        conflict: { fields: ['$exists'], head: null },
      });
    expect(plan(edited(record(), removed), stored)).toMatchObject({
      conflict: { fields: ['$exists'] },
    });
    expect(plan({ ...created('Other'), id }, record())).toMatchObject({
      conflict: { fields: ['$exists'] },
    });
  });

  it('accepts an exact creation or removal again after a lost reply', () => {
    const first = landed(created('New'), null);
    expect(first).toMatchObject({ changed: true, structural: true });
    expect(landed(created('New'), first.entry)).toMatchObject({ changed: false });
    const gone = landed(edited(record(), removed));
    expect(gone.entry.tombstone).toEqual({ by: 'alice', at });
    expect(landed(edited(record(), removed), gone.entry)).toMatchObject({ changed: false });
  });

  it('refuses names and texts that cannot be declared', () => {
    for (const name of ['e', 'two words', 'a'.repeat(129)])
      expect(() => landed(created(name), null)).toThrow();
    for (const text of ['a\nb', 'a // b', 'a /* b */'])
      expect(() => landed(created('New', text), null)).toThrow('cannot be stored');
    for (const text of ['', ' '])
      expect(() => landed(created('New', text, 3), null)).toThrow('write a text first');
    expect(() => landed(created('New', 'line\n)\ntitle Other (\nx', 3), null)).toThrow(
      'cannot be stored',
    );
    expect(() => landed(created('New', 'x'.repeat(8_193)), null)).toThrow('longer than 8192');
    const textless = created('New');
    textless.next.text = {};
    expect(() => landed(textless, null)).toThrow('New: write a text first');
    for (const text of ['#New', '5 + #{New}'])
      expect(() => landed(created('New', text), null)).toThrow('New: a variable cannot use itself');
    expect(() => landed(created('New', 'New #Newer', 2), null)).not.toThrow();
    // A rename can make a text its own user.
    const user = record();
    user.definitions.en!.body = '#Other';
    expect(() => landed(edited(user, named('Other')), user)).toThrow('cannot use itself');
    const often = { ...record(), nameHistory: Array(32).fill({ name: 'Old', revision: 'r0', at: stamp, by: 'bob' }) };
    expect(() => landed(edited(often, named('Other')), often)).toThrow(
      'Damage was already renamed 32 times. Keep this name, or create a new global',
    );
    const arrow = record('e', 'variables', legacyEnhancedArrowGlobalId);
    expect(() => landed(edited(arrow, body('x')), arrow)).toThrow('protected');
    expect(landed(edited(arrow, removed), arrow).entry.tombstone).toBeDefined();
  });

  it('stores one long text in every language, and refuses only what a file cannot hold', () => {
    const fill = (lang: Lang[]) => (next: Tooltip) => {
      for (const one of lang) body('x'.repeat(8_000), one)(next);
    };
    expect(() =>
      landed(edited(record(), fill(['en', 'de', 'fr', 'es', 'it', 'ja', 'ru']))),
    ).not.toThrow();
    expect(() =>
      landed(edited(record(), fill(['en', 'de', 'fr', 'es', 'it', 'ja', 'ru', 'pl', 'ko']))),
    ).toThrow('too long');
  });
});

describe('globals in a save', () => {
  let key: string;
  let f: Fixture;
  beforeAll(async () => {
    key = await makePrivateKey();
  });
  beforeEach(() => {
    f = new Fixture(key);
    f.moveData({
      '.publisher/PIN': { publisherVersion: 1 },
      [globalsInPlacePath]: {
        state: 'active',
        destination: f.env.LIVE_BRANCH,
        legacyData: sha(1),
        legacyLive: sha(2),
        migratedLive: sha(2),
      },
      'globals/sync.json': current,
      [path(id)]: record(),
      [path('g_other000')]: record('Other', 'titles', 'g_other000'),
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const save = async (globals: GlobalChange[], next?: Tooltip, user = 1) => {
    const response = await f.request(
      '/save',
      'POST',
      {
        changes: next ? [{ hash: next.hash, base: tooltip(), next }] : [],
        globals,
        message: 'Save both',
      },
      user,
    );
    return { status: response.status, body: await response.json() };
  };

  it('lands tooltips and globals as one commit of the person, with one pending cause each', async () => {
    const before = f.dataHead;
    const result = await save(
      [
        edited(record(), (next) => {
          body('new')(next);
          body('neu', 'de')(next);
        }),
        edited(record('Other', 'titles', 'g_other000'), body('Title')),
      ],
      tooltip('mine'),
    );
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    expect(f.commits).toHaveLength(1);
    expect(f.commits[0]).toMatchObject({
      author: { name: 'alice' },
      message:
        'Save both\n\nClarity-Changed: 123=en\nClarity-Globals: g_abcdefgh=en,de;g_other000=en',
    });
    expect(result.body).toMatchObject({
      commit: f.dataHead,
      tooltips: [{ hash: 123 }],
      globals: [f.current()[path(id)], f.current()[path('g_other000')]],
    });
    expect(f.current()['tooltips/123.json']).toEqual(tooltip('mine'));
    const sync = syncSchema.parse(f.current()['globals/sync.json']);
    expect(Object.values(sync.causeEntries)).toEqual([id, 'g_other000']);
    const causes = sync.causeIds.map((cause) =>
      pendingCauseSchema.parse(f.current()[`globals/causes/${cause}.json`]),
    );
    expect(causes).toMatchObject([
      {
        lang: null,
        by: 'alice',
        expectedHead: before,
        before: { blob: blobOid(record()), revision: 'r1' },
        after: { blob: blobOid(f.current()[path(id)]) },
      },
      { lang: 'en', globalId: 'g_other000' },
    ]);
  });

  it('keeps the pending changes of earlier saves', async () => {
    await save([edited(record(), body('one'))]);
    await save([edited(f.current()[path(id)] as GlobalRecord, body('two'))]);
    expect(f.commits[1]).toMatchObject({
      message: 'Save both\n\nClarity-Changed: none\nClarity-Globals: g_abcdefgh=en',
    });
    expect(syncSchema.parse(f.current()['globals/sync.json']).causeIds).toHaveLength(2);
  });

  it('writes nothing when one row is refused, and names that row', async () => {
    const head = f.dataHead;
    const global = edited(record(), body('a // b'));
    expect(await save([global], tooltip('mine'))).toMatchObject({
      status: 422,
      body: { details: { global: id } },
    });
    for (const [text, message] of [
      ['1.#{g}', 'Damage (en): '],
      ['import main from global', 'Damage (en): Use a shared export by name'],
      ['5 #Damage', 'Damage: a variable cannot use itself'],
    ])
      expect(await save([edited(record(), body(text!))], tooltip('mine'))).toMatchObject({
        status: 422,
        body: { error: expect.stringContaining(message!), details: { global: id } },
      });
    const bad = tooltip('1.#{g}');
    expect(await save([edited(record(), body('new'))], bad)).toMatchObject({
      status: 422,
      body: { details: { hash: 123 } },
    });
    expect(await save([edited(record(), body('new'))], undefined, 4)).toEqual({
      status: 403,
      body: { error: 'Permission denied', details: { global: id } },
    });
    expect(f.dataHead).toBe(head);
    expect((await save([], tooltip('mine'))).status).toBe(200);
  });

  it('answers with every conflict of both kinds and writes nothing', async () => {
    const theirs = record();
    theirs.definitions.en!.body = 'theirs';
    f.moveData({ 'tooltips/123.json': tooltip('theirs'), [path(id)]: theirs });
    const head = f.dataHead;
    const result = await save(
      [
        edited(record(), body('mine')),
        edited(record('Other', 'titles', 'g_other000'), body('fine')),
      ],
      tooltip('mine'),
    );
    expect(result).toMatchObject({
      status: 409,
      body: {
        conflicts: [{ hash: 123 }],
        globalConflicts: [{ id, fields: ['text.en'], entry: theirs }],
      },
    });
    expect(result.body.globalConflicts).toHaveLength(1);
    expect(f.dataHead).toBe(head);
  });

  it('merges again when the head moved during the save', async () => {
    const theirs = record();
    theirs.definitions.de = { ...theirs.definitions.de!, body: 'ihres' };
    f.beforePatch = () => {
      f.beforePatch = undefined;
      f.moveData({ [path(id)]: theirs });
    };
    expect((await save([edited(record(), body('mine'))], tooltip('mine'))).status).toBe(200);
    expect(f.current()[path(id)]).toMatchObject({
      definitions: { en: { body: 'mine' }, de: { body: 'ihres' } },
    });
    expect(f.current()['tooltips/123.json']).toEqual(tooltip('mine'));
  });

  it('sends names, removals, and a full pending list to the publisher', async () => {
    const head = f.dataHead;
    const staged = {
      status: 409,
      body: { error: 'This save lands through the publisher', details: { stage: true } },
    };
    for (const change of [
      created('New'),
      edited(record(), named('Renamed')),
      edited(record(), removed),
      edited(record(), without('en')),
    ])
      expect(await save([change], tooltip('mine'))).toEqual(staged);
    expect(f.dataHead).toBe(head);
    const causeIds = Array.from({ length: 32 }, (_, n) => `cause${n}`);
    f.moveData({
      'globals/sync.json': {
        ...current,
        status: 'sync-pending',
        causeIds,
        causeEntries: Object.fromEntries(causeIds.map((cause) => [cause, id])),
      },
    });
    expect(await save([edited(record(), body('new'))])).toEqual(staged);
  });

  it('waits for the publisher that can land globals, and never takes a library document', async () => {
    f.moveData({ 'tooltips/2.json': { ...tooltip(), hash: 2 } });
    const library = await f.request('/save', 'POST', {
      changes: [{ hash: 2, base: { ...tooltip(), hash: 2 }, next: { ...tooltip('x'), hash: 2 } }],
      message: 'Raw',
    });
    expect(library.ok).toBe(false);
    f.moveData({ '.publisher/PIN': { capabilities: [] } });
    expect((await save([edited(record(), body('new'))], tooltip('mine'))).status).toBe(503);
    f.moveData({
      '.publisher/PIN': { publisherVersion: 1 },
      [globalsInPlacePath]: { ...(f.current()[globalsInPlacePath] as object), state: 'hold' },
    });
    expect((await save([edited(record(), body('new'))], tooltip('mine'))).status).toBe(503);
    expect(f.commits).toHaveLength(0);
  });

  it('refuses more globals than a direct save can hold before it reads them', async () => {
    const globals = Array.from({ length: 33 }, (_, n) => created(`New${n}`, '1', 2, `g_created${n}`));
    expect((await save(globals)).status).toBe(400);
    expect((await save(globals.slice(1))).body.details).toEqual({ stage: true });
  });

  it.each([1, 2, 3])('refuses deleting compatibility library %i', async (hash) => {
    const user = { id: 1, login: 'alice' };
    const library = `tooltips/${hash}.json`;
    const member = `schedule/batches/B/${library}`;
    f.moveData({ [library]: { ...tooltip(), hash }, [member]: {} });
    const github = new GitHub(f.env);
    await expect(
      github.commit(f.dataHead, {}, 'Delete', user, { deletions: [library] }),
    ).rejects.toMatchObject({ status: 409 });
    await github.commit(f.dataHead, {}, 'Remove member', user, { deletions: [member] });
    expect(f.current()[member]).toBeUndefined();
  });

  const read = async (route: string, user = 1, method = 'GET', input?: unknown) => {
    const response = await f.request(route, method, input, user);
    return { status: response.status, body: await response.json() };
  };
  it('lists entry history and reads a historical record for restore', async () => {
    const commit = f.dataHead;
    const list = await read(`/globals/${id}/history`, 4);
    expect(list.body.value).toMatchObject({ head: commit, page: 1, commits: [{ commit: sha(1) }] });
    expect(await read(`/globals/${id}/history?commit=${commit}`, 3)).toEqual({
      status: 200,
      body: { kind: 'ok', value: { head: commit, commit, entry: record() } },
    });
    expect((await read(`/globals/${id}/history?commit=${sha(77)}`)).status).toBe(404);
    expect((await read(`/globals/${id}/history?other=1`)).body.kind).toBe('invalid');
    expect((await read(`/globals/${id}/history`, 99)).body.kind).toBe('forbidden');
  });

  it('asks a tab from before this save to reload, and writes nothing', async () => {
    const head = f.dataHead;
    const old = [
      ['/globals', 'POST'],
      [`/globals/${id}/body`, 'POST'],
      [`/globals/${id}/rename`, 'POST'],
      [`/globals/${id}/remove`, 'POST'],
      [`/globals/${id}`, 'GET'],
    ] as const;
    for (const [route, method] of old)
      expect(await read(route, 1, method, method === 'POST' ? { mutation: {} } : undefined)).toEqual(
        {
          status: 410,
          body: {
            kind: 'invalid',
            message: 'The site was updated. Reload the page to save; your draft is kept.',
          },
        },
      );
    expect(f.dataHead).toBe(head);
  });
});
