// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { blobSha } from '../../ai/styleGuide';
import { rejectedDrafts } from '../../ai/rejectedDrafts';
import { useAdvanceSetting } from '../../compendium/advanceSetting';
import { setEditorDraftFetch, type EditorDraft } from '../../../services/editorDrafts';
import { useSaveState } from '../../../services/save/state';
import { useAuthStore } from '../../../stores/auth';
import { useDataStore, type EditorData } from '../../../stores/data';
import { useDraftStore } from '../../../stores/drafts';
import { DraftsHeader, DraftsList, DraftsMain } from './DraftsPane';
import { useDraftReview } from './store';
import {
  dataFor,
  durationDraft,
  prismaticCopy,
  realDrafts,
  savedTooltip,
} from './testData.testSupport';

vi.mock('../../../services/apiAuth', async (original) => ({
  ...(await original<typeof import('../../../services/apiAuth')>()),
  apiRequest: vi.fn(async () => new Response(null, { status: 503 })),
}));

let root: Root;
let host: HTMLDivElement;
let router: ReturnType<typeof createMemoryRouter>;
let data: EditorData;
let indexed: Response | undefined;

const drafts = () => useDraftStore.getState().drafts;
const button = (label: RegExp) => {
  const found = [...host.querySelectorAll('button')].find((b) => label.test(b.textContent ?? ''));
  if (!found) throw new Error(`No button ${label}: ${host.textContent}`);
  return found;
};
/** An address change is there only after the route's loader. */
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
const click = (label: RegExp) =>
  act(async () => {
    button(label).click();
    await pause();
  });
const press = (key: string, repeat = false, more: KeyboardEventInit = {}) =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true, ...more }),
    );
    await pause();
  });
const title = () => host.querySelector('h2')?.textContent;
const counts = () => host.querySelector('p')!.textContent;
const param = (name: string) => new URLSearchParams(router.state.location.search).get(name);

async function serve(all: readonly EditorDraft[] = realDrafts) {
  const updates = await Promise.all(
    all
      .filter(({ basedOn }) => basedOn !== undefined)
      .map(async ({ hash, basedOn, createdAt }) => ({
        hash,
        createdAt,
        basedOnSha: await blobSha(new TextEncoder().encode(basedOn)),
      })),
  );
  const hashes = all.filter(({ basedOn }) => basedOn === undefined).map(({ hash }) => hash);
  setEditorDraftFetch(async (path) =>
    path === 'index.json'
      ? (indexed ?? Response.json({ schemaVersion: 1, hashes, updates }))
      : path === 'all.json'
        ? Response.json({ schemaVersion: 1, drafts: all })
        : new Response(null, { status: 404 }),
  );
}
async function open(url = '/review?view=drafts') {
  router = createMemoryRouter(
    [
      {
        path: '/review',
        // As on the site, where the address follows only after the route's loader.
        loader: () => new Promise((resolve) => setTimeout(resolve, 5, null)),
        HydrateFallback: () => null,
        element: (
          <>
            <DraftsHeader />
            <DraftsList />
            <DraftsMain />
          </>
        ),
      },
      { path: '*', element: <p>Editor</p> },
    ],
    { initialEntries: [url] },
  );
  root = createRoot(host);
  await act(async () => root.render(<RouterProvider router={router} />));
}
/** Lets React and the pending requests run before each look. */
const waitFor = (check: () => void) =>
  vi.waitFor(async () => {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))));
    check();
    // The whole suite runs beside this: the default of 1 s is not enough then.
  }, 15_000);
const settled = () =>
  waitFor(() => {
    expect(title()).toBeTruthy();
    expect(param('draft')).toBeTruthy();
  });

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  });
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  sessionStorage.clear();
  indexed = undefined;
  data = dataFor();
  useDataStore.setState({ data, status: 'ready' });
  useAuthStore.setState({ user: { id: 1, login: 'fixture', role: 'maintainer' } as never });
  useDraftStore.setState({ hydrated: true, drafts: {} });
  useSaveState.setState({ inFlight: false, locked: false, review: null });
  useAdvanceSetting.setState({ ms: 0 });
  useDraftReview.setState({
    drafts: null,
    unread: 0,
    loading: false,
    error: null,
    steps: [],
    undone: [],
    message: '',
    collapsed: new Set(),
  });
  host = document.body.appendChild(document.createElement('div'));
  await serve();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setEditorDraftFetch(undefined);
  vi.unstubAllGlobals();
});

it('decides by keys as Saved does, moves on by itself, and names the open draft in the address', async () => {
  await open('/review?view=drafts&draftSize=numbers');
  await settled();
  expect(counts()).toBe('14 drafts waiting');
  const first = Number(param('draft'));
  await press('Enter');
  expect(drafts()[first]).toBeDefined();
  expect(counts()).toBe('13 drafts waiting · 1 accepted');
  const second = Number(param('draft'));
  expect(second).not.toBe(first);
  await press('x');
  expect(rejectedDrafts()[second]).toBeDefined();
  expect(drafts()[second]).toBeUndefined();
  const third = Number(param('draft'));
  await press('s');
  expect(Number(param('draft'))).not.toBe(third);
  expect(Object.keys(drafts())).toEqual([String(first)]);
  // Undo goes back over both decisions, to their rows.
  await press('u');
  expect(Number(param('draft'))).toBe(second);
  expect(rejectedDrafts()).toEqual({});
  await press('u');
  expect(Number(param('draft'))).toBe(first);
  expect(drafts()).toEqual({});
  // Redo does both again.
  await press('y');
  expect(drafts()[first]).toBeDefined();
  await press('z', false, { ctrlKey: true, shiftKey: true });
  expect(rejectedDrafts()[second]).toBeDefined();
  await press('z', false, { ctrlKey: true });
  expect(rejectedDrafts()).toEqual({});
  await press('y', false, { ctrlKey: true });
  expect(rejectedDrafts()[second]).toBeDefined();
  expect(button(/^Redo/).disabled).toBe(true);
  // The rejected row is gone, so the one after it is open.
  await waitFor(() => expect(Number(param('draft'))).toBe(third));
  await press('e');
  expect(router.state.location.pathname).toBe(`/t/${third}`);
});
it('asks before it accepts all shown rows, leaves out the ones that need a call, and undoes in one step', async () => {
  await open();
  await settled();
  await click(/^Accept all 12 \(2 left out\)$/);
  expect(drafts()).toEqual({});
  expect(host.textContent).toContain('Leaves out 2');
  await click(/^Cancel$/);
  await click(/^Accept all 12/);
  await click(/^Accept 12$/);
  expect(Object.keys(drafts())).toHaveLength(12);
  expect(drafts()[861489047]).toBeUndefined();
  expect(counts()).toBe('2 drafts waiting · 12 accepted');
  expect(button(/^Save 12$/).disabled).toBe(false);
  await press('u');
  expect(drafts()).toEqual({});
  expect(button(/^Save$/).disabled).toBe(true);
});
it('accepts only what the filter shows', async () => {
  await open('/review?view=drafts&draftSize=small');
  await settled();
  await click(/^Accept all 4$/);
  await click(/^Accept 4$/);
  expect(Object.keys(drafts()).map(Number).sort()).toEqual(
    [90392189, 136852797, 1763668984, 2804762401].sort(),
  );
});
it('offers no "Accept all" for rows that need a call', async () => {
  await open('/review?view=drafts&draftSize=call');
  await settled();
  expect(host.textContent).not.toContain('Accept all');
  expect(host.textContent).toContain('2 need your call');
});
it('keeps every letter typed fast in Find, also when the open draft changes with it', async () => {
  await open('/review?view=drafts');
  await settled();
  const find = host.querySelector<HTMLInputElement>('input[type=search]')!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  for (const letter of '9039') {
    await act(async () => {
      set.call(find, find.value + letter);
      find.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 3))));
  }
  expect(find.value).toBe('9039');
  await waitFor(() => expect(param('draft')).toBe('90392189'));
  expect(param('draftFind')).toBe('9039');
});
it('opens the editor instead of accepting over an own unsaved edit', async () => {
  const hash = 2674202880;
  useDraftStore.getState().edit(data.bundle.tooltips[hash]!, 'en', 'My own words', 'fixture');
  await open(`/review?view=drafts&draft=${hash}`);
  await settled();
  expect(host.textContent).toContain('Your edit');
  expect(host.querySelector('footer')!.textContent).not.toContain('Accept');
  expect(button(/^Reject/).disabled).toBe(true);
  await press('Enter');
  expect(router.state.location.pathname).toBe(`/t/${hash}`);
  expect(drafts()[hash]!.next.text.en!.text).toBe('My own words');
});
it('drops the saved rows, and goes on with the next one', async () => {
  await open('/review?view=drafts&draftSize=numbers');
  await settled();
  const first = Number(param('draft'));
  await press('Enter');
  const next = param('draft');
  const saved = drafts()[first]!.next.text.en!.text;
  // As a finished save leaves it.
  await act(async () => {
    useDraftStore.setState({ drafts: {} });
    useDataStore.setState({
      data: {
        ...data,
        bundle: {
          ...data.bundle,
          tooltips: { ...data.bundle.tooltips, [first]: savedTooltip(first, saved) },
        },
      },
    });
  });
  expect(counts()).toBe('13 drafts waiting');
  expect(param('draft')).toBe(next);
  expect(host.querySelector(`[data-draft-row="${first}"]`)).toBeNull();
});
it('comes back to the same draft and count after a reload', async () => {
  const all = [...realDrafts];
  const at = all[2]!.hash;
  await open(`/review?view=drafts&draft=${at}`);
  await settled();
  const [name, line] = [title(), counts()];
  await act(async () => root.unmount());
  useDraftReview.setState({ drafts: null });
  await open(`/review?view=drafts&draft=${at}`);
  await settled();
  expect([title(), counts()]).toEqual([name, line]);
});
it('rejects one draft only while X is held', async () => {
  await open();
  await settled();
  await press('x');
  await press('x', true);
  await press('x', true);
  expect(Object.keys(rejectedDrafts())).toHaveLength(1);
});
it('keeps the list, and says so, when Refresh fails', async () => {
  await open();
  await settled();
  const name = title();
  indexed = new Response(null, { status: 500 });
  await click(/^Refresh$/);
  await waitFor(() => expect(host.textContent).toContain('The list of drafts could not be loaded'));
  expect(title()).toBe(name);
  indexed = undefined;
  await click(/^Retry$/);
  await waitFor(() => expect(host.querySelector('[role="alert"]')).toBeNull());
  expect(title()).toBe(name);
});
it('says so when nothing waits, when nothing matches, and when the list cannot be loaded', async () => {
  await open('/review?view=drafts&draftFind=nothing+has+this');
  await waitFor(() => expect(host.textContent).toContain('No draft matches.'));
  await click(/^Clear filters$/);
  expect(title()).toBeTruthy();
  await act(async () => root.unmount());

  useDraftReview.setState({ drafts: null });
  indexed = new Response(null, { status: 500 });
  await serve();
  await open();
  await waitFor(() => expect(host.textContent).toContain('The list of drafts could not be loaded'));
  indexed = undefined;
  await serve([]);
  await click(/Retry|Try again/);
  await waitFor(() => expect(host.textContent).toContain('No draft is waiting.'));
});
it('shows what a Prismatic copy leaves out and of what, and accepts it with the durations', async () => {
  const list = [...realDrafts, durationDraft, prismaticCopy];
  data = dataFor(list);
  useDataStore.setState({ data });
  await serve(list);
  await open('/review?view=drafts&draftSize=copies');
  await settled();
  const original = data.items[prismaticCopy.copyOf!.hash]!.name;
  const row = host.querySelector(`[data-draft-row="${prismaticCopy.hash}"]`)!;
  expect(row.textContent).toContain(`Shortened from ${original}.`);
  expect([...row.querySelectorAll('del')].map((cut) => cut.textContent)).toContain(
    '(7.5 with Ember of Solace)',
  );
  expect(row.querySelector('ins')).toBeNull();
  const detail = host.querySelector('[aria-label="Selected draft"]')!;
  expect(detail.textContent).toContain(`compared with the text of ${original}.`);
  expect(detail.textContent).toContain(`${original} → Draft`);
  await click(/^Accept all 1$/);
  await click(/^Accept 1$/);
  expect(drafts()[prismaticCopy.hash]!.next.text.en!.text).toBe(prismaticCopy.english);
  const group = host.querySelector<HTMLSelectElement>('select[aria-label="Group"]')!;
  expect([...group.options].map(({ text }) => text)).toEqual(
    expect.arrayContaining(['Durations only (1)', 'Prismatic copies (1)']),
  );
});
it('names a symbol without a word of its own that a Prismatic copy leaves out', async () => {
  const note = '\n\ntitle marked (\nWeakened.\n)';
  const without = {
    ...prismaticCopy,
    copyOf: {
      ...prismaticCopy.copyOf!,
      text: `Hits on <void/><title Debuffed [marked] /> enemies heal.${note}`,
    },
    english: `Hits on <title Debuffed [marked] /> enemies heal.${note}`,
  };
  const list = [...realDrafts, without];
  data = dataFor(list);
  useDataStore.setState({ data });
  await serve(list);
  await open('/review?view=drafts&draftSize=copies');
  await settled();
  const row = host.querySelector(`[data-draft-row="${without.hash}"]`)!;
  expect(row.textContent).toContain('Element tags: (Void)');
});
it('shows the question of a first draft and its difference from the original, also an added fact', async () => {
  const asks = {
    ...prismaticCopy,
    english: `${prismaticCopy.english} Also cures you.`,
    question: 'Does it cure you on Prismatic?',
  };
  const list = [...realDrafts, asks];
  data = dataFor(list);
  useDataStore.setState({ data });
  await serve(list);
  await open(`/review?view=drafts&draftSize=call&draft=${asks.hash}`);
  await settled();
  const detail = host.querySelector('[aria-label="Selected draft"]')!;
  expect(detail.querySelector('[aria-label="Open question"]')!.textContent).toBe(
    `Question for you${asks.question}`,
  );
  expect(detail.textContent).toContain(`${data.items[asks.copyOf!.hash]!.name} → Draft`);
  expect(detail.textContent).toContain('(7.5 with Ember of Solace)');
  expect(detail.textContent).toContain('Also cures you.');
  expect(host.textContent).not.toContain('Accept all');
  expect(host.textContent).toContain('3 need your call');
});

const asOwner = () =>
  useAuthStore.setState({
    user: { id: 1, login: 'fixture', role: 'maintainer', aiArchive: true } as never,
  });
const field = () => document.querySelector<HTMLTextAreaElement>('textarea');
const write = (text: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(field(), text);
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
it('takes a note with N, rejects with it on Enter, and goes on; no other key acts meanwhile', async () => {
  asOwner();
  await open();
  await settled();
  const first = Number(param('draft'));
  await press('n');
  expect(document.activeElement).toBe(field());
  for (const key of ['x', 's', 'u', 'y', 'e', 'n', 'ArrowDown']) await press(key);
  await press('z', false, { ctrlKey: true });
  expect([Number(param('draft')), rejectedDrafts(), drafts()]).toEqual([first, {}, {}]);
  await write('Too long.');
  // Escape keeps it, and the row says so.
  await press('Escape');
  expect(field()).toBeNull();
  expect(host.querySelector(`[data-draft-row="${first}"] [aria-label="Has a note"]`)).toBeTruthy();
  expect(host.querySelector('[aria-label="Your note"]')!.textContent).toContain('Too long.');
  await press('n');
  expect(field()!.value).toBe('Too long.');
  await press('Enter', false, { shiftKey: true });
  expect(rejectedDrafts()).toEqual({});
  await press('Enter');
  expect(rejectedDrafts()[first]).toBeDefined();
  expect(field()).toBeNull();
  expect(Number(param('draft'))).not.toBe(first);
});
it('shows the rejected drafts in the filter, and takes one back', async () => {
  asOwner();
  await open();
  await settled();
  const first = Number(param('draft'));
  await press('x');
  const group = host.querySelector<HTMLSelectElement>('select[aria-label="Group"]')!;
  expect([...group.options].at(-1)!.text).toBe('Rejected (1)');
  await act(async () => router.navigate('/review?view=drafts&draftSize=rejected'));
  await waitFor(() => expect(Number(param('draft'))).toBe(first));
  expect(host.textContent).not.toContain('Accept all');
  expect(button(/^Reject/).disabled).toBe(true);
  await press('Enter');
  expect(rejectedDrafts()).toEqual({});
  expect(host.textContent).toContain('No draft is rejected.');
  await press('u');
  expect(rejectedDrafts()[first]).toBeDefined();
});
it('offers notes to nobody but the owner', async () => {
  await open();
  await settled();
  await press('n');
  expect(field()).toBeNull();
  expect(() => button(/^Note/)).toThrow();
});
