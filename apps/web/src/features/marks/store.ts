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
  type QueuedMarkEdit,
} from './optimistic';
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
  syncFailure: { message: string; edits: readonly QueuedMarkEdit[] } | null;
  accept(marks: Marks, revision?: string | null): void;
  load(): Promise<void>;
  reload(): Promise<void>;
  save(change: MarkAction): Promise<void>;
  edit(change: MarkEdit, options?: { onlyIfMissing: boolean }): void;
  retry(): void;
  discard(): void;
}
let rawRequest: Promise<void> | undefined;
let requestVersion = 0;
type Snapshot = z.infer<typeof loadedSchema>;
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
  const interrupted = new Map<string, SyncFailure>();

  function keepPage(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = '';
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
            throw new Error(
              'This mark changed elsewhere. Discard this change and redo it on the latest marks.',
            );
          }
          const result = await write(confirmed.revision, edit.change);
          if (!active()) return;
          confirmed = result;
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
    if (identity.user === previous.user && identity.token === previous.token) return;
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
    confirmed = { marks: confirmed.marks, revision: null };
    const owner = identity.user && String(identity.user.id);
    const recovery = owner ? (interrupted.get(owner) ?? null) : null;
    if (owner) interrupted.delete(owner);
    project({ writable: false, saving: false, syncFailure: recovery });
  });

  return {
    marks: emptyMarks(),
    index: new Map(),
    revision: null,
    ready: false,
    writable: false,
    saving: false,
    error: null,
    syncFailure: null,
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
