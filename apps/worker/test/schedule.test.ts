import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  contentHash,
  firstEnglishChange,
  publishMonth,
  translationStateOf,
  inactiveRemovalHash,
  usesEnglishFallback,
  numberValues,
  type Tooltip,
} from '@clarity/core';
import {
  activate,
  boundTranslationSources,
  compose,
  resolveActivation,
  approvedDigest,
  batchIntentDigest,
  batchPublishPayloadSchema,
  batchSchema,
  changedFields,
  dueSchema,
  nowMinute,
  scheduleIndexSchema,
  type Batch,
  type BatchMember,
} from '@clarity/core/schedule';
import publisherConfig from '../../../config/publisher.json';
import scheduledConfig from '../../../config/scheduled.json';
import worker from '../src/index.js';
import { eventArchivePath, newUlid, switches } from '../src/schedule/store.js';
import { scheduleTick } from '../src/schedule/lifecycle.js';
import { config, Fixture, makePrivateKey, tooltip } from './fixture.js';

// Response bodies are read loosely; their shapes are asserted field by field.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

const ID = '01K95H00000000000000000B01';
const OTHER = '01K95H00000000000000000B02';
const dir = (id = ID) => `schedule/batches/${id}`;
const batchPath = (id = ID) => `${dir(id)}/batch.json`;
const memberPath = (hash = 123, id = ID) => `${dir(id)}/tooltips/${hash}.json`;
const alice = { id: 1, login: 'alice' };
const pin = { publisherVersion: 1 };
// A names-only PIN that lacks later names (an older publisher) reads as version 0.
const oldPin = { capabilities: ['elementTags', 'scheduledBatches'] };

// Roles in fixture config: 1 maintainer, 2 editor, 3 trial, 4 translator (de).
const MAINTAINER = 1;
const EDITOR = 2;
const TRIAL = 3;
const TRANSLATOR = 4;

// A new English text is a newer revision, as the editor's save stamps it (the Worker refuses an
// English change that keeps its revision in a batch). The same text always gets the same stamp.
const englishRevisions = new Map<string, number>();
const revisionOf = (lang: string, text: string) => {
  if (lang !== 'en') return '2026-11-01T00:00:00Z';
  if (!englishRevisions.has(text)) englishRevisions.set(text, englishRevisions.size + 1);
  return new Date(
    Date.parse('2026-11-01T00:00:00Z') + englishRevisions.get(text)! * 1000,
  ).toISOString();
};
const withText = (base: Tooltip, lang: 'en' | 'de' | 'fr', text: string): Tooltip => ({
  ...base,
  text: {
    ...base.text,
    [lang]: {
      text,
      updatedAt: revisionOf(lang, text),
      updatedBy: 'alice',
      // A translation is stamped against the English it is saved with, as the editor does.
      ...(lang !== 'en' && base.text.en ? { sourceUpdatedAt: base.text.en.updatedAt } : {}),
    },
  },
});

function draft(overrides: Partial<Batch> = {}): Batch {
  return batchSchema.parse({
    id: ID,
    name: 'December',
    createdBy: alice,
    createdAt: '2026-11-01T00:00:00Z',
    revision: 2,
    contentRevision: 1,
    status: 'draft',
    notBefore: null,
    zone: null,
    opId: null,
    scheduledContentRevision: null,
    claim: null,
    result: null,
    events: [
      { at: '2026-11-01T00:00:00Z', by: alice, action: 'create', revision: 1, contentRevision: 0 },
      {
        at: '2026-11-01T00:01:00Z',
        by: alice,
        action: 'save',
        revision: 2,
        contentRevision: 1,
        hashes: [123],
      },
    ],
    ...overrides,
  });
}

function member(proposed: Tooltip, base: Tooltip | null = tooltip()): BatchMember {
  return {
    hash: proposed.hash,
    base,
    baseCommit: '1'.padStart(40, '0'),
    proposed,
    updatedAt: '2026-11-01T00:01:00Z',
    updatedBy: 'alice',
  };
}

let appKey: string;
let f: Fixture;
beforeAll(async () => {
  appKey = await makePrivateKey();
});
beforeEach(() => {
  vi.spyOn(switches, 'preparation').mockReturnValue(false);
  scheduledConfig.enabled = true;
  publisherConfig.enabled = true;
  f = new Fixture(appKey);
  f.env.PUBLISH_SIGNING_KEY = generateKeyPairSync('ed25519')
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();
  f.moveData({
    '.publisher/PIN': pin,
    [batchPath()]: draft(),
    [memberPath()]: member(withText(tooltip(), 'en', 'upcoming')),
    'schedule/index.json': {
      batches: [
        {
          id: ID,
          name: 'December',
          status: 'draft',
          notBefore: null,
          opId: null,
          revision: 2,
          hashes: [123],
          updatedAt: '2026-11-01T00:01:00Z',
        },
      ],
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  scheduledConfig.enabled = false;
  publisherConfig.enabled = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stored = (path: string) => f.current()[path];
const storedBatch = () => batchSchema.parse(stored(batchPath()));
async function call(path: string, value: unknown, id = MAINTAINER, method = 'POST') {
  f.subrequests = 0;
  const response = await f.request(path, method, value, id);
  return { status: response.status, body: (await response.json()) as Record<string, Loose> };
}
const saveBody = (next: Tooltip, base: Tooltip | null, revision = storedBatch().revision) => ({
  revision,
  changes: [{ hash: next.hash, base, next }],
  message: 'Stage',
});
const later = () => nowMinute(Date.now() + 30 * 60_000);
const schedule = (id = MAINTAINER, extra: Record<string, unknown> = {}) =>
  call(
    `/batches/${ID}/schedule`,
    { revision: storedBatch().revision, notBefore: later(), zone: 'Europe/Berlin', ...extra },
    id,
  );

describe('scheduled number-map authority', () => {
  it.each([false, true])(
    'refuses translation-only rebase without source English (record exists=%s)',
    async (exists) => {
      const base = withText(tooltip(), 'en', 'Duration 5.\nDamage 10.');
      base.text.en!.numbers = { ids: [2, 1], next: 3, retired: {} };
      base.text.de = {
        text: 'Schaden #{=1}.',
        updatedAt: base.text.en!.updatedAt,
        sourceUpdatedAt: base.text.en!.updatedAt,
        updatedBy: 'dan',
      };
      const proposed = withText(base, 'de', 'Verursacht #{=1} Schaden.');
      const current: Tooltip | null = exists ? { hash: 123, text: {}, associated: [] } : null;
      f.moveData({
        '.publisher/PIN': pin,
        'tooltips/123.json': current ?? undefined,
        [memberPath()]: member(proposed, base),
      });
      expect(numberValues(proposed.text.en!).get(1)).toBe('10');
      const response = await call(`/batches/${ID}/rebase`, {
        revision: storedBatch().revision,
        hash: 123,
        base: current,
        next: proposed,
      });
      expect(response.status).toBe(422);
      expect(response.body.error).toContain('Tooltip 123: the English numbers changed');
      expect((stored(memberPath()) as BatchMember).proposed).toEqual(proposed);
    },
  );
  it.each(['Damage 10.\nDuration 5.\nBonus 7.', 'Damage 10.'])(
    'keeps translation-only batches usable after current English changes to %s',
    async (english) => {
      const base = withText(tooltip(), 'en', 'Damage 10.\nDuration 5.');
      base.text.de = {
        text: '#{=1} Schaden, #{=2} Sekunden.',
        updatedAt: base.text.en!.updatedAt,
        sourceUpdatedAt: base.text.en!.updatedAt,
        updatedBy: 'dan',
      };
      f.moveData({
        '.publisher/PIN': pin,
        'tooltips/123.json': base,
        [memberPath()]: member(base, base),
      });
      const proposal = withText(base, 'de', 'Schaden #{=1}, Zeit #{=2}.');
      expect((await call(`/batches/${ID}/save`, saveBody(proposal, base), TRANSLATOR)).status).toBe(
        200,
      );
      const staged = (stored(memberPath()) as BatchMember).proposed;
      const savedCurrent = await f.request('/save', 'POST', {
        changes: [{ hash: 123, base, next: withText(base, 'en', english) }],
        message: 'English update',
      });
      expect(savedCurrent.status).toBe(200);
      const current = stored('tooltips/123.json') as Tooltip;
      const activated = activate({ base, current, proposed: staged });
      expect(activated.ok).toBe(true);
      if (!activated.ok) throw new Error(activated.reason);
      expect(activated.tooltip.text.en).toEqual(current.text.en);
      expect(activated.tooltip.text.de!.text).toBe(proposal.text.de!.text);
      expect(resolveActivation({ base, current, proposed: staged, choices: {} }).ok).toBe(true);
      const rebased = await call(`/batches/${ID}/rebase`, {
        revision: storedBatch().revision,
        hash: 123,
        base: current,
        next: { ...staged, text: { ...staged.text, en: current.text.en } },
      });
      expect(rebased.status, JSON.stringify(rebased.body)).toBe(200);
      f.moveData({ 'live/tooltips/123.json': current });
      expect((await schedule()).status).toBe(202);
    },
  );
  it.each([false, true])(
    'keeps staged identities through multiple English edits (removed intermediate=%s)',
    async (removed) => {
      const base = withText(tooltip(), 'en', 'Damage 10.');
      base.text.de = {
        text: 'Schaden #{=1}.',
        updatedAt: base.text.en!.updatedAt,
        sourceUpdatedAt: base.text.en!.updatedAt,
        updatedBy: 'dan',
      };
      f.moveData({
        '.publisher/PIN': pin,
        'tooltips/123.json': base,
        [memberPath()]: member(base, base),
      });
      let staged = base;
      const stage = async (next: Tooltip, id = MAINTAINER) => {
        const response = await call(`/batches/${ID}/save`, saveBody(next, staged), id);
        expect(response.status, JSON.stringify(response.body)).toBe(200);
        staged = (stored(memberPath()) as BatchMember).proposed;
      };
      await stage(withText(staged, 'en', 'Damage 10.\nBonus 5.'));
      await stage(withText(staged, 'en', 'Damage 10.\nExtra 7.\nBonus 5.'));
      expect(staged.text.en!.numbers!.ids).toEqual([1, 3, 2]);
      await stage(withText(staged, 'de', 'Schaden #{=1}.\nExtra #{=3}.\nBonus #{=2}.'), TRANSLATOR);
      if (removed) await stage(withText(staged, 'en', 'Damage 10.\nExtra 7.'));
      const activated = activate({ base, current: base, proposed: staged });
      const composed = compose({ hash: 123, base, proposed: staged, snapshot: base, pushed: true });
      if (removed) {
        // The head never referenced the newly retired proposal id: the common write policy
        // may refuse it, but must never reuse it for a different live number.
        expect(activated).toMatchObject({
          ok: false,
          reason: expect.stringContaining('Tooltip 123'),
        });
        expect(composed).toMatchObject({
          status: 'stale',
          reason: expect.stringContaining('Tooltip 123'),
        });
        const rebased = await call(`/batches/${ID}/rebase`, {
          revision: storedBatch().revision,
          hash: 123,
          base,
          next: staged,
        });
        expect(rebased.status).toBe(422);
        expect(rebased.body.error).toContain('Tooltip 123');
        expect((await schedule()).status).toBe(409);
        expect(numberValues((stored(memberPath()) as BatchMember).proposed.text.en!).get(2)).toBe(
          '5',
        );
        return;
      }
      expect(activated.ok).toBe(true);
      if (!activated.ok) throw new Error(activated.reason);
      expect(numberValues(activated.tooltip.text.en!).get(3)).toBe('7');
      expect(numberValues(activated.tooltip.text.en!).get(2)).toBe('5');
      expect(composed.status).not.toBe('stale');
      if (composed.status === 'stale') throw new Error(composed.reason);
      expect(numberValues(composed.tooltip.text.en!).get(3)).toBe('7');
      expect(numberValues(composed.tooltip.text.en!).get(2)).toBe('5');
      // The submitted cache is untrusted, even when the rebase keeps the staged words.
      const next = structuredClone(staged);
      next.text.en!.numbers = undefined;
      const rebased = await call(`/batches/${ID}/rebase`, {
        revision: storedBatch().revision,
        hash: 123,
        base,
        next,
      });
      expect(rebased.status, JSON.stringify(rebased.body)).toBe(200);
      const rebasedValue = (stored(memberPath()) as BatchMember).proposed;
      expect(numberValues(rebasedValue.text.en!).get(3)).toBe('7');
      expect(numberValues(rebasedValue.text.en!).get(2)).toBe('5');
      // A moved source cannot safely reassign this proposal's ids by position.
      f.moveData({ 'tooltips/123.json': withText(base, 'en', 'Damage 20.') });
      const moved = stored('tooltips/123.json') as Tooltip;
      const refused = await call(`/batches/${ID}/rebase`, {
        revision: storedBatch().revision,
        hash: 123,
        base: moved,
        next: staged,
      });
      expect(refused.status).toBe(422);
      expect(refused.body.error).toContain('Tooltip 123: the English numbers changed');
      f.moveData({ 'tooltips/123.json': base });
      expect((await schedule()).status).toBe(202);
    },
  );

  const numbered = () => {
    const value = withText(tooltip(), 'en', 'Deals 10 damage over 5 seconds.');
    value.text.de = {
      text: '#{=1} Schaden, #{=2} Sekunden.',
      updatedAt: value.text.en!.updatedAt,
      sourceUpdatedAt: value.text.en!.updatedAt,
      updatedBy: 'dan',
    };
    return value;
  };
  it.each(['add', 'edit', 'rebase'] as const)(
    'derives maps on proposal %s instead of changing German 10 to 3',
    async (operation) => {
      const base = numbered();
      f.moveData({
        '.publisher/PIN': pin,
        'tooltips/123.json': base,
        [memberPath()]: operation === 'add' ? undefined : member(base, base),
      });
      const next = withText(base, 'en', 'Hits 3 times: 10 damage over 5 seconds.');
      next.text.en!.numbers = { ids: [1, 2, 3], next: 4, retired: {} };
      const response =
        operation === 'rebase'
          ? await call(`/batches/${ID}/rebase`, {
              revision: storedBatch().revision,
              hash: 123,
              base,
              next,
            })
          : await call(`/batches/${ID}/save`, saveBody(next, base));
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const proposed = (stored(memberPath()) as BatchMember).proposed;
      expect(numberValues(proposed.text.en!).get(1)).toBe('10');
      expect(proposed.text.en!.numbers!.ids[0]).not.toBe(1);
      expect(f.subrequests).toBeLessThanOrEqual(50);
    },
  );

  it('refuses a new retired reference in a proposal, with the same rule as /save', async () => {
    const base = numbered();
    base.text.en = {
      ...base.text.en!,
      text: 'Damage 5.',
      numbers: { ids: [2], next: 3, retired: { 1: '10' } },
    };
    base.text.de!.text = 'Schaden #{=2}.';
    f.moveData({
      '.publisher/PIN': pin,
      'tooltips/123.json': base,
      [memberPath()]: member(base, base),
    });
    const next = withText(base, 'de', 'Schaden #{=1}.');
    const response = await call(`/batches/${ID}/save`, saveBody(next, base), TRANSLATOR);
    expect(response.status).toBe(422);
    expect(response.body.error).toContain('Tooltip 123 (de): Number #{=1} was removed');
  });
});

it('lets a translation in a batch only follow the exported lines of English', async () => {
  const line = (name: string, words: string) => `Text.\nexport ${name} (\n${words}\n)`;
  const base = withText(withText(tooltip(), 'en', line('Info', 'Line')), 'de', line('Info', 'Zeile'));
  f.moveData({
    '.publisher/PIN': pin,
    'tooltips/123.json': base,
    [memberPath()]: member(base, base),
  });
  const send = (route: 'save' | 'rebase', text: string) => {
    const next = withText(base, 'de', text);
    return route === 'save'
      ? call(`/batches/${ID}/save`, saveBody(next, base), TRANSLATOR)
      : call(`/batches/${ID}/rebase`, { revision: storedBatch().revision, hash: 123, base, next });
  };
  for (const route of ['save', 'rebase'] as const) {
    const dropped = await send(route, 'Nur Text.');
    expect(dropped.status).toBe(422);
    expect(dropped.body.error).toContain(
      'Tooltip 123 (de): English still has the exported line Info.',
    );
    const renamed = await send(route, line('Auskunft', 'Zeile'));
    expect(renamed.status).toBe(422);
    expect(renamed.body.error).toContain('English has no exported line Auskunft');
  }
  const saved = await send('save', line('Info', 'Neue Zeile'));
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);

  // The batch took the line out of both languages: only its own German may do without it.
  const without = withText(withText(base, 'en', 'Later.'), 'de', 'Ohne.');
  f.moveData({ [memberPath()]: member(without, base) });
  expect((await send('rebase', 'Ganz neu, ohne Zeile.')).status).toBe(422);
  expect((await send('rebase', 'Ohne.')).status).toBe(422);
  const both = await call(`/batches/${ID}/rebase`, {
    revision: storedBatch().revision,
    hash: 123,
    base,
    next: without,
  });
  expect(both.status, JSON.stringify(both.body)).toBe(200);

  // A batch that leaves English alone has no English of its own: its German is asked about again.
  const german = withText(base, 'de', 'Ohne.');
  f.moveData({ [memberPath()]: member(german, base) });
  const next = structuredClone(german);
  next.text.en!.updatedAt = '2026-11-14T12:00:00.000Z';
  const again = await call(`/batches/${ID}/rebase`, {
    revision: storedBatch().revision,
    hash: 123,
    base,
    next,
  });
  expect(again.status).toBe(422);
  expect(again.body.error).toContain('English still has the exported line Info.');
});

it('schedules a never-published item moved back out of Inactive', async () => {
  f.moveData({
    '.publisher/PIN': pin,
    'config/inactive.json': {
      123: { by: 1, at: '2026-11-14T00:00:00Z', inactive: false },
    },
  });
  const response = await schedule();
  expect(response.status).toBe(202);
  expect(storedBatch().status).toBe('scheduled');
});

it.each([true, false])(
  'refuses unreviewed inactive decisions when scheduling (inactive=%s)',
  async (inactive) => {
    f.moveData({
      '.publisher/PIN': pin,
      'config/inactive.json': {
        123: { by: 1, at: '2026-11-14T00:00:00Z', ...(!inactive ? { inactive: false } : {}) },
      },
      ...(!inactive
        ? {
            'live/pushed.json': { 123: await inactiveRemovalHash(123) },
            'live/tooltips/123.json': tooltip(),
          }
        : {}),
    });
    const count = f.commits.length;
    const response = await schedule();
    expect(response.status).toBe(409);
    expect(response.body.error).toContain('inactive move decisions');
    expect(f.commits).toHaveLength(count);
  },
);

describe('switch OFF', () => {
  it('answers 503 on every route before auth and the cron makes no batch kick', async () => {
    scheduledConfig.enabled = false;
    const routes = [
      ['GET', '/batches'],
      ['POST', '/batches'],
      ...['save', 'rebase', 'remove', 'schedule', 'unschedule', 'cancel', 'resolve', 'kick'].map(
        (action) => ['POST', `/batches/${ID}/${action}`],
      ),
    ];
    f.subrequests = 0;
    for (const [method, path] of routes) {
      const response = await worker.fetch(
        new Request(`https://api.example${path}`, { method }),
        f.env,
        { waitUntil() {} },
      );
      expect([path, response.status]).toEqual([path, 503]);
    }
    const pending: Promise<unknown>[] = [];
    worker.scheduled({ cron: '* * * * *', scheduledTime: 0 }, f.env, {
      waitUntil: (p) => pending.push(p),
    });
    expect(await Promise.all(pending)).toEqual([{ status: 'off' }]);
    // Only the read that publish and save retries share (autoRetry.test.ts); no kick.
    expect(f.subrequests).toBe(2);
    expect(f.kicks.size).toBe(0);
  });
  it('publisher OFF keeps the cron silent too, and the hourly trigger still purges', async () => {
    publisherConfig.enabled = false;
    f.subrequests = 0;
    expect(await scheduleTick(f.env)).toEqual({ status: 'off' });
    expect(f.subrequests).toBe(0);
    const pending: Promise<unknown>[] = [];
    worker.scheduled({ cron: '0 * * * *' }, f.env, { waitUntil: (p) => pending.push(p) });
    // purgeReports without its databases refuses; it is the hourly path, not the tick.
    await expect(pending[0]).rejects.toThrow('Reports are unavailable');
    // The item list check, which also ran.
    await pending[2];
  });
});

describe('role x route matrix on stored members', () => {
  it('GET /batches: maintainer, editor, and translator read; trials get nothing (Q3)', async () => {
    for (const [id, status] of [
      [MAINTAINER, 200],
      [EDITOR, 200],
      [TRANSLATOR, 200],
      [TRIAL, 403],
    ] as const) {
      const response = await call('/batches', undefined, id, 'GET');
      expect([id, response.status]).toEqual([id, status]);
    }
    const ok = await call('/batches', undefined, EDITOR, 'GET');
    expect(ok.body.head).toBe(f.dataHead);
    expect(ok.body.index.batches[0].id).toBe(ID);
    expect(f.subrequests).toBe(2);
  });

  it('POST /batches: maintainer and editor create; trial and translator are refused', async () => {
    for (const id of [TRIAL, TRANSLATOR])
      expect((await call('/batches', { name: 'Next' }, id)).status).toBe(403);
    const created = await call('/batches', { name: 'Next' }, EDITOR);
    expect(created.status).toBe(201);
    expect(f.subrequests).toBe(5);
    const batch = batchSchema.parse(stored(`${dir(created.body.batch.id)}/batch.json`));
    expect(batch).toMatchObject({ status: 'draft', revision: 1, contentRevision: 0 });
    expect(scheduleIndexSchema.parse(stored('schedule/index.json')).batches).toHaveLength(2);
  });

  it('save: editors edit and add; translators only their language on existing members; trials never', async () => {
    const current = member(withText(tooltip(), 'en', 'upcoming')).proposed;
    // Trial: refused outright (Q3).
    expect(
      (await call(`/batches/${ID}/save`, saveBody(withText(current, 'de', 'x'), current), TRIAL))
        .status,
    ).toBe(403);
    // Translator: assigned language on an existing member.
    const de = await call(
      `/batches/${ID}/save`,
      saveBody(withText(current, 'de', 'Kommend'), current),
      TRANSLATOR,
    );
    expect(de.status).toBe(200);
    expect(de.body.batch.contentRevision).toBe(1); // translation-only save: content unchanged
    const afterDe = (stored(memberPath()) as BatchMember).proposed;
    // Translator: another language, English, and adding a tooltip are refused.
    expect(
      (
        await call(
          `/batches/${ID}/save`,
          saveBody(withText(afterDe, 'fr', 'x'), afterDe),
          TRANSLATOR,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await call(
          `/batches/${ID}/save`,
          saveBody(withText(afterDe, 'en', 'x'), afterDe),
          TRANSLATOR,
        )
      ).status,
    ).toBe(403);
    f.moveData({ 'tooltips/456.json': { ...tooltip(), hash: 456 } });
    const added = withText({ ...tooltip(), hash: 456 }, 'en', 'new 456');
    expect(
      (await call(`/batches/${ID}/save`, saveBody(added, { ...tooltip(), hash: 456 }), TRANSLATOR))
        .status,
    ).toBe(403);
    // Editor: English edit and an add.
    const en = await call(
      `/batches/${ID}/save`,
      saveBody(withText(afterDe, 'en', 'v2'), afterDe),
      EDITOR,
    );
    expect(en.status).toBe(200);
    expect(en.body.batch.contentRevision).toBe(2);
    expect(f.subrequests).toBe(7); // token, state, aliases (canonical check), members, commit 3
    const add = await call(
      `/batches/${ID}/save`,
      saveBody(added, { ...tooltip(), hash: 456 }),
      EDITOR,
    );
    expect(add.status).toBe(200);
    expect(f.subrequests).toBe(8); // + the Q2 listing
    expect((stored(memberPath(456)) as BatchMember).base).toEqual({ ...tooltip(), hash: 456 });
    expect(scheduleIndexSchema.parse(stored('schedule/index.json')).batches[0]!.hashes).toEqual([
      123, 456,
    ]);
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])(
    'S5: translator saves after current English moves (batch changes English: %s, scheduled: %s)',
    async (changesEnglish, scheduled) => {
      const base = tooltip();
      const proposal = withText(
        changesEnglish ? withText(base, 'en', 'upcoming') : base,
        'de',
        'Alt',
      );
      f.moveData({ [memberPath()]: member(proposal, base) });
      if (scheduled) expect((await schedule()).status).toBe(202);
      const digest = await approvedDigest([stored(memberPath()) as BatchMember]);
      // Use the real direct-save route to advance current independently of the batch.
      const current = withText(base, 'en', 'current moved after staging');
      expect(
        (
          await call(
            '/save',
            { changes: [{ hash: 123, base, next: current }], message: 'Move current English' },
            EDITOR,
          )
        ).status,
      ).toBe(200);
      const translated = withText(proposal, 'de', 'Neu');
      // batchDestination.live preserves the displayed future English as the source.
      const next = {
        ...translated,
        text: {
          ...translated.text,
          de: {
            ...translated.text.de!,
            sourceUpdatedAt: (changesEnglish ? proposal : current).text.en!.updatedAt,
          },
        },
      };
      const result = await call(`/batches/${ID}/save`, saveBody(next, proposal), TRANSLATOR);
      expect(result.status).toBe(200);
      const written = (stored(memberPath()) as BatchMember).proposed;
      expect(written.text.en).toEqual(proposal.text.en);
      expect(written.text.de).toEqual(next.text.de);
      expect(await approvedDigest([stored(memberPath()) as BatchMember])).toBe(digest);
      expect(storedBatch().contentRevision).toBe(1);
      const forged = {
        ...written,
        text: {
          ...written.text,
          de: { ...written.text.de!, text: 'Forged', sourceUpdatedAt: '2099-01-01T00:00:00Z' },
        },
      };
      const refused = await call(`/batches/${ID}/save`, saveBody(forged, written), TRANSLATOR);
      expect(refused.status).toBe(422);
      expect((stored(memberPath()) as BatchMember).proposed).toEqual(written);
    },
  );

  describe('somebody else saved a tooltip with a Compendium link', () => {
    const linked = (value: Tooltip, cells: string, day: number): Tooltip => ({
      ...value,
      compendium: {
        gid: '1',
        rowKey: 'Demo',
        snapshot: { plain: cells, runs: [{ text: cells }] },
        snapshotAt: `2026-11-0${day}T00:00:00Z`,
      },
    });
    const base = linked(tooltip(), 'cells', 1);
    it.each([
      ['theirs', 'cells'],
      ['cells', 'mine'],
      ['cells', 'cells'],
    ])('a copy that differs only in its time is no conflict (%s, %s)', async (theirs, mine) => {
      const head = linked(withText(base, 'de', 'Deutsch'), theirs, 2);
      const next = linked(withText(base, 'en', 'mine'), mine, 3);
      f.moveData({ 'tooltips/123.json': base, [memberPath()]: member(head, base) });
      const { status, body } = await call(`/batches/${ID}/save`, saveBody(next, base));
      expect(status, JSON.stringify(body)).toBe(200);
      expect((stored(memberPath()) as BatchMember).proposed).toMatchObject({
        text: { en: { text: 'mine' }, de: { text: 'Deutsch' } },
        compendium: { snapshot: { plain: mine === 'mine' ? mine : theirs } },
      });
    });
    it('names the text only, or also cells that really differ', async () => {
      const fields = async (theirs: string, mine: string) => {
        const head = linked(withText(base, 'en', 'theirs'), theirs, 2);
        f.moveData({ 'tooltips/123.json': base, [memberPath()]: member(head, base) });
        const next = linked(withText(base, 'en', 'mine'), mine, 3);
        const { status, body } = await call(`/batches/${ID}/save`, saveBody(next, base));
        expect(status).toBe(409);
        return [...(body.conflicts[0].fields as string[])].sort();
      };
      expect(await fields('theirs', 'cells')).toEqual(['text.en']);
      expect(await fields('theirs', 'mine')).toEqual(['compendium', 'text.en']);
    });
    it('adds a tooltip whose stored copy is only newer', async () => {
      const own = { ...base, hash: 456 };
      f.moveData({ 'tooltips/456.json': linked(own, 'cells', 2) });
      const { status, body } = await call(
        `/batches/${ID}/save`,
        saveBody(withText(own, 'en', 'mine'), own),
      );
      expect(status, JSON.stringify(body)).toBe(200);
      expect((stored(memberPath(456)) as BatchMember).proposed.compendium).toEqual(
        linked(own, 'cells', 2).compendium,
      );
    });
  });

  it('archive rules apply to batch members exactly as to /save (R5)', async () => {
    const current = (stored(memberPath()) as BatchMember).proposed;
    const archived = {
      ...current,
      archive: {
        removedAt: '2026-10-02T00:00:00Z',
        lastSeen: { name: 'Old', categoryId: 'perk', manifestVersion: 'pinned' },
      },
    } as Tooltip;
    // Editor may not stage an archive creation.
    expect((await call(`/batches/${ID}/save`, saveBody(archived, current), EDITOR)).status).toBe(
      403,
    );
    // The maintainer may; then the editor may not edit its archive metadata, but may unarchive.
    expect(
      (await call(`/batches/${ID}/save`, saveBody(archived, current), MAINTAINER)).status,
    ).toBe(200);
    const meta = {
      ...archived,
      archive: { ...archived.archive!, removedAt: '2026-10-03T00:00:00Z' },
    } as Tooltip;
    expect((await call(`/batches/${ID}/save`, saveBody(meta, archived), EDITOR)).status).toBe(403);
    expect((await call(`/batches/${ID}/save`, saveBody(current, archived), EDITOR)).status).toBe(
      200,
    );
  });

  it('rebase refuses an English change that keeps or backdates the current revision', async () => {
    const proposed = (stored(memberPath()) as BatchMember).proposed;
    const current = withText(tooltip(), 'fr', 'courant');
    f.moveData({ 'tooltips/123.json': current });
    const rebase = (en: Tooltip['text']['en']) =>
      call(
        `/batches/${ID}/rebase`,
        {
          revision: storedBatch().revision,
          hash: 123,
          base: current,
          next: { ...proposed, text: { ...proposed.text, en, fr: current.text.fr } },
        },
        EDITOR,
      );
    const kept = await rebase({ ...current.text.en!, text: 'silently reworded' });
    expect(kept.status).toBe(422);
    expect(kept.body.error).toBe(
      'Tooltip 123: English text changed without a new English revision',
    );
    const older = await rebase({
      ...current.text.en!,
      text: 'reworded',
      updatedAt: '2026-09-01T00:00:00Z',
    });
    expect(older.status).toBe(422);
    expect(stored(memberPath())).toMatchObject({ proposed });
    const newer = await rebase({
      ...current.text.en!,
      text: 'reworded',
      updatedAt: '2026-10-20T00:00:00Z',
    });
    expect(newer.status).toBe(200);
  });
  it('rejects a new French edit from an English-only editor rebasing a batch', async () => {
    const storedMember = stored(memberPath()) as BatchMember;
    const current = withText(tooltip(), 'fr', 'courant');
    f.moveData({ 'tooltips/123.json': current });
    const result = await call(
      `/batches/${ID}/rebase`,
      {
        revision: storedBatch().revision,
        hash: 123,
        base: current,
        next: withText(storedMember.proposed, 'fr', 'une nouvelle traduction'),
      },
      EDITOR,
    );
    expect(result.status).toBe(403);
    expect(stored(memberPath())).toEqual(storedMember);
  });

  it('preserves previously proposed French when an English-only editor rebases', async () => {
    const member = stored(memberPath()) as BatchMember;
    const proposed = withText(member.proposed, 'fr', 'traduction proposée');
    const current = withText(tooltip(), 'fr', 'traduction actuelle');
    f.moveData({ [memberPath()]: { ...member, proposed }, 'tooltips/123.json': current });
    const result = await call(
      `/batches/${ID}/rebase`,
      { revision: storedBatch().revision, hash: 123, base: current, next: proposed },
      EDITOR,
    );
    expect(result.status).toBe(200);
    expect((stored(memberPath()) as BatchMember).proposed.text.fr).toEqual(proposed.text.fr);
  });

  it.each([false, true])(
    'protects Current French if the batch kept its original value (had French: %s)',
    async (hadFrench) => {
      const member = stored(memberPath()) as BatchMember;
      const base = hadFrench ? withText(tooltip(), 'fr', 'ancienne') : tooltip();
      const proposed = { ...member.proposed, text: { ...member.proposed.text } };
      if (base.text.fr) proposed.text.fr = base.text.fr;
      const old = { ...member, base, proposed };
      const current = withText(base, 'fr', 'nouvelle');
      f.moveData({ [memberPath()]: old, 'tooltips/123.json': current });
      const result = await call(
        `/batches/${ID}/rebase`,
        { revision: storedBatch().revision, hash: 123, base: current, next: proposed },
        EDITOR,
      );
      expect(result.status).toBe(403);
      expect(stored(memberPath())).toEqual(old);
    },
  );

  it('an English-only editor can rebase with inherited Current French and remove the member', async () => {
    const proposed = (stored(memberPath()) as BatchMember).proposed;
    const current = withText(tooltip(), 'fr', 'courant');
    f.moveData({ 'tooltips/123.json': current });
    const rebase = (id: number) =>
      call(
        `/batches/${ID}/rebase`,
        {
          revision: storedBatch().revision,
          hash: 123,
          base: current,
          next: { ...proposed, text: { ...proposed.text, fr: current.text.fr } },
        },
        id,
      );
    for (const id of [TRIAL, TRANSLATOR]) expect((await rebase(id)).status).toBe(403);
    const ok = await rebase(EDITOR);
    expect(ok.status).toBe(200);
    expect(f.subrequests).toBe(6);
    expect((stored(memberPath()) as BatchMember).base).toEqual(current);
    expect((stored(memberPath()) as BatchMember).proposed.text.fr).toEqual(current.text.fr);
    const remove = (id: number) =>
      call(`/batches/${ID}/remove`, { revision: storedBatch().revision, hashes: [123] }, id);
    for (const id of [TRIAL, TRANSLATOR]) expect((await remove(id)).status).toBe(403);
    expect((await remove(EDITOR)).status).toBe(200);
    expect(stored(memberPath())).toBeUndefined();
    expect(storedBatch().contentRevision).toBe(3);
  });

  it('schedule, unschedule, cancel, kick, resolve: maintainer and editor only', async () => {
    for (const id of [TRIAL, TRANSLATOR]) {
      expect((await schedule(id)).status).toBe(403);
      for (const action of ['unschedule', 'cancel'])
        expect((await call(`/batches/${ID}/${action}`, { revision: 2 }, id)).status).toBe(403);
      expect((await call(`/batches/${ID}/kick`, {}, id)).status).toBe(403);
      expect(
        (
          await call(
            `/batches/${ID}/resolve`,
            { hash: 123, expectedCurrent: null, choices: {} },
            id,
          )
        ).status,
      ).toBe(403);
    }
    expect((await schedule(EDITOR)).status).toBe(202);
    expect(
      (await call(`/batches/${ID}/unschedule`, { revision: storedBatch().revision }, EDITOR))
        .status,
    ).toBe(200);
    expect(
      (await call(`/batches/${ID}/cancel`, { revision: storedBatch().revision }, MAINTAINER))
        .status,
    ).toBe(200);
    expect(storedBatch().status).toBe('cancelled');
  });
});

describe('schedule', () => {
  it('writes the signed request, batch.json, due.json, and the index in ONE commit', async () => {
    const commits = f.commits.length;
    const response = await schedule();
    expect(response.status).toBe(202);
    expect(f.commits.length).toBe(commits + 1);
    expect(f.subrequests).toBeLessThanOrEqual(15); // ≈ /publish (≤13) + 2 member reads
    const opId = response.body.opId as string;
    const batch = storedBatch();
    expect(batch).toMatchObject({
      status: 'scheduled',
      opId,
      scheduledContentRevision: 1,
      revision: 3,
      contentRevision: 1,
    });
    expect(batch.events.at(-1)).toMatchObject({
      action: 'schedule',
      notBefore: batch.notBefore,
      hashes: [123],
    });
    expect(dueSchema.parse(stored('schedule/due.json')).entries).toEqual([
      { batchId: ID, opId, notBefore: batch.notBefore, claimed: false },
    ]);
    const envelope = stored(`publish/requests/${opId}.json`) as { payload: string; sig: string };
    const payload = batchPublishPayloadSchema.parse(JSON.parse(envelope.payload));
    const publicKey = createPublicKey(
      (
        (await (
          await worker.fetch(new Request('https://api.example/publish/key'), f.env, {
            waitUntil() {},
          })
        ).json()) as { publicKey: string }
      ).publicKey,
    );
    expect(
      verify(null, Buffer.from(envelope.payload), publicKey, Buffer.from(envelope.sig, 'base64')),
    ).toBe(true);
    const m = stored(memberPath()) as BatchMember;
    expect(payload.approvedDigest).toBe(await approvedDigest([m]));
    const { createdAt, intentDigest, ...intent } = payload;
    expect(createdAt).toBe(storedBatch().events.at(-1)!.at);
    expect(intentDigest).toBe(await batchIntentDigest(intent));
    expect(payload).toMatchObject({
      kind: 'batch',
      batchId: ID,
      contentRevision: 1,
      hashes: [123],
      requester: alice,
    });
    // A first publication (C4) is reported for the approver.
    expect(response.body.firstPublications).toEqual([123]);
  });

  it('reschedule retires the old request with a cancelled log; publish/status says cancelled', async () => {
    const first = (await schedule()).body.opId as string;
    const second = await schedule(EDITOR, { notBefore: nowMinute(Date.now() + 60 * 60_000) });
    expect(second.status).toBe(202);
    expect(stored(`publish/requests/${first}.json`)).toBeUndefined();
    const log = stored(`publish/log/${publishMonth(first)}/${first}.json`) as Record<string, Loose>;
    expect(log.result).toMatchObject({ status: 'cancelled', reason: 'rescheduled' });
    expect(storedBatch().events.at(-1)!.action).toBe('reschedule');
    expect(dueSchema.parse(stored('schedule/due.json')).entries).toHaveLength(1);
    const status = await call(`/publish/status?opId=${first}`, undefined, MAINTAINER, 'GET');
    expect(status.body.operations[0].status).toBe('cancelled');
  });

  it('refuses an older PIN, on a stale revision, and with no members', async () => {
    f.moveData({ '.publisher/PIN': { capabilities: ['elementTags'] } });
    expect((await schedule()).status).toBe(422);
    f.moveData({ '.publisher/PIN': pin });
    const stale = await call(`/batches/${ID}/schedule`, {
      revision: 1,
      notBefore: later(),
      zone: 'UTC',
    });
    expect(stale.status).toBe(409);
    expect(stale.body.details).toEqual({ revision: 2 });
    f.moveData({ [memberPath()]: undefined });
    expect((await schedule()).status).toBe(422);
  });

  it('refuses times too soon, too late, and unknown zones; accepts now', async () => {
    expect((await schedule(MAINTAINER, { notBefore: nowMinute(Date.now() + 60_000) })).status).toBe(
      422,
    );
    expect(
      (await schedule(MAINTAINER, { notBefore: nowMinute(Date.now() + 400 * 86_400_000) })).status,
    ).toBe(422);
    expect((await schedule(MAINTAINER, { zone: 'Mars/Olympus' })).status).toBe(400);
    const now = await schedule(MAINTAINER, { notBefore: 'now' });
    expect(now.status).toBe(202);
    expect(storedBatch().notBefore! <= new Date().toISOString()).toBe(true);
  });

  it('refuses unpublished fields (root ruling), a missing snapshot (C3), and $exists staleness', async () => {
    // Live moved past base on English: the batch value would also carry unpublished work.
    f.moveData({
      'live/pushed.json': { 123: 'a'.repeat(64) },
      'live/tooltips/123.json': withText(tooltip(), 'en', 'published earlier'),
    });
    const unpublished = await schedule();
    expect(unpublished.status).toBe(409);
    expect(unpublished.body.error).toContain('not published yet');
    expect(unpublished.body.details.members).toEqual([{ hash: 123, fields: ['text.en'] }]);
    f.moveData({ 'live/tooltips/123.json': undefined });
    const c3 = await schedule();
    expect(c3.status).toBe(409);
    expect(c3.body.details.members[0].reason).toContain('No published snapshot');
    f.moveData({ 'live/pushed.json': {}, 'tooltips/123.json': undefined });
    const exists = await schedule();
    expect(exists.status).toBe(409);
    expect(exists.body.details.members).toEqual([{ hash: 123, fields: ['$exists'] }]);
  });

  it('a clean overlay schedules; a non-translation conflict with current is stale', async () => {
    f.moveData({
      'live/pushed.json': { 123: 'a'.repeat(64) },
      'live/tooltips/123.json': tooltip(),
    });
    expect((await schedule()).status).toBe(202);
    await call(`/batches/${ID}/unschedule`, { revision: storedBatch().revision });
    f.moveData({ 'tooltips/123.json': withText(tooltip(), 'en', 'someone else') });
    const stale = await schedule();
    expect(stale.status).toBe(409);
    expect(stale.body.details.members).toEqual([{ hash: 123, fields: ['text.en'] }]);
  });

  it('a conflict file blocks scheduling that hash', async () => {
    f.moveData({ 'schedule/activation-conflicts/123.json': { hash: 123 } });
    const response = await schedule();
    expect(response.status).toBe(409);
    expect(response.body.error).toBe('Resolve the batch activation first');
  });

  it('caps scheduled batches at 50 from due.json', async () => {
    const entries = Array.from({ length: 50 }, (_, index) => ({
      batchId: newUlid(Date.now() + index),
      opId: newUlid(Date.now() + index),
      notBefore: later(),
      claimed: false,
    }));
    f.moveData({ 'schedule/due.json': { entries } });
    expect((await schedule()).status).toBe(409);
  });
});

describe('claim refusals and status rules', () => {
  const claimed = () => {
    const opId = newUlid();
    f.moveData({
      [batchPath()]: draft({
        status: 'publishing',
        opId,
        notBefore: nowMinute(Date.now() - 20 * 60_000),
        zone: 'UTC',
        scheduledContentRevision: 1,
        claim: { opId, claimedAt: new Date().toISOString() },
      }),
    });
    return opId;
  };
  it('refuses every batch write once the publisher claimed the batch (I2)', async () => {
    claimed();
    const proposed = (stored(memberPath()) as BatchMember).proposed;
    const writes = [
      call(`/batches/${ID}/save`, saveBody(withText(proposed, 'de', 'x'), proposed)),
      call(`/batches/${ID}/rebase`, { revision: 2, hash: 123, base: tooltip(), next: proposed }),
      call(`/batches/${ID}/remove`, { revision: 2, hashes: [123] }),
      call(`/batches/${ID}/schedule`, { revision: 2, notBefore: later(), zone: 'UTC' }),
      call(`/batches/${ID}/unschedule`, { revision: 2 }),
      call(`/batches/${ID}/cancel`, { revision: 2 }),
    ];
    for (const response of await Promise.all(writes)) {
      expect(response.status).toBe(409);
      expect(response.body.error).toBe('Publishing started');
    }
  });
  it('lets an editor reopen a refused publication and keeps its proposals and result', async () => {
    const result = {
      opId: newUlid(),
      status: 'stale' as const,
      recordedAt: new Date().toISOString(),
      error: 'Current changes conflict with the scheduled changes for Thing.',
    };
    f.moveData({ [batchPath()]: draft({ status: 'needs_attention', result }) });
    const member = stored(memberPath());
    const action = `/batches/${ID}/unschedule`;
    expect((await call(action, { revision: 2 }, TRANSLATOR)).status).toBe(403);
    expect((await call(action, { revision: 1 }, EDITOR)).status).toBe(409);
    expect((await call(action, { revision: 2 }, EDITOR)).status).toBe(200);
    expect(storedBatch()).toMatchObject({ status: 'draft', result });
    expect(stored(memberPath())).toEqual(member);
  });
  it('kick: only overdue, claimed-but-not-terminal or scheduled batches, one per minute', async () => {
    expect((await call(`/batches/${ID}/kick`, {})).status).toBe(409); // draft
    claimed();
    const kick = await call(`/batches/${ID}/kick`, {});
    expect(kick.status).toBe(202);
    expect(f.subrequests).toBe(3);
    expect([...f.kicks][0]).toMatch(new RegExp(`/contents/publish/kicks/batch-${ID}-\\d+\\.json$`));
    expect((await call(`/batches/${ID}/kick`, {})).status).toBe(202); // duplicate name: ignored
    expect(f.kicks.size).toBe(1);
  });
  it('a scheduled batch takes translation edits only (Unschedule to edit)', async () => {
    await schedule();
    const proposed = (stored(memberPath()) as BatchMember).proposed;
    const de = await call(
      `/batches/${ID}/save`,
      saveBody(withText(proposed, 'de', 'Kommend'), proposed),
      TRANSLATOR,
    );
    expect(de.status).toBe(200);
    expect(storedBatch()).toMatchObject({
      status: 'scheduled',
      contentRevision: 1,
      scheduledContentRevision: 1,
    });
    const afterDe = (stored(memberPath()) as BatchMember).proposed;
    const en = await call(
      `/batches/${ID}/save`,
      saveBody(withText(afterDe, 'en', 'v3'), afterDe),
      EDITOR,
    );
    expect([en.status, en.body.error]).toEqual([409, 'Unschedule to edit']);
    expect(
      (await call(`/batches/${ID}/remove`, { revision: storedBatch().revision, hashes: [123] }))
        .status,
    ).toBe(409);
  });
  it('unschedule and cancel write the cancelled log and clear due.json', async () => {
    const opId = (await schedule()).body.opId as string;
    const response = await call(`/batches/${ID}/unschedule`, { revision: storedBatch().revision });
    expect(response.status).toBe(200);
    expect(f.subrequests).toBe(7);
    expect(storedBatch()).toMatchObject({ status: 'draft', opId: null, notBefore: null });
    expect(stored(`publish/requests/${opId}.json`)).toBeUndefined();
    expect((stored(`publish/log/${publishMonth(opId)}/${opId}.json`) as Loose).result.status).toBe(
      'cancelled',
    );
    expect(dueSchema.parse(stored('schedule/due.json')).entries).toEqual([]);
    expect(
      (await call(`/batches/${ID}/unschedule`, { revision: storedBatch().revision })).status,
    ).toBe(409);
  });
});

describe('Q2 one open batch per tooltip', () => {
  const other = (status: Batch['status']) => {
    const base = draft({ id: OTHER, name: 'Other' });
    const value =
      status === 'cancelled' ? batchSchema.parse({ ...base, status: 'cancelled' }) : base;
    f.moveData({
      [batchPath(OTHER)]: value,
      [memberPath(456, OTHER)]: member(withText({ ...tooltip(), hash: 456 }, 'en', 'other'), {
        ...tooltip(),
        hash: 456,
      }),
      'tooltips/456.json': { ...tooltip(), hash: 456 },
    });
  };
  const add = () =>
    call(
      `/batches/${ID}/save`,
      saveBody(withText({ ...tooltip(), hash: 456 }, 'en', 'mine'), { ...tooltip(), hash: 456 }),
    );
  it('refuses a tooltip that another open batch holds, from stored members at the head', async () => {
    other('draft');
    const response = await add();
    expect(response.status).toBe(409);
    expect(response.body.details).toEqual({ hashes: [456], batchId: OTHER });
  });
  it('a terminal batch does not hold its old members', async () => {
    other('cancelled');
    expect((await add()).status).toBe(200);
  });
  it('the index is never the guard', async () => {
    other('draft');
    f.moveData({ 'schedule/index.json': { batches: [] } });
    expect((await add()).status).toBe(409);
  });
});

describe('save semantics', () => {
  it('refuses an English change that keeps its revision: batches have no "No translation impact"', async () => {
    const storedProposal = (stored(memberPath()) as BatchMember).proposed;
    const next = {
      ...storedProposal,
      text: { ...storedProposal.text, en: { ...storedProposal.text.en!, text: 'kept revision' } },
    };
    const response = await call(
      `/batches/${ID}/save`,
      { ...saveBody(next, storedProposal), noTranslationImpact: true },
      EDITOR,
    );
    expect(response.status).toBe(400);
    const plain = await call(`/batches/${ID}/save`, saveBody(next, storedProposal), EDITOR);
    expect(plain.status).toBe(422);
    expect(plain.body.error).toBe(
      'Tooltip 123: English text changed without a new English revision',
    );
    expect((stored(memberPath()) as BatchMember).proposed).toEqual(storedProposal);
  });
  it('merges against the stored proposal and reports conflicts like /save', async () => {
    const storedProposal = (stored(memberPath()) as BatchMember).proposed;
    // A client that started before a translator's save still merges cleanly.
    await call(
      `/batches/${ID}/save`,
      saveBody(withText(storedProposal, 'de', 'Kommend'), storedProposal),
      TRANSLATOR,
    );
    const merged = await call(
      `/batches/${ID}/save`,
      saveBody(withText(storedProposal, 'en', 'v2'), storedProposal),
      EDITOR,
    );
    expect(merged.status).toBe(200);
    const after = (stored(memberPath()) as BatchMember).proposed;
    expect([after.text.en?.text, after.text.de?.text]).toEqual(['v2', 'Kommend']);
    // Two edits of the same field conflict.
    const conflict = await call(
      `/batches/${ID}/save`,
      saveBody(withText(storedProposal, 'en', 'v3'), storedProposal),
      EDITOR,
    );
    expect(conflict.status).toBe(409);
    expect(conflict.body.conflicts[0].fields).toEqual(['text.en']);
  });
  it('an add must start from current at the head', async () => {
    const response = await call(
      `/batches/${ID}/save`,
      saveBody(withText({ ...tooltip(), hash: 456 }, 'en', 'x'), { ...tooltip(), hash: 456 }),
    );
    expect(response.status).toBe(409);
    expect(response.body.conflicts[0].fields).toEqual(['$exists']);
  });
  it('a stamp-only save is a no-op', async () => {
    const proposal = (stored(memberPath()) as BatchMember).proposed;
    const restamped = {
      ...proposal,
      text: { ...proposal.text, en: { ...proposal.text.en!, updatedAt: '2026-11-12T00:00:00Z' } },
    };
    const commits = f.commits.length;
    const response = await call(`/batches/${ID}/save`, saveBody(restamped, proposal));
    expect(response.body.commit).toBeNull();
    expect(f.commits.length).toBe(commits);
  });
  it('saves a member larger than the former 8 KiB cap', async () => {
    const proposal = (stored(memberPath()) as BatchMember).proposed;
    const huge = withText(proposal, 'de', 'x'.repeat(30 * 1024));
    expect((await call(`/batches/${ID}/save`, saveBody(huge, proposal))).status).toBe(200);
    expect((stored(memberPath()) as BatchMember).proposed.text.de).toEqual(huge.text.de);
  });
  it('moves overflowing events to events/<seq>.json in the same commit (root ruling)', async () => {
    const many = Array.from({ length: 200 }, (_, index) => ({
      at: '2026-11-01T00:00:00Z',
      by: alice,
      action: 'save' as const,
      revision: 2,
      contentRevision: 1,
      hashes: [index],
    }));
    f.moveData({ [batchPath()]: draft({ events: many }) });
    const proposal = (stored(memberPath()) as BatchMember).proposed;
    await call(`/batches/${ID}/save`, saveBody(withText(proposal, 'de', 'a'), proposal));
    expect(stored(eventArchivePath(ID, 0))).toEqual({ events: many.slice(0, 181) });
    expect(storedBatch().events).toHaveLength(20);
    expect(storedBatch().events[0]).toEqual(many[181]);
    const next = (stored(memberPath()) as BatchMember).proposed;
    const response = await call(`/batches/${ID}/save`, saveBody(withText(next, 'de', 'b'), next));
    expect(response.status).toBe(200);
    expect(stored(eventArchivePath(ID, 181))).toEqual({ events: [many[181]] });
    expect(eventArchivePath(ID, 1)).toBe(`${dir()}/events/00000001.json`);
  });
});

describe('final batches (the publisher stops counting them as upcoming)', () => {
  const opId = newUlid();
  const claim = { opId, claimedAt: '2026-11-13T10:00:00Z' };
  const final = {
    cancelled: () => draft({ status: 'cancelled' }),
    published: () =>
      draft({
        status: 'published',
        opId,
        notBefore: nowMinute(Date.now() - 60 * 60_000),
        zone: 'UTC',
        scheduledContentRevision: 1,
        claim,
        result: {
          opId,
          status: 'published',
          landedAt: '2026-11-13T10:01:00Z',
          landedAtSource: 'cas',
          recordedAt: '2026-11-13T10:02:00Z',
          exportNow: '2026-11-13T10:00:30Z',
          liveCommit: '2'.padStart(40, '0'),
        },
      }),
  };
  it.each(
    (['cancelled', 'published'] as const).flatMap((status) =>
      [false, true].map((preparation) => ({ status, preparation })),
    ),
  )('no route changes a $status batch (preparation $preparation)', async (mode) => {
    vi.mocked(switches.preparation).mockReturnValue(mode.preparation);
    f.moveData({
      '.publisher/PIN': pin,
      [batchPath()]: final[mode.status](),
    });
    const commits = f.commits.length;
    const before = structuredClone(f.current());
    const revision = storedBatch().revision;
    const next = withText(tooltip(), 'en', 'revived');
    const requestId = newUlid();
    const change = { hash: 123, base: withText(tooltip(), 'en', 'upcoming'), next };
    const id = mode.preparation ? { requestId } : {};
    const off = mode.preparation ? 409 : 503;
    for (const [route, value, status] of [
      ['save', { ...id, revision, changes: [change], message: 'Revive' }, 409],
      ['stage', { revision, requestId, part: 0, changes: [change], message: 'Revive' }, off],
      ['stage', { revision, requestId, finish: true }, off],
      ['rebase', { revision, hash: 123, base: tooltip(), next }, 409],
      ['remove', { revision, hashes: [123] }, 409],
      ['schedule', { ...id, revision, notBefore: later(), zone: 'UTC' }, 409],
      ['retry', { revision, requestId }, off],
      ['unschedule', { revision }, 409],
      ['cancel', { revision }, 409],
      ['resolve', { hash: 123, expectedCurrent: null, choices: {} }, 404],
      ['kick', {}, 409],
    ] as const)
      for (const user of [MAINTAINER, EDITOR])
        expect([route, (await call(`/batches/${ID}/${route}`, value, user)).status]).toEqual([
          route,
          status,
        ]);
    expect(f.commits.length).toBe(commits);
    expect(f.current()).toEqual(before);
  });
});

describe('resolve', () => {
  const published = () => {
    const opId = newUlid();
    const base = tooltip();
    const proposed = withText(withText(base, 'en', 'upcoming'), 'de', 'Kommend');
    const current = withText(base, 'en', 'edited meanwhile');
    f.moveData({
      [batchPath()]: draft({
        status: 'published',
        opId,
        notBefore: nowMinute(Date.now() - 60 * 60_000),
        zone: 'UTC',
        scheduledContentRevision: 1,
        claim: { opId, claimedAt: '2026-11-13T10:00:00Z' },
        result: {
          opId,
          status: 'published',
          landedAt: '2026-11-13T10:01:00Z',
          landedAtSource: 'cas',
          recordedAt: '2026-11-13T10:02:00Z',
          exportNow: '2026-11-13T10:00:30Z',
          liveCommit: '2'.padStart(40, '0'),
        },
      }),
      'tooltips/123.json': current,
      'schedule/activation-conflicts/123.json': {
        hash: 123,
        batchId: ID,
        opId,
        fields: (activate({ base, current, proposed }) as { fields: string[] }).fields,
        changed: changedFields(base, proposed),
        base,
        proposed,
        currentAtRecord: current,
      },
    });
    return { base, proposed, current };
  };
  it('applies clean fields, requires a choice per conflict, and deletes the file in one commit', async () => {
    const { current } = published();
    const expectedCurrent = await contentHash(current);
    const missing = await call(`/batches/${ID}/resolve`, {
      hash: 123,
      expectedCurrent,
      choices: {},
    });
    expect([missing.status, missing.body.missing]).toEqual([409, ['text.en']]);
    const moved = await call(`/batches/${ID}/resolve`, {
      hash: 123,
      expectedCurrent: 'f'.repeat(64),
      choices: { 'text.en': 'current' },
    });
    expect(moved.status).toBe(409);
    expect(moved.body.current).toEqual(current);
    const ok = await call(`/batches/${ID}/resolve`, {
      hash: 123,
      expectedCurrent,
      choices: { 'text.en': 'current' },
    });
    expect(ok.status).toBe(200);
    expect(f.subrequests).toBe(5);
    const written = stored('tooltips/123.json') as Tooltip;
    expect([written.text.en?.text, written.text.de?.text]).toEqual(['edited meanwhile', 'Kommend']);
    expect(stored('schedule/activation-conflicts/123.json')).toBeUndefined();
    expect(storedBatch().events.at(-1)).toMatchObject({ action: 'resolve', hashes: [123] });
    expect(String(f.commits.at(-1)!.message).trimEnd().split('\n').at(-1)).toBe(
      'Clarity-Changed: 123=de',
    );
  });
  it('asks about a batch translation whose numbers belong to neither English, and keeps current', async () => {
    const base = withText(withText(tooltip(), 'en', 'Deals 10 damage'), 'de', '#{=1} Schaden');
    const current = withText(base, 'en', 'Deals 15 damage');
    const proposed = withText(withText(base, 'en', 'Deals 10 fire damage'), 'de', '#{=2} Feuer');
    proposed.text.en!.numbers = { ids: [2], next: 3, retired: {} };
    published();
    const path = 'schedule/activation-conflicts/123.json';
    const conflict = { ...(stored(path) as object), base, proposed, currentAtRecord: current };
    f.moveData({ [path]: conflict, 'tooltips/123.json': current });
    const expectedCurrent = await contentHash(current);
    const resolve = (choices: object) =>
      call(`/batches/${ID}/resolve`, { hash: 123, expectedCurrent, choices });
    const asked = await resolve({ 'text.en': 'current' });
    expect([asked.status, asked.body.missing]).toEqual([409, ['text.de']]);
    const refused = await resolve({ 'text.en': 'current', 'text.de': 'upcoming' });
    expect(refused.status).toBe(422);
    expect((await resolve({ 'text.en': 'current', 'text.de': 'current' })).status).toBe(200);
    expect(stored(path)).toBeUndefined();
    expect(stored('tooltips/123.json')).toEqual(current);
  });
  it('S4: keeping older current English marks an upcoming translation outdated without fallback', async () => {
    const { current } = published();
    const path = 'schedule/activation-conflicts/123.json';
    const conflict = stored(path) as { proposed: Tooltip };
    const upcoming = withText(withText(tooltip(), 'en', 'later upcoming'), 'de', 'Kommend');
    f.moveData({ [path]: { ...(stored(path) as object), proposed: upcoming } });
    expect(Date.parse(upcoming.text.de!.sourceUpdatedAt!)).toBeGreaterThan(
      Date.parse(current.text.en!.updatedAt),
    );
    const result = await call(
      `/batches/${ID}/resolve`,
      {
        hash: 123,
        expectedCurrent: await contentHash(current),
        choices: { 'text.en': 'current' },
      },
      EDITOR,
    );
    expect(result.status).toBe(200);
    const written = stored('tooltips/123.json') as Tooltip;
    expect(written.text.en).toEqual(current.text.en);
    expect(written.text.de).toEqual({
      ...upcoming.text.de,
      sourceUpdatedAt: new Date(Date.parse(current.text.en!.updatedAt) - 1).toISOString(),
    });
    expect(translationStateOf(written, 'de').state).toBe('outdated');
    expect(usesEnglishFallback(written, 'de')).toBe(false);
    expect(conflict.proposed.text.de?.text).toBe('Kommend');
  });

  it('choosing upcoming English older than current restamps it, so current translations show outdated', async () => {
    const { current } = published();
    const withFrench: Tooltip = {
      ...current,
      text: {
        ...current.text,
        fr: {
          text: 'courant',
          updatedAt: current.text.en!.updatedAt,
          updatedBy: 'eve',
          sourceUpdatedAt: current.text.en!.updatedAt,
        },
      },
    };
    f.moveData({ 'tooltips/123.json': withFrench });
    const file = stored('schedule/activation-conflicts/123.json') as BatchMember & {
      currentAtRecord: Tooltip;
    };
    // The upcoming English is the older revision here.
    expect(Date.parse(file.proposed.text.en!.updatedAt)).toBeLessThan(
      Date.parse(current.text.en!.updatedAt),
    );
    const ok = await call(`/batches/${ID}/resolve`, {
      hash: 123,
      expectedCurrent: await contentHash(withFrench),
      choices: { 'text.en': 'upcoming' },
    });
    expect(ok.status).toBe(200);
    const written = stored('tooltips/123.json') as Tooltip;
    expect(written.text.en?.text).toBe('upcoming');
    expect(Date.parse(written.text.en!.updatedAt)).toBeGreaterThan(
      Date.parse(current.text.en!.updatedAt),
    );
    expect(written.text.en?.updatedBy).toBe('alice');
    expect(written.text.fr).toEqual(withFrench.text.fr);
    expect(translationStateOf(written, 'fr').state).toBe('outdated');
  });
  it('asks about a translation whose exported lines do not fit the chosen English', async () => {
    const line = (words: string) => `Text.\nexport Info (\n${words}\n)`;
    const path = 'schedule/activation-conflicts/123.json';
    const resolve = async (current: Tooltip, choices: Record<string, string>) =>
      call(`/batches/${ID}/resolve`, {
        hash: 123,
        expectedCurrent: await contentHash(current),
        choices,
      });
    published();
    const file = stored(path) as { base: Tooltip };
    const plain = withText(file.base, 'de', 'Deutsch');
    const lined = withText(withText(plain, 'en', line('Line')), 'de', line('Zeile'));
    for (const [base, current, proposed, reason] of [
      [plain, withText(plain, 'en', 'edited'), lined, 'has the exported line Info, which this English does not have'],
      [
        lined,
        withText(lined, 'en', line('edited')),
        withText(withText(lined, 'en', 'later'), 'de', 'Ohne'),
        'leaves out the exported line Info, which this English has',
      ],
    ] as const) {
      f.moveData({ 'tooltips/123.json': current, [path]: { ...file, base, proposed } });
      expect(await resolve(current, { 'text.en': 'current' })).toMatchObject({
        status: 409,
        body: { missing: ['text.de'], error: expect.stringContaining(reason) },
      });
      expect(await resolve(current, { 'text.en': 'current', 'text.de': 'upcoming' })).toMatchObject({
        status: 422,
        body: { error: expect.stringContaining(reason) },
      });
      const kept = await resolve(current, { 'text.en': 'current', 'text.de': 'current' });
      expect(kept.status, JSON.stringify(kept.body)).toBe(200);
      expect((stored('tooltips/123.json') as Tooltip).text.de).toEqual(current.text.de);
      f.moveData({ [batchPath()]: { ...storedBatch(), status: 'published' } });
    }
  });

  const removedInfo = {
    'config/globals-in-place.json': {
      state: 'active',
      destination: 'live',
      legacyData: 'a'.repeat(40),
      legacyLive: 'b'.repeat(40),
      migratedLive: 'b'.repeat(40),
      translationAge: true,
    },
    'live/removed-lines.json': {
      version: 1,
      destination: 'live',
      lines: [
        { kind: 'tooltip', hash: 200, name: 'Info', removedAt: '2026-11-01T00:00:00Z', kept: { de: 'x' } },
      ],
    },
    'tooltips/200.json': { ...tooltip(), hash: 200 },
  };
  const broken = {
    'config/globals-in-place.json': { ...removedInfo['config/globals-in-place.json'], state: 'on' },
  };
  const brokenRefusal = {
    status: 502,
    body: { error: 'Invalid repository file: config/globals-in-place.json' },
  };
  const refusal = {
    error: expect.stringContaining('uses Info, which was removed in English. Remove it from the text.'),
  };
  it('refuses a new use of a removed line in a rebase, but not one that Current has', async () => {
    f.env.LIVE_BRANCH = 'live';
    f.moveData({ ...removedInfo, 'tooltips/123.json': tooltip() });
    const rebase = (base: Tooltip, next: Tooltip) =>
      call(`/batches/${ID}/rebase`, { revision: storedBatch().revision, hash: 123, base, next });
    const using = withText(tooltip(), 'de', 'Text\nimport Info from 200');
    expect(await rebase(tooltip(), using)).toMatchObject({ status: 422, body: refusal });
    f.moveData({ 'tooltips/123.json': using });
    f.moveData(broken);
    const next = withText(using, 'en', 'other words');
    expect(await rebase(using, next)).toMatchObject(brokenRefusal);
    f.moveData(removedInfo);
    expect((await rebase(using, next)).status).toBe(200);
  });
  it.each([200, 789])('refuses a resolution that starts to use a removed line of %s', async (from) => {
    const { current } = published();
    f.env.LIVE_BRANCH = 'live';
    f.aliases = { ...f.aliases, 789: { to: 200, kind: 'sandbox' } };
    const path = 'schedule/activation-conflicts/123.json';
    const file = stored(path) as { proposed: Tooltip };
    f.moveData({
      ...removedInfo,
      [path]: { ...file, proposed: withText(file.proposed, 'de', `Text\nimport Info from ${from}`) },
    });
    const resolved = await call(`/batches/${ID}/resolve`, {
      hash: 123,
      expectedCurrent: await contentHash(current),
      choices: { 'text.en': 'upcoming' },
    });
    expect(resolved).toMatchObject({ status: 422, body: refusal });
    f.moveData(broken);
    expect(
      await call(`/batches/${ID}/resolve`, {
        hash: 123,
        expectedCurrent: await contentHash(current),
        choices: { 'text.en': 'upcoming' },
      }),
    ).toMatchObject(brokenRefusal);
  });

  it('with the translation age rule, the record names the new time of the English', async () => {
    const { current } = published();
    const translated = (updatedAt: string) => ({
      text: 'courant',
      updatedAt,
      updatedBy: 'eve',
      sourceUpdatedAt: updatedAt,
    });
    const first = current.text.en!.updatedAt;
    const withFrench = { ...current, text: { ...current.text, fr: translated(first) } };
    f.moveData({
      'tooltips/123.json': withFrench,
      'config/globals-in-place.json': {
        state: 'active',
        destination: f.env.LIVE_BRANCH,
        legacyData: 'a'.repeat(40),
        legacyLive: 'b'.repeat(40),
        migratedLive: 'b'.repeat(40),
        translationAge: true,
      },
    });
    const ok = await call(`/batches/${ID}/resolve`, {
      hash: 123,
      expectedCurrent: await contentHash(withFrench),
      choices: { 'text.en': 'upcoming' },
    });
    expect(ok.status).toBe(200);
    const { en, fr } = (stored('tooltips/123.json') as Tooltip).text;
    expect(en!.text).toBe('upcoming');
    expect(en!.replaced).toEqual({ [first]: en!.updatedAt });
    expect(firstEnglishChange(en, fr!.sourceUpdatedAt)).toBe(Date.parse(en!.updatedAt));
  });
  it('refuses #{d} and <enhanced/> from the upcoming text unless the PIN declares markupBraces', async () => {
    const { current } = published();
    const path = 'schedule/activation-conflicts/123.json';
    const file = stored(path) as Record<string, Loose>;
    f.moveData({
      [path]: { ...file, proposed: withText(file.proposed, 'en', 'Deals #{d}x <enhanced/>.') },
    });
    const resolve = async () =>
      call(`/batches/${ID}/resolve`, {
        hash: 123,
        expectedCurrent: await contentHash(current),
        choices: { 'text.en': 'upcoming' },
      });
    f.moveData({ '.publisher/PIN': oldPin });
    const refused = await resolve();
    expect(refused.status).toBe(422);
    expect(refused.body.error).toContain('older than publisher version 1');
    f.moveData({ '.publisher/PIN': pin });
    expect((await resolve()).status).toBe(200);
    expect((stored('tooltips/123.json') as Tooltip).text.en?.text).toBe('Deals #{d}x <enhanced/>.');
  });
  it('maps an existence choice that no longer applies to 409 with per-field missing', async () => {
    const { current } = published();
    const response = await call(`/batches/${ID}/resolve`, {
      hash: 123,
      expectedCurrent: await contentHash(current),
      choices: { $exists: 'upcoming' },
    });
    expect(response.status).toBe(409);
    expect(response.body.missing).toEqual(['text.en']);
  });
  it('refuses choices for fields the batch does not change', async () => {
    const { current } = published();
    const response = await call(`/batches/${ID}/resolve`, {
      hash: 123,
      expectedCurrent: await contentHash(current),
      choices: { 'text.en': 'current', custom: 'upcoming' },
    });
    expect(response.status).toBe(400);
  });
});

describe('cron tick', () => {
  const due = (notBefore: string, claimed = false) =>
    f.moveData({
      'schedule/due.json': { entries: [{ batchId: ID, opId: newUlid(), notBefore, claimed }] },
    });
  it('kicks at most once per name, re-kicks a stuck set every 10 minutes, and skips not-due work', async () => {
    due(nowMinute(Date.now() + 10 * 60_000));
    f.subrequests = 0;
    expect(await scheduleTick(f.env)).toEqual({ status: 'idle' });
    expect(f.subrequests).toBe(2);
    const notBefore = nowMinute(Date.now() - 60_000);
    due(notBefore, true); // a claimed entry whose run died still counts (R11)
    const now = Date.now();
    f.subrequests = 0;
    const first = await scheduleTick(f.env, now);
    expect(first.status).toBe('kicked');
    expect(f.subrequests).toBe(3);
    const compact = notBefore.slice(0, 16).replace(/[-T:]/g, '');
    expect(first).toMatchObject({
      path: `publish/kicks/due-${compact}-${Math.floor(now / 600_000)}.json`,
    });
    expect((await scheduleTick(f.env, now)).status).toBe('duplicate');
    expect((await scheduleTick(f.env, now + 10 * 60_000)).status).toBe('kicked');
    expect(f.kicks.size).toBe(2);
  });
  it('dispatches by event.cron: the minute trigger never purges reports', async () => {
    const pending: Promise<unknown>[] = [];
    worker.scheduled({ cron: '* * * * *', scheduledTime: 0 }, f.env, {
      waitUntil: (p) => pending.push(p),
    });
    expect(await Promise.all(pending)).toEqual([{ status: 'idle' }]);
  });
});

describe('/publish admission with the switch ON', () => {
  it('refuses hashes with an activation conflict file in the same read', async () => {
    const { publishableHash } = await import('@clarity/core');
    f.moveData({ 'schedule/activation-conflicts/123.json': { hash: 123 } });
    const opId = newUlid();
    const response = await call('/publish', {
      opId,
      hashes: [123],
      expected: { 123: await publishableHash(tooltip(), f.aliases) },
    });
    expect(response.status).toBe(409);
    expect(response.body.error).toContain('unresolved batch activation');
    // Same subrequests as an accepted publish's reads: the listing joins the snapshot.
    f.moveData({
      'schedule/activation-conflicts/123.json': undefined,
      'schedule/activation-conflicts/9.json': { hash: 9 },
    });
    const accepted = await call('/publish', {
      opId: newUlid(),
      hashes: [123],
      expected: { 123: await publishableHash(tooltip(), f.aliases) },
    });
    expect(accepted.status).toBe(202);
    expect(f.subrequests).toBe(7);
  });
});

describe('GitHub.publishSnapshot trees (names-only listing)', () => {
  it('lists nested names in the same single read, null for a missing directory', async () => {
    const { GitHub } = await import('../src/github.js');
    const github = new GitHub(f.env);
    f.subrequests = 0;
    const snapshot = await github.publishSnapshot(
      ['config/permissions.json'],
      [],
      [
        { path: 'schedule/batches', depth: 3 },
        { path: 'schedule/activation-conflicts', depth: 1 },
      ],
    );
    expect(f.subrequests).toBe(2); // token + ONE GraphQL
    expect(snapshot.trees[1]).toBeNull();
    const batchDir = snapshot.trees[0]!.find(({ name }) => name === ID)!;
    expect(batchDir.entries).toEqual([
      { name: 'batch.json' },
      { name: 'tooltips', entries: [{ name: '123.json' }] },
    ]);
  });
  it('keeps the query unchanged without trees and refuses bad listing paths', async () => {
    const { GitHub } = await import('../src/github.js');
    const github = new GitHub(f.env);
    await expect(github.publishSnapshot([], [], [{ path: '../x', depth: 1 }])).rejects.toThrow(
      'Invalid publish paths',
    );
    await expect(github.publishSnapshot([], [], [{ path: 'schedule', depth: 4 }])).rejects.toThrow(
      'Invalid publish paths',
    );
    const calls = (fetch as unknown as { mock: { calls: [unknown, RequestInit][] } }).mock.calls;
    await github.publishSnapshot(['config/permissions.json']);
    const query = JSON.parse(String(calls.at(-1)![1].body)).query as string;
    expect(query).toBe(
      'query($owner:String!,$name:String!,$branch:String!,$p0:String!){repository(owner:$owner,name:$name){ref(qualifiedName:$branch){target{... on Commit{oid tree{oid} o0:file(path:$p0){object{... on Blob{oid isTruncated text}}}}}}}}',
    );
  });
});

describe('Worker caps (CPU gate, root option A)', () => {
  it('adds to a draft batch beyond the old membership limit and bounds each synchronous write', async () => {
    const { saveChangeCap, scheduledSaveChangeCap } = await import('../src/schedule/store.js');
    expect([saveChangeCap, scheduledSaveChangeCap]).toEqual([15, 10]);
    const hashes = Array.from({ length: 15 }, (_, i) => 1000 + i);
    const files: Record<string, unknown> = {};
    for (const hash of hashes) {
      files[`tooltips/${hash}.json`] = { ...tooltip(), hash };
      files[memberPath(hash)] = member(withText({ ...tooltip(), hash }, 'en', 'x'), {
        ...tooltip(),
        hash,
      });
    }
    f.moveData(files);
    f.moveData({ 'tooltips/9999.json': { ...tooltip(), hash: 9999 } });
    const add = await call(
      `/batches/${ID}/save`,
      saveBody(withText({ ...tooltip(), hash: 9999 }, 'en', 'y'), { ...tooltip(), hash: 9999 }),
    );
    expect(add.status).toBe(200);
    const tooMany = await call(`/batches/${ID}/save`, {
      revision: storedBatch().revision,
      changes: Array.from({ length: saveChangeCap + 1 }, (_, i) => ({
        hash: 2000 + i,
        base: null,
        next: { ...tooltip(), hash: 2000 + i },
      })),
      message: 'Too many',
    });
    expect(tooMany.status).toBe(400);
  });
  it('a scheduled batch takes at most scheduledSaveChangeCap changes per save', async () => {
    const { scheduledSaveChangeCap } = await import('../src/schedule/store.js');
    expect((await schedule()).status).toBe(202);
    const old = stored(memberPath()) as BatchMember;
    f.subrequests = 0;
    const response = await call(`/batches/${ID}/save`, {
      revision: storedBatch().revision,
      changes: Array.from({ length: scheduledSaveChangeCap + 1 }, (_, i) => ({
        hash: 2000 + i,
        base: null,
        next: { ...tooltip(), hash: 2000 + i },
      })),
      message: 'Too many',
    });
    expect([response.status, response.body.error]).toEqual([
      422,
      `A scheduled batch takes at most ${scheduledSaveChangeCap} changes per save`,
    ]);
    // Refused after the one state read: no aliases, snapshots, or pushed.json are loaded.
    expect(f.subrequests).toBe(2);
    expect(stored(memberPath())).toEqual(old);
  });
});

describe('round-1 review fixes', () => {
  it('never stores a stamp-only difference (scheduled translation save keeps English stamps, I5)', async () => {
    f.moveData({
      'config/permissions.json': {
        users: { ...config.users, [EDITOR]: { ...config.users[EDITOR], languages: ['de'] } },
      },
    });
    await schedule();
    const old = stored(memberPath()) as BatchMember;
    const digest = await approvedDigest([old]);
    const next: Tooltip = {
      ...old.proposed,
      text: {
        ...old.proposed.text,
        en: { ...old.proposed.text.en!, updatedAt: '2027-11-01T00:00:00Z' },
        de: {
          text: 'Kommend',
          updatedAt: '2026-11-13T00:00:00Z',
          updatedBy: 'dan',
          sourceUpdatedAt: old.proposed.text.en!.updatedAt,
        },
      },
    };
    const response = await call(`/batches/${ID}/save`, saveBody(next, old.proposed), EDITOR);
    expect(response.status).toBe(200);
    const after = stored(memberPath()) as BatchMember;
    expect(after.proposed.text.en).toEqual(old.proposed.text.en);
    expect(after.proposed.text.de?.text).toBe('Kommend');
    expect(await approvedDigest([after])).toBe(digest);
    expect(storedBatch().contentRevision).toBe(1);
  });
  it('adds keep current values for stamp-only fields', async () => {
    const current = { ...tooltip(), hash: 456 };
    f.moveData({ 'tooltips/456.json': current });
    // German is stamped against the stored English; only the English stamp drifts.
    const translated = withText(current, 'de', 'neu');
    const next = {
      ...translated,
      text: {
        ...translated.text,
        en: { ...current.text.en!, updatedAt: '2027-01-01T00:00:00Z' },
      },
    };
    expect((await call(`/batches/${ID}/save`, saveBody(next, current))).status).toBe(200);
    const added = stored(memberPath(456)) as BatchMember;
    expect(added.proposed.text.en).toEqual(current.text.en);
    expect(changedFields(added.base, added.proposed)).toEqual(['text.de']);
  });
  it('refuses batch write bodies over 300 KiB (as /publish)', async () => {
    const proposal = (stored(memberPath()) as BatchMember).proposed;
    const base = withText(proposal, 'fr', 'x'.repeat(180_000));
    const next = withText(base, 'de', 'Neu');
    expect((await call(`/batches/${ID}/save`, saveBody(next, base))).status).toBe(413);
  });
});

describe('round-1 independent review fixes', () => {
  it('refuses a member the generator has since aliased, at schedule and at save', async () => {
    f.aliases = { 123: { to: 555, kind: 'sandbox' } };
    const response = await schedule();
    expect([response.status, response.body.error]).toEqual([
      422,
      'Tooltip 123 is an alias; edit canonical tooltip 555',
    ]);
    const proposal = (stored(memberPath()) as BatchMember).proposed;
    const save = await call(
      `/batches/${ID}/save`,
      saveBody(withText(proposal, 'de', 'x'), proposal),
      TRANSLATOR,
    );
    expect(save.status).toBe(422);
  });
  it('a scheduled translation save may not make a field unpublished (root ruling)', async () => {
    // Live is the published snapshot = base; then current German is saved but not published.
    f.moveData({
      'live/pushed.json': { 123: 'a'.repeat(64) },
      'live/tooltips/123.json': tooltip(),
    });
    expect((await schedule()).status).toBe(202);
    const old = stored(memberPath()) as BatchMember;
    f.moveData({ 'live/tooltips/123.json': withText(tooltip(), 'de', 'Live Deutsch') });
    const response = await call(
      `/batches/${ID}/save`,
      saveBody(withText(old.proposed, 'de', 'Kommend'), old.proposed),
      TRANSLATOR,
    );
    expect(response.status).toBe(409);
    expect(response.body.details).toEqual({ members: [{ hash: 123, fields: ['text.de'] }] });
    expect(stored(memberPath())).toEqual(old);
  });
  it('a scheduled translation save over a stale member asks for a rebase, not a publish', async () => {
    f.moveData({
      'live/pushed.json': { 123: 'a'.repeat(64) },
      'live/tooltips/123.json': tooltip(),
    });
    expect((await schedule()).status).toBe(202);
    const old = stored(memberPath()) as BatchMember;
    // Pushed but no published snapshot: composition reports C3 stale.
    f.moveData({ 'live/tooltips/123.json': undefined });
    const response = await call(
      `/batches/${ID}/save`,
      saveBody(withText(old.proposed, 'de', 'Kommend'), old.proposed),
      TRANSLATOR,
    );
    expect(response.status).toBe(409);
    expect(response.body.error).toBe(
      'Current changed under this batch; rebase the listed tooltips',
    );
    expect(response.body.details.members[0].reason).toContain('No published snapshot');
    expect(stored(memberPath())).toEqual(old);
  });
  it('a translator edit merges over a moved English proposal (checkEdit against the client base)', async () => {
    const original = (stored(memberPath()) as BatchMember).proposed;
    await call(`/batches/${ID}/save`, saveBody(withText(original, 'en', 'v2'), original), EDITOR);
    const response = await call(
      `/batches/${ID}/save`,
      saveBody(withText(original, 'de', 'Kommend'), original),
      TRANSLATOR,
    );
    expect(response.status).toBe(200);
    const after = (stored(memberPath()) as BatchMember).proposed;
    expect([after.text.en?.text, after.text.de?.text]).toEqual(['v2', 'Kommend']);
  });
  it('refuses batch names with control or bidi characters', async () => {
    for (const name of ['x\n\nClarity-Changed: 123=en', 'a\u202Eb', 'tab\there'])
      expect((await call('/batches', { name })).status).toBe(400);
  });
});

describe('markupBraces gate on batch paths (VAR-BRACES output review MUST-1)', () => {
  const braced = 'Deals #{d}x <enhanced/>.';
  const refused = (response: { status: number; body: Record<string, Loose> }) => {
    expect(response.status).toBe(422);
    expect(response.body.error).toContain('older than publisher version 1');
  };
  const withBraces = () => f.moveData({ '.publisher/PIN': pin });
  beforeEach(() => f.moveData({ '.publisher/PIN': oldPin }));

  it('save (edit and add) refuses #{d} and <enhanced/> unless the PIN is version 1', async () => {
    const proposal = (stored(memberPath()) as BatchMember).proposed;
    const edit = () =>
      call(`/batches/${ID}/save`, saveBody(withText(proposal, 'en', braced), proposal));
    refused(await edit());
    const fresh = { ...tooltip(), hash: 456 };
    f.moveData({ 'tooltips/456.json': fresh });
    const add = () => call(`/batches/${ID}/save`, saveBody(withText(fresh, 'en', braced), fresh));
    refused(await add());
    withBraces();
    expect((await edit()).status).toBe(200);
    expect((await add()).status).toBe(200);
  });

  it('rebase refuses them too', async () => {
    const proposed = (stored(memberPath()) as BatchMember).proposed;
    f.moveData({ 'tooltips/123.json': withText(tooltip(), 'fr', 'courant') });
    const rebase = () =>
      call(`/batches/${ID}/rebase`, {
        revision: storedBatch().revision,
        hash: 123,
        base: withText(tooltip(), 'fr', 'courant'),
        next: withText(withText(proposed, 'fr', 'courant'), 'en', braced),
      });
    refused(await rebase());
    withBraces();
    expect((await rebase()).status).toBe(200);
  });

  it('scheduling refuses a stored member that holds them', async () => {
    f.moveData({ [memberPath()]: member(withText(tooltip(), 'en', braced)) });
    refused(await schedule(MAINTAINER, { notBefore: 'now' }));
    withBraces();
    expect((await schedule(MAINTAINER, { notBefore: 'now' })).status).toBe(202);
  });

  it('/publish refuses them while the publisher is on', async () => {
    const { publishableHash } = await import('@clarity/core');
    const current = withText(tooltip(), 'en', braced);
    f.moveData({ 'tooltips/123.json': current });
    const publish = async () =>
      call('/publish', {
        opId: newUlid(),
        hashes: [123],
        expected: { 123: await publishableHash(current, f.aliases) },
      });
    refused(await publish());
    withBraces();
    expect((await publish()).status).toBe(202);
  });
});

it.each([false, true])(
  'S5: actual Upcoming source for convergent English, scheduled %s',
  async (scheduled) => {
    const base = tooltip();
    const proposal = withText(
      tooltip('identical concurrent wording', '2026-11-01T00:00:00.000Z'),
      'de',
      'Alt',
    );
    f.moveData({ [memberPath()]: member(proposal, base) });
    if (scheduled) expect((await schedule()).status).toBe(202);
    const current = tooltip('identical concurrent wording', '2026-11-02T00:00:00.000Z');
    expect(
      (
        await call(
          '/save',
          { changes: [{ hash: 123, base, next: current }], message: 'Current converges' },
          EDITOR,
        )
      ).status,
    ).toBe(200);
    const future = activate({ base, current, proposed: proposal });
    if (!future.ok) throw new Error('Expected clean activation');
    expect(future.tooltip.text.en).toEqual(current.text.en);
    const translated = withText(proposal, 'de', 'Neu');
    translated.text.de!.sourceUpdatedAt = future.tooltip.text.en!.updatedAt;
    const result = await call(`/batches/${ID}/save`, saveBody(translated, proposal), TRANSLATOR);
    expect(result.status).toBe(200);
  },
);

describe('the age of a translation saved into a batch', () => {
  const at = (day: number) => `2026-11-0${day}T00:00:00.000Z`;
  const german = (value: Tooltip, text: string, source: number, day = source): Tooltip => ({
    ...value,
    text: {
      ...value.text,
      de: { text, updatedAt: at(day), updatedBy: 'dan', sourceUpdatedAt: at(source) },
    },
  });
  /** Saves `next` over the stored `proposal`; returns what Upcoming then shows. */
  const upcoming = async (base: Tooltip, current: Tooltip, proposal: Tooltip, next: Tooltip) => {
    f.moveData({ [memberPath()]: member(proposal, base), 'tooltips/123.json': current });
    const response = await call(`/batches/${ID}/save`, saveBody(next, proposal));
    expect(response.status).toBe(200);
    const { proposed } = stored(memberPath()) as BatchMember;
    const result = activate({ base, current, proposed });
    if (!result.ok) throw new Error('Expected clean activation');
    return result.tooltip;
  };

  it('markup alone leaves the outdated German of Current outdated', async () => {
    const base = tooltip('Scorch', at(3));
    const proposal = { ...base, custom: { name: 'Perk', categoryId: 'c' } };
    // German arrived in Current after the tooltip joined the batch.
    const current = german(base, '<solar/>Glut', 1);
    const retagged = await upcoming(
      base,
      current,
      proposal,
      german(proposal, '<solar Glut />', 3, 4),
    );
    expect(retagged.text.de).toEqual({ ...current.text.de, text: '<solar Glut />' });
    const reworded = await upcoming(base, current, proposal, german(proposal, 'Neue Glut', 3, 4));
    expect(reworded.text.de).toMatchObject({ text: 'Neue Glut', sourceUpdatedAt: at(3) });
  });

  it('English set back to the words of Current takes a new translation along', async () => {
    const base = tooltip('Scorch', at(1));
    const proposal = tooltip('Reworded', at(3));
    const shown = await upcoming(base, base, proposal, german(tooltip('Scorch', at(4)), 'Glut', 4));
    expect(shown.text.en).toEqual(base.text.en);
    expect(shown.text.de).toMatchObject({ text: 'Glut', sourceUpdatedAt: at(1) });
  });

  it('a translation of the English before that is saved, and is outdated', async () => {
    const base = tooltip('<solar/>Scorch', at(1));
    const proposal = tooltip('<solar Scorch />', at(4));
    const shown = await upcoming(base, base, proposal, german(proposal, 'Umformuliert', 3, 5));
    expect(translationStateOf(shown, 'de').state).toBe('outdated');
  });

  it('a translation of a newer English in Current is saved beside older batch English, and is outdated', async () => {
    // The English of the batch's base is over 90 days old.
    const base = german(tooltip('Scorch', '2025-06-01T00:00:00.000Z'), 'Glut', 1);
    const proposal = { ...base, text: { ...base.text, en: tooltip('Batch words', at(2)).text.en } };
    const current = {
      ...base,
      text: { ...base.text, en: tooltip('Current words', at(3)).text.en },
    };
    // Opened from Current, before this editor saw that the batch holds the tooltip.
    f.moveData({ [memberPath()]: member(proposal, base), 'tooltips/123.json': current });
    const next = german(current, 'Neue Glut', 3, 4);
    expect((await call(`/batches/${ID}/save`, saveBody(next, current))).status).toBe(200);
    const { proposed } = stored(memberPath()) as BatchMember;
    expect(proposed.text.en!.text).toBe('Batch words');
    expect(proposed.text.de!.text).toBe('Neue Glut');
    expect(translationStateOf(proposed, 'de').state).toBe('outdated');
    expect(usesEnglishFallback(proposed, 'de')).toBe(false);
  });

  it('asks about a translation whose number the batch English lost in the meantime', async () => {
    const base = german(tooltip('Damage 5', at(1)), 'Schaden 5', 1);
    const proposal = { ...base, text: { ...base.text, en: tooltip('No damage', at(2)).text.en } };
    f.moveData({ [memberPath()]: member(proposal, base), 'tooltips/123.json': base });
    const response = await call(
      `/batches/${ID}/save`,
      saveBody(german(base, 'Schaden #{=1}', 1, 3), base),
    );
    expect(response.status).toBe(409);
    const [conflict] = response.body.conflicts;
    expect(conflict).toMatchObject({ head: proposal, fields: ['text.de'] });
  });

  it('a number typed out beside batch English says nothing about newer English in Current', async () => {
    const base = german(tooltip('Deals 10 damage', at(1)), 'Macht #{=1} Schaden', 1);
    const proposal = {
      ...base,
      text: { ...base.text, en: tooltip('Deals 12 damage', at(2)).text.en },
    };
    // The number of Current changed later, and carried into its German.
    const current = german(tooltip('Deals 15 damage', at(3)), 'Macht #{=1} Schaden', 3);
    f.moveData({ [memberPath()]: member(proposal, base), 'tooltips/123.json': current });
    const next = german(proposal, 'Macht 12 Schaden', 2, 4);
    expect((await call(`/batches/${ID}/save`, saveBody(next, proposal))).status).toBe(200);
    const { proposed } = stored(memberPath()) as BatchMember;
    const published = (choice: 'current' | 'upcoming') => {
      const result = resolveActivation({ base, current, proposed, choices: { 'text.en': choice } });
      if (!result.ok || !result.tooltip) throw new Error('Expected a clean resolution');
      return translationStateOf(result.tooltip, 'de').state;
    };
    expect(published('current')).toBe('outdated');
    // The German followed the number of Current: the safe side is outdated here too.
    expect(published('upcoming')).toBe('outdated');
  });

  it('a number typed out is outdated beside English that it does not name', async () => {
    const base = german(tooltip('Deals 10 damage', at(1)), 'Macht #{=1} Schaden', 1);
    const typed = async (words: string, batchDay: number, currentDay: number) => {
      const proposal = {
        ...base,
        text: { ...base.text, en: tooltip('Deals 12 damage', at(batchDay)).text.en },
      };
      const current = german(tooltip(words, at(currentDay)), 'Macht #{=1} Schaden', currentDay);
      f.moveData({ [memberPath()]: member(proposal, base), 'tooltips/123.json': current });
      const next = german(proposal, 'Macht 12 Schaden', batchDay, 5);
      expect((await call(`/batches/${ID}/save`, saveBody(next, proposal))).status).toBe(200);
      const { proposed } = stored(memberPath()) as BatchMember;
      return (['current', 'upcoming'] as const).map((choice) => {
        const result = resolveActivation({
          base,
          current,
          proposed,
          choices: { 'text.en': choice },
        });
        if (!result.ok || !result.tooltip) throw new Error('Expected a clean resolution');
        return translationStateOf(boundTranslationSources(result.tooltip), 'de').state;
      });
    };
    // The batch English is the later one: Current's 15 would stand beside a German 12.
    expect(await typed('Deals 15 damage', 4, 3)).toEqual(['outdated', 'outdated']);
    // The German translates other words of Current, not the batch English.
    const other = 'Deals 10 damage\nHeals allies';
    expect(await typed(other, 2, 3)).toEqual(['outdated', 'outdated']);
    expect(await typed(other, 4, 3)).toEqual(['outdated', 'outdated']);
  });

  it('a number typed out on an older page is outdated beside the newer number of Current', async () => {
    const base = german(tooltip('Deals 10 damage', at(1)), 'Macht #{=1} Schaden', 1);
    const proposal = { ...base, custom: { name: 'Perk', categoryId: 'c' } };
    const current = german(tooltip('Deals 15 damage', at(3)), 'Macht #{=1} Schaden', 3);
    f.moveData({ [memberPath()]: member(proposal, base), 'tooltips/123.json': current });
    const next = german(base, 'Macht 10 Schaden', 1, 1);
    expect((await call(`/batches/${ID}/save`, saveBody(next, base))).status).toBe(200);
    const { proposed } = stored(memberPath()) as BatchMember;
    const result = activate({ base, current, proposed });
    if (!result.ok) throw new Error('Expected clean activation');
    expect(result.tooltip.text.en!.text).toBe('Deals 15 damage');
    expect(result.tooltip.text.de!.text).toBe('Macht 10 Schaden');
    expect(translationStateOf(result.tooltip, 'de').state).toBe('outdated');
  });

  it('a translation that started from Current is saved into a batch that leaves it alone', async () => {
    const base = german(tooltip('Scorch', at(1)), 'Glut', 1);
    const proposal = { ...base, custom: { name: 'Perk', categoryId: 'c' } };
    // German changed in Current after the tooltip joined the batch.
    const current = german(base, 'Neue Glut', 1, 2);
    f.moveData({ [memberPath()]: member(proposal, base), 'tooltips/123.json': current });
    const next = german(current, 'Ganz neue Glut', 1, 3);
    expect((await call(`/batches/${ID}/save`, saveBody(next, current))).status).toBe(200);
    const { proposed } = stored(memberPath()) as BatchMember;
    expect(proposed).toEqual({ ...proposal, text: { ...proposal.text, de: next.text.de } });
  });

  it('a translation of Current is saved beside other English that the batch created', async () => {
    const proposal = tooltip('Batch words', at(2));
    const current = tooltip('Current words', at(3));
    f.moveData({ [memberPath()]: member(proposal, null), 'tooltips/123.json': current });
    const next = german(current, 'Glut', 3, 4);
    expect((await call(`/batches/${ID}/save`, saveBody(next, current))).status).toBe(200);
    const { proposed } = stored(memberPath()) as BatchMember;
    expect(translationStateOf(proposed, 'de').state).toBe('outdated');
  });
});
