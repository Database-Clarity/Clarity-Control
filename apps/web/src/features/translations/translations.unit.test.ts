import { describe, expect, it, vi } from 'vitest';
import { changedWords, changeKey } from './changeSize';
import { type ChangeSize, sortBySize } from './useChangeSizes';
import { type QueueRow, translationIndex } from './queue';
import { type Lang, type LangText, type Tooltip, translationStateOf } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { pendingCell } from '../../services/pendingCopy';
import { stampRevisions } from '../../services/save/enrichers/metadata';
import { needsUpdate, pendingTooltip } from './pendingState';
import { englishDiffFor, findTranslationSource } from './source';
import type { BatchMember } from '@clarity/core/schedule';
import { upcomingState } from '../tooltip/UpcomingSwitch.load';
import type { OpenBatch } from '../tooltip/UpcomingSwitch.store';
import { countUpcoming, filterUpcoming, type LoadedBatch, upcomingCategories, upcomingCoverage, upcomingRows } from './upcoming';
import type { User } from '../../services/api';
import { availableLanguages, entryPath, queuePath } from './worklist';

describe("changeSize", () => {
describe('English change sizes', () => {
  it('counts additions and removals, ignores whitespace, and retains repeated words', () => {
    expect(changedWords('A slow perk.', 'A fast perk.')).toBe(2);
    expect(changedWords('A  perk.\n', 'A perk.')).toBe(0);
    expect(changedWords('one one two', 'one two two')).toBe(2);
    expect(changedWords('', 'two new')).toBe(2);
    expect(changedWords('two old', '')).toBe(2);
  });
  it('separates source revisions and same-timestamp English markup changes', () => {
    const request = { hash: 2, sourceUpdatedAt: '2026-01-01', current: 'A perk' };
    expect(changeKey(request)).not.toBe(changeKey({ ...request, current: '<solar A perk/>' }));
    expect(changeKey(request)).not.toBe(changeKey({ ...request, sourceUpdatedAt: '2026-02-01' }));
  });
  it('sorts known sizes first, keeps ties stable, and leaves unknown and missing last', () => {
    const rows = ['unknown', 'large', 'zero', 'same', 'missing', 'failed'].map((key) => ({
      key,
    })) as QueueRow[];
    const sizes = new Map<string, ChangeSize>([
      ['large', { count: 10 }],
      ['zero', { count: 0 }],
      ['same', { count: 0 }],
      ['failed', { error: 'Offline' }],
    ]);
    expect(sortBySize(rows, sizes, true).map((row) => row.key)).toEqual([
      'zero',
      'same',
      'large',
      'unknown',
      'missing',
      'failed',
    ]);
    expect(sortBySize(rows, sizes, false)).toBe(rows);
  });
});
});

describe("pendingState", () => {
const start = Date.parse('2026-01-01T00:00:00.000Z');

const at = (days: number) => new Date(start + days * 86_400_000).toISOString();


/** English on day 200; German from the English of `source` (undefined: unknown, null: none). */
function tooltip(source: number | null | undefined, hash = 101): Tooltip {
  const german = {
    text: 'Mehr Schaden.',
    updatedAt: at(150),
    updatedBy: 'b',
    ...(source == null ? {} : { sourceUpdatedAt: at(source) }),
  };
  return {
    hash,
    associated: [],
    text: {
      en: { text: 'Deals more damage.', updatedAt: at(200), updatedBy: 'a' },
      ...(source === null ? {} : { de: german }),
    },
  };
}


/** A draft as the editor makes it: typed text names the English it was typed against. */
function typed(base: Tooltip, text: string, lang: Lang = 'de') {
  const entry = {
    text,
    updatedAt: at(300),
    updatedBy: 'me',
    ...(lang === 'en' ? {} : { sourceUpdatedAt: base.text.en!.updatedAt }),
  };
  return { base, next: { ...base, text: { ...base.text, [lang]: entry } } };
}


const state = (saved: Tooltip, draft?: { base: Tooltip; next: Tooltip }) =>
  translationStateOf(pendingTooltip(saved, draft, 'de', at(300)), 'de');


describe('the state once the draft is saved', () => {
  it('confirms the reviewed English without editing German or hiding a newer English revision', () => {
    const base = tooltip(100);
    const draft = {
      base,
      next: base,
      translationRevisions: { de: { commit: 'a'.repeat(40), sourceUpdatedAt: at(200) } },
    };
    const pending = pendingTooltip(base, draft, 'de', at(300));
    expect(pending.text.de).toMatchObject({ text: base.text.de!.text, sourceUpdatedAt: at(200) });
    expect(state(base, draft).state).toBe('current');
    expect(state(base).state).toBe('outdated');
    const head = structuredClone(base);
    head.text.en = { ...head.text.en!, text: 'Another revision.', updatedAt: at(201) };
    expect(state(head, draft)).toMatchObject({ state: 'outdated', ageMs: 86_400_000 });
  });
  it('judges a draft while the Compendium copy of the saved entry still loads', () => {
    const base = tooltip(100);
    const link = { gid: '1', rowKey: 'Perk', snapshot: pendingCell('copy'), snapshotAt: at(1) };
    const saved = { ...base, compendium: link };
    expect(state(saved, typed(base, 'Viel mehr Schaden.')).state).toBe('current');
    expect(state(saved, typed(saved, 'Viel mehr Schaden.')).state).toBe('current');
    expect(state(structuredClone(saved), typed(saved, 'Mehr.')).state).toBe('current');
  });
  it('is the saved state without a draft', () => {
    expect(state(tooltip(null)).state).toBe('missing');
    expect(state(tooltip(200)).state).toBe('current');
    expect(state(tooltip(undefined)).state).toBe('current');
    expect(state(tooltip(199))).toMatchObject({ state: 'outdated', exportedInEnglish: false });
    expect(state(tooltip(110)).exportedInEnglish).toBe(false); // Exactly 90 days.
    expect(state(tooltip(109)).exportedInEnglish).toBe(true);
  });

  it('is current once new words are typed, and outdated again on undo', () => {
    const saved = tooltip(100);
    expect(state(saved, typed(saved, 'Viel mehr Schaden.')).state).toBe('current');
    expect(state(saved, typed(saved, saved.text.de!.text)).state).toBe('outdated');
  });

  it('stays outdated for a markup-only edit, which the save does not stamp', () => {
    const saved = tooltip(100);
    saved.text.de!.text = '<solar/>Mehr Schaden.';
    expect(state(saved, typed(saved, '<solar Mehr /> Schaden.')).state).toBe('outdated');
  });

  it('keeps the saved state under an unsaved English edit alone', () => {
    const saved = tooltip(200);
    expect(state(saved, typed(saved, 'Deals much more damage.', 'en')).state).toBe('current');
    const behind = tooltip(100);
    expect(state(behind, typed(behind, 'Deals much more damage.', 'en')).state).toBe('outdated');
  });

  it('shows a History restore of old text as behind', () => {
    const saved = tooltip(200);
    const draft = typed(saved, 'Alter Text.');
    draft.next.text.de = { ...draft.next.text.de!, updatedAt: at(40), sourceUpdatedAt: at(30) };
    expect(state(saved, draft)).toMatchObject({ state: 'outdated', exportedInEnglish: true });
  });

  it('stays outdated when English moved on after the draft was started', () => {
    const base = tooltip(100);
    const saved = structuredClone(base);
    saved.text.en = { text: 'Deals less damage.', updatedAt: at(250), updatedBy: 'c' };
    expect(state(saved, typed(base, 'Viel mehr Schaden.')).state).toBe('outdated');
  });

  it('shows the saved state while another save conflicts with the draft', () => {
    const base = tooltip(100);
    const draft = typed(base, 'Viel mehr Schaden.');
    const saved = structuredClone(base);
    saved.text.de = { ...saved.text.de!, text: 'Andere Worte.', updatedAt: at(260) };
    expect(state(saved, draft).state).toBe('outdated');
    saved.text.de.sourceUpdatedAt = at(200);
    expect(state(saved, draft).state).toBe('current');
  });

  it('merges a markup-only or no-impact save that kept its stamps', () => {
    const base = tooltip(100);
    base.text.de!.text = '<solar/>Mehr Schaden.';
    const retagged = structuredClone(base);
    retagged.text.de!.text = '<solar Mehr /> Schaden.';
    expect(state(retagged, typed(base, 'Neu.')).state).toBe('outdated'); // A conflict.

    const numbered = tooltip(100);
    numbered.text.en!.text = 'Deals 5 damage.';
    numbered.text.de!.text = 'Schaden: #{=1}';
    const dropped = structuredClone(numbered);
    dropped.text.en = {
      ...dropped.text.en!,
      text: 'Deals damage.',
      numbers: { ids: [], next: 2, retired: { 1: '5' } },
    };
    expect(state(dropped, typed(numbered, 'Neuer Schaden: #{=1}'))).toMatchObject({
      state: 'outdated',
      reason: 'numbers',
    });
  });

  it('retires a number the same draft removes from English', () => {
    const saved = tooltip(200);
    saved.text.en!.text = 'Deals 5 damage.';
    saved.text.de!.text = 'Schaden: #{=1}';
    const draft = typed(saved, 'Neuer Schaden: #{=1}');
    draft.next.text.en = { ...saved.text.en!, text: 'Deals damage.', updatedAt: at(300) };
    expect(state(saved, draft)).toMatchObject({ state: 'outdated', reason: 'numbers' });
    draft.next.text.de!.text = 'Neuer Schaden.';
    expect(state(saved, draft).state).toBe('current');
  });

  it('is missing when the draft removes the translation', () => {
    const saved = tooltip(100);
    const next = structuredClone(saved);
    delete next.text.de;
    expect(state(saved, { base: saved, next }).state).toBe('missing');
  });

  it('keeps the saved state while conflict markers remain', () => {
    const saved = tooltip(100);
    const text = '<<<<<<< mine\nMeins.\n=======\nDeins.\n>>>>>>> theirs';
    expect(state(saved, typed(saved, text)).state).toBe('outdated');
  });

  it('follows a removed number until its token is gone', () => {
    const saved = tooltip(200);
    saved.text.en!.numbers = { ids: [], next: 2, retired: { 1: '5' } };
    saved.text.de!.text = 'Schaden: #{=1}';
    expect(state(saved)).toMatchObject({ state: 'outdated', reason: 'numbers', ageMs: 0 });
    expect(state(saved, typed(saved, 'Nur Schaden: #{=1}')).state).toBe('outdated');
    expect(state(saved, typed(saved, 'Schaden.')).state).toBe('current');
  });
});


it('agrees with the Translations tab on a generated set, saved and as it will be saved', () => {
  let seed = 7;
  const random = (max: number) => (seed = (seed * 48_271) % 2_147_483_647) % max;
  const tooltips: Record<number, Tooltip> = {};
  const items: Record<number, unknown> = {};
  for (let hash = 1000; hash < 1600; hash++) {
    const entry = tooltip([null, undefined, 200, 199, 150, 110, 109, 20][random(8)], hash);
    if (random(10) === 0) entry.text.en!.text = ' ';
    if (random(10) === 0)
      entry.archive = {
        removedAt: at(1),
        lastSeen: { name: 'Gone', categoryId: 'perks', manifestVersion: 'v1' },
      };
    tooltips[hash] = entry;
    items[hash] = {
      hash,
      name: `Item ${hash}`,
      icon: '',
      categoryId: random(10) ? 'perks' : 'inactive-placeholder',
      inGameDescription: '',
    };
  }
  const data = {
    items,
    categories: [{ id: 'perks', label: 'Perks', legacyType: 'perks' }],
    aliases: { 1001: 1002 },
    bundle: { tooltips, pushed: {} },
  } as unknown as EditorData;
  const outdated = (source: EditorData) =>
    new Map(
      translationIndex(source)
        .queue('de')
        .filter((row) => row.state === 'outdated')
        .map((row) => [row.hash, row.exportedInEnglish]),
    );
  const saved = outdated(data);
  expect(saved.size).toBeGreaterThan(100);
  const texts = ['Neu.', 'Mehr Schaden.', '<solar/>Mehr Schaden.'];
  const after: Record<number, Tooltip> = {};
  const pending = new Map<number, boolean | undefined>();
  for (const entry of Object.values(tooltips)) {
    expect(needsUpdate(entry, undefined, 'en', data)).toBeNull();
    expect([entry.hash, needsUpdate(entry, undefined, 'de', data)?.exportedInEnglish]).toEqual([
      entry.hash,
      saved.get(entry.hash),
    ]);
    const draft = typed(entry, texts[random(3)]!);
    if (draft.next.text.de?.text === entry.text.de?.text) draft.next = entry;
    after[entry.hash] = stampRevisions(entry, draft.next, 'me', at(300));
    const update = needsUpdate(entry, draft, 'de', data);
    if (update) pending.set(entry.hash, update.exportedInEnglish);
  }
  const then = outdated({ ...data, bundle: { ...data.bundle, tooltips: after } });
  expect(then.size).toBeGreaterThan(20);
  expect(pending).toEqual(then);
});
});

describe("source", () => {
function version(updatedAt: string, text = 'original English'): { tooltip: Tooltip } {
  return {
    tooltip: { hash: 1, associated: [], text: { en: { text, updatedAt, updatedBy: 'e' } } },
  };
}

const source = '2026-01-01T00:00:00.000Z';


it('searches paginated versions by English revision, not commit date or translation update date', async () => {
  const getHistory = vi
    .fn()
    .mockResolvedValueOnce({ commits: [{ commit: 'a' }] })
    .mockResolvedValueOnce({ commits: [{ commit: 'b' }] })
    // A match may continue on the next page (same-time markup edits), so one more page is read.
    .mockResolvedValueOnce({ commits: [] });
  const getVersion = vi
    .fn()
    .mockResolvedValueOnce(version('2026-02-01T00:00:00Z'))
    .mockResolvedValueOnce(version('2026-01-01T01:00:00+01:00'));
  expect(await findTranslationSource(1, source, { getHistory, getVersion })).toEqual({
    kind: 'found',
    text: 'original English',
  });
  expect(getHistory).toHaveBeenNthCalledWith(2, 1, 2, undefined);
});


it('reports missing revisions explicitly, including the bounded search limit', async () => {
  const getVersion = vi.fn();
  expect(
    await findTranslationSource(1, source, {
      getHistory: vi.fn().mockResolvedValue({ commits: [] }),
      getVersion,
    }),
  ).toMatchObject({ kind: 'missing', reason: expect.stringContaining('not found') });
  expect(getVersion).not.toHaveBeenCalled();
  const getHistory = vi.fn().mockResolvedValue({ commits: [{ commit: 'a' }] });
  getVersion.mockResolvedValue(version('2026-02-01T00:00:00Z'));
  expect(await findTranslationSource(1, source, { getHistory, getVersion })).toMatchObject({
    kind: 'missing',
    reason: expect.stringContaining('600'),
  });
  expect(getHistory).toHaveBeenCalledTimes(20);
  expect(getVersion).toHaveBeenCalledTimes(1);
});


it('propagates unavailable history instead of silently claiming no source exists', async () => {
  await expect(
    findTranslationSource(1, source, {
      getHistory: vi.fn().mockRejectedValue(new Error('HTTP 403')),
      getVersion: vi.fn(),
    }),
  ).rejects.toThrow('HTTP 403');
});


it('takes the oldest English sharing the source time: tagging keeps updatedAt (ELEMENT-TAGS-2)', async () => {
  const getHistory = vi
    .fn()
    .mockResolvedValueOnce({ commits: [{ commit: 'c' }, { commit: 'b' }, { commit: 'a' }] });
  const getVersion = vi
    .fn()
    .mockResolvedValueOnce(version(source, 'Gain <solar Scorch /> and <void Void Breaches />.'))
    .mockResolvedValueOnce(version(source, 'Gain <solar Scorch /> and <void/>Void Breaches.'))
    .mockResolvedValueOnce(version('2025-12-01T00:00:00.000Z', 'Older wording.'));
  expect(await findTranslationSource(1, source, { getHistory, getVersion })).toEqual({
    kind: 'found',
    text: 'Gain <solar Scorch /> and <void/>Void Breaches.',
  });
  // The last page ending on a match still finds it.
  const one = vi.fn().mockResolvedValueOnce({ commits: [{ commit: 'a' }] });
  one.mockResolvedValueOnce({ commits: [] });
  expect(
    await findTranslationSource(1, source, {
      getHistory: one,
      getVersion: vi.fn().mockResolvedValue(version(source, 'Gain <solar/>Scorch.')),
    }),
  ).toEqual({ kind: 'found', text: 'Gain <solar/>Scorch.' });
});


it('offers the English diff for an outdated translation, and for a current one over tagged English', () => {
  const tooltip = (english: string) =>
    ({
      hash: 7,
      associated: [],
      text: {
        en: { text: english, updatedAt: source, updatedBy: 'e' },
        de: { text: 'Deutsch', updatedAt: source, updatedBy: 't', sourceUpdatedAt: source },
      },
    }) as Tooltip;
  const diff = { hash: 7, sourceUpdatedAt: source, current: 'Gain <solar Scorch />.' };
  expect(englishDiffFor(tooltip('Gain <solar Scorch />.'), 'de', 'current')).toEqual(diff);
  // Unwrapping the last tag leaves its icon: the comparison stays reachable (code review F3).
  expect(englishDiffFor(tooltip('Gain <solar/>Scorch.'), 'de', 'current')).toMatchObject({
    current: 'Gain <solar/>Scorch.',
  });
  expect(englishDiffFor(tooltip('Gain Scorch.'), 'de', 'current')).toBeUndefined();
  // Every element the core tags, Prismatic included: untagging leaves its icon, diff reachable.
  expect(
    englishDiffFor(tooltip('Gain <prismatic Transcendence />.'), 'de', 'current'),
  ).toMatchObject({ current: 'Gain <prismatic Transcendence />.' });
  expect(englishDiffFor(tooltip('Gain <prismatic/>Transcendence.'), 'de', 'current')).toMatchObject(
    { current: 'Gain <prismatic/>Transcendence.' },
  );
  expect(englishDiffFor(tooltip('Gain <solar/>Scorch.'), 'de', 'outdated')).toMatchObject({
    current: 'Gain <solar/>Scorch.',
  });
  expect(englishDiffFor(tooltip('Gain <solar Scorch />.'), 'fr', 'missing')).toBeUndefined();
});
});

describe("upcoming", () => {
const t0 = '2026-10-01T00:00:00.000Z';

const t1 = '2026-11-01T00:00:00.000Z';

const t2 = '2026-11-10T00:00:00.000Z';

const entry = (text: string, updatedAt: string, sourceUpdatedAt?: string): LangText => ({
  text,
  updatedAt,
  updatedBy: 'x',
  ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
});

const tooltip = (hash: number, text: Partial<Record<Lang, LangText>>, extra = {}): Tooltip => ({
  hash,
  associated: [],
  text,
  ...extra,
});

const categories = [
  { id: 'perks', label: 'Perks', group: 'Weapons', order: 1 },
  { id: 'mods', label: 'Mods', group: 'Armor', order: 2 },
];

const names: Record<number, [string, string]> = {
  1: ['Alpha', 'perks'],
  2: ['Bravo', 'perks'],
  3: ['Charlie', 'mods'],
  4: ['Delta', 'perks'],
  5: ['Echo', 'perks'],
  6: ['Foxtrot', 'perks'],
  7: ['Golf', 'mods'],
};

function build(tooltips: Tooltip[]): EditorData {
  return {
    categories,
    items: Object.fromEntries(
      Object.entries(names).map(([hash, [name, categoryId]]) => [
        hash,
        { hash: Number(hash), name, icon: '', categoryId, inGameDescription: '' },
      ]),
    ),
    aliases: {},
    bundle: {
      sourceCommit: 'abc',
      generatedAt: t0,
      tooltips: Object.fromEntries(tooltips.map((value) => [value.hash, value])),
      permissions: { users: {} },
      pushed: {},
    },
  } as EditorData;
}

const member = (base: Tooltip | null, proposed: Tooltip): BatchMember => ({
  hash: proposed.hash,
  base,
  baseCommit: '0'.repeat(40),
  proposed,
  updatedAt: t2,
  updatedBy: 'x',
});


// Current saved: German written against the current English everywhere it exists.
const current = {
  1: tooltip(1, { en: entry('One', t0), de: entry('Eins', t0, t0) }),
  2: tooltip(2, { en: entry('Two', t0), de: entry('Zwei', t0, t0) }),
  3: tooltip(3, { en: entry('Three', t0), de: entry('Drei', t0, t0) }),
  // Current German edited after the batch took its base (Q4).
  4: tooltip(4, { en: entry('Four', t0), de: entry('Vier, neu', t2, t0) }),
  5: tooltip(5, { en: entry('Five', t0) }),
};

const base4 = tooltip(4, { en: entry('Four', t0), de: entry('Vier', t0, t0) });

const members = [
  // English changes, no batch German: needs translation.
  member(current[1], tooltip(1, { en: entry('One new', t1), de: entry('Eins', t0, t0) })),
  // English changes and the batch German was written against it: ready.
  member(current[2], tooltip(2, { en: entry('Two new', t1), de: entry('Zwei neu', t1, t1) })),
  // The batch English changed again after its German: stale.
  member(current[3], tooltip(3, { en: entry('Three newer', t2), de: entry('Drei neu', t1, t1) })),
  // Ready in the batch, but current German changed meanwhile: current changed.
  member(base4, tooltip(4, { en: entry('Four new', t1), de: entry('Vier neu', t1, t1) })),
  // English unchanged (an association-only change): no row.
  member(current[5], tooltip(5, { en: entry('Five', t0) }, { associated: [1] })),
  // A tooltip the batch creates: no current English, so it is listed.
  member(null, tooltip(6, { en: entry('Six', t1) })),
  // Archived once published: never translatable.
  member(
    null,
    tooltip(
      7,
      { en: entry('Seven', t1) },
      {
        archive: {
          removedAt: t1,
          lastSeen: { name: 'Seven', categoryId: 'perk', manifestVersion: 'test' },
        },
      },
    ),
  ),
];

const data = build(Object.values(current));

const batch: OpenBatch = {
  id: '01JFAAAAAAAAAAAAAAAAAAAAAA',
  name: 'December patch',
  status: 'draft',
  notBefore: null,
  revision: 3,
  hashes: members.map((value) => value.hash),
};

const loaded: LoadedBatch[] = [{ batch, upcoming: upcomingState(members, data) }];


describe('upcomingRows', () => {
  it('lists members whose English changes, with their state per language', () => {
    const rows = upcomingRows(data, loaded, 'de');
    expect(rows.map((row) => [row.name, row.state, row.currentChanged])).toEqual([
      ['Alpha', 'needs', false],
      ['Foxtrot', 'needs', false],
      ['Charlie', 'stale', false],
      ['Delta', 'changed', true],
      ['Bravo', 'ready', false],
    ]);
    expect(rows[0]).toMatchObject({
      key: `${batch.id}:1:de`,
      batchId: batch.id,
      batchName: 'December patch',
      category: 'Perks',
    });
  });

  it('treats another language without batch text as needing translation', () => {
    const rows = upcomingRows(data, loaded, 'fr');
    expect(rows.every((row) => row.state === 'needs')).toBe(true);
    expect(rows).toHaveLength(5);
  });

  it('flags current changed on a stale row too', () => {
    const stale4 = member(
      base4,
      tooltip(4, { en: entry('Four newer', t2), de: entry('Vier neu', t1, t1) }),
    );
    const rows = upcomingRows(
      data,
      [{ batch: { ...batch, hashes: [4] }, upcoming: upcomingState([stale4], data) }],
      'de',
    );
    expect(rows.map((row) => [row.state, row.currentChanged])).toEqual([['stale', true]]);
  });

  it('stops listing a member once current English equals the batch English', () => {
    const caught = build([
      ...Object.values(current).filter((value) => value.hash !== 2),
      tooltip(2, { en: entry('Two new', t1), de: entry('Zwei', t0, t0) }),
    ]);
    const rows = upcomingRows(caught, [{ batch, upcoming: upcomingState(members, caught) }], 'de');
    expect(rows.some((row) => row.hash === 2)).toBe(false);
  });

  it('filters, counts, and covers by state and category', () => {
    const rows = upcomingRows(data, loaded, 'de');
    expect(countUpcoming(rows)).toEqual({ todo: 4, ready: 1 });
    expect(filterUpcoming(rows, { state: 'ready', category: null, query: '' })).toHaveLength(1);
    expect(filterUpcoming(rows, { state: 'todo', category: 'mods', query: '' })).toHaveLength(1);
    expect(filterUpcoming(rows, { state: null, category: null, query: 'december' })).toHaveLength(
      5,
    );
    expect(upcomingCoverage(rows)).toEqual({ ready: 1, changed: 1, stale: 1, needs: 2 });
    expect(upcomingCoverage(rows, 'mods')).toEqual({ ready: 0, changed: 0, stale: 1, needs: 0 });
    expect(upcomingCategories(rows)).toEqual([
      { id: 'perks', label: 'Perks', count: 4 },
      { id: 'mods', label: 'Mods', count: 1 },
    ]);
  });
});
});

describe("worklist", () => {
const user = (role: User['role'], langs?: string[]) =>
  ({ login: 'u', role, languages: langs }) as unknown as User;


describe('worklist helpers', () => {
  it('limits translators to assigned languages and shows others everything but English', () => {
    expect(availableLanguages(user('translator', ['de', 'en', 'fr']))).toEqual(['de', 'fr']);
    expect(availableLanguages(user('translator', []))).toEqual([]);
    expect(availableLanguages(user('translator'))).toEqual([]);
    for (const other of [user('maintainer'), user('editor'), user('trial'), user(null), null]) {
      const all = availableLanguages(other);
      expect(all).toContain('de');
      expect(all).not.toContain('en');
    }
  });

  it('opens the editor in translate mode for the language', () => {
    expect(entryPath({ hash: 42, language: 'pt-br' })).toBe('/t/42?lang=pt-br');
    expect(entryPath({ hash: 42, language: 'de' }, 42)).toBe('/t/42?lang=de');
    // An enhanced override is edited on its base's page; a plain link would redirect to the base.
    expect(entryPath({ hash: 43, language: 'de' }, 42)).toBe('/t/42?lang=de&variant=43');
  });

  it('returns to the Translations view the queue was opened from', () => {
    const context = { language: 'fr' as const, state: null, category: null, query: '' };
    expect(queuePath(context, user('translator', ['fr']))).toBe('/translations');
    expect(queuePath(context, user('translator', ['de', 'fr']))).toBe('/translations?lang=fr');
    expect(
      queuePath(
        { language: 'fr', state: 'outdated', category: 'perks', query: 'a b' },
        user('translator', ['fr']),
      ),
    ).toBe('/translations?cat=perks&q=a+b&state=outdated');
    expect(queuePath({ ...context, sort: 'small' }, user('translator', ['fr']))).toBe(
      '/translations?sort=small',
    );
  });
});
});
