import { useSyncExternalStore } from 'react';
import type { EditorDraft } from '../../services/editorDrafts';
import { useAuthStore } from '../../stores/auth';

/**
 * The note on a whole stored draft, kept in this browser per account from its first letter, so that
 * a reload, another draft, Undo, and Redo all leave it. The editor and Review share it. The archive
 * gets it with the draft's record; `sent` is the note of the last record. Beside it: when this
 * browser rejected the draft, which the account's list does not say.
 */
interface Memo {
  note?: string;
  sent?: string;
  rejectedAt?: number;
}
type Memos = Readonly<Record<string, Memo>>;
/** One draft: another one for the same tooltip has its own note. */
export type DraftRef = Pick<EditorDraft, 'hash' | 'createdAt'>;

const idOf = ({ hash, createdAt }: DraftRef) => `${hash}:${createdAt}`;
const storageKey = () =>
  `clarity-draft-notes:v1:${useAuthStore.getState().user?.id ?? 'anonymous'}`;

/** What storage refused; this tab still knows it. */
const unsaved = new Map<string, string>();
function readRaw(key: string): string {
  try {
    return unsaved.get(key) ?? localStorage.getItem(key) ?? '{}';
  } catch {
    return '{}';
  }
}

let last: { raw: string; value: Memos } = { raw: '{}', value: {} };
function memos(): Memos {
  const raw = readRaw(storageKey());
  if (raw !== last.raw) {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      // Unreadable: it starts anew.
    }
    last = { raw, value: value && typeof value === 'object' ? (value as Memos) : {} };
  }
  return last.value;
}

const listeners = new Set<() => void>();
function write(next: Memos) {
  const key = storageKey();
  const raw = JSON.stringify(next);
  try {
    localStorage.setItem(key, raw);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, raw);
  }
  for (const notify of listeners) notify();
}
const change = (draft: DraftRef, part: Memo) =>
  write({ ...memos(), [idOf(draft)]: { ...memos()[idOf(draft)], ...part } });

function subscribe(notify: () => void) {
  const account = useAuthStore.subscribe(notify);
  listeners.add(notify);
  window.addEventListener('storage', notify);
  return () => {
    account();
    listeners.delete(notify);
    window.removeEventListener('storage', notify);
  };
}

export const draftNote = (draft: DraftRef): string => memos()[idOf(draft)]?.note ?? '';
export const useStoredDraftNote = (draft: DraftRef | undefined): string =>
  useSyncExternalStore(subscribe, () => (draft ? draftNote(draft) : ''));
export const setStoredDraftNote = (draft: DraftRef, note: string) => change(draft, { note });

/** The notes of records that this tab made, until they are safe; a reload forgets them. */
const going = new Map<string, string>();
const goingId = (draft: DraftRef) => `${storageKey()}:${idOf(draft)}`;
export const noteGoes = (draft: DraftRef, note: string) => void going.set(goingId(draft), note);

/** A record with this note is safe: it waits in this browser's queue, or the archive has it. */
export function noteSent(draft: DraftRef, sent: string) {
  if (going.get(goingId(draft)) === sent) going.delete(goingId(draft));
  if ((memos()[idOf(draft)]?.sent ?? '') !== sent) change(draft, { sent });
}
/** No record has the note as it is now. */
export const noteWaits = (draft: DraftRef): boolean =>
  draftNote(draft).trim() !== (going.get(goingId(draft)) ?? memos()[idOf(draft)]?.sent ?? '');

export const rejectedAt = (draft: DraftRef): number | undefined => memos()[idOf(draft)]?.rejectedAt;
export const rememberRejectedAt = (draft: DraftRef) => change(draft, { rejectedAt: Date.now() });

/** Forgets the drafts that are gone. A note that no record has yet stays. */
export function forgetGoneDrafts(drafts: ReadonlyMap<number, EditorDraft>) {
  const all = Object.entries(memos());
  const kept = all.filter(([id, { note = '', sent = '' }]) => {
    const draft = drafts.get(parseInt(id, 10));
    return (draft && idOf(draft) === id) || note.trim() !== sent;
  });
  if (kept.length < all.length) write(Object.fromEntries(kept));
}
