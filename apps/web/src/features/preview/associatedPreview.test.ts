// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { editorData, english } from '../../services/save/fixtures.testSupport';
import type { EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { parseMarkup } from '@clarity/core';
vi.mock('@clarity/core', async (original) => {
  const core = await original<typeof import('@clarity/core')>();
  return { ...core, parseMarkup: vi.fn(core.parseMarkup) };
});
const shared = vi.hoisted(() => ({ data: null as EditorData | null }));
vi.mock('../../stores/data', () => ({
  useDataStore: (select: (state: { data: EditorData | null }) => unknown) => select(shared),
}));
import { TooltipPreview } from './TooltipPreview';

afterEach(() => {
  shared.data = null;
});

const toggle = (host: HTMLElement, name: string) =>
  act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.hasAttribute('aria-expanded') && button.textContent === name)!
      .click(),
  );

test('associated tooltips are one line of names until one opens its full description', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = editorData();
  data.bundle.tooltips[123] = {
    ...data.bundle.tooltips[123],
    associated: [
      { hash: 321, kind: 'related' as const },
      { hash: 322, kind: 'key-context' as const },
    ],
  };
  data.items[321] = {
    ...data.items[123],
    hash: 321,
    name: 'Associated',
    definitionType: 'DestinyTraitDefinition',
  };
  data.items[322] = { ...data.items[123], hash: 322, name: 'Second' };
  data.bundle.tooltips[321] = {
    hash: 321,
    associated: [],
    text: { de: { ...english, text: '<weapons Sword>\nBody\n</weapons>' } },
  };
  data.bundle.tooltips[322] = { hash: 322, associated: [], text: { en: english } };
  data.bundle.tooltips[123].associated.push({ hash: 323, kind: 'key-context' });
  data.items[323] = { ...data.items[123], hash: 323, name: 'Dormant' };
  data.bundle.tooltips[323] = { hash: 323, associated: [], text: {} };
  shared.data = data;
  const element = createElement(
    MemoryRouter,
    {},
    createElement(TooltipPreview, {
      text: 'Main',
      lang: 'de',
      name: 'Parent',
      tooltipHash: 123,
      globals: { variables: '', titles: '' },
    }),
  );
  const html = renderToStaticMarkup(element);
  expect(html).toContain('Associated tooltip previews');
  expect(html).toContain('Baut auf:');
  expect(html).toContain('Verweise:');
  expect(html).toContain('Associated');
  expect(html).toContain('Second');
  expect(html).toContain('Dormant');
  // Closed: names only, no description.
  expect(html).not.toContain('Body');
  const englishHtml = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      {},
      createElement(TooltipPreview, {
        text: 'Main',
        lang: 'en',
        name: 'Parent',
        tooltipHash: 123,
        globals: { variables: '', titles: '' },
      }),
    ),
  );
  expect(englishHtml).toMatch(/Builds on:[\s\S]*Second[\s\S]*References:[\s\S]*Associated/);
  expect(englishHtml).not.toMatch(/Key context:|Related:/);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(element));
    expect(host.querySelector('a[href*="manifest.d2clarity.com"]')).toBeNull();
    await toggle(host, 'Associated');
    expect(host.textContent).toContain('Sword');
    expect(host.textContent).toContain('Body');
    expect(host.querySelector('select')).toBeNull();
    expect(host.querySelector('[aria-expanded="true"]')?.textContent).toBe('Associated');
    // The open preview links to the tooltip itself.
    expect(
      [...host.querySelectorAll('a')].find((link) => link.textContent === 'Open Associated'),
    ).toBeDefined();
    expect(
      host.querySelector('[data-associated="321"] a[target="_blank"]')?.getAttribute('href'),
    ).toBe('https://manifest.d2clarity.com/#/i/Trait:321');
    // One open at a time.
    await toggle(host, 'Second');
    expect(host.textContent).not.toContain('Body');
    expect(host.textContent).toContain('No German text yet.');
    expect(
      host.querySelector('[data-associated="322"] a[target="_blank"]')?.getAttribute('href'),
    ).toBe('https://manifest.d2clarity.com/#/i/InventoryItem:322');
    await toggle(host, 'Second');
    expect(host.querySelector('[data-associated]')).toBeNull();
    expect(host.querySelector('[aria-expanded="true"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('Chill Clip previews textless Builds on and References targets alongside written entries', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const chillClip = 2978966579;
  const slow = 4239423954;
  const whisper = 3469412969;
  const freeze = 2968599152;
  const data = editorData();
  for (const [hash, name] of [
    [chillClip, 'Chill Clip'],
    [slow, 'Slow'],
    [whisper, 'Whisper of Durance'],
    [freeze, 'Freeze'],
  ] as const) {
    data.items[hash] = { ...data.items[123], hash, name, inGameDescription: 'Manifest fallback' };
  }
  const source = { ...data.bundle.tooltips[123], hash: chillClip };
  const written = { ...english, text: 'Slow you apply to targets lasts longer.' };
  const freezeSource = { hash: freeze, associated: [], text: { en: written } };
  data.bundle.tooltips[chillClip] = source;
  data.bundle.tooltips[whisper] = { hash: whisper, associated: [], text: { en: written } };
  data.bundle.tooltips[freeze] = freezeSource;
  shared.data = data;
  const original = useDraftStore.getState();
  useDraftStore.setState({
    drafts: {
      [chillClip]: {
        base: source,
        next: {
          ...source,
          associated: [
            { hash: slow, kind: 'key-context' },
            { hash: whisper, kind: 'key-context' },
            { hash: freeze, kind: 'related' },
          ],
        },
      },
      [freeze]: {
        base: freezeSource,
        next: { ...freezeSource, text: { en: { ...english, text: ' \n ' } } },
      },
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(
          MemoryRouter,
          {},
          createElement(TooltipPreview, {
            text: 'Direct Hits apply Slow Stacks, with Whisper of Durance extending the duration.',
            lang: 'en',
            name: 'Chill Clip',
            tooltipHash: chillClip,
            globals: { variables: '', titles: '' },
          }),
        ),
      ),
    );
    const section = host.querySelector('[aria-label="Associated tooltip previews"]')!;
    expect([...section.querySelectorAll('ul')].map((group) => group.textContent)).toEqual([
      'Builds on:SlowWhisper of Durance',
      'References:Freeze',
    ]);
    await toggle(host, 'Slow');
    const slowDetails = section.querySelector(`[data-associated="${slow}"]`)!;
    expect(slowDetails.textContent).toContain('No English text yet.');
    expect(slowDetails.querySelector(`a[href="/t/${slow}"]`)?.textContent).toBe('Open Slow');
    expect(slowDetails.textContent).not.toContain('Manifest fallback');

    await toggle(host, 'Whisper of Durance');
    expect(section.querySelector(`[data-associated="${whisper}"]`)?.textContent).toContain(
      written.text,
    );

    await toggle(host, 'Freeze');
    const freezeDetails = section.querySelector(`[data-associated="${freeze}"]`)!;
    expect(freezeDetails.textContent).toContain('No English text yet.');
    expect(freezeDetails.textContent).not.toContain(written.text);
    expect(freezeDetails.textContent).not.toContain('Manifest fallback');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useDraftStore.setState(original);
  }
});

test('typing leaves associated previews alone while their own text and membership stay live', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const original = useDraftStore.getState();
  const data = editorData();
  const parent = {
    ...data.bundle.tooltips[123],
    associated: [{ hash: 321, kind: 'related' as const }],
  };
  const related = {
    hash: 321,
    associated: [],
    text: { en: { ...english, text: 'Associated body' } },
  };
  data.bundle.tooltips[123] = parent;
  data.bundle.tooltips[321] = related;
  data.items[321] = { ...data.items[123], hash: 321, name: 'Associated' };
  shared.data = data;
  useDraftStore.setState({ drafts: {} });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        createElement(
          MemoryRouter,
          {},
          createElement(TooltipPreview, {
            text: 'Parent body',
            lang: 'en',
            name: 'Parent',
            tooltipHash: 123,
            globals: { variables: '', titles: '' },
          }),
        ),
      ),
    );
    await toggle(host, 'Associated');
    expect(host.textContent).toContain('Associated body');
    vi.mocked(parseMarkup).mockClear();
    await act(async () =>
      useDraftStore.setState({
        drafts: {
          123: {
            base: parent,
            next: { ...parent, text: { en: { ...english, text: 'Parent typed' } } },
          },
        },
      }),
    );
    expect(parseMarkup).not.toHaveBeenCalled();
    await act(async () =>
      useDraftStore.setState({
        drafts: {
          ...useDraftStore.getState().drafts,
          321: {
            base: related,
            next: { ...related, text: { en: { ...english, text: 'Updated related body' } } },
          },
        },
      }),
    );
    expect(host.textContent).toContain('Updated related body');
    await act(async () =>
      useDraftStore.setState({
        drafts: {
          ...useDraftStore.getState().drafts,
          123: { base: parent, next: { ...parent, associated: [] } },
        },
      }),
    );
    expect(host.querySelector('[aria-label="Associated tooltip previews"]')).toBeNull();
    // Added back, it starts closed: the open one was forgotten when it left the list.
    await act(async () =>
      useDraftStore.setState({
        drafts: {
          ...useDraftStore.getState().drafts,
          123: {
            base: parent,
            next: { ...parent, associated: [{ hash: 321, kind: 'related' as const }] },
          },
        },
      }),
    );
    expect(host.querySelector('[aria-label="Associated tooltip previews"]')).not.toBeNull();
    expect(host.querySelector('[data-associated]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useDraftStore.setState(original);
  }
});

test("an enhanced version without associations of its own shows its base's", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = editorData();
  for (const [hash, name] of [
    [500, 'Rapid Hit'],
    [501, 'Rapid Hit Enhanced'],
    [502, 'Weaken'],
    [503, 'Radiant'],
  ] as const)
    data.items[hash] = { ...data.items[123], hash, name };
  data.bundle.tooltips[500] = {
    hash: 500,
    associated: [{ hash: 502, kind: 'key-context' }],
    text: { en: english },
  };
  data.bundle.tooltips[501] = { hash: 501, associated: [], text: { en: english } };
  shared.data = data;
  const lines = (tooltipHash: number) => {
    const host = document.createElement('div');
    host.innerHTML = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        {},
        createElement(TooltipPreview, {
          text: 'Text',
          lang: 'en',
          name: 'Rapid Hit',
          tooltipHash,
          identityHash: 500,
          globals: { variables: '', titles: '' },
        }),
      ),
    );
    return [...host.querySelectorAll('[aria-label="Associated tooltip previews"] ul')].map(
      (group) => group.textContent,
    );
  };
  expect(lines(500)).toEqual(['Builds on:Weaken']);
  expect(lines(501)).toEqual(['Builds on:Weaken']);
  // Its own list wins, as it does in the text it is saved with.
  data.bundle.tooltips[501].associated.push({ hash: 503, kind: 'related' });
  expect(lines(501)).toEqual(['References:Radiant']);
});
