import { create } from 'zustand';
import { apiUrl, clearSession, getMe, type User } from '../services/api';
import { errorMessage } from '../services/httpError';
import { sessionToken } from '../services/session';

interface AuthState {
  user: User | null;
  /** The session token `user` was loaded with; a save must still be using it. */
  token: string | null;
  loading: boolean;
  error: string | null;
  load(): Promise<void>;
  /** The header's first check: uses an answer this page already asked for with the same session. */
  start(): Promise<void>;
  logout(): void;
}

/** Same account, same role and languages: no reason to hand out a new object (identity checks guard saves). */
export function sameUser(a: User | null, b: User | null): boolean {
  return a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b);
}

function readToken(): string | null {
  try {
    return sessionToken();
  } catch {
    return null;
  }
}

let requestId = 0;
/** The newest check, until the header starts; the header takes it once. */
let asked: { token: string | null; done: Promise<void> } | undefined;
let started = false;
export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  token: null,
  loading: Boolean(apiUrl),
  error: null,
  load() {
    if (!apiUrl) return Promise.resolve();
    const id = ++requestId;
    set({ loading: true, error: null });
    const token = readToken();
    const check = async () => {
      try {
        const user = await getMe();
        if (id === requestId)
          set({
            user: sameUser(get().user, user) ? get().user : user,
            token: user ? token : null,
            loading: false,
          });
      } catch (error) {
        if (id === requestId)
          set({ user: null, token: null, loading: false, error: errorMessage(error) });
      }
    };
    const done = check();
    if (!started) asked = { token, done };
    return done;
  },
  async start() {
    started = true;
    const early = asked;
    asked = undefined;
    if (early?.token && early.token === readToken()) {
      await early.done;
      if (!get().error) return;
    }
    await get().load();
  },
  logout() {
    try {
      clearSession();
      requestId++;
      set({ user: null, token: null, loading: false, error: null });
    } catch (error) {
      set({ error: `Cannot clear session: ${errorMessage(error)}` });
    }
  },
}));
