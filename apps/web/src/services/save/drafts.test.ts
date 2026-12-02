import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDataStore } from '../../stores/data';
import { stagedCompendiumReview, useDraftStore } from '../../stores/drafts';
import {
  applySavedOverlay,
  clearSavedOverlay,
  overlayServerSkewMs,
} from '../../stores/savedOverlay';
import { acceptSaved, replaceDraft } from './drafts';
import { editorData, english, tooltip } from './fixtures.testSupport';
import { draftsSchema } from '../draftStorage';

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
  it('round-trips an authenticated historical restore of changed translation words', () => {
    const sourceUpdatedAt = '2026-01-19T13:00:00.000Z';
    const restoring = {
      ...tooltip,
      text: { ...tooltip.text, de: { ...english, text: 'Historischer Text', sourceUpdatedAt } },
    };
    const proof = { commit: 'a'.repeat(40), sourceUpdatedAt, restore: true as const };
    replaceDraft(tooltip, restoring, false, { de: proof });
    const stored = draftsSchema.parse(JSON.parse(JSON.stringify(useDraftStore.getState().drafts)))[123];
    expect(stored.next.text.de).toEqual(restoring.text.de);
    expect(stored.translationRevisions).toEqual({ de: proof });
    replaceDraft(tooltip, { ...restoring, text: { ...restoring.text, de: { ...restoring.text.de, text: 'Neue Worte' } } });
    expect(useDraftStore.getState().drafts[123].translationRevisions).toBeUndefined();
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
