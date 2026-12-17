// The Worker's three addresses with the checked-in configuration: workers.dev (API and sign-in),
// api.d2clarity.com (API only), and auth.control.d2clarity.com (sign-in).
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { normaliseBaseUrl } from '../src/ai.js';
import { callbackUrls } from '../src/auth.js';
import worker from '../src/index.js';
import { Fixture, makePrivateKey } from './fixture.js';

const config = ts.parseConfigFileTextToJson(
  'wrangler.jsonc',
  readFileSync('apps/worker/wrangler.jsonc', 'utf8'),
).config as {
  workers_dev: boolean;
  routes: { pattern: string; custom_domain?: boolean }[];
  vars: Record<'SITE_ORIGIN' | 'SITE_ORIGINS' | 'SITE_URL' | 'OAUTH_CALLBACK_URL', string> & {
    OAUTH_CALLBACK_URLS: string;
    API_HOSTS: string;
  };
};
const old = 'https://clarity-editor-api.cboweris.workers.dev';
const api = 'https://api.d2clarity.com';
const auth = 'https://auth.control.d2clarity.com';
const site = 'https://control.d2clarity.com';

let key: string;
let fixture: Fixture;
beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  fixture = new Fixture(key);
  const {
    SITE_ORIGIN,
    SITE_ORIGINS,
    SITE_URL,
    OAUTH_CALLBACK_URL,
    OAUTH_CALLBACK_URLS,
    API_HOSTS,
  } = config.vars;
  Object.assign(fixture.env, {
    SITE_ORIGIN,
    SITE_ORIGINS,
    SITE_URL,
    OAUTH_CALLBACK_URL,
    OAUTH_CALLBACK_URLS,
    API_HOSTS,
  });
});
afterEach(() => vi.unstubAllGlobals());
const send = (url: string, init: RequestInit = {}) =>
  worker.fetch(new Request(url, init), fixture.env, { waitUntil: () => {} });
const addresses = [
  { name: 'old', origin: old },
  { name: 'auth', origin: auth },
];
async function start(address: (typeof addresses)[number], headers: Record<string, string> = {}) {
  const response = await send(`${address.origin}/auth/login?site=${encodeURIComponent(site)}`, {
    headers,
  });
  const authorize = new URL(response.headers.get('Location')!);
  return { response, authorize, state: authorize.searchParams.get('state')! };
}

describe.each(addresses)('sign-in on the $name address', (address) => {
  const { origin } = address;
  it('uses its own registered callback and cookie from start to finish', async () => {
    const { response, authorize, state } = await start(address);
    expect(response.status).toBe(302);
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${origin}/auth/callback`);
    expect(response.headers.get('Set-Cookie')).toBe(
      `clarity_oauth=${state}; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=600; Secure`,
    );
    const exchanged: unknown[] = [];
    const upstream = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (url.endsWith('/access_token')) exchanged.push(JSON.parse(String(init?.body)));
      return upstream(url, init);
    });
    const callback = await send(`${origin}/auth/callback?state=${state}&code=code`, {
      headers: { Cookie: `other=1; clarity_oauth=${state}` },
    });
    expect(callback.status).toBe(302);
    expect(exchanged).toMatchObject([{ redirect_uri: `${origin}/auth/callback` }]);
    expect(callback.headers.get('Set-Cookie')).toBe(
      `clarity_oauth=; HttpOnly; SameSite=Lax; Path=/auth; Max-Age=0; Secure`,
    );
    const target = new URL(callback.headers.get('Location')!);
    expect(target.origin).toBe(site);
    // The session is accepted on every address: it does not depend on where sign-in ran.
    const session = new URLSearchParams(target.hash.split('?')[1]).get('session')!;
    for (const base of [old, api, auth])
      expect(
        (await send(`${base}/me`, { headers: { Authorization: `Bearer ${session}` } })).status,
      ).toBe(200);
  });

  it('takes the callback from configuration, whatever the request claims', async () => {
    const { authorize } = await start(address, {
      Host: 'evil.example',
      'X-Forwarded-Host': 'evil.example',
      Forwarded: 'host=evil.example',
    });
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${origin}/auth/callback`);
    const asked = await send(
      `${origin}/auth/login?redirect_uri=${encodeURIComponent('https://evil.example/auth/callback')}`,
    );
    expect(new URL(asked.headers.get('Location')!).searchParams.get('redirect_uri')).toBe(
      `${origin}/auth/callback`,
    );
  });

  it('signs in when another site planted a cookie of the same name that is sent first', async () => {
    const { state } = await start(address);
    const callback = await send(`${origin}/auth/callback?state=${state}&code=code`, {
      headers: { Cookie: `clarity_oauth=planted; clarity_oauth=${state}` },
    });
    expect(callback.status).toBe(302);
  });

  it('refuses a missing, different, or differently named state cookie before any GitHub call', async () => {
    const { state } = await start(address);
    const second = (await start(address)).state;
    for (const header of [undefined, `clarity_oauth=${second}`, `x_clarity_oauth=${state}`]) {
      const response = await send(`${origin}/auth/callback?state=${state}&code=code`, {
        headers: header ? { Cookie: header } : {},
      });
      expect(response.status).toBe(401);
      expect(response.headers.has('Location')).toBe(false);
    }
    expect(fixture.subrequests).toBe(0);
  });
});

describe('what each address answers', () => {
  it('the old and api addresses keep every API route', async () => {
    for (const base of [old, api]) {
      expect((await send(`${base}/me`)).status).toBe(401);
      expect((await send(`${base}/push-live`)).status).toBe(410);
      const preflight = await send(`${base}/save`, {
        method: 'OPTIONS',
        headers: { Origin: site },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(site);
    }
  });

  it.each([
    'https://evil.example',
    api,
    'https://auth.d2clarity.com',
    'https://auth.control.d2clarity.com.evil.example',
    'https://x.auth.control.d2clarity.com',
    'http://auth.control.d2clarity.com',
    'https://a1b2c3d4-clarity-editor-api.cboweris.workers.dev',
    'https://api.d2clarity.com.evil.example',
    'http://api.d2clarity.com',
    'https://api.d2clarity.com:8443',
    'https://api.d2clarity.com.',
    'https://oauth.d2clarity.com',
  ])('an address without a registered callback has no sign-in: %s', async (origin) => {
    for (const path of ['/auth/login', '/auth/callback?state=x&code=y']) {
      const response = await send(`${origin}${path}`);
      expect(response.status).toBe(404);
      expect(response.headers.has('Location')).toBe(false);
      expect(response.headers.has('Set-Cookie')).toBe(false);
    }
  });
});

describe('configuration', () => {
  it('sign-in only on workers.dev and auth.control; every address is refused as an AI host', () => {
    expect(config.workers_dev).toBe(true);
    // Whole hosts only: a page of another Worker on a shared host could read a sign-in code.
    expect(config.routes).toEqual([
      { pattern: 'api.d2clarity.com', custom_domain: true },
      { pattern: 'auth.control.d2clarity.com', custom_domain: true },
    ]);
    const hosts = [new URL(old).hostname, ...config.routes.map(({ pattern }) => pattern)];
    expect(callbackUrls(fixture.env).map((url) => url.hostname)).toEqual([
      new URL(old).hostname,
      new URL(auth).hostname,
    ]);
    expect(config.vars.API_HOSTS).toBe(new URL(api).hostname);
    for (const host of [...hosts, `a1b2c3d4-${hosts[0]}`])
      expect(() => normaliseBaseUrl(`https://${host}/v1`, fixture.env, 'x.example')).toThrow(
        'Invalid base URL',
      );
  });

  it('ignores callback entries that are not an exact https /auth/callback URL', () => {
    fixture.env.OAUTH_CALLBACK_URLS =
      ' https://a.example/auth/callback , http://b.example/auth/callback, not a url, ,https://c.example/auth/callback?x=1, https://d.example/auth/callback#x, https://u@e.example/auth/callback, https://f.example/other, https://g.example/control/auth/callback';
    expect(callbackUrls(fixture.env).map((url) => url.href)).toEqual([
      `${old}/auth/callback`,
      'https://a.example/auth/callback',
    ]);
    delete fixture.env.OAUTH_CALLBACK_URLS;
    expect(callbackUrls(fixture.env)).toHaveLength(1);
  });

  it('a broken callback setting stops sign-in only', async () => {
    for (const broken of ['', 'not a url', `${old}/other`, `${old}/auth/callback?x=1`]) {
      fixture.env.OAUTH_CALLBACK_URL = broken;
      expect((await send(`${old}/auth/login`)).status).toBe(404);
    }
    expect((await send(`${old}/publish/key`)).status).not.toBe(404);
    expect((await send(`${old}/me`)).status).toBe(401);
  });
});
