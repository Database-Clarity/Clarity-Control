import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { type CompendiumData, type Tooltip } from '@clarity/core';
import { useDraftStore, stagedCompendiumReview } from '../../stores/drafts';
import { reconcileDrafts } from '../../features/conflicts/rebase';
import { useConflictStore } from '../../stores/conflicts';
import { compendiumEnricher } from './enrichers/compendium';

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
