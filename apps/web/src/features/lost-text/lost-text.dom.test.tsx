// @vitest-environment jsdom
import artifact from './lost-text.json';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LazyLostTextPage } from './LazyLostTextPage';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { LostTextPage } from './LostTextPage';
import { useAuthStore } from '../../stores/auth';
import { type EditorData, useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useSettingsStore } from '../../stores/settings';

describe("LazyLostTextPage", () => {
it('loads on first mount, and a failed chunk leaves the surrounding page and offers Reload', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const reload = vi.fn(async () => {});
  window.clarityStart = { failed() {}, worked() {}, reload };
  const load = vi
    .fn<NonNullable<Parameters<typeof LazyLostTextPage>[0]['load']>>()
    .mockRejectedValue(new TypeError('Importing a module script failed.'));
  try {
    expect(load).not.toHaveBeenCalled();
    await act(async () =>
      root.render(
        <>
          <nav>Workspace</nav>
          <LazyLostTextPage load={load} />
        </>,
      ),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      'This page could not be loaded. The site may have been updated since you opened it.Reload',
    );
    expect(host.querySelector('nav')?.textContent).toBe('Workspace');
    expect(reload).not.toHaveBeenCalled();
    await act(async () => host.querySelector('button')!.click());
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(load).toHaveBeenCalledOnce();
  } finally {
    delete window.clarityStart;
    await act(async () => root.unmount());
    error.mockRestore();
  }
});
});

describe("LostTextPage", () => {
let root: Root;

let container: HTMLDivElement;

const hash = 1885400500;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
  });
  useAuthStore.setState({ user: { id: 1, login: 'editor', role: 'editor' }, loading: false });
  useDraftStore.setState({ drafts: {}, hydrated: true, retry: vi.fn() });
  useDataStore.setState({
    data: {
      items: {},
      categories: [],
      aliases: {},
      bundle: {
        sourceCommit: artifact.sourceCommit,
        generatedAt: '',
        permissions: { users: {} },
        pushed: {},
        tooltips: {
          [hash]: {
            hash,
            associated: [],
            text: { en: { text: '', updatedBy: 'old', updatedAt: '2026-01-01T00:00:00Z' } },
          },
        },
      },
    } as EditorData,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function HistoryControls() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <button onClick={() => navigate(-1)}>Browser back</button>
      <button onClick={() => navigate(1)}>Browser forward</button>
      <output>{location.search}</output>
    </>
  );
}

function render(route = '/lost-text') {
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[route]}>
        <HistoryControls />
        <LostTextPage />
      </MemoryRouter>,
    ),
  );
}

function click(label: string) {
  const button = [...container.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(label),
  );
  expect(button).toBeTruthy();
  act(() => button!.click());
}

it('opens detail, renders old/current text and recovers only into a local draft', () => {
  const fetch = vi.spyOn(globalThis, 'fetch');
  render();
  click('Ricochet Rounds');
  expect(container.textContent).toContain('Current saved text is blank.');
  const diff = container.querySelector('[data-diff-view]')!;
  expect(diff.querySelector('[data-rendered-body]')?.textContent).toContain('sharper angles');
  click('Raw');
  expect(diff.querySelector('[data-rendered-body]')).toBeNull();
  expect(diff.querySelector('code')?.textContent).toContain('sharper angles');
  click('Rendered');
  expect(container.querySelector('a[href*="/commit/"]')).toBeTruthy();
  const page = container.querySelector('article')!;
  page.scrollTop = 200;
  click('Recover as draft');
  expect(page.scrollTop).toBe(0);
  expect(useDraftStore.getState().drafts[hash].next.text.en?.text).toContain('sharper angles');
  expect(container.textContent).toContain('Recovered as a local draft');
  expect(fetch).not.toHaveBeenCalled();
});

it('dismisses locally and can show dismissed records again', () => {
  render('/lost-text?item=1885400500:en');
  click('Dismiss');
  expect(localStorage.getItem('clarity-lost-text:v1:1')).toContain('1885400500:en');
  expect(container.textContent).not.toContain('English · Human');
  const input = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[0];
  act(() => input.click());
  expect(container.textContent).toContain('English · Human');
});

it('shows the linked numbers of the saved text beside a lost text', () => {
  const at = { updatedBy: 'editor', updatedAt: '2026-01-02T00:00:00Z' };
  const saved = {
    hash: 3,
    associated: [],
    text: {
      en: { text: 'Damage 1.25.', ...at },
      de: { text: 'Schaden #{=1} und 7.5.', ...at },
    },
  };
  useDataStore.setState(({ data }) => ({
    data: { ...data!, bundle: { ...data!.bundle, tooltips: { 3: saved } } },
  }));
  render('/lost-text?item=3:de');
  expect(container.querySelector('[data-diff-view]')?.textContent).toContain(
    'Schaden 1,25 und 7,5.',
  );
});

it('compares a bookmarked record with its restored saved text', () => {
  useDataStore.setState(({ data }) => ({
    data: {
      ...data!,
      bundle: {
        ...data!.bundle,
        tooltips: {
          [hash]: {
            ...data!.bundle.tooltips[hash],
            text: {
              en: { text: 'Restored text', updatedBy: 'editor', updatedAt: '2026-01-02T00:00:00Z' },
            },
          },
        },
      },
    },
  }));
  render(`/lost-text?item=${hash}:en`);
  const diff = container.querySelector('[data-diff-view]')!;
  expect(diff.textContent).toContain('Last nonempty revision');
  expect(diff.textContent).toContain('Current saved version');
  expect(diff.querySelector('[data-rendered-body]')?.textContent).toContain('Restored text');
  const recover = [...container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Recover as draft',
  );
  expect(recover?.disabled).toBe(true);
});

it('shows staleness, empty and storage-error states', () => {
  useDataStore.setState(({ data }) => ({
    data: { ...data!, bundle: { ...data!.bundle, sourceCommit: 'new', tooltips: {} } },
  }));
  vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  render();
  expect(container.textContent).toContain('made from older saved text');
  expect(container.textContent).toContain('No blank tooltips with earlier authored text found.');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('could not be loaded');
});

it.each(['trial', null] as const)('hides recovery and dismissal for %s', (role) => {
  useAuthStore.setState({ user: { id: 2, login: 'reader', role } });
  render('/lost-text?item=1885400500:en');
  expect(container.textContent).not.toContain('Recover as draft');
  expect(container.textContent).not.toContain('>Dismiss<');
  expect([...container.querySelectorAll('button')].some((b) => b.textContent === 'Dismiss')).toBe(
    false,
  );
});


it('redirects translators away from a direct checker URL', () => {
  useAuthStore.setState({
    user: { id: 3, login: 'translator', role: 'translator', languages: ['de'] },
  });
  render();
  expect(container.textContent).not.toContain('Blank saved tooltips with earlier text');
});


it('explains classes, action consequences and dates before taking an action', () => {
  useSettingsStore.getState().update({ dateFormat: 'dmy', timeZone: 'UTC', timeDisplay: 'date' });
  render('/lost-text?item=1885400500:en');
  expect(container.textContent).toContain('Removed in Current saved version');
  expect(container.textContent).not.toContain('Recovered text');
  expect(container.textContent).toContain('Recover creates an unsaved local draft');
  expect(container.textContent).toContain('in this browser only');
  expect(container.textContent).toContain('2 of 480 records shown');
  expect(container.querySelector('time')?.textContent).toBe('12 Feb 2023');
  expect(container.querySelector('time')?.style.whiteSpace).toBe('nowrap');
  expect(container.querySelector('time')?.title).toBe('2023-02-12T20:12:46+01:00');
  expect(container.textContent).toContain(
    'Unclear — it is not certain that someone wrote it',
  );
  expect(
    container.querySelectorAll('input[type="checkbox"]:not([aria-label^="Select "])'),
  ).toHaveLength(1);
});

it('selects copies directly without an overlapping include-copies checkbox', () => {
  render();
  const select = container.querySelector('select')!;
  act(() => {
    select.value = 'manifest-copy';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(container.textContent).toContain('0 of 480 records shown');
  act(() => {
    select.value = 'human';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(container.textContent).toContain('2 of 480 records shown');
});


it('keeps a focusable list region and restores selection and scroll through history and Back to list', () => {
  render();
  const list = container.querySelector<HTMLElement>('section[aria-label="Possibly lost text"]')!;
  expect(list.tabIndex).toBe(0);
  vi.spyOn(list, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  list.scrollTop = 460;
  act(() => list.dispatchEvent(new Event('scroll')));
  click('Ricochet Rounds');
  expect(container.querySelector('output')?.textContent).toBe('?item=1885400500%3Aen');
  list.scrollTop = 0; // A hidden phone list can lose its DOM offset.
  click('Back to list');
  expect(container.querySelector('section[aria-label="Historical text detail"]')).toBeNull();
  expect(list.scrollTop).toBe(460);
  click('Browser back');
  expect(container.querySelector('section[aria-label="Historical text detail"]')).toBeTruthy();
  expect(container.querySelector('button[aria-pressed="true"]')?.textContent).toContain(
    'Ricochet Rounds',
  );
  click('Browser back');
  expect(container.querySelector('section[aria-label="Historical text detail"]')).toBeNull();
  expect(list.scrollTop).toBe(460);
  click('Browser forward');
  expect(container.querySelector('section[aria-label="Historical text detail"]')).toBeTruthy();
  expect(list.scrollTop).toBe(460);
});


it('restores an unscrolled history entry to the top after scrolling a later entry', () => {
  render();
  const list = container.querySelector<HTMLElement>('section[aria-label="Possibly lost text"]')!;
  vi.spyOn(list, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
  click('Ricochet Rounds');
  list.scrollTop = 460;
  act(() => list.dispatchEvent(new Event('scroll')));
  click('Browser back');
  expect(list.scrollTop).toBe(0);
  click('Browser forward');
  expect(list.scrollTop).toBe(460);
});
});
