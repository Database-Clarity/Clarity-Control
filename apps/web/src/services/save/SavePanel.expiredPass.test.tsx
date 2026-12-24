// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement, useEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStorage } from '../../stores/drafts.storageFlow.testSupport';
import { editorData, english, tooltip } from './fixtures.testSupport';

vi.mock('./SaveSummary', () => ({ SaveSummary: () => null }));
vi.mock('./validationWorker', () => ({ requestSaveValidation: async () => [] }));
vi.mock('../../features/navigation/ShellOverlay', () => ({
  ShellOverlay: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));
vi.mock('../../ui/Dialog', () => ({
  Dialog: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) =>
    createElement('div', null, children, footer),
}));

const alice = { id: 1, login: 'alice', role: 'editor' as const };
const encode = (value: object) =>
  btoa(JSON.stringify(value)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const makePass = (tag: string) =>
  `${encode({ id: alice.id, login: alice.login, exp: Math.floor(Date.now() / 1000) + 3600 })}.${tag}`;

async function until(check: () => boolean, label: string) {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

describe('expired pass on save (EXPIRED-PASS-1220)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubEnv('VITE_API_URL', 'https://api.example');
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('sessionStorage', memoryStorage());
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('shows the publishing sign-in wording on 401, signs out via /me without a loop, keeps drafts across re-sign-in, and leaves 403/409/5xx/network errors unchanged', async () => {
    vi.resetModules();
    const { signInAgainMessage } = await import('../apiAuth');
    const { setSession, sessionToken } = await import('../session');
    const { useAuthStore } = await import('../../stores/auth');
    const { useDataStore } = await import('../../stores/data');
    const { useDraftStore } = await import('../../stores/drafts');
    const { useConflictStore } = await import('../../stores/conflicts');
    const { IdentityStatus, identitySummary, useAuthSession } =
      await import('../../features/auth/AuthStatus');
    const { SaveController } = await import('./SavePanel');
    const { openDraftSaveReview } = await import('./openReview');
    const { useSaveNotice } = await import('./notice');
    const { useSaveState } = await import('./state');

    const oldPass = makePass('old-key');
    const freshPass = makePass('new-key');
    let acceptedPass: string | null = oldPass;
    let saveReply: () => Promise<Response> = async () =>
      new Response(JSON.stringify({ error: 'Invalid or expired token' }), { status: 401 });
    const requests: { method: string; path: string; auth: string | null }[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = init?.method ?? 'GET';
      const auth = new Headers(init?.headers).get('Authorization');
      requests.push({ method, path: url.pathname, auth });
      if (url.pathname === '/me') {
        if (acceptedPass && auth === `Bearer ${acceptedPass}`)
          return new Response(JSON.stringify(alice), { status: 200 });
        return new Response(JSON.stringify({ error: 'Invalid or expired token' }), { status: 401 });
      }
      if (url.pathname === '/save') return saveReply();
      throw new Error(`Unexpected request: ${method} ${url.pathname}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    useDataStore.setState({ data: editorData(), status: 'ready', copies: 'ready' });
    setSession(oldPass);

    function Harness() {
      useAuthSession();
      const user = useAuthStore((state) => state.user);
      const loading = useAuthStore((state) => state.loading);
      const activate = useDraftStore((state) => state.activate);
      useEffect(() => {
        if (!loading) void activate(user ? user.id : null);
      }, [loading, user, activate]);
      return createElement(
        MemoryRouter,
        null,
        createElement(SaveController),
        createElement(IdentityStatus),
      );
    }

    await act(async () => root.render(createElement(Harness)));
    await until(
      () =>
        useAuthStore.getState().user?.id === alice.id &&
        useDraftStore.getState().owner === '1' &&
        useDraftStore.getState().hydrated,
      'initial signed-in session and draft bucket',
    );

    // Make a draft and flush it to Alice's IndexedDB bucket.
    await act(async () => {
      useDraftStore.getState().edit(tooltip, 'en', 'Edited English text', alice.login);
      await useDraftStore.getState().flush();
    });
    expect(useDraftStore.getState().drafts[123]?.next.text.en?.text).toBe('Edited English text');

    const saveButton = () =>
      [...host.querySelectorAll('button')].find((button) =>
        button.hasAttribute('data-save-primary'),
      );
    const submitDraft = async () => {
      await act(async () => openDraftSaveReview());
      await until(() => Boolean(saveButton() && !saveButton()!.disabled), 'enabled save button');
      await act(async () => saveButton()!.click());
    };

    // --- AC1, AC2, AC3 (401 on save) ---
    acceptedPass = null;
    requests.length = 0;
    await submitDraft();
    await until(
      () => !useAuthStore.getState().loading && useAuthStore.getState().user === null,
      'signed-out state after /me refusal',
    );
    await until(
      () => useDraftStore.getState().owner === null && useDraftStore.getState().hydrated,
      'signed-out draft bucket',
    );
    // Give any stray event or microtask a chance to loop.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });

    // AC1: exact publishing wording, no raw JSON, review closed.
    expect(useSaveNotice.getState().notice).toBe(signInAgainMessage);
    expect(useSaveNotice.getState().notice).toBe('Sign in again to continue; nothing is lost.');
    expect(useSaveNotice.getState().notice).not.toMatch(/API HTTP 401|\{|Invalid or expired/);
    expect(useSaveState.getState().review).toBeNull();

    // AC2: signed out via /me refusal path, Sign in offered, drafts return on re-sign-in.
    expect(sessionToken()).toBeNull();
    expect(identitySummary(useAuthStore.getState()).label).toBe('Sign in');
    expect(host.textContent).toContain('Sign in with GitHub');

    // AC3 (no loop): 1 POST /save, 1 refused GET /me with old pass, 1 signed-out GET /me.
    expect(requests.filter((request) => request.path === '/save')).toHaveLength(1);
    const meCalls = requests.filter((request) => request.path === '/me');
    expect(meCalls).toHaveLength(2);
    expect(meCalls[0]!.auth).toBe(`Bearer ${oldPass}`);
    expect(meCalls[1]!.auth).toBeNull();

    // Sign back in on the same account: drafts stay and return.
    acceptedPass = freshPass;
    setSession(freshPass);
    await act(async () => {
      await useAuthStore.getState().load();
    });
    await until(
      () => useDraftStore.getState().owner === '1' && useDraftStore.getState().hydrated,
      'restored account draft bucket',
    );
    expect(useDraftStore.getState().drafts[123]?.next.text.en?.text).toBe('Edited English text');

    // --- AC3: 403, 5xx, network error, and 409 behave exactly as before ---
    for (const [label, reply, expectedText] of [
      [
        '403',
        async () => new Response('Forbidden', { status: 403 }),
        /API HTTP 403: Forbidden.*Nothing was confirmed as saved\. Retry when ready\./,
      ],
      [
        '500',
        async () => new Response('<!doctype html><title>Error</title>', { status: 500 }),
        /The server had a problem\. Nothing was confirmed as saved\. Try again in a minute\.(?! Retry)/,
      ],
      [
        '502 in the server’s own words',
        async () => Response.json({ error: 'GitHub is busy' }, { status: 502 }),
        /GitHub is busy.*Nothing was confirmed as saved\. Retry when ready\./,
      ],
      [
        'network',
        async () => {
          throw new TypeError('Failed to fetch');
        },
        /Could not reach the server.*Nothing was confirmed as saved\. Retry when ready\./,
      ],
    ] as const) {
      requests.length = 0;
      useSaveNotice.getState().dismiss();
      saveReply = reply;
      await submitDraft();
      await until(() => saveButton()?.textContent === 'Retry', `${label} retry button`);
      expect(host.textContent, label).toMatch(expectedText);
      expect(saveButton()?.textContent, label).toBe('Retry');
      expect(useAuthStore.getState().user?.id, label).toBe(alice.id);
      expect(sessionToken(), label).toBe(freshPass);
      expect(
        requests.filter((request) => request.path === '/me'),
        label,
      ).toHaveLength(0);
      await act(async () => useSaveState.getState().close());
    }

    // 409 conflict: closes review into conflict resolution, stays signed in, no /me call.
    requests.length = 0;
    useSaveNotice.getState().dismiss();
    const head = { ...tooltip, text: { en: { ...english, text: 'Theirs', updatedBy: 'bob' } } };
    saveReply = async () =>
      new Response(
        JSON.stringify({
          conflicts: [
            {
              hash: 123,
              base: tooltip,
              head,
              next: useDraftStore.getState().drafts[123]!.next,
              fields: ['text.en'],
            },
          ],
        }),
        { status: 409 },
      );
    await submitDraft();
    await until(() => useSaveState.getState().review === null, '409 conflict close');
    expect(useSaveState.getState().review).toBeNull();
    expect(useSaveNotice.getState().notice).toContain('Resolve 1 conflict');
    expect(useConflictStore.getState().open()).toHaveLength(1);
    expect(useAuthStore.getState().user?.id).toBe(alice.id);
    expect(sessionToken()).toBe(freshPass);
    expect(requests.filter((request) => request.path === '/me')).toHaveLength(0);
  });
});
