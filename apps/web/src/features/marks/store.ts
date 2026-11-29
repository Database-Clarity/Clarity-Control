import { create } from 'zustand';
import { z } from 'zod';
import {
  emptyMarks,
  marksFileSchema,
  marksRevisionSchema,
  type Marks,
  type MarkAction,
} from '@clarity/core/marks';
import { apiRequest } from '../../services/api';
import { fetchOptionalJson, errorMessage } from '../../services/http';
import { useAuthStore } from '../../stores/auth';
import { sessionToken } from '../../services/session';
import type { MarkDisplay } from './finder';
import {
  applyMarkEdit,
  markEditApplied,
  markTarget,
  queueMarkEdit,
  type MarkEdit,
  type MarkEditOptions,
  type QueuedMarkEdit,
} from './optimistic';
import { persistMarkEdits, recoverMarkEdits, type MarkSyncFailure } from './outbox';
export type { MarkDisplay } from './finder';

export const marksUrl =
  'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data/config/marks.json';
const loadedSchema = z.object({ marks: marksFileSchema, revision: marksRevisionSchema });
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
  revision: string | null;
  ready: boolean;
  writable: boolean;
  saving: boolean;
  error: string | null;
  syncFailure: MarkSyncFailure | null;
  accept(marks: Marks, revision?: string | null): void;
  load(): Promise<void>;
  reload(): Promise<void>;
  save(change: MarkAction): Promise<void>;
  edit(change: MarkEdit, options?: MarkEditOptions): string | undefined;
  retry(reviewed?: QueuedMarkEdit): void;
  discard(): void;
}
let rawRequest: Promise<void> | undefined;
let requestVersion = 0;
type Snapshot = z.infer<typeof loadedSchema>;
type Identity = Pick<ReturnType<typeof useAuthStore.getState>, 'user' | 'token'>;
function current(identity: Identity) {
  const { user, token } = useAuthStore.getState();
  return user === identity.user && token === identity.token;
}

function checkSession(identity: Identity) {
  if (!current(identity) || !identity.token || sessionToken() !== identity.token)
    throw new Error('Sign in again to save marks.');
}

async function checked(response: Response) {
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `HTTP ${response.status}`);
  }
  const parsed = loadedSchema.safeParse(await response.json());
  if (!parsed.success)
    throw new Error('Invalid config/marks.json; marks are read-only until repaired');
  return parsed.data;
}

function write(revision: string | null, change: MarkAction) {
  return apiRequest('/marks', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision, change }),
  }).then(checked);
}

export const useMarksStore = create<MarksState>((set, get) => {
  let confirmed: Snapshot = { marks: emptyMarks(), revision: null };
  let hasSnapshot = false;
  // All entries and mark types share one revision with Compendium decisions.
  let pending: QueuedMarkEdit[] = [];
  let reloading: Promise<void> | undefined;
  let retrying = false;
  const interrupted = new Map<string, MarkSyncFailure>();

  function warnBeforeLeaving(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = '';
  }

  function updateLeaveWarning() {
    if (typeof window === 'undefined') return;
    if (interrupted.size) window.addEventListener('beforeunload', warnBeforeLeaving);
    else window.removeEventListener('beforeunload', warnBeforeLeaving);
  }

  function remember(owner: string, failure: MarkSyncFailure | null) {
    if (failure?.edits.length) interrupted.set(owner, failure);
    else interrupted.delete(owner);
    persistMarkEdits(owner, failure);
    updateLeaveWarning();
  }

  function rememberPending(owner: string) {
    remember(owner, {
      edits: pending,
      message: 'Some mark changes were still syncing. Retry to check which changes were saved.',
    });
  }

  function recover(owner: string | null) {
    const failure = owner ? (interrupted.get(owner) ?? recoverMarkEdits(owner)) : null;
    if (owner && failure) interrupted.set(owner, failure);
    updateLeaveWarning();
    return failure;
  }

  function project(update: Partial<MarksState> = {}) {
    const marks = pending.reduce(applyMarkEdit, confirmed.marks);
    const previous = get();
    set({
      marks,
      index: marks === previous.marks ? previous.index : indexMarks(marks),
      revision: confirmed.revision,
      ...update,
    });
  }

  async function drain() {
    if (!pending.length || get().saving || reloading) return;
    const identity = useAuthStore.getState();
    if (!identity.user) return;
    const owner = String(identity.user.id);
    const version = ++requestVersion;
    const active = () => version === requestVersion && current(identity);
    const retry = retrying ? pending[0] : undefined;
    set({ saving: true });
    try {
      if (!get().writable || retry) {
        checkSession(identity);
        const remote = await apiRequest('/marks').then(checked);
        if (!active()) return;
        confirmed = remote;
        project({ writable: true, ready: true, error: null });
      }
      while (pending.length) {
        checkSession(identity);
        const edit = pending[0];
        // A retry can follow a lost response to a committed write. Compare the intended content
        // with the fresh document before resending, so the original write is not repeated.
        if (edit !== retry || !markEditApplied(confirmed.marks, edit)) {
          const target = markTarget(confirmed.marks, edit.change);
          if (edit.onlyIfMissing && target !== undefined)
            throw new Error(
              'This entry already has a mark of this type. Its existing mark was kept.',
            );
          if (target !== edit.expected) {
            if (edit.change.action === 'remove-type')
              throw new Error(
                'The mark type or its entries changed. Discard this change and confirm removal again.',
              );
            // Undo must restore the note that the subsequently confirmed Resolve will remove.
            const { change } = edit;
            if (change.action === 'unmark') {
              const latest = confirmed.marks.entries[change.hash]?.find(
                (mark) => mark.type === change.type,
              );
              if (latest)
                pending = pending.map((item) =>
                  item.undoOf === edit.id && item.change.action === 'mark'
                    ? { ...item, change: { ...item.change, note: latest.note } }
                    : item,
                );
            }
            pending[0] = { ...edit, expected: target, needsReview: true };
            throw new Error(
              'These marks changed elsewhere. Review the latest marks before retrying.',
            );
          }
          const result = await write(confirmed.revision, edit.change);
          if (!active()) return;
          confirmed = result;
        }
        pending.shift();
        rememberPending(owner);
        project();
      }
    } catch (error) {
      if (!active()) return;
      const edits = pending;
      pending = [];
      const failure = { edits, message: errorMessage(error) };
      remember(owner, failure);
      project({ writable: false, syncFailure: failure });
    } finally {
      if (active()) {
        retrying = false;
        set({ saving: false });
      }
    }
  }

  useAuthStore.subscribe((identity, previous) => {
    if (identity.user === previous.user && identity.token === previous.token) return;
    if (reloading || get().saving) requestVersion++;
    const failure = get().syncFailure;
    if (previous.user && (pending.length || failure))
      remember(
        String(previous.user.id),
        failure ?? {
          edits: pending,
          message: 'The sign-in changed before all marks synced.',
        },
      );
    pending = [];
    reloading = undefined;
    retrying = false;
    confirmed = { marks: confirmed.marks, revision: null };
    const owner = identity.user && String(identity.user.id);
    project({ writable: false, saving: false, syncFailure: recover(owner) });
  });

  const initialUser = useAuthStore.getState().user;
  return {
    marks: emptyMarks(),
    index: new Map(),
    revision: null,
    ready: false,
    writable: false,
    saving: false,
    error: null,
    syncFailure: recover(initialUser && String(initialUser.id)),
    accept(marks, revision) {
      hasSnapshot = true;
      confirmed = { marks, revision: revision ?? null };
      project({
        ready: true,
        writable: revision !== undefined,
        error: null,
      });
    },
    load() {
      rawRequest ??= (async () => {
        try {
          const marks = await fetchOptionalJson(`${marksUrl}?at=${Date.now()}`, marksFileSchema, {
            cache: 'no-store',
          });
          if (!hasSnapshot) get().accept(marks ?? emptyMarks());
        } catch (error) {
          if (!hasSnapshot && !reloading)
            set({
              writable: false,
              error:
                error instanceof z.ZodError
                  ? 'Invalid config/marks.json; marks are read-only until repaired.'
                  : `Marks unavailable; read-only. ${errorMessage(error)} Reload the page to retry.`,
            });
        }
      })();
      return rawRequest;
    },
    reload() {
      if (get().saving || reloading) return reloading ?? Promise.resolve();
      const version = ++requestVersion;
      const identity = useAuthStore.getState();
      const active = () => version === requestVersion && current(identity);
      reloading = Promise.resolve().then(async () => {
        try {
          if (!active()) return;
          const value = await apiRequest('/marks').then(checked);
          if (active()) get().accept(value.marks, value.revision);
        } catch (error) {
          if (active())
            set({
              writable: false,
              ready: false,
              error: `Marks unavailable; read-only. ${errorMessage(error)}`,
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
        const value = await write(confirmed.revision, change);
        if (active()) get().accept(value.marks, value.revision);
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
      const edit = queueMarkEdit(change, Number(user.id), get().marks, options);
      pending.push(edit);
      rememberPending(String(user.id));
      project();
      void drain();
      return edit.id;
    },
    retry(reviewed) {
      const failure = get().syncFailure;
      const head = failure?.edits[0];
      if (
        !head ||
        (head.needsReview &&
          (reviewed !== head || markTarget(get().marks, head.change) !== head.expected))
      )
        return;
      pending = [...failure.edits];
      retrying = true;
      project({ syncFailure: null });
      void drain();
    },
    discard() {
      const user = useAuthStore.getState().user;
      if (user) remember(String(user.id), null);
      set({ syncFailure: null });
    },
  };
});
