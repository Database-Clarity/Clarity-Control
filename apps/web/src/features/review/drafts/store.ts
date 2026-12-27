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
import { rememberAccepted } from '../savedFromDrafts';
import { acceptDrafts, rejectDraft, takeBackDrafts, unrejectDraft } from './decide';
import { prepareGroups, type DecidedDraft } from './model';
import { storeSteps, storedSteps, type Step } from './steps';

interface DraftsState {
  /** Every draft of the last read; null before the first one. */
  drafts: ReadonlyMap<number, EditorDraft> | null;
  /** Listed drafts that could not be read. */
  unread: number;
  loading: boolean;
  error: string | null;
  steps: readonly Step[];
  /** What the last press did. */
  message: string;
  collapsed: ReadonlySet<string>;
  load(again?: boolean): Promise<void>;
  accept(rows: readonly DecidedDraft[], data: EditorData): void;
  takeBack(row: DecidedDraft, data: EditorData): void;
  reject(row: DecidedDraft): void;
  /** Takes the last step back and says which row to show. */
  undo(data: EditorData): number | undefined;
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

/** While a save runs, the tooltips it holds must stay as they were sent. */
const saving = () => useSaveState.getState().inFlight;

export const useDraftReview = create<DraftsState>((set, get) => {
  const step = (kind: Step['kind'], rows: readonly DecidedDraft[], message: string) => {
    set({ message });
    if (rows.length) keep([...get().steps, { kind, rows }]);
  };
  const keep = (steps: readonly Step[]) => {
    set({ steps });
    storeSteps(steps);
  };
  const accept = (rows: readonly DecidedDraft[], data: EditorData) => {
    const taken = acceptDrafts(rows, data);
    rememberAccepted(taken.map(({ hash, draft }) => [hash, draft.english]));
    return taken;
  };
  const takeBack = (rows: readonly DecidedDraft[], data: EditorData) => {
    const taken = takeBackDrafts(rows, data);
    rememberAccepted(taken.map(({ hash }) => [hash]));
    return taken;
  };
  return {
    drafts: null,
    unread: 0,
    loading: false,
    error: null,
    steps: [],
    message: '',
    collapsed: readCollapsed(),
    async load(again = false) {
      if (get().loading || (!again && get().drafts)) return;
      set({ loading: true, error: null });
      try {
        if (again) forgetEditorDrafts();
        const { drafts, unread } = await allEditorDrafts();
        await prepareGroups(drafts.values());
        const first = !get().drafts;
        set({ drafts, unread: unread.length, ...(first && { steps: storedSteps(drafts) }) });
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
      rejectDraft(row);
      step('rejected', [row], `Rejected ${row.name}.`);
    },
    undo(data) {
      const last = get().steps.at(-1);
      if (!last || saving()) return undefined;
      const { kind, rows } = last;
      keep(get().steps.slice(0, -1));
      if (kind === 'rejected') rows.forEach(unrejectDraft);
      const done =
        kind === 'accepted'
          ? takeBack(rows, data)
          : kind === 'takenBack'
            ? accept(rows, data)
            : rows;
      const kept = rows.length - done.length;
      set({
        message: !done.length
          ? `${named(rows)} saved or edited since: nothing undone.`
          : `Undone: ${named(rows)}.` +
            (kept ? ` ${number.format(kept)} saved or edited since stayed as they are.` : ''),
      });
      return rows[0]!.hash;
    },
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
  useDraftReview.setState({ steps: drafts ? storedSteps(drafts) : [], message: '' });
});
