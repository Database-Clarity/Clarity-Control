import { z } from 'zod';
import { base64url, signToken, verifyToken } from './crypto.js';
import { HttpError, upstreamJson } from './http.js';
import type { Env, Identity } from './types.js';

const expiry = z
  .number()
  .int()
  .refine((value) => value > Math.floor(Date.now() / 1000));
const identitySchema = z.object({ id: z.number().int().positive(), login: z.string().min(1) });
const sessionSchema = identitySchema.extend({ purpose: z.literal('session'), exp: expiry });
const clientSchema = z
  .string()
  .length(36)
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const stateSchema = z.object({
  purpose: z.literal('oauth'),
  client: clientSchema.optional(),
  exp: expiry,
  nonce: z.string().min(1),
  /** Allow-listed site origin that started sign-in; absent = the primary `SITE_URL` (legacy state). */
  site: z.string().min(1).optional(),
});

/**
 * Origins allowed to call the API and to receive a sign-in. `SITE_ORIGINS` is a comma-separated
 * list; `SITE_ORIGIN` is always included, so the primary site keeps working whatever the list says.
 * Entries that are not a bare https origin (or http://localhost) are ignored rather than trusted.
 */
export function siteOrigins(env: Pick<Env, 'SITE_ORIGIN' | 'SITE_ORIGINS'>): string[] {
  const origins = [env.SITE_ORIGIN];
  for (const entry of (env.SITE_ORIGINS ?? '').split(',')) {
    const value = entry.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      const secure = url.protocol === 'https:' && !url.hostname.includes('*');
      const local = url.protocol === 'http:' && url.hostname === 'localhost';
      if ((secure || local) && url.origin === value && !origins.includes(value))
        origins.push(value);
    } catch {
      // Not a URL: never an allowed origin.
    }
  }
  return origins;
}

/**
 * The registered GitHub callback of every address this Worker answers on: `OAUTH_CALLBACK_URL`
 * plus the comma-separated `OAUTH_CALLBACK_URLS`. Entries that are not a bare https URL ending in
 * `/auth/callback` are ignored rather than trusted.
 */
export function callbackUrls(env: Pick<Env, 'OAUTH_CALLBACK_URL' | 'OAUTH_CALLBACK_URLS'>): URL[] {
  const urls = URL.canParse(env.OAUTH_CALLBACK_URL) ? [new URL(env.OAUTH_CALLBACK_URL)] : [];
  for (const entry of (env.OAUTH_CALLBACK_URLS ?? '').split(',')) {
    const value = entry.trim();
    if (!URL.canParse(value)) continue;
    const url = new URL(value);
    if (
      url.protocol === 'https:' &&
      url.origin + url.pathname === value &&
      url.pathname.endsWith('/auth/callback')
    )
      urls.push(url);
  }
  return urls;
}

/**
 * Answers sign-in on the address the request arrived on, with that address's own registered
 * callback; an address without one has no sign-in. Returns undefined for every other request.
 * A callback below a path prefix (oauth.d2clarity.com/control) marks a host shared with other
 * Workers: nothing but its login start and callback exists there.
 */
export function signInRoute(request: Request, env: Env): Promise<Response> | undefined {
  const url = new URL(request.url);
  const registered = callbackUrls(env);
  const own = registered.find((entry) => entry.origin === url.origin);
  if (own && request.method === 'GET') {
    if (url.pathname === own.pathname) return callback(request, env, own);
    if (url.pathname === `${signInPath(own)}/login`) return login(request, env, own);
  }
  const shared = registered.some(
    (entry) => entry.hostname === url.hostname && entry.pathname !== '/auth/callback',
  );
  if (shared || (request.method === 'GET' && /^\/auth\/(login|callback)$/.test(url.pathname)))
    throw new HttpError(404, 'Endpoint not found');
  return undefined;
}

export async function identity(request: Request, env: Env): Promise<Identity> {
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) throw new HttpError(401, 'Sign in required');
  return verifyToken(authorization.slice(7), env.SESSION_SECRET, sessionSchema);
}

/** `/auth`, or `/control/auth` on the shared host. */
const signInPath = (own: URL) => own.pathname.slice(0, -'/callback'.length);
/** `clarity_oauth`, or `clarity_control_oauth` on the shared host. */
const cookieName = (own: URL) =>
  `clarity${signInPath(own).slice(0, -'/auth'.length).replaceAll('/', '_')}_oauth`;

function stateCookie(own: URL, value: string, maxAge: number): string {
  const secure = own.protocol === 'https:' ? '; Secure' : '';
  return `${cookieName(own)}=${value}; HttpOnly; SameSite=Lax; Path=${signInPath(own)}; Max-Age=${maxAge}${secure}`;
}

async function login(request: Request, env: Env, own: URL): Promise<Response> {
  const parameters = new URL(request.url).searchParams;
  const requested = parameters.get('site');
  const client = parameters.get('client');
  if (
    parameters.getAll('client').length > 1 ||
    (client !== null && !clientSchema.safeParse(client).success)
  )
    throw new HttpError(400, 'Invalid sign-in client nonce');
  // No `site` (or the primary origin) keeps today's state and return target exactly.
  if (requested !== null && !siteOrigins(env).includes(requested))
    throw new HttpError(400, 'Sign-in return site is not allowed');
  const state = await signToken(
    {
      purpose: 'oauth',
      ...(client !== null ? { client } : {}),
      exp: Math.floor(Date.now() / 1000) + 600,
      nonce: base64url(crypto.getRandomValues(new Uint8Array(24))),
      ...(requested !== null && requested !== env.SITE_ORIGIN ? { site: requested } : {}),
    },
    env.SESSION_SECRET,
  );
  const url = new URL('https://github.com/login/oauth/authorize');
  url.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  url.searchParams.set('redirect_uri', own.href);
  url.searchParams.set('state', state);
  return new Response(null, {
    status: 302,
    headers: {
      Location: url.href,
      ...(client !== null ? { 'Referrer-Policy': 'no-referrer' } : {}),
      'Set-Cookie': stateCookie(own, state, 600),
      'Cache-Control': 'no-store',
    },
  });
}

async function callback(request: Request, env: Env, own: URL): Promise<Response> {
  const name = `${cookieName(own)}=`;
  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  const cookie = request.headers
    .get('Cookie')
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(name))
    ?.slice(name.length);
  if (!state || state !== cookie)
    throw new HttpError(401, 'OAuth state mismatch; start sign-in again');
  const claims = await verifyToken(state, env.SESSION_SECRET, stateSchema);
  // Checked again here: the list may have shrunk since sign-in started. Nothing is sent to GitHub.
  if (claims.site !== undefined && !siteOrigins(env).includes(claims.site))
    throw new HttpError(400, 'Sign-in return site is not allowed');
  const code = url.searchParams.get('code');
  if (!code || url.searchParams.has('error'))
    throw new HttpError(400, 'GitHub authorization was not completed');
  const tokenResult = z.object({ access_token: z.string().min(1) }).safeParse(
    await upstreamJson(
      await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_id: env.GITHUB_CLIENT_ID,
          client_secret: env.GITHUB_CLIENT_SECRET,
          code,
          redirect_uri: own.href,
        }),
      }),
    ),
  );
  if (!tokenResult.success)
    throw new HttpError(401, 'GitHub did not issue an access token; sign in again');
  const user = identitySchema.parse(
    await upstreamJson(
      await fetch('https://api.github.com/user', {
        headers: {
          Authorization: `Bearer ${tokenResult.data.access_token}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'clarity-editor',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      }),
    ),
  );
  const session = await signToken(
    {
      ...user,
      purpose: 'session',
      exp: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
    },
    env.SESSION_SECRET,
  );
  const destination = new URL(
    claims.site === undefined || claims.site === env.SITE_ORIGIN ? env.SITE_URL : `${claims.site}/`,
  );
  if (destination.origin !== (claims.site ?? env.SITE_ORIGIN))
    throw new Error('SITE_URL must use SITE_ORIGIN');
  destination.hash = `/auth/callback?session=${encodeURIComponent(session)}${claims.client === undefined ? '' : `&client=${encodeURIComponent(claims.client)}`}`;
  return new Response(null, {
    status: 302,
    headers: {
      Location: destination.href,
      'Set-Cookie': stateCookie(own, '', 0),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}
