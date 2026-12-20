import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { signToken } from '../src/crypto.js';
import worker from '../src/index.js';
import { Fixture, makePrivateKey, tooltip } from './fixture.js';
import { settingsDb, settingsMigration } from './settingsDb.js';

const rotated = 'a-rotated-sign-in-secret-0123456789abcdef';
let key: string;
let fixture: Fixture;
let db: ReturnType<typeof settingsDb>['db'];
beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  fixture = new Fixture(key);
  const settings = settingsDb('0001_user_settings');
  db = settings.db;
  db.exec(settingsMigration('0002_user_worklists'));
  db.exec(settingsMigration('0003_user_snippets'));
  fixture.env.SETTINGS_DB = settings.binding;
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const get = (path: string, headers: Record<string, string> = {}) =>
  worker.fetch(new Request(`https://api.example${path}`, { headers }), fixture.env, {
    waitUntil: () => {},
  });
const pass = (secret: string) =>
  signToken(
    { id: 1, login: 'alice', purpose: 'session', exp: Math.floor(Date.now() / 1000) + 3600 },
    secret,
  );
const me = async (token: string) => (await get('/me', { Authorization: `Bearer ${token}` })).status;
const finishSignIn = (state: string) =>
  get(`/auth/callback?state=${encodeURIComponent(state)}&code=code`, {
    Cookie: `clarity_oauth=${state}`,
  });

type Part = { proof: string; payload: string };
async function planParts(): Promise<Part[]> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('[123,124]'));
  const attempt = crypto.randomUUID();
  return Promise.all(
    [123, 124].map(async (hash) => {
      const response = await fixture.request('/save?phase=plan', 'POST', {
        phase: 'plan',
        attempt,
        set: Buffer.from(digest).toString('base64url'),
        changes: [
          { hash, base: hash === 123 ? tooltip() : null, next: { ...tooltip('mine'), hash } },
        ],
        message: 'Save together',
      });
      expect(response.status).toBe(200);
      return (await response.json()) as Part;
    }),
  );
}
const land = (parts: Part[]) =>
  fixture.request('/save?phase=land', 'POST', { phase: 'land', parts });
/** The same claims, signed with the stored-data key, as every token was before SIGN_IN_SECRET. */
const withOldKey = (token: string) =>
  signToken(
    JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()),
    fixture.env.SESSION_SECRET,
  );

it('refuses a session signed with the stored-data key', async () => {
  expect(await me(await pass(fixture.env.SIGN_IN_SECRET))).toBe(200);
  expect(await me(await pass(fixture.env.SESSION_SECRET))).toBe(401);
});

it('refuses OAuth state signed with the stored-data key', async () => {
  const login = await get('/auth/login');
  const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
  const refused = await finishSignIn(await withOldKey(state));
  expect(refused.status).toBe(401);
  expect(refused.headers.has('Location')).toBe(false);
  expect(fixture.subrequests).toBe(0);
  expect((await finishSignIn(state)).status).toBe(302);
});

it('refuses a save part signed with the stored-data key, writing nothing', async () => {
  const [first, second] = await planParts();
  const old = { ...second, proof: await withOldKey(second.proof) };
  expect((await land([first, old])).status).toBe(401);
  expect(fixture.commits).toHaveLength(0);
  expect((await land([first, second])).status).toBe(200);
});

it('keeps stored rows readable, and refuses old passes, when SIGN_IN_SECRET is replaced', async () => {
  const list = `/worklists/${crypto.randomUUID()}`;
  const writes: [string, object][] = [
    [
      '/settings',
      {
        settings: {
          editorFont: 'default',
          suggestAccept: 'enter',
          symbolReveal: 'popover',
          finderWheel: 'entries',
          worklistStepping: true,
          dateFormat: 'iso',
          timeDisplay: 'datetime',
          timeZone: 'Europe/Berlin',
          markupToolbar: 'closed',
          englishSource: 'changes',
        },
        revision: null,
      },
    ],
    [
      '/snippets/mine/me:one',
      {
        snippet: { id: 'me:one', label: 'My bonus', template: 'Gain {{1:10}}.', keywords: '' },
        revision: null,
      },
    ],
    [list, { op: { type: 'create', name: 'Weekend', hashes: [11, 12] }, revision: null }],
  ];
  for (const [path, value] of writes) {
    const response = await fixture.request(path, 'PUT', value);
    expect(response.status, `${path} ${await response.text()}`).toBe(200);
  }
  const readAll = () =>
    Promise.all(writes.map(async ([path]) => (await fixture.request(path)).json()));
  const before = await readAll();
  expect(before).toMatchObject([
    { settings: { timeZone: 'Europe/Berlin' }, unreadable: false },
    { snippet: { label: 'My bonus' } },
    { worklist: { name: 'Weekend', hashes: [11, 12] } },
  ]);
  const old = await pass(fixture.env.SIGN_IN_SECRET);
  expect(await me(old)).toBe(200);

  fixture.env.SIGN_IN_SECRET = rotated;
  expect(await me(old)).toBe(401);
  expect(await readAll()).toEqual(before);
});

it.each([undefined, '', 'too-short'])(
  'refuses sign-in and every signed-in request when SIGN_IN_SECRET is %j',
  async (secret) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const login = await get('/auth/login');
    const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
    const passes = [await pass(fixture.env.SIGN_IN_SECRET), await pass(fixture.env.SESSION_SECRET)];
    Object.assign(fixture.env, { SIGN_IN_SECRET: secret });
    for (const token of passes) expect(await me(token)).toBe(502);
    expect((await finishSignIn(state)).status).toBe(502);
    const refused = await get('/auth/login');
    expect(refused.status).toBe(502);
    expect(refused.headers.has('Set-Cookie')).toBe(false);
    expect(fixture.subrequests).toBe(0);
  },
);
