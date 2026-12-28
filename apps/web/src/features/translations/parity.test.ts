import type { BatchMember } from '@clarity/core/schedule';
import { afterEach, describe, expect, it } from 'vitest';
import type { GlobalRecord, RemovedLine, Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { setTranslationAge } from '../../services/translationAge';
import { gapText, gapsLabel, gapsText, lineGaps, parityStateOf, placesOf } from './parity';
import { upcomingRowState, upcomingStateTitle } from './upcoming';
import { validateChanges } from '../../services/save/validation';
import { confirmedGlobal, globalNeedsUpdate, needsUpdate, overtakenMark } from './pendingState';
import { translationIndex } from './queue';

const stamp = '2026-10-01T00:00:00.000Z';
const newer = '2026-10-20T00:00:00.000Z';
const day = 86_400_000;
const cell = (text: string, updatedAt = stamp, sourceUpdatedAt?: string) => ({
  text,
  updatedAt,
  updatedBy: 'x',
  ...(sourceUpdatedAt && { sourceUpdatedAt }),
});
const doc = (hash: number, en: string, de?: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: cell(en), ...(de !== undefined && { de: cell(de, stamp, stamp) }) },
});
const global = (
  name: string,
  definitions: { en?: string; de?: string },
  extra: Partial<GlobalRecord> = {},
): GlobalRecord => ({
  version: 1,
  id: `g_${name.toLowerCase().padEnd(8, '0')}`,
  kind: 'variables',
  name,
  revision: 'r1',
  nameHistory: [],
  definitions: Object.fromEntries(
    Object.entries(definitions).map(([lang, body]) => [
      lang,
      {
        body,
        revision: 'r1',
        updatedAt: stamp,
        updatedBy: 'x',
        ...(lang !== 'en' && { sourceUpdatedAt: stamp }),
      },
    ]),
  ),
  ...extra,
});
const gone = (name: string, kind: GlobalRecord['kind'] = 'variables') =>
  global(name, { en: '1' }, { kind, tombstone: { by: 'x', at: newer } });
const data = (tooltips: Tooltip[], entries: GlobalRecord[] = [], bundle: object = {}): EditorData =>
  ({
    items: Object.fromEntries(
      tooltips.map(({ hash }) => [
        hash,
        { hash, name: `Perk ${hash}`, icon: '', categoryId: 'perks', inGameDescription: '' },
      ]),
    ),
    aliases: {},
    categories: [{ id: 'perks', label: 'Perks', order: 1 }],
    bundle: {
      tooltips: Object.fromEntries(tooltips.map((tooltip) => [tooltip.hash, tooltip])),
      globals: { entries },
      ...bundle,
    },
  }) as unknown as EditorData;
const age = (removedLines: RemovedLine[], english: Record<number, string[]> = {}) => ({
  translationAge: { removedLines, readers: {}, english, usableUntil: {} },
});
const line = (name: string, text = 'Line') => `export ${name} (\n${text}\n)`;
const texts = (tooltip: Tooltip, all: EditorData) =>
  lineGaps(tooltip, 'de', all).map((gap) => gapText(gap));
afterEach(() => setTranslationAge(false));

describe('what differs from English', () => {
  it('names a removed global that the translation still uses', () => {
    const tooltip = doc(10, 'Deals damage.', 'Macht #Burn und <title Burn Schaden.');
    expect(texts(tooltip, data([tooltip], [gone('Burn')]))).toEqual([
      'English no longer uses #Burn',
    ]);
    // Back in English, under another ID: nothing is removed.
    expect(
      texts(
        tooltip,
        data([tooltip], [gone('Burn'), global('Burn', { en: '2' }, { id: 'g_again000' })]),
      ),
    ).toEqual([]);
    // Still used in English too: that is for English to repair, and the save checks refuse it.
    const plain = doc(10, 'Deals damage.', 'Macht Schaden.');
    expect(texts(plain, data([plain], [gone('Burn')]))).toEqual([]);
  });

  it('does not take a definition of the text itself for a use', () => {
    const tooltip = doc(10, 'Deals damage.', 'var Burn = 5\nMacht #Burn Schaden.');
    expect(texts(tooltip, data([tooltip], [gone('Burn')]))).toEqual([]);
  });

  it('names exported lines that are gone, new, or only renamed', () => {
    const tooltip = doc(10, `A\n${line('New')}`, `A\n${line('Old', 'Zeile')}`);
    expect(texts(tooltip, data([tooltip]))).toEqual([
      'English no longer uses Old',
      'English added New',
    ]);
    const published = { globalsReviewImports: { 10: doc(10, `A\n${line('Old')}`) } };
    expect(texts(tooltip, data([tooltip], [], published))).toEqual(['English renamed Old to New']);
    // Other words are no rename that can be told safely.
    const changed = { globalsReviewImports: { 10: doc(10, `A\n${line('Old', 'Else')}`) } };
    expect(texts(tooltip, data([tooltip], [], changed))).toHaveLength(2);
  });

  it('names an import whose line English removed, unless English imports it as well', () => {
    const source = doc(20, 'No line.');
    const reader = doc(10, 'Damage.', 'import Info from 20\nInfo');
    expect(texts(reader, data([reader, source]))).toEqual(['English no longer uses Info']);
    const both = doc(10, 'import Info from 20\nInfo', 'import Info from 20\nInfo');
    expect(texts(both, data([both, source]))).toEqual([]);
    const present = doc(20, line('Info'));
    expect(texts(reader, data([reader, present]))).toEqual([]);
  });

  it('counts the days once the removal is published', () => {
    const removedAt = new Date(Date.now() - 80 * day).toISOString();
    const kept: RemovedLine = {
      kind: 'variables',
      id: 'g_burn0000',
      name: 'Burn',
      removedAt,
      kept: { de: '5' },
    };
    const tooltip = doc(10, 'Damage.', 'Macht #Burn Schaden.');
    expect(texts(tooltip, data([tooltip], [], age([kept])))).toEqual([
      '10 days left: English no longer uses #Burn',
    ]);
    const late = { ...kept, removedAt: new Date(Date.now() - 91 * day).toISOString() };
    expect(texts(tooltip, data([tooltip], [], age([late])))).toEqual([
      'Apps show English from the next publish: English no longer uses #Burn',
    ]);
  });

  it('puts the most urgent one first and counts the rest', () => {
    const gaps = [
      { change: 'added', name: 'New', label: 'New', use: 'own' },
      { change: 'removed', name: 'A', label: '#A', use: 'variables' },
      { change: 'removed', name: 'B', label: '#B', use: 'variables', until: Date.now() + day },
    ] as const;
    expect(gapsText(gaps)).toBe('1 day left: English no longer uses #B, and 2 more');
    expect(gapsText(gaps, false)).toBe('English no longer uses #B, and 2 more');
    expect(gapsLabel(gaps)).toBe('#B removed in English, and 2 more');
  });

  it('finds every place in the text', () => {
    const text = 'Macht #Burn.\nNoch #{Burn}.';
    const tooltip = doc(10, 'Damage.', text);
    const all = data([tooltip], [gone('Burn')]);
    const [gap] = lineGaps(tooltip, 'de', all);
    const places = placesOf(text, gap!, all);
    expect(places).toHaveLength(2);
    expect(places.map(({ from, to }) => text.slice(from, to).includes('Burn'))).toEqual([
      true,
      true,
    ]);
  });
});

describe('the queue', () => {
  it('lists a difference like any outdated translation, with its reason', () => {
    const tooltip = doc(10, 'Damage.', 'Macht #Burn Schaden.');
    const all = data([tooltip, doc(11, 'Fine.', 'Gut.')], [gone('Burn')]);
    expect(translationIndex(all).queue('de')).toEqual([
      expect.objectContaining({
        key: '10:de',
        state: 'outdated',
        reason: 'lines',
        lines: '#Burn removed in English',
        linesInFull: 'English no longer uses #Burn',
      }),
    ]);
    expect(
      translationIndex(all)
        .queue('fr')
        .map(({ state }) => state),
    ).toEqual(['missing', 'missing']);
    expect(translationIndex(all).coverage('de')).toEqual({
      translated: 1,
      outdated: 1,
      missing: 0,
    });
    expect(parityStateOf(tooltip, 'en', all).state).toBe('current');
  });

  it('has a row for every global that a language misses or has fallen behind with', () => {
    const behind = global('Behind', { en: '1', de: '1' });
    behind.definitions.en!.updatedAt = newer;
    const all = data(
      [],
      [
        global('Missing', { en: '5' }),
        behind,
        global('Current', { en: '1', de: '1' }),
        gone('Burn'),
        global('Blank', { en: '' }),
        global('Unused', { de: '1' }),
        global('e', { en: 'x' }),
      ],
    );
    const { queue, categories } = translationIndex(all);
    expect(queue('de').map(({ name, state, global }) => [name, state, global])).toEqual([
      ['Behind', 'outdated', behind.id],
      ['Missing', 'missing', 'g_missing0'],
    ]);
    expect(categories).toEqual([{ id: '~globals', label: 'Globals' }]);
  });

  it('says so when apps show English for it', () => {
    setTranslationAge(true);
    const tooltip = doc(10, 'Damage.', 'Macht #Burn Schaden.');
    const all = data([tooltip], [gone('Burn')], age([], { 10: ['de'] }));
    expect(parityStateOf(tooltip, 'de', all).exportedInEnglish).toBe(true);
  });
});

describe('the banner', () => {
  it('follows the draft: it goes once the last use is out of the text', () => {
    const tooltip = doc(10, 'Damage.', 'Macht #Burn Schaden.');
    const all = data([tooltip], [gone('Burn')]);
    expect(needsUpdate(tooltip, undefined, 'de', all)?.gaps).toHaveLength(1);
    const next = {
      ...tooltip,
      text: { ...tooltip.text, de: cell('Macht Schaden.', newer, stamp) },
    };
    expect(needsUpdate(tooltip, { base: tooltip, next }, 'de', all)).toBeNull();
  });

  it('judges a global by its draft and its mark as still correct', () => {
    const entry = global('Behind', { en: '1', de: '1' });
    entry.definitions.en!.updatedAt = newer;
    const all = data([], [entry]);
    const base: Tooltip = {
      hash: 2,
      associated: [],
      custom: { name: 'Behind', categoryId: 'globals' },
      text: { en: cell('1', newer), de: cell('1', stamp, stamp) },
    };
    const state = (draft?: Parameters<typeof globalNeedsUpdate>[1]) =>
      globalNeedsUpdate(entry.id, draft, 'de', all);
    expect(state()).toMatchObject({ state: 'outdated', english: '1' });
    const typed = { ...base, text: { ...base.text, de: cell('2', newer) } };
    expect(state({ base, next: typed })).toBeNull();
    const mark = (sourceUpdatedAt: string) => ({
      base,
      next: base,
      translationRevisions: { de: { commit: 'a'.repeat(40), sourceUpdatedAt } },
    });
    expect(state(mark(newer))).toBeNull();
    // English changed after the mark: it no longer counts.
    expect(state(mark(stamp))).toMatchObject({ state: 'outdated' });
    expect(globalNeedsUpdate(entry.id, undefined, 'en', all)).toBeNull();
    expect(globalNeedsUpdate('g_unknown0', undefined, 'de', all)).toBeNull();
  });
});

describe('beside the save and Upcoming', () => {
  const line = (name: string, words = 'Zeile') => `export ${name} (\n${words}\n)`;
  const newer = (tooltip: Tooltip, text: string): Tooltip => ({
    ...tooltip,
    text: {
      ...tooltip.text,
      en: { ...tooltip.text.en!, text, updatedAt: '2026-11-20T00:00:00.000Z' },
    },
  });
  const german = (tooltip: Tooltip, text: string): Tooltip => ({
    ...tooltip,
    text: {
      ...tooltip.text,
      de: { ...tooltip.text.de!, text, updatedAt: '2026-11-21T00:00:00.000Z' },
    },
  });
  const errors = (base: Tooltip, saved: Tooltip, next: Tooltip) =>
    validateChanges([{ hash: base.hash, base, next }], data([saved]))
      .filter(({ message }) => message.includes('exported line'))
      .map(({ message }) => message);

  it('lets a draft follow English that changed after it began', () => {
    const had = doc(10, `A\n${line('Info')}`, `B\n${line('Info')}`);
    expect(errors(had, newer(had, 'A'), german(had, 'B neu'))).toEqual([]);
    expect(errors(had, had, german(had, 'B neu'))).toEqual([
      expect.stringContaining('English still has the exported line Info'),
    ]);
    const plain = doc(10, 'A', 'B');
    const added = german(plain, `B neu\n${line('New')}`);
    expect(errors(plain, newer(plain, `A\n${line('New')}`), added)).toEqual([]);
    expect(errors(plain, plain, added)).toEqual([
      expect.stringContaining('English has no exported line New'),
    ]);
  });

  it('leaves a conflict to the server, and only warns where the batch has the tooltip', () => {
    const had = doc(10, `A\n${line('Info')}`, `B\n${line('Info')}`);
    expect(errors(had, german(newer(had, 'A'), 'B anders'), german(had, 'B neu'))).toEqual([]);
    const change = [{ hash: 10, base: had, next: german(had, 'B neu') }];
    const found = (inBatch: number[]) =>
      validateChanges(change, data([had]), {}, false, inBatch).filter(({ message }) =>
        message.includes('exported line'),
      );
    expect(found([])).toMatchObject([{ severity: 'error' }]);
    expect(found([10])).toMatchObject([
      {
        severity: 'warning',
        lang: 'de',
        message: expect.stringMatching(/still has the exported line Info.* The batch refuses this/),
      },
    ]);
  });

  it('calls a batch translation stale while a line of its English is missing', () => {
    const current = doc(10, 'A', 'B');
    const proposed = german(newer(current, `A2\n${line('New')}`), 'B2');
    proposed.text.de!.sourceUpdatedAt = proposed.text.en!.updatedAt;
    const member = { hash: 10, base: current, proposed } as BatchMember;
    const state = (future: Tooltip) =>
      upcomingRowState({ ...member, proposed: future }, current, future, 'de', data([current]));
    expect(state(proposed)).toMatchObject({ state: 'stale', gaps: 'English added New' });
    expect(upcomingStateTitle(state(proposed))).toBe(
      'This translation differs from the batch English: English added New.',
    );
    expect(state(german(proposed, `B2\n${line('New')}`)).state).toBe('ready');
    const older = newer(proposed, proposed.text.en!.text);
    older.text.de = { ...older.text.de!, sourceUpdatedAt: '2026-01-01T00:00:00.000Z' };
    expect(state(older)).toEqual({ state: 'stale', currentChanged: false });
  });

  it('counts a mark only for the translation and the English it was made for', () => {
    const base = doc(2, '5', '5');
    const draft = {
      base,
      next: base,
      translationRevisions: {
        de: { commit: 'a'.repeat(40), sourceUpdatedAt: base.text.en!.updatedAt },
      },
    };
    expect(confirmedGlobal(draft, 'de', base)).toBeDefined();
    expect(confirmedGlobal(draft, 'de', german(base, '6'))).toBeUndefined();
    expect(confirmedGlobal(draft, 'de', newer(base, '6'))).toBeUndefined();
    // Only newer saved text overtakes it. A tab with older data must leave the mark alone.
    expect(overtakenMark(draft, 'de', base)).toBe(false);
    expect(overtakenMark(draft, 'de', german(base, '6'))).toBe(true);
    expect(overtakenMark(draft, 'de', newer(base, '6'))).toBe(true);
    expect(overtakenMark({ ...draft, base: german(base, '6') }, 'de', base)).toBe(false);
  });
});
