import type { EditorDraft } from '../../../services/editorDrafts';
import { useAuthStore } from '../../../stores/auth';
import type { DecidedDraft } from './model';

/** One press, as Undo takes it back: "Accept all" is one step. */
export interface Step {
  kind: 'accepted' | 'takenBack' | 'rejected';
  rows: readonly DecidedDraft[];
}

/** Kept in this tab for this account: a reload does not take Undo away. */
const key = 'clarity-review-drafts-steps:v1';
const accountId = () => String(useAuthStore.getState().user?.id ?? 'anonymous');

interface Stored {
  account: string;
  steps: { kind: Step['kind']; rows: [hash: number, createdAt: string, name: string][] }[];
}

export function storeSteps(steps: readonly Step[]): void {
  const stored: Stored = {
    account: accountId(),
    steps: steps.map(({ kind, rows }) => ({
      kind,
      rows: rows.map(({ hash, draft, name }) => [hash, draft.createdAt, name]),
    })),
  };
  try {
    sessionStorage.setItem(key, JSON.stringify(stored));
  } catch {
    // This tab still knows them until it is reloaded.
  }
}

/** The stored steps, without the drafts that were replaced by newer ones since. */
export function storedSteps(drafts: ReadonlyMap<number, EditorDraft>): Step[] {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null') as Stored | null;
    if (stored?.account !== accountId()) return [];
    return stored.steps.flatMap(({ kind, rows }) => {
      const known = rows.flatMap(([hash, createdAt, name]) => {
        const draft = drafts.get(hash);
        return draft?.createdAt === createdAt ? { hash, name, draft } : [];
      });
      return known.length ? { kind, rows: known } : [];
    });
  } catch {
    return []; // Unreadable or blocked storage: Undo starts anew.
  }
}
