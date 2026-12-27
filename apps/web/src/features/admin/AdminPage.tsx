import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { Permissions } from '@clarity/core';
import type { AiGrants } from '@clarity/core/aiAccess';
import { LoadingSkeleton, SkeletonBoundary, useSkeletonVisible } from '../../ui/Skeleton';
import { apiUrl } from '../../services/api';
import { errorMessage } from '../../services/http';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import { Popover } from '../../ui/Popover';
import { scaledPx } from '../../ui/scale';
import {
  getPermissions,
  putPermissions,
  permissionsChangedMessage,
  type LoadedGrants,
  type LoadedPermissions,
} from '../../services/permissions';
import { useAuthStore } from '../../stores/auth';
import { setUnsavedWork, type UnsavedWork } from '../../stores/leaveGuard';
import { MarkTypes } from '../marks/MarkTypes';
import { WorklistsManager } from '../queue/WorklistsMenu';
import { SnippetsSection } from '../snippets/SnippetsSection';
import { ManagementHeader, sectionOf } from './ManagementHeader';
import {
  aiGrants,
  changeAccess,
  changeCount,
  keepEdits,
  type Access,
  type Edited,
} from './permissions';
import { TeamSection } from './TeamSection';
import { WorklistsSection } from './WorklistsSection';
import styles from './Admin.module.scss';

/** The permissions document as loaded and as edited: Team and Worklists share one Save. */
export interface PermissionsDraft {
  config: Permissions;
  original: Permissions;
  set(next: Permissions): void;
  /** Adds a person looked up on GitHub; during a save or a reload it waits for the end of it. */
  add(id: string, access: Access): void;
  /** A GitHub lookup starts or has ended: the person is an unsaved change all the while. */
  lookup(running: boolean): void;
  /** AI grants as loaded and as edited; undefined when the Worker does not send them yet. */
  grants?: AiGrants;
  originalGrants?: AiGrants;
  setGrant(id: string, granted: boolean): void;
  busy: boolean;
}

export function AdminPage() {
  const { user, loading: authLoading } = useAuthStore();
  const section = sectionOf(useParams().section);
  const [config, setConfig] = useState<Permissions | null>(null);
  const [original, setOriginal] = useState<Permissions | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [grants, setGrants] = useState<AiGrants | undefined>();
  const [loadedGrants, setLoadedGrants] = useState<LoadedGrants | undefined>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  /** An open Marks or Snippets form's unsaved edits, in words; null when there are none. */
  const [formWork, setFormWork] = useState<string | null>(null);
  /** The edits a reload after a save conflict puts back where nobody else changed the same. */
  const kept = useRef<{ base: Edited; mine: Edited } | null>(null);
  /** People whose GitHub lookup has ended, not in `config` yet. */
  const [added, setAdded] = useState<{ id: string; access: Access }[]>([]);
  const [lookups, setLookups] = useState(0);
  const permitted = user?.role === 'maintainer';
  useEffect(() => {
    if (!permitted || !apiUrl) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void getPermissions(controller.signal)
      .then((value: LoadedPermissions) => {
        if (controller.signal.aborted) return;
        const theirs: Edited = { permissions: value.permissions, grants: value.ai?.users };
        const { edited, dropped } = kept.current
          ? keepEdits(kept.current.base, kept.current.mine, theirs)
          : { edited: theirs, dropped: [] };
        kept.current = null;
        setConfig(edited.permissions);
        setOriginal(value.permissions);
        setRevision(value.revision);
        setGrants(edited.grants);
        if (dropped.length)
          setError(
            `Someone else also changed ${new Intl.ListFormat('en').format(dropped)}. Your changes there were dropped.`,
          );
        setLoadedGrants(value.ai);
        setStale(false);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [permitted, user?.id, reload]);

  // Always onto the newest draft: a save or another edit may have come during the lookup.
  useEffect(() => {
    if (!added.length || !config || busy || loading) return;
    setAdded([]);
    let next = config;
    for (const { id, access } of added)
      if (next.users[id])
        setError(`${access.login} is already on the team. Edit their row instead.`);
      else next = changeAccess(next, id, access);
    setConfig(next);
  }, [added, config, busy, loading]);

  const changes =
    config && original
      ? changeCount(
          original,
          config,
          loadedGrants && aiGrants(original, loadedGrants.users),
          grants && aiGrants(config, grants),
        )
      : 0;
  // With the people still being looked up, or waiting for the end of a save.
  const unsaved = changes + lookups + added.length;
  // Leaving Management with unsaved permission edits asks first (owner 2026-11-30); its own
  // sections keep that draft, but an open Marks or Snippets form only stays in its section. A tab
  // close or reload gets the browser's prompt.
  useEffect(() => {
    const permissionWork = unsaved
      ? `${unsaved} unsaved permission ${unsaved === 1 ? 'change' : 'changes'}`
      : null;
    // Signed out, the page shows none of it.
    if (!permitted || (!permissionWork && !formWork)) return;
    const work: UnsavedWork = {
      what: '',
      keeps: (pathname) => {
        const inside = /^\/management(?:\/(team|marks|snippets|worklists))?\/?$/.exec(pathname);
        // The prompt names only what this way out would lose.
        work.what = [!inside && permissionWork, formWork].filter(Boolean).join(' and ');
        return !!inside && (!formWork || sectionOf(inside[1]) === section);
      },
    };
    setUnsavedWork(work);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      setUnsavedWork(null);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [permitted, unsaved, formWork, section]);

  // Reading the same sign-in again keeps the page, with whatever is being typed in it.
  const checking = authLoading && !user;
  const loadingSkeleton = useSkeletonVisible(checking, 'Checking maintainer access...', true);
  if (checking || loadingSkeleton)
    return (
      <LoadingSkeleton
        label="Checking maintainer access..."
        shape="page"
        visible={loadingSkeleton}
      />
    );
  if (!permitted || !apiUrl)
    return (
      <article className={styles.page}>
        <ManagementHeader section={section} />
        <InlineAlert>
          {!permitted
            ? 'Maintainer access is required to manage permissions.'
            : 'The API is not configured. Permissions cannot be edited.'}
        </InlineAlert>
      </article>
    );

  async function savePermissions() {
    if (!config || !revision) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await putPermissions(
        config,
        revision,
        loadedGrants &&
          grants && { revision: loadedGrants.revision, users: aiGrants(config, grants) },
      );
      setConfig(saved.permissions);
      setOriginal(saved.permissions);
      setRevision(saved.revision);
      setGrants(saved.ai?.users);
      setLoadedGrants(saved.ai);
      setStale(false);
      setNotice('Permissions saved.');
      await useAuthStore.getState().load();
    } catch (cause) {
      const message = errorMessage(cause);
      if (message === permissionsChangedMessage) setStale(true);
      else setError(message);
    } finally {
      setBusy(false);
    }
  }

  // Always present (disabled when clean), so the list never moves at the first change.
  const saveGroup = (
    <div className={styles.saveGroup}>
      <span role="status" data-dirty={changes ? '' : undefined}>
        {notice && !changes
          ? notice
          : changes
            ? `${changes} unsaved ${changes === 1 ? 'change' : 'changes'}`
            : 'No unsaved changes'}
      </span>
      {!changes || busy ? (
        <button type="button" className={styles.button} disabled>
          Discard
        </button>
      ) : (
        // Asks in place, on two lines, like a tooltip's Discard (owner 2026-11-20).
        <Popover
          label="Discard permission changes"
          trigger="Discard"
          className={styles.button}
          contain
          width={scaledPx(320)}
        >
          {(close) => (
            <div className={styles.discardAsk}>
              <span>
                Discard {changes} permission {changes === 1 ? 'change' : 'changes'}?
              </span>
              <div className={styles.editorActions}>
                <button
                  type="button"
                  className={styles.remove}
                  onClick={() => {
                    close(false);
                    setConfig(original);
                    setGrants(loadedGrants?.users);
                    setError(null);
                    setNotice('Unsaved permission changes discarded.');
                  }}
                >
                  Discard changes
                </button>
                <button
                  type="button"
                  className={styles.button}
                  data-autofocus
                  onClick={() => close()}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </Popover>
      )}
      <button
        type="button"
        className={styles.primary}
        disabled={!changes || stale || busy}
        onClick={() => void savePermissions()}
      >
        {busy ? 'Saving…' : 'Save permissions'}
      </button>
    </div>
  );
  const draft: PermissionsDraft | null =
    config && original
      ? {
          config,
          original,
          busy: busy || loading,
          set: (next) => {
            setConfig(next);
            setError(null);
            setNotice(null);
          },
          add: (id, access) => setAdded((people) => [...people, { id, access }]),
          lookup: (running) => setLookups((count) => count + (running ? 1 : -1)),
          grants,
          originalGrants: loadedGrants?.users,
          setGrant: (id, granted) => {
            setGrants((value) => {
              if (!value) return value;
              const next = { ...value };
              if (granted) next[id] = 'own-key';
              else delete next[id];
              return next;
            });
            setError(null);
            setNotice(null);
          },
        }
      : null;
  const permissions = section === 'team' || section === 'worklists';

  return (
    <article className={styles.page} data-section={section}>
      <ManagementHeader section={section} />
      {permissions && (
        <>
          {error && (
            <InlineAlert onRetry={config ? undefined : () => setReload((value) => value + 1)}>
              {plainError(error)}
            </InlineAlert>
          )}
          {stale && (
            <InlineAlert
              onRetry={() => {
                if (config && original)
                  kept.current = {
                    base: { permissions: original, grants: loadedGrants?.users },
                    mine: { permissions: config, grants },
                  };
                setReload((value) => value + 1);
              }}
              retryLabel="Reload permissions"
            >
              Another maintainer saved permissions first. Reload permissions to get theirs: your
              edits stay, except where they changed the same person or worklist.
            </InlineAlert>
          )}
          <SkeletonBoundary
            pending={loading}
            error={!!error && !config}
            label="Loading current permissions..."
            shape="permissions"
            rowHeights={config ? Object.keys(config.users).map(() => '2rem') : undefined}
            count={config ? Object.keys(config.users).length : 3}
          >
            {draft &&
              (section === 'team' ? (
                <TeamSection
                  draft={draft}
                  saveGroup={saveGroup}
                  onError={(message) => setError(message)}
                />
              ) : (
                <WorklistsSection draft={draft} saveGroup={saveGroup} />
              ))}
          </SkeletonBoundary>
        </>
      )}
      {section === 'worklists' && (
        <section className={styles.mine} aria-label="My worklists">
          <h2>My worklists</h2>
          <WorklistsManager />
        </section>
      )}
      {section === 'marks' && <MarkTypes onUnsaved={setFormWork} />}
      {section === 'snippets' && <SnippetsSection onUnsaved={setFormWork} />}
    </article>
  );
}
