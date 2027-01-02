import { create } from 'zustand';
import {
  allEditorDrafts,
  forgetEditorDrafts,
  type EditorDraft,
} from '../../../services/editorDrafts';
import { errorMessage } from '../../../services/http';
import { useSaveState } from '../../../services/save/state';
import { useAuthStore } from '../../../stores/auth';
import type { EditorData } from '../../../stores/data';
import { useDraftStore } from '../../../stores/drafts';
import { forgetGoneDrafts } from '../../ai/draftNotes';
import { rememberAccepted } from '../savedFromDrafts';
import { acceptDrafts, rejectDraft, takeBackDrafts, unrejectDraft } from './decide';
import { draftState, fitsSaved, prepareGroups, type DecidedDraft } from './model';
import { storeSteps, storedSteps, type Step, type Steps } from './steps';

interface DraftsState extends Steps {
  /** Every draft of the last read; null before the first one. */
  drafts: ReadonlyMap<number, EditorDraft> | null;
  /** Listed drafts that could not be read. */
  unread: number;
  loading: boolean;
  error: string | null;
  /** What the last press did. */
  message: string;
  /** Said for a moment: rows that Undo or Redo left as they are. */
  refusal: { text: string } | undefined;
  collapsed: ReadonlySet<string>;
  load(again?: boolean): Promise<void>;
  accept(rows: readonly DecidedDraft[], data: EditorData): void;
  takeBack(row: DecidedDraft, data: EditorData): void;
  reject(row: DecidedDraft): void;
  /** Takes a rejected draft back into the list. */
  restore(row: DecidedDraft): void;
  /** Takes the last step back and says which row to show. */
  undo(data: EditorData): number | undefined;
  /** Does again what the last Undo took back. */
  redo(data: EditorData): number | undefined;
  toggleGroup(id: string): void;
}

const number = new Intl.NumberFormat('en');
const named = (rows: readonly DecidedDraft[]) =>
  rows.length === 1 ? rows[0]!.name : `${number.format(rows.length)} drafts`;

const collapsedKey = 'clarity-review-drafts-collapsed:v1';
function readCollapsed(): ReadonlySet<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(collapsedKey) ?? '[]');
    if (Array.isArray(value)) return new Set(value.filter((id) => typeof id === 'string'));
  } catch {
    // Unreadable or unavailable storage: every group starts open.
  }
  return new Set();
}

const opposite: Record<Step['kind'], Step['kind']> = {
  accepted: 'takenBack',
  takenBack: 'accepted',
  rejected: 'restored',
  restored: 'rejected',
};

/** While a save runs, the tooltips it holds must stay as they were sent. */
const saving = () => useSaveState.getState().inFlight;

export const useDraftReview = create<DraftsState>((set, get) => {
  const step = (kind: Step['kind'], rows: readonly DecidedDraft[], message: string) => {
    set({ message, refusal: undefined });
    // A new decision ends what Redo could do.
    if (rows.length) keep({ steps: [...get().steps, { kind, rows }], undone: [] });
  };
  const keep = (steps: Steps) => {
    set(steps);
    storeSteps(steps);
  };
  const accept = (rows: readonly DecidedDraft[], data: EditorData) => {
    const taken = acceptDrafts(rows, data);
    const { drafts } = useDraftStore.getState();
    rememberAccepted(
      taken.map(({ hash, draft }) => {
        const { base, next } = drafts[hash]!;
        const unsaved = { before: base.text.en?.text ?? '', associated: next.associated };
        return [hash, { text: draft.english, unsaved }];
      }),
    );
    return taken;
  };
  const takeBack = (rows: readonly DecidedDraft[], data: EditorData) => {
    const taken = takeBackDrafts(rows, data);
    rememberAccepted(taken.map(({ hash }) => [hash]));
    return taken;
  };
  /** Decides these rows as a step of this kind did; says which of them it still could. */
  const decide = (kind: Step['kind'], all: readonly DecidedDraft[], data: EditorData) => {
    if (kind === 'takenBack') return takeBack(all, data);
    // Refresh can bring another draft for the same tooltip: nobody decided that one.
    const now = get().drafts;
    const rows = all.filter(
      ({ hash, draft }) => (now?.get(hash) ?? draft).createdAt === draft.createdAt,
    );
    if (kind === 'accepted') return accept(rows, data);
    const { drafts } = useDraftStore.getState();
    const done = rows.filter(
      (row) =>
        fitsSaved(row.draft, data) &&
        (kind === 'restored' || draftState(row, drafts[row.hash], data) === 'waiting'),
    );
    for (const { draft } of done) (kind === 'rejected' ? rejectDraft : unrejectDraft)(draft);
    return done;
  };
  /** Undo and Redo: the last step of one list goes over to the other, as far as it still can. */
  const replay = (from: 'steps' | 'undone', data: EditorData) => {
    const last = get()[from].at(-1);
    if (!last || saving()) return undefined;
    const { kind, rows } = last;
    const undoing = from === 'steps';
    const done = decide(undoing ? opposite[kind] : kind, rows, data);
    const to = undoing ? 'undone' : 'steps';
    const moved = done.length ? [...get()[to], { kind, rows: done }] : get()[to];
    const left = get()[from].slice(0, -1);
    keep(undoing ? { steps: left, undone: moved } : { steps: moved, undone: left });
    const word = undoing ? 'undone' : 'redone';
    const kept = rows.length - done.length;
    const message = !done.length
      ? `Nothing ${word}: ${named(rows)} changed since.`
      : `${undoing ? 'Undone' : 'Redone'}: ${named(rows)}.` +
        (kept ? ` Changed since, so left alone: ${number.format(kept)}.` : '');
    set({ message, refusal: kept ? { text: message } : undefined });
    return rows[0]!.hash;
  };
  return {
    drafts: null,
    unread: 0,
    loading: false,
    error: null,
    steps: [],
    undone: [],
    message: '',
    refusal: undefined,
    collapsed: readCollapsed(),
    async load(again = false) {
      if (get().loading || (!again && get().drafts)) return;
      set({ loading: true, error: null });
      try {
        if (again) forgetEditorDrafts();
        const { drafts, unread } = await allEditorDrafts();
        await prepareGroups(drafts.values());
        const first = !get().drafts;
        set({ drafts, unread: unread.length, ...(first && storedSteps(drafts)) });
        if (!unread.length) forgetGoneDrafts(drafts);
      } catch (error) {
        set({ error: errorMessage(error) });
      } finally {
        set({ loading: false });
      }
    },
    accept(rows, data) {
      if (saving()) return;
      const taken = accept(rows, data);
      step('accepted', taken, `Accepted ${named(taken)}.`);
    },
    takeBack(row, data) {
      if (saving()) return;
      const taken = takeBack([row], data);
      step('takenBack', taken, `Took back ${row.name}.`);
    },
    reject(row) {
      if (saving()) return;
      rejectDraft(row.draft);
      step('rejected', [row], `Rejected ${row.name}.`);
    },
    restore(row) {
      if (saving()) return;
      unrejectDraft(row.draft);
      step('restored', [row], `Took back ${row.name}: it waits again.`);
    },
    undo: (data) => replay('steps', data),
    redo: (data) => replay('undone', data),
    toggleGroup(id) {
      const collapsed = new Set(get().collapsed);
      if (!collapsed.delete(id)) collapsed.add(id);
      set({ collapsed });
      try {
        localStorage.setItem(collapsedKey, JSON.stringify([...collapsed]));
      } catch {
        // Storage full or blocked: the choice still holds for this session.
      }
    },
  };
});

// Another account's steps and accepted drafts are not this one's to undo.
useAuthStore.subscribe((state, previous) => {
  if (state.user?.id === previous.user?.id) return;
  const { drafts } = useDraftReview.getState();
  useDraftReview.setState({
    ...(drafts ? storedSteps(drafts) : { steps: [], undone: [] }),
    message: '',
    refusal: undefined,
  });
});
