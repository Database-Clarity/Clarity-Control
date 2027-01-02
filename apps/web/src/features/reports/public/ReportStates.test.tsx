// @vitest-environment jsdom
// State transitions from the code review: locale changes by URL, human-check retry, the frozen
// form while sending, and receipt / My reports state scoped to one report and one account.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showcaseTooltipHash } from '@clarity/core/markup/showcase';
import type { User } from '../../../services/api';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const commit = 'a'.repeat(40);
const catalog = {
  v: 1,
  sourceCommit: commit,
  items: {
    '100': {
      owner: 100,
      langs: ['en', 'de'],
      variant: 'base',
      name: 'Base Perk',
      icon: '',
      category: 'weapon-trait',
      type: 'Weapon Trait',
    },
  },
};
const tooltip = {
  text: { en: { text: 'English line one\nEnglish line two' }, de: { text: 'Deutsche Zeile' } },
};
const globalsFile = { text: { en: { text: '' } } };

const mount = vi.fn();
vi.mock('./turnstile', () => ({ mountHumanCheck: (...args: unknown[]) => mount(...args) }));
const symbolsAsked = vi.hoisted(() => vi.fn());
vi.mock('../../preview/symbolPictures', () => ({
  get symbolPictures() {
    symbolsAsked();
    return { arc: 'data:image/webp;base64,AA' };
  },
}));

let root: Root;
let host: HTMLElement;
const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
/**
 * Waits until the form shows what the next step needs. Loading the tooltip ends with a SHA-256
 * digest (`displayRevision`) that Node runs on its thread pool, so it is not done after any fixed
 * number of timer turns: under load it can land after them. Wait for the DOM instead.
 */
async function until(ready: () => boolean, what: string) {
  const deadline = Date.now() + 2000;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`The form never showed ${what}`);
    await flush();
  }
}
const tooltipShown = () => host.querySelector('[data-line], [data-report-side]') !== null;

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VITE_API_URL', '');
  mount.mockReset();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Serves the catalog, tooltip files, and public anchors; `api` answers Worker calls. */
function stubFetch(
  api: (url: string, init?: RequestInit) => Promise<Response> | Response,
  model = { catalog, tooltip },
) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('report-items.json') || url.includes('/report-catalog/'))
      return json(model.catalog);
    const file = /\/tooltips\/(\d+)\.json$/.exec(url);
    if (file) return json(file[1] === '100' ? model.tooltip : globalsFile);
    if (url.includes('/reports/public')) return json([]);
    return api(url, init);
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

async function renderForm(entry: string, user: User | null = null) {
  const { useAuthStore } = await import('../../../stores/auth');
  useAuthStore.setState({ user, loading: false });
  const { ReportForm } = await import('./ReportForm');
  const router = createMemoryRouter(
    [
      { path: '/report/:hash', element: <ReportForm /> },
      { path: '/report', element: <p>Picker</p> },
      { path: '/report/r/:id', element: <p>Receipt</p> },
    ],
    { initialEntries: [entry] },
  );
  await act(async () => root.render(<RouterProvider router={router} />));
  await until(tooltipShown, 'the tooltip');
  return router;
}

const draftOf = () => JSON.parse(sessionStorage.getItem('clarity-report-draft:100') ?? 'null');

async function typeInto(field: HTMLTextAreaElement | HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!;
  await act(async () => {
    setter.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function markFirstLine() {
  const line = host.querySelector<HTMLElement>('[data-line]')!;
  await act(async () => {
    line.focus();
    line.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
}

async function writeOverallNote(text: string) {
  const field = host.querySelector<HTMLTextAreaElement>('textarea[id$="-overall"]')!;
  await typeInto(field, text);
}

describe('report form states', () => {
  it('draws text symbols from our own file, and leaves it out for a text without any', async () => {
    const drawn = () => document.documentElement.style.getPropertyValue('--symbol-arc');
    const phone = { matches: false };
    vi.stubGlobal('matchMedia', () => ({
      ...phone,
      addEventListener() {},
      removeEventListener() {},
    }));
    const open = async (text: string) => {
      vi.resetModules();
      document.documentElement.removeAttribute('style');
      symbolsAsked.mockReset();
      act(() => root.unmount());
      root = createRoot(host);
      stubFetch(() => json({}, 404), { catalog, tooltip: { text: { en: { text } } } } as never);
      await renderForm('/report/100?lang=en');
      // Longer than the form's own "it has painted".
      await act(async () => new Promise((resolve) => setTimeout(resolve, 60)));
    };
    await open('Grants 5% damage.');
    expect(symbolsAsked).not.toHaveBeenCalled();
    await open('Grants <arc/>5% damage.');
    expect(drawn()).toContain('data:image/webp');

    // A phone gets them after the text, and a later visit at its start, whatever its text.
    localStorage.removeItem('clarity-symbols-cached');
    phone.matches = true;
    await open('Grants <arc/>5% damage.');
    expect(drawn()).toContain('data:image/webp');
    await open('Grants 5% damage.');
    expect(drawn()).toContain('data:image/webp');
    document.documentElement.removeAttribute('style');
  });
  it('marks both renditions in one Compare view and sends each note with its own rendition', async () => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
    mount.mockResolvedValue({ token: async () => 'valid', reset() {}, remove() {} });
    const submitted: unknown[] = [];
    const pair = {
      ...catalog,
      items: {
        ...catalog.items,
        '101': { ...catalog.items['100'], variant: 'enhanced', type: 'Weapon Trait Enhanced' },
      },
    };
    stubFetch(
      (_url, init) => {
        submitted.push(JSON.parse(String(init?.body)));
        return json({ id: 'r-abcdefgh', status: 'open' });
      },
      {
        catalog: pair,
        tooltip: {
          text: { ...tooltip.text, en: { text: 'Grants {{5%}{10%}} increased damage.' } },
        },
      },
    );
    const router = await renderForm('/report/100?lang=en');
    const compare = () =>
      host.querySelector('[aria-label="Compare Base and Enhanced tooltip text"]');
    const value = (side: string) =>
      [...(compare()?.querySelectorAll<HTMLElement>(`[data-report-side="${side}"]`) ?? [])]
        .find((node) => node.textContent?.trim() === (side === 'base' ? '5%' : '10%'))
        ?.closest<HTMLElement>('[role="button"]');
    await until(() => Boolean(value('base') && value('enhanced')), 'both values in one Compare');
    expect(compare()?.querySelector('[aria-label="Base and Enhanced key"]')?.textContent).toContain(
      'Both versions shown',
    );
    expect(compare()?.querySelector('[aria-label="Base version"]')).toBeNull();
    await act(async () =>
      value('base')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    expect(value('enhanced')!.querySelector('mark')).not.toBeNull();
    await act(async () =>
      value('enhanced')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      ),
    );
    await until(() => draftOf()?.notes.length === 2, 'two notes on distinct renditions');
    const noteItems = [...host.querySelectorAll('li[id^="note-"]')];
    expect(noteItems[0].textContent).toContain('Base');
    expect(noteItems[1].textContent).toContain('Enhanced');
    // Marking shared text starts on "Both" (no single-version source), and lets the visitor pick Both, Base, or Enhanced.
    const sharedWord = [
      ...(compare()?.querySelectorAll<HTMLElement>('[data-report-base][data-report-enhanced]') ??
        []),
    ].find((node) => node.textContent?.includes('Grants'))!;
    await act(async () => sharedWord.click());
    await until(() => draftOf()?.notes.length === 3, 'third note on shared text');
    const versionGroup = host.querySelector('[aria-label="Version for note 3"]')!;
    expect(versionGroup).not.toBeNull();
    const versionBtn = (label: string) =>
      [...versionGroup.querySelectorAll('button')].find((button) => button.textContent === label)!;
    expect(versionBtn('Both').getAttribute('aria-pressed')).toBe('true');
    expect(versionBtn('Base').getAttribute('aria-pressed')).toBe('false');
    expect(versionBtn('Enhanced').getAttribute('aria-pressed')).toBe('false');
    // Also mark a fourth shared word ("damage.") left on Both to verify omitted source.
    const sharedTail = [
      ...(compare()?.querySelectorAll<HTMLElement>('[data-report-base][data-report-enhanced]') ??
        []),
    ].find((node) => node.textContent?.includes('damage'))!;
    await act(async () => sharedTail.click());
    await until(() => draftOf()?.notes.length === 4, 'fourth note on shared text');
    expect(
      [...host.querySelector('[aria-label="Version for note 4"]')!.querySelectorAll('button')]
        .find((b) => b.textContent === 'Both')!
        .getAttribute('aria-pressed'),
    ).toBe('true');
    // Switch note 3 to Base, then Enhanced.
    await act(async () => versionBtn('Base').click());
    expect(versionBtn('Base').getAttribute('aria-pressed')).toBe('true');
    expect(draftOf().notes[2].source).toEqual({ viewed_hash: 100, variant: 'base' });
    await act(async () => versionBtn('Enhanced').click());
    expect(versionBtn('Enhanced').getAttribute('aria-pressed')).toBe('true');
    expect(draftOf().notes[2].source).toEqual({ viewed_hash: 101, variant: 'enhanced' });
    for (const field of host.querySelectorAll<HTMLTextAreaElement>('textarea[id^="field-"]'))
      await typeInto(field, 'Verify this amount.');
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(() => router.state.location.pathname.startsWith('/report/r/'), 'the receipt');
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({
      viewed_hash: 100,
      notes: [
        {
          source: { viewed_hash: 100, variant: 'base' },
          anchor: { exact: '5%' },
        },
        {
          source: { viewed_hash: 101, variant: 'enhanced' },
          anchor: { exact: '10%' },
        },
        {
          source: { viewed_hash: 101, variant: 'enhanced' },
          anchor: { exact: 'Grants' },
        },
        {
          anchor: { exact: 'damage.' },
        },
      ],
    });
    expect(
      (submitted[0] as { notes: Array<{ source?: unknown }> }).notes[3].source,
    ).toBeUndefined();
  });

  it('clicking a shared-word note switched to the other version focuses it instead of adding a duplicate (fault 2)', async () => {
    const pair = {
      ...catalog,
      items: {
        ...catalog.items,
        '101': { ...catalog.items['100'], variant: 'enhanced', type: 'Weapon Trait Enhanced' },
      },
    };
    stubFetch(() => json({}), {
      catalog: pair,
      tooltip: { text: { ...tooltip.text, en: { text: 'Grants {{5%}{10%}} increased damage.' } } },
    });
    await renderForm('/report/100?lang=en');
    const compare = () =>
      host.querySelector('[aria-label="Compare Base and Enhanced tooltip text"]');
    await until(
      () => Boolean(compare()?.querySelector('[data-report-base][data-report-enhanced]')),
      'shared words rendered',
    );
    const sharedWord = () =>
      [
        ...(compare()?.querySelectorAll<HTMLElement>('[data-report-base][data-report-enhanced]') ??
          []),
      ].find((node) => node.textContent?.includes('Grants'))!;
    await act(async () => sharedWord().click());
    await until(() => draftOf()?.notes.length === 1, 'one shared note');
    const enhBtn = [
      ...host.querySelector('[aria-label="Version for note 1"]')!.querySelectorAll('button'),
    ].find((button) => button.textContent === 'Enhanced')!;
    await act(async () => enhBtn.click());
    expect(draftOf().notes[0].source).toEqual({ viewed_hash: 101, variant: 'enhanced' });

    // Clicking the highlighted shared word again must not create a second note.
    await act(async () => sharedWord().click());
    expect(draftOf().notes).toHaveLength(1);
    expect(document.activeElement?.id).toBe(`field-${draftOf().notes[0].id}`);
  });

  it('updates note version on keyboard Shift+arrows and announces shared lines as Base and Enhanced (fault 3)', async () => {
    const pair = {
      ...catalog,
      items: {
        ...catalog.items,
        '101': { ...catalog.items['100'], variant: 'enhanced', type: 'Weapon Trait Enhanced' },
      },
    };
    stubFetch(() => json({}), {
      catalog: pair,
      tooltip: { text: { ...tooltip.text, en: { text: 'Grants {{5%}{10%}} increased damage.' } } },
    });
    await renderForm('/report/100?lang=en');
    const compare = () =>
      host.querySelector('[aria-label="Compare Base and Enhanced tooltip text"]');
    const lineButton = () =>
      [...(compare()?.querySelectorAll<HTMLElement>('[data-line][role="button"]') ?? [])].find(
        (node) => node.textContent?.includes('Grants'),
      )!;
    await until(() => Boolean(lineButton()), 'shared line button');
    expect(lineButton().getAttribute('aria-label')).toMatch(/^Base and Enhanced:/);

    // Enter marks the whole line (which includes differing 5%/10%, so it starts on Base).
    await act(async () =>
      lineButton().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    await until(() => draftOf()?.notes.length === 1, 'line marked');
    expect(draftOf().notes[0].source).toEqual({ viewed_hash: 100, variant: 'base' });

    // Shift+ArrowRight narrows to the first word ("Grants", shared) → must become Both (source undefined).
    await act(async () =>
      lineButton().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
      ),
    );
    expect(draftOf().notes[0].source).toBeUndefined();
    const bothBtn = [
      ...host.querySelector('[aria-label="Version for note 1"]')!.querySelectorAll('button'),
    ].find((b) => b.textContent === 'Both')!;
    expect(bothBtn.getAttribute('aria-pressed')).toBe('true');

    // Shift+ArrowRight again moves to differing word "5%" → must restore Base source so editor sees Base.
    await act(async () =>
      lineButton().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
      ),
    );
    expect(draftOf().notes[0].source).toEqual({ viewed_hash: 100, variant: 'base' });
  });

  it('restores the chosen version when keyboard or touch selection passes over a differing value and returns to shared words', async () => {
    const pair = {
      ...catalog,
      items: {
        ...catalog.items,
        '101': { ...catalog.items['100'], variant: 'enhanced', type: 'Weapon Trait Enhanced' },
      },
    };
    stubFetch(() => json({}), {
      catalog: pair,
      tooltip: { text: { ...tooltip.text, en: { text: 'Grants {{5%}{10%}} increased damage.' } } },
    });
    await renderForm('/report/100?lang=en');
    const compare = () =>
      host.querySelector<HTMLElement>('[aria-label="Compare Base and Enhanced tooltip text"]')!;
    const sharedWord = () =>
      [...compare().querySelectorAll<HTMLElement>('[data-report-base][data-report-enhanced]')].find(
        (node) => node.textContent?.includes('Grants'),
      )!;
    const baseValue = () =>
      [...compare().querySelectorAll<HTMLElement>('[data-report-side="base"]')].find(
        (node) => node.textContent?.trim() === '5%',
      )!;
    const lineButton = () =>
      [...compare().querySelectorAll<HTMLElement>('[data-line][role="button"]')].find((node) =>
        node.textContent?.includes('Grants'),
      )!;
    await until(() => Boolean(sharedWord() && baseValue()), 'compare words rendered');

    // Mark shared word "Grants" and choose Enhanced.
    await act(async () => sharedWord().click());
    await until(() => draftOf()?.notes.length === 1, 'shared note added');
    const enhBtn = () =>
      [...host.querySelector('[aria-label="Version for note 1"]')!.querySelectorAll('button')].find(
        (button) => button.textContent === 'Enhanced',
      )!;
    await act(async () => enhBtn().click());
    expect(draftOf().notes[0].source).toEqual({ viewed_hash: 101, variant: 'enhanced' });

    // Keyboard: Shift+→ onto differing "5%" (Base), then Shift+← back to "Grants" → must be Enhanced again.
    await act(async () =>
      lineButton().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
      ),
    );
    expect(draftOf().notes[0].source).toEqual({ viewed_hash: 100, variant: 'base' });
    await act(async () =>
      lineButton().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }),
      ),
    );
    expect(draftOf().notes[0].source).toEqual({ viewed_hash: 101, variant: 'enhanced' });
    expect(enhBtn().getAttribute('aria-pressed')).toBe('true');

    // Touch selection: drag over "Grants 5%" (Base), then back to "Grants" → must still be Enhanced.
    const touchSelect = async (
      fromNode: Node,
      fromOffset: number,
      toNode: Node,
      toOffset: number,
    ) => {
      const range = document.createRange();
      range.setStart(fromNode, fromOffset);
      range.setEnd(toNode, toOffset);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      await act(async () => {
        const down = new Event('pointerdown', { bubbles: true });
        Object.defineProperty(down, 'pointerType', { value: 'touch' });
        compare().dispatchEvent(down);
        document.dispatchEvent(new Event('selectionchange'));
        await new Promise((r) => setTimeout(r, 400));
      });
    };
    await touchSelect(
      sharedWord().firstChild!,
      0,
      baseValue().firstChild!,
      baseValue().textContent!.length,
    );
    expect(draftOf().notes[0].source).toEqual({ viewed_hash: 100, variant: 'base' });
    await touchSelect(sharedWord().firstChild!, 0, sharedWord().firstChild!, 'Grants'.length);
    expect(draftOf().notes[0].source).toEqual({ viewed_hash: 101, variant: 'enhanced' });
    expect(enhBtn().getAttribute('aria-pressed')).toBe('true');
  });
  it('leaves the primary arm markable when the counterpart is unavailable', async () => {
    const pair = {
      ...catalog,
      items: {
        ...catalog.items,
        '101': { ...catalog.items['100'], variant: 'override:101', type: 'Weapon Trait Enhanced' },
      },
    };
    stubFetch(() => json({}), { catalog: pair, tooltip });
    await renderForm('/report/100?lang=de');
    await until(
      () => host.textContent?.includes('Enhanced text is unavailable in this language.') ?? false,
      'the unavailable counterpart status',
    );
    await markFirstLine();
    expect(draftOf().notes).toHaveLength(1);
    expect(draftOf().anchors[draftOf().notes[0].id].exact).toBe('Deutsche Zeile');
  });

  it('keeps the loaded form when only the picker scope changes', async () => {
    const fetch = stubFetch(() => json({}));
    const router = await renderForm('/report/100?lang=en');
    await markFirstLine();
    const reads = () =>
      fetch.mock.calls.filter(([url]) => url.includes('/tooltips/100.json')).length;
    expect(reads()).toBe(1);

    await act(async () => router.navigate('/report/100?lang=en&category=exotic&group=outbreak'));
    await flush();

    expect(reads()).toBe(1);
    expect(tooltipShown()).toBe(true);
    expect(draftOf().notes).toHaveLength(1);
  });

  it('signs in from the form and still has everything the reporter wrote afterwards', async () => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
    mount.mockResolvedValue({ token: async () => 'valid', reset() {}, remove() {} });
    stubFetch(() => json({}));
    const field = (selector: string) =>
      host.querySelector<HTMLTextAreaElement | HTMLInputElement>(selector)!;
    const signIn = () =>
      [...host.querySelectorAll('button')].find((button) => button.textContent === 'Sign in');
    const written = {
      '[id^="note-"] textarea': 'It is 20 now.',
      'textarea[id$="-overall"]': 'Checked in the Tower.',
      'input[id$="-link-0"]': 'https://youtu.be/abc',
      'input[id$="-source"]': 'https://example.com/patch',
    };
    await renderForm('/report/100?lang=en');
    expect(host.textContent).toContain('Screenshots need a sign-in');
    expect(host.textContent).toContain('video links work for everyone');
    await markFirstLine();
    for (const [selector, text] of Object.entries(written)) await typeInto(field(selector), text);
    await act(async () => signIn()!.click());
    const link = () => document.querySelector<HTMLAnchorElement>('[role="dialog"] a[data-primary]');
    await until(() => link() !== null, 'the account sheet');
    expect(link()!.href).toContain('https://worker.example/auth/login');
    // Everything but the navigation itself, which jsdom does not have.
    document.addEventListener('click', (event) => event.preventDefault(), { once: true });
    await act(async () => link()!.click());
    expect(sessionStorage.getItem('clarity-editor-return-path')).toBe('/report/100?lang=en');

    // Back from GitHub: a new page load in the same tab, now signed in.
    act(() => root.unmount());
    vi.resetModules();
    root = createRoot(host);
    await renderForm('/report/100?lang=en', { id: 1, login: 'reporter', role: null } as User);
    for (const [selector, text] of Object.entries(written))
      expect(field(selector).value).toBe(text);
    expect(draftOf().notes[0].mark).toEqual({ start: 0, end: 16 });
    expect(host.textContent).toContain('Sending as reporter.');
    expect(signIn()).toBeUndefined();
  });

  it('teaches word highlighting on first visit, dismisses on mark or close, and can be reopened', async () => {
    stubFetch(() => json({}));
    await renderForm('/report/100?lang=en');
    const guide = () => host.querySelector('[aria-label="How to mark words"]');
    expect(guide()).not.toBeNull();
    expect(guide()!.textContent).toContain('Shift+←/→ picks a word');

    // Starts unmarked; first press marks the sample and reveals the note.
    const sample = guide()!.querySelector<HTMLButtonElement>('button[aria-pressed]')!;
    expect(sample.getAttribute('aria-pressed')).toBe('false');
    await act(async () => sample.click());
    expect(sample.getAttribute('aria-pressed')).toBe('true');
    expect(guide()!.textContent).toContain('It is 25% now.');
    await act(async () => sample.click());
    expect(sample.getAttribute('aria-pressed')).toBe('false');

    await markFirstLine();
    expect(guide()).toBeNull();
    expect(localStorage.getItem('clarity-feedback-highlight-guide')).toBe('1');

    const toggle = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'How to mark?',
    )!;
    await act(async () => toggle.click());
    expect(guide()).not.toBeNull();
    const close = [...guide()!.querySelectorAll('button')].find(
      (button) => button.textContent === 'Got it',
    )!;
    await act(async () => close.click());
    expect(guide()).toBeNull();
  });

  it('offers only published languages and sends an ordinary English report from an unavailable locale URL', async () => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
    mount.mockResolvedValue({ token: async () => 'valid', reset() {}, remove() {} });
    const submitted: Record<string, unknown>[] = [];
    stubFetch((_url, init) => {
      submitted.push(JSON.parse(String(init?.body)));
      return json({ id: 'r-abcdefgh', status: 'open' });
    });
    const router = await renderForm('/report/100?lang=fr');
    const language = host.querySelector<HTMLSelectElement>('select')!;
    expect([...language.options].map((option) => option.value)).toEqual(['en', 'de']);
    expect(language.value).toBe('en');
    expect(router.state.location.search).toBe('?lang=en');
    expect(host.textContent).not.toContain('report a missing translation');
    await writeOverallNote('An English tooltip issue.');
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(() => router.state.location.pathname.startsWith('/report/r/'), 'the receipt');
    expect(submitted).toHaveLength(1);
    expect(submitted[0]).toMatchObject({ lang: 'en', category: 'wrong-value' });
    expect(submitted[0]).not.toHaveProperty('seen_lang');
  });

  it('retries an unchanged fallback payload across a catalog advance and blocks new unavailable reports', async () => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
    mount.mockResolvedValue({ token: async () => 'valid', reset() {}, remove() {} });
    const submitted: Record<string, unknown>[] = [];
    stubFetch((_url, init) => {
      submitted.push(JSON.parse(String(init?.body)));
      return json({ id: 'r-abcdefgh', status: 'open' });
    });
    const { displayRevision } = await import('@clarity/core');
    const { emptyDraft, newCapability } = await import('./draft');
    const note = 'Retry the previous French request.';
    const payload = {
      viewed_hash: 100,
      owner_hash: 100,
      variant: 'base',
      lang: 'en',
      seen_lang: 'fr',
      rev: await displayRevision(tooltip.text.en.text),
      data_commit: 'b'.repeat(40),
      category: 'translation',
      note,
      notes: [],
      links: [],
    };
    const capability = newCapability();
    sessionStorage.setItem(
      'clarity-report-draft:100',
      JSON.stringify({
        ...emptyDraft('fr'),
        overall: note,
        pending: { ...capability, payload: JSON.stringify(payload) },
      }),
    );
    const router = await renderForm('/report/100?lang=fr');
    expect(host.querySelector('option[value="fr"]')).toBeNull();
    await writeOverallNote('A different request in an unavailable language.');
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(
      () => host.textContent!.includes('Choose a language with published text to send a report.'),
      'the validation notice',
    );
    expect(submitted).toEqual([]);
    await writeOverallNote(note);
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(
      () => router.state.location.pathname.startsWith('/report/r/'),
      'the recovered receipt',
    );
    expect(submitted).toEqual([
      {
        ...payload,
        request_id: capability.requestId,
        withdraw_secret: capability.secret,
        turnstile: 'valid',
      },
    ]);
  });

  it.each([false, true])(
    'loads live data before first paint and retries an unanswered send after reload with the same capability (legacy %s)',
    async (legacy) => {
      vi.stubEnv('VITE_API_URL', 'https://worker.example');
      mount.mockResolvedValue({ token: async () => 'valid', reset() {}, remove() {} });
      const sent: { request_id: string; withdraw_secret: string; data_commit: string }[] = [];
      const fetch = stubFetch((_url, init) => {
        sent.push(JSON.parse(String(init?.body)));
        if (sent.length === 1) throw new TypeError('Response lost after possible storage');
        return json({ id: 'r-abcdefgh', status: 'open' });
      });
      const original = fetch.getMockImplementation()!;
      fetch.mockImplementation(async (url, init) => {
        if (url.includes('report-items.json'))
          return json({ ...catalog, sourceCommit: 'b'.repeat(40) });
        if (url.includes('/report-catalog/')) throw new Error('A build shard must never be read');
        return original(url, init);
      });
      await renderForm('/report/100?lang=en');
      await writeOverallNote('Retry this report exactly once.');
      await act(async () => host.querySelector('form')!.requestSubmit());
      await until(
        () => host.textContent!.includes('Feedback is unavailable right now.'),
        'the lost response',
      );
      const pending = draftOf().pending;
      expect(pending).toBeTruthy();
      if (legacy) {
        const body = JSON.parse(pending.payload);
        delete body.owner_hash;
        delete body.variant;
        pending.payload = JSON.stringify(body);
        sessionStorage.setItem(
          'clarity-report-draft:100',
          JSON.stringify({ ...draftOf(), pending }),
        );
      }
      act(() => root.unmount());
      root = createRoot(host);
      vi.resetModules();
      const router = await renderForm('/report/100?lang=en');
      await until(
        () => host.querySelector('textarea')?.value === 'Retry this report exactly once.',
        'the restored note',
      );
      expect(draftOf().pending).toEqual(pending);
      await act(async () => host.querySelector('form')!.requestSubmit());
      await until(
        () => router.state.location.pathname.startsWith('/report/r/'),
        'the recovered receipt',
      );
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(
        legacy ? { ...sent[0], owner_hash: undefined, variant: undefined } : sent[0],
      );
      expect(sent[0].data_commit).toBe('b'.repeat(40));
      expect(sessionStorage.getItem('clarity-report-secret:r-abcdefgh')).toBe(
        sent[0].withdraw_secret,
      );
      expect(fetch.mock.calls.some(([url]) => String(url).includes('/report-catalog/'))).toBe(
        false,
      );
    },
  );

  it('refreshes a changed live catalog on Send, preserves old quotes, and submits only the reviewed owner text', async () => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
    mount.mockResolvedValue({ token: async () => 'valid', reset() {}, remove() {} });
    let submitted:
      | {
          data_commit: string;
          viewed_hash: number;
          notes: { text: string; anchor: { exact: string } }[];
        }
      | undefined;
    const fetch = stubFetch((_url, init) => {
      submitted = JSON.parse(String(init?.body));
      return json({ id: 'r-abcdefgh', status: 'open' }, 201);
    });
    const original = fetch.getMockImplementation()!;
    const fresh = {
      ...catalog,
      sourceCommit: 'b'.repeat(40),
      items: {
        '100': {
          ...catalog.items['100'],
          owner: 200,
          variant: 'override:200',
          name: 'Current owner',
        },
      },
    };
    fetch.mockImplementation(async (url, init) => {
      if (url.includes('report-items.json') && tooltipShown()) return json(fresh);
      if (url.includes('/tooltips/200.json'))
        return json({ text: { en: { text: 'Current owner text' } } });
      return original(url, init);
    });
    const router = await renderForm('/report/100?lang=en');
    await markFirstLine();
    await typeInto(host.querySelector('textarea')!, 'Original note.');
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(() => host.textContent!.includes('The tooltip changed.'), 'the live tooltip');
    expect(submitted).toBeUndefined();
    expect(host.textContent).toContain('Current owner text');
    expect(draftOf().notes[0]).toMatchObject({
      text: 'Original note.',
      mark: null,
      remark: 'English line one',
    });
    await markFirstLine();
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(
      () => router.state.location.pathname.startsWith('/report/r/'),
      'the submitted receipt',
    );
    expect(submitted).toMatchObject({
      data_commit: 'b'.repeat(40),
      viewed_hash: 100,
      notes: [{ text: 'Original note.', anchor: { exact: 'Current owner text' } }],
    });
  });

  it('keeps the draft and unlocks Send when live-catalog validation is unavailable', async () => {
    const fetch = stubFetch(() => json({}, 404));
    const original = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, init) =>
      url.includes('report-items.json') && tooltipShown() ? json({}, 503) : original(url, init),
    );
    await renderForm('/report/100?lang=en');
    await writeOverallNote('Keep this while the catalog is unavailable.');
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(
      () => host.textContent!.includes('Could not check the latest tooltip'),
      'the refresh failure',
    );
    expect(host.querySelector('fieldset')!.disabled).toBe(false);
    expect(draftOf().overall).toBe('Keep this while the catalog is unavailable.');
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/reports'))).toHaveLength(0);
  });

  it('shows a removed item without submitting or discarding the saved draft', async () => {
    const fetch = stubFetch(() => json({}, 404));
    const original = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, init) =>
      url.includes('report-items.json') && tooltipShown()
        ? json({ ...catalog, sourceCommit: 'b'.repeat(40), items: {} })
        : original(url, init),
    );
    await renderForm('/report/100?lang=en');
    await writeOverallNote('Keep this if the source disappears.');
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(() => host.textContent!.includes('has no Clarity tooltip'), 'the removed item');
    expect(draftOf().overall).toBe('Keep this if the source disappears.');
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/reports'))).toHaveLength(0);
  });

  it('recovers a Worker commit conflict without automatically retrying another identity', async () => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
    mount.mockResolvedValue({ token: async () => 'valid', reset() {}, remove() {} });
    const fetch = stubFetch(() =>
      json({ error: 'Tooltip data changed; reload before sending' }, 409),
    );
    await renderForm('/report/100?lang=en');
    await writeOverallNote('Keep this if publication races Send.');
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(
      () => host.textContent!.includes('The item list is updating.'),
      'the commit conflict',
    );
    expect(host.querySelector('fieldset')!.disabled).toBe(false);
    expect(draftOf().pending).toBeUndefined();
    expect(draftOf().overall).toBe('Keep this if publication races Send.');
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/reports'))).toHaveLength(1);
  });

  it('does not submit or replace navigation when a catalog refresh finishes after leaving', async () => {
    let answer: (response: Response) => void = () => undefined;
    const fetch = stubFetch(() => json({}, 404));
    const original = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, init) =>
      url.includes('report-items.json') && tooltipShown()
        ? new Promise<Response>((resolve) => {
            answer = resolve;
          })
        : original(url, init),
    );
    const router = await renderForm('/report/100?lang=en');
    await writeOverallNote('Kept while checking the latest catalog.');
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(
      () => fetch.mock.calls.some(([url]) => String(url).includes('report-items.json')),
      'the catalog refresh',
    );
    expect(host.querySelector('fieldset')!.disabled).toBe(true);
    await act(async () => router.navigate('/report'));
    await act(async () => answer(json(catalog)));
    await flush();
    expect(router.state.location.pathname).toBe('/report');
    expect(fetch.mock.calls.filter(([url]) => String(url).endsWith('/reports'))).toHaveLength(0);
    expect(draftOf().overall).toBe('Kept while checking the latest catalog.');
  });

  it('turns marks into Re-mark notes when the locale changes through the URL', async () => {
    stubFetch(() => json({}, 404));
    const router = await renderForm('/report/100?lang=en');
    const line = host.querySelector<HTMLElement>('[data-line]')!;
    await act(async () => {
      line.focus();
      line.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(draftOf().notes[0].mark).toEqual({ start: 0, end: 16 });
    await act(async () => router.navigate('/report/100?lang=de'));
    await until(() => host.textContent!.includes('Deutsche Zeile'), 'the German tooltip');
    expect(draftOf()).toMatchObject({ lang: 'de' });
    expect(draftOf().notes[0]).toMatchObject({ mark: null, remark: 'English line one' });
    await until(
      () =>
        host
          .querySelector('[aria-label="Original English"]')
          ?.textContent?.includes('English line one') ?? false,
      'the original English tooltip beside the translation',
    );
    expect(host.querySelectorAll('[aria-label="Original English"] [role="button"]')).toHaveLength(
      0,
    );
    await act(async () => router.navigate(-1));
    await until(() => draftOf()?.lang === 'en' && tooltipShown(), 'the restored English selection');
    expect(draftOf().notes[0]).toMatchObject({ mark: { start: 0, end: 16 } });
  });

  it('reconnects a Re-mark note to the next mark, keeping its text', async () => {
    stubFetch(() => json({}, 404));
    const router = await renderForm('/report/100?lang=en');
    await markFirstLine();
    await typeInto(host.querySelector('textarea')!, 'Wrong number.');
    await act(async () => router.navigate('/report/100?lang=de'));
    await until(() => host.textContent!.includes('Deutsche Zeile'), 'the German tooltip');
    await markFirstLine();
    expect(draftOf().notes).toHaveLength(1);
    expect(draftOf().notes[0]).toMatchObject({
      text: 'Wrong number.',
      mark: { start: 0, end: 14 },
    });
    expect(draftOf().notes[0].remark).toBeUndefined();
  });

  it('lets a late send result neither clear newer text nor move the page', async () => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
    let answer: (response: Response) => void = () => undefined;
    const fetch = stubFetch(
      (url) =>
        new Promise<Response>((resolve) => {
          if (url.endsWith('/reports')) answer = resolve;
        }),
    );
    mount.mockResolvedValue({
      token: async () => 'XXXX.DUMMY.TOKEN.XXXX',
      reset: () => undefined,
      remove: () => undefined,
    });
    const router = await renderForm('/report/100?lang=en');
    await writeOverallNote('First version of the note.');
    await act(async () => host.querySelector('form')!.requestSubmit());
    await until(
      () => fetch.mock.calls.some(([url]) => String(url).endsWith('/reports')),
      'the submitted request',
    );
    await act(async () => router.navigate('/report'));
    await act(async () => router.navigate('/report/100?lang=en'));
    await until(() => tooltipShown() && host.querySelector('textarea') !== null, 'the kept note');
    await typeInto(host.querySelector('textarea')!, 'A newer, unsent version.');
    await act(async () => answer(json({ id: 'r-abcdefgh', status: 'open' })));
    await flush();
    expect(router.state.location.pathname).toBe('/report/100');
    expect(draftOf().overall).toBe('A newer, unsent version.');
    expect(draftOf().pending).toBeUndefined();
    expect(sessionStorage.getItem('clarity-report-secret:r-abcdefgh')).toBeTruthy();
  });

  it('mounts the human check again on Send after a failed mount, and freezes the form while sending', async () => {
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
    let answer: (response: Response) => void = () => undefined;
    stubFetch(
      (url) =>
        new Promise<Response>((resolve) => {
          if (url.endsWith('/reports')) answer = resolve;
        }),
    );
    mount.mockRejectedValueOnce(new Error('blocked')).mockResolvedValue({
      token: async () => 'XXXX.DUMMY.TOKEN.XXXX',
      reset: () => undefined,
      remove: () => undefined,
    });
    await renderForm('/report/100?lang=en');
    // The first mount runs once the human-check loader settles; wait for it rather than assume a tick.
    await until(() => mount.mock.calls.length === 1, 'the first human check');
    expect(mount).toHaveBeenCalledTimes(1);
    await writeOverallNote('The value is wrong in the current patch.');
    const form = host.querySelector('form')!;
    await act(async () => form.requestSubmit());
    await until(() => mount.mock.calls.length === 2, 'the human check retry');
    expect(mount).toHaveBeenCalledTimes(2);
    expect(host.querySelector('fieldset')!.disabled).toBe(true);
    await act(async () => answer(json({ id: 'r-abcdefgh', status: 'open' })));
    await flush();
    expect(draftOf()).toBeNull();
  });
});

it('takes the reader to the first wrong field, and opens a closed source link', async () => {
  stubFetch(() => json({}, 404));
  await renderForm('/report/100?lang=en');
  const send = () =>
    act(async () => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  const source = host.querySelector<HTMLInputElement>('input[id$="-source"]')!;
  await writeOverallNote('Wrong.');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(source, 'foo');
    source.dispatchEvent(new Event('input', { bubbles: true }));
    source.closest('details')!.open = false;
  });
  await send();
  expect(source.closest('details')!.open).toBe(true);
  expect(document.activeElement).toBe(source);

  await markFirstLine();
  await send();
  expect(document.activeElement).toBe(host.querySelector('textarea[id^="field-"]'));
});

it('puts an open item’s finder in the header on wide windows and keeps its text in both places', async () => {
  let compact = false;
  const listeners = new Set<() => void>();
  const { compactQuery } = await import('../../../ui/useMedia');
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query === compactQuery && compact;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  stubFetch((url) => new Response(`Unexpected ${url}`, { status: 404 }));
  const [{ ReportPublicPage }, { ReportBase, feedbackPath }] = await Promise.all([
    import('./ReportPublicPage'),
    import('./feedbackRoutes'),
  ]);
  const page = (
    <ReportBase.Provider value={feedbackPath}>
      <ReportPublicPage />
    </ReportBase.Provider>
  );
  const router = createMemoryRouter([{ path: '/feedback/*', element: page }], {
    initialEntries: ['/feedback/100?lang=en&category=exotic-weapons'],
  });
  await act(async () => root.render(<RouterProvider router={router} />));
  const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Tooltip"]');
  await until(() => field() !== null, 'the Finder');
  expect(field()!.closest('header')).not.toBeNull();
  await until(() => field()!.disabled === false, 'the loaded Finder');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'chi');
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    compact = true;
    for (const listener of listeners) listener();
  });
  await until(() => field()?.closest('header') === null, 'the Finder above the form');
  expect(host.querySelectorAll('input[aria-label="Tooltip"]')).toHaveLength(1);
  expect(field()!.value).toBe('chi');
});

it('holds the second dropdown’s row before the finder’s list is here', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise(() => {})),
  );
  const { ReportPicker } = await import('./ReportPicker');
  const show = async (category: string) => {
    act(() => root.unmount());
    root = createRoot(host);
    const router = createMemoryRouter([{ path: '/feedback', element: <ReportPicker embedded /> }], {
      initialEntries: [`/feedback?category=${category}`],
    });
    await act(async () => root.render(<RouterProvider router={router} />));
    return host.querySelector('[role="combobox"][aria-label="Weapon"]');
  };
  expect((await show('exotic-weapons'))?.textContent).toBe('All exotic weapons');
  expect((await show('exotic-weapons&group=1'))?.textContent).toBe('');
  expect(await show('weapon-trait')).toBeNull();
});

describe('editor report routes', () => {
  it('links to Feedback home or the exact item and encoded anchor as the route changes', async () => {
    const { ReportPublicPage } = await import('./ReportPublicPage');
    const router = createMemoryRouter([{ path: '/report/*', element: <ReportPublicPage /> }], {
      initialEntries: ['/report?lang=de&q=ignore'],
    });
    await act(async () => root.render(<RouterProvider router={router} />));
    const href = () => host.querySelector('main a')?.getAttribute('href');
    const home = 'https://feedback.d2clarity.com/#/feedback';
    expect(href()).toBe(home);

    await act(async () => router.navigate('/report/218281600'));
    expect(href()).toBe(`${home}/218281600`);

    const search = '?lang=de&q=St%C3%A4rke%20%2B%205%25%20%26%20%23&src=partner%2Ftool';
    await act(async () => router.navigate(`/report/218281600${search}`));
    expect(href()).toBe(`${home}/218281600${search}`);

    await act(async () => router.navigate(-1));
    expect(href()).toBe(`${home}/218281600`);
    await act(async () => router.navigate(1));
    expect(href()).toBe(`${home}/218281600${search}`);
    expect(host.querySelector('a[aria-label="Feedback home"]')?.getAttribute('href')).toBe(home);

    await act(async () => router.navigate(`/report/${showcaseTooltipHash}${search}`));
    expect(href()).toBe(home);
  });

  it('never sends one report’s secret for another, and drops one account’s rows for the next', async () => {
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith('/reports/r/r-aaaaaaaa') || url.endsWith('/reports/r/r-bbbbbbbb'))
        return json({ status: 'open', closed_note: null });
      if (url.endsWith('/view')) return json({}, 404);
      if (url.includes('report-items.json') || url.includes('/report-catalog/'))
        return json(catalog);
      if (url.endsWith('/reports/mine'))
        return json([
          {
            id: 'r-aaaaaaaa',
            owner_hash: 100,
            viewed_hash: 100,
            lang: 'en',
            status: 'open',
            created_at: 1,
            updated_at: 1,
            closed_note: 'A only',
          },
        ]);
      throw new Error(url);
    });
    vi.stubGlobal('fetch', fetch);
    vi.stubEnv('VITE_API_URL', 'https://worker.example');
    const { useAuthStore } = await import('../../../stores/auth');
    useAuthStore.setState({ user: null, loading: false });
    const { ReportPublicPage } = await import('./ReportPublicPage');
    // The account transition is the subject here. Resolve the lazy view's test-runner
    // transform before starting the two-second DOM assertion window.
    await import('./MyReports');
    const router = createMemoryRouter([{ path: '/report/*', element: <ReportPublicPage /> }], {
      initialEntries: ['/report/r/r-aaaaaaaa?w=secret-a-000000000000000000000000000000'],
    });
    await act(async () => root.render(<RouterProvider router={router} />));
    await until(
      () => fetch.mock.calls.some(([url]) => String(url).endsWith('/view')),
      'the first receipt',
    );
    await act(async () => router.navigate('/report/r/r-bbbbbbbb'));
    await flush();
    const views = fetch.mock.calls.filter(([url]) => String(url).endsWith('/view'));
    expect(views.map(([url]) => String(url))).toEqual([
      'https://worker.example/reports/r/r-aaaaaaaa/view',
    ]);
    expect(host.querySelector('#receipt-link')).toBeNull();
    const feedbackHome = 'https://feedback.d2clarity.com/#/feedback';
    expect(host.querySelector('main a[href^="https://feedback."]')?.getAttribute('href')).toBe(
      feedbackHome,
    );

    await act(async () =>
      useAuthStore.setState({ user: { login: 'alice' } as never, loading: false }),
    );
    await act(async () => router.navigate('/report/mine'));
    await until(() => host.textContent?.includes('A only') ?? false, 'the account’s reports');
    expect(host.textContent).toContain('A only');
    expect(host.querySelector('a[href="/report/r/r-aaaaaaaa"]')).not.toBeNull();
    expect(host.querySelector('main a[href^="https://feedback."]')?.getAttribute('href')).toBe(
      feedbackHome,
    );
    fetch.mockImplementation(async (url: string) =>
      url.endsWith('/reports/mine') ? json({ error: 'Down' }, 503) : json(catalog),
    );
    await act(async () =>
      useAuthStore.setState({ user: { login: 'bob' } as never, loading: false }),
    );
    await flush();
    expect(host.textContent).not.toContain('A only');
  });
});

it('hides the Showcase in Feedback with a stale public catalog and refuses direct item links', async () => {
  const sample = { ...catalog.items['100'], name: 'Feature showcase', owner: showcaseTooltipHash };
  const staleCatalog = {
    ...catalog,
    items: {
      ...catalog.items,
      [showcaseTooltipHash]: sample,
      101: sample,
      102: { ...sample, owner: 100, variant: `override:${showcaseTooltipHash}` },
    },
  };
  const fetch = stubFetch((url) => new Response(`Unexpected ${url}`, { status: 404 }), {
    catalog: staleCatalog,
    tooltip,
  });
  const [{ ReportPublicPage }, { ReportBase, feedbackPath }] = await Promise.all([
    import('./ReportPublicPage'),
    import('./feedbackRoutes'),
  ]);
  const router = createMemoryRouter(
    [
      {
        path: '/feedback/*',
        element: (
          <ReportBase.Provider value={feedbackPath}>
            <ReportPublicPage />
          </ReportBase.Provider>
        ),
      },
    ],
    { initialEntries: [`/feedback/${showcaseTooltipHash}`] },
  );
  await act(async () => root.render(<RouterProvider router={router} />));
  for (const hash of [showcaseTooltipHash, 101, 102]) {
    await act(async () => router.navigate(`/feedback/${hash}`));
    await until(
      () => host.textContent!.includes(`Item ${hash} has no Clarity tooltip.`),
      'the unavailable item',
    );
    expect(host.querySelector('form')).toBeNull();
  }
  expect(fetch.mock.calls.some(([url]) => url.includes('/tooltips/'))).toBe(false);

  await act(async () => router.navigate('/feedback'));
  const field = () => host.querySelector<HTMLInputElement>('input[placeholder="Find a tooltip"]');
  await until(() => field()?.disabled === false, 'the Finder');
  const search = async (value: string) => {
    const input = field()!;
    await act(async () => {
      input.click();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  await search('Feature showcase');
  expect(host.textContent).toContain('No tooltips match');
  await search('Base Perk');
  expect(host.querySelector('[role="option"]')?.textContent).toContain('Base Perk');
});

it('looks in every category when the chosen one has no match, and keeps the choice', async () => {
  const base = catalog.items['100'];
  const heavy = { ...base, owner: 200, name: 'Heavy Mod', category: 'armor-mod-general' };
  const items = { 100: base, 200: heavy };
  stubFetch((url) => new Response(`Unexpected ${url}`, { status: 404 }), {
    catalog: { ...catalog, items },
    tooltip,
  });
  const { ReportPicker } = await import('./ReportPicker');
  const router = createMemoryRouter([{ path: '/feedback', element: <ReportPicker /> }], {
    initialEntries: ['/feedback?category=armor-mod-general'],
  });
  await act(async () => root.render(<RouterProvider router={router} />));
  const field = () => host.querySelector<HTMLInputElement>('input[placeholder="Find a tooltip"]')!;
  await until(() => field()?.disabled === false, 'the Finder');
  const search = (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        field(),
        value,
      );
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
  const rows = () => [...host.querySelectorAll('[role="option"]')].map((row) => row.textContent);
  const note = () => host.querySelector('[role="listbox"]')!.parentElement!.querySelector('p');
  await search('base');
  expect(rows()).toEqual([expect.stringMatching(/^Base Perk.*Traits/)]);
  expect(note()!.textContent).toMatch(/^Nothing in .*Mod.*\. From all categories:$/);
  expect(router.state.location.search).toContain('category=armor-mod-general');
  await search('heavy');
  expect(rows()).toEqual(['Heavy Mod']);
  expect(note()).toBeNull();
  await search('zzz');
  expect(rows()).toEqual([]);
  expect(note()!.textContent).toBe('No tooltips match “zzz”.');
});

it('names the open item in the closed field and marks it in the list', async () => {
  const base = catalog.items['100'];
  const other = { ...base, owner: 200, name: 'Other Perk' };
  const items = { 100: base, 200: other };
  stubFetch((url) => new Response(`Unexpected ${url}`, { status: 404 }), {
    catalog: { ...catalog, items } as typeof catalog,
    tooltip,
  });
  const { ReportPicker } = await import('./ReportPicker');
  const router = createMemoryRouter(
    [{ path: '/feedback/:hash', element: <ReportPicker embedded /> }],
    { initialEntries: ['/feedback/100'] },
  );
  await act(async () => root.render(<RouterProvider router={router} />));
  const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Tooltip"]')!;
  await until(() => field()?.disabled === false, 'the Finder');
  expect(field().value).toBe('Base Perk');
  expect(host.querySelector('[aria-label="Show the list"]')).not.toBeNull();
  await act(async () => field().click());
  expect(field().value).toBe('');
  expect(field().placeholder).toBe('Base Perk');
  const current = host.querySelector('[role="option"][aria-selected="true"]');
  expect(current?.textContent).toContain('Base Perk');
  expect(current?.hasAttribute('data-active')).toBe(true);
});

it('keeps the visited enhanced hash when re-selecting the open row or opening a drafted recent item (fault 1)', async () => {
  const base = catalog.items['100'];
  const enhanced = { ...base, variant: 'enhanced', type: 'Weapon Trait Enhanced' };
  const items = { 100: base, 101: enhanced };
  stubFetch((url) => new Response(`Unexpected ${url}`, { status: 404 }), {
    catalog: { ...catalog, items } as typeof catalog,
    tooltip,
  });
  const { writeDraft, rememberRecent } = await import('./draft');
  writeDraft(101, {
    lang: 'en',
    notes: [],
    overall: 'Half-written note on old enhanced hash.',
    source: '',
    links: [''],
  });
  rememberRecent(101);

  const [{ ReportPicker }, { ReportBase, feedbackPath }] = await Promise.all([
    import('./ReportPicker'),
    import('./feedbackRoutes'),
  ]);
  const router = createMemoryRouter(
    [
      { path: '/feedback', element: <ReportPicker /> },
      { path: '/feedback/:hash', element: <ReportPicker embedded /> },
    ],
    { initialEntries: ['/feedback/101'] },
  );
  await act(async () =>
    root.render(
      <ReportBase.Provider value={feedbackPath}>
        <RouterProvider router={router} />
      </ReportBase.Provider>,
    ),
  );
  const field = () => host.querySelector<HTMLInputElement>('input[aria-label="Tooltip"]')!;
  await until(() => field()?.disabled === false, 'the Finder');
  await act(async () => field().click());
  await act(async () =>
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
  );
  expect(router.state.location.pathname).toBe('/feedback/101');

  // Start page "Opened recently" keeps the drafted hash 101 so the draft stays reachable.
  await act(async () => router.navigate('/feedback'));
  await until(() => host.querySelector('a[href*="/feedback/"]') !== null, 'recent link');
  const recentHref = host
    .querySelector<HTMLAnchorElement>('a[href*="/feedback/"]')!
    .getAttribute('href');
  expect(recentHref).toContain('/feedback/101');
});
