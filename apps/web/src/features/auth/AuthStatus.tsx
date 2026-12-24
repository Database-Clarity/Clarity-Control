import { languageLabel } from '../../languageLabels';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { apiUrl, loginUrl, rememberSignIn, subscribeSession } from '../../services/api';
import { rememberReturnPath } from '../../services/returnPath';
import { useAuthStore } from '../../stores/auth';
import { askBeforeSignOut } from '../../stores/leaveGuard';

/**
 * Loads the login status once (right after a sign-in, the callback already did) and follows session changes from other tabs. Mounted once by the
 * shell (the identity button), never by the menu that shows the result.
 */
export function useAuthSession() {
  const load = useAuthStore((state) => state.load);
  const start = useAuthStore((state) => state.start);
  useEffect(() => {
    void start();
    return subscribeSession(() => {
      void load();
    });
  }, [load, start]);
}

/** What the identity button shows: short, one line, never wider than a name. */
export function identitySummary(
  state: {
    user: { login: string; role: string | null } | null;
    loading: boolean;
    error: string | null;
  },
  feedback = false,
): { label: string; detail: string; tone: 'ok' | 'wait' | 'error' | 'out' } {
  if (!apiUrl) return { label: 'Read-only', detail: 'Read-only: no login service', tone: 'out' };
  if (state.loading) return { label: 'Checking…', detail: 'Checking login', tone: 'wait' };
  if (state.error) return { label: 'Login problem', detail: 'Login unavailable', tone: 'error' };
  if (state.user)
    return {
      label: state.user.login,
      detail: `Signed in as ${state.user.login}, ${state.user.role ?? 'no editing role'}`,
      tone: 'ok',
    };
  return {
    label: 'Sign in',
    detail: feedback ? 'Signed out' : 'Signed out, read-only',
    tone: 'out',
  };
}

/**
 * The identity states as menu content: who is signed in (role, languages, read-only reasons),
 * then sign-out; signed out, the GitHub sign-in as the
 * primary row with its "keep me signed in" choice; a login problem with its retry. Rows are the
 * menu's buttons and links; the revision line is the menu's own.
 */
export function IdentityStatus({
  onAction,
  picture,
  accountRows,
  feedback = false,
}: {
  onAction?: () => void;
  /** The signed-in account's picture, beside its name and role. */
  picture?: ReactNode;
  /** Rows for the signed-in account, between who and Sign out (My reports). */
  accountRows?: ReactNode;
  feedback?: boolean;
}) {
  const { user, loading, error, load, logout } = useAuthStore();
  const location = useLocation();
  const [remember, setRemember] = useState(false);
  const signInUrl = useMemo(() => {
    if (!apiUrl || user || loading || error) return '';
    try {
      return loginUrl(rememberSignIn(remember));
    } catch {
      return '';
    }
  }, [remember, user, loading, error]);
  if (!apiUrl)
    return (
      <>
        <p role="status" data-note>
          Read-only: VITE_API_URL is not configured. Local drafts are kept.
        </p>
      </>
    );
  if (loading)
    return (
      <>
        <p role="status" data-note>
          Checking login…
        </p>
      </>
    );
  if (error)
    return (
      <>
        <div role="alert" data-note>
          <p>Login unavailable: {error}</p>
          <button type="button" onClick={() => void load()}>
            Retry login status
          </button>
        </div>
      </>
    );
  if (user)
    return (
      <>
        <div data-who data-pictured={picture ? '' : undefined}>
          {picture}
          <p>
            <strong>{user.login}</strong> <span data-badge>{user.role ?? 'no editing role'}</span>
          </p>
          {!feedback && !user.role && (
            <p data-note>Read-only: ask a maintainer for an editing role.</p>
          )}
          {!feedback && user.role === 'translator' && (
            <p data-note>
              Editable languages: {user.languages?.map(languageLabel).join(', ') || 'none'}. Other
              fields are read-only.
            </p>
          )}
        </div>
        {accountRows}
        <button
          type="button"
          onClick={() => {
            onAction?.();
            askBeforeSignOut(logout);
          }}
        >
          Sign out
        </button>
      </>
    );
  return (
    <>
      <p role="status" data-note>
        {feedback
          ? 'Sign in to find feedback you send under your name.'
          : 'Read-only: sign in to edit.'}
      </p>
      {signInUrl ? (
        <a
          href={signInUrl}
          data-primary
          onClick={(event) => {
            try {
              event.currentTarget.href = loginUrl(rememberSignIn(remember));
            } catch {
              event.preventDefault();
              return;
            }
            rememberReturnPath(location);
          }}
        >
          Sign in with GitHub
        </a>
      ) : (
        <p role="alert">
          Cannot retain sign-in request. Enable browser storage, and sign in again.
        </p>
      )}
      <label>
        <input
          type="checkbox"
          checked={remember}
          onChange={(event) => setRemember(event.target.checked)}
        />
        Keep me signed in on this device
      </label>
    </>
  );
}
