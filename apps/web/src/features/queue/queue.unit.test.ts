import { describe, expect, it } from 'vitest';
import { compendiumVisit } from './compendiumVisit';
import type { WorkThrough } from './useQueue';
import { firstToDo, placeLabel, type QueueItem, queuePlace, visitOf, visitState, type WorkQueue } from './model';
import type { Tooltip } from '@clarity/core';
import type { Drafts } from '../../services/draftStorage';
import type { EditorData } from '../../stores/data';
import { fingerprint, type LostText, recordKey } from '../lost-text/model';
import { editorPath, withEditorPaths } from './editorPath';
import { archiveState, queueLabel, queueSources, reviewStamp } from './sources';
import { useReportsIndex } from '../reports/pane/indexStore';
import { useTooltipReports } from '../reports/pane/reportsCache';

describe("compendiumVisit", () => {
it('opens the Compendium for a source change and once per parity run, the editor for a run on a phone', () => {
  const work = (source: string, mode = 'active') =>
    ({ mode, queue: { id: 'q1', source }, visit: {} }) as unknown as WorkThrough;
  const fromList = { pane: 'compendium' };
  expect(compendiumVisit(fromList, null, false)).toEqual({ id: fromList, view: 'compendium' });
  expect(compendiumVisit(fromList, null, true)).toEqual({ id: fromList, view: 'compendium' });
  expect(compendiumVisit({}, work('parity'), false)).toEqual({ id: 'q1', view: 'compendium' });
  expect(compendiumVisit({}, work('parity'), true)).toEqual({ id: 'q1', view: 'translation' });
  expect(compendiumVisit({}, work('drafts'), false)).toBeUndefined();
  expect(compendiumVisit(null, work('parity', 'paused'), false)).toBeUndefined();
  expect(compendiumVisit(null, null, false)).toBeUndefined();
});
});

describe("model", () => {
const items: QueueItem[] = ['a', 'b', 'c', 'd'].map((key, at) => ({
  key,
  hash: at + 1,
  name: key,
}));

const queue = (change: Partial<WorkQueue> = {}): WorkQueue => ({
  version: 1,
  id: 'q1',
  source: 'drift',
  scope: 'shown',
  origin: { path: '/drift', restore: {} },
  items,
  skipped: [],
  current: 'a',
  finished: false,
  createdAt: 0,
  destination: null,
  ...change,
});

const doneOf =
  (...keys: string[]) =>
  (item: QueueItem) =>
    keys.includes(item.key);


describe('queuePlace', () => {
  it('counts the items still to do and steps over done ones', () => {
    const place = queuePlace(queue(), 'c', doneOf('b'));
    expect(placeLabel(place)).toBe('2 of 3');
    expect(place.previous?.key).toBe('a');
    expect(place.next?.key).toBe('d');
  });

  it('keeps a finished item between its neighbours ("Done · n left")', () => {
    const place = queuePlace(queue(), 'b', doneOf('b'));
    expect(placeLabel(place)).toBe('Done · 3 left');
    expect(place.previous?.key).toBe('a');
    expect(place.next?.key).toBe('c');
  });

  it('skipped items stay to do and are counted', () => {
    const place = queuePlace(queue({ skipped: ['a'] }), 'b', doneOf());
    expect(placeLabel(place)).toBe('2 of 4');
    expect(place.skipped).toBe(1);
    expect(place.previous?.key).toBe('a');
  });

  it('a kept, unsaved item stays to do and is not counted as skipped', () => {
    const run = queue({ skipped: ['a', 'b'] });
    const place = queuePlace(run, 'a', doneOf(), doneOf('a'));
    expect(place.status).toBe('kept');
    expect(place.skipped).toBe(1);
    expect(placeLabel(place)).toBe('1 of 4');
  });

  it('reads "Queue done" once every item is done, and the end state after Next on the last', () => {
    expect(placeLabel(queuePlace(queue(), 'd', doneOf('a', 'b', 'c', 'd')))).toBe('Queue done');
    const ended = queuePlace(queue({ finished: true, skipped: ['b', 'd'] }), 'd', doneOf('a', 'c'));
    expect(ended.finished).toBe(true);
    expect(placeLabel(ended)).toBe('End · 2 skipped');
    const left = queuePlace(queue({ finished: true, skipped: ['d'] }), 'd', doneOf('a'));
    expect(placeLabel(left)).toBe('End · 3 left');
  });

  it('an item the queue no longer lists starts Next at the first item to do', () => {
    const place = queuePlace(queue(), 'zz', doneOf('a'));
    expect(place.index).toBe(0);
    expect(place.next?.key).toBe('b');
    expect(placeLabel(place)).toBe('Not in queue · 3 left');
  });
});


describe('firstToDo and visit state', () => {
  it('finds the first open or skipped item', () => {
    expect(firstToDo(queue({ skipped: ['c'] }), doneOf('a'))?.key).toBe('b');
    expect(firstToDo(queue({ skipped: ['c'] }), doneOf('a'), true)?.key).toBe('c');
  });

  it('round-trips through history state and ignores anything else', () => {
    expect(visitOf(visitState({ id: 'q1', key: 'b' }))).toEqual({ id: 'q1', key: 'b' });
    expect(visitOf(null)).toBeNull();
    expect(visitOf({ queue: { state: null } })).toBeNull();
    expect(visitOf({ workThrough: { id: 1, key: 'b' } })).toBeNull();
  });
});
});

describe("sources", () => {
const stamp = { updatedAt: '2026-01-01T00:00:00.000Z', updatedBy: 'x' };

const tip = (hash: number, change: Partial<Tooltip> = {}): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text: '', ...stamp } },
  ...change,
});

const data = (tooltips: Tooltip[]) =>
  ({
    items: {},
    aliases: {},
    bundle: { tooltips: Object.fromEntries(tooltips.map((t) => [t.hash, t])) },
  }) as unknown as EditorData;

const draft = (next: Tooltip) => ({ [next.hash]: { base: next, next } }) as unknown as Drafts;


it('names a run of draft updates like its worklist', () => {
  const run = (restore: object) =>
    ({ source: 'drafts', origin: { path: '/', restore } }) as unknown as WorkQueue;
  expect(queueLabel(run({ updates: true }))).toBe('Draft updates');
  expect(queueLabel(run({}))).toBe(queueSources.drafts.label);
});

describe('completion hooks', () => {
  const record = {
    hash: 7,
    lang: 'en',
    name: 'Seven',
    text: 'Old text',
    clearingCommit: 'a'.repeat(40),
    lastNonemptyCommit: 'b'.repeat(40),
  } as LostText;
  const item = {
    key: recordKey(record),
    hash: 7,
    lang: 'en' as const,
    name: 'Seven',
    detail: record,
  };

  it('Lost text: done once the language has text (draft or saved) or the record is dismissed', () => {
    const context = { data: data([tip(7)]), user: null, decisions: {} };
    const done = queueSources['lost-text'].done(context);
    expect(done(item, {})).toBe(false);
    expect(done(item, draft(tip(7, { text: { en: { text: 'Recovered', ...stamp } } })))).toBe(true);
    const dismissed = queueSources['lost-text'].done({
      ...context,
      decisions: { [recordKey(record)]: fingerprint(record) },
    });
    expect(dismissed(item, {})).toBe(true);
  });

  it('Archive: done once an action is staged against how the item stood when the queue began', () => {
    const removed = tip(9);
    const done = queueSources.archive.done({ data: data([removed]), user: null, decisions: {} });
    const queued = { key: '9', hash: 9, name: 'Nine', detail: archiveState(removed) };
    expect(done(queued, {})).toBe(false);
    const confirmed = tip(9, {
      archive: {
        removedAt: '2026-01-02T00:00:00.000Z',
        lastSeen: { name: 'Nine', categoryId: 'perks' },
      },
    } as Partial<Tooltip>);
    expect(done(queued, draft(confirmed))).toBe(true);
    // Discarding the draft reopens it.
    expect(done(queued, {})).toBe(false);
  });

  it('Review: a markup-only save of the same length and time still counts as saved again', () => {
    const before = tip(5, {
      text: { en: { text: '<solar Scorch /> and <solar/>Scorch', ...stamp } },
    });
    const after = tip(5, {
      text: { en: { text: '<solar/>Scorch and <solar Scorch />', ...stamp } },
    });
    expect(after.text.en!.text.length).toBe(before.text.en!.text.length);
    const queued = { key: '5', hash: 5, name: 'Five', detail: reviewStamp(before, {}) };
    expect(
      queueSources.review.done({ data: data([before]), user: null, decisions: {} })(queued, {}),
    ).toBe(false);
    expect(
      queueSources.review.done({ data: data([after]), user: null, decisions: {} })(queued, {}),
    ).toBe(true);
    // An alias newly pointing here changes what a push publishes too.
    const aliased = {
      ...data([before]),
      aliases: { 6: { to: 5, kind: 'sandbox' } },
    } as unknown as EditorData;
    expect(queueSources.review.done({ data: aliased, user: null, decisions: {} })(queued, {})).toBe(
      true,
    );
  });
});


describe('editor paths', () => {
  const enhanced = {
    ...data([tip(10), tip(11)]),
    items: { 10: { hash: 10, name: 'Base' }, 11: { hash: 11, name: 'Enhanced', baseHash: 10 } },
  } as unknown as EditorData;

  it('opens an enhanced override on its base with the variant named (base 10, override 11)', () => {
    expect(editorPath(11, enhanced)).toBe('/t/10?variant=11');
    expect(editorPath(10, enhanced)).toBe('/t/10');
    expect(editorPath(11, enhanced, 'de')).toBe('/t/10?lang=de&variant=11');
  });

  it('every list source opens the override, not the base', () => {
    const lost = { key: 'k', hash: 11, lang: 'fr' as const, name: 'Enhanced' };
    const plain = { key: '11', hash: 11, name: 'Enhanced' };
    const [lostPath] = withEditorPaths('lost-text', [lost], enhanced);
    expect(queueSources['lost-text'].path(lostPath!)).toBe('/t/10?lang=fr&variant=11');
    expect(queueSources.drift.path(withEditorPaths('drift', [plain], enhanced)[0]!)).toBe(
      '/t/10?variant=11',
    );
    expect(queueSources.review.path(withEditorPaths('review', [plain], enhanced)[0]!)).toBe(
      '/t/10?variant=11',
    );
    // Archive opens its own page; Translations items carry their path already.
    expect(withEditorPaths('archive', [plain], enhanced)[0]).toBe(plain);
  });
});


describe('Reports work-through completion', () => {
  const context = { data: data([]), user: null, decisions: {} };
  const origin = (lane: string) => ({ path: '/reports', restore: { lane } });
  const item = { key: '10:en', hash: 10, lang: 'en' as const, name: 'Ten' };
  const cache = (statuses: string[], cursor: string | null) =>
    useTooltipReports.setState({
      entries: {
        '10:en': {
          reports: statuses.map((status, i) => ({ id: `r-${i}`, status })) as never,
          cursor,
          loading: false,
          error: null,
        },
      },
    });

  it('judges by the lane the run started from', () => {
    cache(['triaged'], null);
    expect(queueSources.reports.done(context, origin('triaged'))(item, {})).toBe(false);
    expect(queueSources.reports.done(context, origin('open'))(item, {})).toBe(true);
  });

  it('a first page with more to load is not the whole list', () => {
    useReportsIndex.setState({ open: new Map([[10, { en: 3 }]]) });
    cache(['rejected'], 'next-page');
    expect(queueSources.reports.done(context, origin('open'))(item, {})).toBe(false);
    cache(['rejected'], null);
    expect(queueSources.reports.done(context, origin('open'))(item, {})).toBe(true);
  });
});
});
