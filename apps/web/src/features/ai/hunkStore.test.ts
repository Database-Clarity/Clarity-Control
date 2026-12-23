import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  archiveConfirmedProposals,
  archiveSavedProposals,
  recordDecisions,
  recoverDecisions,
  rejectsStoredDraft,
  reopenChanges,
  setChangeNote,
  setDraftNote,
  startProposal,
  useAiHunks,
} from './hunkStore';
import { rejectedDrafts } from './rejectedDrafts';
import { useDraftStore } from '../../stores/drafts';

const post = vi.hoisted(() => vi.fn());
vi.mock('./archive', () => ({ postArchivedProposal: post }));

const guideSha = 'a'.repeat(40);
const started = (changes: { id: number; old: string; new: string }[]) => ({
  model: 'claude-sonnet-5-5',
  guideSha,
  proposed: 'New text.',
  changes,
});

beforeEach(() => {
  useAiHunks.setState({ counts: {}, sessions: {} });
  post.mockReset();
});
afterEach(() => vi.restoreAllMocks());

describe('AI draft archive store', () => {
  it('keeps a note on a kept change and stores it with the saved English after Save', () => {
    startProposal(123, started([{ id: 1, old: 'Old text.', new: 'New text.' }]));
    setChangeNote(1, '  Kept the wording; note stays.  ');
    recordDecisions([1], 'kept', 'New text.');
    expect(post).not.toHaveBeenCalled();
    archiveSavedProposals(new Map([[123, 'New text.']]));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toEqual({
      hash: 123,
      model: 'claude-sonnet-5-5',
      guideSha,
      proposed: 'New text.',
      saved: 'New text.',
      changes: [
        {
          old: 'Old text.',
          new: 'New text.',
          decision: 'kept',
          note: 'Kept the wording; note stays.',
        },
      ],
      note: '',
    });
    expect(useAiHunks.getState().sessions).toEqual({});
  });

  it('keeps a note on an undone change, the main case', () => {
    startProposal(123, started([{ id: 1, old: 'Old text.', new: 'New text.' }]));
    setChangeNote(1, 'Too flowery.');
    recordDecisions([1], 'undone', 'Old text.');
    archiveSavedProposals(new Map([[123, 'Old text.']]));
    expect(post.mock.calls[0]![0].changes).toEqual([
      { old: 'Old text.', new: 'New text.', decision: 'undone', note: 'Too flowery.' },
    ]);
  });

  it('adds the note on the whole draft', () => {
    startProposal(123, started([{ id: 1, old: 'A', new: 'B' }]));
    setDraftNote(123, 'Missed the set bonus.');
    recordDecisions([1], 'kept', 'B');
    archiveSavedProposals(new Map([[123, 'B']]));
    expect(post.mock.calls[0]![0].note).toBe('Missed the set bonus.');
  });

  it('posts right after the last Undo when every change was undone and a note exists', () => {
    startProposal(
      123,
      started([
        { id: 1, old: 'one', new: 'ONE' },
        { id: 2, old: 'two', new: 'TWO' },
      ]),
    );
    setChangeNote(2, 'Wrong noun.');
    recordDecisions([1], 'undone', 'one\ntwo');
    expect(post).not.toHaveBeenCalled();
    recordDecisions([2], 'undone', 'one\ntwo');
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0].saved).toBe('one\ntwo');
    expect(post.mock.calls[0]![0].changes[1]).toEqual({
      old: 'two',
      new: 'TWO',
      decision: 'undone',
      note: 'Wrong noun.',
    });
    expect(useAiHunks.getState().sessions).toEqual({});
  });

  it('posts only the editor session whose change was undone, not another tooltip run', () => {
    startProposal(111, started([{ id: 1, old: 'one', new: 'ONE' }]));
    recordDecisions([1], 'undone', 'one');
    startProposal(222, started([{ id: 2, old: 'two', new: 'TWO' }]));
    setChangeNote(2, 'Wrong noun.');
    recordDecisions([2], 'undone', 'two');
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0].hash).toBe(222);
    expect(post.mock.calls[0]![0].saved).toBe('two');
    expect(useAiHunks.getState().sessions[111]).toHaveLength(1);
  });

  it('waits for Save when every change was undone without a note', () => {
    startProposal(123, started([{ id: 1, old: 'A', new: 'B' }]));
    recordDecisions([1], 'undone', 'A');
    expect(post).not.toHaveBeenCalled();
    archiveSavedProposals(new Map([[123, 'Saved later.']]));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('reopens a change whose hunks Ctrl+Z brought back, so Save stores no stale fate', () => {
    startProposal(123, started([{ id: 1, old: 'A', new: 'B' }]));
    recordDecisions([1], 'kept', 'B');
    reopenChanges([1]);
    archiveSavedProposals(new Map([[123, 'B']]));
    expect(post).not.toHaveBeenCalled();
    expect(useAiHunks.getState().sessions[123]).toHaveLength(1);
  });

  it('puts the reopened fate back when the redo drops the hunk again', () => {
    startProposal(123, started([{ id: 1, old: 'A', new: 'B' }]));
    setChangeNote(1, 'Kept it.');
    recordDecisions([1], 'kept', 'B');
    reopenChanges([1]);
    recoverDecisions([1]);
    archiveSavedProposals(new Map([[123, 'B']]));
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0].changes).toEqual([
      { old: 'A', new: 'B', decision: 'kept', note: 'Kept it.' },
    ]);
  });

  it('archives only the batch hashes the worker confirmed', () => {
    startProposal(111, started([{ id: 1, old: 'one', new: 'ONE' }]));
    recordDecisions([1], 'kept', 'ONE');
    startProposal(222, started([{ id: 2, old: 'two', new: 'TWO' }]));
    recordDecisions([2], 'kept', 'TWO');
    archiveConfirmedProposals(
      [111],
      new Map([
        [111, 'ONE'],
        [222, 'TWO'],
      ]),
    );
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0].hash).toBe(111);
    expect(useAiHunks.getState().sessions[222]).toHaveLength(1);
  });

  it('a throwing post never escapes into the save path', () => {
    startProposal(123, started([{ id: 1, old: 'A', new: 'B' }]));
    recordDecisions([1], 'kept', 'B');
    post.mockImplementation(() => {
      throw new Error('offline');
    });
    expect(() => archiveSavedProposals(new Map([[123, 'B']]))).not.toThrow();
  });
});

describe('discarding the draft', () => {
  const tooltip = (text: string) => ({
    hash: 123,
    text: { en: { text, updatedAt: '2026-12-22T10:00:00Z', updatedBy: 'alice' } },
    associated: [],
  });
  const draft = (text: string, associated: { hash: number; kind: 'related' }[] = []) =>
    useDraftStore.setState({
      hydrated: true,
      drafts: { 123: { base: tooltip('A'), next: { ...tooltip(text), associated } } },
    });
  const discard = () => useDraftStore.getState().discard(123);
  afterEach(() => useDraftStore.setState({ hydrated: false, drafts: {} }));

  it('drops a kept run with its text, and stores only the later one', () => {
    startProposal(123, started([{ id: 1, old: 'A', new: 'B' }]));
    recordDecisions([1], 'kept', 'B');
    draft('B');
    discard();
    startProposal(123, started([{ id: 2, old: 'A', new: 'C' }]));
    recordDecisions([2], 'kept', 'C');
    archiveSavedProposals(new Map([[123, 'C']]));
    expect(post.mock.calls.map(([row]) => row.changes[0].new)).toEqual(['C']);
  });

  it('stores what a queued batch save sent once, whatever happens before it lands', () => {
    const sentText = new Map([[123, 'B']]);
    const keep = (id: number, text: string) => {
      startProposal(123, started([{ id, old: 'A', new: text }]));
      recordDecisions([id], 'kept', text);
    };
    const land = (sent: ReturnType<typeof useAiHunks.getState>['sessions']) =>
      archiveConfirmedProposals([123], sentText, sent);
    const stored = () => post.mock.calls.splice(0).map(([row]) => [row.changes[0].new, row.saved]);

    // Discarded, then written by hand and saved to Current.
    keep(1, 'B');
    let sent = useAiHunks.getState().sessions;
    draft('B');
    discard();
    archiveSavedProposals(new Map([[123, 'By hand.']]));
    expect(stored()).toEqual([]);
    land(sent);
    land(sent);
    expect(stored()).toEqual([['B', 'B']]);

    // Saved to Current first: no second record.
    keep(2, 'B');
    sent = useAiHunks.getState().sessions;
    archiveSavedProposals(sentText);
    land(sent);
    expect(stored()).toEqual([['B', 'B']]);

    // A newer run waits for its own save.
    keep(3, 'B');
    sent = useAiHunks.getState().sessions;
    keep(4, 'C');
    land(sent);
    expect(stored()).toEqual([['B', 'B']]);
    archiveSavedProposals(new Map([[123, 'C']]));
    expect(stored()).toEqual([['C', 'C']]);
    expect(useAiHunks.getState().sessions).toEqual({});
  });

  it('keeps the record of a run that was undone completely', () => {
    startProposal(123, started([{ id: 1, old: 'A', new: 'B' }]));
    recordDecisions([1], 'undone', 'A');
    draft('Typed.');
    discard();
    archiveSavedProposals(new Map([[123, 'By hand.']]));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('keeps a run whose text the discard did not change: Ctrl+Z still reaches it', () => {
    startProposal(123, started([{ id: 1, old: 'A', new: 'B' }]));
    recordDecisions([1], 'kept', 'B');
    draft('A', [{ hash: 12, kind: 'related' }]);
    discard();
    archiveSavedProposals(new Map([[123, 'B']]));
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('keeps the runs of other tooltips, and those whose draft went with a save', () => {
    startProposal(111, started([{ id: 1, old: 'A', new: 'B' }]));
    recordDecisions([1], 'kept', 'B');
    startProposal(123, started([{ id: 2, old: 'A', new: 'B' }]));
    recordDecisions([2], 'kept', 'B');
    draft('B');
    useDraftStore.setState({ drafts: {} });
    archiveSavedProposals(new Map([[123, 'B']]));
    draft('B');
    discard();
    expect(post).toHaveBeenCalledTimes(1);
    expect(useAiHunks.getState().sessions[111]).toHaveLength(1);
  });
});

describe('a stored draft update', () => {
  const stored = { createdAt: '2026-12-22T10:00:00Z', mismatchNote: 'Numbers.' };
  const start = () =>
    startProposal(123, {
      ...started([
        { id: 1, old: 'A', new: 'B' },
        { id: 2, old: 'C', new: 'D' },
      ]),
      stored,
    });

  it('is archived once when undone completely, without a note', () => {
    start();
    recordDecisions([1], 'undone', 'A D');
    expect(rejectsStoredDraft([1])).toBe(false);
    expect(rejectsStoredDraft([2])).toBe(true);
    recordDecisions([2], 'undone', 'A C');
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]![0]).toMatchObject({ guideSha, model: 'claude-sonnet-5-5' });
    // Ctrl+Z and Undo again, then a save of something else: no second record.
    reopenChanges([2]);
    recordDecisions([2], 'undone', 'A C');
    archiveSavedProposals(new Map([[123, 'Typed.']]));
    expect(post).toHaveBeenCalledTimes(1);
    expect(useAiHunks.getState().sessions).toEqual({});
  });

  it('is listed again while Ctrl+Z has it open, and rejected again only by a redo or an Undo', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    });
    vi.stubGlobal('window', new EventTarget());
    const rejected = { 123: stored.createdAt };
    start();
    recordDecisions([1, 2], 'undone', 'A C');
    expect(rejectedDrafts()).toEqual(rejected);
    reopenChanges([1, 2]);
    expect(rejectedDrafts()).toEqual({});
    recoverDecisions([1, 2], true);
    expect(rejectedDrafts()).toEqual(rejected);
    reopenChanges([1, 2]);
    recoverDecisions([1, 2]);
    expect(rejectedDrafts()).toEqual({});
    reopenChanges([1, 2]);
    recordDecisions([1, 2], 'undone', 'A C');
    expect(rejectedDrafts()).toEqual(rejected);
    expect(post).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('is archived with the save when a change is kept', () => {
    start();
    recordDecisions([1], 'kept', 'B D');
    recordDecisions([2], 'undone', 'B C');
    expect(post).not.toHaveBeenCalled();
    archiveSavedProposals(new Map([[123, 'B C']]));
    expect(post).toHaveBeenCalledTimes(1);
  });
});
