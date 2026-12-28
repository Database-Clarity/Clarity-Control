// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Drafts } from '../../services/draftStorage';
import { useDraftStore } from '../../stores/drafts';
import { archiveSavedProposals, startProposal, useAiHunks } from './hunkStore';
import {
  keepNotes,
  leaveNotes,
  noteReasons,
  recordLimit,
  restoreNotes,
  showNotes,
  useAiNotes,
  type AiNotes,
} from './notes';

vi.mock('./archive', () => ({ postArchivedProposal: () => undefined }));

const notes = (changes: Partial<AiNotes> = {}): AiNotes => ({
  comment: 'Lasts 12 seconds.',
  doubts: ['Two durations.'],
  reasons: [{ why: 'The cell says 12.', count: 2, ids: [1, 3], old: '5\n', next: '12\n' }],
  otherReasons: ['Fits no change.'],
  ...changes,
});
const shown = (hash = 7) => useAiNotes.getState().byHash[hash];
let stored: Map<string, string>;
const records = () => [...stored.keys()];
const drafts = (...keys: string[]) =>
  useDraftStore.setState({
    hydrated: true,
    drafts: Object.fromEntries(keys.map((key) => [key, {}])) as unknown as Drafts,
  });

beforeEach(() => {
  stored = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
  useAiHunks.setState({ counts: {}, sessions: {} });
  useAiNotes.setState({ byHash: {} });
  drafts('7', '8');
});

afterEach(() => vi.unstubAllGlobals());

describe('AI notes', () => {
  it('lists each reason once, with its changes and the first one’s lines', () => {
    const changes = [1, 2, 3].map((id) => ({ id, old: `old ${id}`, next: `new ${id}` }));
    expect(noteReasons(changes, [['A', 'B'], [], ['A']])).toEqual([
      { why: 'A', count: 2, ids: [1, 3], old: 'old 1', next: 'new 1' },
      { why: 'B', count: 1, ids: [1], old: 'old 1', next: 'new 1' },
    ]);
  });

  it('come back from this device with their lines, but with no change to go to', () => {
    keepNotes(7, notes({ written: '2026-12-01T10:00:00Z' }));
    restoreNotes(8);
    expect(shown(8)).toBeUndefined();
    restoreNotes(7);
    expect(shown()).toMatchObject({
      ...notes({ written: '2026-12-01T10:00:00Z' }),
      reasons: [{ why: 'The cell says 12.', count: 2, ids: [], old: '5\n', next: '12\n' }],
      kept: 'visit',
    });
  });

  it('say "before the reload" only for a record that another page wrote', () => {
    keepNotes(7, notes());
    const [key] = records();
    const record = localStorage.getItem(key!)!;
    drafts('8');
    expect(records()).toEqual([]);
    drafts('7', '8');
    localStorage.setItem(key!, record);
    restoreNotes(7);
    expect(shown()?.kept).toBe('reload');
  });

  it('never replace newer words, and pass over a record that cannot be read', () => {
    keepNotes(7, notes());
    showNotes(7, notes({ comment: 'Newer.' }));
    restoreNotes(7);
    expect(shown()?.comment).toBe('Newer.');
    leaveNotes(7);
    localStorage.setItem(records()[0]!, '{"comment":1}');
    restoreNotes(7);
    expect(shown()).toBeUndefined();
  });

  it('take at most 8 KB: the changed lines go first, then reasons', () => {
    const reasons = Array.from({ length: 60 }, (_, index) => ({
      why: `Reason ${index} ${'é'.repeat(60)}`,
      count: 1,
      ids: [index],
      old: 'x'.repeat(200),
      next: 'y'.repeat(200),
    }));
    keepNotes(7, notes({ reasons }));
    const size = (key: string) => new TextEncoder().encode(localStorage.getItem(key)!).length;
    expect(size(records()[0]!)).toBeLessThanOrEqual(recordLimit);
    restoreNotes(7);
    expect(shown()!.comment).toBe('Lasts 12 seconds.');
    expect(shown()!.reasons.length).toBeGreaterThan(20);
    expect(shown()!.reasons[0]!.why).toContain('Reason 0');
  });

  it('leave no older record behind when the storage is full', () => {
    keepNotes(7, notes());
    vi.stubGlobal('localStorage', {
      ...localStorage,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });
    keepNotes(7, notes({ comment: 'Newer.' }));
    expect(records()).toEqual([]);
  });

  it('end with a Save, but not when a newer run came in while it was on its way', () => {
    const run = () => startProposal(7, { model: 'm', guideSha: 'a', proposed: 'x', changes: [] });
    showNotes(7, notes({ run: run() }));
    keepNotes(7, notes());
    const sent = useAiHunks.getState().sessions;
    showNotes(7, notes({ run: run(), comment: 'Newer.' }));
    keepNotes(7, shown()!);
    archiveSavedProposals(new Map([[7, 'x']]), sent);
    expect(shown()?.comment).toBe('Newer.');
    // Also when the tooltip was left in the meantime.
    leaveNotes(7);
    archiveSavedProposals(new Map([[7, 'x']]), sent);
    restoreNotes(7);
    expect(shown()?.comment).toBe('Newer.');
    archiveSavedProposals(new Map([[7, 'x']]));
    expect(shown()).toBeUndefined();
    expect(records()).toEqual([]);
  });

  it('end with a Discard', () => {
    showNotes(7, notes());
    keepNotes(7, notes());
    useDraftStore.getState().discard(7);
    expect(shown()).toBeUndefined();
    expect(records()).toEqual([]);
  });

  it('are not carried over to another account', () => {
    keepNotes(7, notes());
    showNotes(7, notes());
    useDraftStore.setState({ owner: 'someone' });
    expect(shown()).toBeUndefined();
    restoreNotes(7);
    expect(shown()).toBeUndefined();
    useDraftStore.setState({ owner: null });
    restoreNotes(7);
    expect(shown()).toBeDefined();
  });
});
