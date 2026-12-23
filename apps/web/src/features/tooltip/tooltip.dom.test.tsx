// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UpcomingEnglish } from '../translations/upcomingEnglish';
import { layoutKey as legacyKey, useSettingsStore } from '../../stores/settings';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { upcomingStore } from './UpcomingSwitch.store';
import { guidedFixture } from '../../../test/guided-fixture';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { workspaceShortcutsBlocked } from '../../ui/interaction';
import { EditorPaneHeader } from './EditorPaneHeader';
import styles from './TooltipPage.module.scss';
import { fitTools, phoneFit } from './EditorMore';
import { EnglishRaw } from './EnglishRaw';
import { type ReadingSlotIndex, ReadingSlots } from '../preview/ReadingTooltip';
import type { Tooltip } from '@clarity/core';
import { editorData, english } from '../../services/save/fixtures.testSupport';
import { TranslationBanner } from './TranslationBanner';
import { VariantWorkspace } from './VariantWorkspace';
import { readFileSync } from 'node:fs';
import { usePaneStatus } from '../compendium/paneStatus';
import { RightPane, RightPaneHeader } from '../../ui/RightPane';
import { useReportsTab } from '../reports/pane/tabStore';
import type { ViewVisit } from '../queue/compendiumVisit';

describe("BatchEnglish", () => {
it('uses the batch future globals for rendered and markup-only English, including nested imports and titles', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const data = guidedFixture().editor;
  useDataStore.setState({ data });
  const drafts = useDraftStore.getState().drafts;
  const store = upcomingStore();
  const previous = store.getState();
  const device = useSettingsStore.getState().device;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const globals = {
    variables: 'var Damage = 42',
    titles: 'title Detail (\nBatch title definition\n)',
    imports: { 999: 'import main from 1000', 1000: 'Batch nested import' },
  };
  const text = '<solar Scorch />\nimport main from 999\n<title Info [Detail] />\n#Damage';
  const preference = (englishSource: 'current' | 'changes') =>
    useSettingsStore.setState({
      device: { ...device, remembered: { ...device.remembered, englishSource } },
    });
  try {
    preference('current');
    await act(async () =>
      root.render(
        <UpcomingEnglish hash={100} current={undefined} upcoming={text} globals={globals} editor />,
      ),
    );
    expect(host.querySelector('aside[aria-label="Upcoming English"]')).not.toBeNull();
    expect(host.textContent).toContain('Batch nested import');
    expect(host.textContent).toContain('42');
    expect(host.querySelector('[popover="manual"]')?.textContent).toContain(
      'Batch title definition',
    );
    await act(async () => {
      const batchId = '01JF00000000000000000000AA';
      const overlay = Object.fromEntries(
        Object.entries({ 2: globals.variables, 3: globals.titles, ...globals.imports }).map(
          ([hash, text]) => {
            const tooltip = {
              hash: Number(hash),
              associated: [],
              text: { en: { text, updatedAt: '2026-11-14T00:00:00Z', updatedBy: 'fixture' } },
            };
            return [hash, { base: tooltip, next: tooltip }];
          },
        ),
      );
      store.setState({
        memberOf: {
          100: {
            id: batchId,
            name: 'Batch',
            status: 'draft',
            notBefore: null,
            revision: 1,
            hashes: [100],
          },
        },
        loads: {
          [batchId]: { state: 'ready', revision: 1, upcoming: { overlay, stale: {}, members: {} } },
        },
      });
      preference('changes');
      root.render(
        <UpcomingEnglish
          hash={100}
          current={text.replace('<solar Scorch />', '<solar/>Scorch')}
          upcoming={text}
          editor
        />,
      );
    });
    expect(host.querySelector('[data-markup-only]')).not.toBeNull();
    expect(host.textContent).toContain('Batch nested import');
    expect(host.querySelector('[popover="manual"]')?.textContent).toContain(
      'Batch title definition',
    );
    expect(useDraftStore.getState().drafts).toBe(drafts);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    store.setState(previous);
    useSettingsStore.setState({ device });
    useDataStore.setState({ data: null });
    vi.unstubAllGlobals();
  }
});


it('shows changed catalyst text on both sides of Upcoming English', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const data = guidedFixture().editor;
  data.categories = [
    {
      id: data.items[100]!.categoryId,
      label: 'Catalysts',
      group: 'Weapons',
      order: 1,
      legacyType: 'Weapon Catalyst Exotic',
    },
  ];
  const previousData = useDataStore.getState().data;
  const { device } = useSettingsStore.getState();
  useDataStore.setState({ data });
  useSettingsStore.setState({
    device: { ...device, remembered: { ...device.remembered, englishSource: 'changes' } },
  });
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <UpcomingEnglish
          hash={100}
          current={'Common.\ncatalyst (\nOld catalyst text.\n)'}
          upcoming={'Common.\ncatalyst (\nNew catalyst text.\n)'}
          globals={{ variables: '', titles: '' }}
          editor
        />,
      ),
    );
    const rendered = host.querySelector('[data-rendered-body]');
    expect(rendered?.textContent).toContain('Old catalyst text.');
    expect(rendered?.textContent).toContain('New catalyst text.');
  } finally {
    await act(async () => root.unmount());
    useSettingsStore.setState({ device });
    useDataStore.setState({ data: previousData });
    vi.unstubAllGlobals();
  }
});
});

describe("EditorMore", () => {
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });


let host: HTMLDivElement;

let root: Root;

let pathname = '';

function Probe() {
  pathname = useLocation().pathname;
  return null;
}

const phone = (matches: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matches && query.includes('max-width: 700px'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));


beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});


function handlers() {
  return {
    onLanguage: vi.fn(),
    onDiscard: vi.fn(),
    onSwitch: vi.fn(),
    onEditOverride: vi.fn(),
    onBack: vi.fn(),
    toggle: vi.fn(),
  };
}

async function mount(
  spies: ReturnType<typeof handlers>,
  props: { draft?: boolean; inactive?: boolean; worklist?: boolean } = {},
) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/t/1?lang=de']}>
        <Probe />
        <EditorPaneHeader
          lang="de"
          onLanguage={spies.onLanguage}
          draft={props.draft ?? true}
          saving={false}
          onDiscard={spies.onDiscard}
          reason={null}
          onSwitch={spies.onSwitch}
          overrides={[{ hash: 5, name: 'Adagio Enhanced', enhanced: true }]}
          activeOverride={undefined}
          onEditOverride={spies.onEditOverride}
          onBack={spies.onBack}
          moreControls={
            props.inactive || props.worklist ? (
              <>
                {props.worklist && <button>Add to worklist</button>}
                {props.inactive && <button>Move to Inactive</button>}
              </>
            ) : undefined
          }
          grouped={[{ hash: 9, name: 'Nine', enhanced: false, reason: 'canonical' }]}
          markup={{ open: true, toggle: spies.toggle }}
          queue={<span data-queue />}
          queueBack={{ to: '/translations?lang=de', label: 'German, all categories' }}
        />
      </MemoryRouter>,
    ),
  );
}

const q = <T extends Element = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector);

const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('button, a')].find((element) =>
    (element.getAttribute('aria-label') ?? element.textContent ?? '').startsWith(name),
  );

const click = (element: Element | undefined) =>
  act(async () => void (element as HTMLElement).click());

const openMore = () => click(q('button[aria-label="More editor tools"]')!);


describe('More (phone tool row)', () => {
  it('keeps a real worklist action in More when it is the only extra control', async () => {
    phone(true);
    await mount(handlers(), { worklist: true });
    expect(button('Add to worklist')).toBeUndefined();
    await openMore();
    expect(button('Add to worklist')).toBeDefined();
  });
  it('keeps the inactive action in More instead of the main phone row', async () => {
    phone(true);
    await mount(handlers(), { inactive: true });
    expect(button('Move to Inactive')).toBeUndefined();
    await openMore();
    expect(button('Move to Inactive')?.closest('[role=dialog]')?.getAttribute('aria-label')).toBe(
      'Editor tools',
    );
  });
  it('replaces the inline tools on a phone: language, draft dot, queue, More', async () => {
    phone(true);
    await mount(handlers());
    expect(button('Markup tools')).toBeUndefined();
    expect(button('Discard')).toBeUndefined();
    expect(button('Edit enhanced')).toBeUndefined();
    expect(q('select[aria-label="Language"]')).not.toBeNull();
    expect(q('[aria-label="Unsaved draft"]')).not.toBeNull();
    const more = q('button[aria-label="More editor tools"]')!;
    expect(more.getAttribute('aria-haspopup')).toBe('dialog');
    // The queue stepper and More are one group on the right.
    expect(more.parentElement!.querySelector('[data-queue]')).not.toBeNull();
  });

  it('reaches every moved action with the same handler', async () => {
    phone(true);
    const spies = handlers();
    await mount(spies);
    await openMore();
    // Focus moves into the sheet, onto its first row.
    expect(document.activeElement?.textContent).toBe('Markup barOn');
    expect(
      [...document.querySelectorAll('[role="dialog"] li > button, [role="dialog"] li > a')].map(
        (row) => row.textContent,
      ),
    ).toEqual([
      'Markup barOn',
      'Discard draft',
      'Grouped entries1 ›',
      'Edit enhanced',
      'Back to queueGerman, all categories',
    ]);
    await click(button('Markup bar'));
    expect(spies.toggle).toHaveBeenCalledTimes(1);
    // Discard asks first, in place; Cancel puts the row back with nothing discarded.
    await click(button('Discard this draft'));
    expect(spies.onDiscard).not.toHaveBeenCalled();
    expect(document.activeElement?.textContent).toBe('Cancel');
    await click(button('Cancel'));
    expect(spies.onDiscard).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Discard this draft');
    await click(button('Discard this draft'));
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
        (element) => element.textContent === 'Discard',
      ),
    );
    expect(spies.onDiscard).toHaveBeenCalledTimes(1);
    expect(q('[role="dialog"]')).toBeNull();
    await openMore();
    await click(button('Grouped entries'));
    expect(q('[role="dialog"] [data-grouped="9"]')).not.toBeNull();
    await click(button('Edit enhanced'));
    expect(spies.onEditOverride).toHaveBeenCalledWith(5);
    await openMore();
    await click(button('Back to queue'));
    expect(pathname).toBe('/translations');
  });

  it('shows Discard only with a draft, and closes on Escape with focus back on More', async () => {
    phone(true);
    await mount(handlers(), { draft: false });
    const shortcuts = () => workspaceShortcutsBlocked(new KeyboardEvent('keydown'));
    expect(shortcuts()).toBe(false);
    await openMore();
    // While More is open it owns the workspace shortcuts (Alt+PageDown does not step behind it).
    expect(shortcuts()).toBe(true);
    expect(button('Discard')).toBeUndefined();
    await act(
      async () =>
        void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    expect(q('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(q('button[aria-label="More editor tools"]'));
    expect(shortcuts()).toBe(false);
  });

  it('keeps the everyday buttons inline on desktop; Grouped and the rare actions are in More', async () => {
    phone(false);
    await mount(handlers(), { inactive: true, worklist: true });
    expect(button('Markup tools')).toBeDefined();
    // The shortcut is in the title, not a visible hint.
    expect(button('Markup tools')?.textContent).toBe('Markup tools');
    expect(button('Markup tools')?.title).toContain('Ctrl+.');
    expect(button('Discard this draft')).toBeDefined();
    expect(button('Edit enhanced')).toBeDefined();
    expect(button('Grouped')).toBeUndefined();
    expect(button('Add to worklist')).toBeUndefined();
    expect(button('Move to Inactive')).toBeUndefined();
    await openMore();
    const sheet = q('[role="dialog"][aria-label="Editor tools"]')!;
    expect(sheet.textContent).toContain('Grouped entries');
    expect(button('Add to worklist')?.closest('[role=dialog]')).toBe(sheet);
    expect(button('Move to Inactive')?.closest('[role=dialog]')).toBe(sheet);
  });
});


describe('inline tools (phone tool row)', () => {
  it('reserves More for a rare action while keeping everyday tools inline when they fit', () => {
    const layout = { gap: 6, headerGap: 6, more: 36, queue: 0, room: 120 };
    expect(phoneFit([60], layout, true)).toBe(1);
    expect(phoneFit([60, 60], layout, true)).toBe(1);
    expect(phoneFit([60], { ...layout, room: 90 }, true)).toBe(0);
    expect(phoneFit([60, 60], { ...layout, queue: 120, room: 130 }, true)).toBe(2);
  });
  it('fits tools in order and never leaves a single tool for More', () => {
    // Everything fits: no More at all.
    expect(fitTools([60, 60, 60], 6, 192, 42)).toBe(3);
    // One tool short: More would hold one, so it takes two.
    expect(fitTools([60, 60, 60], 6, 150, 42)).toBe(1);
    // Room for two beside More: the last two go.
    expect(fitTools([60, 60, 60, 60], 6, 200, 42)).toBe(2);
    // No room: every tool in More.
    expect(fitTools([60, 60], 6, 40, 42)).toBe(0);
    expect(fitTools([], 6, 0, 42)).toBe(0);
    // A lone tool stays inline however narrow the row (the row wraps; More never holds one).
    expect(fitTools([60], 6, 10, 42)).toBe(1);
  });

  it('fits from sizes the answer cannot change (no back-and-forth when the queue wraps)', () => {
    const layout = { gap: 6, headerGap: 6, more: 36, queue: 0 };
    // No queue: More shares the tools' line.
    expect(phoneFit([60, 60, 60], { ...layout, room: 192 })).toBe(3);
    expect(phoneFit([60, 60, 60], { ...layout, room: 150 })).toBe(1);
    // With a queue: all on one line when it fits beside the tools...
    expect(phoneFit([60, 60], { ...layout, queue: 120, room: 6 + 126 + 120 })).toBe(2);
    // ...otherwise the queue (and More) wrap below and the tools get the whole line.
    expect(phoneFit([60, 60], { ...layout, queue: 120, room: 130 })).toBe(2);
    expect(phoneFit([60, 60, 60], { ...layout, queue: 120, room: 130 })).toBe(1);
    // A lone tool never goes to More, queue or not.
    expect(phoneFit([60], { ...layout, queue: 300, room: 40 })).toBe(1);
  });

  it("a draft's Discard never pushes the queue to a line of its own", () => {
    const layout = { gap: 6, headerGap: 6, more: 36, queue: 120, room: 60 + 6 + 60 + 6 + 120 };
    // Raw, Markup, and the queue on one line; with Discard two of the three go to More.
    expect(phoneFit([60, 60], layout)).toBe(2);
    expect(phoneFit([60, 60, 60], layout, false, [60, 60])).toBe(1);
    // More is there already: Discard alone joins it.
    const more = { ...layout, room: layout.room + 6 + 36 };
    expect(phoneFit([60, 60], more, true)).toBe(2);
    expect(phoneFit([60, 60, 60], more, true, [60, 60])).toBe(2);
    // One tool is inline and the rest in More already: the draft adds none to the line.
    const some = { ...layout, queue: 110, room: 250 };
    expect(phoneFit([44, 66, 180], some)).toBe(1);
    expect(phoneFit([44, 66, 64, 180], some, false, [44, 66, 180])).toBe(1);
    expect(phoneFit([44, 240], some, true)).toBe(1);
    expect(phoneFit([44, 64, 240], some, true, [44, 240])).toBe(1);
    // The queue had its own line before: the tools keep the whole one above it.
    expect(phoneFit([60, 60, 60], { ...layout, room: 192 }, false, [60, 60])).toBe(3);
  });

  it('shows what fits inline with the same handlers, and More only for the overflow', async () => {
    phone(true);
    // A row 1000px wide where every tool is 60px: everything fits inline; More holds only Grouped.
    let callback: (() => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(run: () => void) {
          callback = run;
        }
        observe() {
          queueMicrotask(() => callback?.());
        }
        disconnect() {}
      },
    );
    // The header line is `room` wide; every tool and More's square are 60px; nothing else counts.
    let room = 1000;
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const width = this.dataset.label || this.hasAttribute('data-more') ? 60 : 0;
        return { width, height: 36, top: 0, left: 0, right: width, bottom: 36 } as DOMRect;
      });
    const line = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(() => room);
    const spies = handlers();
    await mount(spies);
    await act(async () => {});
    expect(button('Grouped')).toBeUndefined();
    await openMore();
    expect(
      [...document.querySelectorAll('[role="dialog"] li > button, [role="dialog"] li > a')].map(
        (row) => row.textContent,
      ),
    ).toEqual(['Grouped entries1 ›', 'Back to queueGerman, all categories']);
    await click(q('button[aria-label="Close Editor tools"]')!);
    await click(button('Markup bar'));
    expect(spies.toggle).toHaveBeenCalledTimes(1);
    await click(button('Edit enhanced'));
    expect(spies.onEditOverride).toHaveBeenCalledWith(5);
    // Inline Discard still asks first; Cancel discards nothing.
    await click(button('Discard this draft'));
    expect(spies.onDiscard).not.toHaveBeenCalled();
    await click(button('Cancel'));
    expect(spies.onDiscard).not.toHaveBeenCalled();
    await click(button('Discard this draft'));
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')].find(
        (element) => element.textContent === 'Discard',
      ),
    );
    expect(spies.onDiscard).toHaveBeenCalledTimes(1);
    // Room for two tools beside More: Edit enhanced joins Grouped there.
    room = 2 * 60 + 6 + 60 + 6;
    await act(async () => callback?.());
    expect(button('Markup bar')).toBeDefined();
    expect(button('Discard this draft')).toBeDefined();
    await openMore();
    expect(
      [...document.querySelectorAll('[role="dialog"] li > button, [role="dialog"] li > a')].map(
        (row) => row.textContent,
      ),
    ).toEqual([
      'Grouped entries1 ›',
      'Edit enhanced',
      'Back to queueGerman, all categories',
    ]);
    rect.mockRestore();
    line.mockRestore();
  });

  it('holds the place of the draft dot, and moves what no longer fits into More', async () => {
    phone(true);
    let callback: (() => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(run: () => void) {
          callback = run;
        }
        observe() {
          queueMicrotask(() => callback?.());
        }
        disconnect() {}
      },
    );
    // The language takes 80px, the dot 8px, each tool 60px, and More 36px.
    const rect = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const width = this.dataset.label
          ? 60
          : this.hasAttribute('data-more')
            ? 36
            : this.tagName === 'SELECT'
              ? 80
              : this.className === styles.dot
                ? 8
                : 0;
        return { width, height: 36, top: 0, left: 0, right: width, bottom: 36 } as DOMRect;
      });
    // Room for the language, the dot, and More, but for no tool.
    const line = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(80 + 8 + 40);
    const toggle = vi.fn();
    const render = (draft: boolean) =>
      act(async () =>
        root.render(
          <MemoryRouter>
            <EditorPaneHeader
              lang="en"
              draft={draft}
              saving={false}
              onDiscard={() => {}}
              reason={null}
              onSwitch={() => {}}
              overrides={[]}
              activeOverride={undefined}
              onEditOverride={() => {}}
              onBack={() => {}}
              moreControls={<button>Add to worklist</button>}
              markup={{ open: true, toggle: () => {} }}
              rawControl={{ active: true, toggle }}
            />
          </MemoryRouter>,
        ),
      );
    try {
      for (const draft of [false, true]) {
        await render(draft);
        expect(host.querySelectorAll(`.${styles.dot}`)).toHaveLength(1);
        expect(q('[aria-label="Unsaved draft"]') !== null).toBe(draft);
        expect(host.querySelector('[data-wrap]')).toBeNull();
        expect(button('Raw markup')).toBeUndefined();
        expect(button('Discard this draft')).toBeUndefined();
      }
      await openMore();
      const raw = button('Raw markup')!;
      expect(raw.getAttribute('aria-pressed')).toBe('true');
      await click(raw);
      expect(toggle).toHaveBeenCalledOnce();
      await click(q('button[aria-label="Close Editor tools"]')!);
      // With room, Raw is one of the row's tools and looks like the one beside it.
      line.mockReturnValue(1000);
      await act(async () => callback?.());
      expect(button('Raw markup')!.className).toBe(button('Markup bar')!.className);
      expect(button('Raw markup')!.getAttribute('aria-pressed')).toBe('true');
    } finally {
      rect.mockRestore();
      line.mockRestore();
    }
  });
});
});

describe("EnglishRaw", () => {
it('adds source marks only when opted in, and restores the exact default read-only markup DOM', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host),
    text = 'Damage 5.';
  const render = (slots: ReadingSlotIndex | undefined, sourceHash?: number) => (
    <ReadingSlots.Provider value={slots}>
      <EnglishRaw text={text} sourceHash={sourceHash} />
    </ReadingSlots.Provider>
  );
  try {
    await act(async () => root.render(render(undefined)));
    const original = host.querySelector('.cm-content')!.innerHTML;
    expect(host.querySelector('[data-slot]')).toBeNull();
    await act(async () => root.render(render({ text, ids: [7] })));
    expect(host.querySelector('[data-slot="7"]')?.textContent).toBe('5');
    expect(host.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('false');
    expect(host.querySelector('.cm-content')?.textContent).toBe(text);
    await act(async () => root.render(render(undefined)));
    expect(host.querySelector('.cm-content')!.innerHTML).toBe(original);
    await act(async () => root.render(render({ text, ids: [7], hash: 7 }, 8)));
    expect(host.querySelector('[data-slot]')).toBeNull();
    expect(host.querySelector('.cm-content')!.innerHTML).toBe(original);
    await act(async () => root.render(render({ text, ids: [7], hash: 7 }, 7)));
    expect(host.querySelector('[data-slot="7"]')?.textContent).toBe('5');
  } finally {
    await act(async () => root.unmount());
  }
});
});

describe("TranslationBanner", () => {
it('shows the pending History restore without offering to confirm the already-current saved text', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const saved: Tooltip = {
    hash: 123,
    associated: [],
    text: { en: english, de: { ...english, text: 'Deutsch.', sourceUpdatedAt: english.updatedAt } },
  };
  const sourceUpdatedAt = '2020-01-01T00:00:00.000Z';
  const onConfirm = vi.fn();
  const data = editorData();
  try {
    await act(async () =>
      root.render(
        <TranslationBanner
          saved={saved}
          base={saved}
          next={saved}
          lang="de"
          data={data}
          suspended={false}
          translationRevisions={{ de: { commit: 'a'.repeat(40), sourceUpdatedAt, restore: true } }}
          onConfirm={onConfirm}
        />,
      ),
    );
    expect(host.querySelector('[data-level="published"]')).not.toBeNull();
    expect(host.querySelector('button')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
});

describe("VariantWorkspace.divider", () => {
const paneKey = 'editor:right';

let host: HTMLDivElement;

let root: Root;

let width = 1016;

let resize: () => void;

let storage: {
  getItem: ReturnType<typeof vi.fn>;
  setItem: ReturnType<typeof vi.fn>;
  removeItem: ReturnType<typeof vi.fn>;
};


function render(source = false) {
  act(() =>
    root.render(
      <VariantWorkspace
        editor={<div>Editor</div>}
        preview={<div>Preview</div>}
        source={source ? <div>Source</div> : undefined}
      />,
    ),
  );
  return host.querySelector('[role="separator"]') as HTMLDivElement;
}

function press(element: HTMLElement, keyName: string, init: KeyboardEventInit = {}) {
  act(() => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true, ...init }));
  });
}

const savedWidth = () => useSettingsStore.getState().device.panes[paneKey]?.width;


beforeEach(() => {
  const values = new Map<string, string>();
  storage = {
    getItem: vi.fn((name: string) => values.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => {
      values.set(name, value);
    }),
    removeItem: vi.fn((name: string) => {
      values.delete(name);
    }),
  };
  vi.stubGlobal('localStorage', storage);
  // The settings store is one shared instance: start every test with no saved pane sizes.
  useSettingsStore.setState({ device: { ...useSettingsStore.getState().device, panes: {} } });
  width = 1016;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      report: (entries: ResizeObserverEntry[]) => void;
      constructor(callback: () => void) {
        this.report = callback;
        resize = callback;
      }
      observe(target: Element) {
        // A real observer reports each new target once, before the next paint (here at once,
        // inside the synchronous act, so the first commit already has it).
        this.report([{ target } as unknown as ResizeObserverEntry]);
      }
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ width, left: 0 }) as DOMRect,
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


describe('workspace divider', () => {
  it('reuses measured scale during content edits and follows scale changes', () => {
    let rootPx = 16;
    const getStyle = vi
      .spyOn(window, 'getComputedStyle')
      .mockImplementation(() => ({ fontSize: `${rootPx}px` }) as CSSStyleDeclaration);
    render(true);
    expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('split');
    getStyle.mockClear();
    render(true);
    expect(getStyle).not.toHaveBeenCalled();
    rootPx = 24;
    act(() => window.dispatchEvent(new Event('clarity-ui-scale')));
    expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('toggle');
  });

  it('retains split measurements and the selected pane while a navigation burst suspends work', () => {
    const show = (suspended: boolean) =>
      act(() =>
        root.render(
          <VariantWorkspace
            suspended={suspended}
            initialPanel="compendium"
            editor={<div>Editor</div>}
            compendium={suspended ? <div aria-busy="true" /> : <div>Compendium</div>}
          />,
        ),
      );
    show(false);
    const editor = host.querySelector('[data-panel="translation"]');
    expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('split');
    width = 0;
    show(true);
    expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('split');
    expect(host.querySelector('[data-view]')?.getAttribute('data-view')).toBe('compendium');
    width = 1016;
    show(false);
    expect(host.querySelector('[data-panel="translation"]')).toBe(editor);
    expect(host.querySelector('[data-view]')?.getAttribute('data-view')).toBe('compendium');
  });
  it('switches English panels with keyboard while retaining the editor', () => {
    render();
    const tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect([...tabs].map((tab) => tab.textContent)).toEqual(['Editor', 'Preview']);
    const editor = host.querySelector('[data-panel="translation"]');
    tabs[0].focus();
    press(tabs[0], 'ArrowRight');
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(tabs[1]);
    expect(host.querySelector('[data-panel="translation"]')).toBe(editor);
    press(tabs[1], 'Home');
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
  });
  it('falls back to the editor when English disappears and keeps the tabs usable', () => {
    render(true);
    let tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect([...tabs].map((tab) => tab.textContent)).toEqual(['Editor', 'Preview', 'English']);
    act(() => tabs[2].click());
    expect(tabs[2].getAttribute('aria-selected')).toBe('true');

    render(false);
    tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect([...tabs].map((tab) => tab.textContent)).toEqual(['Editor', 'Preview']);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(tabs[0].tabIndex).toBe(0);
    expect(host.querySelector('[data-panel="translation"]')?.getAttribute('data-active')).toBe(
      'true',
    );
    expect(host.querySelector('[data-panel="translation"]')?.textContent).toBe('Editor');

    act(() => tabs[1].click());
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[data-panel="preview"]')?.getAttribute('data-active')).toBe('true');

    render(true);
    tabs = host.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
  });
  it('swaps the main slot from the pane header instead of stacking, keeping the editor mounted', () => {
    width = 700;
    act(() =>
      root.render(
        <VariantWorkspace
          header={<span>Header</span>}
          editor={<input aria-label="Editor field" />}
          source={<div>English text</div>}
          compendium={<div>Compendium text</div>}
        />,
      ),
    );
    const workspace = host.firstElementChild as HTMLElement;
    expect(workspace.getAttribute('data-mode')).toBe('toggle');
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-toggles] button')];
    expect(buttons.map((button) => button.textContent)).toEqual(['English', 'Compendium']);
    expect(buttons.map((button) => button.getAttribute('aria-pressed'))).toEqual([
      'false',
      'false',
    ]);
    const field = host.querySelector('input')!;
    const panel = (name: string) => host.querySelector(`[data-panel="${name}"]`)!;
    expect(panel('translation').getAttribute('data-active')).toBe('true');
    expect(panel('compendium').getAttribute('data-active')).toBe('false');
    act(() => buttons[1].click());
    expect(panel('translation').getAttribute('data-active')).toBe('false');
    expect(panel('compendium').getAttribute('data-active')).toBe('true');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    // The editor is hidden by CSS only: the same node, so caret and undo survive.
    expect(host.querySelector('input')).toBe(field);
    act(() => buttons[1].click());
    expect(panel('translation').getAttribute('data-active')).toBe('true');
    // Wide enough to split: the toggles go away and everything is on screen.
    width = 1016;
    act(() => resize());
    expect(workspace.getAttribute('data-mode')).toBe('split');
    expect(panel('compendium').getAttribute('data-active')).toBe('true');
    expect(host.querySelector('[data-toggles]')).not.toBeNull();
  });
  it('restores a saved width, clamps it to the container and responds to resize', () => {
    useSettingsStore.getState().setPane(paneKey, { width: 600, collapsed: false });
    const divider = render();
    // Container 1016 = 16px handle + 480px kept for the editor + at most 520px for the pane.
    expect(divider.getAttribute('aria-valuenow')).toBe('520');
    expect(divider.getAttribute('aria-valuemax')).toBe('520');
    expect(divider.getAttribute('aria-valuemin')).toBe('320');
    width = 836;
    act(() => resize());
    expect(divider.getAttribute('aria-valuenow')).toBe('340');
    // The narrow window clamped what is shown, not what was chosen.
    expect(savedWidth()).toBe(600);
    width = 1016;
    act(() => resize());
    expect(divider.getAttribute('aria-valuenow')).toBe('520');
  });
  it('sizes the pane 384px wide by default and never reads the old split percentage', () => {
    localStorage.setItem(legacyKey, '70');
    expect(render().getAttribute('aria-valuenow')).toBe('384');
    expect(localStorage.getItem(legacyKey)).toBe('70');
    expect(savedWidth()).toBeUndefined();
    act(() => root.unmount());
    root = createRoot(host);
    storage.getItem.mockImplementation(() => {
      throw new Error('unavailable');
    });
    expect(render().getAttribute('aria-valuenow')).toBe('384');
  });
  it('drops the divider where 480 + 320 do not fit (the pane is then a header toggle, not stacked)', () => {
    width = 700;
    const divider = render();
    expect(divider).toBeNull();
    const workspace = host.firstElementChild as HTMLElement;
    expect(workspace.hasAttribute('data-split')).toBe(false);
    // The editor and the pane are both still in the page.
    expect(host.querySelector('[data-panel="translation"]')?.textContent).toBe('Editor');
    expect(host.querySelector('[data-panel="preview"]')?.textContent).toBe('Preview');
    width = 1016;
    act(() => resize());
    expect(host.querySelector('[role="separator"]')).not.toBeNull();
    expect(workspace.hasAttribute('data-split')).toBe(true);
    expect(savedWidth()).toBeUndefined();
  });
  it('leaves the editor the whole width when there is no pane, and drops its tab', () => {
    act(() => root.render(<VariantWorkspace editor={<div>Editor</div>} preview={null} />));
    expect(host.querySelector('[role="separator"]')).toBeNull();
    expect(host.querySelector('[data-panel="preview"]')).toBeNull();
    expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual([
      'Editor',
    ]);
  });
  it('moves by 8px, or 32px with Shift, respects bounds and resets on double click', () => {
    const divider = render(true);
    expect(divider.getAttribute('aria-orientation')).toBe('vertical');
    // The pane is on the right, so the handle moving left makes it wider.
    press(divider, 'ArrowLeft');
    expect(divider.getAttribute('aria-valuenow')).toBe('392');
    expect(savedWidth()).toBe(392);
    press(divider, 'ArrowLeft', { shiftKey: true });
    expect(divider.getAttribute('aria-valuenow')).toBe('424');
    press(divider, 'End');
    press(divider, 'ArrowLeft');
    expect(divider.getAttribute('aria-valuenow')).toBe('520');
    press(divider, 'Home');
    press(divider, 'ArrowRight');
    expect(divider.getAttribute('aria-valuenow')).toBe('320');
    act(() => {
      divider.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(divider.getAttribute('aria-valuenow')).toBe('384');
    expect(useSettingsStore.getState().device.panes[paneKey]).toBeUndefined();
    expect(host.querySelector('[data-panel="source"]')?.textContent).toBe('Source');
  });
  it('suppresses selection only for resizing and retains separator focus', () => {
    const divider = render();
    divider.setPointerCapture = vi.fn();
    const primary = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
    Object.defineProperty(primary, 'pointerId', { value: 7 });
    act(() => {
      divider.dispatchEvent(primary);
    });
    expect(primary.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(divider);
    const secondary = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 2 });
    act(() => {
      divider.dispatchEvent(secondary);
    });
    expect(secondary.defaultPrevented).toBe(false);
    const editor = host.firstElementChild!.firstElementChild!;
    const normal = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 });
    act(() => {
      editor.dispatchEvent(normal);
    });
    expect(normal.defaultPrevented).toBe(false);
  });
  it('stops dragging after pointer cancellation without saving', () => {
    const divider = render();
    divider.setPointerCapture = vi.fn();
    divider.hasPointerCapture = vi.fn(() => true);
    divider.releasePointerCapture = vi.fn();
    function pointer(type: string, clientX: number) {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX });
      Object.defineProperty(event, 'pointerId', { value: 7 });
      act(() => {
        divider.dispatchEvent(event);
      });
    }
    pointer('pointerdown', 608);
    pointer('pointermove', 508);
    expect(divider.getAttribute('aria-valuenow')).toBe('484');
    pointer('pointercancel', 508);
    expect(divider.getAttribute('aria-valuenow')).toBe('384');
    pointer('pointermove', 408);
    expect(divider.getAttribute('aria-valuenow')).toBe('384');
    expect(divider.releasePointerCapture).toHaveBeenCalledWith(7);
    expect(useSettingsStore.getState().device.panes[paneKey]).toBeUndefined();
  });
  it('keeps the divider hidden unless the workspace is split, and stacked otherwise', () => {
    const css = readFileSync('apps/web/src/features/tooltip/TooltipPage.module.scss', 'utf8');
    expect(css).toMatch(/\.divider\s*\{\s*display: none/);
    expect(css).toMatch(
      /\.workspace\[data-split\]\s*\{[\s\S]*?grid-template-columns: minmax\(0, 1fr\) 1rem var\(--right-width\)/,
    );
    expect(css).toMatch(/\.workspace\[data-split\][\s\S]*?\.divider\s*\{\s*display: block/);
  });
  it('keeps the phone tabs sticky at the touch size, and the pane header to one 28px line on desktop', () => {
    const tooltipCss = readFileSync(
      'apps/web/src/features/tooltip/TooltipPage.module.scss',
      'utf8',
    );
    const layoutCss = readFileSync('apps/web/src/features/navigation/Layout.module.scss', 'utf8');
    expect(tooltipCss).toMatch(/\.tabs\s*\{[\s\S]*?height:\s*var\(--tap\)/);
    expect(tooltipCss).toMatch(/\.tabs\s*\{[\s\S]*?position:\s*sticky/);
    // The phone tabs stick below the header bar, and the editor page gives its text the room.
    expect(tooltipCss).toMatch(/\.tabs\s*\{[\s\S]*?top:\s*var\(--bar\)/);
    expect(tooltipCss).toMatch(/\.paneHeader\s*\{[\s\S]*?min-height:\s*1\.75rem/);
    expect(tooltipCss).toMatch(/\.paneHeader\s*\{[\s\S]*?white-space:\s*nowrap/);
    expect(layoutCss).toMatch(/\.editorMode \.main \{[^}]*padding-top:\s*0;/);
  });
  it('keeps the phone preview header below the pane tabs, never over them', () => {
    const previewCss = readFileSync(
      'apps/web/src/features/preview/TooltipPreview.module.scss',
      'utf8',
    );
    // The preview's own sticky header starts at the bottom of the sticky header and tab strip
    // (--bar + --tap), so switching to Preview leaves the tab row visible and tappable.
    expect(previewCss).toMatch(
      /:global\(\[data-panel='preview'\]\) \.fill \{[\s\S]*?> \.top \{\s*top: calc\(var\(--bar\) \+ var\(--tap\)\);/,
    );
  });
});
});

describe("VariantWorkspace.dot", () => {
let host: HTMLDivElement;

let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  usePaneStatus.setState({ hash: undefined, status: undefined });
});


const render = () =>
  act(async () =>
    root.render(
      <VariantWorkspace editor={<div>Editor</div>} compendium={<div>Compendium pane</div>} />,
    ),
  );

const dot = () => host.querySelector('[role="tab"] [role="img"]');


it('marks the Compendium tab when the pane has matched or needs-review text, and only then', async () => {
  await render();
  expect(dot()).toBeNull();
  await act(async () => usePaneStatus.getState().set(5, 'matched'));
  expect(dot()?.getAttribute('aria-label')).toBe('Matched');
  expect(dot()?.closest('[role="tab"]')?.textContent).toContain('Compendium');
  await act(async () => usePaneStatus.getState().set(5, 'review'));
  expect(dot()?.getAttribute('aria-label')).toBe('Needs review');
  expect(dot()?.getAttribute('data-status')).toBe('review');
  await act(async () => usePaneStatus.getState().set(5, undefined));
  expect(dot()).toBeNull();
});
});

describe("VariantWorkspace.reports", () => {
let host: HTMLDivElement;

let root: Root;

let width: number;

let reportRenders: number;


function Reports() {
  reportRenders++;
  return (
    <RightPane label="Reports pane" header={<RightPaneHeader title="Reports" />}>
      Reports body
    </RightPane>
  );
}

const Compendium = () => (
  <RightPane label="Compendium pane" header={<RightPaneHeader title="Compendium" />}>
    Sheet
  </RightPane>
);

const render = (count: number | null = 2, visit?: ViewVisit) =>
  act(() =>
    root.render(
      <VariantWorkspace
        visit={visit}
        editor={<div>Editor</div>}
        compendium={<Compendium />}
        reports={{ pane: <Reports />, count }}
      />,
    ),
  );

const paneTab = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[data-pane-tab]')].find((button) =>
    button.textContent?.startsWith(name),
  );

const panes = () =>
  [...host.querySelectorAll('aside')].map((pane) => pane.getAttribute('aria-label'));


beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  });
  useSettingsStore.setState({
    device: { ...useSettingsStore.getState().device, panes: {}, remembered: {} },
  });
  useReportsTab.setState({ open: false, focusToken: 0 });
  width = 1016;
  reportRenders = 0;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ width, left: 0 }) as DOMRect,
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


describe('Reports tab in the right pane', () => {
  it('labels the tab from the index count and renders nothing while it is closed', () => {
    render(2);
    expect(panes()).toEqual(['Compendium pane']);
    expect(paneTab('Reports')?.getAttribute('aria-label')).toBe('Reports, 2 open');
    expect(paneTab('Reports')?.querySelector('[aria-hidden="true"]')?.textContent).toBe('2');
    // Typing re-renders the workspace: the closed Reports pane never renders.
    render(2);
    render(2);
    expect(reportRenders).toBe(0);
    render(0);
    expect(paneTab('Reports')?.textContent).toBe('Reports');
  });

  it('opens on its tab, stays open across re-renders (stepping), and gives the pane back', () => {
    render();
    act(() => paneTab('Reports')!.click());
    expect(panes()).toEqual(['Reports pane']);
    expect(useReportsTab.getState().open).toBe(true);
    // The next tooltip (a new render with another count) keeps the tab.
    render(0);
    expect(panes()).toEqual(['Reports pane']);
    act(() => paneTab('Compendium')!.click());
    expect(panes()).toEqual(['Compendium pane']);
    expect(useReportsTab.getState().open).toBe(false);
    // Reports never becomes the remembered English/Compendium pick.
    expect(useSettingsStore.getState().device.remembered.translatePane).toBeUndefined();
  });

  it('opens a visit’s own view once, over any open tab, and keeps the pick made after it', () => {
    const run = (id: string, view: ViewVisit['view']): ViewVisit => ({ id, view });
    const shown = () => host.querySelector('[data-view]')!.getAttribute('data-view');
    render();
    act(() => paneTab('Reports')!.click());
    render(2, run('q1', 'compendium'));
    expect(panes()).toEqual(['Compendium pane']);
    // Reports picked during the run stays while stepping (a new object for the same run).
    act(() => paneTab('Reports')!.click());
    render(2, run('q1', 'compendium'));
    expect(panes()).toEqual(['Reports pane']);
    // A phone's run starts on the editor, from the Compendium view too.
    const phoneTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((button) =>
      button.id.endsWith('-tab-compendium'),
    )!;
    act(() => phoneTab.click());
    expect(shown()).toBe('compendium');
    render(2, run('q2', 'translation'));
    expect(shown()).toBe('translation');
    act(() => paneTab('Reports')!.click());
    render(2, run('q2', 'translation'));
    expect(shown()).toBe('reports');
  });

  it('Alt+R opens the tab and asks the pane to focus its first report', () => {
    render();
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'r', code: 'KeyR', altKey: true, bubbles: true }),
      );
    });
    expect(panes()).toEqual(['Reports pane']);
    expect(useReportsTab.getState().focusToken).toBe(1);
  });

  it('on a phone: a fourth tab, mounted only while it is the open view', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 700px)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    width = 390;
    render(3);
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs.slice(0, 2).map((tab) => tab.textContent)).toEqual(['Editor', 'Compendium']);
    expect(tabs[2]!.querySelector('[aria-hidden="true"]')?.textContent).toBe('3');
    expect(tabs[2]!.getAttribute('aria-label')).toBe('Reports, 3 open');
    expect(reportRenders).toBe(0);
    act(() => tabs[2]!.click());
    expect(host.querySelector('[data-panel="reports"]')?.getAttribute('data-active')).toBe('true');
    expect(host.querySelector('[data-panel="reports"]')?.textContent).toContain('Reports body');
    act(() => tabs[0]!.click());
    expect(host.querySelector('[data-panel="reports"]')?.childElementCount).toBe(0);
  });
});
});

describe("VariantWorkspace.tabs", () => {
let host: HTMLDivElement;

let root: Root;

let width: number;

let compendiumRenders: number;

let compendiumEffects: number;


function Compendium() {
  compendiumRenders++;
  return (
    <RightPane label="Compendium pane" header={<RightPaneHeader title="Compendium" />}>
      <span ref={() => void compendiumEffects++}>Sheet</span>
    </RightPane>
  );
}

const English = () => (
  <RightPane
    label="English source"
    header={<RightPaneHeader title="English">Shows</RightPaneHeader>}
  >
    English text
  </RightPane>
);

const render = (options: { compendium?: boolean; source?: boolean } = {}) =>
  act(() =>
    root.render(
      <VariantWorkspace
        editor={<div>Editor</div>}
        source={options.source === false ? undefined : <English />}
        compendium={options.compendium === false ? null : <Compendium />}
      />,
    ),
  );

const tab = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[data-pane-tab]')].find(
    (button) => button.textContent === name,
  );

const panes = () =>
  [...host.querySelectorAll('aside')].map((pane) => pane.getAttribute('aria-label'));

const remembered = () => useSettingsStore.getState().device.remembered.translatePane;


beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => void values.set(name, value),
    removeItem: (name: string) => void values.delete(name),
  });
  useSettingsStore.setState({
    device: { ...useSettingsStore.getState().device, panes: {}, remembered: {} },
  });
  width = 1016;
  compendiumRenders = compendiumEffects = 0;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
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
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ width, left: 0 }) as DOMRect,
  );
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


describe('translate mode right pane', () => {
  it('opens English for an explicit number Reveal event without changing the default phone view', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 700px)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    width = 390;
    render();
    const workspace = host.querySelector('[data-view]')!;
    expect(workspace.getAttribute('data-view')).toBe('translation');
    act(() =>
      workspace.dispatchEvent(
        new CustomEvent('clarity-number-reveal', { bubbles: true, detail: { hash: 7, id: 1 } }),
      ),
    );
    expect(workspace.getAttribute('data-view')).toBe('source');
    expect(compendiumRenders).toBe(0);
  });
  it('keeps the scroll position of each phone tab, for one tooltip', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 700px)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    width = 390;
    let at = 0;
    vi.spyOn(window, 'scrollY', 'get').mockImplementation(() => at);
    vi.stubGlobal('scrollTo', (_x: number, y: number) => (at = y));
    // The page's own header takes 32px above the tabs.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      () => ({ width: 390, left: 0, top: 32 - at }) as DOMRect,
    );
    const show = (tooltip: number) =>
      act(() =>
        root.render(
          <VariantWorkspace
            tooltip={tooltip}
            editor={<div>Editor</div>}
            preview={<div>Preview</div>}
            compendium={<div>Sheet</div>}
          />,
        ),
      );
    const open = (name: string) =>
      act(() =>
        [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
          .find((button) => button.textContent === name)!
          .click(),
      );
    show(1);
    at = 400;
    open('Preview');
    // Its top: the tabs stay where they are, right below the header.
    expect(at).toBe(32);
    at = 150;
    open('Compendium');
    expect(at).toBe(32);
    open('Editor');
    expect(at).toBe(400);
    open('Preview');
    expect(at).toBe(150);
    // Another tooltip starts over; the editor scrolls its own text to the top.
    show(2);
    expect(at).toBe(32);
    at = 90;
    open('Editor');
    expect(at).toBe(32);
    at = 10;
    // Nothing above the tabs was scrolled away yet: it stays in view.
    open('Compendium');
    expect(at).toBe(10);
  });
  it('does no hidden Compendium work on a phone', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 700px)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    width = 390;
    render();
    expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('phone');
    expect(compendiumRenders).toBe(0);
    expect(compendiumEffects).toBe(0);
  });

  it('shows English alone first, and the hidden Compendium does no work at all', () => {
    render();
    expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('split');
    expect(panes()).toEqual(['English source']);
    expect(tab('English')?.getAttribute('aria-selected')).toBe('true');
    expect(tab('Compendium')?.getAttribute('aria-selected')).toBe('false');
    // Typing re-renders the workspace; the Compendium still never renders, mounts, or lays out.
    render();
    render();
    expect(compendiumRenders).toBe(0);
    expect(compendiumEffects).toBe(0);
    expect(host.textContent).not.toContain('Sheet');
    // The "Shows" control stays in the English tab's header.
    expect(host.querySelector('aside')?.textContent).toContain('Shows');
  });

  it('opens the Compendium on its tab, alone, moves focus with it, and remembers the pick', () => {
    render();
    act(() => tab('Compendium')!.click());
    expect(panes()).toEqual(['Compendium pane']);
    expect(compendiumRenders).toBeGreaterThan(0);
    expect(document.activeElement).toBe(tab('Compendium'));
    expect(remembered()).toBe('compendium');
    // A later visit (new workspace) starts on the remembered tab.
    act(() => root.unmount());
    root = createRoot(host);
    render();
    expect(panes()).toEqual(['Compendium pane']);
    // Arrow keys switch back.
    act(() => {
      tab('Compendium')!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
    });
    expect(panes()).toEqual(['English source']);
    expect(document.activeElement).toBe(tab('English'));
    expect(remembered()).toBe('english');
  });

  it('adds no tabs for a translator (English alone) or for English editing (Compendium alone)', () => {
    useSettingsStore.getState().remember({ translatePane: 'compendium' });
    render({ compendium: false });
    expect(host.querySelector('[data-pane-tab]')).toBeNull();
    expect(panes()).toEqual(['English source']);
    expect(host.querySelector('aside h3')?.textContent).toBe('English');
    render({ source: false });
    expect(host.querySelector('[data-pane-tab]')).toBeNull();
    expect(panes()).toEqual(['Compendium pane']);
  });

  it('keeps the one-panel-at-a-time toggle and phone layouts as they were', () => {
    width = 600;
    render();
    expect(host.querySelector('[data-mode]')?.getAttribute('data-mode')).toBe('toggle');
    expect(host.querySelector('[data-pane-tab]')).toBeNull();
    const toggle = [...host.querySelectorAll<HTMLButtonElement>('[data-toggles] button')].find(
      (button) => button.textContent === 'Compendium',
    )!;
    act(() => toggle.click());
    expect(host.querySelector('[data-view]')?.getAttribute('data-view')).toBe('compendium');
    expect(remembered()).toBe('compendium');
  });
});
});
