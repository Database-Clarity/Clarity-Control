// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('receipt page', () => {
  let root: Root;
  let host: HTMLElement;
  beforeAll(() => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
  });
  afterAll(() => {
    vi.unstubAllEnvs();
  });
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    // Node's own localStorage global shadows jsdom's and throws without a file: stub both.
    for (const name of ['localStorage', 'sessionStorage']) {
      const storage = new Map<string, string>();
      vi.stubGlobal(name, {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      });
    }
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('calls a triaged report "seen" and hides that one was spam', async () => {
    const { statusLabel } = await import('./ReportReceipt');
    expect(['open', 'triaged', 'fixed', 'spam'].map(statusLabel)).toEqual([
      'open',
      'seen',
      'fixed',
      'closed',
    ]);
  });

  it.each([
    ['/report', false],
    ['/report', true],
    ['/feedback', false],
    ['/feedback', true],
  ])(
    'moves the receipt secret into tab storage on %s (already open: %s)',
    async (base, alreadyOpen) => {
      const fetch = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/reports/r/r-abcdefgh'))
          return json({ status: 'open', closed_note: null });
        if (url.endsWith('/view'))
          return json({
            id: 'r-abcdefgh',
            owner_hash: 5,
            viewed_hash: 5,
            variant: 'base',
            lang: 'en',
            seen_lang: null,
            status: 'open',
            category: 'other',
            note: '',
            created_at: 1,
            updated_at: 1,
            closed_note: null,
            files_count: 0,
            notes: [
              { n: 1, category: 'other', text: 't', exact: null, start: null, end: null, whole: 1 },
            ],
            body: init?.body,
          });
        if (url.includes('report-items.json'))
          return json({ v: 1, sourceCommit: 'a'.repeat(40), items: {} });
        throw new Error(url);
      });
      vi.stubGlobal('fetch', fetch);
      const { useAuthStore } = await import('../../../stores/auth');
      useAuthStore.setState({ user: null, loading: false });
      const { ReportReceipt } = await import('./ReportReceipt');
      const { ReportBase } = await import('./feedbackRoutes');
      const path = `${base}/r/r-abcdefgh`;
      const link = `${path}?w=the-secret-value-0000000000000000000`;
      const router = createMemoryRouter(
        [
          {
            path: `${base}/r/:id`,
            element: (
              <ReportBase.Provider value={base}>
                <ReportReceipt />
              </ReportBase.Provider>
            ),
          },
        ],
        {
          initialEntries: [alreadyOpen ? path : link],
        },
      );
      await act(async () => root.render(<RouterProvider router={router} />));
      if (alreadyOpen) {
        expect(fetch.mock.calls.some(([url]) => url.endsWith('/view'))).toBe(false);
        await act(async () => router.navigate(link));
      }
      await act(async () => {});
      expect(router.state.location.pathname).toBe(path);
      expect(router.state.location.search).toBe('');
      expect(sessionStorage.getItem('clarity-report-secret:r-abcdefgh')).toBe(
        'the-secret-value-0000000000000000000',
      );
      const view = fetch.mock.calls.find(([url]) => String(url).endsWith('/view')) as
        [string, RequestInit] | undefined;
      expect(JSON.parse(String(view?.[1].body))).toEqual({
        secret: 'the-secret-value-0000000000000000000',
      });
      expect(view?.[0]).toBe('https://worker.example/reports/r/r-abcdefgh/view');
      expect(host.querySelector<HTMLTextAreaElement>('#receipt-link')?.value).toBe(
        'https://feedback.d2clarity.com/#/feedback/r/r-abcdefgh?w=the-secret-value-0000000000000000000',
      );
      expect(host.textContent).toContain('Withdraw…');
      expect(host.textContent).toContain('1 note');
      expect(host.textContent).toContain('Submitted report');
    },
  );

  it('withdraws once, cannot look stopped while it runs, and keeps a failure at its button', async () => {
    let answer: (response: Response) => void;
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/withdraw')) return new Promise<Response>((resolve) => (answer = resolve));
      if (url.endsWith('/view'))
        return json({
          id: 'r-abcdefgh',
          owner_hash: 5,
          viewed_hash: 5,
          variant: 'base',
          lang: 'en',
          seen_lang: null,
          status: 'open',
          category: 'other',
          note: 'Wrong.',
          created_at: 1,
          updated_at: 1,
          closed_note: null,
          files_count: 0,
          notes: [],
        });
      if (url.endsWith('/reports/r/r-abcdefgh')) return json({ status: 'open', closed_note: null });
      return json({ v: 1, sourceCommit: 'a'.repeat(40), items: {} });
    });
    vi.stubGlobal('fetch', fetch);
    sessionStorage.setItem('clarity-report-secret:r-abcdefgh', 's'.repeat(43));
    const { useAuthStore } = await import('../../../stores/auth');
    useAuthStore.setState({ user: null, loading: false });
    const { ReportReceipt } = await import('./ReportReceipt');
    const router = createMemoryRouter([{ path: '/report/r/:id', element: <ReportReceipt /> }], {
      initialEntries: ['/report/r/r-abcdefgh'],
    });
    await act(async () => root.render(<RouterProvider router={router} />));
    await act(async () => {});
    const button = (text: string) =>
      [...document.querySelectorAll('button')].find((item) => item.textContent === text);
    const press = (text: string) => act(async () => button(text)!.click());
    const sent = () => fetch.mock.calls.filter(([url]) => url.endsWith('/withdraw')).length;

    await press('Withdraw…');
    expect(document.activeElement).toBe(button('Keep it'));
    button('Withdraw feedback')!.focus();
    await press('Withdraw feedback');
    await press('Withdrawing…');
    await press('Keep it');
    await act(async () => button('Withdraw…')!.click());
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(button('Withdrawing…'));
    expect(sent()).toBe(1);
    expect(button('Withdrawing…')).toBeTruthy();

    await act(async () => answer(json({ error: 'Service unavailable' }, 503)));
    const popover = document.querySelector('[role="dialog"]')!;
    expect(popover.querySelector('[role="alert"]')?.textContent).toContain('Service unavailable');
    expect(document.activeElement).toBe(button('Withdraw feedback'));

    await press('Withdraw feedback');
    await act(async () => answer(json({ id: 'r-abcdefgh', status: 'withdrawn' })));
    expect(sent()).toBe(2);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).toContain('withdrawn. Its text');
    expect(document.activeElement).toBe(host.querySelector('h1'));
  });

  it.each([
    [{ notes: 0, overall: true }, 'Noble Deeds · English · Overall note'],
    [{ notes: 2, overall: true }, 'Noble Deeds · English · 2 notes · Overall note'],
    [{ notes: 1, overall: false }, 'Noble Deeds · English · 1 note'],
  ])('says what was sent (%j) and takes the keyboard focus', async (sent, line) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );
    const { useAuthStore } = await import('../../../stores/auth');
    useAuthStore.setState({ user: null, loading: false });
    const { ReportReceipt } = await import('./ReportReceipt');
    const state = { sent: true, name: 'Noble Deeds', lang: 'en', viewed: 1, owner: 1, uploads: [] };
    const router = createMemoryRouter([{ path: '/report/r/:id', element: <ReportReceipt /> }], {
      initialEntries: [{ pathname: '/report/r/r-abcdefgh', state: { ...state, ...sent } }],
    });
    await act(async () => root.render(<RouterProvider router={router} />));
    expect(host.querySelector('h1 + p')?.textContent).toBe(`${line} · r-abcdefgh`);
    expect(document.activeElement).toBe(host.querySelector('h1'));
  });

  it.each([
    ['/feedback', '/feedback/270582335'],
    ['/report', '/t/1823011807'],
  ])(
    'links to the correct tooltip on %s before and after a detail failure',
    async (base, target) => {
      let resolveDetail!: (response: Response) => void;
      const detail = new Promise<Response>((resolve) => {
        resolveDetail = resolve;
      });
      const fetch = vi.fn(async (url: string) => {
        if (url.endsWith('/view')) return detail;
        return json({ status: 'open', closed_note: null });
      });
      vi.stubGlobal('fetch', fetch);
      sessionStorage.setItem('clarity-report-secret:r-abcdefgh', 'fixture-secret');
      const { useAuthStore } = await import('../../../stores/auth');
      useAuthStore.setState({ user: null, loading: false });
      const { ReportReceipt } = await import('./ReportReceipt');
      const { ReportBase } = await import('./feedbackRoutes');
      const router = createMemoryRouter(
        [
          {
            path: `${base}/r/:id`,
            element: (
              <ReportBase.Provider value={base}>
                <ReportReceipt />
              </ReportBase.Provider>
            ),
          },
        ],
        {
          initialEntries: [
            {
              pathname: `${base}/r/r-abcdefgh`,
              state: {
                sent: true,
                name: 'Noble Deeds',
                lang: 'en',
                notes: 1,
                viewed: 270582335,
                owner: 1823011807,
                uploads: [],
              },
            },
          ],
        },
      );
      const targetHref = () =>
        Array.from(host.querySelectorAll('a'))
          .find((link) => link.textContent === 'View this tooltip')
          ?.getAttribute('href');

      await act(async () => root.render(<RouterProvider router={router} />));
      expect(fetch.mock.calls.some(([url]) => url.endsWith('/view'))).toBe(true);
      const pending = targetHref();
      await act(async () => resolveDetail(json({ error: 'Fixture detail failed' }, 503)));
      expect([pending, targetHref()]).toEqual([target, target]);
    },
  );
});
