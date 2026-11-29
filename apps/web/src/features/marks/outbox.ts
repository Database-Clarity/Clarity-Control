import { z } from 'zod';
import { queuedMarkEditSchema, type QueuedMarkEdit } from './optimistic';

const outbox = z.object({ message: z.string(), edits: z.array(queuedMarkEditSchema) });
export type MarkSyncFailure = { message: string; edits: readonly QueuedMarkEdit[] };
const storageKey = (owner: string) => `clarity-mark-outbox:v1:${owner}`;

export function recoverMarkEdits(owner: string): MarkSyncFailure | null {
  try {
    const data = outbox.parse(JSON.parse(sessionStorage.getItem(storageKey(owner)) ?? 'null'));
    return data.edits.length && data.edits.every((edit) => String(edit.stamp.by) === owner)
      ? data
      : null;
  } catch {
    return null;
  }
}

export function persistMarkEdits(owner: string, failure: MarkSyncFailure | null) {
  try {
    if (failure?.edits.length) sessionStorage.setItem(storageKey(owner), JSON.stringify(failure));
    else sessionStorage.removeItem(storageKey(owner));
  } catch {
    // The store retains the in-memory outbox and warns before leaving the document.
  }
}
