import { apiRequest } from '../../services/apiAuth';
import { openDatabase } from '../../services/draftStorage';
import { useSaveNotice } from '../../services/save/notice';
import { useAuthStore } from '../../stores/auth';

/**
 * One stored draft/final pair (AI spec 13 Q2, S6): the owner's AI proposal, the English actually
 * saved beside it, each change's fate and notes, and one note on the whole draft. Plain text (it
 * is public-data-derived); the Worker accepts it only from the owner and only with an AI grant.
 */
export interface ArchivedProposal {
  hash: number;
  model: string;
  /** Git blob SHA-1 of the style guide the run read. */
  guideSha: string;
  proposed: string;
  saved: string;
  changes: readonly {
    old: string;
    new: string;
    decision: 'kept' | 'undone';
    note: string;
  }[];
  note: string;
}

/**
 * Rows wait in this browser until the Worker has them, so a closed page, a lost connection, or the
 * daily limit loses none. Without storage they wait in this tab.
 */
const waitingKey = (account: string) => `ai-archive:user:${account}:`;
const memory = new Map<string, Waiting>();
type Waiting = { row: ArchivedProposal; onKept?: (() => void) | undefined };
let sequence = 0;
const newKey = (account: string, hash: number) =>
  `${waitingKey(account)}${Date.now()}-${String(++sequence).padStart(6, '0')}-${Math.random().toString(36).slice(2)}-${hash}`;
const hashIn = (key: string) => key.slice(key.lastIndexOf('-') + 1);

async function storage<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('drafts', mode);
      const request = work(transaction.objectStore('drafts'));
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

async function keep(rows: ReadonlyMap<string, Waiting>) {
  try {
    await storage('readwrite', (store) => {
      for (const [key, { row }] of rows) store.put(row, key);
    });
  } catch {
    // A reload would lose these: they are safe only once the Worker has them.
    for (const [key, waiting] of rows) memory.set(key, waiting);
    return;
  }
  for (const { onKept } of rows.values()) onKept?.();
}
async function waitingKeys(account: string): Promise<string[]> {
  const prefix = waitingKey(account);
  const kept = await storage('readonly', (store) =>
    store.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`)),
  ).catch(() => undefined);
  // A key begins with its time: the older record of a tooltip goes first, wherever it waits.
  return [
    ...((kept ?? []) as string[]),
    ...[...memory.keys()].filter((key) => key.startsWith(prefix)),
  ].sort();
}
const read = async (key: string) =>
  memory.get(key)?.row ??
  ((await storage('readonly', (store) => store.get(key))) as ArchivedProposal | undefined);
async function forget(key: string) {
  const waiting = memory.get(key);
  if (!waiting) return void (await storage('readwrite', (store) => void store.delete(key)));
  memory.delete(key);
  waiting.onKept?.();
}

/** Sent, refused for good (with the reason), or to be sent again later. */
type Sent = 'stored' | 'later' | { refused: string };
async function send(row: ArchivedProposal): Promise<Sent> {
  try {
    const response = await apiRequest('/ai/proposals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(row),
    });
    if (response.ok) return 'stored';
    // Only an answer about the row itself is final; a limit, a sign-in, or a fault passes.
    if (![400, 413, 422].includes(response.status)) return 'later';
    const { error } = (await response.json().catch(() => ({}))) as { error?: string };
    return { refused: error ?? `status ${response.status}` };
  } catch {
    return 'later';
  }
}

const atOnce = 3;
const retryAfter = 10 * 60_000;
const mayArchive = (account: string) => {
  const { user } = useAuthStore.getState();
  return user?.aiArchive === true && String(user.id) === account;
};

async function sendWaiting(account: string): Promise<void> {
  const refused: string[] = [];
  let left = true;
  for (let keys = await waitingKeys(account); keys.length && left;) {
    const sending = new Set<string>();
    // The newest record of a tooltip counts, so those of one tooltip go one after the other.
    const take = () => {
      const at = keys.findIndex((key) => !sending.has(hashIn(key)));
      return at < 0 ? undefined : keys.splice(at, 1)[0];
    };
    const sendNext = async () => {
      for (let key = take(); key !== undefined && left; key = take()) {
        if (!mayArchive(account)) return void (left = false);
        sending.add(hashIn(key));
        const row = await read(key);
        if (row) {
          const sent = await send(row);
          if (sent === 'later') return void (left = false);
          if (sent !== 'stored') refused.push(`${row.hash} (${sent.refused})`);
          await forget(key);
        }
        sending.delete(hashIn(key));
      }
    };
    await Promise.all(Array.from({ length: atOnce }, sendNext));
    // Decided meanwhile.
    if (left) keys = await waitingKeys(account);
  }
  if (refused.length) {
    const { notice, show, review } = useSaveNotice.getState();
    const text = `The AI archive refused the record of ${refused.join(', ')}. The saved text is not affected.`;
    show(notice ? `${notice} ${text}` : text, review ?? undefined);
  }
  if (!left) {
    clearTimeout(retry);
    retry = setTimeout(() => void sendArchivedProposals(), retryAfter);
  }
}

let retry: ReturnType<typeof setTimeout> | undefined;
let running: Promise<void> | undefined;
/**
 * Sends what waits, a few at a time and in one tab at once. Runs after a decision, on load, on
 * focus, and some minutes after a failure. Never delays or fails Save.
 */
export function sendArchivedProposals(): Promise<void> {
  const account = String(useAuthStore.getState().user?.id ?? '');
  if (!mayArchive(account)) return Promise.resolve();
  if (running) return running;
  const work = () => sendWaiting(account).catch(() => {});
  const done = navigator.locks
    ? navigator.locks.request(waitingKey(account), { ifAvailable: true }, (lock) =>
        lock ? work() : undefined,
      )
    : work();
  running = Promise.resolve(done).finally(() => (running = undefined));
  return running;
}

let incoming = new Map<string, Waiting>();
/**
 * Only the owner's browser posts (the `/me` flag); the Worker refuses everyone else anyway.
 * `onKept` runs once a reload cannot lose the row: this browser stored it, or the Worker has it.
 */
export function postArchivedProposal(row: ArchivedProposal, onKept?: () => void): void {
  const { user } = useAuthStore.getState();
  if (user?.aiArchive !== true) return;
  incoming.set(newKey(String(user.id), row.hash), { row, onKept });
  if (incoming.size > 1) return;
  // The rows of one save are stored together.
  queueMicrotask(() => {
    const rows = incoming;
    incoming = new Map();
    void keep(rows)
      .then(() => running)
      .then(sendArchivedProposals);
  });
}
