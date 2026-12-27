// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Association, Lang, Tooltip } from '@clarity/core';
import { AssociationsPanel } from './AssociationsPanel';
import { taggedKeywords, useDismissedKeywords } from './keywordSuggestions';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { useSaveState } from '../../services/save/state';

vi.mock('../compendium/manifestFacts', () => ({ loadManifestFacts: () => ({ items: {} }) }));
vi.mock('../../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/api')>()),
  apiUrl: 'https://api.test',
}));

const storageKey = 'clarity-keyword-dismissals:v1';
const tip = (hash: number, text?: string, associated: Association[] = []): Tooltip => ({
  hash,
  associated,
  text:
    text === undefined ? {} : { en: { text, updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'a' } },
});
const item = (hash: number, name: string, categoryId = 'verbs', inGameDescription = '[Solar]') => ({
  hash,
  name,
  icon: '',
  categoryId,
  inGameDescription,
});
const data = {
  categories: [],
  items: {
    10: item(10, 'Perk', 'perk'),
    11: item(11, 'Other perk', 'perk'),
    20: item(20, 'Scorch'),
    21: item(21, 'Jolted', 'verbs', '[Arc]'),
    22: item(22, 'Radiant'),
    // Two live entries share a name.
    23: item(23, 'Overshield', 'verbs', '[Void]'),
    24: item(24, 'Overshield', 'verbs', '[Void]'),
    // Two entries, one of them retired.
    25: item(25, 'Sever', 'verbs', '[Strand]'),
    26: item(26, 'Sever', 'verbs', '[Strand]'),
    27: item(27, 'Touch of Flame', 'subclass-aspect'),
    99: item(99, 'Ignition'),
    30: item(30, 'Ignite'),
  },
  aliases: { 99: { to: 30, kind: 'sandbox' }, 98: { to: 20, kind: 'frame' } },
  bundle: {
    tooltips: {
      10: tip(10, '<solar Scorch /> and <arc Jolts />'),
      11: tip(11, '<solar Scorch />'),
      20: tip(20, '<solar Scorch /> burns.'),
    },
    inactiveMoves: { 26: { by: 1, at: '2026-10-01T00:00:00.000Z' } },
  },
} as unknown as EditorData;

const stored = new Map<string, string>();
let host: HTMLDivElement;
let root: Root;
const originals = { auth: useAuthStore.getState(), drafts: useDraftStore.getState() };
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  stored.clear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  useDismissedKeywords.setState({ dismissed: new Set() });
  useDataStore.setState({ data });
  useDraftStore.setState({
    drafts: {},
    hydrated: true,
    updateDraft(base: Tooltip, update: (tooltip: Tooltip) => Tooltip) {
      const next = update(useDraftStore.getState().drafts[base.hash]?.next ?? base);
      useDraftStore.setState({ drafts: { [base.hash]: { base, next } } });
    },
  });
  useAuthStore.setState({ user: { id: 1, login: 'ann', role: 'editor' } });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useDataStore.setState({ data: null });
  useAuthStore.setState(originals.auth);
  useDraftStore.setState(originals.drafts);
  useSaveState.getState().close();
  vi.unstubAllGlobals();
});

const idle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 5)));
async function render(hash = 10, lang: Lang = 'en', suspended = false) {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <AssociationsPanel hash={hash} lang={lang} suspended={suspended} />
      </MemoryRouter>,
    ),
  );
  await idle();
}
async function type(text: string, associated: Association[] = []) {
  await act(async () =>
    useDraftStore.setState({ drafts: { 10: { base: tip(10), next: tip(10, text, associated) } } }),
  );
  await idle();
}
const toggle = () => host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
const button = (label: string) => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
const click = (element: HTMLElement | null) => act(async () => element!.click());
const rows = () =>
  [...host.querySelectorAll('[aria-label="Suggested associated tooltips"] a')].map(
    (row) => row.textContent,
  );
const listed = () => useDraftStore.getState().drafts[10]?.next.associated;

it('takes each tagged keyword once, whatever its form, and only with one active entry', () => {
  const tagged = (text: string) => taggedKeywords(data, text);
  expect(tagged('<solar Scorch /> <solar scorched /> <solar Scorches /> <arc Jolts />')).toEqual([
    20, 21,
  ]);
  expect(tagged('Scorch, <solar/>Scorch, <solar 40 Scorch stacks />')).toEqual([]);
  expect(tagged('// <solar Scorch />\n/* <arc Jolted /> */')).toEqual([]);
  expect(tagged('<void Overshield /> <solar Touch of Flame /> <solar Nothing />')).toEqual([]);
  expect(tagged('<strand Sever />')).toEqual([25]);
  expect(tagged('<solar Ignition />')).toEqual([30]);
});

it('follows the draft text and the list, and never suggests the tooltip itself', async () => {
  await render();
  expect(host.textContent).toContain('2 suggested');
  expect(rows()).toEqual([]);
  await click(toggle());
  expect(rows()).toEqual(['Scorch', 'Jolted']);
  expect(host.querySelector('input')).toBeNull();
  await type('<solar Scorch /> and <solar Radiant />');
  expect(rows()).toEqual(['Scorch', 'Radiant']);
  await type('<solar Scorch /> and <solar Radiant />', [{ hash: 98, kind: 'related' }]);
  expect(rows()).toEqual(['Radiant']);
  await type('Nothing tagged');
  expect(rows()).toEqual([]);
  expect(host.textContent).not.toContain('suggested');
  await render(20);
  expect(rows()).toEqual([]);
});

it('adds with the kind that was clicked, through the draft', async () => {
  await render();
  await click(toggle());
  await click(button('Builds on Scorch'));
  expect(listed()).toEqual([{ hash: 20, kind: 'key-context' }]);
  // The focus goes to the same button of the next suggestion.
  expect(document.activeElement).toBe(button('Builds on Jolted'));
  await click(button('References Jolted'));
  expect(listed()).toEqual([
    { hash: 20, kind: 'key-context' },
    { hash: 21, kind: 'related' },
  ]);
  expect(rows()).toEqual([]);
  // The add goes away without a removal by hand (Undo, discard): the suggestion is back.
  await act(async () => useDraftStore.setState({ drafts: {} }));
  await idle();
  expect(rows()).toEqual(['Scorch', 'Jolted']);
});

it('remembers a dismissal and a removal by hand for that tooltip only', async () => {
  await render();
  await click(toggle());
  await click(button('Dismiss Jolted'));
  expect(listed()).toBeUndefined();
  await click(button('References Scorch'));
  await click(button('Remove Scorch'));
  expect(rows()).toEqual([]);
  expect(JSON.parse(stored.get(storageKey)!)).toEqual(['10:21', '10:20']);
  await type('<solar Scorch /> again');
  expect(rows()).toEqual([]);
  await render(11);
  expect(rows()).toEqual(['Scorch']);
});

it('is for people who can edit the list, in English', async () => {
  await render(10, 'de');
  expect(host.textContent).not.toContain('suggested');
  await render();
  expect(host.textContent).toContain('2 suggested');
  for (const user of [
    { id: 2, login: 'tom', role: 'translator' as const, languages: ['de' as const] },
    null,
  ]) {
    await act(async () => useAuthStore.setState({ user }));
    expect(host.textContent).not.toContain('suggested');
  }
  await act(async () => {
    useAuthStore.setState({ user: { id: 1, login: 'ann', role: 'editor' } });
    useSaveState.setState({ inFlight: true });
  });
  expect(host.textContent).not.toContain('suggested');
});

it('handles blocked or full storage, cross-tab dismissals, and non-keyword removals', async () => {
  vi.stubGlobal('localStorage', {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('full');
    },
  });
  await render();
  await click(toggle());
  await click(button('Dismiss Scorch'));
  expect(rows()).toEqual(['Jolted']);

  // Another tab dismisses Jolted and fires a storage event.
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  stored.set(storageKey, JSON.stringify(['10:20', '10:21']));
  await act(async () => {
    window.dispatchEvent(new StorageEvent('storage', { key: storageKey }));
  });
  expect(rows()).toEqual([]);

  // Removing a non-keyword association does not add it to dismissal storage.
  await type('<solar Scorch />', [{ hash: 27, kind: 'related' }]);
  await click(button('Remove Touch of Flame'));
  expect(JSON.parse(stored.get(storageKey)!)).toEqual(['10:20', '10:21']);
});

it('ignores a late idle callback belonging to the previous entry', async () => {
  const callbacks = new Map<number, () => void>();
  let nextId = 1;
  vi.stubGlobal('requestIdleCallback', (cb: () => void) => {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  });
  vi.stubGlobal('cancelIdleCallback', () => {
    // Deliberately keep old callbacks to simulate a late idle run.
  });
  await render(10);
  await click(toggle());
  expect(callbacks.size).toBe(1);
  const staleCallback = callbacks.get(1)!;
  await render(11);
  const currentCallback = callbacks.get(2)!;
  await act(async () => currentCallback());
  expect(rows()).toEqual(['Scorch']);
  // Even if the previous entry's idle callback runs late, it must not clear entry 11.
  await act(async () => staleCallback());
  expect(rows()).toEqual(['Scorch']);
});
