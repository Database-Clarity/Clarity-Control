// @vitest-environment jsdom
import { act } from 'react';
import { picker, pickOption } from './finderPicker.testUtils';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { FinderSheetCloseContext, FinderSheetContext } from './FinderSheetContext';
import { TooltipNavigation } from './TooltipNavigation';
import { disposeSteppingActivity } from './steppingActivity';
import {
  observeNativeDialogShortcutOwner,
  registerWorkspaceShortcutOwner,
} from '../../ui/interaction';

const item = (hash: number, name: string, categoryId: string, extra = {}) => ({
  hash,
  name,
  icon: '',
  categoryId,
  inGameDescription: '',
  ...extra,
});
const data = {
  categories: [
    { id: 'armor', label: 'Armor', group: 'Gear', order: 1 },
    { id: 'weapons', label: 'Weapons', group: 'Gear', order: 2 },
  ],
  items: {
    10: item(10, 'Alpha helm', 'armor'),
    11: item(11, 'Beta helm', 'armor', { owners: [30, 31] }),
    12: item(12, 'Gamma helm', 'armor'),
    20: item(20, 'Delta rifle', 'weapons'),
    21: item(21, 'Epsilon rifle', 'weapons'),
  },
  aliases: {},
  bundle: {
    sourceCommit: 'fixture',
    generatedAt: '2026-11-01T00:00:00Z',
    tooltips: {},
    permissions: { users: {} },
    pushed: {},
  },
} as unknown as EditorData;

let host: HTMLDivElement;
let root: Root;
const originalDrafts = useDraftStore.getState();

function Echo() {
  const location = useLocation();
  return <output data-route="">{`${location.pathname}${location.search}`}</output>;
}
async function mount(path = '/t/10?lang=de', source: EditorData = data) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/t/:hash"
            element={
              <>
                <TooltipNavigation data={source} />
                <Echo />
              </>
            }
          />
        </Routes>
      </MemoryRouter>,
    ),
  );
}
const field = () => host.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const options = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')];
const route = () => host.querySelector('[data-route]')!.textContent;
/**
 * Stepping lands through animation frames and a quiet timer measured with
 * performance.now(). On the fake clock those run in a fixed order, however
 * slow the machine is, so a wait means simulated time, never wall time.
 */
const elapse = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function paintGlobals() {
  await elapse(60);
}
async function type(value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
    field().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function press(name: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: name,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  await act(async () => void field().dispatchEvent(event));
  await elapse(50);
  return event;
}
const open = () => act(async () => field().click());

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'performance',
    ],
  });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  useDraftStore.setState({ drafts: {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useDraftStore.setState(originalDrafts);
  // Held keys and the quiet timer are module state: never let them reach the
  // next test or fire after the jsdom window is gone.
  disposeSteppingActivity();
  vi.useRealTimers();
});

describe('tooltip finder combobox', () => {
  it('opens and sizes from observer entries without forcing list geometry', async () => {
    const callbacks = new Map<Element, Set<ResizeObserverCallback>>();
    const report = (list: Element) => {
      const entry = {
        target: list,
        contentRect: new DOMRectReadOnly(0, 0, 100, 28),
        borderBoxSize: [],
        contentBoxSize: [],
        devicePixelContentBoxSize: [],
      };
      for (const callback of [...callbacks.get(list)!]) callback([entry], {} as ResizeObserver);
    };
    let observed = false;
    let scrollPosition = 0;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element) {
          callbacks.set(target, (callbacks.get(target) ?? new Set()).add(this.callback));
        }
        disconnect() {
          for (const active of callbacks.values()) active.delete(this.callback);
        }
      },
    );
    const height = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute('role') === 'listbox') throw Error('Forced finder layout');
        return 0;
      });
    const scrollRead = vi.spyOn(Element.prototype, 'scrollTop', 'get').mockImplementation(function (
      this: Element,
    ) {
      if (this.getAttribute('role') === 'listbox' && !observed)
        throw Error('Premature scroll geometry');
      return scrollPosition;
    });
    // The popup's place is read before it is in the page.
    const readPlace = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(() => {
        if (!observed && host.querySelector('[role="listbox"]')) throw Error('Forced popup layout');
        return new DOMRect(0, 0, 200, 36);
      });
    const scrollWrite = vi
      .spyOn(Element.prototype, 'scrollTop', 'set')
      .mockImplementation((value) => {
        scrollPosition = value;
      });
    try {
      await mount();
      await open();
      const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
      expect(readPlace).toHaveBeenCalled();
      expect(list.parentElement!.style.width).toBe('480px');
      observed = true;
      await act(async () => report(list));
      await press('End');
      await act(async () => report(list));
      expect(list.scrollTop).toBe(56);
      expect(field().getAttribute('aria-activedescendant')).toBe(options().at(-1)!.id);
    } finally {
      height.mockRestore();
      scrollRead.mockRestore();
      scrollWrite.mockRestore();
      readPlace.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('keeps an open popup inside the usable viewport when the header moves', async () => {
    await mount();
    const html = document.documentElement;
    let place: ResizeObserverCallback | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(target: Element) {
          if (target === html) place = this.callback;
        }
        disconnect() {}
      },
    );
    const client = vi.spyOn(html, 'clientWidth', 'get').mockReturnValue(600);
    const usable = vi.spyOn(html, 'offsetWidth', 'get').mockReturnValue(585);
    const combo = field().parentElement!.parentElement!;
    const anchor = vi
      .spyOn(combo, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(200, 0, 200, 36));
    try {
      await open();
      const popup = host.querySelector('[role="listbox"]')!.parentElement!;
      expect(popup.style.width).toBe('480px');
      expect(popup.style.left).toBe('-103px');

      client.mockReturnValue(430);
      usable.mockReturnValue(415);
      anchor.mockReturnValue(new DOMRect(180, 0, 180, 36));
      place!([], {} as ResizeObserver);
      expect(popup.style.width).toBe('399px');
      expect(popup.style.left).toBe('-172px');
    } finally {
      anchor.mockRestore();
      usable.mockRestore();
      client.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('repositions an open popup when only the combo position changes', async () => {
    await mount();
    const observe = vi.fn();
    const disconnect = vi.fn();
    let move: IntersectionObserverCallback;
    let margin: string | undefined;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit) {
          move = callback;
          margin = options.rootMargin;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );
    const html = document.documentElement;
    const client = vi.spyOn(html, 'clientWidth', 'get').mockReturnValue(600);
    const usable = vi.spyOn(html, 'offsetWidth', 'get').mockReturnValue(585);
    const combo = field().parentElement!.parentElement!;
    const anchor = vi
      .spyOn(combo, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(200.25, 0, 200, 36));
    try {
      await open();
      const popup = host.querySelector('[role="listbox"]')!.parentElement!;
      expect(observe).toHaveBeenCalledWith(combo);
      expect(margin).toBe('0px -184px 0px -200px');
      expect(popup.style.left).toBe('-103.25px');

      const moved = new DOMRect(224.25, 0, 200, 36);
      anchor.mockReturnValue(moved);
      move!(
        [{ boundingClientRect: moved } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      expect(popup.style.width).toBe('480px');
      expect(popup.style.left).toBe('-127.25px');

      const beforeClose = disconnect.mock.calls.length;
      await press('Escape');
      expect(disconnect).toHaveBeenCalledTimes(beforeClose + 1);
      move!(
        [{ boundingClientRect: new DOMRect(200.25, 0, 200, 36) } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      expect(disconnect).toHaveBeenCalledTimes(beforeClose + 1);
    } finally {
      anchor.mockRestore();
      usable.mockRestore();
      client.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('lets the phone sheet step itself but blocks an unrelated modal before landing', async () => {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/t/10']}>
          <div data-shell-overlay="Find" role="dialog" aria-modal="true">
            <FinderSheetContext.Provider value={true}>
              <TooltipNavigation data={data} variant="sheet" />
            </FinderSheetContext.Provider>
          </div>
          <Echo />
        </MemoryRouter>,
      ),
    );
    const releaseSheet = registerWorkspaceShortcutOwner(
      host.querySelector('[data-shell-overlay]')!,
    );
    const next = () => host.querySelector<HTMLButtonElement>('[aria-label="Next tooltip"]')!;
    await act(async () => next().click());
    await elapse(50);
    expect(route()).toBe('/t/11');
    const modal = document.createElement('dialog');
    modal.setAttribute('open', '');
    document.body.append(modal);
    const releaseModal = observeNativeDialogShortcutOwner(modal);
    try {
      await act(async () => next().click());
      await elapse(50);
      expect(route()).toBe('/t/11');
    } finally {
      releaseModal();
      modal.remove();
      releaseSheet();
    }
  });

  it('swipes the phone header trigger on touch, cancels on multi-touch/cancel, and stands down behind overlays', async () => {
    const pointer = (
      type: 'pointerdown' | 'pointerup' | 'pointercancel',
      { x, y = 20, id = 1, primary = true, kind = 'touch' }: {
        x: number;
        y?: number;
        id?: number;
        primary?: boolean;
        kind?: string;
      },
    ) =>
      Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }), {
        pointerId: id,
        isPrimary: primary,
        pointerType: kind,
      });
    const clicks = vi.fn();
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/t/10']}>
          <button type="button" data-tooltip-finder onClick={clicks}>
            Alpha helm
          </button>
          <FinderSheetContext.Provider value={false}>
            <TooltipNavigation data={data} variant="sheet" />
          </FinderSheetContext.Provider>
          <Echo />
        </MemoryRouter>,
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>('[data-tooltip-finder]')!;

    // Swipe left steps next and swallows the lifted swipe's click.
    await act(async () => {
      trigger.dispatchEvent(pointer('pointerdown', { x: 200 }));
      trigger.dispatchEvent(pointer('pointerup', { x: 120 }));
      trigger.click();
    });
    await elapse(50);
    expect(route()).toBe('/t/11');
    expect(clicks).not.toHaveBeenCalled();

    // A later tap clears any pending swallow and opens the finder.
    await act(async () => {
      trigger.dispatchEvent(pointer('pointerdown', { x: 200 }));
      trigger.dispatchEvent(pointer('pointerup', { x: 202 }));
      trigger.click();
    });
    expect(clicks).toHaveBeenCalledTimes(1);

    // Multi-touch (a second finger touching down before the primary lifts) cancels the swipe.
    await act(async () => {
      trigger.dispatchEvent(pointer('pointerdown', { x: 200, id: 1, primary: true }));
      document.body.dispatchEvent(pointer('pointerdown', { x: 250, id: 2, primary: false }));
      trigger.dispatchEvent(pointer('pointerup', { x: 100, id: 1, primary: true }));
    });
    await elapse(50);
    expect(route()).toBe('/t/11');

    // pointercancel (e.g. vertical scroll takeover) cancels the swipe.
    await act(async () => {
      trigger.dispatchEvent(pointer('pointerdown', { x: 200 }));
      trigger.dispatchEvent(pointer('pointercancel', { x: 200 }));
      trigger.dispatchEvent(pointer('pointerup', { x: 100 }));
    });
    await elapse(50);
    expect(route()).toBe('/t/11');

    // Fine pointer (mouse) drags do not swipe.
    await act(async () => {
      trigger.dispatchEvent(pointer('pointerdown', { x: 200, kind: 'mouse' }));
      trigger.dispatchEvent(pointer('pointerup', { x: 100, kind: 'mouse' }));
    });
    await elapse(50);
    expect(route()).toBe('/t/11');

    // Another open overlay blocks swiping behind it.
    const overlay = document.createElement('div');
    document.body.append(overlay);
    const releaseOverlay = registerWorkspaceShortcutOwner(overlay);
    try {
      await act(async () => {
        trigger.dispatchEvent(pointer('pointerdown', { x: 200 }));
        trigger.dispatchEvent(pointer('pointerup', { x: 100 }));
      });
      await elapse(50);
      expect(route()).toBe('/t/11');
    } finally {
      releaseOverlay();
      overlay.remove();
    }

    // Swipe right steps back without emitting a click; the next tap still clears swallow and opens.
    await act(async () => {
      trigger.dispatchEvent(pointer('pointerdown', { x: 120 }));
      trigger.dispatchEvent(pointer('pointerup', { x: 200 }));
    });
    await elapse(50);
    expect(route()).toBe('/t/10');
    await act(async () => {
      trigger.dispatchEvent(pointer('pointerdown', { x: 200 }));
      trigger.dispatchEvent(pointer('pointerup', { x: 200 }));
      trigger.click();
    });
    expect(clicks).toHaveBeenCalledTimes(2);
  });
  it('windows a large category while keeping End and its active descendant usable', async () => {
    const many = {
      ...data,
      items: Object.fromEntries(
        Array.from({ length: 800 }, (_, i) => [
          1000 + i,
          item(1000 + i, `Armor ${String(i).padStart(3, '0')}`, 'armor'),
        ]),
      ),
    } as EditorData;
    await mount('/t/1000', many);
    await open();
    expect(options().length).toBeLessThan(220);
    await press('End');
    const active = host.querySelector(`[id="${field().getAttribute('aria-activedescendant')}"]`);
    expect(active?.textContent).toContain('Armor 799');
    expect(active?.getAttribute('aria-posinset')).toBe('800');
    expect(active?.getAttribute('aria-setsize')).toBe('800');
    // Fill the destination viewport before paint, not only the active row
    // isolated after a spacer while waiting for the next scroll event.
    expect(options().some((row) => row.textContent?.includes('Armor 798'))).toBe(true);
    expect(host.querySelector<HTMLElement>('[role="listbox"]')!.scrollTop).toBeGreaterThan(0);
    await press('Home');
    expect(host.querySelector<HTMLElement>('[role="listbox"]')!.scrollTop).toBe(0);
    await press('PageDown');
    expect(
      host.querySelector(`[id="${field().getAttribute('aria-activedescendant')}"]`)?.textContent,
    ).toContain('Armor 014');
    expect(route()).toBe('/t/1000');
    await press('PageUp');
    expect(
      host.querySelector(`[id="${field().getAttribute('aria-activedescendant')}"]`)?.textContent,
    ).toContain('Armor 000');
    await press('End');
    await press('Enter');
    expect(route()).toBe('/t/1799');
  });
  it.each(['pointerup', 'pointercancel'])(
    'fills the thumb destination before paint and keeps it through %s',
    async (release) => {
      const many = {
        ...data,
        items: Object.fromEntries(
          Array.from({ length: 400 }, (_, i) => [
            1000 + i,
            item(1000 + i, `Armor ${String(i).padStart(3, '0')}`, 'armor'),
          ]),
        ),
      } as EditorData;
      await mount('/t/1000', many);
      await open();
      const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
      expect(list.hasAttribute('data-windowed')).toBe(true);
      Object.defineProperties(list, {
        clientWidth: { value: 200 },
        clientHeight: { value: 416 },
      });
      const down = new MouseEvent('pointerdown', { button: 0, bubbles: true });
      Object.defineProperty(down, 'offsetX', { value: 207 });
      await act(async () => void list.dispatchEvent(down));
      expect(options().length).toBeLessThan(160);
      // One native scroll notification fills the jumped-to viewport synchronously.
      list.scrollTop = 9800;
      await act(async () => void list.dispatchEvent(new Event('scroll')));
      expect(options().length).toBeLessThan(160);
      expect(options().some((row) => row.textContent?.includes('Armor 350'))).toBe(true);
      const lastRow = options().find((row) => row.textContent?.includes('Armor 364'));
      expect(lastRow).toBeDefined();
      await act(async () => void window.dispatchEvent(new Event(release)));
      expect(options().length).toBeLessThan(160);
      expect(options().find((row) => row.textContent?.includes('Armor 364'))).toBe(lastRow);
      expect(list.hasAttribute('data-scrollbar-drag')).toBe(false);
      expect(list.hasAttribute('data-windowed')).toBe(true);
      expect(route()).toBe('/t/1000');
      await press('Escape');
      await open();
      expect(host.querySelector('[role="listbox"]')!.hasAttribute('data-windowed')).toBe(true);
    },
  );
  it('fills scroll windows without reconciling the category picker', async () => {
    const many = {
      ...data,
      items: Object.fromEntries(
        Array.from({ length: 800 }, (_, i) => [
          1000 + i,
          item(1000 + i, `Armor ${String(i).padStart(3, '0')}`, 'armor'),
        ]),
      ),
    } as EditorData;
    await mount('/t/1000', many);
    await open();
    const selected = vi.spyOn(HTMLOptionElement.prototype, 'selected', 'set');
    try {
      const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
      for (const top of [5600, 11200, 16800, 2813, 0]) {
        list.scrollTop = top;
        await act(async () => void list.dispatchEvent(new Event('scroll')));
        const index = Math.floor(top / 28);
        expect(options().some((row) => row.getAttribute('aria-posinset') === `${index + 1}`)).toBe(
          true,
        );
        // Every visible row is filled even after a jump much larger than
        // overscan; offscreen rows must not inflate every scroll commit.
        for (let visible = index; visible < index + (top % 28 ? 16 : 15); visible++) {
          expect(
            options().some((row) => row.getAttribute('aria-posinset') === `${visible + 1}`),
          ).toBe(true);
        }
        expect(options().length).toBeLessThan(36);
      }
      expect(selected).not.toHaveBeenCalled();
      expect(route()).toBe('/t/1000');
      expect(field().getAttribute('aria-activedescendant')).toBe(options()[0].id);
    } finally {
      selected.mockRestore();
    }
  });
  it('touches only the rows that come and go while scrolling, in both directions', async () => {
    const many = {
      ...data,
      items: Object.fromEntries(
        Array.from({ length: 800 }, (_, i) => [
          1000 + i,
          item(1000 + i, `Armor ${String(i).padStart(3, '0')}`, 'armor'),
        ]),
      ),
    } as EditorData;
    await mount('/t/1000', many);
    await open();
    const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
    const scrollTo = async (row: number) => {
      list.scrollTop = row * 28;
      await act(async () => void list.dispatchEvent(new Event('scroll')));
    };
    const moved = async (row: number) => {
      const records: MutationRecord[] = [];
      const seen = new MutationObserver((some) => void records.push(...some));
      seen.observe(list, { childList: true, subtree: true });
      await scrollTo(row);
      const nodes = [...records, ...seen.takeRecords()]
        .flatMap((record) => [...record.addedNodes, ...record.removedNodes])
        .filter((node) => node instanceof HTMLElement && node.getAttribute('role') === 'option');
      seen.disconnect();
      const order = options().map((option) => Number(option.getAttribute('aria-posinset')));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      return nodes.length;
    };
    await scrollTo(400);
    // Each row that comes and each that goes.
    expect(await moved(401)).toBe(2);
    expect(await moved(405)).toBe(8);
    expect(await moved(404)).toBe(2);
    expect(await moved(400)).toBe(8);
    expect(await moved(401)).toBe(2);
    // Downward the elements that left come back at the end.
    const before = new Set(options());
    await scrollTo(405);
    expect(options().every((option) => before.has(option))).toBe(true);
    // A jump fills the elements it has, in place.
    expect(await moved(700)).toBe(0);
    expect(await moved(200)).toBe(0);
  });
  it('builds no row for the first letter, although the list goes back to its top', async () => {
    // As in a browser, the list is measured after its rows are drawn.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        frame = 0;
        constructor(private report: (entries: unknown[]) => void) {}
        observe() {
          this.frame = requestAnimationFrame(() =>
            this.report([{ contentRect: { height: 416, width: 300 } }]),
          );
        }
        disconnect() {
          cancelAnimationFrame(this.frame);
        }
      },
    );
    try {
      const many = {
        ...data,
        items: Object.fromEntries(
          Array.from({ length: 800 }, (_, i) => [
            1000 + i,
            item(1000 + i, `Armor ${String(i).padStart(3, '0')}`, 'armor'),
          ]),
        ),
      } as EditorData;
      await mount('/t/1030', many);
      await open();
      await elapse(50);
      const before = new Set(options());
      expect(options()[0].getAttribute('aria-posinset')).not.toBe('1');
      await type('a');
      await elapse(50);
      expect(options()[0].getAttribute('aria-posinset')).toBe('1');
      expect(options().filter((option) => !before.has(option))).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('fills a large thumb destination and commits the landed row', async () => {
    const many = {
      ...data,
      items: Object.fromEntries(
        Array.from({ length: 800 }, (_, i) => [
          1000 + i,
          item(1000 + i, `Armor ${String(i).padStart(3, '0')}`, 'armor'),
        ]),
      ),
    } as EditorData;
    await mount('/t/1000', many);
    await open();
    const list = host.querySelector<HTMLElement>('[role="listbox"]')!;
    Object.defineProperties(list, { clientWidth: { value: 200 }, clientHeight: { value: 416 } });
    const down = new MouseEvent('pointerdown', { button: 0, bubbles: true });
    Object.defineProperty(down, 'offsetX', { value: 207 });
    await act(async () => void list.dispatchEvent(down));
    expect(options().length).toBeLessThan(160);
    list.scrollTop = 19600;
    await act(async () => void list.dispatchEvent(new Event('scroll')));
    expect(options().some((row) => row.textContent?.includes('Armor 700'))).toBe(true);
    for (let index = 700; index < 715; index++) {
      expect(options().some((row) => row.textContent?.includes(`Armor ${index}`))).toBe(true);
    }
    expect(options().length).toBeLessThan(160);
    expect(list.querySelector<HTMLElement>('[role="presentation"]')!.style.height).toBe('22400px');
    await act(async () => void window.dispatchEvent(new Event('pointerup')));
    expect(options().length).toBeLessThan(220);
    expect(options().some((row) => row.textContent?.includes('Armor 700'))).toBe(true);
    const landed = options().find((row) => row.textContent?.includes('Armor 700'))!;
    expect(landed.getAttribute('aria-posinset')).toBe('701');
    await act(async () => landed.click());
    expect(route()).toBe('/t/1700');
  });
  it('marks only a real base -> enhanced pair with the gold arrow, and a search for the variant lands on the base', async () => {
    const variants = {
      ...data,
      categories: [
        { id: 'armor', label: 'Armor', group: 'Gear', order: 1, legacyType: 'Weapon Trait' },
        {
          id: 'armor-e',
          label: 'Armor E',
          group: 'Gear',
          order: 3,
          legacyType: 'Weapon Trait Enhanced',
        },
        { id: 'weapons', label: 'Weapons', group: 'Gear', order: 2, legacyType: 'Weapon Perk' },
      ],
      items: {
        ...data.items,
        13: item(13, 'Alpha helm enhanced', 'armor-e', { baseHash: 10 }),
        // A same-type copy (weapon-perk duplicate, exotic frame, origin trait): a variant, not an enhanced version.
        22: item(22, 'Delta rifle copy', 'weapons', { baseHash: 20 }),
      },
    } as unknown as EditorData;
    await mount('/t/10', variants);
    await open();
    const marks = options().map((row) => row.querySelector('small span svg') !== null);
    // One entry per base: only the base with an enhanced version is marked, and nothing says "+E".
    expect(marks).toEqual([true, false, false]);
    expect(options()[0].textContent).not.toContain('+E');
    expect(options()[0].querySelector('small span')?.getAttribute('title')).toBe(
      'Has an enhanced version',
    );
    await type('enhanced');
    expect(options()).toHaveLength(1);
    expect(options()[0].textContent).toContain('Alpha helm');
    await press('Enter');
    expect(route()).toBe('/t/10');
  });

  it('does not mark a same-type copy (weapon-perk duplicate, exotic frame, origin trait)', async () => {
    const variants = {
      ...data,
      categories: [
        { id: 'armor', label: 'Armor', group: 'Gear', order: 1, legacyType: 'Weapon Trait' },
        { id: 'weapons', label: 'Weapons', group: 'Gear', order: 2, legacyType: 'Weapon Perk' },
      ],
      items: { ...data.items, 22: item(22, 'Delta rifle copy', 'weapons', { baseHash: 20 }) },
    } as unknown as EditorData;
    await mount('/t/20', variants);
    await open();
    expect(options().map((row) => row.querySelector('small svg') !== null)).toEqual([false, false]);
  });

  it('shows the current item, the category and the position, with the list closed', async () => {
    await mount();
    expect(field().value).toBe('Alpha helm');
    expect(field().getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(picker(host, 'Category')!.dataset.value).toBe('armor');
    expect(host.textContent).toContain('1 of 3');
  });

  it('opens on click with the current category, and tells the selected option from the highlighted one', async () => {
    await mount('/t/11');
    await open();
    expect(field().getAttribute('aria-expanded')).toBe('true');
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining('Alpha helm'),
      expect.stringContaining('Beta helm'),
      expect.stringContaining('Gamma helm'),
    ]);
    // The list opens on the current item: selected and highlighted.
    expect(options()[1].getAttribute('aria-selected')).toBe('true');
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[1].id);
    await press('ArrowDown');
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[2].id);
    expect(options()[2].hasAttribute('data-active')).toBe(true);
    // Selection (the open item) is a separate mark from the highlight.
    expect(options()[1].getAttribute('aria-selected')).toBe('true');
    expect(options()[1].hasAttribute('data-active')).toBe(false);
    expect(options()[2].getAttribute('aria-selected')).toBe('false');
  });

  it('filters while typing, highlights the first match, and Enter commits it', async () => {
    await mount();
    await open();
    await type('gam');
    expect(options()).toHaveLength(1);
    expect(options()[0].textContent).toContain('Gamma helm');
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[0].id);
    await press('Enter');
    expect(route()).toBe('/t/12?lang=de');
    expect(field().getAttribute('aria-expanded')).toBe('false');
    expect(field().value).toBe('Gamma helm');
  });

  it('matches hashes too', async () => {
    await mount();
    await open();
    await type('12');
    expect(options().map((o) => o.textContent)).toEqual([expect.stringContaining('Gamma helm')]);
  });

  it('wraps the highlight with the arrows and Home/End jump while the query is empty', async () => {
    await mount();
    await open();
    await press('ArrowUp');
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[2].id);
    await press('ArrowDown');
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[0].id);
    await press('End');
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[2].id);
    await press('Home');
    expect(field().getAttribute('aria-activedescendant')).toBe(options()[0].id);
  });

  it('Escape restores the current item and its (empty) query, and keeps focus in the field', async () => {
    await mount();
    field().focus();
    await open();
    await type('gam');
    expect(field().value).toBe('gam');
    const escape = await press('Escape');
    expect(escape.defaultPrevented).toBe(true);
    expect(field().getAttribute('aria-expanded')).toBe('false');
    expect(field().value).toBe('Alpha helm');
    expect(document.activeElement).toBe(field());
    expect(route()).toBe('/t/10?lang=de');
    // Opening again starts from an empty query.
    await open();
    expect(options()).toHaveLength(3);
  });

  it('clicking an option commits it without taking focus from the field', async () => {
    await mount();
    field().focus();
    await open();
    const target = options().find((o) => o.textContent?.includes('Beta helm'))!;
    expect(
      target.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })),
    ).toBe(false);
    await act(async () => target.click());
    expect(route()).toBe('/t/11?lang=de');
  });

  it('shows the matches of every category when its own has none', async () => {
    await mount();
    await open();
    await type('rifle');
    expect(host.querySelector('p')!.textContent).toBe('Nothing in Armor. From all categories:');
    expect(host.textContent).not.toContain('Search all categories');
    expect(picker(host, 'Category')!.dataset.value).toBe('armor');
    expect(options().map((o) => o.textContent)).toEqual([
      expect.stringContaining('Delta rifle'),
      expect.stringContaining('Epsilon rifle'),
    ]);
    expect(options()[0].textContent).toContain('Weapons');
    await press('ArrowDown');
    await press('Enter');
    expect(route()).toBe('/t/21?lang=de');
    // The category follows the item.
    expect(picker(host, 'Category')!.dataset.value).toBe('weapons');
  });

  it('goes back to its own category as soon as the words match there, or are gone', async () => {
    await mount();
    await open();
    await type('rifle');
    expect(options()).toHaveLength(2);
    await type('helm');
    expect(host.querySelector('p')).toBeNull();
    expect(options().every((o) => o.textContent!.includes('helm'))).toBe(true);
    await type('rifle');
    await type('');
    expect(host.querySelector('p')).toBeNull();
    expect(options()).toHaveLength(3);
    // Nothing anywhere: only then does it say so.
    await type('zzz');
    expect(options()).toHaveLength(0);
    expect(host.querySelector('p')!.textContent).toBe('No tooltips match “zzz”. Clear');
  });

  it('Enter takes the marked row of a wider result', async () => {
    await mount();
    await open();
    await type('epsilon');
    expect(options()).toHaveLength(1);
    await press('Enter');
    expect(route()).toBe('/t/21?lang=de');
  });

  it('marks tooltips with a local draft in the list and on the field', async () => {
    const base = { hash: 12, text: {}, associated: [] };
    useDraftStore.setState({ drafts: { 12: { base, next: { ...base, associated: [{ hash: 1, kind: 'related' as const }] } } } });
    await mount();
    await open();
    const gamma = options().find((o) => o.textContent?.includes('Gamma helm'))!;
    expect(gamma.querySelector('[aria-label="Unsaved changes"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Unsaved draft"]')).toBeNull();
    await press('Escape');
    useDraftStore.setState({ drafts: { 10: { base, next: base } } });
    await act(async () => {});
    expect(host.querySelector('[aria-label="Unsaved draft"]')).not.toBeNull();
  });

  it('keeps the shared-perk label on the option and the field', async () => {
    await mount('/t/11');
    expect(field().title).toMatch(/Shared perk — used on:/);
    await open();
    const beta = options().find((o) => o.textContent?.includes('Beta helm'))!;
    expect(beta.title).toMatch(/Shared perk/);
    expect(beta.textContent).toContain('shared perk');
  });

  it('closed, the arrow keys still step through the category and stop at its ends', async () => {
    await mount();
    await press('ArrowDown');
    expect(route()).toBe('/t/11?lang=de');
    await press('ArrowDown');
    expect(route()).toBe('/t/12?lang=de');
    await press('ArrowDown');
    expect(route()).toBe('/t/12?lang=de');
    expect(field().value).toBe('Gamma helm');
  });

  it('an open category list owns Shift+wheel: the item does not step under it', async () => {
    await mount();
    const shiftWheel = async () => {
      await act(async () => {
        window.dispatchEvent(
          new WheelEvent('wheel', { shiftKey: true, deltaY: 100, bubbles: true, cancelable: true }),
        );
      });
      await elapse(50);
    };
    await act(async () => picker(host, 'Category')!.click());
    expect(picker(host, 'Category')!.getAttribute('aria-expanded')).toBe('true');
    await shiftWheel();
    expect(route()).toBe('/t/10?lang=de');
    // Closed again, Shift+wheel steps as before.
    await act(async () => picker(host, 'Category')!.click());
    await shiftWheel();
    expect(route()).toBe('/t/11?lang=de');
  });

  it('changing the category opens its first tooltip', async () => {
    await mount();
    await pickOption(picker(host, 'Category')!, 'weapons');
    expect(route()).toBe('/t/20?lang=de');
  });

  it('adds one compact ‹ position › row in the phone sheet form only', async () => {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/t/10']}>
          <TooltipNavigation data={data} variant="sheet" />
        </MemoryRouter>,
      ),
    );
    const row = host.querySelector('[aria-label="Step within category"]')!;
    const buttons = [...row.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      'Previous tooltip',
      'Next tooltip',
    ]);
    expect(buttons[0].disabled).toBe(true);
    expect(row.textContent).toBe('‹1/31 of 3›');
  });
});

describe('finder sheet form', () => {
  const render = (open: boolean) =>
    act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/t/11']}>
          <FinderSheetContext.Provider value={open}>
            <TooltipNavigation data={data} variant="sheet" />
          </FinderSheetContext.Provider>
        </MemoryRouter>,
      ),
    );
  it('opens its list with the sheet, controls on top, and starts clean when the sheet closes', async () => {
    await render(false);
    expect(field().getAttribute('aria-expanded')).toBe('false');
    await render(true);
    expect(field().getAttribute('aria-expanded')).toBe('true');
    expect(options()).toHaveLength(3);
    // The category and stepper sit at the top, by the header title; the field and its list follow.
    const section = host.querySelector('section')!;
    expect(picker(section.firstElementChild!, 'Category')).not.toBeNull();
    expect(section.children[1]).toBe(field().closest('[class*="combo"]'));
    await type('gam');
    expect(options()).toHaveLength(1);
    await render(false);
    expect(field().getAttribute('aria-expanded')).toBe('false');
    await render(true);
    expect(options()).toHaveLength(3);
  });
  it('keeps its list open on a new category and highlights the item it opened', async () => {
    await render(true);
    await pickOption(picker(host, 'Category')!, 'weapons');
    expect(field().getAttribute('aria-expanded')).toBe('true');
    const current = options().find((option) => option.getAttribute('aria-selected') === 'true');
    expect(current).toBeDefined();
    expect(field().getAttribute('aria-activedescendant')).toBe(current!.id);
  });
});

describe('finder sheet row choice', () => {
  const close = vi.fn();
  const render = () =>
    act(async () =>
      root.render(
        <MemoryRouter initialEntries={['/t/10?lang=de']}>
          <Routes>
            <Route
              path="/t/:hash"
              element={
                <>
                  <FinderSheetContext.Provider value={true}>
                    <FinderSheetCloseContext.Provider value={close}>
                      <TooltipNavigation data={data} variant="sheet" />
                    </FinderSheetCloseContext.Provider>
                  </FinderSheetContext.Provider>
                  <Echo />
                </>
              }
            />
          </Routes>
        </MemoryRouter>,
      ),
    );
  beforeEach(() => close.mockClear());

  it('opens the chosen item and closes the sheet', async () => {
    await render();
    await act(async () => options()[2].click());
    expect(route()).toBe('/t/12?lang=de');
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('closes the sheet on Enter as well', async () => {
    await render();
    await press('ArrowDown');
    await press('Enter');
    expect(route()).toBe('/t/11?lang=de');
    expect(close).toHaveBeenCalledTimes(1);
  });
  it('stays open when stepping with the sheet row', async () => {
    await render();
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label="Next tooltip"]')!.click(),
    );
    expect(close).not.toHaveBeenCalled();
  });
});

describe('finder wheel stepping', () => {
  it('a plain wheel over the closed field steps; over the open list it does not', async () => {
    await mount();
    const wheel = async (target: Element) => {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 100 });
      await act(async () => void target.dispatchEvent(event));
      await elapse(50);
      return event;
    };
    const closed = await wheel(field());
    expect(closed.defaultPrevented).toBe(true);
    expect(route()).toBe('/t/11?lang=de');
    await open();
    const whileOpen = await wheel(field());
    expect(whileOpen.defaultPrevented).toBe(false);
    expect(route()).toBe('/t/11?lang=de');
  });
});

describe('global declarations in the finder', () => {
  const source = {
    ...data,
    bundle: {
      ...data.bundle,
      tooltips: {
        2: {
          hash: 2,
          text: { en: { text: 'var Alpha = 10\nvar Beta = 20', author: 'test', lastUpdated: 1 } },
          associated: [],
        },
        3: {
          hash: 3,
          text: { en: { text: 'title Heading (\nBody\n)', author: 'test', lastUpdated: 1 } },
          associated: [],
        },
      },
    },
  } as unknown as EditorData;
  it('selects bare names, exposes values on hover, and steps within an aggregate', async () => {
    await mount('/t/2?global=Alpha', source);
    expect(field().value).toBe('Alpha');
    await open();
    expect(options().map((option) => option.querySelector('[class*=name]')?.textContent)).toEqual([
      'Alpha',
      'Beta',
    ]);
    expect(options()[1].title).toBe('20');
    expect(options().every((option) => !option.querySelector('small'))).toBe(true);
    await press('ArrowDown');
    await press('Enter');
    expect(route()).toBe('/t/2?global=Beta');
    expect(field().value).toBe('Beta');
    await press('ArrowUp');
    expect(route()).toBe('/t/2?global=Alpha');
  });
  it('updates hover values and newly added declarations from an aggregate draft', async () => {
    await mount('/t/2?global=Alpha', source);
    const base = source.bundle.tooltips[2];
    useDraftStore.setState({ hydrated: true });
    await act(async () =>
      useDraftStore
        .getState()
        .edit(base, 'en', 'var Alpha = changed\nvar Beta = 20\nvar Gamma = new', 'test'),
    );
    await paintGlobals();
    expect(field().value).toBe('Alpha');
    await open();
    await paintGlobals();
    expect(options()).toHaveLength(3);
    expect(options()[0].title).toBe('changed');
    await act(async () => useDraftStore.getState().discard(2));
    await paintGlobals();
    expect(options()).toHaveLength(2);
    expect(options()[0].title).toBe('10');
  });
  it('restores saved hover contents when a pre-existing value draft is discarded', async () => {
    const base = source.bundle.tooltips[2];
    useDraftStore.setState({ hydrated: true });
    useDraftStore.getState().edit(base, 'en', 'var Alpha = changed\nvar Beta = 20', 'test');
    await mount('/t/2?global=Alpha', source);
    await open();
    expect(options()[0].title).toBe('changed');
    await act(async () => useDraftStore.getState().discard(2));
    await paintGlobals();
    expect(options()[0].title).toBe('10');
  });
  it('opens the first declaration when switching global type', async () => {
    await mount('/t/10', source);
    await pickOption(picker(host, 'Category')!, 'globals-titles');
    expect(route()).toBe('/t/3?global=Heading');
    expect(field().value).toBe('Heading');
  });
});

it('empty marker slot still selects the entry', async () => {
  await mount('/t/10?lang=de');
  await open();
  const beta = options().find((o) => o.textContent?.includes('Beta helm'))!;
  const slot = beta.querySelector('[class*="slot"]') as HTMLElement;
  expect(slot).not.toBeNull();
  await act(async () => slot.click());
  expect(route()).toBe('/t/11?lang=de');
});
it('aggregate draft remains visible on global rows', async () => {
  const base = {
    hash: 2,
    text: { en: { text: 'var Alpha = 10', updatedAt: '2026-11-15', updatedBy: 'test' } },
    associated: [],
  };
  const source = {
    ...data,
    bundle: { ...data.bundle, tooltips: { 2: base } },
  } as unknown as EditorData;
  useDraftStore.setState({
    hydrated: true,
    drafts: { 2: { base, next: { ...base, associated: [{ hash: 10, kind: 'related' as const }] } } },
  });
  await mount('/t/2?global=Alpha', source);
  await open();
  await paintGlobals();
  expect(options()).toHaveLength(1);
  expect(options()[0].querySelector('[aria-label="Unsaved changes"]')).not.toBeNull();
  expect(options()[0].querySelector('[aria-label="Missing tooltip"]')).toBeNull();
  const category = picker(host, 'Category')!;
  await act(async () => category.click());
  const categoryList = document.getElementById(category.getAttribute('aria-controls')!)!;
  const variables = categoryList.querySelector('[data-value="globals-variables"]')!;
  expect(variables.querySelector('[aria-label="Unsaved changes"]')).not.toBeNull();
  expect(variables.querySelector('[aria-label="Missing tooltip"]')).toBeNull();
});
