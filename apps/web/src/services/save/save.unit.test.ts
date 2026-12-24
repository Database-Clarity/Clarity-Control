import type { DraftKey } from '../draftKeys';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompendiumData, Tooltip } from '@clarity/core';
import { stagedCompendiumReview, useDraftStore } from '../../stores/drafts';
import { reconcileDrafts } from '../../features/conflicts/rebase';
import { useConflictStore } from '../../stores/conflicts';
import { compendiumEnricher } from './enrichers/compendium';
import { useDataStore } from '../../stores/data';
import { applySavedOverlay, clearSavedOverlay, overlayServerSkewMs } from '../../stores/savedOverlay';
import { acceptSaved, replaceDraft } from './drafts';
import { editorData, english, tooltip } from './fixtures.testSupport';
import { draftsSchema } from '../draftStorage';
import type { Change } from '../api';
import { autoMessage, saveGroups } from './saveGroups';

describe("compendiumReview", () => {
const before = '2026-11-01T12:00:00.000Z';

const reviewedAt = '2026-11-02T12:00:00.000Z';

const cell = (plain: string) => ({ plain, runs: [{ text: plain }] });

const base: Tooltip = {
  hash: 123,
  associated: [],
  text: { en: { text: 'Original description.', updatedBy: 'Alice', updatedAt: before } },
  compendium: { gid: '1', rowKey: 'Original', snapshot: cell('Before'), snapshotAt: before },
};

const snapshot = { ...base.compendium!, snapshot: cell('After'), snapshotAt: reviewedAt };

const review = { base, next: { ...base, compendium: snapshot }, compendiumReviewAt: reviewedAt };

const edited = {
  ...review,
  next: {
    ...review.next,
    text: { en: { text: 'My updated description.', updatedBy: 'Alice', updatedAt: reviewedAt } },
  },
};

const source: CompendiumData = {
  fetchedAt: reviewedAt,
  tabs: [
    {
      gid: '1',
      name: 'Arc',
      rows: [{ name: 'Original', nameNorm: 'original', rowIndex: 5, cell: cell('After') }],
    },
  ],
};


it('keeps the reviewed snapshot pending after a separate English save conflict', async () => {
  const store = useDraftStore.getState();
  await store.activate('123');
  useDraftStore.setState({ drafts: { 123: edited } });
  const prepared = await compendiumEnricher({
    before: base,
    next: edited.next,
    compendium: source,
  });
  expect(prepared.compendium?.snapshot.plain).toBe('After');
  expect(prepared.compendium?.snapshotAt).not.toBe(reviewedAt);
  const head = {
    ...base,
    text: { en: { text: 'Remote updated description.', updatedBy: 'Bob', updatedAt: reviewedAt } },
  };
  useConflictStore
    .getState()
    .begin([{ hash: 123, base, head, next: prepared, fields: ['text.en'] }]);
  const pending = useDraftStore.getState().drafts[123];
  expect(pending.next.text.en?.text).toContain('My updated description.');
  expect(pending.next.compendium?.snapshot.plain).toBe('After');
  expect(stagedCompendiumReview(pending)).toBe(true);
});


it('merges an Undo of a review-only draft with a concurrent edit without restoring the review', () => {
  const ancestor = { 123: review };
  for (const merged of [
    reconcileDrafts(ancestor, {}, { 123: edited }),
    reconcileDrafts(ancestor, { 123: edited }, {}),
  ]) {
    expect(merged[123].next.text.en?.text).toBe('My updated description.');
    expect(merged[123].next.compendium).toEqual(base.compendium);
    expect(stagedCompendiumReview(merged[123])).toBe(false);
  }
});
});

describe("drafts", () => {
const initial = useDraftStore.getState();

const retry = vi.fn();

const next = { ...tooltip, text: { en: { ...english, text: 'Mine' } } };

beforeEach(() => {
  clearSavedOverlay();
  retry.mockClear();
  useDraftStore.setState({ ...initial, hydrated: true, retry });
  useDataStore.setState({ data: editorData() });
});


afterEach(() => vi.useRealTimers());

describe('save draft reconciliation', () => {
  it.each([-10, 10])(
    'carries server time for a saved deletion with %i minute browser skew',
    (minutes) => {
      const savedAt = Date.parse('2026-11-01T00:00:00Z');
      vi.useFakeTimers();
      vi.setSystemTime(savedAt + minutes * 60 * 1000);
      acceptSaved({}, [], 'deleted', [123], savedAt);
      const stale = { ...editorData().bundle, generatedAt: new Date(savedAt - 1).toISOString() };
      expect(applySavedOverlay(stale).tooltips[123]).toBeUndefined();
      const newer = {
        ...stale,
        generatedAt: new Date(savedAt + overlayServerSkewMs + 1).toISOString(),
      };
      expect(applySavedOverlay(newer)).toBe(newer);
    },
  );
  it('preserves the original dirty base and persists full-tooltip restores', () => {
    replaceDraft(tooltip, next);
    replaceDraft(next, { ...next, associated: [{ hash: 20, kind: 'related' as const }] });
    expect(useDraftStore.getState().drafts[123].base).toEqual(tooltip);
    expect(useDraftStore.getState().drafts[123].next.associated).toEqual([{ hash: 20, kind: 'related' as const }]);
    expect(retry).toHaveBeenCalledTimes(2);
    replaceDraft(tooltip, tooltip);
    expect(useDraftStore.getState().drafts).toEqual({});
  });
  it('persists the time a revision was restored separately from its text timestamp', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-23T01:00:00Z'));
    replaceDraft(tooltip, next);
    const restored = draftsSchema.parse(useDraftStore.getState().drafts)[123];
    expect(restored.changedAt).toBe('2026-11-23T01:00:00.000Z');
    expect(restored.next.text.en?.updatedAt).toBe(english.updatedAt);
  });
  it('clears only submitted unchanged drafts and updates the authoritative bundle immediately', () => {
    replaceDraft(tooltip, next);
    const submitted = useDraftStore.getState().drafts;
    replaceDraft({ ...tooltip, hash: 124 }, { ...next, hash: 124 });
    acceptSaved(submitted, [next], 'saved-commit');
    expect(Object.keys(useDraftStore.getState().drafts)).toEqual(['124']);
    expect(useDataStore.getState().data?.bundle.sourceCommit).toBe('saved-commit');
    expect(useDataStore.getState().data?.bundle.tooltips[123]).toEqual(next);
  });
  it('clears a saved draft when only its local change time moved during the save', () => {
    vi.useFakeTimers();
    replaceDraft(tooltip, next);
    const submitted = useDraftStore.getState().drafts;
    vi.setSystemTime(Date.now() + 1000);
    replaceDraft(tooltip, next);
    expect(useDraftStore.getState().drafts[123].changedAt).not.toBe(submitted[123].changedAt);
    acceptSaved(submitted, [next]);
    expect(useDraftStore.getState().drafts).toEqual({});
  });
  it('does not clear preexisting local work during an isolated metadata-only save', () => {
    replaceDraft(tooltip, next);
    const drafts = useDraftStore.getState().drafts;
    const snapshot = {
      ...tooltip,
      bungieSnapshot: { description: 'Current', snapshotAt: english.updatedAt },
    };
    acceptSaved({}, [snapshot], 'snapshot-commit');
    expect(useDraftStore.getState().drafts).toEqual(drafts);
    expect(useDataStore.getState().data?.bundle.tooltips[123]).toEqual(snapshot);
  });
  it('retains edits made during an in-flight save and merges remote-only fields into their new base', () => {
    replaceDraft(tooltip, next);
    const submitted = useDraftStore.getState().drafts;
    replaceDraft(tooltip, { ...next, text: { ...next.text, fr: { ...english, text: 'French' } } });
    const saved = { ...next, associated: [{ hash: 20, kind: 'related' as const }] };
    acceptSaved(submitted, [saved], 'saved');
    const draft = useDraftStore.getState().drafts[123];
    expect(draft.base).toEqual(saved);
    expect(draft.next.text.fr?.text).toBe('French');
    expect(draft.next.associated).toEqual([{ hash: 20, kind: 'related' as const }]);
  });
  it('preserves a staged review when keeping its snapshot in a conflict and drops it when taking theirs', () => {
    const compendium = {
      gid: '1',
      rowKey: 'Row',
      snapshot: { plain: 'Before', runs: [{ text: 'Before' }] },
      snapshotAt: english.updatedAt,
    };
    const base = { ...tooltip, compendium };
    const snapshot = {
      ...compendium,
      snapshot: { plain: 'Reviewed', runs: [{ text: 'Reviewed' }] },
      snapshotAt: '2026-11-28T12:00:00Z',
    };
    useDraftStore.setState({
      drafts: {
        123: {
          base,
          next: { ...base, compendium: snapshot },
          compendiumReviewAt: snapshot.snapshotAt,
        },
      },
    });
    const head = { ...base, compendium: { ...compendium, rowKey: 'Another row' } };
    replaceDraft(head, { ...head, compendium: snapshot }, true);
    expect(stagedCompendiumReview(useDraftStore.getState().drafts[123])).toBe(true);

    replaceDraft(head, { ...head, text: next.text }, true);
    const remaining = useDraftStore.getState().drafts[123];
    expect(stagedCompendiumReview(remaining)).toBe(false);
    expect(remaining.next.compendium).toEqual(head.compendium);
    expect(remaining.next.text).toEqual(next.text);
  });
  it('clears the review marker when the submitted snapshot saves while another edit remains', () => {
    const compendium = {
      gid: '1',
      rowKey: 'Row',
      snapshot: { plain: 'Source', runs: [{ text: 'Source' }] },
      snapshotAt: english.updatedAt,
    };
    const base = { ...tooltip, compendium };
    const saved = {
      ...base,
      compendium: { ...compendium, rowKey: 'Moved row', snapshotAt: '2026-11-28T12:00:00Z' },
    };
    const submitted = {
      123: { base, next: saved, compendiumReviewAt: saved.compendium.snapshotAt },
    };
    useDraftStore.setState({ drafts: submitted });
    replaceDraft(base, { ...saved, text: next.text });
    acceptSaved(submitted, [saved]);
    const remaining = useDraftStore.getState().drafts[123];
    expect(remaining.base).toEqual(saved);
    expect(remaining.next.text).toEqual(next.text);
    expect(remaining.compendiumReviewAt).toBeUndefined();
  });
  it('rejects incomplete save responses before mutating local data', () => {
    replaceDraft(tooltip, next);
    const submitted = useDraftStore.getState().drafts;
    expect(() => acceptSaved(submitted, [], 'invalid')).toThrow('omitted');
    expect(useDraftStore.getState().drafts).toEqual(submitted);
    expect(useDataStore.getState().data?.bundle.sourceCommit).toBe('base-commit');
  });
  it('accepts a resolved server deletion without silently recreating the tooltip', () => {
    replaceDraft(tooltip, next);
    acceptSaved(useDraftStore.getState().drafts, [], undefined, [123]);
    expect(useDraftStore.getState().drafts).toEqual({});
    expect(useDataStore.getState().data?.bundle.tooltips[123]).toBeUndefined();
  });
});
});

describe("saveGroups", () => {
const withText = (hash: number, en: string, de?: string): Tooltip => ({
  ...tooltip,
  hash,
  text: {
    en: { ...english, text: en },
    ...(de ? { de: { ...english, text: de } } : {}),
  },
});

const link = (fetchedAt: string) =>
  ({
    gid: '1',
    rowKey: 'Row',
    snapshotAt: '2026-11-29T04:00:00Z',
    snapshot: { plain: fetchedAt, runs: [{ text: fetchedAt }] },
  }) satisfies NonNullable<Tooltip['compendium']>;

const names: Record<number, string> = {
  1: 'Rampage',
  2: 'Rampage',
  3: 'Air Trigger',
  4: 'Chill Clip',
};

const nameOf = (key: DraftKey) => names[Number(key)] ?? `Tooltip ${key}`;


it('groups text, translations, staged Compendium reviews, and other changes in order', () => {
  const changes: Change[] = [
    { hash: 1, base: withText(1, 'Old'), next: withText(1, 'New', 'Neu') },
    {
      hash: 3,
      base: { ...withText(3, 'Same'), compendium: link('a') },
      next: { ...withText(3, 'Same'), compendium: link('b') },
    },
    { hash: 4, base: withText(4, 'Same'), next: { ...withText(4, 'Same'), associated: [{ hash: 9, kind: 'related' as const }] } },
  ].map((change) => ({
    // As stored drafts are: nothing is shared between the two sides.
    ...change,
    base: structuredClone(change.base),
    next: structuredClone(change.next),
  }));
  const texts = vi.spyOn(JSON, 'stringify');
  const groups = saveGroups(changes, new Set([3]));
  expect(texts).not.toHaveBeenCalled();
  texts.mockRestore();
  expect(groups.map((group) => [group.title, group.rows.length])).toEqual([
    ['Tooltip text', 1],
    ['German translations', 1],
    ['Compendium marked as reviewed', 1],
    ['Other changes', 1],
  ]);
  expect(groups[2].rows[0].word).toBe('Marked as reviewed');
  expect(groups[3].rows[0].word).toBe('Associations changed');
});


it('writes one clause per group, largest first, with the shared name and an Oxford comma', () => {
  const groups = saveGroups(
    [
      { hash: 1, base: withText(1, 'Old'), next: withText(1, 'New') },
      { hash: 2, base: withText(2, 'Old'), next: withText(2, 'New') },
      {
        hash: 3,
        base: { ...withText(3, 'Same'), compendium: link('a') },
        next: { ...withText(3, 'Same'), compendium: link('b') },
      },
      {
        hash: 4,
        base: { ...withText(4, 'Same'), compendium: link('a') },
        next: { ...withText(4, 'Same'), compendium: link('b') },
      },
    ],
    new Set([3, 4]),
  );
  expect(autoMessage(groups, nameOf)).toBe(
    'Updated 2 Rampage tooltips and reviewed 2 Compendium changes',
  );
  const one = saveGroups([{ hash: 3, base: withText(3, 'Old'), next: withText(3, 'New') }]);
  expect(autoMessage(one, nameOf)).toBe('Updated Air Trigger');
  const many = saveGroups(
    [
      { hash: 3, base: withText(3, 'Old', 'Alt'), next: withText(3, 'New', 'Neu') },
      { hash: 4, base: withText(4, 'Old'), next: withText(4, 'New') },
      { hash: 5, base: withText(5, 'Same'), next: { ...withText(5, 'Same'), associated: [{ hash: 1, kind: 'related' as const }] } },
      {
        hash: 6,
        base: { ...withText(6, 'Same'), compendium: link('a') },
        next: { ...withText(6, 'Same'), compendium: link('b') },
      },
    ],
    new Set([6]),
  );
  // Four groups: three clauses, then the rest counted.
  expect(autoMessage(many, nameOf)).toBe(
    'Updated 2 tooltips, updated 1 German translation, reviewed 1 Compendium change, and 1 other change',
  );
});


it('groups a relink as a field change and keeps associations visible alongside a staged review', () => {
  const base = { ...tooltip, compendium: link('a') };
  const relink = { ...base, compendium: { ...link('b'), rowKey: 'Another row' } };
  const change = { hash: base.hash, base, next: relink };
  expect(saveGroups([change]).map(({ kind }) => kind)).toEqual(['other']);
  expect(
    saveGroups(
      [{ ...change, next: { ...base, compendium: link('b'), associated: [{ hash: 1, kind: 'related' as const }] } }],
      new Set([base.hash]),
    ).map(({ kind, rows }) => [kind, rows[0].word]),
  ).toEqual([
    ['review', 'Marked as reviewed'],
    ['other', 'Associations changed'],
  ]);
});
});
