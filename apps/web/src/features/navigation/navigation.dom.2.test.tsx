// @vitest-environment jsdom
import armourIcons from './exotic-armor-icons.json';
import { act, createContext, createElement, useContext, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShellOverlay } from './ShellOverlay';
import { workspaceShortcutsBlocked } from '../../ui/interaction';
import { ShellSlot, ShellSlotHost, ShellSlotsProvider } from './ShellSlots';
import { picker } from './finderPicker.testUtils';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beginSteppingFrame, disposeSteppingActivity, holdSteppingKey, publishSteppingTarget, pulseStepping, recordSteppingWorkspaceWork, useSteppingActivity } from './steppingActivity';
import type { EditorData } from '../../stores/data';
import { renderToStaticMarkup } from 'react-dom/server';
import { TooltipPreview } from '../preview/TooltipPreview';
import { editorName, exoticPiece, listName, navigationGroups, sharesAllOwners } from './catalog';
import { presentCategories } from '../../services/categoryLabels';
import { TooltipNavigation } from './TooltipNavigation';
import { exoticArmourRowIcon, previewPieceIcon } from './groupIcons';
import type { Tooltip } from '@clarity/core';
import { useConflictStore } from '../../stores/conflicts';
import { useDraftStore } from '../../stores/drafts';
import { useShellNotices } from './useShellNotices';
import { useGlobalDraftStorage } from '../globals/globalDrafts';

describe("ShellOverlay", () => {
let host: HTMLDivElement;

let root: Root;


function Pair({ keepMounted = false, modal = true }: { keepMounted?: boolean; modal?: boolean }) {
  const [open, setOpen] = useState<'a' | 'b' | null>(null);
  const a = useRef<HTMLButtonElement>(null);
  const b = useRef<HTMLButtonElement>(null);
  return (
    <div id="shell-root">
      <button ref={a} type="button" data-testid="open-a" onClick={() => setOpen('a')}>
        A
      </button>
      <button ref={b} type="button" data-testid="open-b" onClick={() => setOpen('b')}>
        B
      </button>
      <ShellOverlay
        open={open === 'a'}
        onClose={() => setOpen((value) => (value === 'a' ? null : value))}
        label="Overlay A"
        anchorRef={a}
        keepMounted={keepMounted}
        modal={modal}
      >
        <button type="button" data-testid="a-first">
          first
        </button>
        <button type="button" data-testid="a-last">
          last
        </button>
        {/* Out of the Tab order (a list row's mouse-only action): never the trap's edge. */}
        <button type="button" tabIndex={-1}>
          skipped
        </button>
      </ShellOverlay>
      <ShellOverlay
        open={open === 'b'}
        onClose={() => setOpen((value) => (value === 'b' ? null : value))}
        label="Overlay B"
        anchorRef={b}
      >
        <button type="button">only</button>
      </ShellOverlay>
    </div>
  );
}


const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

const click = (element: Element) => act(async () => (element as HTMLElement).click());

async function key(target: Element, name: string, shiftKey = false) {
  const event = new KeyboardEvent('keydown', {
    key: name,
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => void target.dispatchEvent(event));
  return event;
}

/** Past the deferred inert: the next animation frame, then a task after it. */
const afterFrame = () =>
  act(
    async () =>
      void (await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))),
  );

const marker = () =>
  [...document.querySelectorAll('[data-shell-overlay]')].map((e) =>
    e.getAttribute('data-shell-overlay'),
  );


beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.querySelectorAll('dialog').forEach((dialog) => dialog.remove());
  document.body.style.overflow = '';
});


describe('ShellOverlay', () => {
  it('dismisses for a portaled dialog only if it belongs to a different opener', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    q('a-first').setAttribute('aria-controls', 'save-markup-test');
    const popup = document.createElement('section');
    popup.id = 'save-markup-test';
    popup.setAttribute('role', 'dialog');
    const copy = document.createElement('button');
    popup.append(copy);
    document.body.append(popup);
    try {
      await act(async () => copy.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
      expect(marker()).toEqual(['Overlay A']);
      popup.id = 'unrelated-markup-test';
      await act(async () => copy.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
      expect(marker()).toEqual([]);
    } finally {
      popup.remove();
    }
  });

  it('marks itself, moves focus in, and Escape closes it and returns focus to the anchor', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    expect(workspaceShortcutsBlocked(new Event('wheel'))).toBe(true);
    expect(marker()).toEqual(['Overlay A']);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Overlay A');
    await key(document.activeElement!, 'Escape');
    expect(workspaceShortcutsBlocked(new Event('wheel'))).toBe(false);
    expect(marker()).toEqual([]);
    expect(document.activeElement).toBe(q('open-a'));
  });

  it('shows one overlay at a time: opening another closes the first', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    expect(marker()).toEqual(['Overlay A']);
    // The first overlay makes the shell inert, so a second opens from an outside click path:
    await act(async () => q('open-b').click());
    expect(marker()).toEqual(['Overlay B']);
  });

  it('keeps Tab inside a modal overlay and wraps at both ends', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    q('a-last').focus();
    expect((await key(q('a-last'), 'Tab')).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(q('a-first'));
    expect((await key(q('a-first'), 'Tab', true)).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(q('a-last'));
  });

  it('makes the shell inert only while a modal overlay is open, after its opening frame', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    // Not in the opening commit (it would restyle the page inside the click); focus is in already.
    expect(shell.hasAttribute('inert')).toBe(false);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Overlay A');
    await afterFrame();
    expect(shell.hasAttribute('inert')).toBe(true);
    await key(document.activeElement!, 'Escape');
    expect(shell.hasAttribute('inert')).toBe(false);
  });

  it('a close before the deferred inert lands leaves the shell interactive', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    await key(document.activeElement!, 'Escape');
    await afterFrame();
    expect(shell.hasAttribute('inert')).toBe(false);
  });

  it('switching overlays before the deferral leaves one inert, removed on the last close', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    await click(q('open-b'));
    expect(marker()).toEqual(['Overlay B']);
    await afterFrame();
    expect(shell.hasAttribute('inert')).toBe(true);
    await key(document.activeElement!, 'Escape');
    await afterFrame();
    expect(shell.hasAttribute('inert')).toBe(false);
  });

  it('keeps an inert another owner set before it opened', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    shell.setAttribute('inert', 'other');
    await act(async () => q('open-a').click());
    await afterFrame();
    await key(document.activeElement!, 'Escape');
    await afterFrame();
    expect(shell.getAttribute('inert')).toBe('other');
  });

  it('keeps Tab inside during the opening frame, before the shell is inert', async () => {
    await act(async () => root.render(<Pair />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    expect(shell.hasAttribute('inert')).toBe(false);
    q('a-last').focus();
    expect((await key(q('a-last'), 'Tab')).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(q('a-first'));
    expect((await key(q('a-first'), 'Tab', true)).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(q('a-last'));
  });

  it('a menu (non-modal) leaves the page interactive and closes when Tab leaves it', async () => {
    await act(async () => root.render(<Pair modal={false} />));
    const shell = document.getElementById('shell-root')!;
    await click(q('open-a'));
    expect(shell.hasAttribute('inert')).toBe(false);
    q('a-last').focus();
    await key(q('a-last'), 'Tab');
    expect(marker()).toEqual([]);
  });

  it('closes on an outside press but not on a press inside or on its own anchor', async () => {
    await act(async () => root.render(<Pair modal={false} />));
    await click(q('open-a'));
    await act(async () => {
      q('a-first').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(marker()).toEqual(['Overlay A']);
    await act(async () => {
      q('open-a').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(marker()).toEqual(['Overlay A']);
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(marker()).toEqual([]);
  });

  it('leaves Escape and Tab to a native dialog above it', async () => {
    await act(async () => root.render(<Pair />));
    await click(q('open-a'));
    const dialog = document.createElement('dialog');
    dialog.setAttribute('open', '');
    document.body.append(dialog);
    const escape = await key(q('a-first'), 'Escape');
    expect(escape.defaultPrevented).toBe(false);
    expect(marker()).toEqual(['Overlay A']);
    expect((await key(q('a-last'), 'Tab')).defaultPrevented).toBe(false);
  });

  it('keeps children mounted but hidden while closed, and unmarked', async () => {
    await act(async () => root.render(<Pair keepMounted />));
    expect(q('a-first')).not.toBeNull();
    expect(q('a-first').closest('[hidden]')).not.toBeNull();
    expect(marker()).toEqual([]);
    await click(q('open-a'));
    expect(q('a-first').closest('[hidden]')).toBeNull();
    expect(marker()).toEqual(['Overlay A']);
  });
});
});

describe("ShellSlots", () => {
let host: HTMLDivElement;

let root: Root;

const Theme = createContext('none');

const slot = (name: string) => host.querySelector(`[data-shell-slot="${name}"]`)!;


function Layout({ children }: { children?: React.ReactNode }) {
  return (
    <ShellSlotsProvider>
      <ShellSlotHost name="left" />
      <ShellSlotHost name="finder" />
      <main>{children}</main>
    </ShellSlotsProvider>
  );
}

function Echo() {
  return <span>{useContext(Theme)}</span>;
}

function show(node: React.ReactNode) {
  act(() => root.render(<Layout>{node}</Layout>));
}


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});


describe('shell slots', () => {
  it('renders a route’s slot content inside the Layout’s host, not where it was written', () => {
    show(
      <section>
        <ShellSlot name="left">Preview column</ShellSlot>
        Page body
      </section>,
    );
    expect(slot('left').textContent).toBe('Preview column');
    expect(host.querySelector('main')!.textContent).toBe('Page body');
    expect(slot('finder').textContent).toBe('');
  });

  it('keeps the publisher’s own context and state: one subtree, never a second copy', () => {
    let mounts = 0;
    function Counter() {
      const [count, setCount] = useState(() => ++mounts);
      return (
        <button type="button" onClick={() => setCount(count + 10)}>
          {count}
        </button>
      );
    }
    show(
      <Theme.Provider value="dark">
        <ShellSlot name="left">
          <Echo />
          <Counter />
        </ShellSlot>
      </Theme.Provider>,
    );
    expect(slot('left').textContent).toBe('dark1');
    act(() => slot('left').querySelector('button')!.click());
    expect(slot('left').textContent).toBe('dark11');
    show(
      <Theme.Provider value="light">
        <ShellSlot name="left">
          <Echo />
          <Counter />
        </ShellSlot>
      </Theme.Provider>,
    );
    expect(slot('left').textContent).toBe('light11');
    expect(mounts).toBe(1);
  });

  it('empties the slot when its route unmounts', () => {
    show(<ShellSlot name="left">Route A</ShellSlot>);
    show(<p>No publisher</p>);
    expect(slot('left').textContent).toBe('');
  });

  it('lets the newest route own a slot, and a route leaving late cannot clear it', () => {
    function Routes({ a, b }: { a: boolean; b: boolean }) {
      return (
        <>
          {a && <ShellSlot name="left">Route A</ShellSlot>}
          {b && <ShellSlot name="left">Route B</ShellSlot>}
        </>
      );
    }
    show(<Routes a b={false} />);
    expect(slot('left').textContent).toBe('Route A');
    // B arrives while A has not unmounted yet: B owns the slot and A renders nothing.
    show(<Routes a b />);
    expect(slot('left').textContent).toBe('Route B');
    // A's late cleanup finds it is no longer the owner.
    show(<Routes a={false} b />);
    expect(slot('left').textContent).toBe('Route B');
    show(<Routes a={false} b={false} />);
    expect(slot('left').textContent).toBe('');
  });

  it('keeps separate slots independent and survives a strict-mode style remount', () => {
    show(
      <>
        <ShellSlot name="left">Left</ShellSlot>
        <ShellSlot name="finder">Finder</ShellSlot>
      </>,
    );
    expect(slot('left').textContent).toBe('Left');
    expect(slot('finder').textContent).toBe('Finder');
    show(<ShellSlot name="finder">Finder</ShellSlot>);
    expect(slot('left').textContent).toBe('');
    expect(slot('finder').textContent).toBe('Finder');
  });

  it('refuses to be used outside a Layout', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => act(() => root.render(<ShellSlot name="left">x</ShellSlot>))).toThrow('Layout');
    error.mockRestore();
    root = createRoot(host);
  });
});
});

describe("exoticArmour", () => {
// Shapes follow the generator's items.json: the perk carries its owning pieces, not the pieces.
const perk = (hash: number, name: string, extra = {}) => ({
  hash,
  name,
  icon: '',
  categoryId: 'armor-trait-exotic',
  inGameDescription: '',
  ...extra,
});

const aeonOwners = {
  owners: [796577360, 859709617, 1654461647, 2615220262],
  ownerNames: {
    796577360: 'Aeon Safe',
    859709617: 'Aeon Soul',
    1654461647: 'Aeon Safe',
    2615220262: 'Aeon Swift',
  },
};

const data = {
  categories: [
    { id: 'armor-trait-exotic', label: 'Exotic Armor', group: 'Armor', order: 10 },
    { id: 'weapon-perk', label: 'Weapon Parts', group: 'Weapons', order: 20 },
  ],
  items: {
    101: perk(101, 'Chaotic Exchanger', {
      icon: '/common/destiny2_content/icons/perk-101.png',
      itemHash: 1906093346,
      itemName: 'Contraverse Hold',
      owners: [1906093346, 3261527845],
      ownerNames: { 1906093346: 'Contraverse Hold', 3261527845: 'Contraverse Hold' },
    }),
    // Owner-less in the data: only itemHash/itemName name the piece.
    102: perk(102, 'Praxic Lift', { itemHash: 77, itemName: 'Praxic Vestment' }),
    103: perk(103, 'Sect of Force', {
      icon: '/common/destiny2_content/icons/perk-103.png',
      itemHash: 796577360,
      itemName: 'Aeon Safe',
      ...aeonOwners,
    }),
    4: perk(4, 'Sect of Insight', { itemHash: 796577360, itemName: 'Aeon Safe', ...aeonOwners }),
    // Not a piece-linked perk: stays as it is.
    5: perk(5, 'Orphan Perk'),
    20: { ...perk(20, 'Outlaw'), categoryId: 'weapon-perk' },
  },
  aliases: {},
  bundle: {
    sourceCommit: 'fixture',
    generatedAt: '2026-11-03T00:00:00Z',
    tooltips: {},
    permissions: { users: {} },
    pushed: {},
  },
} as unknown as EditorData;


const exotic = (source = data, query = '') =>
  navigationGroups(source, query)
    .flatMap((group) => group.sections)
    .find((section) => section.id === 'armor-trait-exotic');


describe('exotic armour in the list', () => {
  it('lists the armour piece, labelled as exotic armour, and opens the same perk hash', () => {
    const section = exotic()!;
    expect(section.label).toBe('Exotic Armor');
    expect(section.items.map((entry) => [entry.hash, entry.name, entry.perkName])).toEqual([
      [103, 'Aeon Safe/Soul/Swift · Sect of Force', 'Sect of Force'],
      [4, 'Aeon Safe/Soul/Swift · Sect of Insight', 'Sect of Insight'],
      [101, 'Contraverse Hold', 'Chaotic Exchanger'],
      [5, 'Orphan Perk', undefined],
      [102, 'Praxic Vestment', 'Praxic Lift'],
    ]);
  });

  it('leaves other categories and the item data itself unchanged', () => {
    expect(data.items[101].name).toBe('Chaotic Exchanger');
    const weapons = navigationGroups(data, '')
      .flatMap((group) => group.sections)
      .find((section) => section.id === 'weapon-perk')!;
    expect(weapons.label).toBe('Weapon Parts');
    expect(weapons.items.map((entry) => entry.name)).toEqual(['Outlaw']);
    expect(listName(data.items[20], data)).toBe('Outlaw');
    expect(listName(data.items[101], data)).toBe('Contraverse Hold');
  });

  it('finds a piece by its own name, by any of a set, and by its perk name', () => {
    for (const query of ['contraverse', 'CONTRAVERSE hold', 'chaotic', 'exchanger']) {
      expect(exotic(data, query)!.items.map((entry) => entry.hash)).toEqual([101]);
    }
    expect(exotic(data, 'praxic vest')!.items.map((entry) => entry.hash)).toEqual([102]);
    expect(exotic(data, 'lift')!.items.map((entry) => entry.hash)).toEqual([102]);
    expect(exotic(data, 'aeon soul')!.items.map((entry) => entry.hash)).toEqual([103, 4]);
    expect(exotic(data, 'sect of insight')!.items.map((entry) => entry.hash)).toEqual([4]);
    expect(exotic(data, 'nothing here')).toBeUndefined();
  });
});


describe('exotic armour row icons', () => {
  const contraverse = `${armourIcons.source.prefix}${(armourIcons.icons as Record<string, string>)['1906093346']}`;
  it('shows the piece icon for one piece and the perk icon for several', () => {
    expect(contraverse).toMatch(/^\/common\/destiny2_content\/icons\/\w+\.jpg$/);
    expect(exoticArmourRowIcon(data.items[101])).toBe(contraverse);
    expect(exoticArmourRowIcon(data.items[103])).toBe(
      '/common/destiny2_content/icons/perk-103.png',
    );
    // Owner-less in the data (itemHash only): an unknown piece keeps an empty box.
    expect(exoticArmourRowIcon(data.items[102])).toBe('');
    expect(
      exoticArmourRowIcon(perk(7, 'Lone', { icon: '/p.png', itemHash: 1906093346 }) as never),
    ).toBe(contraverse);
    // Other categories keep the row's own icon.
    expect(exoticArmourRowIcon(data.items[20])).toBeUndefined();
  });

  it('uses itemHash for Eunoia when generator owners are absent, including the preview', () => {
    const eunoia = perk(2826938963, "Consul's Pitch", {
      icon: '/common/destiny2_content/icons/ae8c3388b411cf880f9dd76de7e79072.png',
      itemHash: 3481695565,
      itemName: 'Eunoia',
    });
    const icon = `${armourIcons.source.prefix}${armourIcons.icons['3481695565']}`;
    expect(icon).toBe('/common/destiny2_content/icons/2964b23eaa7ace60ac320c51dc500198.jpg');
    for (const owners of [undefined, []]) {
      const item = { ...eunoia, owners };
      expect(exoticArmourRowIcon(item as never)).toBe(icon);
      expect(exoticPiece(item as never)).toBe('Eunoia');
      expect(editorName(item as never)).toBe("Eunoia · Consul's Pitch");
      expect(previewPieceIcon(item as never)).toBe(icon);
    }
    expect(exoticArmourRowIcon(perk(9, 'Unknown', { icon: '/perk.png' }) as never)).toBe('');
  });

  it('leaves the box empty for a piece missing from the icon file, never another icon', () => {
    const missing = perk(8, 'Unknown Perk', {
      icon: '/common/destiny2_content/icons/perk-8.png',
      owners: [11, 12],
      ownerNames: { 11: 'Unlisted Piece', 12: 'Unlisted Piece' },
    });
    expect(exoticArmourRowIcon(missing as never)).toBe('');
  });
});


describe('exotic class items', () => {
  // Generator shape (v2 f9a3a36): every class item perk is on all three class items.
  const spirit = {
    ...perk(30, 'Spirit of the Swarm', {
      icon: '/common/destiny2_content/icons/spirit-30.png',
      owners: [266021826, 2273643087, 2809120022],
      ownerNames: { 266021826: 'Stoicism', 2273643087: 'Solipsism', 2809120022: 'Relativism' },
    }),
    categoryId: 'armor-trait-exotic-class-item',
  };
  const withClassItems = {
    ...data,
    categories: presentCategories([
      ...data.categories,
      {
        id: 'armor-trait-exotic-class-item',
        label: 'Exotic Class Item Perks',
        group: 'Armor',
        order: 11,
      },
    ]),
    items: { ...data.items, 30: spirit },
  } as unknown as EditorData;
  const sections = () => navigationGroups(withClassItems, '').flatMap((group) => group.sections);

  it('lists every class item perk in its own category, after Exotic Armor', () => {
    const ids = sections().map((section) => section.id);
    expect(ids.indexOf('armor-trait-exotic-class-item')).toBe(
      ids.indexOf('armor-trait-exotic') + 1,
    );
    const section = sections().find((entry) => entry.id === 'armor-trait-exotic-class-item')!;
    expect(section.label).toBe('Exotic Class Items');
    expect(section.grouping).toBeUndefined();
    expect(section.items.map((entry) => [entry.hash, entry.name])).toEqual([
      [30, 'Spirit of the Swarm'],
    ]);
    expect(
      sections()
        .find((entry) => entry.id === 'armor-trait-exotic')!
        .items.some((entry) => entry.hash === 30),
    ).toBe(false);
  });

  it('drops the per-row shared mark only where every entry has the same owners', () => {
    const other = { ...spirit, hash: 31, name: 'Spirit of the Star-Eater' };
    expect(sharesAllOwners([spirit, other] as never)).toBe(true);
    expect(sharesAllOwners([spirit, { ...other, owners: [266021826, 2273643087] }] as never)).toBe(
      false,
    );
    expect(sharesAllOwners([spirit] as never)).toBe(false);
    expect(sharesAllOwners([data.items[101], data.items[102]])).toBe(false);
  });

  it('keeps the perk name and the perk icon', () => {
    expect(editorName(spirit as never)).toBe('Spirit of the Swarm');
    expect(exoticArmourRowIcon(spirit as never)).toBeUndefined();
  });
});


describe('exotic armour in the editor headings', () => {
  it('names the open item "Piece · Perk", and leaves every other item alone', () => {
    expect(editorName(data.items[101])).toBe('Contraverse Hold · Chaotic Exchanger');
    expect(editorName(data.items[102])).toBe('Praxic Vestment · Praxic Lift');
    expect(editorName(data.items[103])).toBe('Aeon Safe/Soul/Swift · Sect of Force');
    expect(editorName(data.items[5])).toBe('Orphan Perk');
    expect(editorName(data.items[20])).toBe('Outlaw');
    expect(exoticPiece(data.items[20])).toBeUndefined();
    expect(data.items[101].name).toBe('Chaotic Exchanger');
  });

  it('keeps the piece of a perk named after it, so the perk name still shows', () => {
    const striders = perk(6, 'Blastwave Striders', {
      itemHash: 1188437342,
      itemName: 'Blastwave Striders',
      owners: [1188437342],
      ownerNames: { 1188437342: 'Blastwave Striders' },
    }) as unknown as EditorData['items'][number];
    expect(exoticPiece(striders)).toBe('Blastwave Striders');
    expect(editorName(striders)).toBe('Blastwave Striders · Blastwave Striders');
  });

  it('shows the piece above the perk in the preview header, only when there is one', () => {
    const markup = (piece?: string, pieceIcon?: string) =>
      renderToStaticMarkup(
        <TooltipPreview
          text=""
          lang="en"
          name="Chaotic Exchanger"
          piece={piece}
          pieceIcon={pieceIcon}
          icon="/common/destiny2_content/icons/perk-101.png"
          globals={{ variables: '', titles: '' }}
        />,
      );
    const header = document.createElement('div');
    header.innerHTML = markup('Contraverse Hold');
    expect(header.querySelector('header')?.textContent).toBe('Contraverse HoldChaotic Exchanger');
    expect(header.querySelector('header [title]')).toBeNull();
    expect(markup()).not.toContain('Contraverse');
    // The piece icon sits in the piece row; the perk keeps its own icon beside the identity.
    const withIcon = markup('Contraverse Hold', '/common/destiny2_content/icons/piece.jpg');
    header.innerHTML = withIcon;
    expect([...header.querySelectorAll('img')].map((image) => image.src)).toEqual([
      'https://www.bungie.net/common/destiny2_content/icons/perk-101.png',
      'https://www.bungie.net/common/destiny2_content/icons/piece.jpg',
    ]);
    expect(
      header.querySelector('img[src$="piece.jpg"]')?.parentElement?.nextElementSibling?.textContent,
    ).toBe('Contraverse Hold');
    // A piece missing from the icon file keeps an empty box; no piece icon without a piece name.
    header.innerHTML = markup('Contraverse Hold', '');
    expect(header.querySelectorAll('img')).toHaveLength(1);
    expect(header.querySelector('[class*="pieceName"]')?.previousElementSibling?.textContent).toBe(
      '',
    );
    expect(markup('', '/common/destiny2_content/icons/piece.jpg')).not.toContain('piece.jpg');
  });

  it('gives the header the piece icon only for a named single piece', () => {
    const contraverse = `${armourIcons.source.prefix}${(armourIcons.icons as Record<string, string>)['1906093346']}`;
    expect(previewPieceIcon(data.items[101])).toBe(contraverse);
    // Aeon (several pieces) and other categories: no piece icon; unknown pieces: empty box.
    expect(previewPieceIcon(data.items[103])).toBeUndefined();
    expect(previewPieceIcon(data.items[102])).toBe('');
    expect(previewPieceIcon(data.items[20])).toBeUndefined();
    const striders = perk(6, 'Blastwave Striders', {
      itemHash: 1188437342,
      itemName: 'Blastwave Striders',
      owners: [1188437342],
      ownerNames: { 1188437342: 'Blastwave Striders' },
    });
    // A perk named after its piece shows the piece row, so it gets the piece icon too.
    expect(previewPieceIcon(striders as never)).toMatch(/^\/common\//);
  });
});


describe('exotic armour in the finder', () => {
  let host: HTMLDivElement;
  let root: Root;
  function Echo() {
    const location = useLocation();
    return <output data-route="">{location.pathname}</output>;
  }
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    disposeSteppingActivity();
    host.remove();
  });
  const mount = (path: string) =>
    act(async () =>
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/t/:hash"
              element={
                <>
                  <TooltipNavigation data={data} />
                  <Echo />
                </>
              }
            />
          </Routes>
        </MemoryRouter>,
      ),
    );
  const field = () => host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
  const options = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')];

  it('deep links to a perk hash still open it, shown under its piece name', async () => {
    await mount('/t/101');
    expect(field().value).toBe('Contraverse Hold');
    expect(picker(host, 'Category')!.title).toBe('Exotic Armor');
    await act(async () => root.render(null));
    await mount('/t/4');
    expect(field().value).toBe('Aeon Safe/Soul/Swift · Sect of Insight');
  });

  it('shows the piece icon on a one-piece row and the perk icon on an Aeon row', async () => {
    await mount('/t/101');
    await act(async () => field().click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    const icon = (text: string) =>
      options()
        .find((option) => option.textContent?.includes(text))!
        .querySelector('img')
        ?.getAttribute('src');
    expect(icon('Contraverse Hold')).toBe(
      `https://www.bungie.net${armourIcons.source.prefix}${(armourIcons.icons as Record<string, string>)['1906093346']}`,
    );
    expect(icon('Sect of Force')).toBe(
      'https://www.bungie.net/common/destiny2_content/icons/perk-103.png',
    );
  });

  it('shows the perk beside the piece, and a search by perk selects the piece row', async () => {
    await mount('/t/101');
    await act(async () => field().click());
    const row = options().find((option) => option.textContent?.includes('Contraverse Hold'))!;
    expect(row.querySelector('small')!.textContent).toBe('Chaotic Exchanger');
    // A set's rows name the pieces once and keep each perk on the right; the slash list is the
    // shared mark, so the small text does not repeat it.
    const aeon = options().filter((option) => option.textContent?.startsWith('Aeon'));
    expect(aeon.map((option) => option.querySelector('[class*=name]')!.textContent)).toEqual([
      'Aeon Safe/Soul/Swift',
      'Aeon Safe/Soul/Swift',
    ]);
    expect(aeon.map((option) => option.querySelector('small')!.textContent)).toEqual([
      'Sect of Force',
      'Sect of Insight',
    ]);
    expect(aeon[0].title).toMatch(/^Shared perk — used on: Aeon Safe, Aeon Soul, Aeon Swift/);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        field(),
        'praxic lift',
      );
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(options().map((option) => option.querySelector('[class*=name]')!.textContent)).toEqual([
      'Praxic Vestment',
    ]);
    await act(async () =>
      field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    expect(host.querySelector('[data-route]')!.textContent).toBe('/t/102');
  });
});
});

describe("steppingActivity", () => {
afterEach(() => {
  disposeSteppingActivity();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});


it('gives a costly frame and pending physical input room without extending the burst', () => {
  vi.useFakeTimers();
  let pending = false;
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } });
  pulseStepping();
  const finish = beginSteppingFrame();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  vi.advanceTimersByTime(17);
  finish();
  recordSteppingWorkspaceWork(17);
  pulseStepping();
  beginSteppingFrame()();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  beginSteppingFrame()();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  vi.advanceTimersByTime(25);
  beginSteppingFrame()();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(false);
  pending = true;
  beginSteppingFrame()();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  vi.advanceTimersByTime(15);
  expect(useSteppingActivity.getState()).toMatchObject({ active: false, deferWorkspace: false });
});


it('catches up on the next free frame and cancels obsolete handoffs on new input', () => {
  vi.useFakeTimers();
  let pending = true;
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  const cancelled = vi.fn();
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    callbacks.set(++nextId, run);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', cancelled);
  pulseStepping();
  beginSteppingFrame()();
  const obsolete = nextId;
  vi.advanceTimersByTime(4);
  pulseStepping();
  expect(cancelled).toHaveBeenCalledWith(obsolete);
  callbacks.get(obsolete)!(0);
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  beginSteppingFrame()();
  pending = false;
  vi.advanceTimersByTime(8);
  callbacks.get(nextId)!(0);
  expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: false });
});


it('coalesces input activity without notifying React until the route frame', () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  const unsubscribe = useSteppingActivity.subscribe(changed);
  for (let packet = 0; packet < 300; packet++) pulseStepping();
  expect(changed).not.toHaveBeenCalled();
  beginSteppingFrame()();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: true });
  unsubscribe();
});


it('resumes the URL on a free frame while a costly async document still waits', () => {
  vi.useFakeTimers();
  let pending = true;
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    callbacks.set(++nextId, run);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const resume = vi.fn();
  pulseStepping(undefined, resume);
  beginSteppingFrame()();
  recordSteppingWorkspaceWork(30);
  pending = false;
  vi.advanceTimersByTime(9);
  callbacks.get(nextId)!(0);
  expect(resume).toHaveBeenCalledOnce();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
  vi.advanceTimersByTime(29);
  callbacks.get(nextId)!(0);
  expect(useSteppingActivity.getState().deferWorkspace).toBe(false);
});


it('uses the boundary fallback frame directly instead of adding another URL handoff frame', () => {
  vi.useFakeTimers();
  let pending = true;
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => pending } });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    callbacks.set(++nextId, run);
    return nextId;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const resume = vi.fn();
  pulseStepping(undefined, resume);
  beginSteppingFrame()();
  recordSteppingWorkspaceWork(30);
  pending = false;
  vi.advanceTimersByTime(4);
  pulseStepping();
  const fallback = nextId;
  vi.advanceTimersByTime(8);
  callbacks.get(fallback)!(0);
  expect(resume).toHaveBeenCalledOnce();
  expect(useSteppingActivity.getState().deferWorkspace).toBe(true);
});


describe('physical navigation key holds', () => {
  it('stays suspended through the initial delay and slow or irregular repeats', () => {
    vi.useFakeTimers();
    holdSteppingKey('ArrowDown');
    vi.advanceTimersByTime(600);
    expect(useSteppingActivity.getState().active).toBe(true);
    for (const gap of [47, 250, 800]) {
      pulseStepping();
      vi.advanceTimersByTime(gap);
      expect(useSteppingActivity.getState().active).toBe(true);
    }
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown' }));
    vi.advanceTimersByTime(39);
    expect(useSteppingActivity.getState().active).toBe(true);
    vi.advanceTimersByTime(1);
    expect(useSteppingActivity.getState().active).toBe(false);
  });

  it('settles a single tap after 40 ms and ignores unrelated key release', () => {
    vi.useFakeTimers();
    holdSteppingKey('ArrowUp');
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'a' }));
    vi.advanceTimersByTime(100);
    expect(useSteppingActivity.getState().active).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp' }));
    vi.advanceTimersByTime(40);
    expect(useSteppingActivity.getState().active).toBe(false);
  });

  it.each(['blur', 'visibilitychange', 'modifier', 'dispose'])('releases on %s', (reason) => {
    vi.useFakeTimers();
    const release = holdSteppingKey('ArrowDown');
    if (reason === 'blur') window.dispatchEvent(new Event('blur'));
    else if (reason === 'visibilitychange') document.dispatchEvent(new Event('visibilitychange'));
    else if (reason === 'modifier')
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
    else release();
    vi.advanceTimersByTime(40);
    expect(useSteppingActivity.getState().active).toBe(false);
    release(); // Cleanup after an external release must remain harmless.
    expect(useSteppingActivity.getState().active).toBe(false);
  });
});


it.each([false, true])('disposes pending activity and quiet work (held: %s)', (held) => {
  vi.useFakeTimers();
  const land = vi.fn();
  const resume = vi.fn();
  const release = held ? holdSteppingKey('ArrowDown') : undefined;
  pulseStepping(land, resume);
  publishSteppingTarget('/t/11', land, resume);
  beginSteppingFrame()();
  expect(vi.getTimerCount()).toBeGreaterThan(0);
  disposeSteppingActivity();
  expect(vi.getTimerCount()).toBe(0);
  expect(useSteppingActivity.getState()).toEqual({
    active: false,
    deferWorkspace: false,
    target: undefined,
  });
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowDown' }));
  window.dispatchEvent(new Event('blur'));
  release?.();
  vi.runAllTimers();
  expect(vi.getTimerCount()).toBe(0);
  expect(land).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
  disposeSteppingActivity();
  pulseStepping();
  vi.advanceTimersByTime(40);
  expect(useSteppingActivity.getState().active).toBe(false);
});


describe('a first frame that overran a frame', () => {
  function frames() {
    let nextId = 0;
    const callbacks = new Map<number, FrameRequestCallback>();
    vi.stubGlobal('navigator', { scheduling: { isInputPending: () => false } });
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
      callbacks.set(++nextId, run);
      return nextId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => callbacks.delete(id));
    return () => {
      const [id, run] = [...callbacks].at(-1)!;
      callbacks.delete(id);
      run(0);
    };
  }

  it('keeps the next frame free of document work, then admits it', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    const resume = vi.fn();
    pulseStepping(undefined, resume);
    const finish = beginSteppingFrame();
    vi.advanceTimersByTime(30);
    finish();
    // The following frame catches the address up but still holds the document.
    nextFrame();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: true });
    // The burst stays open past the 40 ms quiet timer while the frame is held.
    vi.advanceTimersByTime(16);
    nextFrame();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: false });
  });

  it('lets a second packet that arrives in the held frame keep the document deferred', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    pulseStepping();
    const finish = beginSteppingFrame();
    vi.advanceTimersByTime(30);
    finish();
    nextFrame();
    vi.advanceTimersByTime(16);
    pulseStepping();
    beginSteppingFrame()();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: true });
  });

  it('does not hold after a cheap first frame', () => {
    vi.useFakeTimers();
    const nextFrame = frames();
    pulseStepping();
    const finish = beginSteppingFrame();
    vi.advanceTimersByTime(8);
    finish();
    vi.advanceTimersByTime(8);
    nextFrame();
    expect(useSteppingActivity.getState()).toMatchObject({ active: true, deferWorkspace: false });
  });
});
});

describe("useShellNotices.conflicts", () => {
const entry = (text: string) => ({
  text,
  updatedAt: '2026-11-03T10:00:00.000Z',
  updatedBy: 'alice',
});

const tooltip = (text: string): Tooltip => ({
  hash: 10,
  text: { en: entry(text) },
  associated: [],
});

const marked = '<<<<<<< mine\nm\n=======\nt\n>>>>>>> theirs';


function Probe() {
  renders++;
  const notices = useShellNotices();
  return createElement(
    'ul',
    null,
    notices.map((notice) =>
      createElement(
        'li',
        { key: notice.id, 'data-id': notice.id },
        notice.text,
        ...(notice.actions ?? []).map((action) =>
          createElement('button', { key: action.label, onClick: action.onClick }, action.label),
        ),
      ),
    ),
  );
}


let host: HTMLDivElement;

let root: Root;

let renders = 0;

const original = useDraftStore.getState();

const ids = () => [...host.querySelectorAll('li')].map((li) => li.getAttribute('data-id'));

const render = () =>
  act(() => root.render(createElement(MemoryRouter, null, createElement(Probe))));


beforeEach(() => {
  useGlobalDraftStorage.setState({ failed: false });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  renders = 0;
  useDraftStore.setState({ drafts: {}, hydrated: true, external: false, error: null, pending: 0 });
  useConflictStore.setState({ scope: '1', sessions: {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDraftStore.setState(original);
  useConflictStore.setState({ scope: null, sessions: {} });
  vi.useRealTimers();
});


describe('conflict notices', () => {
  it('shows failed globals draft storage in the shell until recovery', () => {
    render();
    act(() => useGlobalDraftStorage.setState({ failed: true }));
    expect(ids()).toEqual(['global-draft-storage']);
    expect(host.textContent).toContain('Could not update the draft on this device');
    act(() => useGlobalDraftStorage.setState({ failed: false }));
    expect(ids()).toEqual([]);
  });
  it('keeps brief draft writes out of shell renders and preserves slow-write and error notices', () => {
    vi.useFakeTimers();
    render();
    const initial = renders;
    for (let i = 0; i < 3; i++) {
      act(() => useDraftStore.setState({ pending: 1 }));
      act(() => vi.advanceTimersByTime(100));
      act(() => useDraftStore.setState({ pending: 0 }));
    }
    expect(renders).toBe(initial);
    expect(ids()).toEqual([]);
    act(() => useDraftStore.setState({ pending: 1 }));
    act(() => vi.advanceTimersByTime(799));
    expect(renders).toBe(initial);
    act(() => vi.advanceTimersByTime(1));
    expect(ids()).toEqual(['draft-saving']);
    act(() => useDraftStore.setState({ pending: 0 }));
    expect(ids()).toEqual([]);
    act(() => useDraftStore.setState({ pending: 1, error: 'Storage failed' }));
    expect(ids()).toEqual(['draft-storage']);
    expect(host.textContent).toContain('Storage failed');
  });

  it('says nothing about text blocks (the editor shows those)', () => {
    useDraftStore.setState({ drafts: { 10: { base: tooltip('a'), next: tooltip(marked) } } });
    render();
    expect(ids()).toEqual([]);
  });

  it('points to the rows when a conflict needs a choice', () => {
    useDraftStore.setState({ drafts: { 10: { base: tooltip('a'), next: tooltip('b') } } });
    useConflictStore.setState({
      sessions: {
        10: {
          hash: 10,
          base: tooltip('a'),
          head: null,
          mine: tooltip('b'),
          rows: { $exists: null },
        },
      },
    });
    render();
    expect(ids()).toEqual(['conflict-rows']);
    expect(host.textContent).toContain('1 conflict needs your choice before saving');
  });

  it('asks Reload or Keep mine when another tab wrote and conflicts are open', () => {
    useDraftStore.setState({
      external: true,
      drafts: { 10: { base: tooltip('a'), next: tooltip(marked) } },
    });
    render();
    expect(ids()).toEqual(['drafts-other-tab']);
    const labels = [...host.querySelectorAll('button')].map((button) => button.textContent);
    expect(labels).toEqual(['Reload', 'Keep mine']);
    // Without an open conflict another tab's write asks nothing.
    act(() => useDraftStore.setState({ drafts: {} }));
    expect(ids()).toEqual([]);
  });

  it('Reload and Keep mine call the draft store', () => {
    const reload = vi.fn().mockResolvedValue(undefined);
    const keep = vi.fn().mockResolvedValue(undefined);
    useDraftStore.setState({
      external: true,
      drafts: { 10: { base: tooltip('a'), next: tooltip(marked) } },
      reloadFromStorage: reload,
      keepMine: keep,
    });
    render();
    const [reloadButton, keepButton] = [...host.querySelectorAll('button')];
    act(() => reloadButton!.click());
    expect(reload).toHaveBeenCalledTimes(1);
    act(() => keepButton!.click());
    expect(keep).toHaveBeenCalledTimes(1);
  });
});
});
