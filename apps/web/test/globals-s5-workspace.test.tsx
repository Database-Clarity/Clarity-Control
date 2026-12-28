// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  type NavigateFunction,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, webcrypto } from 'node:crypto';
import { emptyGlobal, GlobalActions } from '../src/features/globals/GlobalActions';
import { GlobalEntryWorkspace } from '../src/features/globals/GlobalEntryWorkspace';
import type { GlobalHistoryReader } from '../src/features/globals/GlobalHistory';
import { globalUsagesUrl } from '../src/features/globals/usageArtifact';
import { globalUsageStampInputs } from '../src/features/globals/usageStamp';
import { bundleGlobalUsages } from '../src/features/globals/usages';
import type { GlobalActor, GlobalEntry } from '../src/services/globals';
import { fixtureHead, globalFixtureSnapshot } from './globals-entries-fixture';
import { useSteppingActivity } from '../src/features/navigation/steppingActivity';
import { useDataStore, type EditorData } from '../src/stores/data';
import { clearSavedOverlay } from '../src/stores/savedOverlay';
import { applyHeadToData } from '../src/stores/conflicts';
import { useDraftStore } from '../src/stores/drafts';
import { useAuthStore } from '../src/stores/auth';
import { acceptSaved } from '../src/services/save/drafts';

vi.mock('../src/services/api', async (original) => ({
  ...(await original<typeof import('../src/services/api')>()),
  apiUrl: 'https://api.test',
}));
let change: (value: string) => void;
vi.mock('../src/features/editor/ClarityEditor', () => ({
  ClarityEditor: (props: { onChange(value: string): void; value: string }) => {
    change = props.onChange;
    return <textarea value={props.value} readOnly />;
  },
}));

let root: Root | undefined;
let host: HTMLDivElement;
let path = '';
let navigate: NavigateFunction;
const reloadData = useDataStore.getState().load;
const retryDraftStorage = useDraftStore.getState().retry;
beforeEach(() => {
  useDraftStore.setState({ drafts: {}, hydrated: true, retry: vi.fn() });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(async () => {
  clearSavedOverlay();
  useDraftStore.setState({ drafts: {}, retry: retryDraftStorage });
  useAuthStore.setState({ user: null, token: null });
  useDataStore.setState({ data: null, status: 'idle', load: reloadData });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await act(async () => root?.unmount());
  root = undefined;
  host?.remove();
});

const button = (text: string) => {
  const value = [...document.querySelectorAll('button')].find((node) => node.textContent === text);
  if (!value) throw new Error(`Missing button: ${text}`);
  return value;
};
/** The header's Discard asks first, in place; this answers Discard. */
async function discard() {
  await act(async () => button('Discard').click());
  const confirm = document.querySelector('[role="group"][aria-label="Discard this draft?"]')!;
  await act(async () =>
    [...confirm.querySelectorAll('button')].find((b) => b.textContent === 'Discard')!.click(),
  );
}
function Where() {
  const location = useLocation();
  navigate = useNavigate();
  path = `${location.pathname}${location.search}`;
  return null;
}

const catalogue = () => structuredClone(globalFixtureSnapshot.entries);
/** Loaded editor data with these globals and tooltips. */
function load(entries: GlobalEntry[] = catalogue(), data: object = {}, tooltips: object = {}) {
  useDataStore.setState({
    status: 'ready',
    data: {
      categories: [],
      items: {},
      aliases: {},
      bundle: {
        sourceCommit: fixtureHead(1),
        generatedAt: '2026-01-01T00:00:00Z',
        tooltips,
        pushed: {},
        permissions: { users: {} },
        globals: { entries },
      },
      ...data,
    } as unknown as EditorData,
  });
}
const drafts = () => useDraftStore.getState().drafts;

async function mount(
  at: string,
  history?: GlobalHistoryReader,
  actor: GlobalActor = { role: 'maintainer', languages: [] },
) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useAuthStore.setState({
    user: actor && { id: 1, login: 'alice', role: actor.role, languages: actor.languages },
    token: 'alice',
    loading: false,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const element = () => (
    <>
      <Where />
      <GlobalEntryWorkspace actor={actor} history={history} entryId="" />
    </>
  );
  function Routed() {
    const id = useLocation().pathname.split('/')[2] ?? '';
    return (
      <>
        <Where />
        <GlobalEntryWorkspace actor={actor} history={history} entryId={id} />
      </>
    );
  }
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={[at]}>
        <Routes>
          <Route path="/globals" element={element()} />
          <Route path="/globals/:id" element={<Routed />} />
          <Route path="/t/:hash" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
}

it('opens the entry named by the stable-ID path and keeps selection in the path', async () => {
  load();
  await mount('/globals/g_title00001');
  expect(host.querySelector('h1')!.textContent).toBe('Reload');
  // The finder picks entries; the pane header's language select keeps the entry in the path.
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Language"]')!;
  await act(async () => {
    select.value = 'de';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(path).toBe('/globals/g_title00001?lang=de');
  expect(host.querySelector('h1')!.textContent).toBe('Reload');
});

it("hides its own text from the frame that names another entry until that one's page is there", async () => {
  load();
  await mount('/globals/g_title00001');
  const hidden = () => host.querySelector('article')!.hasAttribute('data-other-entry');
  const name = (target: string | undefined) =>
    act(async () => useSteppingActivity.setState({ target }));
  /** What the rule in TooltipPage.module.scss leaves on screen (the textarea is the mocked editor). */
  const shown = () => {
    const copy = host.cloneNode(true) as HTMLElement;
    const gone = '[data-other-entry] :is([data-entry-text], textarea), .sr-only, h1';
    for (const node of copy.querySelectorAll(gone)) node.remove();
    return copy.textContent;
  };
  expect(hidden()).toBe(false);
  expect(shown()).toContain('Reload');
  await name('/globals/g_title00001?lang=en');
  expect(hidden()).toBe(false);
  await name('/globals/g_damage0001?lang=en');
  expect(hidden()).toBe(true);
  // The preview's own name goes too; the controls stay.
  expect(shown()).not.toContain('Reload');
  expect(shown()).toContain('Filter usages');
  await act(async () => navigate('/globals/g_title00001?tab=translations'));
  expect(hidden()).toBe(true);
  expect(button('German').closest('[data-entry-text]')).toBeNull();
  expect(shown()).not.toMatch(/Reload|Missing|Current/);
  await act(async () => navigate('/globals/g_damage0001?lang=en'));
  expect(host.querySelector('h1')!.textContent).not.toBe('Reload');
  expect(hidden()).toBe(false);
  // A step onto a tooltip.
  await name('/t/20');
  expect(hidden()).toBe(true);
  await name(undefined);
  expect(hidden()).toBe(false);
});

it('opens an export body at hash 1 and preserves its draft through typing and discard', async () => {
  const entries = catalogue();
  const entry = entries[0];
  entry.kind = 'exports';
  entry.name = 'anti_barrier';
  entry.definitions.en!.body = 'Disrupts Barrier Champions.';
  for (const definition of Object.values(entry.definitions)) {
    definition.provenance!.hash = 1;
    definition.provenance!.path = 'tooltips/1.json';
  }
  load(entries);
  await mount(`/globals/${entry.id}`);
  expect(host.querySelector('h1')!.textContent).toBe('anti_barrier');
  expect(host.textContent).toContain('Export');
  expect(host.querySelector('textarea')!.value).toBe(entry.definitions.en!.body);
  await act(async () => change('New export body'));
  expect(host.querySelector('[aria-label="Unsaved draft"]')).not.toBeNull();
  await discard();
  expect(host.querySelector('textarea')!.value).toBe(entry.definitions.en!.body);
  await act(async () => button('Actions').click());
  await act(async () => button('Create global').click());
  expect(
    [...document.querySelectorAll('option')].some(
      (option) => option.value === 'exports' && option.textContent === 'Export',
    ),
  ).toBe(true);
  await act(async () => button('Cancel').click());
  expect(host.querySelector('textarea')!.value).toBe(entry.definitions.en!.body);
});

it('starts another global at the top of an open phone tab', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 700px)',
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  let at = 0;
  vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => at);
  vi.stubGlobal('scrollTo', (_x: number, y: number) => (at = y));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ width: 390, left: 0, top: -at }) as DOMRect,
  );
  load();
  await mount('/globals/g_title00001');
  const tab = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find(
    (node) => node.textContent === 'Details',
  )!;
  await act(async () => tab.click());
  at = 400;
  await act(async () => navigate('/globals/g_damage0001'));
  expect(tab.getAttribute('aria-selected')).toBe('true');
  expect(at).toBe(0);
});

it('says why the globals are missing and offers a reload', async () => {
  load();
  const data = useDataStore.getState().data!;
  const reload = vi.fn();
  useDataStore.setState({
    data: { ...data, bundle: { ...data.bundle, globals: null } } as unknown as EditorData,
    load: reload,
  });
  await mount('/globals/g_title00001');
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('unavailable');
  await act(async () => button('Retry').click());
  expect(reload).toHaveBeenCalledExactlyOnceWith({ background: true });
});

describe('a translation of a global', () => {
  const newer = '2026-02-01T00:00:00Z';
  const outdated = () => {
    const entries = catalogue();
    const { en } = entries[0]!.definitions;
    entries[0]!.definitions.de = { ...en!, body: '15 %', sourceUpdatedAt: en!.updatedAt };
    entries[0]!.definitions.en = { ...en!, updatedAt: newer };
    return entries;
  };
  const translator: GlobalActor = { role: 'translator', languages: ['de'] };
  const banner = () => host.querySelector('[data-translation-row]')?.textContent;

  it('is marked as still correct like a tooltip, until the save, and can be undone', async () => {
    load(outdated());
    await mount('/globals/g_damage0001?lang=de', undefined, translator);
    expect(banner()).toContain('English changed since this translation');
    await act(async () => button('Still correct').click());
    expect(drafts().g_damage0001).toMatchObject({
      translationRevisions: { de: { commit: fixtureHead(1), sourceUpdatedAt: newer } },
    });
    expect(banner()).toContain('Marked as still correct');
    await act(async () => button('Undo').click());
    expect(drafts()).toEqual({});
    // Typing replaces the mark.
    await act(async () => button('Still correct').click());
    await act(async () => change('16 %'));
    expect(drafts().g_damage0001!.translationRevisions).toBeUndefined();
    expect(banner()).toBe('');
  });

  it('asks again when English changed after the mark', async () => {
    load(outdated());
    await mount('/globals/g_damage0001?lang=de', undefined, translator);
    await act(async () => button('Still correct').click());
    const entries = outdated();
    entries[0]!.definitions.en = {
      ...entries[0]!.definitions.en!,
      body: '20%',
      updatedAt: '2026-02-02T00:00:00Z',
    };
    await act(async () => load(entries));
    expect(banner()).toContain('English changed since this translation');
  });

  it('is offered to nobody without the language, and not for English', async () => {
    load(outdated());
    await mount('/globals/g_damage0001?lang=de', undefined, { role: 'editor', languages: [] });
    expect(banner()).toContain('English changed');
    expect(banner()).not.toContain('Still correct');
    await act(async () => navigate('/globals/g_damage0001?lang=en'));
    expect(banner()).toBeUndefined();
  });

  it('says that it is missing, and waits for an English text', async () => {
    load();
    await mount('/globals/g_title00001?lang=de', undefined, translator);
    expect(host.textContent).toContain('Not translated yet.');
    const [first, second] = catalogue();
    second!.definitions = { fr: second!.definitions.en! };
    await act(async () => load([first!, second!]));
    expect(host.textContent).toContain('Read-only');
  });
});

it('gives a translator no way to create or remove a global', async () => {
  const entries = catalogue();
  const entry = entries[0]!;
  entry.definitions.de = { ...entry.definitions.en! };
  load(entries);
  const open = async (lang: string) => {
    await mount(`/globals/${entry.id}?lang=${lang}`, undefined, {
      role: 'translator',
      languages: ['de'],
    });
    const found = [...document.querySelectorAll('button')].find((n) => n.textContent === 'Actions');
    await act(async () => found?.click());
    const labels = [...document.querySelectorAll('[role="dialog"] button')].map(
      (n) => n.textContent,
    );
    await act(async () => root!.unmount());
    host.remove();
    return labels;
  };
  // A global comes and goes in English only: another language has no action at all.
  expect(await open('de')).toEqual([]);
  expect(await open('en')).toEqual([]);
});

it('keeps an edit as a draft across a remount, and typing back to the saved text leaves none', async () => {
  load();
  await mount('/globals/g_damage0001');
  await act(async () => change('LOCAL 20%'));
  expect(drafts().g_damage0001.next.text.en).toMatchObject({
    text: 'LOCAL 20%',
    updatedBy: 'alice',
  });
  await act(async () => root!.unmount());
  host.remove();
  await mount('/globals/g_damage0001');
  expect(host.querySelector('textarea')!.value).toBe('LOCAL 20%');
  expect(host.querySelector('[aria-label="Unsaved draft"]')).not.toBeNull();
  // Globals save with the tooltips: the header has no Save of its own.
  expect([...host.querySelectorAll('button')].map((node) => node.textContent)).not.toContain(
    'Save',
  );
  await act(async () => change('15%'));
  expect(drafts()).toEqual({});
  expect(host.querySelector('[aria-label="Unsaved draft"]')).toBeNull();
});

const type = async (label: string, value: string) => {
  const field = [...document.querySelectorAll('label')]
    .find((node) => node.textContent!.startsWith(label))!
    .querySelector<HTMLInputElement>('input, textarea, select')!;
  await act(async () => {
    const prototype = Object.getPrototypeOf(field);
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(
      new Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
    );
  });
};
const runAction = async (name: string) => {
  await act(async () => button('Actions').click());
  await act(async () => button(name).click());
};
/** The form's own button carries the action's name too. */
const submit = async () =>
  act(async () => {
    document.querySelector<HTMLButtonElement>('form button:not([type="button"])')!.click();
  });

it('creates, renames, and removes as drafts', async () => {
  load();
  await mount('/globals/g_damage0001');
  await runAction('Create global');
  await type('Name', 'Damage');
  await type('Definition body', '30%');
  await submit();
  expect(document.querySelector('form [role="alert"]')?.textContent).toBe(
    'Another global is already named Damage.',
  );
  await type('Name', 'Burst');
  await submit();
  const [id] = Object.keys(drafts());
  expect(path).toBe(`/globals/${id}`);
  expect(drafts()[id]).toMatchObject({
    base: { hash: 2, text: {} },
    next: { hash: 2, custom: { name: 'Burst' }, text: { en: { text: '30%' } } },
  });
  expect(host.querySelector('h1')!.textContent).toBe('Burst');
  expect(host.textContent).toContain('Usages show once this global is saved.');
  // Removing what nobody saved drops the draft and leaves the page.
  await runAction('Remove');
  await submit();
  expect(drafts()).toEqual({});
  expect(path).toBe(`/globals/${catalogue()[0]!.id}`);

  await act(async () => navigate('/globals/g_damage0001'));
  await runAction('Rename');
  await type('Name', 'Harm');
  await submit();
  expect(host.querySelector('h1')!.textContent).toBe('Harm');
  expect(drafts().g_damage0001.next.custom?.name).toBe('Harm');
  await runAction('Remove');
  await submit();
  expect(drafts().g_damage0001.next.archive).toBeTruthy();
  expect(host.textContent).toContain('This global is removed when you save.');
  await act(async () => button('Keep it').click());
  expect(drafts()).toEqual({});
  expect(host.querySelector('h1')!.textContent).toBe('Damage');
});

it('goes to the first global by its own address, so the header names it', async () => {
  load();
  await mount('/globals?lang=de');
  expect(path).toBe(`/globals/${catalogue()[0]!.id}?lang=de`);
});

it('loads the usages after going on from /globals, also without idle callbacks', async () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private seen: (entries: unknown[]) => void) {}
      observe() {
        this.seen([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
  load();
  // One component for both addresses, as in the app: it stays mounted through the redirect.
  function Page() {
    return (
      <GlobalEntryWorkspace
        actor={{ role: 'maintainer', languages: [] }}
        entryId={useParams().id ?? ''}
      />
    );
  }
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <MemoryRouter initialEntries={['/globals']}>
        <Routes>
          <Route path="/globals" element={<Page />} />
          <Route path="/globals/:id" element={<Page />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
  expect(host.querySelector('h1')).not.toBeNull();
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.textContent).not.toContain('Finding usages…');
  });
});

it('keeps what was typed for a new global until Cancel', async () => {
  load();
  await mount('/globals/g_damage0001');
  const fields = () =>
    [...document.querySelectorAll<HTMLInputElement>('form input, form textarea')].map(
      (field) => field.value,
    );
  await runAction('Create global');
  await type('Name', 'Burst');
  await type('Definition body', '30%');
  await act(async () => {
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
  expect(document.querySelector('form')).toBeNull();
  await runAction('Rename');
  expect(fields()).toEqual(['Damage']);
  await act(async () => button('Cancel').click());
  await runAction('Create global');
  expect(fields()).toEqual(['Burst', '30%']);
  await act(async () => button('Cancel').click());
  await runAction('Create global');
  expect(fields()).toEqual(['', '']);
});

it('keeps it, and is closed again, when the phone closes the tools around it', async () => {
  let setShown: (value: boolean) => void;
  function Tools() {
    const [shown, set] = useState(true);
    const [open, setOpen] = useState(false);
    const [created, setCreated] = useState(emptyGlobal);
    setShown = set;
    return (
      <>
        <output>{open ? 'open' : 'closed'}</output>
        {shown && (
          <GlobalActions
            open={open}
            onOpenChange={setOpen}
            created={created}
            onCreatedChange={setCreated}
            disabled={false}
            allowed={{ create: true, rename: false, remove: false, 'remove-language': false }}
            unsaved={false}
            nameTaken={() => false}
            onCreate={() => {}}
            onRename={() => {}}
            onRemove={() => {}}
            onRemoveLanguage={() => {}}
          />
        )}
      </>
    );
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Tools />));
  await runAction('Create global');
  await type('Name', 'Burst');
  expect(host.querySelector('output')!.textContent).toBe('open');
  await act(async () => setShown(false));
  expect(host.querySelector('output')!.textContent).toBe('closed');
  await act(async () => setShown(true));
  await runAction('Create global');
  expect(document.querySelector<HTMLInputElement>('form input')!.value).toBe('Burst');
});

it.each([
  ['maintainer', ['Create global', 'Rename', 'Remove', 'Remove English']],
  ['editor', ['Create global', 'Rename']],
  ['trial', ['Create global']],
] as const)('offers a %s only what their role may do', async (role, expected) => {
  load();
  await mount('/globals/g_damage0001', undefined, { role, languages: [] });
  await act(async () => button('Actions').click());
  expect(
    [...document.querySelectorAll('[role="dialog"] button')].map((node) => node.textContent),
  ).toEqual(expected);
});

it('restores an older version into the draft; saving stays an ordinary edit', async () => {
  const older = catalogue()[0];
  older.definitions.en!.body = '10%';
  const reader = {
    history: vi.fn<GlobalHistoryReader['history']>().mockResolvedValue({
      kind: 'ok',
      value: {
        head: fixtureHead(1),
        page: 1,
        commits: [
          {
            commit: 'c'.repeat(40),
            author: 'Someone',
            login: 'someone',
            avatar: null,
            date: '2026-01-01T00:00:00Z',
            message: 'Save global entry with Sync pending cause',
          },
        ],
      },
    }),
    historyVersion: vi.fn<GlobalHistoryReader['historyVersion']>().mockResolvedValue({
      kind: 'ok',
      value: { head: fixtureHead(1), commit: 'c'.repeat(40), entry: older },
    }),
  };
  load();
  await mount('/globals/g_damage0001?tab=history', reader);
  expect(reader.history).toHaveBeenCalledWith('g_damage0001', 1);
  expect(host.textContent).toContain('Save global entry with Sync pending cause, someone');
  expect(host.textContent).not.toContain('Older versions');
  // The preview column has its own (disabled) Compare view; this is the history entry's.
  const compare = [
    ...document.querySelectorAll('[aria-label="Global usages and translations"] button'),
  ].find((node) => node.textContent === 'Compare') as HTMLButtonElement;
  await act(async () => compare.click());
  expect(reader.historyVersion).toHaveBeenCalledWith('g_damage0001', 'c'.repeat(40));
  await act(async () => button('Restore into draft').click());
  expect(host.querySelector('textarea')!.value).toBe('10%');
  expect(host.querySelector('[aria-label="Unsaved draft"]')).not.toBeNull();
});

it('lists the tooltips an unedited global is used by, once per alias group, and opens them', async () => {
  const text = (hash: number, value: string) => ({
    hash,
    text: { en: { text: value } },
    associated: [],
  });
  const item = (hash: number, name: string) => ({ hash, name, icon: '', categoryId: 'perk' });
  load(
    catalogue(),
    {
      items: {
        30: item(30, 'Rampage'),
        31: item(31, 'Rampage copy'),
        32: item(32, 'Outlaw'),
        34: item(34, 'Kill Clip'),
      },
      aliases: { 31: { to: 30, kind: 'sandbox' } },
    },
    {
      2: text(2, 'var Damage = 10%'),
      30: text(30, 'Deals #Damage more.'),
      32: text(32, 'Reloads #{Damage}x faster.'),
      34: text(34, 'Intro\nimport main from 31'),
    },
  );
  await mount('/globals/g_damage0001');
  const tab = host.querySelector('[aria-label="Global pane"] [aria-selected="true"]')!;
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(tab.textContent).toBe('Usages 3');
  });
  // The count goes with this global's text; the tab stays.
  expect(tab.querySelector('[data-entry-text]')!.textContent).toBe(' 3');
  // One Usages place: the pane tab carries the count; the left column has no Usages row.
  expect(host.querySelector('[aria-label="Show usages"]')).toBeNull();
  expect(host.textContent).not.toContain('Usages:');
  const rows = [...host.querySelectorAll('[data-global-usage]')];
  expect(rows.map((row) => row.textContent)).toEqual([
    'Kill ClipOther: perk · English · Through import main from Rampage copy',
    'OutlawOther: perk · English · Direct',
    'RampageOther: perk · English · Direct · 2 items',
  ]);
  // Enter (a link's activation) opens the tooltip in the editor.
  const link = rows[2].querySelector('a')!;
  expect(link.getAttribute('href')).toBe('/t/30?lang=en&variant=30&line=1');
  await act(async () => link.click());
  expect(path).toBe('/t/30?lang=en&variant=30&line=1');
});

it('says when a global is not used by any tooltip', async () => {
  load(catalogue(), {}, { 2: { hash: 2, text: { en: { text: '' } }, associated: [] } });
  await mount('/globals/g_title00001');
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.textContent).toContain('Not used by any tooltip.');
  });
});
it.each([true, false])(
  'keeps viewed usages current across saves and refresh (artifact %s)',
  async (withArtifact) => {
    const snapshot = structuredClone(globalFixtureSnapshot);
    const [damage, title] = snapshot.entries;
    const empty = { globals: [], tooltips: [] };
    const data = {
      items: {},
      categories: [],
      aliases: {},
      bundle: {
        sourceCommit: snapshot.head,
        generatedAt: '2026-01-01T00:00:00Z',
        tooltips: {
          30: { hash: 30, text: { en: { text: '#Damage' } }, associated: [] },
          31: {
            hash: 31,
            text: { en: { text: '<title Reload [Reload] />' } },
            associated: [],
          },
        },
        globals: {
          entries: snapshot.entries,
        },
      },
    } as unknown as EditorData;
    const publish = (
      value: EditorData,
      rows = bundleGlobalUsages(value, value.bundle.globals!.entries),
    ) => {
      value.bundledUsageInputs = {
        bundle: value.bundle,
        aliases: value.aliases,
        items: value.items,
      };
      const { items, aliases } = globalUsageStampInputs(value.items, value.aliases, undefined);
      const digest = (text: string) => createHash('sha256').update(text).digest('hex');
      return {
        stamp: {
          version: 1,
          sourceCommit: value.bundle.sourceCommit,
          itemsHash: digest(items),
          aliasesHash: digest(aliases),
        },
        usages: rows,
      };
    };
    let artifact = publish(data);
    vi.stubGlobal('crypto', webcrypto);
    const fetchArtifact = vi.fn(async (url: string) => {
      expect(url).toBe(globalUsagesUrl);
      return withArtifact ? Response.json(artifact) : new Response('', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchArtifact);
    useDataStore.setState({ status: 'ready', data });
    const href = () => host.querySelector('[data-global-usage] a')?.getAttribute('href');
    await mount(`/globals/${damage.id}`);
    const expectHref = (expected: string | undefined) =>
      vi.waitFor(async () => {
        await act(async () => {});
        expect(href()).toBe(expected);
      });
    await expectHref('/t/30?lang=en&variant=30&line=1');
    expect(fetchArtifact).toHaveBeenCalledTimes(1);

    // A: add and remove a tooltip use while the bundled global catalogue still matches.
    const added = { ...data.bundle.tooltips[30], hash: 32 };
    await act(async () => acceptSaved({}, [added], fixtureHead(2)));
    // The artifact stamp is hashed asynchronously, so the rows can settle after the save's act().
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(host.querySelector('[data-global-usage="t:32"] a')?.getAttribute('href')).toBe(
        '/t/32?lang=en&variant=32&line=1',
      );
    });
    await act(async () => acceptSaved({}, [], fixtureHead(3), [32]));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(host.querySelector('[data-global-usage="t:32"]')).toBeNull();
      expect(href()).toBe('/t/30?lang=en&variant=30&line=1');
    });

    let saved = snapshot;
    for (const revision of ['r2', 'r3']) {
      const next = structuredClone(saved);
      next.head = fixtureHead(next.head === snapshot.head ? 2 : 3);
      const entry = next.entries[0];
      entry.revision = revision;
      entry.definitions.en!.body = `Saved ${revision}`;
      await act(async () => acceptSaved({}, [], next.head, [], undefined, [entry]));
      expect(host.querySelector('textarea')!.value).toBe(`Saved ${revision}`);
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(href()).toBe('/t/30?lang=en&variant=30&line=1');
      });
      saved = next;
    }
    await act(async () => navigate(`/globals/${title.id}`));
    await expectHref('/t/31?lang=en&variant=31&line=1');
    await act(async () => navigate(`/globals/${damage.id}`));

    // The existing save overlay replaces tooltips independently of the globals catalogue.
    await act(async () => applyHeadToData(30, null));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(host.textContent).toContain('Not used by any tooltip.');
      expect(href()).toBeUndefined();
    });
    await act(async () => applyHeadToData(30, data.bundle.tooltips[30]));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(href()).toBe('/t/30?lang=en&variant=30&line=1');
    });

    // A refresh catches up with the saves, with one tooltip now absent from editor-data.
    const refreshed = {
      ...data,
      bundle: {
        ...data.bundle,
        sourceCommit: saved.head,
        tooltips: { 31: data.bundle.tooltips[31] },
        globals: { ...data.bundle.globals!, entries: saved.entries },
      },
    };
    artifact = publish(refreshed);
    expect(artifact.usages[damage.id]).toEqual(empty);
    const beforeRefresh = fetchArtifact.mock.calls.length;
    await act(async () => useDataStore.setState({ data: refreshed }));
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(host.textContent).toContain('Not used by any tooltip.');
    });
    expect(fetchArtifact).toHaveBeenCalledTimes(beforeRefresh + 1);

    // C: another global acquires a direct use and its tooltip acquires a transitive use.
    await act(async () => navigate(`/globals/${title.id}`));
    const changed = structuredClone(saved);
    changed.head = fixtureHead(4);
    changed.entries[1].revision = 'r2';
    changed.entries[1].definitions.en!.body = 'Reloads with #Damage';
    await act(async () => acceptSaved({}, [], changed.head, [], undefined, [changed.entries[1]]));
    await act(async () => navigate(`/globals/${damage.id}`));
    await vi.waitFor(async () => {
      await act(async () => {});
      const row = host.querySelector(`[data-global-usage="g:${title.id}"] a`);
      expect(row?.getAttribute('href')).toBe(`/globals/${title.id}?lang=en`);
      expect(host.querySelector('[data-global-usage="t:31"]')?.textContent).toContain(
        'Through [Reload]',
      );
    });
  },
);
