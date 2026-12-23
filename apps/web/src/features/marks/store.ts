import { create } from 'zustand';
import { z } from 'zod';
import { emptyMarks } from '@clarity/core/marks';
import {
  marksFromRows,
  marksPageSchema,
  markStampSchema,
  publicDecisionsSchema,
  type MarkRow,
  type MarksView as Marks,
} from '@clarity/core/markRows';
import { apiRequest, type User } from '../../services/api';
import { errorMessage } from '../../services/http';
import { useAuthStore } from '../../stores/auth';
import { sessionToken } from '../../services/session';
import type { MarkDisplay } from './finder';
import {
  applyDecisionChange,
  applyMarkEdit,
  markEditApplied,
  markTarget,
  queueMarkEdit,
  type DecisionChange,
  type MarkEdit,
  type QueuedMarkEdit,
} from './optimistic';
export type { MarkDisplay } from './finder';

export const noEntryMarks: readonly MarkDisplay[] = [];
export function indexMarks(marks: Marks): ReadonlyMap<number, readonly MarkDisplay[]> {
  const types = new Map(marks.types.map((type) => [type.id, type]));
  return new Map(
    Object.entries(marks.entries).map(([hash, entries]) => [
      Number(hash),
      entries.map((entry) => {
        const type = types.get(entry.type)!;
        return { ...entry, label: type.label, colour: type.colour };
      }),
    ]),
  );
}
interface MarksState {
  marks: Marks;
  index: ReturnType<typeof indexMarks>;
  ready: boolean;
  /** The loaded marks are this account's and no write failed since: a change can be sent. */
  writable: boolean;
  saving: boolean;
  error: string | null;
  syncFailure: { message: string; edits: readonly QueuedMarkEdit[] } | null;
  accept(marks: Marks): void;
  /** Loads the marks once the sign-in is known, and again whenever the account or role changes. */
  load(): Promise<void>;
  reload(): Promise<void>;
  save(change: DecisionChange): Promise<void>;
  edit(change: MarkEdit, options?: { onlyIfMissing: boolean }): void;
  retry(): void;
  discard(): void;
}
let requestVersion = 0;
type Identity = Pick<ReturnType<typeof useAuthStore.getState>, 'user' | 'token'>;
type SyncFailure = NonNullable<MarksState['syncFailure']>;
function current(identity: Identity) {
  const { user, token } = useAuthStore.getState();
  return user === identity.user && token === identity.token;
}

function checkSession(identity: Identity) {
  if (!current(identity) || !identity.token || sessionToken() !== identity.token)
    throw new Error('Sign in again to save marks.');
}

/** A server that never answers becomes an error, not marks that load forever. */
const readTimeoutMs = 20_000;

async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await apiRequest(path, init).catch((error: unknown) => {
    if (error instanceof DOMException && error.name === 'TimeoutError')
      throw new Error('The server did not answer.');
    throw error;
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `HTTP ${response.status}`);
  }
  const parsed = schema.safeParse(await response.json());
  if (!parsed.success) throw new Error('The server sent marks this page cannot read');
  return parsed.data;
}

/** A team member's marks, page by page; anybody else gets only the decisions. */
async function fetchMarks(user: User | null): Promise<Marks> {
  const init = { signal: AbortSignal.timeout(readTimeoutMs) };
  if (!user?.role) {
    const { decisions } = await request('/marks/decisions', publicDecisionsSchema, init);
    return {
      ...emptyMarks(),
      compendium: Object.fromEntries(decisions.map(([hash, kind]) => [hash, { kind }])),
    };
  }
  const first = await request('/marks', marksPageSchema, init);
  const rows: MarkRow[] = [...first.marks];
  for (let { next } = first; next;) {
    const page = await request(`/marks?after=${next}`, marksPageSchema, init);
    rows.push(...page.marks);
    next = page.next;
  }
  return marksFromRows(first.types ?? [], rows, first.decisions ?? []);
}

function write(change: MarkEdit | DecisionChange, onlyIfMissing = false) {
  return request('/marks', markStampSchema, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ change, ...(onlyIfMissing && { onlyIfMissing }) }),
  });
}

export const useMarksStore = create<MarksState>((set, get) => {
  /** The marks as the server has them, before the changes still on their way. */
  let confirmed: Marks = emptyMarks();
  let started = false;
  // One request at a time, in order, with the Compendium decisions.
  let pending: QueuedMarkEdit[] = [];
  let reloading: Promise<void> | undefined;
  let retrying = false;
  const interrupted = new Map<string, SyncFailure>();

  function keepPage(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = '';
  }

  function project(update: Partial<MarksState> = {}) {
    const marks = pending.reduce(applyMarkEdit, confirmed);
    const previous = get();
    set({
      marks,
      index: marks === previous.marks ? previous.index : indexMarks(marks),
      ...update,
    });
    if (typeof window !== 'undefined') {
      if (pending.length || interrupted.size || get().syncFailure)
        window.addEventListener('beforeunload', keepPage);
      else window.removeEventListener('beforeunload', keepPage);
    }
  }

  async function drain() {
    if (!pending.length || get().saving || reloading) return;
    const identity = useAuthStore.getState();
    const version = ++requestVersion;
    const active = () => version === requestVersion && current(identity);
    const retry = retrying ? pending[0] : undefined;
    set({ saving: true });
    try {
      if (!get().writable || retry) {
        checkSession(identity);
        const remote = await fetchMarks(identity.user);
        if (!active()) return;
        confirmed = remote;
        project({ writable: true, ready: true, error: null });
      }
      while (pending.length) {
        checkSession(identity);
        const edit = pending[0];
        // A type's scope decides who gets its marks, and removing it removes them all: compare
        // these with the marks as they are now, not as this page loaded them.
        if (edit.change.action === 'edit-type' || edit.change.action === 'remove-type') {
          const remote = await fetchMarks(identity.user);
          if (!active()) return;
          confirmed = remote;
          project();
          // The read can take a while: another tab may have signed in with another account.
          checkSession(identity);
        }
        // A retry can follow a lost response to a committed write. Compare the intended content
        // with the fresh document before resending, so the original write is not repeated.
        if (edit !== retry || !markEditApplied(confirmed, edit)) {
          const target = markTarget(confirmed, edit.change);
          if (edit.onlyIfMissing && target !== undefined)
            throw new Error(
              'This entry already has a mark of this type. Its existing mark was kept.',
            );
          if (target !== edit.expected) {
            if (edit.change.action === 'remove-type')
              throw new Error(
                'The mark type or its entries changed. Discard this change and confirm removal again.',
              );
            throw new Error(
              'This mark changed elsewhere. Discard this change and redo it on the latest marks.',
            );
          }
          const stamp = await write(edit.change, edit.onlyIfMissing);
          if (!active()) return;
          confirmed = applyMarkEdit(confirmed, { ...edit, stamp });
        }
        pending.shift();
        project();
      }
    } catch (error) {
      if (!active()) return;
      const edits = pending;
      pending = [];
      project({
        writable: false,
        syncFailure: { edits, message: errorMessage(error) },
      });
    } finally {
      if (active()) {
        retrying = false;
        set({ saving: false });
      }
    }
  }

  useAuthStore.subscribe((identity, previous) => {
    const load = () => {
      if (started && !identity.loading) void get().load();
    };
    if (identity.user === previous.user && identity.token === previous.token) return load();
    if (reloading || get().saving) requestVersion++;
    const failure = get().syncFailure;
    if (previous.user && (pending.length || failure))
      interrupted.set(
        String(previous.user.id),
        failure ?? {
          edits: pending,
          message: 'The sign-in changed before all marks synced.',
        },
      );
    pending = [];
    reloading = undefined;
    retrying = false;
    // What was loaded belongs to the account and role it was loaded for.
    const same =
      identity.user?.id === previous.user?.id && identity.user?.role === previous.user?.role;
    if (!same) confirmed = emptyMarks();
    const owner = identity.user && String(identity.user.id);
    const recovery = owner ? (interrupted.get(owner) ?? null) : null;
    if (owner) interrupted.delete(owner);
    project({
      writable: false,
      saving: false,
      syncFailure: recovery,
      ...(same ? {} : { ready: false, error: null }),
    });
    load();
  });

  return {
    marks: emptyMarks(),
    index: new Map(),
    ready: false,
    writable: false,
    saving: false,
    error: null,
    syncFailure: null,
    accept(marks) {
      confirmed = marks;
      project({ ready: true, writable: !!useAuthStore.getState().user?.role, error: null });
    },
    load() {
      started = true;
      if (useAuthStore.getState().loading || get().ready) return Promise.resolve();
      return get().reload();
    },
    reload() {
      if (get().saving || reloading) return reloading ?? Promise.resolve();
      const version = ++requestVersion;
      const identity = useAuthStore.getState();
      const active = () => version === requestVersion && current(identity);
      reloading = Promise.resolve().then(async () => {
        try {
          if (!active()) return;
          const marks = await fetchMarks(identity.user);
          if (active()) get().accept(marks);
        } catch {
          if (active())
            set({
              writable: false,
              ready: false,
              // What to do is said where it is shown: the way to try again differs.
              error: 'The marks could not be loaded.',
            });
        } finally {
          if (active()) {
            reloading = undefined;
            void drain();
          }
        }
      });
      set({ writable: false });
      return reloading;
    },
    // Compendium decisions keep their existing awaited save and independent retry path.
    async save(change) {
      if (!get().writable || get().saving || reloading)
        throw new Error('Reload marks before saving');
      const identity = useAuthStore.getState();
      const version = ++requestVersion;
      const active = () => version === requestVersion && current(identity);
      set({ saving: true });
      try {
        const stamp = await write(change);
        if (active()) get().accept(applyDecisionChange(confirmed, change, stamp));
      } catch (error) {
        if (active()) set({ writable: false, error: errorMessage(error) });
        throw error;
      } finally {
        if (active()) {
          set({ saving: false });
          void drain();
        }
      }
    },
    edit(change, options) {
      const { user } = useAuthStore.getState();
      if (!user || !get().ready || get().syncFailure) return;
      pending.push(queueMarkEdit(change, Number(user.id), get().marks, !!options?.onlyIfMissing));
      project();
      void drain();
    },
    retry() {
      const failure = get().syncFailure;
      if (!failure) return;
      pending = [...failure.edits];
      retrying = true;
      project({ syncFailure: null });
      void drain();
    },
    discard() {
      project({ syncFailure: null });
    },
  };
});
