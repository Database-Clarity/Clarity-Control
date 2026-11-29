import { WorklistsManager } from '../queue/WorklistsMenu';
import { SkeletonBoundary } from '../../ui/Skeleton';
import { LoadingSkeleton, useSkeletonVisible } from '../../ui/Skeleton';
import { languageLabel } from '../../languageLabels';
import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { languages, type Permissions } from '@clarity/core';
import { apiUrl } from '../../services/api';
import { errorMessage } from '../../services/http';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import {
  getPermissions,
  putPermissions,
  resolveGitHubLogin,
  permissionsChangedMessage,
  type LoadedPermissions,
} from '../../services/permissions';
import { useAuthStore } from '../../stores/auth';
import { changeAccess, maintainerCount, roles, translatorAccess, type Access } from './permissions';
import styles from './Admin.module.scss';
import { MarkTypes } from '../marks/MarkTypes';
import { TeamSnippets } from '../snippets/TeamSnippets';

export function AdminPage() {
  const { user, loading: authLoading } = useAuthStore();
  const [config, setConfig] = useState<Permissions | null>(null);
  const [original, setOriginal] = useState<Permissions | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [login, setLogin] = useState('');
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

  const loadingSkeleton = useSkeletonVisible(authLoading, 'Checking maintainer access...', true);
  if (authLoading || loadingSkeleton)
    return (
      <LoadingSkeleton
        label="Checking maintainer access..."
        shape="page"
        visible={loadingSkeleton}
      />
    );
  if (!permitted)
    return (
      <article className={styles.page}>
        <Heading />
        <InlineAlert>Maintainer access is required to manage permissions.</InlineAlert>
      </article>
    );
  if (!apiUrl)
    return (
      <article className={styles.page}>
        <Heading />
        <InlineAlert>The API is not configured. Permissions cannot be edited.</InlineAlert>
      </article>
    );

  function update(id: string, access: Access | undefined) {
    if (!config) return;
    try {
      setConfig(changeAccess(config, id, access));
      setError(null);
      setNotice(null);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }
  async function add(event: FormEvent) {
    event.preventDefault();
    if (!config) return;
    setBusy(true);
    setError(null);
    try {
      const account = await resolveGitHubLogin(login);
      if (config.users[String(account.id)])
        throw new Error(`${account.login} already has access. Edit their existing row.`);
      setConfig(changeAccess(config, String(account.id), { login: account.login, role: 'trial' }));
      setLogin('');
      setNotice('Account resolved. Choose its role and languages, then save permissions.');
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function savePermissions() {
    if (!config || !revision) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await putPermissions(config, revision);
      setConfig(saved.permissions);
      setOriginal(saved.permissions);
      setRevision(saved.revision);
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
  const dirty = JSON.stringify(config) !== JSON.stringify(original);
  return (
    <article className={styles.page}>
      <Heading gallery />
      <details>
        <summary>My worklists</summary>
        <WorklistsManager />
      </details>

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
      {notice && <p role="status">{notice}</p>}
      <SkeletonBoundary
        pending={loading}
        error={!!error}
        label="Loading current permissions..."
        shape="permissions"
        rowHeights={
          config
            ? Object.values(config.users)
                .sort((a, b) => a.login.localeCompare(b.login))
                .map((user) => (user.role === 'maintainer' ? '3.5rem' : '9rem'))
            : undefined
        }
        count={config ? Object.keys(config.users).length : 3}
      >
        {config && (
          <fieldset className={styles.fieldset} disabled={busy || loading}>
            <legend className="sr-only">Users and access</legend>
            <div className={styles.tableWrapper}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">GitHub account</th>
                    <th scope="col">Role</th>
                    <th scope="col">Languages</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(config.users)
                    .sort((a, b) => a[1].login.localeCompare(b[1].login))
                    .map(([id, access]) => {
                      const last = access.role === 'maintainer' && maintainerCount(config) === 1;
                      return (
                        <tr key={id}>
                          <th scope="row">
                            <a
                              href={`https://github.com/${encodeURIComponent(access.login)}`}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {access.login}
                            </a>
                            <small>ID {id}</small>
                          </th>
                          <td>
                            <select
                              className={styles.field}
                              aria-label={`Role for ${access.login}`}
                              value={access.role}
                              onChange={(event) => {
                                const role = roles.find((value) => value === event.target.value);
                                if (role)
                                  update(id, {
                                    login: access.login,
                                    role,
                                    ...(role === 'translator' ? { languages: [] } : {}),
                                  });
                              }}
                            >
                              {roles.map((role) => (
                                <option
                                  key={role}
                                  value={role}
                                  disabled={last && role !== 'maintainer'}
                                >
                                  {role}
                                </option>
                              ))}
                            </select>
                            {last && <small>Last maintainer</small>}
                          </td>
                          <td>
                            {access.role !== 'maintainer' ? (
                              <div className={styles.languages}>
                                {languages.map((lang) => (
                                  <label key={lang}>
                                    <input
                                      type="checkbox"
                                      aria-label={`${access.login}: ${languageLabel(lang)}`}
                                      checked={
                                        (lang === 'en' && access.role !== 'translator') ||
                                        (access.languages?.includes(lang) ?? false)
                                      }
                                      disabled={lang === 'en' && access.role !== 'translator'}
                                      onChange={(event) => {
                                        const assigned = access.languages ?? [];
                                        const next = event.target.checked
                                          ? [...assigned, lang]
                                          : assigned.filter((value) => value !== lang);
                                        update(
                                          id,
                                          access.role === 'translator'
                                            ? translatorAccess(access, next)
                                            : { ...access, languages: next },
                                        );
                                      }}
                                    />{' '}
                                    {languageLabel(lang)}
                                  </label>
                                ))}
                                {access.role === 'translator' && !access.languages?.length && (
                                  <small>No translation languages assigned</small>
                                )}
                              </div>
                            ) : (
                              'All languages'
                            )}
                            {access.role === 'translator' &&
                              access.languages?.some((lang) => lang !== 'en') && (
                                <div
                                  className={styles.manages}
                                  role="group"
                                  aria-label={`${access.login}: manages`}
                                >
                                  <span>Manages</span>
                                  <div className={styles.languages}>
                                    {access.languages
                                      .filter((lang) => lang !== 'en')
                                      .map((lang) => (
                                        <label key={lang}>
                                          <input
                                            type="checkbox"
                                            aria-label={`${access.login} manages ${languageLabel(lang)}`}
                                            checked={access.manages?.includes(lang) ?? false}
                                            onChange={(event) =>
                                              update(
                                                id,
                                                translatorAccess(
                                                  access,
                                                  access.languages ?? [],
                                                  event.target.checked
                                                    ? [...(access.manages ?? []), lang]
                                                    : (access.manages?.filter(
                                                        (value) => value !== lang,
                                                      ) ?? []),
                                                ),
                                              )
                                            }
                                          />{' '}
                                          {languageLabel(lang)}
                                        </label>
                                      ))}
                                  </div>
                                </div>
                              )}
                          </td>
                          <td className={styles.rowActions}>
                            <button
                              type="button"
                              className={styles.remove}
                              disabled={last}
                              aria-label={`Remove ${access.login}`}
                              onClick={() => update(id, undefined)}
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
            <div className={styles.footer}>
              <form className={styles.add} onSubmit={(event) => void add(event)}>
                <input
                  className={styles.field}
                  required
                  autoComplete="off"
                  aria-label="GitHub login"
                  placeholder="GitHub login"
                  value={login}
                  onChange={(event) => setLogin(event.target.value)}
                />
                <button type="submit" className={styles.button}>
                  Add account
                </button>
              </form>
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.quiet}
                  disabled={!dirty}
                  onClick={() => {
                    setConfig(original);
                    setError(null);
                    setNotice('Unsaved permission changes discarded.');
                  }}
                >
                  Discard changes
                </button>
                <button
                  type="button"
                  className={styles.primary}
                  disabled={!dirty || stale}
                  onClick={() => void savePermissions()}
                >
                  {busy ? 'Working...' : 'Save permissions'}
                </button>
              </div>
            </div>
          </fieldset>
        )}
      </SkeletonBoundary>
      <MarkTypes />
      <section className={styles.snippets} aria-label="Team snippets">
        <h2>Team snippets</h2>
        <p>
          Shared with everyone who edits; Ctrl+Space and the menu while typing list them marked
          Team.
        </p>
        <TeamSnippets />
      </section>
    </article>
  );
}

/** The page's one heading line: the dense title and what the page does, as on Translations. */
function Heading({ gallery = false }: { gallery?: boolean }) {
  return (
    <header className={styles.head}>
      <h1>Management</h1>
      <p>Manage editor access by GitHub account. Changes apply only after saving.</p>
      {/* Maintainers only (this page's gate): every shared element in all its states. */}
      {gallery && <Link to="/management/ui">UI gallery</Link>}
    </header>
  );
}
