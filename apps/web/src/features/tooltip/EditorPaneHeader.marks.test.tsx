// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Marks } from '@clarity/core/marks';
import { marksPage } from '../../../test/marksWire';
import { apiRequest } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { useMarksStore } from '../marks/store';
import { EditorPaneHeader } from './EditorPaneHeader';

vi.mock('../../services/api', () => ({ apiUrl: 'https://api.test', apiRequest: vi.fn() }));
vi.mock('../../services/session', () => ({ sessionToken: () => 'token' }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const at = '2026-11-15T00:00:00Z';
let state: Marks;
let host: HTMLDivElement;
let root: Root;
/** How often the observer started again, each time with a new measurement. */
let passes: number;
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) =>
      element.getAttribute('aria-label') === name || element.textContent?.trim() === name,
  );
const click = (element: HTMLElement | undefined) => act(async () => element!.click());

beforeEach(() => {
  passes = 0;
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      report: (entries: ResizeObserverEntry[]) => void;
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        this.report = callback;
      }
      observe(target: Element) {
        // A real observer reports each new target once, before the next paint (here at once,
        // inside the synchronous act, so the first commit already has it).
        this.report([{ target } as unknown as ResizeObserverEntry]);
      }
      disconnect() {
        passes++;
      }
    },
  );
  // The marks' names are 200px; the compact "Marks (1)" 50px; the line has 100px.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    // The line is 100px; the sizes come from the header's hidden copy of its tools.
    const value = this.querySelector(':scope > [data-tool-fit]')
      ? 100
      : ({ marksLabels: 200, marks: 50, discard: 140 }[this.dataset.copy ?? ''] ?? 0);
    return { width: value, height: 24, top: 0, left: 0, right: value, bottom: 24 } as DOMRect;
  });
  state = {
    types: [{ id: 'contradiction', label: 'Compendium contradiction', colour: 'red', by: 1, at }],
    entries: { 42: [{ type: 'contradiction', note: 'Burst radius', by: 2, at }] },
  };
  useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'maintainer' }, token: 'token' });
  useMarksStore.getState().accept(structuredClone(state));
  vi.mocked(apiRequest).mockImplementation(async (_path, init) => {
    if (init?.method === 'PUT') {
      const change = JSON.parse(init.body as string).change;
      if (change.action === 'unmark') delete state.entries[42];
      if (change.action === 'mark')
        state.entries[42] = [{ type: change.type, note: change.note, by: 1, at }];
      return Response.json({ by: 1, at });
    }
    return Response.json(marksPage(state));
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the compact Marks popover open with Undo when its only mark is resolved', async () => {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <EditorPaneHeader
          lang="en"
          onLanguage={() => {}}
          draft={false}
          saving={false}
          onDiscard={() => {}}
          reason={null}
          onSwitch={() => {}}
          overrides={[]}
          activeOverride={undefined}
          onEditOverride={() => {}}
          onBack={() => {}}
          markHash={42}
        />
      </MemoryRouter>,
    ),
  );
  // The names did not fit: the line shows the count, and More holds nothing.
  const trigger = button('Entry marks')!;
  expect(trigger.textContent).toBe('Marks (1)');
  // Goes with this entry's text while a step names the next one; "Marks" alone is every entry's.
  expect(trigger.matches('[class*="entryControl"]')).toBe(true);
  expect(button('More editor tools')).toBeUndefined();
  await click(trigger);
  await click(button('Resolve Compendium contradiction'));
  expect(useMarksStore.getState().index.get(42)).toBeUndefined();
  expect(trigger.matches('[class*="entryControl"]')).toBe(false);
  // Still open, in place, with Undo (the control was not remounted into More).
  expect(document.querySelector('[data-entry-marks-popup] [data-resolved]')).not.toBeNull();
  expect(button('More editor tools')).toBeUndefined();
  expect(document.activeElement).toBe(button('Undo: restore Compendium contradiction'));
  await click(button('Undo: restore Compendium contradiction'));
  expect(useMarksStore.getState().index.get(42)).toMatchObject([
    { type: 'contradiction', note: 'Burst radius' },
  ]);
  expect(button('Resolve Compendium contradiction')).toBeDefined();
});

it('keeps the Marks popover open when the first mark leaves no room for the button', async () => {
  state.entries = {};
  useMarksStore.getState().accept(structuredClone(state));
  // "Marks" and "Markup tools" fill 90 of the 100px; "Marks (1)" is 20px wider.
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
    this: HTMLElement,
  ) {
    const marks = this.textContent === 'Marks' ? 50 : 70;
    const width = this.querySelector(':scope > [data-tool-fit]')
      ? 100
      : ({ marksLabels: 200, marks, markup: 40 }[this.dataset.copy ?? ''] ?? 0);
    return { width, height: 24, top: 0, left: 0, right: width, bottom: 24 } as DOMRect;
  });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <EditorPaneHeader
          lang="en"
          onLanguage={() => {}}
          draft={false}
          saving={false}
          onDiscard={() => {}}
          reason={null}
          onSwitch={() => {}}
          overrides={[]}
          activeOverride={undefined}
          onEditOverride={() => {}}
          onBack={() => {}}
          markHash={42}
          markup={{ open: false, toggle: () => {} }}
        />
      </MemoryRouter>,
    ),
  );
  expect(button('More editor tools')).toBeUndefined();
  await click(button('Entry marks'));
  const type = document.querySelector<HTMLSelectElement>('[data-focus="mark-type"]')!;
  await act(async () => {
    type.value = 'contradiction';
    type.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click(button('Save mark'));
  expect(useMarksStore.getState().index.get(42)).toHaveLength(1);
  // The popover still shows the new mark; the other tool made room for it.
  expect(button('Resolve Compendium contradiction')).toBeDefined();
  expect(host.querySelector('[data-spill="marks"]')?.textContent).toBe('Marks (1)');
  expect(host.querySelector('[data-spill="markup"]')).toBeNull();
  expect(button('More editor tools')).toBeDefined();
});

it('puts Discard in More where the line has no room, so the first edit adds no row', async () => {
  const discard = vi.fn();
  useMarksStore.getState().accept({ types: [], entries: {} });
  await act(async () =>
    root.render(
      <MemoryRouter>
        <EditorPaneHeader
          lang="en"
          onLanguage={() => {}}
          draft
          saving={false}
          onDiscard={discard}
          reason={null}
          onSwitch={() => {}}
          overrides={[]}
          activeOverride={undefined}
          onEditOverride={() => {}}
          onBack={() => {}}
        />
      </MemoryRouter>,
    ),
  );
  expect(host.querySelector('[data-spill="discard"]')).toBeNull();
  // Discard left the line, and that alone asks for no other answer.
  expect(passes).toBe(1);
  await click(button('More editor tools'));
  expect(button('Discard draft')).toBeDefined();
});
