import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { Permissions } from '@clarity/core';
import type { AiGrants } from '@clarity/core/aiAccess';
import { LoadingSkeleton, SkeletonBoundary, useSkeletonVisible } from '../../ui/Skeleton';
import { apiUrl } from '../../services/api';
import { errorMessage } from '../../services/http';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import {
  getPermissions,
  putPermissions,
  permissionsChangedMessage,
  type LoadedGrants,
  type LoadedPermissions,
} from '../../services/permissions';
import { useAuthStore } from '../../stores/auth';
import { setUnsavedWork } from '../../stores/leaveGuard';
import { MarkTypes } from '../marks/MarkTypes';
import { WorklistsManager } from '../queue/WorklistsMenu';
import { SnippetsSection } from '../snippets/SnippetsSection';
import { ManagementHeader, sectionOf } from './ManagementHeader';
import { aiGrants, changeCount } from './permissions';
import { TeamSection } from './TeamSection';
import { WorklistsSection } from './WorklistsSection';
import styles from './Admin.module.scss';

/** The permissions document as loaded and as edited: Team and Worklists share one Save. */
export interface PermissionsDraft {
  config: Permissions;
  original: Permissions;
  set(next: Permissions): void;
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
  const permitted = user?.role === 'maintainer';
  useEffect(() => {
    if (!permitted || !apiUrl) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void getPermissions(controller.signal)
      .then((value: LoadedPermissions) => {
        if (controller.signal.aborted) return;
        setConfig(value.permissions);
        setOriginal(value.permissions);
        setRevision(value.revision);
        setGrants(value.ai?.users);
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

  const changes =
    config && original
      ? changeCount(
          original,
          config,
          loadedGrants && aiGrants(original, loadedGrants.users),
          grants && aiGrants(config, grants),
        )
      : 0;
  // Leaving Management with unsaved permission edits asks first (owner 2026-11-30); its own
  // sections keep the draft. A tab close or reload gets the browser's prompt.
  useEffect(() => {
    if (!changes) return;
    setUnsavedWork({
      what: `${changes} unsaved permission ${changes === 1 ? 'change' : 'changes'}`,
      keeps: (pathname) => /^\/management(\/(team|marks|snippets|worklists))?\/?$/.test(pathname),
    });
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      setUnsavedWork(null);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [changes]);

  const loadingSkeleton = useSkeletonVisible(authLoading, 'Checking maintainer access...', true);
  if (authLoading || loadingSkeleton)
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
      <button
        type="button"
        className={styles.button}
        disabled={!changes || busy}
        onClick={() => {
          setConfig(original);
          setGrants(loadedGrants?.users);
          setError(null);
          setNotice('Unsaved permission changes discarded.');
        }}
      >
        Discard
      </button>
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
              onRetry={() => setReload((value) => value + 1)}
              retryLabel="Reload permissions"
            >
              {permissionsChangedMessage}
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
      {section === 'marks' && <MarkTypes />}
      {section === 'snippets' && <SnippetsSection />}
    </article>
  );
}
