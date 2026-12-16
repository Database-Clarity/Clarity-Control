// The Worker's three addresses: the workers.dev one, api.d2clarity.com, and oauth.d2clarity.com
// (shared with other Workers, /control/* only), with the checked-in configuration.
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
  routes: { pattern: string; custom_domain?: boolean; zone_name?: string }[];
  vars: Record<'SITE_ORIGIN' | 'SITE_ORIGINS' | 'SITE_URL' | 'OAUTH_CALLBACK_URL', string> & {
    OAUTH_CALLBACK_URLS: string;
  };
};
const old = 'https://clarity-editor-api.cboweris.workers.dev';
const api = 'https://api.d2clarity.com';
const oauth = 'https://oauth.d2clarity.com';
const site = 'https://control.d2clarity.com';

let key: string;
let fixture: Fixture;
beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  fixture = new Fixture(key);
  const { SITE_ORIGIN, SITE_ORIGINS, SITE_URL, OAUTH_CALLBACK_URL, OAUTH_CALLBACK_URLS } =
    config.vars;
  Object.assign(fixture.env, {
    SITE_ORIGIN,
    SITE_ORIGINS,
    SITE_URL,
    OAUTH_CALLBACK_URL,
    OAUTH_CALLBACK_URLS,
  });
});
afterEach(() => vi.unstubAllGlobals());
const send = (url: string, init: RequestInit = {}) =>
  worker.fetch(new Request(url, init), fixture.env, { waitUntil: () => {} });
const addresses = [
  { name: 'old', origin: old, path: '/auth', cookie: 'clarity_oauth' },
  { name: 'api', origin: api, path: '/auth', cookie: 'clarity_oauth' },
  { name: 'oauth', origin: oauth, path: '/control/auth', cookie: 'clarity_control_oauth' },
];
async function start(address: (typeof addresses)[number], headers: Record<string, string> = {}) {
  const response = await send(
    `${address.origin}${address.path}/login?site=${encodeURIComponent(site)}`,
    { headers },
  );
  const authorize = new URL(response.headers.get('Location')!);
  return { response, authorize, state: authorize.searchParams.get('state')! };
}

describe.each(addresses)('sign-in on the $name address', (address) => {
  const { origin, path, cookie } = address;
  it('uses its own registered callback and cookie from start to finish', async () => {
    const { response, authorize, state } = await start(address);
    expect(response.status).toBe(302);
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${origin}${path}/callback`);
    expect(response.headers.get('Set-Cookie')).toBe(
      `${cookie}=${state}; HttpOnly; SameSite=Lax; Path=${path}; Max-Age=600; Secure`,
    );
    const exchanged: unknown[] = [];
    const upstream = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (url.endsWith('/access_token')) exchanged.push(JSON.parse(String(init?.body)));
      return upstream(url, init);
    });
    const callback = await send(`${origin}${path}/callback?state=${state}&code=code`, {
      headers: { Cookie: `other=1; ${cookie}=${state}` },
    });
    expect(callback.status).toBe(302);
    expect(exchanged).toMatchObject([{ redirect_uri: `${origin}${path}/callback` }]);
    expect(callback.headers.get('Set-Cookie')).toBe(
      `${cookie}=; HttpOnly; SameSite=Lax; Path=${path}; Max-Age=0; Secure`,
    );
    const target = new URL(callback.headers.get('Location')!);
    expect(target.origin).toBe(site);
    // The session is accepted on every address: it does not depend on where sign-in ran.
    const session = new URLSearchParams(target.hash.split('?')[1]).get('session')!;
    for (const base of [old, api])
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
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${origin}${path}/callback`);
    const asked = await send(
      `${origin}${path}/login?redirect_uri=${encodeURIComponent('https://evil.example/auth/callback')}`,
    );
    expect(new URL(asked.headers.get('Location')!).searchParams.get('redirect_uri')).toBe(
      `${origin}${path}/callback`,
    );
  });

  it('refuses a missing, different, or other-address state cookie before any GitHub call', async () => {
    const { state } = await start(address);
    const second = (await start(address)).state;
    const other = cookie === 'clarity_oauth' ? 'clarity_control_oauth' : 'clarity_oauth';
    for (const header of [undefined, `${cookie}=${second}`, `${other}=${state}`]) {
      const response = await send(`${origin}${path}/callback?state=${state}&code=code`, {
        headers: header ? { Cookie: header } : {},
      });
      expect(response.status).toBe(401);
      expect(response.headers.has('Location')).toBe(false);
    }
    expect(fixture.subrequests).toBe(0);
  });
});

describe('what each address answers', () => {
  it('the shared oauth address has nothing but the two sign-in GETs', async () => {
    const { state } = await start(addresses[2]!);
    for (const [method, path] of [
      ['GET', '/'],
      ['GET', '/me'],
      ['GET', '/auth/login'],
      ['GET', `/auth/callback?state=${state}&code=code`],
      ['GET', '/publish/key'],
      ['GET', '/reports/public?hash=0&lang=en'],
      ['GET', '/stats/login'],
      ['GET', '/control'],
      ['GET', '/control/'],
      ['GET', '/control/me'],
      ['GET', '/control/auth/login/'],
      ['GET', '/control/auth/other'],
      ['POST', '/save'],
      ['POST', '/control/auth/login'],
      ['HEAD', '/control/auth/login'],
      ['OPTIONS', '/control/auth/login'],
      ['OPTIONS', '/save'],
    ] as const)
      for (const origin of [oauth, 'http://oauth.d2clarity.com', `${oauth}:8443`]) {
        const response = await send(`${origin}${path}`, {
          method,
          headers: { Cookie: `clarity_oauth=${state}; clarity_control_oauth=${state}` },
        });
        expect(response.status, `${method} ${origin}${path}`).toBe(404);
        expect(response.headers.has('Set-Cookie')).toBe(false);
      }
  });

  it('the old and api addresses keep every API route and have no /control', async () => {
    for (const base of [old, api]) {
      expect((await send(`${base}/me`)).status).toBe(401);
      expect((await send(`${base}/push-live`)).status).toBe(410);
      const preflight = await send(`${base}/save`, {
        method: 'OPTIONS',
        headers: { Origin: site },
      });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe(site);
      expect((await send(`${base}/control/auth/login`)).headers.has('Location')).toBe(false);
    }
  });

  it.each([
    'https://evil.example',
    'https://a1b2c3d4-clarity-editor-api.cboweris.workers.dev',
    'https://api.d2clarity.com.evil.example',
    'http://api.d2clarity.com',
  ])('an address without a registered callback has no sign-in: %s', async (origin) => {
    for (const path of ['/auth/login', '/auth/callback?state=x&code=y', '/control/auth/login']) {
      const response = await send(`${origin}${path}`);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.headers.has('Location')).toBe(false);
      expect(response.headers.has('Set-Cookie')).toBe(false);
    }
  });
});

describe('configuration', () => {
  it('every address Wrangler attaches has a registered callback and is refused as an AI host', () => {
    expect(config.workers_dev).toBe(true);
    expect(config.routes).toEqual([
      { pattern: 'api.d2clarity.com', custom_domain: true },
      { pattern: 'oauth.d2clarity.com/control/*', zone_name: 'd2clarity.com' },
    ]);
    const hosts = [new URL(old).hostname, ...config.routes.map((r) => r.pattern.split('/')[0]!)];
    expect(callbackUrls(fixture.env).map((url) => url.hostname)).toEqual(hosts);
    for (const host of [...hosts, `a1b2c3d4-${hosts[0]}`])
      expect(() => normaliseBaseUrl(`https://${host}/v1`, fixture.env, 'x.example')).toThrow(
        'Invalid base URL',
      );
  });

  it('ignores callback entries that are not a bare https /auth/callback URL', () => {
    fixture.env.OAUTH_CALLBACK_URLS =
      ' https://a.example/auth/callback , http://b.example/auth/callback, not a url, ,https://c.example/auth/callback?x=1, https://d.example/auth/callback#x, https://u@e.example/auth/callback, https://f.example/other';
    expect(callbackUrls(fixture.env).map((url) => url.href)).toEqual([
      `${old}/auth/callback`,
      'https://a.example/auth/callback',
    ]);
    delete fixture.env.OAUTH_CALLBACK_URLS;
    expect(callbackUrls(fixture.env)).toHaveLength(1);
  });

  it('a broken callback setting stops sign-in only', async () => {
    fixture.env.OAUTH_CALLBACK_URL = '';
    expect((await send(`${old}/auth/login`)).status).toBe(404);
    expect((await send(`${old}/publish/key`)).status).not.toBe(404);
    expect((await send(`${old}/me`)).status).toBe(401);
  });
});
