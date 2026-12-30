import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import {
  rejectedDraftsId,
  rejectedDraftsSchema,
  type RejectedDrafts,
  type RejectedDraftsChange,
} from '../../../../../packages/core/src/worklists';
import { apiRequest } from '../../services/apiAuth';
import { sessionToken } from '../../services/session';
import { useAuthStore } from '../../stores/auth';
import { rememberRejectedAt } from './draftNotes';

/**
 * Stored draft updates this account rejected completely (tooltip hash -> the draft's `createdAt`).
 * A newer draft for the same tooltip is listed. The list as shown is kept in this browser and
 * works offline and signed out; signed in, it follows the account: what differs from the account's
 * list as last read (`synced`) is what still has to be sent.
 */
const scope = () => String(useAuthStore.getState().user?.id ?? 'anonymous');
const rejectedKey = (account: string) => `clarity-rejected-drafts:v1:${account}`;
const syncedKey = (account: string) => `clarity-rejected-drafts-synced:v1:${account}`;
/** Sent, and not answered yet: the account may or may not have taken these entries in. */
const sentKey = (account: string) => `clarity-rejected-drafts-sent:v1:${account}`;
const changed = 'clarity-rejected-drafts';

function parse(raw: string | null): RejectedDrafts | null {
  try {
    return rejectedDraftsSchema.parse(JSON.parse(raw ?? 'null'));
  } catch {
    return null;
  }
}

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function subscribe(notify: () => void) {
  const account = useAuthStore.subscribe(notify);
  window.addEventListener('storage', notify);
  window.addEventListener(changed, notify);
  return () => {
    account();
    window.removeEventListener('storage', notify);
    window.removeEventListener(changed, notify);
  };
}

/**
 * The list as shown. A lost or damaged one is no wish to take anything back: it falls back to the
 * account's list with what was sent and not answered yet.
 */
const shownList = (account: string) =>
  parse(readRaw(rejectedKey(account))) ?? {
    ...parse(readRaw(syncedKey(account))),
    ...parse(readRaw(sentKey(account))),
  };

let last: { raw: string; value: RejectedDrafts } = { raw: '', value: {} };
/** The current account's rejections; the same object until a stored text changes. */
export function rejectedDrafts(): RejectedDrafts {
  const account = scope();
  // All three texts: a damaged list can look the same twice while what stands in for it changed.
  const texts = [rejectedKey, syncedKey, sentKey].map((key) => readRaw(key(account)));
  const raw = JSON.stringify([account, ...texts]);
  if (raw !== last.raw) last = { raw, value: shownList(account) };
  return last.value;
}

export const useRejectedDrafts = () => useSyncExternalStore(subscribe, rejectedDrafts);

function store(rejected: RejectedDrafts) {
  try {
    localStorage.setItem(rejectedKey(scope()), JSON.stringify(rejected));
  } catch {
    return; // Storage is full or blocked: the list stays as it is.
  }
  window.dispatchEvent(new Event(changed));
  void syncRejectedDrafts();
}

export function rejectDraftUpdate(hash: number, createdAt: string) {
  if (rejectedDrafts()[hash] === createdAt) return;
  rememberRejectedAt({ hash, createdAt });
  store({ ...rejectedDrafts(), [hash]: createdAt });
}

/** Ctrl+Z reopened the draft: it is listed again. A rejection of another draft stays. */
export function restoreDraftUpdate(hash: number, createdAt: string) {
  const { [hash]: rejected, ...others } = rejectedDrafts();
  if (rejected === createdAt) store(others);
}

// ---- The account's copy ----

const replySchema = z.object({ rejected: rejectedDraftsSchema });
/** Entries per request; the Worker's body limit holds them. */
const batchSize = 500;

/** Another draft of the same tooltip is only an addition: the account keeps the newer one. */
function difference(from: RejectedDrafts, to: RejectedDrafts): RejectedDraftsChange {
  return {
    add: Object.fromEntries(Object.entries(to).filter(([hash, at]) => from[hash] !== at)),
    remove: Object.fromEntries(Object.entries(from).filter(([hash]) => !to[hash])),
  };
}
const size = ({ add, remove }: RejectedDraftsChange) =>
  Object.keys(add).length + Object.keys(remove).length;
function firstOf({ add, remove }: RejectedDraftsChange): RejectedDraftsChange {
  const added = Object.entries(add).slice(0, batchSize);
  return {
    add: Object.fromEntries(added),
    remove: Object.fromEntries(Object.entries(remove).slice(0, batchSize - added.length)),
  };
}
/** What this browser did, put on another list exactly (`applyRejectedDrafts` is the account's). */
function withChange(list: RejectedDrafts, { add, remove }: RejectedDraftsChange): RejectedDrafts {
  const next = { ...list };
  for (const [hash, createdAt] of Object.entries(remove))
    if (next[hash] === createdAt) delete next[hash];
  return { ...next, ...add };
}

/** A request sent now would carry this account's session, and the account may keep a list. */
function signedInAs(account: string) {
  const { user, token } = useAuthStore.getState();
  try {
    return (
      !!user?.role && String(user.id) === account && token !== null && token === sessionToken()
    );
  } catch {
    return false;
  }
}

/** Sends what the account does not have yet, or reads its list when there is nothing to send. */
async function exchange(account: string): Promise<void> {
  for (;;) {
    if (!signedInAs(account)) return;
    const synced = parse(readRaw(syncedKey(account))) ?? {};
    const shown = () => shownList(account);
    const unanswered = parse(readRaw(sentKey(account))) ?? {};
    const change = difference(synced, shown());
    // The account may have these or not, so each is said again as it is now.
    for (const [hash, createdAt] of Object.entries(unanswered)) {
      const now = shown()[hash];
      if (now) change.add[hash] = now;
      else change.remove[hash] = createdAt;
    }
    const sent = firstOf(change);
    if (size(sent))
      localStorage.setItem(
        sentKey(account),
        JSON.stringify({ ...unanswered, ...sent.remove, ...sent.add }),
      );
    const response = await apiRequest(
      `/worklists/${rejectedDraftsId}`,
      size(sent)
        ? {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(sent),
          }
        : {},
    );
    // An older Worker, no permission, or a failure: this browser's list stays, and is sent later.
    if (!response.ok) return;
    const { rejected } = replySchema.parse(await response.json());
    // What was decided here during the request stays on top of the account's list.
    const waiting = difference(withChange(synced, sent), shown());
    const left = Object.fromEntries(
      Object.entries(unanswered).filter(([hash]) => !sent.add[hash] && !sent.remove[hash]),
    );
    // Taken back here, and not in this batch: the account's list must not bring them back.
    const now = shown();
    const undone = Object.fromEntries(Object.entries(left).filter(([hash]) => !now[hash]));
    const merged = withChange(withChange(rejected, { add: {}, remove: undone }), waiting);
    // The shown list first: if only one is stored, nothing reads as taken back.
    localStorage.setItem(rejectedKey(account), JSON.stringify(merged));
    localStorage.setItem(syncedKey(account), JSON.stringify(rejected));
    if (size(sent)) localStorage.setItem(sentKey(account), JSON.stringify(left));
    window.dispatchEvent(new Event(changed));
    if (!size(waiting) && !Object.keys(left).length) return;
  }
}

let running: { account: string; done: Promise<void> } | undefined;
/**
 * On load, on focus, and after each change. One exchange at a time in this browser (its tabs share
 * the stored lists), so an older answer never replaces a newer one. Never fails or asks anything.
 */
export function syncRejectedDrafts(): Promise<void> {
  const account = scope();
  if (!signedInAs(account)) return Promise.resolve();
  // A running exchange looks for later changes itself before it ends.
  if (running?.account === account) return running.done;
  const run = { account, done: Promise.resolve() };
  running = run;
  // Over before the lock is given back: a change made after the last look starts a new exchange.
  const work = () =>
    exchange(account)
      .catch(() => {}) // Offline: sent on the next load, focus, or change.
      .finally(() => {
        if (running === run) running = undefined;
      });
  run.done = navigator.locks ? navigator.locks.request(`${changed}:${account}`, work) : work();
  return run.done;
}
