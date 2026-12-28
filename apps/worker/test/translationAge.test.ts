import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  firstEnglishChange,
  globalDocument,
  globalsInPlacePath,
  globalsInPlacePublishContract,
  publishableHash,
  removedLinesPath,
  type GlobalChange,
  type GlobalRecord,
  type RemovedLine,
  type Tooltip,
} from '@clarity/core';
import { planGlobalChange } from '../src/globals/plan.js';
import { refuseBatchUses } from '../src/translationAge.js';
import { translationRoots } from '../src/translationPublish.js';
import { Fixture, makePrivateKey, sha, tooltip } from './fixture.js';

vi.mock('../../../config/publisher.json', () => ({ default: { enabled: true } }));

const opId = '01K95H00000000000000000001';
const now = [...opId.slice(0, 10)].reduce(
  (value, character) => value * 32 + '0123456789ABCDEFGHJKMNPQRSTVWXYZ'.indexOf(character),
  0,
);
const iso = (at: number) => new Date(at).toISOString();
const old = iso(now - 10 * 24 * 60 * 60_000);
let key: string;
let f: Fixture;
beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now });
  f = new Fixture(key);
  f.env.PUBLISH_SIGNING_KEY = generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const fence = (on: boolean) => ({
  state: 'active',
  destination: f.env.LIVE_BRANCH,
  legacyData: sha(1),
  legacyLive: sha(2),
  migratedLive: sha(2),
  ...(on && { translationAge: true }),
});
const removed = (lines: RemovedLine[]) => ({
  version: 1,
  destination: f.env.LIVE_BRANCH,
  lines,
});
const line: RemovedLine = { kind: 'tooltip', hash: 200, name: 'Info', removedAt: old, kept: { de: 'x' } };
const shared: RemovedLine = {
  kind: 'variables',
  id: 'g_removed000',
  name: 'Gone',
  removedAt: old,
  kept: { de: '5' },
};
const text = (body: string, updatedAt = old, sourceUpdatedAt?: string) => ({
  text: body,
  updatedAt,
  updatedBy: 'alice',
  ...(sourceUpdatedAt && { sourceUpdatedAt }),
});
const doc = (en: string, de?: string, hash = 123): Tooltip => ({
  hash,
  associated: [],
  text: { en: text(en), ...(de !== undefined && { de: text(de, old, old) }) },
});
const edited = (base: Tooltip, lang: 'en' | 'de', body: string, at = iso(now)): Tooltip => ({
  ...base,
  text: {
    ...base.text,
    [lang]: text(body, at, lang === 'en' ? undefined : base.text.en!.updatedAt),
  },
});
const save = async (
  base: Tooltip | null,
  next: Tooltip,
  extra: object = {},
  more: { hash: number; base: Tooltip | null; next: Tooltip }[] = [],
) => {
  const response = await f.request('/save', 'POST', {
    changes: [...more, { hash: next.hash, base, next }],
    message: 'Edit',
    ...extra,
  });
  return { status: response.status, body: await response.json() };
};
const stored = (hash = 123) => f.current()[`tooltips/${hash}.json`] as Tooltip;

describe('when English changed', () => {
  const start = (on: boolean, base: Tooltip) =>
    f.moveData({
      [globalsInPlacePath]: fence(on),
      '.publisher/PIN': { publisherVersion: 1 },
      'tooltips/123.json': base,
    });

  it('is recorded by the server at the save, whatever a tab sends', async () => {
    const base = doc('Damage.', 'Schaden.');
    start(true, base);
    const next = edited(base, 'en', 'More damage.');
    next.text.en!.replaced = { [old]: iso(0) };
    expect((await save(base, next)).status).toBe(200);
    expect(stored().text.en!.replaced).toEqual({ [old]: iso(now) });
  });

  it.each([
    ['a markup-only edit', '<solar/>Scorch', '<solar Scorch />', {}],
    ['"No change in meaning"', 'Damage.', 'Damages.', { noTranslationImpact: true }],
  ])('is not recorded for %s', async (_label, before, after, extra) => {
    const base = doc(before, 'Schaden.');
    start(true, base);
    expect((await save(base, edited(base, 'en', after, old), extra)).status).toBe(200);
    expect(stored().text.en!.text).toBe(after);
    expect(stored().text.en!.replaced).toBeUndefined();
  });

  it('is no conflict for a tab with older code, which drops the record', async () => {
    const base = doc('Damage.', 'Schaden.');
    start(true, {
      ...base,
      text: { ...base.text, en: { ...base.text.en!, replaced: { [iso(0)]: old } } },
    });
    expect((await save(base, edited(base, 'en', 'More damage.'))).status).toBe(200);
    expect(stored().text.en!.replaced).toMatchObject({ [old]: iso(now) });
    // English that somebody else changed still conflicts.
    expect((await save(base, edited(base, 'en', 'Other damage.'))).status).toBe(409);
  });

  it('is no conflict for older code where only the markup of English changed meanwhile', async () => {
    const seen = doc('<solar/>Scorch', 'Schaden.');
    const replaced = { [iso(0)]: old };
    start(true, {
      ...seen,
      text: { ...seen.text, en: { ...seen.text.en!, text: '<solar Scorch />', replaced } },
    });
    expect((await save(seen, edited(seen, 'de', 'Mehr Schaden.'))).status).toBe(200);
    expect(stored().text.de!.text).toBe('Mehr Schaden.');
    expect(stored().text.en).toMatchObject({ text: '<solar Scorch />', updatedAt: old, replaced });
  });

  it.each(['cleared', 'removed'])('is still known after English was %s and written again', async (how) => {
    const day = 24 * 60 * 60_000;
    const base = doc('Damage.', 'Schaden.');
    // The translation has been behind since 60 days ago.
    const changed = iso(now - 60 * day);
    base.text.en = { ...text('More damage.', changed), replaced: { [iso(now - 200 * day)]: changed } };
    base.text.de!.sourceUpdatedAt = iso(now - 200 * day);
    start(true, base);
    f.moveData({
      'live/pushed.json': { 123: 'a'.repeat(64) },
      'live/tooltips/123.json': base,
    });
    const gone = structuredClone(base);
    if (how === 'removed') delete gone.text.en;
    else gone.text.en = text('', iso(now));
    const first = await save(base, gone);
    expect(first, JSON.stringify(first)).toMatchObject({ status: 200 });
    // The reply was lost, and the tab sends the same again.
    const { dataHead } = f;
    expect(await save(base, gone)).toMatchObject({ status: 200 });
    expect(f.dataHead).toBe(dataHead);
    vi.setSystemTime(now + 1000);
    const empty = stored();
    const back = { ...empty, text: { ...empty.text, en: text('New damage.', iso(now + 1000)) } };
    expect((await save(empty, back)).status).toBe(200);
    expect(firstEnglishChange(stored().text.en, stored().text.de!.sourceUpdatedAt)).toBe(
      Date.parse(changed),
    );
  });

  it('ends for a translation that is still correct', async () => {
    const base = doc('More damage.', 'Schaden.');
    base.text.en!.updatedAt = iso(now - 1000);
    base.text.en!.replaced = { [old]: iso(now - 1000) };
    start(true, base);
    const next = structuredClone(base);
    next.text.de = { ...base.text.de!, updatedAt: iso(now), sourceUpdatedAt: iso(now - 1000) };
    const response = await f.request('/save', 'POST', {
      changes: [
        {
          hash: 123,
          base,
          next,
          translationRevisions: {
            de: { commit: f.dataHead, sourceUpdatedAt: iso(now - 1000) },
          },
        },
      ],
      message: 'Still correct',
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(stored().text.de!.sourceUpdatedAt).toBe(stored().text.en!.updatedAt);
    expect(stored().text.en!.replaced).toEqual({ [old]: iso(now - 1000) });
  });

  it('stays unrecorded while the rule is off, and keeps an older record', async () => {
    const base = doc('Damage.', 'Schaden.');
    start(false, base);
    const next = edited(base, 'en', 'More damage.');
    next.text.en!.replaced = { [old]: iso(now) };
    expect((await save(base, next)).status).toBe(200);
    expect(stored()).toEqual(edited(base, 'en', 'More damage.'));
    const before = structuredClone(stored());
    before.text.en!.replaced = { [old]: iso(now) };
    f.moveData({ 'tooltips/123.json': before });
    expect((await save(before, edited(before, 'en', 'Even more.', iso(now + 1)))).status).toBe(200);
    expect(stored().text.en!.replaced).toEqual({ [old]: iso(now) });
  });

  it('is recorded for a shared text, except for other markup on the same words', () => {
    const record: GlobalRecord = {
      version: 1,
      id: 'g_shared0000',
      kind: 'titles',
      name: 'Shared',
      revision: 'r0',
      definitions: {
        en: { body: '<solar/>Scorch', revision: 'r0', updatedAt: old, updatedBy: 'alice' },
      },
      nameHistory: [],
    };
    const change = (body: string): GlobalChange => {
      const base: Tooltip = {
        hash: 3,
        associated: [],
        custom: { name: 'Shared', categoryId: 'globals' },
        text: { en: text('<solar/>Scorch') },
      };
      return { id: record.id, base, next: { ...base, text: { en: text(body) } } };
    };
    const plan = (body: string, on: boolean) => {
      const result = planGlobalChange(
        change(body), record, { role: 'maintainer', login: 'alice' }, 'alice', iso(now), 'r1', {},
        on ? { lines: [] } : undefined,
      );
      if ('conflict' in result) throw new Error('conflict');
      return result.entry.definitions.en!;
    };
    expect(plan('More damage', true)).toMatchObject({
      updatedAt: iso(now),
      replaced: { [old]: iso(now) },
    });
    expect(plan('<solar Scorch />', true)).toMatchObject({ body: '<solar Scorch />', updatedAt: old });
    expect(plan('<solar Scorch />', true).replaced).toBeUndefined();
    expect(plan('More damage', false).replaced).toBeUndefined();
    expect(plan('<solar Scorch />', false).updatedAt).toBe(iso(now));
  });

  it.each([true, false])('is still known after English of a shared text left and came back (rule %s)', (on) => {
    const day = 24 * 60 * 60_000;
    const [source, changed] = [iso(now - 200 * day), iso(now - 60 * day)];
    const stamp = { body: 'Damage', revision: 'r0', updatedBy: 'alice' };
    const plan = (stored: GlobalRecord, change: (next: Tooltip) => void, at: number, age = on) => {
      const base = globalDocument(stored);
      const next = structuredClone(base);
      change(next);
      const result = planGlobalChange(
        { id: stored.id, base, next }, stored, { role: 'maintainer', login: 'alice' }, 'alice',
        iso(at), 'r1', {}, age ? { lines: [] } : undefined,
      );
      if (!('entry' in result)) throw new Error('conflict');
      return result.entry;
    };
    const gone = plan(
      {
        version: 1, id: 'g_shared0000', kind: 'titles', name: 'Shared', revision: 'r0', nameHistory: [],
        definitions: {
          en: { ...stamp, updatedAt: changed, replaced: { [source]: changed } },
          de: { ...stamp, updatedAt: source, sourceUpdatedAt: source },
        },
      },
      (next) => delete next.text.en,
      now,
    );
    expect(gone.definitions.en).toBeUndefined();
    const back = plan(gone, (next) => (next.text.en = text('New damage', iso(now + 1000))), now + 1000);
    expect(back.removedEnglish).toBeUndefined();
    expect(back.definitions.en!.replaced).toEqual(
      on
        ? { [source]: changed, [changed]: iso(now), [iso(now)]: iso(now + 1000) }
        : undefined,
    );
    if (!on) expect(gone.removedEnglish).toBeUndefined();
    // The rule was switched off in between: what was recorded stays.
    if (on)
      expect(
        plan(gone, (next) => (next.text.en = text('New damage', iso(now + 1000))), now + 1000, false)
          .definitions.en!.replaced,
      ).toEqual(gone.removedEnglish!.replaced);
    if (on) expect(firstEnglishChange(back.definitions.en, source)).toBe(Date.parse(changed));
  });
});

describe('exported lines', () => {
  const line = (name: string, words = 'Line') => `Text.\nexport ${name} (\n${words}\n)`;

  it.each([false, true])('come and go in English only (age rule %s)', async (on) => {
    const base = doc(line('Info'), line('Info', 'Zeile'));
    f.moveData({ [globalsInPlacePath]: fence(on), 'tooltips/123.json': base });
    const head = f.dataHead;
    for (const [body, message] of [
      ['Nur Text.', 'English still has the exported line Info. Keep "export Info"'],
      [line('Auskunft', 'Zeile'), 'English has no exported line Auskunft'],
      [`${line('Info', 'Zeile')}\nexport Mehr (\nx\n)`, 'English has no exported line Mehr'],
    ] as const)
      expect(await save(base, edited(base, 'de', body))).toMatchObject({
        status: 422,
        body: { error: expect.stringContaining(`Tooltip 123 (de): ${message}`), details: { hash: 123 } },
      });
    expect(f.dataHead).toBe(head);
    expect((await save(base, edited(base, 'de', line('Info', 'Andere Zeile')))).status).toBe(200);
    // English gives the line a new name; the translation follows in a later save.
    const german = stored();
    expect((await save(german, edited(german, 'en', line('Detail')))).status).toBe(200);
    const behind = stored();
    expect(behind.text.de!.text).toBe(line('Info', 'Andere Zeile'));
    // Left as it was, the old line does not stand in the way of another edit.
    expect(
      (await save(behind, edited(behind, 'de', line('Info', 'Dritte Zeile')))).status,
    ).toBe(200);
    const last = stored();
    expect((await save(last, edited(last, 'de', line('Detail', 'Zeile')))).status).toBe(200);
  });

  it('are compared with the saved English, not with the one the translator had open', async () => {
    const seen = doc(line('Info'), 'Text.');
    const head = edited(seen, 'en', line('Detail'), iso(now - 1000));
    f.moveData({ [globalsInPlacePath]: fence(false), 'tooltips/123.json': head });
    expect((await save(seen, edited(seen, 'de', line('Info', 'Zeile')))).body.error).toContain(
      'English has no exported line Info',
    );
    expect((await save(seen, edited(seen, 'de', line('Detail', 'Zeile')))).status).toBe(200);
  });
});

describe('a broken rule file', () => {
  it.each([
    ['with an unknown state', { state: 'on' }],
    ['with another switch', { translationAge: 'yes' }],
    ['with the rule on for another LIVE branch', { destination: 'other' }],
    ['that is empty', null],
  ])('stops a save: %s', async (_label, broken) => {
    const base = doc('Damage.', 'Schaden.');
    f.moveData({
      [globalsInPlacePath]: broken && { ...fence(true), ...broken },
      'tooltips/123.json': base,
    });
    const head = f.dataHead;
    expect(await save(base, edited(base, 'de', 'Mehr Schaden.'))).toMatchObject({
      status: 502,
      body: { error: `Invalid repository file: ${globalsInPlacePath}` },
    });
    expect(f.dataHead).toBe(head);
  });

  it.each([
    ['no removed lines yet', undefined, 200],
    ['a broken list of removed lines', { version: 1 }, 502],
  ])('%s', async (_label, list, status) => {
    const base = doc('Damage.', 'Schaden.');
    f.moveData({
      [globalsInPlacePath]: fence(true),
      ...(list && { [removedLinesPath]: list }),
      'tooltips/123.json': base,
    });
    expect((await save(base, edited(base, 'de', 'Mehr Schaden.'))).status).toBe(status);
  });
});

describe('a new use of a removed line', () => {
  const start = (documents: Tooltip[], lines = [line, shared]) =>
    f.moveData({
      [globalsInPlacePath]: fence(true),
      '.publisher/PIN': { publisherVersion: 1 },
      [removedLinesPath]: removed(lines),
      ...Object.fromEntries(documents.map((value) => [`tooltips/${value.hash}.json`, value])),
    });
  const source = doc('No line.', 'Quelle.', 200);

  it.each([
    ['en', 'import Info from 200', 'Info'],
    ['de', 'import Info from 200', 'Info'],
    ['de', 'Wert #{Gone}', 'Gone'],
  ] as const)('is refused at the save in %s: %s', async (lang, body, name) => {
    const base = doc('Damage.', 'Schaden.');
    start([base, source]);
    const head = f.dataHead;
    const refused = await save(base, edited(base, lang, body));
    expect(refused.status).toBe(422);
    expect(refused.body).toEqual({
      error: `Tooltip 123${lang === 'en' ? '' : ' (de)'} uses ${name}, which was removed in English. Remove it from the text.`,
      details: { hash: 123 },
    });
    expect(f.dataHead).toBe(head);
  });

  it('is refused beside a global that only claims to have the name', async () => {
    const base = doc('Damage.', 'Schaden.');
    start([base]);
    const record: GlobalRecord = {
      version: 1,
      id: 'g_abcdefgh',
      kind: 'variables',
      name: 'Damage',
      revision: 'r1',
      nameHistory: [],
      definitions: { en: { body: '5', revision: 'r1', updatedAt: old, updatedBy: 'bob' } },
    };
    f.moveData({
      'globals/entries/g_abcdefgh.json': record,
      'globals/sync.json': {
        version: 1,
        status: 'current',
        causeIds: [],
        causeEntries: {},
        lastFailure: null,
      },
    });
    const claimed = globalDocument(record);
    claimed.custom!.name = 'Gone';
    const refused = await save(base, edited(base, 'de', 'Wert #{Gone}'), {
      globals: [{ id: record.id, base: claimed, next: claimed }],
    });
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ details: { hash: 123 } });
  });

  it('is no new use where the saved text has it, or English has the line again', async () => {
    const base = doc('Damage.', 'import Info from 200');
    start([base, source]);
    expect((await save(base, edited(base, 'de', 'Mehr\nimport Info from 200'))).status).toBe(200);

    const plain = doc('Damage.', 'Schaden.');
    const again = doc('export Info (\nLine\n)', 'Quelle.', 200);
    start([plain, again]);
    expect((await save(plain, edited(plain, 'de', 'import Info from 200'))).status).toBe(200);

    // Written again by the same save.
    start([plain, source]);
    const restored = edited(source, 'en', 'export Info (\nLine\n)');
    expect(
      (await save(plain, edited(plain, 'de', 'import Info from 200'), {}, [
        { hash: 200, base: source, next: restored },
      ])).status,
    ).toBe(200);
  });

  it('is refused where only the outdated text of the same save still has the line', async () => {
    const plain = doc('Damage.', 'Schaden.');
    // English lost the line after this tab opened tooltip 200.
    start([plain, source]);
    const seen = {
      ...source,
      text: { ...source.text, en: text('export Info (\nLine\n)', iso(now - 11 * 24 * 60 * 60_000)) },
    };
    const refused = await save(plain, edited(plain, 'de', 'import Info from 200'), {}, [
      { hash: 200, base: seen, next: edited(seen, 'de', 'Neue Quelle.') },
    ]);
    expect(refused.status).toBe(422);
    expect(refused.body).toMatchObject({ details: { hash: 123 } });
    expect(stored().text.de!.text).toBe('Schaden.');
  });

  it('costs no request for a save without one', async () => {
    const base = doc('Damage.', 'Schaden.');
    const count = async (on: boolean) => {
      f = new Fixture(key);
      f.moveData({
        [globalsInPlacePath]: fence(on),
        ...(on && { [removedLinesPath]: removed([line, shared]) }),
        'tooltips/123.json': base,
      });
      const before = f.subrequests;
      expect((await save(base, edited(base, 'de', 'Mehr Schaden.'))).status).toBe(200);
      return f.subrequests - before;
    };
    expect(await count(true)).toBe(await count(false));
  });

  it('is refused in a batch, unless the batch writes the line again', () => {
    const base = doc('Damage.', 'Schaden.');
    const next = edited(base, 'de', 'import Info from 200');
    const rule = { lines: [line], saved: () => [source] };
    const change = { before: base, after: next };
    expect(() => refuseBatchUses(rule, [change], {})).toThrow(
      'Tooltip 123 (de) uses Info, which was removed in English. Remove it from the text.',
    );
    const restored = edited(source, 'en', 'export Info (\nLine\n)');
    refuseBatchUses(rule, [change, { before: source, after: restored }], {});
    refuseBatchUses(rule, [{ before: next, after: next }], {});
  });

  it('sends a shared text that gains one to the publisher, which decides', () => {
    const entry = (de?: string): GlobalRecord => ({
      version: 1, id: 'g_shared0000', kind: 'titles', name: 'Shared', revision: 'r0', nameHistory: [],
      definitions: {
        en: { body: 'Damage', revision: 'r0', updatedAt: old, updatedBy: 'alice' },
        ...(de && { de: { body: de, revision: 'r0', updatedAt: old, updatedBy: 'alice', sourceUpdatedAt: old } }),
      },
    });
    const base: Tooltip = {
      hash: 3, associated: [], custom: { name: 'Shared', categoryId: 'globals' },
      text: { en: text('Damage'), de: text('Schaden', old, old) },
    };
    const plan = (body: string) => {
      const result = planGlobalChange(
        { id: 'g_shared0000', base, next: edited(base, 'de', body) },
        entry('Schaden'), { role: 'maintainer', login: 'alice' }, 'alice', iso(now), 'r1', {},
        { lines: [shared] },
      );
      return 'structural' in result && result.structural;
    };
    expect(plan('Wert #{Gone}')).toBe(true);
    expect(plan('Mehr Schaden')).toBe(false);
  });
});

describe('the publisher that knows the rule', () => {
  const contract = `/publish?contract=${globalsInPlacePublishContract}`;
  it.each([
    [false, 3, 202],
    [false, 4, 202],
    [true, 3, 409],
    [true, 4, 202],
  ])('rule on %s, version %i: %i', async (on, publisherVersion, status) => {
    f.moveData({
      [globalsInPlacePath]: fence(on),
      '.publisher/PIN': { publisherVersion, capabilities: ['scheduledBatches'] },
    });
    const response = await f.request(contract, 'POST', {
      opId,
      hashes: [123],
      expected: { 123: await publishableHash(tooltip(), f.aliases) },
    });
    expect(response.status, await response.clone().text()).toBe(status);
    if (status === 409)
      expect((await response.json()).error).toBe(
        'Update the installed publisher before publishing.',
      );
    const files = [
      { sha: sha(1), value: { publisherVersion } },
      { sha: sha(2), value: fence(on) },
      { sha: sha(3), value: { destination: f.env.LIVE_BRANCH, liveCommit: sha(4), roots: {} } },
    ];
    expect(!!translationRoots(files, f.env.LIVE_BRANCH)).toBe(status === 202);
  });
});
