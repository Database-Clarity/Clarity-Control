import * as z from 'zod/mini';
import { languages } from '../../../../packages/core/src/languageCodes';
import { dropRejectedSession, sessionToken } from './session';
import {
  dataVersionMessage,
  dataVersionStatus,
  withDataVersion,
} from '../../../../packages/core/src/dataVersion';
import { noteRefusedVersion } from './dataVersion';
import { assertCopiesLoaded } from './pendingCopy';
import { serverError } from './httpError';
export {
  setSession,
  clearSession,
  subscribeSession,
  rememberSignIn,
  consumePendingSignIn,
} from './session';

/**
 * The Worker URL, authorized requests, sign-in, and `/me`. This is all the public report page
 * needs from the API client, so it stays free of the editor's save and settings schemas and uses
 * zod/mini. services/api.ts re-exports it for the editor.
 */
export const apiUrl = import.meta.env.VITE_API_URL?.trim().replace(/\/+$/, '') || undefined;
/** The Worker address that runs GitHub sign-in when it has its own; unset, the API address. */
const signInUrl = import.meta.env.VITE_SIGN_IN_URL?.trim().replace(/\/+$/, '') || undefined;
/** Core's translationPublishContract, without its zod schemas (asserted equal in the tests). */
export const translationContract = 'translation-publish-v1';
/** Core's BuiltInWorklist ids, without importing its schemas here. */
export type WorklistId = 'drafts' | 'parity' | 'trial-changes';
const isWorklistId = (id: string): id is WorklistId =>
  id === 'drafts' || id === 'parity' || id === 'trial-changes';
const userSchema = z.object({
  id: z.union([z.number(), z.string()]),
  login: z.string(),
  // `partner` (export partners, spec section 4) has no editing role: until the partner pages
  // exist it reads as no role, so every editing control stays off for it.
  role: z.pipe(
    z.nullable(z.enum(['maintainer', 'editor', 'trial', 'translator', 'partner'])),
    z.transform((role) => (role === 'partner' ? null : role)),
  ),
  languages: z.optional(z.array(z.enum(languages))),
  /** Languages this translator manages (translation manager); empty or absent otherwise. */
  manages: z.optional(z.array(z.enum(languages))),
  /** Export projects this account is a partner of. */
  projects: z.optional(z.array(z.string())),
  /**
   * The shared built-in worklists this account sees (Management → Worklists). An older Worker
   * leaves it out: the web then uses the default (`visibleWorklistsFor`). Unknown ids are dropped.
   */
  worklists: z.catch(
    z.optional(
      z.pipe(
        z.array(z.string()),
        z.transform((ids) => ids.filter(isWorklistId)),
      ),
    ),
    undefined,
  ),
  schedulePreparation: z.optional(z.boolean()),
  /**
   * AI drafting with the person's own key (maintainers always; others when ticked on the Team
   * page). An older Worker leaves it out, which reads as no access.
   */
  ai: z.catch(z.optional(z.nullable(z.literal('own-key'))), undefined),
  /**
   * The owner only: their AI drafts, notes, and saved English are archived for style-guide
   * updates (S6). An older Worker leaves it out.
   */
  aiArchive: z.catch(z.optional(z.boolean()), undefined),
  /** The Worker accepts maintainers' Compendium decisions for everyone. */
  compendiumDecisions: z.optional(z.boolean()),
  /** The Worker accepts scoped translation publishes of this contract, in parts of this many rows. */
  translationPublish: z.catch(
    z.optional(
      z.object({
        version: z.literal(translationContract),
        partRows: z.int().check(z.positive()),
      }),
    ),
    undefined,
  ),
});
export type User = z.infer<typeof userSchema>;
export type Me = User;

export function authorization(): Record<string, string> {
  const token = sessionToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function endpoint(path: string): string {
  if (!apiUrl) throw new Error('VITE_API_URL is not configured. This app is read-only.');
  return `${apiUrl}${path}`;
}

export async function apiRequest(path: string, init: RequestInit = {}): Promise<Response> {
  assertCopiesLoaded(init.body);
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(authorization())) headers.set(name, value);
  const url = endpoint(withDataVersion(path, init.method));
  const response = await fetch(url, { ...init, credentials: 'omit', headers });
  return noteRefusedVersion(response, path, init.method);
}

export const signInAgainMessage = 'Sign in again to continue; nothing is lost.';

export class UnauthorizedError extends Error {
  constructor() {
    super(signInAgainMessage);
  }
}

export const tryAgain = 'Try again in a minute.';
/**
 * The words for a 5xx or 429 answer without the server's own JSON `error` (an error page, or no
 * body). `outcome` says what was not confirmed. The status stays in the console.
 */
export function serverProblem(status: number, body: string, outcome?: string): string | undefined {
  if ((status < 500 && status !== 429) || serverError(body)) return undefined;
  console.error(`API HTTP ${status}`);
  return ['The server had a problem.', outcome, tryAgain].filter(Boolean).join(' ');
}

export async function failure(response: Response): Promise<never> {
  if (response.status === dataVersionStatus) throw new Error(dataVersionMessage);
  if (response.status === 401) throw new UnauthorizedError();
  // The status is known even when the body drops: never report it as a network error.
  const body = await response.text().catch(() => '');
  throw new Error(serverProblem(response.status, body) ?? `API HTTP ${response.status}: ${body}`);
}

const legacyOrigin = 'https://database-clarity.github.io';

/**
 * The sign-in URL carries the prepared browser nonce. The legacy site and local development
 * use the primary return target; other sites name their origin so sign-in returns to them.
 */
export function loginUrl(client?: string): string {
  const start = signInUrl && apiUrl ? `${signInUrl}/auth/login` : endpoint('/auth/login');
  const url = start + (client ? `?client=${encodeURIComponent(client)}` : '');
  if (typeof location === 'undefined') return url;
  const { origin, hostname } = location;
  if (origin === legacyOrigin || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname)) return url;
  return origin.startsWith('http')
    ? `${url}${client ? '&' : '?'}site=${encodeURIComponent(origin)}`
    : url;
}

export async function getMe(): Promise<User | null> {
  const headers = authorization();
  const response = await fetch(endpoint(`/me?contract=${translationContract}`), {
    credentials: 'omit',
    headers,
  });
  if (response.status === 401) {
    const token = sessionToken();
    if (token && headers.Authorization === `Bearer ${token}`) dropRejectedSession(token);
    return null;
  }
  if (!response.ok) return failure(response);
  return userSchema.parse(await response.json());
}
