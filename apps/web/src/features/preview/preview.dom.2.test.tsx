// @vitest-environment jsdom
import styles from './TooltipPreview.module.scss';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type EditorData, useDataStore } from '../../stores/data';
import { usePreviewReviewStore } from '../../stores/previewReview';
import { useAcknowledgePreview } from '../navigation/useAcknowledgePreview';
import { previewedHashes, type PreviewMode } from './previewMode';
import { MemoryRouter } from 'react-router-dom';
import { displayText, type Tooltip } from '@clarity/core';
import { showcaseGlobals, showcaseText } from '@clarity/core/markup/showcase';
import { SaveSummary } from '../../services/save/SaveSummary';
import { saveGroups } from '../../services/save/saveGroups';
import { WorkingDiffPanel } from '../editor/WorkingDiffPanel';
import { RenderedWordDiff } from '../history/RenderedWordDiff';
import { TooltipDiff } from '../history/TooltipDiff';
import { AnnotatedTooltip } from '../reports/public/AnnotatedTooltip';
import { renderLines } from '../reports/public/tooltipRender';
import { ReviewDetail } from '../review/ReviewDetail';
import { TranslationSource } from '../tooltip/TranslationSource';
import { ReadingTooltip } from './ReadingTooltip';
import { MarkupSnippet, TooltipPreview } from './TooltipPreview';
import { POINTER_CLEARANCE, POINTER_OFFSET } from '../../ui/anchorPlacement';
import { closeTitlePopover, isTitlePopoverOpen, openTitlePopover } from './titlePopover';
import { usePreviewWarnings } from './usePreviewWarnings';
import { weaponOwnerLabel, weaponOwners } from './weaponOwners';
import type { Item } from '../../services/generator';
import { LivePreviewIdentity } from './LivePreviewIdentity';
import { publishSteppingTarget, settleStepping } from '../navigation/steppingActivity';
import { resetNamesForTests, useNamesStore } from '../terms/names';

describe("previewViewsReview", () => {
/** The page's acknowledgement for one rendered variant (TooltipPage's PreviewAck). */
function Ack({ variant, visible }: { variant: number; visible: boolean }) {
  useAcknowledgePreview(variant, visible);
  return null;
}

function Page({
  mode,
  collapsed,
  enhanced,
}: {
  mode: PreviewMode;
  collapsed: boolean;
  enhanced: { hash: number; derived: boolean } | undefined;
}) {
  return (
    <>
      {previewedHashes(mode, 10, enhanced).map((variant) => (
        <Ack key={variant} variant={variant} visible={!collapsed} />
      ))}
    </>
  );
}


let host: HTMLDivElement;

let root: Root;

let stopHost: () => void;

const override = { hash: 12, derived: false };

const derived = { hash: 11, derived: true };

const blocked = () => usePreviewReviewStore.getState().leaveBlocked('/t/10', '/review');

const edited = (...variants: number[]) =>
  usePreviewReviewStore.setState({
    scope: 'anonymous',
    entries: Object.fromEntries(
      variants.map((variant) => [variant, { canonical: 10, dirty: 1, reviewed: 0 }]),
    ),
  });

function render(
  mode: PreviewMode,
  collapsed: boolean,
  enhanced: { hash: number; derived: boolean } | undefined = override,
) {
  act(() => root.render(<Page mode={mode} collapsed={collapsed} enhanced={enhanced} />));
}


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: false, media: query }),
  });
  useDataStore.setState({
    data: {
      items: {
        10: { hash: 10, name: 'Perk', categoryId: 'a', icon: '', enhancedHashes: [11, 12] },
      },
      aliases: {},
      categories: [],
      bundle: { tooltips: {}, sourceCommit: 'abc' },
    } as unknown as EditorData,
  });
  usePreviewReviewStore.setState({ scope: null, entries: {}, prompt: null, host: null });
  stopHost = usePreviewReviewStore.getState().registerHost({ show: () => undefined });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  stopHost();
  delete (window as { matchMedia?: unknown }).matchMedia;
  vi.unstubAllGlobals();
});


describe('leaving an edited item while the preview is open', () => {
  it.each<PreviewMode>(['base', 'compare'])('%s shows an edit to the base text', (mode) => {
    edited(10);
    expect(blocked()).toBe(true);
    render(mode, false);
    expect(blocked()).toBe(false);
  });

  it('Enhanced shows an edit to the override it displays', () => {
    edited(12);
    render('enhanced', false);
    expect(blocked()).toBe(false);
  });

  it('Enhanced of a derived version shows the base text', () => {
    edited(10);
    render('enhanced', false, derived);
    expect(blocked()).toBe(false);
  });

  it('Compare shows an edit to the override it compares against the base', () => {
    edited(12);
    render('compare', false);
    expect(blocked()).toBe(false);
  });

  it('Compare counts edits to the base and the override together', () => {
    edited(10, 12);
    render('compare', false);
    expect(usePreviewReviewStore.getState().unreviewed(10)).toEqual([]);
    expect(blocked()).toBe(false);
  });

  it('counts an edit made while the view is already showing', () => {
    render('compare', false);
    edited(10);
    // The store entry arrives after the view mounted; the next commit sees it.
    render('compare', false);
    expect(blocked()).toBe(false);
  });

  it('still asks when the preview is collapsed, in every view', () => {
    for (const mode of ['base', 'enhanced', 'compare'] as const) {
      edited(10, 12);
      render(mode, true);
      expect(blocked()).toBe(true);
    }
  });

  it('still asks for an override edit when Base is showing', () => {
    edited(12);
    render('base', false);
    expect(blocked()).toBe(true);
  });
});
});

describe("renderParity", () => {
const hash = 7;

const stamp = { updatedAt: '2026-11-01T00:00:00Z', updatedBy: 'fixture' };

const tooltip = (text: string): Tooltip => ({
  hash,
  text: { en: { text, ...stamp } },
  associated: [],
});

const before = tooltip(showcaseText.replace('marks key words', 'highlights key words'));

const current = tooltip(showcaseText);

const data = {
  bundle: { globalsPending: [], tooltips: { [hash]: current } },
  aliases: {},
  items: { [hash]: { name: 'Feature showcase', categoryId: 'traits' } },
  categories: [{ id: 'traits', legacyType: 'Weapon Trait' }],
} as unknown as EditorData;

const baseGlobals = { ...showcaseGlobals, type: 'Weapon Trait' };


let host: HTMLDivElement, root: ReturnType<typeof createRoot>;

const noop = () => {};


beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useDataStore.setState({ data });
});


afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useDataStore.setState({ data: null });
});


const mount = (element: ReactNode) =>
  act(async () => root.render(<MemoryRouter>{element}</MemoryRouter>));


function checkShowcase(body: Element, { inertLinks = false } = {}) {
  body = body.querySelector('[data-rendered-body]') ?? body;
  const visible = (kind: string, text: string) =>
    expect(
      [...body.getElementsByClassName(styles[kind])].some((part) =>
        part.textContent?.includes(text),
      ),
      kind,
    ).toBe(true);
  const tinted = [...body.querySelectorAll(`.${styles.elementText}.${styles.solar}`)]
    .map((part) => part.textContent)
    .join('');
  expect(tinted).toContain('Scorch');
  visible('bold', 'Bold');
  visible('yellow', 'Exotic');
  visible('pve', '30%');
  visible('pvp', '[15%]');
  visible('link', 'Links');
  visible('title', 'Notes');
  visible('spacer', '');
  visible('arrow', '');
  for (const symbol of [
    'kinetic',
    'arc',
    'solar',
    'void',
    'stasis',
    'strand',
    'prismatic',
    'primary',
    'special',
    'heavy',
    'barrier',
    'overload',
    'unstoppable',
    'hunter',
    'titan',
    'warlock',
  ]) {
    expect(
      [...body.getElementsByClassName(styles[symbol])].some((glyph) => !glyph.textContent),
      symbol,
    ).toBe(true);
  }
  expect(body.querySelector('[role="tooltip"]')?.textContent).toContain('This text is the note');
  expect(!!body.querySelector('a[href="https://d2clarity.com"]')).toBe(!inertLinks);
  expect(body.textContent).toContain('3 stacks, 30%, 3x.');
  expect(body.textContent).toContain('Bullets start list lines.');
  expect(body.textContent).not.toContain('<solar');
}


it.each([
  [
    'editor preview',
    () => <TooltipPreview text={showcaseText} lang="en" name="Fixture" globals={baseGlobals} />,
  ],
  [
    'saved Review',
    () => (
      <ReviewDetail
        entry={{
          tooltip: current,
          name: 'Feature showcase',
          category: 'Weapon Traits',
          categoryId: 'traits',
          categoryOrder: 0,
          isNew: false,
          markerOnly: false,
        }}
        published={{ status: 'ready', tooltip: before }}
        classification={{ kind: 'Text changed', variants: true, languages: ['en'] }}
        raw={false}
        onRetry={noop}
      />
    ),
  ],
  ['History and Batches snapshot body', () => <TooltipDiff before={before} current={current} />],
  [
    'Save popover',
    () => (
      <SaveSummary
        groups={saveGroups([{ hash, base: before, next: current }])}
        issues={[]}
        data={data}
        open={new Set([`en:${hash}`])}
        onOpen={noop}
        rowState={() => undefined}
      />
    ),
  ],
  [
    'editor Changes',
    () => <WorkingDiffPanel source={{ saved: before, current }} lang="en" onClose={noop} />,
  ],
  [
    'Archive comparison',
    () => (
      <RenderedWordDiff before={before.text.en!.text} after={showcaseText} lang="en" hash={hash} />
    ),
  ],
  [
    'Lost text, Archive, and Compendium reading body',
    () => <ReadingTooltip text={showcaseText} hash={hash} />,
  ],
  [
    'Reports pane copy',
    () => <MarkupSnippet text={showcaseText} lang="en" globals={baseGlobals} />,
  ],
] as const)('shows the same markup features in %s', async (_name, render) => {
  await mount(render());
  checkShowcase(host);
});


it('keeps the enhanced arrow, table structure, note body, and report display offsets', async () => {
  const text = showcaseText + '\n< table wide >\n|b2 Heading\n|c Center |r Right\n<$>';
  const rendered = renderLines(text, showcaseGlobals);
  expect(rendered.text).toBe(displayText(text, showcaseGlobals));
  await mount(
    <AnnotatedTooltip
      render={{
        ...rendered,
        viewed: hash,
        item: {
          owner: hash,
          variant: 'enhanced',
          langs: ['en'],
          name: 'Feature showcase',
          icon: '',
          category: 'traits',
          type: showcaseGlobals.type!,
        },
        lang: 'en',
        seenLang: 'en',
        fallback: false,
        display: rendered.text,
        rev: 'a'.repeat(16),
        dataCommit: 'b'.repeat(40),
      }}
      notes={[]}
      existing={[]}
      onTap={noop}
      onSelect={noop}
      onLineKey={noop}
    />,
  );
  checkShowcase(host, { inertLinks: true });
  expect(host.textContent).toContain('Enhanced perks get this line');
  expect(host.getElementsByClassName(styles.enhancedArrow)).toHaveLength(1);
  expect(host.querySelector('td[colspan="2"]')?.className).toBe(styles.bold);
  expect(host.querySelector('tr[data-line] td:last-child')?.textContent).toBe('Heading');
  for (const part of host.querySelectorAll<HTMLElement>('[data-o]')) {
    const start = Number(part.dataset.o);
    expect(rendered.text.slice(start, start + part.textContent!.length)).toBe(part.textContent);
  }
});


it('shows the same markup when switching Translate English out of Markup mode', async () => {
  await mount(<TranslationSource text={showcaseText} hash={hash} />);
  const control = host.querySelector<HTMLButtonElement>('button[aria-label="English markup"]')!;
  if (control.getAttribute('aria-checked') === 'true') await act(async () => control.click());
  checkShowcase(host);
});


it('marks the authored element style change and keeps the source spelling in Raw', async () => {
  const previous = tooltip(showcaseText.replace('<solar Scorch />', '<solar/>Scorch'));
  const entry = {
    tooltip: current,
    name: 'Feature showcase',
    category: 'Weapon Traits',
    categoryId: 'traits',
    categoryOrder: 0,
    isNew: false,
    markerOnly: false,
  };
  const view = (raw: boolean) => (
    <ReviewDetail
      entry={entry}
      published={{ status: 'ready', tooltip: previous }}
      classification={{ kind: 'Text changed', variants: true, languages: ['en'] }}
      raw={raw}
      onRetry={noop}
    />
  );
  await mount(view(false));
  const parts = host.querySelectorAll(
    `[data-rendered-body] ins .${styles.elementText}.${styles.solar}`,
  );
  expect([...parts].map((part) => part.textContent).join('')).toContain('Scorch');
  await mount(view(true));
  expect(host.querySelector('[data-raw-body]')?.textContent).toContain('<solar Scorch />');
});


it('draws an enhanced arrow inside a styled span as its own arrow, like <arrow/>', async () => {
  // Collective Action (2562668800) wording, plus a bold span.
  const text =
    'Grant <pve <enhanced/>${30*#d}% /> <pvp [<enhanced/>${10*#d}%] /> damage.\n<bold <enhanced/> 10 <arrow/> 11 />\nenhanced (\nvar d = 1.1\n)';
  const globals = { ...baseGlobals, type: 'Weapon Trait Enhanced' };
  await mount(<MarkupSnippet text={text} lang="en" globals={globals} />);
  const arrows = [...host.getElementsByClassName(styles.enhancedArrow)];
  expect(arrows.map((arrow) => [arrow.className, arrow.textContent])).toEqual(
    ['pve', 'pvp', 'bold'].map((style) => [`${styles[style]} ${styles.enhancedArrow}`, '🡅']),
  );
  expect(host.textContent).toBe('Grant 🡅33% [🡅11%] damage.🡅 10  11');
});
});

describe("titlePopover", () => {
const rect = (left: number, top: number, width: number, height: number) =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
  }) as DOMRect;


function setup(
  anchorRect: DOMRect,
  box: { width: number; height: number },
  view = { w: 800, h: 600 },
) {
  const anchor = document.createElement('span');
  const popover = document.createElement('span');
  anchor.append(popover);
  document.body.append(anchor);
  anchor.getClientRects = () => [anchorRect] as unknown as DOMRectList;
  Object.defineProperty(popover, 'offsetWidth', { value: box.width, configurable: true });
  Object.defineProperty(popover, 'offsetHeight', { value: box.height, configurable: true });
  Object.defineProperty(document.documentElement, 'clientWidth', {
    value: view.w,
    configurable: true,
  });
  Object.defineProperty(document.documentElement, 'clientHeight', {
    value: view.h,
    configurable: true,
  });
  return { anchor, popover };
}

afterEach(() => (document.body.innerHTML = ''));


describe('title popover placement', () => {
  it('opens below-right of its anchor, clear of the pointer', () => {
    const { anchor, popover } = setup(rect(100, 100, 60, 16), { width: 200, height: 80 });
    openTitlePopover(anchor, popover);
    expect([popover.style.left, popover.style.top]).toEqual(['160px', '138px']);
    expect(popover.hasAttribute('data-open')).toBe(true);
    closeTitlePopover(popover);
    expect(popover.hasAttribute('data-open')).toBe(false);
  });

  it('flips to below-left of its anchor at the right edge', () => {
    const { anchor, popover } = setup(rect(740, 100, 50, 16), { width: 300, height: 80 });
    openTitlePopover(anchor, popover);
    expect(popover.style.left).toBe('440px');
  });

  it('clamps inside the edge inset, left of the scrollbar gutter, when neither side fits', () => {
    const { anchor, popover } = setup(rect(500, 100, 50, 16), { width: 600, height: 80 });
    // A classic 15px scrollbar: clientWidth can count the gutter, the root's own box does not.
    Object.defineProperty(document.documentElement, 'offsetWidth', {
      value: 785,
      configurable: true,
    });
    try {
      openTitlePopover(anchor, popover);
      expect(popover.style.left).toBe('177px');
      expect(popover.style.maxWidth).toBe('min(18.75rem, 769px)');
    } finally {
      delete (document.documentElement as { offsetWidth?: number }).offsetWidth;
    }
  });

  it('flips above when below is too short and above has more room', () => {
    const { anchor, popover } = setup(rect(100, 520, 60, 16), { width: 200, height: 150 });
    openTitlePopover(anchor, popover);
    expect(popover.style.top).toBe('366px');
  });

  it('limits the height, scrolling, when neither side fits', () => {
    const { anchor, popover } = setup(rect(100, 300, 60, 16), { width: 200, height: 900 });
    openTitlePopover(anchor, popover);
    // 600 - 316 - 22 - 8 below, 300 - 4 - 8 above: above is larger, so it goes up with that much room.
    expect(popover.style.maxHeight).toBe('288px');
  });
});


describe('title popover open state', () => {
  it('reads the fallback mark where :popover-open is not supported', () => {
    const { popover } = setup(rect(100, 100, 12, 12), { width: 200, height: 40 });
    popover.matches = () => {
      throw new SyntaxError("':popover-open' is not a valid selector");
    };
    expect(isTitlePopoverOpen(popover)).toBe(false);
    popover.dataset.open = '';
    expect(isTitlePopoverOpen(popover)).toBe(true);
  });
});


describe('title popover at the pointer', () => {
  // The drawn pointer: down and right of its hotspot, POINTER_OFFSET.y tall.
  const covers = (box: DOMRect, x: number, y: number) =>
    x + 12 > box.left && x < box.right && y + POINTER_OFFSET.y > box.top && y < box.bottom;
  const placed = (popover: HTMLElement, width: number, height: number) =>
    new DOMRect(parseFloat(popover.style.left), parseFloat(popover.style.top), width, height);

  it('opens just below the pointer, left edge at the hotspot, wherever it is on the anchor', () => {
    // The owner's case: a 28px tall greyed Compare tab, the pointer on its upper half.
    const { anchor, popover } = setup(rect(300, 40, 80, 28), { width: 220, height: 30 });
    openTitlePopover(anchor, popover, { x: 330, y: 48 });
    expect([popover.style.left, popover.style.top]).toEqual(['330px', '68px']);
  });

  it('goes left of the pointer at the right edge, above it at the bottom edge', () => {
    const { anchor, popover } = setup(rect(700, 560, 90, 16), { width: 200, height: 60 });
    openTitlePopover(anchor, popover, { x: 760, y: 568 });
    // Right edge at the hotspot: 760 - 200 = 560 left; bottom 8px over it: 568 - 8 - 60 = 500 top.
    expect([popover.style.left, popover.style.top]).toEqual(['560px', '500px']);
  });

  it('never sits under the pointer, below, flipped above, or at the edges', () => {
    const cases = [
      rect(100, 100, 12, 12), // a finder marker glyph
      rect(400, 300, 120, 16), // a term in running text
      rect(780, 100, 12, 12), // at the right edge: shifted left
      rect(100, 560, 12, 12), // at the bottom edge: flipped above
      rect(780, 560, 12, 12), // the bottom-right corner
    ];
    for (const trigger of cases) {
      const { anchor, popover } = setup(trigger, { width: 240, height: 48 });
      for (const fx of [0, 0.5, 1])
        for (const fy of [0, 0.5, 1]) {
          const x = trigger.left + trigger.width * fx;
          const y = trigger.top + trigger.height * fy;
          closeTitlePopover(popover);
          openTitlePopover(anchor, popover, { x, y });
          const box = placed(popover, 240, 48);
          expect(covers(box, x, y), `${trigger.left},${trigger.top} @ ${x},${y}`).toBe(false);
          expect(box.left >= 8 && box.right <= 792 && box.top >= 8 && box.bottom <= 592).toBe(true);
        }
      document.body.innerHTML = '';
    }
  });

  it('keeps the anchor placement for keyboard focus (no pointer)', () => {
    const { anchor, popover } = setup(rect(100, 100, 12, 12), { width: 200, height: 40 });
    openTitlePopover(anchor, popover);
    expect([popover.style.left, popover.style.top]).toEqual([
      '112px',
      `${112 + POINTER_CLEARANCE}px`,
    ]);
  });

  it('shows one at a time: the next box closes one still in its close grace', () => {
    const first = setup(rect(100, 100, 12, 12), { width: 200, height: 40 });
    const second = setup(rect(100, 130, 12, 12), { width: 200, height: 40 });
    openTitlePopover(first.anchor, first.popover);
    openTitlePopover(second.anchor, second.popover);
    expect(first.popover.hasAttribute('data-open')).toBe(false);
    expect(second.popover.hasAttribute('data-open')).toBe(true);
  });

  it('lets the pointer through a plain box, so an anchor under it still gets its hover', () => {
    const plain = setup(rect(100, 100, 12, 12), { width: 200, height: 40 });
    openTitlePopover(plain.anchor, plain.popover);
    expect(plain.popover.style.pointerEvents).toBe('none');
    // A link to click, or a body to scroll, keeps the box reachable across its gap.
    const linked = setup(rect(100, 130, 12, 12), { width: 200, height: 40 });
    linked.popover.innerHTML = '<a href="https://example.com">More</a>';
    openTitlePopover(linked.anchor, linked.popover);
    expect(linked.popover.style.pointerEvents).toBe('');
    const tall = setup(rect(100, 300, 12, 12), { width: 200, height: 40 });
    Object.defineProperty(tall.popover, 'scrollHeight', { value: 400, configurable: true });
    Object.defineProperty(tall.popover, 'clientHeight', { value: 200, configurable: true });
    openTitlePopover(tall.anchor, tall.popover);
    expect(tall.popover.style.pointerEvents).toBe('');
  });
});
});

describe("usePreviewWarnings", () => {
const host = document.createElement('div');

let root: ReturnType<typeof createRoot>;

let count = -1;

let renders = 0;

function Probe({ visible = true, scheduled = [10] }: { visible?: boolean; scheduled?: number[] }) {
  renders++;
  count = usePreviewWarnings({ canonical: 10, scheduled, visible });
  return null;
}

function mount() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  usePreviewReviewStore.setState({ entries: {} });
  root = createRoot(host);
  act(() => root.render(<Probe />));
}

function edit(dirty: number, reviewed = 0) {
  act(() =>
    usePreviewReviewStore.setState({ entries: { 10: { canonical: 10, dirty, reviewed } } }),
  );
}

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('never warns for 50 revisions that render before the watchdog, without acknowledging for the guard', () => {
  mount();
  for (let revision = 1; revision <= 50; revision++) {
    edit(revision, revision - 1);
    expect(count).toBe(0);
    expect(usePreviewReviewStore.getState().unreviewed(10)).toEqual([10]);
    act(() => vi.advanceTimersByTime(60));
    edit(revision, revision);
    expect(count).toBe(0);
  }
});

it('warns for hidden previews, other modes, and failed renders, and clears after acknowledgement', () => {
  mount();
  edit(1);
  act(() => root.render(<Probe visible={false} />));
  expect(count).toBe(1);
  act(() => root.render(<Probe scheduled={[11]} />));
  expect(count).toBe(1);
  act(() => root.render(<Probe />));
  expect(count).toBe(0);
  act(() => vi.advanceTimersByTime(250));
  expect(count).toBe(1);
  edit(1, 1);
  expect(count).toBe(0);
  edit(2, 1);
  expect(count).toBe(0);
  act(() => usePreviewReviewStore.setState({ entries: {} }));
  edit(1);
  expect(count).toBe(0);
});


it('preserves a stalled revision deadline across unrelated edits and acknowledgements', () => {
  mount();
  edit(1);
  const stalled = usePreviewReviewStore.getState().entries[10]!;
  for (let revision = 1; revision <= 5; revision++) {
    act(() => vi.advanceTimersByTime(100));
    act(() =>
      usePreviewReviewStore.setState({
        entries: {
          10: stalled,
          20: { canonical: 20, dirty: revision, reviewed: revision },
        },
      }),
    );
    expect(count).toBe(revision < 3 ? 0 : 1);
  }
});

it('preserves the deadline when an older render is acknowledged without showing the latest edit', () => {
  mount();
  edit(3);
  act(() => vi.advanceTimersByTime(100));
  edit(3, 1);
  act(() => vi.advanceTimersByTime(150));
  expect(count).toBe(1);
  edit(3, 2);
  expect(count).toBe(1);
  edit(3, 3);
  expect(count).toBe(0);
});

it('cancels every pending deadline on unmount', () => {
  mount();
  edit(1);
  act(() => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
  root = createRoot(host);
  act(() => root.render(<Probe />));
  expect(count).toBe(0);
});


it('preserves deadlines for equivalent entry copies and resets batched clear/re-edit lifetimes', () => {
  mount();
  edit(1);
  act(() => vi.advanceTimersByTime(100));
  edit(1);
  act(() => vi.advanceTimersByTime(150));
  expect(count).toBe(1);
  act(() => {
    usePreviewReviewStore.setState({ entries: {} });
    usePreviewReviewStore.setState({ entries: { 10: { canonical: 10, dirty: 1, reviewed: 0 } } });
  });
  expect(count).toBe(0);
  act(() => vi.advanceTimersByTime(250));
  expect(count).toBe(1);
});

it('starts a fresh render opportunity when the account ledger changes', () => {
  mount();
  edit(3);
  act(() => vi.advanceTimersByTime(250));
  expect(count).toBe(1);
  act(() =>
    usePreviewReviewStore.setState({
      scope: 'another-account',
      entries: { 10: { canonical: 10, dirty: 3, reviewed: 1 } },
    }),
  );
  expect(count).toBe(0);
  act(() => vi.advanceTimersByTime(250));
  expect(count).toBe(1);
});


it('does not rerender while visible revisions are pending or acknowledged with no warning', () => {
  mount();
  const before = renders;
  for (let revision = 1; revision <= 50; revision++) {
    edit(revision, revision - 1);
    act(() => vi.advanceTimersByTime(60));
    edit(revision, revision);
  }
  expect(renders).toBe(before);
  edit(51, 50);
  act(() => vi.advanceTimersByTime(250));
  expect(count).toBe(1);
  expect(renders).toBe(before + 1);
});
});

describe("weaponOwners", () => {
const shared: Item = {
  hash: 2620589274,
  name: 'The Fundamentals',
  icon: '/common/perk.png',
  categoryId: 'weapon-trait-exotic',
  inGameDescription: '',
  owners: [46125926, 2812324401, 4124984448],
  ownerNames: {
    46125926: 'Dead Messenger',
    2812324401: 'Dead Messenger',
    4124984448: 'Hard Light',
  },
};

const single: Item = {
  ...shared,
  hash: 20,
  name: 'Single',
  owners: undefined,
  itemHash: 4124984448,
  itemName: 'Hard Light',
};

const ownerless: Item = {
  ...shared,
  hash: 21,
  name: 'Ownerless',
  owners: [],
  itemName: 'Unowned name',
};

const original = useDataStore.getState();

afterEach(() => {
  useDataStore.setState(original);
  settleStepping();
  resetNamesForTests();
});


it('uses generator hashes, deduplicates weapon definitions, and keeps missing icons empty', () => {
  const owners = weaponOwners(shared)!;
  expect(owners.map((owner) => owner.name)).toEqual(['Dead Messenger', 'Hard Light']);
  expect(owners.every((owner) => owner.icon.startsWith('/common/'))).toBe(true);
  expect(weaponOwnerLabel(owners)).toBe('Shared perk · Dead Messenger, Hard Light');
  for (const categoryId of [
    'weapon-frame-exotic',
    'weapon-trait-exotic',
    'weapon-catalyst-exotic',
    'weapon-perk-exotic',
  ]) {
    expect(weaponOwners({ ...single, categoryId })?.map((owner) => owner.name)).toEqual([
      'Hard Light',
    ]);
  }
  expect(weaponOwners(ownerless)).toEqual([]);
  expect(weaponOwners({ ...single, categoryId: 'weapon-perk' })).toBeUndefined();
  expect(weaponOwners({ ...single, ownerNames: {}, itemHash: 7, itemName: 'Hard Light' })).toEqual([
    { hash: 7, name: 'Hard Light', icon: '' },
  ]);
});


it('keeps the perk icon and switches owner identity immediately during deferred stepping', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  useDataStore.setState({
    data: {
      items: { [shared.hash]: shared, 20: single, 21: ownerless },
      aliases: {},
      categories: [],
      bundle: { tooltips: {} },
    } as unknown as EditorData,
  });
  const render = (lang: 'en' | 'de') =>
    root.render(
      <LivePreviewIdentity.Provider
        value={{
          hash: shared.hash,
          name: shared.name,
          icon: shared.icon,
          categoryLabel: 'Exotic Weapon Perks · 2620589274',
        }}
      >
        <TooltipPreview
          name="Old body"
          text="Deferred body"
          lang={lang}
          globals={{ variables: '', titles: '' }}
          identityHash={shared.hash}
          fill
        />
      </LivePreviewIdentity.Provider>,
    );
  try {
    await act(async () => render('en'));
    const header = () => host.querySelector('header')!;
    expect(header().textContent).toContain('Shared perk · Dead Messenger, Hard Light');
    expect(header().querySelectorAll('img')).toHaveLength(3);
    expect(header().querySelector('img')?.src).toBe('https://www.bungie.net/common/perk.png');
    const manifest = header().querySelector<HTMLButtonElement>(
      '[aria-label$="show manifest links"]',
    )!;
    await act(async () => manifest.click());
    const manifestLinks = () =>
      [...document.querySelectorAll<HTMLAnchorElement>('[aria-label="Manifest links"] a')].map(
        (link) => link.getAttribute('href'),
      );
    expect(manifestLinks()).toEqual(
      [shared.hash, ...shared.owners!].map(
        (hash) => `https://manifest.d2clarity.com/#/i/InventoryItem:${hash}`,
      ),
    );
    act(() => publishSteppingTarget('/t/20', () => {}));
    expect(header().textContent).toContain('Hard Light');
    expect(header().textContent).not.toContain('Shared perk');
    expect(header().querySelectorAll('img')).toHaveLength(2);
    act(() => publishSteppingTarget('/t/21', () => {}));
    expect(header().textContent).not.toContain('Hard Light');
    expect(header().textContent).not.toContain('Unowned name');
    expect(header().querySelectorAll('img')).toHaveLength(1);
    expect(header().querySelector('a')?.getAttribute('href')).toBe(
      'https://manifest.d2clarity.com/#/i/InventoryItem:21',
    );
    expect(host.textContent).toContain('Deferred body');
    act(settleStepping);
    await act(async () => render('de'));
    act(() =>
      useNamesStore.setState({
        byLang: {
          de: {
            status: 'ready',
            file: {
              v: 1,
              lang: 'de',
              manifestVersion: 'fixture',
              names: {},
              itemNames: { 46125926: 'Toter Bote', 4124984448: 'Hartes Licht' },
              setNames: {},
            },
          },
        },
      }),
    );
    expect(header().textContent).toContain('Shared perk · Toter Bote, Hartes Licht');
    expect(header().querySelector('button')?.hasAttribute('title')).toBe(false);
    act(() => header().querySelector<HTMLButtonElement>('button')!.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      'Shared perk · Dead Messenger, Hard Light',
    );
  } finally {
    await act(async () => root.unmount());
  }
});
});
