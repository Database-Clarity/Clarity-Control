// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ListRow, QueueList } from './QueueList';
import { settleMs } from './useChangeSizes';
import type { Tooltip } from '@clarity/core';
import { ChangeCount, TranslationsPage } from './TranslationsPage';
import type { ChangeSize } from './changeSize';
import { translationIndex } from './queue';
import { useAuthStore } from '../../stores/auth';
import { type EditorData, useDataStore } from '../../stores/data';
import type { User } from '../../services/api';

describe("QueueList", () => {
it('reports the rows in view once it rests, and draws only the rows a scroll brings in', async () => {
  vi.useFakeTimers();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const rows = Array.from({ length: 1000 }, (_, i) => ({ hash: i, key: String(i), name: `Row ${i}` }));
  const seen: string[][] = [];
  const onVisible = (visible: readonly ListRow[]) => void seen.push(visible.map(({ key }) => key));
  const linkTo = (row: ListRow) => ({ to: `/t/${row.hash}`, state: null });
  let drawn = 0;
  const secondary = () => {
    drawn++;
    return '';
  };
  const rowState = () => ({ text: '', state: '' });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <QueueList {...{ rows, linkTo, onVisible, secondary, rowState }} signature="s" label="Rows" />
      </MemoryRouter>,
    ),
  );
  const list = host.querySelector<HTMLElement>('ul')!.parentElement!;
  const mounted = host.querySelectorAll('li').length;
  drawn = 0;
  for (let row = 1; row <= 40; row++)
    await act(async () => {
      list.scrollTop = row * 32;
      list.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(16);
    });
  // Forty rows came in at the bottom (each asks for its second column twice), and none was redrawn.
  expect(drawn / 2).toBeLessThanOrEqual(40 + 8 + 4);
  expect(host.querySelectorAll('li').length).toBeLessThanOrEqual(mounted + 24);
  expect(seen).toEqual([]);
  await act(async () => vi.advanceTimersByTime(settleMs));
  expect(seen).toHaveLength(1);
  expect(seen[0]![0]).toBe('40');
  // Away and back before it rests: the same rows are not reported again.
  for (const row of [42, 40])
    await act(async () => {
      list.scrollTop = row * 32;
      list.dispatchEvent(new Event('scroll'));
    });
  await act(async () => vi.advanceTimersByTime(settleMs));
  expect(seen).toHaveLength(1);
  await act(async () => root.unmount());
  expect(seen.at(-1)).toEqual([]);
  host.remove();
  vi.useRealTimers();
});

it('keeps every row in view when the window gets lower after a scroll', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const watchers: { callback: ResizeObserverCallback; targets: Element[] }[] = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      targets: Element[] = [];
      constructor(callback: ResizeObserverCallback) {
        watchers.push({ callback, targets: this.targets });
      }
      observe(target: Element) {
        this.targets.push(target);
      }
      disconnect() {}
    },
  );
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const rows = Array.from({ length: 36 }, (_, i) => ({ hash: i, key: String(i), name: `Row ${i}` }));
  await act(async () =>
    root.render(
      <MemoryRouter>
        <QueueList<ListRow>
          rows={rows}
          linkTo={(row) => ({ to: `/t/${row.hash}`, state: null })}
          secondary={null}
          rowState={() => ({ text: '', state: '' })}
          signature="lower"
          label="Rows"
        />
      </MemoryRouter>,
    ),
  );
  const list = host.querySelector<HTMLElement>('ul')!.parentElement!;
  const resize = (height: number) =>
    act(async () => {
      for (const { callback, targets } of watchers)
        callback(
          targets.map((target) => ({ target, contentRect: { height: target === list ? height : 32 } })) as never,
          null as never,
        );
    });
  await resize(25 * 32);
  await act(async () => {
    list.scrollTop = 11 * 32;
    list.dispatchEvent(new Event('scroll'));
  });
  await resize(16 * 32);
  const mounted = [...host.querySelectorAll<HTMLElement>('li')].map((row) => Number(row.dataset.index));
  for (let row = 11; row < 27; row++) expect(mounted).toContain(row);
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});


it('keeps the selection on the same id after live shrink and reorder (F5)', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const rows = [1, 2, 3].map((hash) => ({ hash, key: String(hash), name: String(hash) }));
  const show = (rows: ListRow[], secondary: ((row: ListRow) => string) | null = () => '') =>
    act(async () =>
      root.render(
        <MemoryRouter>
          <QueueList
            rows={rows}
            signature="same-filter"
            label="Rows"
            linkTo={(row) => ({ to: `/t/${row.hash}`, state: null })}
            secondary={secondary}
            rowState={() => ({ text: '', state: '' })}
          />
        </MemoryRouter>,
      ),
    );
  try {
    await show(rows);
    await act(async () => host.querySelectorAll<HTMLAnchorElement>('a')[2]!.focus());
    expect(host.querySelector('a[data-selected]')?.getAttribute('href')).toBe('/t/3');
    await show(rows.slice(0, 2));
    expect(host.querySelector('a[data-selected]')?.getAttribute('href')).toBe('/t/2');
    await show([rows[1]!, rows[0]!]);
    expect(host.querySelector('a[data-selected]')?.getAttribute('href')).toBe('/t/2');
    // One category shown: the category column is left out, and nothing above the rows acts on
    // the highlighted entry alone (Add to worklist left Translations, owner 2026-11-30).
    await show(rows, null);
    expect(host.querySelector('li[data-single]')).not.toBeNull();
    expect(host.querySelector('button')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
});

describe("TranslationsPage", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });


const stamp = { updatedBy: 'x' };

function tooltip(hash: number, en: string, de?: { source: string }): Tooltip {
  return {
    hash,
    associated: [],
    text: {
      en: { text: en, updatedAt: '2026-02-01T00:00:00.000Z', ...stamp },
      ...(de
        ? {
            de: {
              text: 'Zwei',
              updatedAt: '2026-01-01T00:00:00.000Z',
              sourceUpdatedAt: de.source,
              ...stamp,
            },
          }
        : {}),
    },
  };
}

const categories = [
  { id: 'perks', label: 'Perks', group: 'Weapons', order: 1 },
  { id: 'mods', label: 'Mods', group: 'Armor', order: 2 },
];

function build(tooltips: Tooltip[], names: Record<number, [string, string]>): EditorData {
  return {
    categories,
    items: Object.fromEntries(
      Object.entries(names).map(([hash, [name, categoryId]]) => [
        hash,
        { hash: Number(hash), name, icon: '', categoryId, inGameDescription: '' },
      ]),
    ),
    aliases: {},
    bundle: {
      sourceCommit: 'abc',
      generatedAt: '2026-02-01T00:00:00Z',
      tooltips: Object.fromEntries(tooltips.map((entry) => [entry.hash, entry])),
      permissions: { users: {} },
      pushed: {},
    },
  };
}

const small = build(
  [
    tooltip(1, 'English one'),
    tooltip(2, 'English two', { source: '2026-01-01T00:00:00.000Z' }),
    tooltip(3, 'English three', { source: '2026-02-01T00:00:00.000Z' }),
    tooltip(4, 'English four'),
  ],
  {
    1: ['Missing Perk', 'perks'],
    2: ['Outdated Perk', 'perks'],
    3: ['Current Perk', 'perks'],
    4: ['Missing Mod', 'mods'],
  },
);

const person = (role: User['role'], languages?: string[]) =>
  ({ login: 'person', role, languages }) as unknown as User;


let host: HTMLDivElement;

let root: Root;

let navigate: ReturnType<typeof useNavigate>;

let location: ReturnType<typeof useLocation>;


function Probe() {
  navigate = useNavigate();
  location = useLocation();
  return null;
}

let mounts = 0;

async function mount(path: string, user: User | null, data: EditorData = small) {
  useDataStore.setState({ status: 'ready', data });
  useAuthStore.setState({ user, loading: false });
  await act(async () =>
    root.render(
      <MemoryRouter key={mounts++} initialEntries={[path]}>
        <Probe />
        <Routes>
          <Route path="/translations" element={<TranslationsPage />} />
          <Route path="/t/:hash" element={<p>Editor</p>} />
        </Routes>
      </MemoryRouter>,
    ),
  );
}

const rows = () => [...host.querySelectorAll<HTMLAnchorElement>('li[data-index] a')];

const names = () => rows().map((row) => row.querySelector('span')?.textContent);

const press = (target: Element, key: string) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });


beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useAuthStore.setState({ user: null, loading: false });
});


describe('TranslationsPage queue', () => {
  it('offers snippet translations only to maintainers and the chosen language manager', async () => {
    const manager = (lang: 'de' | 'fr') => ({
      ...person('translator', ['de', 'fr']),
      manages: [lang],
    });
    for (const [user, visible] of [
      [person('maintainer'), true],
      [manager('de'), true],
      [manager('fr'), false],
      [person('translator', ['de']), false],
      [person('editor'), false],
      [null, false],
    ] as const) {
      await mount('/translations?lang=de', user);
      expect(
        [...host.querySelectorAll('button')].some((button) =>
          button.textContent?.startsWith('Snippet words'),
        ),
      ).toBe(visible);
    }
  });

  it('returns keyboard focus to the row link when retry replaces an unavailable size', async () => {
    const queued = translationIndex(small).queue('de').slice(0, 1);
    const render = (value: ChangeSize): void =>
      root.render(
        <MemoryRouter>
          <QueueList
            rows={queued}
            signature="retry-size-focus"
            label="Retry translation sizes"
            linkTo={(row) => ({ to: `/t/${row.hash}`, state: null })}
            extra={(row) => (
              <ChangeCount
                value={value}
                identity={row.key}
                name={row.name}
                onRetry={() => render({ count: 0 })}
              />
            )}
          />
        </MemoryRouter>,
      );
    await act(async () => render({ error: 'Offline' }));
    const retry = host.querySelector<HTMLButtonElement>('button')!;
    await act(async () => {
      retry.focus();
      retry.click();
    });
    expect(host.querySelector('button')).toBeNull();
    expect(host.textContent).toContain('0 words');
    expect(document.activeElement).toBe(host.querySelector('li a'));
    expect(host.querySelector('a[data-selected]')).toBe(document.activeElement);
  });

  it('keeps keyboard selection on the same tooltip when learned sizes reorder rows', async () => {
    const queued = translationIndex(small).queue('de');
    const render = async (ordered: typeof queued) =>
      act(async () =>
        root.render(
          <MemoryRouter>
            <QueueList
              rows={ordered}
              signature="learned-size-sort"
              label="Sorted translations"
              linkTo={(row) => ({ to: `/t/${row.hash}`, state: null })}
            />
          </MemoryRouter>,
        ),
      );
    await render(queued);
    const selected = rows()[0]!;
    await act(async () => selected.focus());
    expect(selected.getAttribute('href')).toBe('/t/2');
    await render([queued[1]!, queued[0]!, queued[2]!]);
    expect(host.querySelector('a[data-selected]')).toBe(selected);
    expect(document.activeElement).toBe(selected);
    await press(selected, 'ArrowDown');
    expect(host.querySelector('a[data-selected]')?.getAttribute('href')).toBe('/t/4');
    expect(document.activeElement).toBe(host.querySelector('a[data-selected]'));
  });

  it('opens the maintainer category × language matrix in the list area', async () => {
    await mount('/translations', person('maintainer'));
    const compare = () =>
      [...host.querySelectorAll('button')].find(
        (button) => button.textContent === 'Compare all categories and languages',
      );
    await act(async () => compare()!.click());
    expect(location.search).toBe('?view=matrix');
    const table = host.querySelector('table')!;
    expect(table.querySelector('caption')?.textContent).toBe('Translated / outdated / missing');
    const perks = [...table.querySelectorAll('tbody tr')].find(
      (row) => row.querySelector('th')?.textContent === 'Perks',
    )!;
    expect(perks.querySelector('td')?.textContent).toBe('1 / 1 / 1');
    expect(perks.querySelector('td')?.title).toContain(
      'German: 1 translated, 1 outdated, 1 missing',
    );
    // Picking a language leaves the matrix for that language's list.
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label^="German:"]')!.click(),
    );
    expect(host.querySelector('table')).toBeNull();
    expect(location.search).toBe('?lang=de');
    await mount('/translations', person('editor'));
    expect(compare()).toBeUndefined();
  });

  it('stores sort in history and restores it after opening a row, Back, and Forward', async () => {
    await mount('/translations?lang=de', person('maintainer'));
    const sort = () => host.querySelector<HTMLSelectElement>('[aria-label="Sort translations"]')!;
    await act(async () => {
      sort().value = 'small';
      sort().dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(location.search).toContain('sort=small');
    await act(async () => rows()[0]!.click());
    await act(async () => navigate(-1));
    expect(sort().value).toBe('small');
    await act(async () => navigate(-1));
    expect(sort().value).toBe('default');
    await act(async () => navigate(1));
    expect(sort().value).toBe('small');
  });

  it('lists what needs work in the assigned language and opens the editor in translate mode', async () => {
    await mount('/translations', person('translator', ['de']));
    expect(names()).toEqual(['Outdated Perk', 'Missing Perk', 'Missing Mod']);
    expect(rows().map((row) => row.getAttribute('href'))).toEqual([
      '/t/2?lang=de',
      '/t/1?lang=de',
      '/t/4?lang=de',
    ]);
    const text = host.textContent!;
    expect(text).toContain('Outdated · 31 d');
    expect(text).toContain('Missing');
    expect(text).not.toContain('Current Perk');
    expect(host.querySelector('select option[value="fr"]')).toBeNull();
    expect(host.querySelector('[role=group][aria-label^="Coverage by language"]')).toBeNull();
    expect(host.querySelector('[role=status]')!.textContent).toBe('3 to translate');
    await act(async () => rows()[1]!.click());
    expect(location.pathname).toBe('/t/1');
    expect(location.search).toBe('?lang=de');
  });

  it('scopes a translator to assigned languages and defaults to the first', async () => {
    await mount('/translations', person('translator', ['fr', 'de']));
    const languages = host.querySelector('[role=group][aria-label="Languages"]')!;
    expect(
      [...languages.querySelectorAll('button')].map((button) => button.textContent?.slice(0, 6)),
    ).toEqual(['German', 'French']);
    expect(rows()[0]!.getAttribute('href')).toBe('/t/2?lang=de');
    await mount('/translations?lang=ja', person('translator', ['fr']));
    expect(rows()[0]!.getAttribute('href')).toBe('/t/3?lang=fr');
    expect(host.textContent).toContain('Japanese is not one of your assigned languages');
  });

  it('tells a translator without languages that nothing can be translated', async () => {
    await mount('/translations', person('translator', []));
    expect(host.textContent).toContain('You have no assigned languages');
    expect(rows()).toHaveLength(0);
  });

  it('shows the languages level that picks a language, and goes back to it', async () => {
    const language = (name: string) =>
      host.querySelector<HTMLButtonElement>(
        `[role=group][aria-label="Languages"] button[aria-label^="${name}:"]`,
      )!;
    for (const role of ['maintainer', 'editor'] as const) {
      await mount('/translations', person(role));
      expect(host.textContent).toContain('Pick a language to see its categories.');
      expect(language('German').getAttribute('aria-label')).toBe(
        'German: 1 translated, 1 outdated, 2 missing',
      );
      expect(language('French').getAttribute('aria-label')).toBe(
        'French: 0 translated, 0 outdated, 4 missing',
      );
    }
    await act(async () => language('French').click());
    expect(location.search).toBe('?lang=fr');
    expect(rows().map((row) => row.getAttribute('href'))).toContain('/t/2?lang=fr');
    expect(host.textContent).toContain('0% translated');
    await act(async () =>
      [...host.querySelectorAll('button')]
        .find((button) => button.textContent === '‹ All languages')!
        .click(),
    );
    expect(location.search).toBe('');
    await act(async () => navigate(-1));
    expect(location.search).toBe('?lang=fr');
  });

  it('chooses the category on the left, with its totals, and keeps it on Back', async () => {
    const category = (name: string) =>
      host.querySelector<HTMLButtonElement>(
        `[aria-label="German categories"] button[aria-label^="${name}:"]`,
      )!;
    await mount('/translations?lang=de&cat=mods', person('maintainer'));
    expect(category('Mods').getAttribute('aria-pressed')).toBe('true');
    expect(category('Mods').getAttribute('aria-label')).toBe(
      'Mods: 0 translated, 0 outdated, 1 missing',
    );
    expect(host.querySelector('h2')?.textContent).toBe('Mods');
    await act(async () => category('Perks').click());
    expect(location.search).toBe('?lang=de&cat=perks');
    expect(category('Perks').getAttribute('aria-label')).toBe(
      'Perks: 1 translated, 1 outdated, 1 missing',
    );
    expect(host.textContent).toContain('All 2');
    expect(host.textContent).toContain('Outdated 1');
    expect(host.textContent).toContain('Missing 1');
    expect(host.textContent).toContain('Work through 2');
    // Row -> editor -> Back keeps the category and its totals.
    await act(async () => rows()[0]!.click());
    expect(host.textContent).toContain('Editor');
    await act(async () => navigate(-1));
    expect(location.search).toBe('?lang=de&cat=perks');
    expect(category('Perks').getAttribute('aria-pressed')).toBe('true');
    await act(async () => category('All categories').click());
    expect(location.search).toBe('?lang=de');
    expect(host.textContent).toContain('Work through 3');
  });

  it('keeps fully translated and unknown categories scoped', async () => {
    const done = build(
      [
        tooltip(3, 'English three', { source: '2026-02-01T00:00:00.000Z' }),
        tooltip(4, 'English four'),
      ],
      { 3: ['Current Perk', 'perks'], 4: ['Missing Mod', 'mods'] },
    );
    await mount('/translations?lang=de&cat=perks', person('editor'), done);
    expect(host.textContent).toContain('Nothing to translate in Perks.');
    expect(host.querySelector('button[aria-label^="Perks:"]')!.getAttribute('aria-label')).toBe(
      'Perks: 1 translated, 0 outdated, 0 missing',
    );
    await mount('/translations?lang=de&cat=nope', person('editor'), done);
    expect(host.querySelector('h2')?.textContent).toBe('Unknown category');
    expect(names()).toEqual([]);
  });

  it('gives translators the progress side too', async () => {
    await mount('/translations?cat=perks', person('translator', ['de']));
    expect(host.querySelector('[role=group][aria-label="German progress"]')).not.toBeNull();
    expect(names()).toEqual(['Outdated Perk', 'Missing Perk']);
  });

  it('keeps language and filters in the URL and applies them', async () => {
    await mount('/translations?lang=de&state=missing&cat=mods', person('maintainer'));
    expect(names()).toEqual(['Missing Mod']);
    expect(host.querySelector('[role=status]')!.textContent).toBe('1 of 1');
    const pressed = [...host.querySelectorAll('[aria-pressed=true]')].map((b) => b.textContent);
    expect(pressed).toContain('Missing 1');
    expect(host.textContent).toContain('Outdated 0');
    await mount('/translations?lang=de&q=outdated', person('maintainer'));
    expect(names()).toEqual(['Outdated Perk']);
    await mount('/translations?lang=de&q=nothing', person('maintainer'));
    expect(host.textContent).toContain('No tooltips match these filters.');
    await act(async () =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'Clear filters')!.click(),
    );
    expect(location.search).toBe('?lang=de');
    expect(names()).toHaveLength(3);
  });

  it('says so when there is nothing to translate', async () => {
    const done = build([tooltip(3, 'English three', { source: '2026-02-01T00:00:00.000Z' })], {
      3: ['Current Perk', 'perks'],
    });
    await mount('/translations?lang=de', person('maintainer'), done);
    expect(host.textContent).toContain('Nothing to translate in German.');
  });

  it('moves the selection with the arrow keys, keeping one tab stop', async () => {
    await mount('/translations', person('translator', ['de']));
    const stops = () => rows().filter((row) => row.tabIndex === 0);
    expect(stops()).toHaveLength(1);
    expect(stops()[0]!.textContent).toContain('Outdated Perk');
    await press(rows()[0]!, 'ArrowDown');
    expect(stops()[0]!.textContent).toContain('Missing Perk');
    expect(document.activeElement).toBe(stops()[0]);
    await press(document.activeElement!, 'End');
    expect(stops()[0]!.textContent).toContain('Missing Mod');
    await press(document.activeElement!, 'ArrowDown');
    expect(stops()[0]!.textContent).toContain('Missing Mod');
    await press(document.activeElement!, 'Home');
    expect(stops()[0]!.textContent).toContain('Outdated Perk');
    await press(document.activeElement!, 'ArrowUp');
    expect(stops()[0]!.textContent).toContain('Outdated Perk');
  });

  it('opens the first match with Enter in the filter field', async () => {
    await mount('/translations?lang=de', person('translator', ['de']));
    const input = host.querySelector<HTMLInputElement>('input[type=search]')!;
    await press(input, 'Enter');
    expect(location.pathname).toBe('/t/2');
  });

  it('keeps focus and every typed character in the filter while the list refilters', async () => {
    const many = build(
      Array.from({ length: 300 }, (_, i) => tooltip(100 + i, `English ${i}`)),
      Object.fromEntries(
        Array.from({ length: 300 }, (_, i) => [
          100 + i,
          [`Tooltip ${String(i).padStart(3, '0')}`, 'perks'],
        ]),
      ),
    );
    await mount('/translations', person('translator', ['de']), many);
    const input = host.querySelector<HTMLInputElement>('input[type=search]')!;
    act(() => input.focus());
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    let typed = '';
    for (const character of 'tooltip 02') {
      typed += character;
      await act(async () => {
        setter.call(input, typed);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe(typed);
    }
    expect(names()[0]).toBe('Tooltip 020');
    await press(input, 'Enter');
    expect(location.pathname).toBe('/t/120');
  });

  it('keeps a filter typed just before opening a row when coming Back', async () => {
    const type = async (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await mount('/translations', person('maintainer'));
    const input = () => host.querySelector<HTMLInputElement>('input[type=search]')!;
    // Enter in the field, then Back.
    await type(input(), 'missing mod');
    await press(input(), 'Enter');
    expect(location.pathname).toBe('/t/4');
    await act(async () => void navigate(-1));
    expect(location.search).toContain('q=missing+mod');
    expect(input().value).toBe('missing mod');
    expect(names()).toEqual(['Missing Mod']);
    expect(host.querySelector('a[data-selected]')!.textContent).toContain('Missing Mod');
    // Clicking a row inside the debounce, then Back.
    await type(input(), 'perk');
    await act(async () => rows()[0]!.click());
    expect(location.pathname).toMatch(/^\/t\//);
    await act(async () => void navigate(-1));
    expect(location.search).toContain('q=perk');
    expect(input().value).toBe('perk');
    // A non-first result opened inside the debounce is still the selected row on Back.
    await type(input(), 'perk');
    await type(input(), 'mod');
    await type(input(), '');
    await type(input(), 'e');
    const second = rows()[1]!;
    const label = second.textContent;
    await act(async () => second.click());
    await act(async () => void navigate(-1));
    expect(host.querySelector('a[data-selected]')!.textContent).toBe(label);
  });

  it('selects the first match on Back after Enter, whatever was selected before', async () => {
    const type = async (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      await act(async () => {
        setter.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    await mount('/translations', person('translator', ['de']));
    const input = () => host.querySelector<HTMLInputElement>('input[type=search]')!;
    await type(input(), 'perk');
    const [first, second] = rows().map((row) => row.textContent);
    await act(async () => rows()[1]!.click());
    await act(async () => void navigate(-1));
    expect(host.querySelector('a[data-selected]')!.textContent).toBe(second);
    await press(input(), 'Enter');
    await act(async () => void navigate(-1));
    expect(host.querySelector('a[data-selected]')!.textContent).toBe(first);
    // The filter-Enter destination applies only to that departure.
    await act(async () => rows()[1]!.click());
    await act(async () => void navigate(-1));
    expect(host.querySelector('a[data-selected]')!.textContent).toBe(second);
    expect(document.activeElement).toBe(host.querySelector('a[data-selected]'));
  });

  it('returns from the editor to the same selection and scroll position', async () => {
    const many = build(
      Array.from({ length: 300 }, (_, i) => tooltip(100 + i, `English ${i}`)),
      Object.fromEntries(
        Array.from({ length: 300 }, (_, i) => [
          100 + i,
          [`Tooltip ${String(i).padStart(3, '0')}`, 'perks'],
        ]),
      ),
    );
    await mount('/translations', person('translator', ['de']), many);
    expect(rows().length).toBeLessThan(60);
    act(() => rows()[0]!.focus());
    for (let step = 0; step < 40; step++) await press(document.activeElement!, 'ArrowDown');
    // jsdom has no layout: the key handler moved the window and the selection.
    expect(rows().some((row) => row.textContent?.includes('Tooltip 040'))).toBe(true);
    const selected = host.querySelector('a[data-selected]')!.textContent;
    const scroller = host.querySelector<HTMLElement>('[class*=viewport]')!;
    scroller.scrollTop = 600;
    await act(async () => scroller.dispatchEvent(new Event('scroll')));
    await act(async () =>
      rows()
        .find((row) => row.tabIndex === 0)!
        .click(),
    );
    expect(location.pathname).toMatch(/^\/t\//);
    await act(async () => void navigate(-1));
    expect(location.pathname).toBe('/translations');
    expect(host.querySelector('a[data-selected]')!.textContent).toBe(selected);
    expect(document.activeElement).toBe(host.querySelector('a[data-selected]'));
    expect(host.querySelector<HTMLElement>('[class*=viewport]')!.scrollTop).toBe(600);
    const input = host.querySelector<HTMLInputElement>('input[type=search]')!;
    act(() => input.focus());
    await press(input, 'Enter');
    await act(async () => void navigate(-1));
    expect(host.querySelector('a[data-selected]')!.textContent).toContain('Tooltip 000');
    expect(host.querySelector<HTMLElement>('[class*=viewport]')!.scrollTop).toBe(0);
    expect(document.activeElement).toBe(host.querySelector('a[data-selected]'));
  });

  it('renders a bounded window for a long queue', async () => {
    const count = 2500;
    const long = build(
      Array.from({ length: count }, (_, i) => tooltip(1000 + i, `English ${i}`)),
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [1000 + i, [`Tooltip ${i}`, 'perks']]),
      ),
    );
    await mount('/translations', person('translator', ['de']), long);
    expect(rows().length).toBeLessThan(60);
    expect(host.querySelector('li[data-index]')!.getAttribute('aria-setsize')).toBe(String(count));
    expect(host.querySelector<HTMLElement>('ul[aria-label]')!.style.height).toBe(`${count * 32}px`);
  });
});
});
