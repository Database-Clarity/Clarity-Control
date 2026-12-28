import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, RouterProvider } from 'react-router-dom';
import { EditorView } from '@codemirror/view';
import type { CompendiumData, Tooltip } from '@clarity/core';
import type { Marks } from '@clarity/core/marks';
import { useMarksStore } from '../src/features/marks/store';
import { useWorkQueues } from '../src/features/queue/store';
import { routes } from '../src/App';
import { useCompendiumStore } from '../src/features/compendium/store';
import { useAuthStore } from '../src/stores/auth';
import { useDataStore, type EditorData } from '../src/stores/data';
import { createDraftStore, useDraftStore } from '../src/stores/drafts';
import { watchSystemTheme } from '../src/ui/theme';
import { useSettingsStore } from '../src/stores/settings';
import { useSaveNotice } from '../src/services/save/notice';
import { anthropicStream } from '../src/features/ai/stubProvider.testSupport';
import '../src/ui/global.scss';
import { manifestFactsLoaded } from '../src/features/compendium/manifestFacts';

await manifestFactsLoaded(); // This page brings its own data, so nothing else waits for them.

// The real app shell on synthetic data: roles, counts, long names, errors and drafts are driven
// from the screenshot script through window.shellFixture. No network.
window.fetch = async () => {
  throw new Error('Network blocked by header fixture');
};

const stamp = '2026-10-27T00:00:00Z';
const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  text: {
    en: { text, updatedAt: stamp, updatedBy: 'fixture' },
    de: { text: `${text} (de)`, updatedAt: stamp, updatedBy: 'fixture' },
  },
  associated: [],
});
const weapons = [
  'Hammerhead',
  'Forerunner',
  'Whisper of the Worm',
  'Outbreak Perfected',
  'Ticuu’s Divination with an exceptionally long name that has to truncate somewhere',
  'Fatebringer',
  'Gjallarhorn',
  'Thunderlord',
  'Telesto',
  'Sunshot',
];
const armor = ['Celestial Nighthawk', 'Star-Eater Scales', 'Bones of Eao', 'Mask of Bakris'];
const items: EditorData['items'] = {};
const tooltips: Record<number, Tooltip> = {};
let hash = 1000;
for (const [category, names] of [
  ['weapons', weapons],
  ['armor', armor],
] as const) {
  for (const name of names) {
    items[hash] = { hash, name, icon: '', categoryId: category, inGameDescription: '' };
    tooltips[hash] = tooltip(
      hash,
      `<solar/>${name} deals <pve 6 /> <pvp [4] /> extra <green damage /> with <blue reload speed />,
<yellow 10% /> and <purple void /> <kinetic/><arc/><strand/><void/><stasis/>
<primary/><special/><heavy/> <barrier/><overload/><unstoppable/> <hunter/><titan/><warlock/>
<bold Bold line />`,
    );
    hash++;
  }
}
// Telesto has an enhanced version: the finder marks it +E and lists no entry of its own for it.
items[2000] = {
  hash: 2000,
  name: 'Telesto enhanced',
  icon: '',
  categoryId: 'weapons-enhanced',
  inGameDescription: '',
  baseHash: 1008,
};
const first = 1000;
// Items whose Compendium link no longer resolves count as changes.
for (const link of [1001, 1002, 1003]) {
  tooltips[link].compendium = {
    gid: 'g',
    rowKey: `Row ${link}`,
    snapshot: { plain: 'Previous', runs: [{ text: 'Previous' }] },
    snapshotAt: stamp,
  } as Tooltip['compendium'];
}
const data: EditorData = {
  categories: [
    {
      id: 'weapons',
      label: 'Weapon perks',
      group: 'Weapons',
      order: 1,
      legacyType: 'Weapon Trait',
    },
    {
      id: 'weapons-enhanced',
      label: 'Enhanced weapon perks',
      group: 'Weapons',
      order: 3,
      legacyType: 'Weapon Trait Enhanced',
    },
    { id: 'armor', label: 'Exotic armor', group: 'Armor', order: 2 },
  ],
  items,
  aliases: {},
  bundle: {
    sourceCommit: '4c2a540b7d1e',
    generatedAt: stamp,
    tooltips,
    permissions: { users: {} },
    pushed: {},
  },
};
useDataStore.setState({ data, status: 'ready', error: null, load: async () => {} });
useCompendiumStore.setState({
  data: { tabs: [], fetchedAt: stamp } as unknown as CompendiumData,
  loading: false,
  error: null,
  load: async () => {},
});
const drafts = createDraftStore({ read: async () => ({}), write: async () => {} });
drafts.setState({ hydrated: true });
useDraftStore.setState(drafts.getState());
drafts.subscribe((state) => useDraftStore.setState(state));
// Code that writes the shared store directly (the conflict flow rebases drafts that way) reaches the
// in-memory store too, so a later edit builds on it instead of on a stale copy.
useDraftStore.subscribe((state) => {
  const inner = drafts.getState();
  if (state.drafts !== inner.drafts || state.external !== inner.external)
    drafts.setState({ drafts: state.drafts, external: state.external });
});

type Role = 'maintainer' | 'editor' | 'trial' | 'translator' | 'none' | 'out' | 'loading' | 'error';
const noop = async () => {};
Object.assign(window, {
  shellFixture: {
    editor() {
      return [...document.querySelectorAll<HTMLElement>('.cm-editor')]
        .map((element) => EditorView.findFromDOM(element))
        .find((view) => view?.contentDOM.isContentEditable);
    },
    markDiagnostics() {
      return {
        marks: useMarksStore.getState().marks,
        activeQueue: useWorkQueues.getState().active,
      };
    },
    marks(marks: Marks) {
      useMarksStore.getState().accept(marks);
    },
    first,
    role(role: Role) {
      // The session token marks-browser.mjs stores: marks are written only with a matching one.
      const base = {
        loading: false,
        error: null,
        load: noop,
        token: 'eyJleHAiOjQxMDI0NDQ4MDB9.synthetic',
      };
      if (role === 'out') useAuthStore.setState({ ...base, user: null });
      else if (role === 'loading') useAuthStore.setState({ ...base, user: null, loading: true });
      else if (role === 'error')
        useAuthStore.setState({ ...base, user: null, error: 'Login service unreachable' });
      else if (role === 'none')
        useAuthStore.setState({ ...base, user: { id: 5, login: 'newcomer', role: null } });
      else if (role === 'translator')
        useAuthStore.setState({
          ...base,
          user: { id: 4, login: 'linguist-with-a-long-name', role, languages: ['de', 'fr'] },
        });
      else useAuthStore.setState({ ...base, user: { id: 1, login: 'pat', role } });
    },
    /** Real generator items (exotic armour perks with their owners) in their own category. */
    exoticArmour(real: EditorData['items']) {
      const added: Record<number, Tooltip> = {};
      for (const entry of Object.values(real)) added[entry.hash] = tooltip(entry.hash, entry.name);
      useDataStore.setState({
        data: {
          ...data,
          categories: [
            ...data.categories,
            { id: 'armor-trait-exotic', label: 'Armor Trait Exotic', group: 'Armor', order: 0 },
          ],
          items: { ...data.items, ...real },
          bundle: { ...data.bundle, tooltips: { ...tooltips, ...added } },
        },
      });
    },
    drafts(count: number) {
      const next: Record<number, { base: Tooltip; next: Tooltip }> = {};
      for (let i = 0; i < count; i++) {
        const h = first + i;
        const base = tooltips[h];
        next[h] = {
          base,
          next: {
            ...base,
            text: {
              ...base.text,
              de: {
                text: 'Geändert',
                updatedAt: `2026-11-0${(i % 3) + 1}T10:00:00Z`,
                updatedBy: 'pat',
              },
            },
          },
        };
      }
      useDraftStore.setState({ drafts: next });
    },
    recovered() {
      const base = { hash: 9999, text: {}, associated: [] } as Tooltip;
      useDataStore.setState({
        data: { ...data, aliases: { 9999: { to: first, kind: 'frame' } } },
      });
      useDraftStore.setState({
        drafts: {
          ...useDraftStore.getState().drafts,
          9999: {
            base,
            next: {
              ...base,
              text: { en: { text: 'Recovered work to keep', updatedAt: stamp, updatedBy: 'x' } },
            },
          },
        },
      });
    },
    /**
     * Enhanced versions on three bases: 2001 derives from 1000 (same text), 2002 keeps its own
     * text over 1001 (an override), 2003 is a blank same-name copy of 1002 (no override UI).
     */
    variants() {
      const own = (hash: number, text: string): Tooltip => ({
        hash,
        text: { en: { text, updatedAt: stamp, updatedBy: 'fixture' } },
        associated: [],
      });
      const entry = (hash: number, name: string, baseHash: number, categoryId: string) => ({
        hash,
        name,
        icon: '',
        categoryId,
        inGameDescription: '',
        baseHash,
      });
      const current = useDataStore.getState().data!;
      useDataStore.setState({
        data: {
          ...current,
          items: {
            ...current.items,
            2001: entry(2001, 'Hammerhead enhanced', 1000, 'weapons-enhanced'),
            2002: entry(2002, 'Forerunner enhanced', 1001, 'weapons-enhanced'),
            2003: entry(2003, 'Whisper of the Worm copy', 1002, 'weapons'),
          },
          bundle: {
            ...current.bundle,
            tooltips: {
              ...current.bundle.tooltips,
              2001: tooltip(2001, current.bundle.tooltips[1000].text.en!.text),
              2002: own(2002, 'Enhanced override text <pve 9 /> <pvp [6] />'),
              2003: { hash: 2003, text: {}, associated: [] },
            },
          },
        },
      });
    },
    /**
     * Gives base 1000 (and its derived enhanced 2001) Kinetic Tremors' text: eight values and one
     * line that only the enhanced version has, for the preview column's Compare view.
     */
    kinetic() {
      const current = useDataStore.getState().data!;
      const text = [
        'Scoring multiple Direct Hits against a target within 3 seconds of each emits 3 damaging shockwaves from its location at the time of activation. Hit counter persists through stow.',
        '',
        'Each shockwave deals up to <pve 90 /> <pvp [20] /> damage in a 6 meter radius. Shockwaves deal 33.33% more damage when activated on Miniboss or higher tier PvE Combatants.',
        '',
        'Hits required for Activation:',
        '• Submachine Guns: #e${14-#d}',
        '• Auto Rifles: #e${12-#d}',
        '• Pulse Rifles: #e${11-#d}',
        '• Sidearms: #e${8-#d}',
        '• Hand Cannons or Scout Rifles (Rapid-Fire and Precision-Frame): #e${6-#d}',
        '• All other Hand Cannons and Scout Rifles: #e${5-#d}',
        '• Rocket Sidearms: #e${4-#d}',
        '• Bows, Sniper Rifles: #e${3-#d}',
        '',
        'var d = 0',
        'var e = 🡅',
        '',
        'enhanced (',
        'var d = 1',
        '#e Hit Requirements are decreased by 1.',
        ')',
      ].join('\n');
      const put = (hash: number): Tooltip => ({
        hash,
        text: { en: { text, updatedAt: stamp, updatedBy: 'fixture' } },
        associated: [],
      });
      useDataStore.setState({
        data: {
          ...current,
          bundle: {
            ...current.bundle,
            tooltips: { ...current.bundle.tooltips, 1000: put(1000), 2001: put(2001) },
          },
        },
      });
    },
    /**
     * Base 1000 gets term tooltips (`<title … />`) at the start, middle and end of long lines, with a
     * long wrapping body, for the preview popover's placement (it must never be clipped by a pane).
     */
    titles() {
      const current = useDataStore.getState().data!;
      const body = Array.from(
        { length: 6 },
        (_, i) =>
          `Stage ${i + 1}: grants a stacking bonus that lasts for a while and refreshes when you defeat a target with this weapon.`,
      ).join('\n');
      const text = [
        '<title Radiant [t2] /> is first on this line.',
        '',
        'A long line of ordinary text that runs across the full width of the preview column so the next term lands near the right edge: <title Ionic Trace [t1] />',
        '',
        ...Array.from({ length: 8 }, (_, i) => `Filler line ${i + 1} of the description.`),
        'Last line with a term at the end <title Surge [t2] />',
        '',
        'title t1 (',
        body,
        ')',
        'title t2 (',
        'Short body.',
        ')',
      ].join('\n');
      useDataStore.setState({
        data: {
          ...current,
          bundle: {
            ...current.bundle,
            tooltips: {
              ...current.bundle.tooltips,
              1000: {
                ...current.bundle.tooltips[1000],
                text: { en: { text, updatedAt: stamp, updatedBy: 'fixture' } },
              },
            },
          },
        },
      });
    },
    dataError() {
      useDataStore.setState({ error: 'Cannot reach the data bundle', status: 'ready' });
    },
    /** One shell notice by kind; 'none' clears them. */
    notice(kind: 'draft-storage' | 'save' | 'long' | 'settings' | 'all' | 'none') {
      const set = (partial: Partial<ReturnType<typeof useDraftStore.getState>>) =>
        useDraftStore.setState(partial);
      useSaveNotice.getState().dismiss();
      set({ error: null, unowned: 0, previousAccountError: null });
      if (kind === 'draft-storage' || kind === 'all')
        set({ error: 'Drafts could not be written to this browser. Changes are kept in memory.' });
      if (kind === 'save' || kind === 'all')
        useSaveNotice.getState().show('Saved 3 tooltips to review.');
      if (kind === 'long')
        set({
          previousAccountError:
            'A very long explanation of why the previous account could not finish saving its drafts, with a transaction identifier and a hint on what to do next that has to wrap inside the strip instead of widening it.',
        });
      if (kind === 'all') set({ unowned: 2 });
    },
    /** Compendium rows that match 1001 and 1002: a changed cell (long, to scroll) and an unchanged one. */
    compendiumRows() {
      const long = Array.from(
        { length: 14 },
        (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog, again and again.`,
      ).join('\n');
      // Row 1001: a light sheet background with dark brown text (needs lifting on the editor
      // surface). Row 1002: a dark sheet background with light teal text.
      const cell = (plain: string, background?: string) => ({
        plain,
        runs: [
          {
            text: plain,
            ...(background ? { color: background === '#e8dcc8' ? '#783f04' : '#89cdd1' } : {}),
          },
        ],
        ...(background ? { background } : {}),
      });
      const row = (name: string, plain: string, rowIndex: number, background?: string) => ({
        name,
        nameNorm: name.toLowerCase(),
        section: '',
        rowIndex,
        cell: cell(plain, background),
      });
      useCompendiumStore.setState({
        data: {
          tabs: [
            {
              gid: 'g',
              name: 'Weapon Perks',
              rows: [
                row('Row 1001', `Previous changed\n${long}`, 1, '#e8dcc8'),
                row('Row 1002', 'Previous', 2, '#2e3c4e'),
              ],
              grid: [],
            },
          ],
          fetchedAt: stamp,
        } as unknown as CompendiumData,
      });
    },
    /** Base 1000's German text was written against older English: the English pane offers changes. */
    outdatedTranslation() {
      const current = useDataStore.getState().data!;
      const base = current.bundle.tooltips[1000];
      useDataStore.setState({
        data: {
          ...current,
          bundle: {
            ...current.bundle,
            tooltips: {
              ...current.bundle.tooltips,
              1000: {
                ...base,
                text: {
                  ...base.text,
                  de: { ...base.text.de!, sourceUpdatedAt: '2026-10-01T00:00:00Z' },
                },
              },
            },
          },
        },
      });
    },
    compendiumError() {
      useCompendiumStore.setState({ error: 'Cannot load Compendium: offline' });
    },
    /** Base 1000 gets six short, distinct lines, so a conflict has clean and clashing lines. */
    conflictText() {
      const current = useDataStore.getState().data!;
      const base = current.bundle.tooltips[1000];
      const text = [
        'Intro line of the tooltip',
        'Shared line two',
        'Shared line three',
        'Shared line four',
        'Shared line five',
        'Closing line',
      ].join('\n');
      useDataStore.setState({
        data: {
          ...current,
          bundle: {
            ...current.bundle,
            tooltips: {
              ...current.bundle.tooltips,
              1000: { ...base, text: { ...base.text, en: { ...base.text.en!, text } } },
            },
          },
        },
      });
    },
    /**
     * A save server: the first POST /save answers 409 with `headText` as the server's version of
     * base 1000 (someone else edited it), every later one saves what it is given.
     */
    conflictServer(headText: string, always409 = false, deleted = false) {
      let calls = 0;
      const reply = (body: unknown, status: number) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      window.fetch = async (input, init) => {
        if (!/\/save(?:\?|$)/.test(String(input))) throw new Error('Network blocked by fixture');
        calls++;
        const { changes } = JSON.parse(String(init?.body));
        const change = changes[0];
        if (deleted && calls === 1)
          return reply(
            {
              conflicts: [
                {
                  hash: change.hash,
                  base: change.base,
                  head: null,
                  next: change.next,
                  fields: ['$exists'],
                },
              ],
            },
            409,
          );
        if (always409 || calls === 1) {
          const head = {
            ...change.base,
            text: {
              ...change.base.text,
              en: {
                ...change.base.text.en,
                text: headText,
                updatedBy: 'bob',
                updatedAt: '2026-11-03T09:30:00Z',
              },
            },
          };
          return reply(
            {
              conflicts: [
                {
                  hash: change.hash,
                  base: change.base,
                  head,
                  next: change.next,
                  fields: ['text.en'],
                },
              ],
            },
            409,
          );
        }
        return reply(
          {
            commit: 'c'.repeat(40),
            tooltips: changes.map((entry: { next: Tooltip }) => entry.next),
          },
          200,
        );
      };
    },
    /**
     * The AI relay and the style guide file (AI draft S2), with the stub provider behind them: each
     * call answers with the next reply, built from the text the request carried (lines replaced,
     * removed, or appended). `guide: false` is the missing style guide; `delay` holds each reply
     * (Cancel aborts it). Every other request stays blocked.
     */
    aiServer(
      replies: {
        replace?: Record<number, string>;
        remove?: number[];
        append?: string[];
        english?: string;
        /** The rest of the result (spec-2 section 3). */
        reasons?: { at: string; why: string }[];
        doubts?: string[];
        comment?: string;
        status?: number;
      }[],
      { guide = true, delay = 0 }: { guide?: boolean; delay?: number } = {},
    ) {
      const queue = [...replies];
      const previous = window.fetch;
      window.fetch = async (input, init) => {
        const url = String(input);
        if (url.includes('/editor-data/ai/style-guide.md'))
          return guide
            ? new Response('# Style guide\n\n- Short sentences.\n- Numbers as digits.\n')
            : new Response('404: Not Found', { status: 404 });
        if (url.endsWith('/ai/keys'))
          // S1's key list: the stored rows, never a key.
          return Response.json({
            keys: [
              {
                id: 'k1',
                kind: 'anthropic',
                label: 'Owner key',
                baseUrl: '',
                last4: 'abcd',
                defaultModel: '',
                createdAt: '2026-12-01T00:00:00Z',
              },
              {
                id: 'k2',
                kind: 'openai',
                label: 'OpenRouter',
                baseUrl: 'https://openrouter.ai/api/v1',
                last4: 'wxyz',
                defaultModel: '',
                createdAt: '2026-12-01T00:00:00Z',
              },
              { id: 'k3', unreadable: true },
            ],
          });
        if (url.endsWith('/models'))
          return Response.json({
            data: [
              { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' },
              { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' },
            ],
          });
        if (!url.includes('/ai/relay/')) return previous(input, init);
        await new Promise((done, fail) => {
          const timer = setTimeout(done, delay);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            fail(new DOMException('Aborted', 'AbortError'));
          });
        });
        const reply = queue.shift();
        if (!reply || reply.status)
          return new Response(JSON.stringify({ error: { message: 'Overloaded' } }), {
            status: reply?.status ?? 529,
            headers: { 'x-ai-relay': 'upstream' },
          });
        const body = JSON.parse(String(init?.body)) as {
          messages: { role: string; content: string }[];
        };
        const entry = body.messages.find((message) => message.role === 'user')!.content;
        const current = /<current_text>\n([\s\S]*?)\n<\/current_text>/.exec(entry)?.[1] ?? '';
        let lines = current === '(empty)' ? [] : current.split('\n');
        lines = lines.map((line, index) => reply.replace?.[index] ?? line);
        lines = lines.filter((_, index) => !reply.remove?.includes(index));
        const english = reply.english ?? [...lines, ...(reply.append ?? [])].join('\n');
        return new Response(
          anthropicStream({
            text: JSON.stringify({
              english,
              reasons: reply.reasons ?? [],
              doubts: reply.doubts ?? [],
              comment: reply.comment ?? '',
            }),
            usage: { input: 812, output: 140, cacheRead: 6400, cacheWrite: 0 },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        );
      };
    },
    /** The unsaved English draft of one tooltip, as the draft store holds it (null: none). */
    draftText(hash: number) {
      return useDraftStore.getState().drafts[hash]?.next.text.en?.text ?? null;
    },
    /** Another tab changes the account's drafts: the store's `external` flag, as the channel sets it. */
    otherTabWrote() {
      useDraftStore.setState({ external: true });
    },
  },
});
(window as unknown as { shellFixture: { role(role: Role): void } }).shellFixture.role('maintainer');

// Same wiring as main.tsx.
watchSystemTheme(() => useSettingsStore.getState().device.theme);

window.location.hash = `#/t/${first}`;
// A data router, as in main.tsx: the leave guard needs useBlocker.
createRoot(document.getElementById('root')!).render(
  createElement(RouterProvider, { router: createHashRouter(routes) }),
);
