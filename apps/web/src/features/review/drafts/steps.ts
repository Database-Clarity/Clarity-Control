import type { EditorDraft } from '../../../services/editorDrafts';
import { useAuthStore } from '../../../stores/auth';
import type { DecidedDraft } from './model';

/** One press, as Undo takes it back: "Accept all" is one step. */
export interface Step {
  /** `restored`: a rejected draft was taken back into the list. */
  kind: 'accepted' | 'takenBack' | 'rejected' | 'restored';
  rows: readonly DecidedDraft[];
}
/** What Undo takes back, and what Redo does again, the next one last. */
export interface Steps {
  steps: readonly Step[];
  undone: readonly Step[];
}

/** Kept in this tab for this account: a reload does not take Undo or Redo away. */
const key = 'clarity-review-drafts-steps:v1';
const accountId = () => String(useAuthStore.getState().user?.id ?? 'anonymous');

type StoredStep = { kind: Step['kind']; rows: [hash: number, createdAt: string, name: string][] };
interface Stored {
  account: string;
  steps: StoredStep[];
  undone?: StoredStep[];
}

const toStored = (steps: readonly Step[]): StoredStep[] =>
  steps.map(({ kind, rows }) => ({
    kind,
    rows: rows.map(({ hash, draft, name }) => [hash, draft.createdAt, name]),
  }));

export function storeSteps({ steps, undone }: Steps): void {
  const stored: Stored = {
    account: accountId(),
    steps: toStored(steps),
    undone: toStored(undone),
  };
  try {
    sessionStorage.setItem(key, JSON.stringify(stored));
  } catch {
    // This tab still knows them until it is reloaded.
  }
}

/** The stored steps, without the drafts that were replaced by newer ones since. */
export function storedSteps(drafts: ReadonlyMap<number, EditorDraft>): Steps {
  const known = (steps: readonly StoredStep[]) =>
    steps.flatMap(({ kind, rows }): Step[] => {
      const left = rows.flatMap(([hash, createdAt, name]) => {
        const draft = drafts.get(hash);
        return draft?.createdAt === createdAt ? [{ hash, name, draft }] : [];
      });
      return left.length ? [{ kind, rows: left }] : [];
    });
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Stored | null;
    if (stored?.account === accountId())
      return { steps: known(stored.steps), undone: known(stored.undone ?? []) };
  } catch {
    // Unreadable or blocked storage: Undo starts anew.
  }
  return { steps: [], undone: [] };
}
