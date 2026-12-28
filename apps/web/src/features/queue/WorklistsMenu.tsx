import { editorName, itemFor } from '../navigation/catalog';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Popover } from '../../ui/Popover';
import { useDataStore } from '../../stores/data';
import { useAuthStore } from '../../stores/auth';
import { errorMessage } from '../../services/httpError';
import { useCompendiumStore } from '../compendium/store';
import { useSharedDecisionSnapshot } from '../compendium/sharedDecisions';
import {
  loadWorklist,
  syncWorklists,
  useSavedWorklists,
  retryWorklist,
  type Save,
} from './worklists';
import {
  draftGroups,
  draftItems,
  draftUpdateItems,
  parityItems,
  savedItems,
  worklistAvailable,
  type DraftGroup,
} from './savedSources';
import { startQueue } from './start';
import { endStep } from '../navigation/steppingActivity';
import { useRejectedDrafts } from '../ai/rejectedDrafts';
import type { QueueItem } from './model';
import type {
  WorklistEntry,
  WorklistOperation,
  WorklistIndexEntry,
} from '../../../../../packages/core/src/worklists';
import styles from './WorklistsMenu.module.scss';
import { canSeeWorklist, signedInWithoutRole } from '../auth/permissions';
import type { TrialGroup } from './trialChanges';

/** `iconOnly`: the phone header, where the tooltip's name needs the room. */
export function WorklistsMenu({ iconOnly = false }: { iconOnly?: boolean }) {
  // The Worker keeps worklists for role holders only, so an export partner is not offered them.
  const refused = useAuthStore((state) => signedInWithoutRole(state.user));
  if (refused) return null;
  return (
    <Popover
      label="Worklists"
      trigger={iconOnly ? <WorklistsIcon /> : 'Worklists'}
      triggerLabel={iconOnly ? 'Worklists' : undefined}
      triggerTitle={iconOnly ? 'Worklists' : undefined}
      className={styles.trigger}
      width={400}
    >
      {(close) => <WorklistsManager close={close} />}
    </Popover>
  );
}
function WorklistsIcon() {
  return (
    <svg
      className={styles.icon}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 5h9M9 10h9M9 15h9M2 5l1.5 1.5L6 3.5M2 10l1.5 1.5L6 8.5M2 15l1.5 1.5L6 13.5" />
    </svg>
  );
}
export function AddToWorklist({
  items,
  className,
  label = 'Add to worklist',
}: {
  items: WorklistEntry[];
  className?: string;
  label?: ReactNode;
}) {
  const user = useAuthStore((state) => state.user);
  if (!user?.role || !items.length) return null;
  return (
    <Popover
      label="Add to worklist"
      trigger={label}
      className={className ?? styles.trigger}
      width={320}
    >
      {(close) => <WorklistPicker items={items} close={close} />}
    </Popover>
  );
}
export function WorklistPicker({
  items,
  close,
  onCancel,
}: {
  items: WorklistEntry[];
  close(): void;
  /** The finder's Cancel, kept on the picker's action row. */
  onCancel?(): void;
}) {
  const lists = useSavedWorklists((state) => state.lists);
  const index = useSavedWorklists((state) => state.index);
  const loaded = useSavedWorklists((state) => state.loaded);
  const add = useSavedWorklists((state) => state.add);
  const saving = useSavedWorklists((state) => state.saving);
  const [creating, setCreating] = useState(!lists.length);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const save = async (id: string | null) => {
    if (busy) return;
    setBusy(true);
    const attempt = ++request.current;
    try {
      if (await add(id, name, items)) {
        if (attempt === request.current) close();
      }
    } catch (error) {
      if (attempt === request.current)
        setError(error instanceof Error ? error.message : 'Could not add entries.');
    } finally {
      if (attempt === request.current) setBusy(false);
    }
  };
  return (
    <WorklistPickerView
      itemCount={items.length}
      lists={lists.map((list) => ({
        id: list.id,
        name: list.name,
        count: loaded.includes(list.id) ? list.items.length : (index[list.id]?.count ?? 0),
        saving: saving.some((save) => save.id === list.id),
      }))}
      creating={creating}
      name={name}
      error={error}
      busy={busy}
      onCancel={onCancel}
      onCreate={() => setCreating(true)}
      onName={setName}
      onSave={(id) => void save(id)}
      saveStatus={
        <WorklistSaveStatus show={(save) => save.op.type === 'add' || save.op.type === 'create'} />
      }
    />
  );
}

export function WorklistPickerView({
  itemCount,
  lists,
  creating,
  name,
  error,
  busy,
  onCancel,
  onCreate,
  onName,
  onSave,
  saveStatus,
}: {
  itemCount: number;
  lists: { id: string; name: string; count: number; saving: boolean }[];
  creating: boolean;
  name: string;
  error: string;
  busy: boolean;
  saveStatus?: ReactNode;
  onCancel?(): void;
  onCreate(): void;
  onName(name: string): void;
  onSave(id: string | null): void;
}) {
  return (
    <div className={styles.content}>
      <p>
        Add {itemCount} {itemCount === 1 ? 'entry' : 'entries'} to:
      </p>
      {lists.map((list) => (
        <button
          key={list.id}
          type="button"
          className={styles.choice}
          disabled={busy}
          onClick={() => onSave(list.id)}
        >
          <span>
            {list.name}
            {list.saving ? ' · Saving…' : ''}
          </span>
          <span>{list.count}</span>
        </button>
      ))}
      {!creating ? (
        <div className={styles.row}>
          <button type="button" onClick={() => onCreate()}>
            New worklist…
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      ) : (
        <form
          className={styles.row}
          onSubmit={(event) => {
            event.preventDefault();
            onSave(null);
          }}
        >
          <input
            autoFocus
            aria-label="New worklist name"
            placeholder="Worklist name"
            maxLength={80}
            value={name}
            onChange={(event) => onName(event.target.value)}
          />
          <button type="submit" disabled={busy || !name.trim()}>
            {busy ? 'Saving…' : 'Create'}
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
          )}
        </form>
      )}
      {saveStatus}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
export function WorklistsManager({ close = () => {} }: { close?(restoreFocus?: boolean): void }) {
  const data = useDataStore((state) => state.data);
  const user = useAuthStore((state) => state.user);
  const { lists, index, loaded, notice, saving, change } = useSavedWorklists();
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const [unopened, setUnopened] = useState<{ error: string; retry(): void } | null>(null);
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState('');
  const navigate = useNavigate();
  const location = useLocation();
  const openRequest = useRef(0);
  useEffect(
    () => () => {
      openRequest.current++;
    },
    [location.key],
  );
  const run = async (
    items: QueueItem[],
    source: 'custom' | 'drafts' | 'parity' | 'trial-changes',
    restore: { worklistId?: string; category?: string; updates?: true; login?: string } = {},
  ) => {
    const id = restore.worklistId;
    const attempt = ++openRequest.current;
    setUnopened(null);
    setError('');
    if (id && data) {
      try {
        items = savedItems((await loadWorklist(id)).items, useDataStore.getState().data ?? data);
      } catch (error) {
        if (attempt === openRequest.current)
          setUnopened({
            error: errorMessage(error),
            retry: () => void run(items, source, restore),
          });
        return;
      }
    }
    if (attempt !== openRequest.current || !data || !items.length) return;
    const first = items.find((item) => worklistAvailable(item.hash, data));
    if (!first) {
      setError('Every entry is unavailable. Remove unavailable entries or choose another list.');
      return;
    }
    const target = startQueue({
      source,
      scope: 'shown',
      items,
      first,
      origin: {
        path: `${location.pathname}${location.search}`,
        restore,
      },
      focus: true,
    });
    close(false);
    endStep();
    navigate(target.to, { state: target.state });
  };
  const update = (id: string, op: WorklistOperation) => {
    try {
      void change(id, op);
      setError('');
    } catch (error) {
      setError(errorMessage(error));
    }
  };
  return (
    <div className={styles.content}>
      {canSeeWorklist(user, 'parity') && (
        <ParityWorklist onOpen={(items) => void run(items, 'parity')} />
      )}
      {canSeeWorklist(user, 'drafts') && (
        <DraftWorklists
          onOpen={(group) =>
            void run(group.items, 'drafts', { category: group.id, updates: group.updates })
          }
        />
      )}
      {canSeeWorklist(user, 'trial-changes') && (
        <TrialChangeWorklists
          onOpen={(group) => void run(group.items, 'trial-changes', { login: group.login })}
        />
      )}
      {!user && <p>Sign in to create and sync saved worklists.</p>}
      {lists.map((list) => (
        <details
          key={list.id}
          className={styles.list}
          onToggle={(event) => {
            const open = event.currentTarget.open;
            setExpanded((old) => ({ ...old, [list.id]: open }));
          }}
        >
          <summary>
            {list.name} ·{' '}
            {loaded.includes(list.id) ? list.items.length : (index[list.id]?.count ?? 0)}
            {saving.some((save) => save.id === list.id) && ' · Saving…'}
          </summary>
          {renaming === list.id ? (
            <Rename
              name={list.name}
              onSave={(name) => update(list.id, { type: 'rename', name })}
              onClose={() => setRenaming(null)}
            />
          ) : (
            <div className={styles.row}>
              <button
                type="button"
                disabled={
                  !data || !(loaded.includes(list.id) ? list.items.length : index[list.id]?.count)
                }
                onClick={() =>
                  void run(savedItems(list.items, data!), 'custom', { worklistId: list.id })
                }
              >
                Open
              </button>
              <button
                type="button"
                disabled={!loaded.includes(list.id)}
                onClick={() => setRenaming(list.id)}
              >
                Rename
              </button>
              <Delete onDelete={() => update(list.id, { type: 'delete' })} />
            </div>
          )}
          {expanded[list.id] && !loaded.includes(list.id) && (
            <WorklistLoader id={list.id} meta={index[list.id]} />
          )}
          <ol className={styles.items}>
            {expanded[list.id] &&
              list.items.map((item) => (
                <li key={item.hash}>
                  <span>
                    {item.name ||
                      (data && itemFor(item.hash, data)
                        ? editorName(itemFor(item.hash, data)!)
                        : item.hash)}
                    {data && !worklistAvailable(item.hash, data) ? ' · Unavailable' : ''}
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove ${item.name || (data && itemFor(item.hash, data) ? editorName(itemFor(item.hash, data)!) : item.hash)}`}
                    onClick={() => update(list.id, { type: 'remove', hashes: [item.hash] })}
                  >
                    Remove
                  </button>
                </li>
              ))}
          </ol>
        </details>
      ))}
      {user &&
        (!creating ? (
          <button type="button" onClick={() => setCreating(true)}>
            New worklist…
          </button>
        ) : (
          <form
            className={styles.row}
            onSubmit={(event) => {
              event.preventDefault();
              try {
                useSavedWorklists.getState().add(null, name, []);
                setName('');
                setCreating(false);
              } catch (error) {
                setError(errorMessage(error));
              }
            }}
          >
            <input
              autoFocus
              aria-label="New worklist name"
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <button type="submit" disabled={!name.trim()}>
              Create
            </button>
            <button type="button" onClick={() => setCreating(false)}>
              Cancel
            </button>
          </form>
        ))}
      {user && (
        <div className={styles.row}>
          <p role="status">
            {notice || (saving.length ? 'Saving…' : 'Saved worklists sync to your account.')}
          </p>
          <button type="button" onClick={() => void syncWorklists()}>
            Sync
          </button>
        </div>
      )}
      <WorklistSaveStatus />
      {unopened && <LoadFailure error={unopened.error} onRetry={unopened.retry} />}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
/**
 * The built-in Compendium parity worklist, derived from saved links and the loaded sheet. Not for
 * translators: they never load the live sheet.
 */
function ParityWorklist({ onOpen }: { onOpen(items: QueueItem[]): void }) {
  const data = useDataStore((state) => state.data);
  const shared = useSharedDecisionSnapshot();
  const loads = useAuthStore((state) => !state.loading && state.user?.role !== 'translator');
  const source = useCompendiumStore((state) => state.data);
  const error = useCompendiumStore((state) => state.error);
  const load = useCompendiumStore((state) => state.load);
  useEffect(() => {
    if (loads) void load();
  }, [loads, load]);
  const items = useMemo(
    () => (data && source ? parityItems(data, source, shared) : null),
    [data, source, shared],
  );
  if (!loads) return null;
  return <ParityWorklistView items={items} failed={!!error} onOpen={onOpen} />;
}

export function ParityWorklistView({
  items,
  failed = false,
  onOpen,
}: {
  items: QueueItem[] | null;
  failed?: boolean;
  onOpen(items: QueueItem[]): void;
}) {
  return (
    <>
      <button
        type="button"
        className={styles.choice}
        disabled={!items?.length}
        onClick={() => onOpen(items!)}
      >
        <span>Compendium parity</span>
        <span>{items ? items.length : failed ? 'Unavailable' : 'Loading…'}</span>
      </button>
      <p>
        Linked Compendium text or styling changed since the last English save or review. Save
        English or mark the source as reviewed to finish an entry.
      </p>
    </>
  );
}

/**
 * The built-in Drafts worklists: one per finder category with bulk drafts that still need saved
 * English, in finder order, then one per category with draft updates for text that is saved.
 * Derived from the draft index, saved data (a save recounts them), and rejected updates.
 */
export function DraftWorklists({
  onOpen,
  disabled = false,
}: {
  onOpen(group: DraftGroup): void;
  disabled?: boolean;
}) {
  const data = useDataStore((state) => state.data);
  const rejected = useRejectedDrafts();
  const [drafts, setDrafts] = useState<DraftGroup[] | null>(null);
  useEffect(() => {
    if (!data) return;
    let live = true;
    void Promise.all([draftItems(data, rejected), draftUpdateItems(data, rejected)]).then(
      ([first, updates]) => {
        if (!live) return;
        setDrafts([
          ...draftGroups(first, data),
          ...draftGroups(updates, data).map((group) => ({ ...group, updates: true as const })),
        ]);
      },
    );
    return () => {
      live = false;
    };
  }, [data, rejected]);
  return <DraftWorklistsView drafts={drafts} onOpen={onOpen} disabled={disabled} />;
}

export function DraftWorklistsView({
  drafts,
  onOpen,
  disabled = false,
}: {
  drafts: DraftGroup[] | null;
  onOpen(group: DraftGroup): void;
  disabled?: boolean;
}) {
  return (
    <>
      {!drafts?.length ? (
        <button type="button" className={styles.choice} disabled>
          <span>Drafts</span>
          <span>{drafts === null ? 'Loading…' : 0}</span>
        </button>
      ) : (
        drafts.map((group) => (
          <button
            key={`${group.updates ? 'updates' : 'first'}:${group.id}`}
            type="button"
            className={styles.choice}
            disabled={disabled}
            onClick={() => onOpen(group)}
          >
            <span>
              {group.updates ? 'Draft updates' : 'Drafts'} · {group.label}
            </span>
            <span>{group.items.length}</span>
          </button>
        ))
      )}
      <p>Bulk drafts without saved English text, by category. Save English to finish an entry.</p>
      {drafts?.some((group) => group.updates) && (
        <p>
          Draft updates change text that is already saved. Keep or reject each change; saving, or
          rejecting them all, finishes an entry.
        </p>
      )}
    </>
  );
}
/** The Drafts worklists with the menu's own layout, for a host outside the Worklists menu. */
export function DraftWorklistsPanel({
  onOpen,
  onCancel,
  disabled,
  children,
}: {
  onOpen(group: DraftGroup): void;
  onCancel(): void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={styles.content}>
      <DraftWorklists onOpen={onOpen} disabled={disabled} />
      <div className={styles.row}>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        {children}
      </div>
    </div>
  );
}
/** Each open list reloads when a refresh invalidates its saved row. */
function WorklistLoader({ id, meta }: { id: string; meta?: WorklistIndexEntry }) {
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setError('');
    void loadWorklist(id).catch((error) => {
      if (live) setError(errorMessage(error));
    });
    return () => {
      live = false;
    };
  }, [id, meta, attempt]);
  if (error) return <LoadFailure error={error} onRetry={() => setAttempt((old) => old + 1)} />;
  return <p role="status">Loading entries…</p>;
}
function LoadFailure({ error, onRetry }: { error: string; onRetry(): void }) {
  return (
    <p role="alert" className={styles.failure}>
      <span>{error}</span>
      <button type="button" onClick={onRetry}>
        Retry
      </button>
    </p>
  );
}
/** Replaces the list's action row while open, so the name field gets the whole width. */
function Rename({
  name,
  onSave,
  onClose,
}: {
  name: string;
  onSave(name: string): void;
  onClose(): void;
}) {
  const [text, setText] = useState(name);
  return (
    <form
      className={styles.edit}
      onSubmit={(event) => {
        event.preventDefault();
        onSave(text.trim());
        onClose();
      }}
    >
      <input
        autoFocus
        aria-label="Rename worklist"
        maxLength={80}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" disabled={!text.trim()}>
        Save
      </button>
      <button type="button" onClick={onClose}>
        Cancel
      </button>
    </form>
  );
}
function Delete({ onDelete }: { onDelete(): void }) {
  const [confirm, setConfirm] = useState(false);
  return confirm ? (
    <span className={styles.row}>
      <span>Delete list?</span>
      <button type="button" onClick={onDelete}>
        Delete
      </button>
      <button type="button" onClick={() => setConfirm(false)}>
        Cancel
      </button>
    </span>
  ) : (
    <button type="button" onClick={() => setConfirm(true)}>
      Delete…
    </button>
  );
}

/** A running queue can outlive the cached entries after a cross-device index refresh. */
export function RemoveFromWorklist({
  id,
  hash,
  className,
  label = 'Remove',
  onRemoved,
}: {
  id: string;
  hash: number;
  className?: string;
  label?: string;
  onRemoved?(): void;
}) {
  const list = useSavedWorklists((state) => state.lists.find((list) => list.id === id));
  const loaded = useSavedWorklists((state) => state.loaded.includes(id));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!list || (loaded && !list.items.some((item) => item.hash === hash))) return null;
  async function remove() {
    setBusy(true);
    setError('');
    try {
      const scope = useSavedWorklists.getState().scope;
      const saved = await useSavedWorklists
        .getState()
        .change(id, { type: 'remove', hashes: [hash] });
      if (saved && useSavedWorklists.getState().scope === scope) onRemoved?.();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not remove this entry.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className={className ?? styles.trigger}
        disabled={busy}
        onClick={() => void remove()}
      >
        {busy ? 'Saving…' : label}
      </button>
      <WorklistSaveStatus
        show={(save) =>
          save.id === id && save.op.type === 'remove' && save.op.hashes.includes(hash)
        }
      />
      {error && (
        <p role="alert" className={styles.failure}>
          {error}
        </p>
      )}
    </>
  );
}

function failure(save: Save): string {
  const { op, name } = save;
  const count = (hashes: number[]) =>
    hashes.length === 1 ? '1 entry' : `${hashes.length} entries`;
  switch (op.type) {
    case 'create':
      return `Couldn't create ${name}.`;
    case 'add':
      return `Couldn't add ${count(op.hashes)} to ${name}.`;
    case 'remove':
      return `Couldn't remove ${count(op.hashes)} from ${name}.`;
    case 'rename':
      return `Couldn't rename ${name} to ${op.name}.`;
    case 'delete':
      return `Couldn't delete ${name}.`;
    default:
      return `Couldn't save ${name}.`;
  }
}
/** Failed operations live only in this tab, and run again only on this button. Each place shows
 * the saves it started (Management shows all of them). */
function WorklistSaveStatus({ show = () => true }: { show?(save: Save): boolean }) {
  const failed = useSavedWorklists((state) => state.failed);
  const saving = useSavedWorklists((state) => state.saving);
  const lists = useSavedWorklists((state) => state.lists);
  return (
    <>
      {saving
        .filter((save) => show(save) && !lists.some((row) => row.id === save.id))
        .map((save, index) => (
          <p role="status" className={styles.saving} key={index}>
            {save.name}: Saving…
          </p>
        ))}
      {failed.filter(show).map((save, index) => (
        <p role="alert" className={styles.failure} key={index}>
          <span>{failure(save)}</span>
          <button type="button" onClick={() => void retryWorklist(save)}>
            Retry
          </button>
        </p>
      ))}
    </>
  );
}

/**
 * The built-in "Trial editor changes" worklists (editors and maintainers): one per trial editor
 * with saved, unpublished changes, from Review's pending list (loaded with Review's code).
 */
function TrialChangeWorklists({ onOpen }: { onOpen(group: TrialGroup): void }) {
  const data = useDataStore((state) => state.data);
  const [groups, setGroups] = useState<TrialGroup[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!data) return;
    let live = true;
    setFailed(false);
    void import('./trialChanges')
      .then(({ trialChangeGroups }) => trialChangeGroups(data))
      .then(
        (found) => live && setGroups(found),
        () => live && setFailed(true),
      );
    return () => {
      live = false;
    };
  }, [data]);
  return <TrialChangeWorklistsView groups={groups} failed={failed} onOpen={onOpen} />;
}

export function TrialChangeWorklistsView({
  groups,
  failed = false,
  onOpen,
}: {
  groups: TrialGroup[] | null;
  failed?: boolean;
  onOpen(group: TrialGroup): void;
}) {
  const shown = groups?.filter((group) => group.items.length) ?? [];
  return (
    <>
      {!shown.length ? (
        <button type="button" className={styles.choice} disabled>
          <span>Trial editor changes</span>
          <span>{groups ? 0 : failed ? 'Unavailable' : 'Loading…'}</span>
        </button>
      ) : (
        shown.map((group) => (
          <button
            key={group.id}
            type="button"
            className={styles.choice}
            onClick={() => onOpen(group)}
          >
            <span>Trial editor changes · {group.login}</span>
            <span>{group.items.length}</span>
          </button>
        ))
      )}
      <p>Saved, unpublished changes by each trial editor. Publishing a change finishes it.</p>
    </>
  );
}
