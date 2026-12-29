// @vitest-environment jsdom
import styles from './TooltipPreview.module.scss';
import { act, createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LivePreviewIdentity } from './LivePreviewIdentity';
import { TooltipPreview } from './TooltipPreview';
import { type EditorData, useDataStore } from '../../stores/data';
import { publishSteppingTarget, settleStepping } from '../navigation/steppingActivity';
import { resetNamesForTests, useNamesStore } from '../terms/names';
import { type MarkupGlobals, type MarkupLine, parseMarkup, type Tooltip } from '@clarity/core';
import { diffParts } from '../history/DiffView';
import type { DiffSpan } from '../history/renderedDiff';
import { Lines, MarkupLines, PreviewSpan, TitleAnchor } from './MarkupRenderer';
import { editorData } from '../../services/save/fixtures.testSupport';
import { compareRenders } from './compare';
import { type CompareDecoration, CompareLines } from './CompareLines';
import { type EnhancedView, PreviewColumn, type PreviewColumnProps, versionLabels } from './PreviewColumn';
import type { PreviewMode } from './previewMode';
import { guidedFixture } from '../../../test/guided-fixture';
import { useDraftStore } from '../../stores/drafts';
import { ReadingCompare } from './ReadingCompare';
import { ReadingSlots, ReadingTooltip } from './ReadingTooltip';
import { previewNumberGlobals } from '../../services/tooltipImports';

describe("LivePreviewIdentity", () => {
it('shows the live identity in the preview language, with English available to reveal', async () => {
  const host = document.createElement('div');
  const originalData = useDataStore.getState();
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const file = {
    v: 1 as const,
    lang: 'de',
    manifestVersion: 'm1',
    names: { 20: 'Neuer Gegenstand', 21: 'Nächster Gegenstand' },
    itemNames: {},
    setNames: {},
  };
  const markup = (lang: 'en' | 'de') =>
    createElement(
      LivePreviewIdentity.Provider,
      { value: { hash: 20, name: 'Newest item' } },
      createElement(TooltipPreview, {
        name: 'Previous item',
        text: 'Body',
        lang,
        globals: { variables: '', titles: '' },
        fill: true,
      }),
    );
  try {
    await act(async () => root.render(markup('de')));
    act(() => useNamesStore.setState({ byLang: { de: { status: 'ready', file } } }));
    expect(host.innerHTML).toContain('Neuer Gegenstand');
    expect(host.querySelector('header button')?.hasAttribute('title')).toBe(false);
    act(() => host.querySelector<HTMLButtonElement>('header button')!.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Newest item');
    expect(host.innerHTML).not.toContain('Previous item</');
    act(() =>
      useDataStore.setState({
        data: {
          categories: [],
          aliases: {},
          items: {
            21: {
              hash: 21,
              name: 'Next item',
              icon: '',
              categoryId: 'test',
              inGameDescription: '',
            },
          },
          bundle: { tooltips: {} },
        } as unknown as EditorData,
      }),
    );
    act(() => publishSteppingTarget('/t/21?lang=de', () => {}));
    expect(host.querySelector('header')?.textContent).toContain('Nächster Gegenstand');
    expect(host.textContent).toContain('Body');
    act(settleStepping);
    act(() => root.render(markup('en')));
    expect(host.innerHTML).not.toContain('Neuer Gegenstand');
    expect(host.innerHTML).not.toContain('show English original');
  } finally {
    await act(async () => root.unmount());
    resetNamesForTests();
    useDataStore.setState(originalData);
  }
});


it('paints the newest workspace header while keeping the previous description visible', () => {
  const props = {
    name: 'Previous item',
    text: 'Previous description stays on screen',
    lang: 'en' as const,
    globals: { variables: '', titles: '' },
  };
  const markup = renderToStaticMarkup(
    createElement(
      LivePreviewIdentity.Provider,
      { value: { name: 'Newest item', icon: 'https://example.com/new.png' } },
      createElement(TooltipPreview, { ...props, fill: true }),
      createElement(TooltipPreview, { ...props, name: 'Independent popover' }),
    ),
  );
  expect(markup).toContain('Newest item');
  expect(markup).toContain('https://example.com/new.png');
  expect(markup).toContain('Previous description stays on screen');
  expect(markup).toContain('Independent popover');
  expect(markup).not.toContain('Opening');
});


it('updates the urgent header leaf while the document component stays retained', () => {
  const original = useDataStore.getState();
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let documents = 0;
  function RetainedDocument() {
    documents++;
    return createElement(TooltipPreview, {
      name: 'Previous item',
      text: 'Previous description stays visible',
      lang: 'en',
      globals: { variables: '', titles: '' },
      fill: true,
    });
  }
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    useDataStore.setState({
      data: {
        categories: [],
        aliases: {},
        items: {
          20: {
            hash: 20,
            name: 'Newest item',
            icon: 'https://example.com/new.png',
            categoryId: 'test',
            inGameDescription: '',
          },
        },
        bundle: { tooltips: {} },
      } as unknown as EditorData,
    });
    act(() =>
      root.render(
        createElement(
          LivePreviewIdentity.Provider,
          { value: { name: 'Previous item', icon: 'https://example.com/previous.png' } },
          createElement(RetainedDocument),
        ),
      ),
    );
    const previousIcon = host.querySelector('header img')!;
    act(() => publishSteppingTarget('/t/20', () => {}));
    expect(previousIcon.isConnected).toBe(false);
    expect(host.querySelector('header')?.textContent).toContain('Newest item');
    expect(host.querySelector('header img')?.getAttribute('src')).toBe(
      'https://example.com/new.png',
    );
    expect(host.textContent).toContain('Previous description stays visible');
    expect(documents).toBe(1);
  } finally {
    act(() => {
      root.unmount();
      settleStepping();
    });
    host.remove();
    useDataStore.setState(original);
  }
});
});

describe("MarkupRenderer", () => {
it('passes optional slot identity without changing the DOM of ordinary spans', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  try {
    await act(async () => root.render(<PreviewSpan part={{ text: '5' }} />));
    expect(host.innerHTML).toBe('<span><span>5</span></span>');
    const ordinary = host.innerHTML;
    await act(async () =>
      root.render(<PreviewSpan part={{ text: '5', slots: [{ id: 7, from: 0, to: 1 }] }} />),
    );
    expect(host.querySelector('[data-slot="7"]')?.textContent).toBe('5');
    await act(async () => root.render(<PreviewSpan part={{ text: '5', slots: undefined }} />));
    expect(host.innerHTML).toBe(ordinary);
  } finally {
    await act(async () => root.unmount());
  }
});


it('retains number offsets when icon glue splits its following text span', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  const source = '<solar/>Damage 5 and 10.';
  try {
    await act(async () =>
      root.render(<Lines lines={parseMarkup(source, undefined, { slots: [7, 8] }).lines} />),
    );
    expect(
      [...host.querySelectorAll('[data-slot]')].map((span) => [
        span.getAttribute('data-slot'),
        span.textContent,
      ]),
    ).toEqual([
      ['7', '5'],
      ['8', '10'],
    ]);
    expect(host.textContent).toContain('Damage 5 and 10.');
  } finally {
    await act(async () => root.unmount());
  }
});


it('offers variable typing help without making derived digits into a number slot', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  const part = { text: 'Value 5.' };
  try {
    await act(async () => root.render(<PreviewSpan part={part} />));
    const original = host.innerHTML;
    await act(async () =>
      root.render(<PreviewSpan part={{ ...part, variables: [{ name: 'd', from: 6, to: 7 }] }} />),
    );
    expect(host.querySelector('[data-source-variable="d"]')?.textContent).toBe('5');
    expect(host.querySelector('[data-slot]')).toBeNull();
    await act(async () => root.render(<PreviewSpan part={{ ...part, variables: undefined }} />));
    expect(host.innerHTML).toBe(original);
  } finally {
    await act(async () => root.unmount());
  }
});


function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}


it('keeps immutable unchanged lines and updates styling, title bodies, and table cells', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  const source = (tag: string, detail: string, cell: string) =>
    `Unchanged\n<${tag} Damage />\ntitle Detail (\n${detail}\n)\n<title Info [Detail] />\n< table wide >\n| ${cell}\n<$>`;
  const render = (text: string) => (
    <Lines lines={freeze(parseMarkup(text, { variables: '', titles: '' }).lines)} />
  );
  try {
    await act(async () => root.render(render(source('pve', 'Old detail', 'Old cell'))));
    const unchanged = host.firstElementChild;
    expect(host.querySelector('[class*=pve]')).not.toBeNull();
    expect(host.textContent).toContain('Old detail');
    expect(host.querySelector('td')?.textContent).toContain('Old cell');
    await act(async () => root.render(render(source('pvp', 'New detail', 'New cell'))));
    expect(host.firstElementChild).toBe(unchanged);
    expect(host.querySelector('[class*=pve]')).toBeNull();
    expect(host.querySelector('[class*=pvp]')).not.toBeNull();
    expect(host.textContent).toContain('New detail');
    expect(host.textContent).not.toContain('Old detail');
    expect(host.querySelector('td')?.textContent).toContain('New cell');
    const html = host.innerHTML;
    await act(async () => root.render(render(source('pvp', 'New detail', 'New cell'))));
    expect(host.innerHTML).toBe(html);
  } finally {
    await act(async () => root.unmount());
  }
});

it('shares the same line and table tree for plain and decorated consumers', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  const lines = freeze(
    parseMarkup('<pve Hits />\n< table wide >\n| <bold Cell />\n<$>', { variables: '', titles: '' })
      .lines,
  );
  try {
    await act(async () => root.render(<Lines lines={lines} />));
    const plain = host.innerHTML;
    await act(async () => root.render(<MarkupLines lines={lines} />));
    expect(host.innerHTML).toBe(plain);
    await act(async () =>
      root.render(
        <MarkupLines
          lines={lines}
          renderParts={(parts) => (
            <ins>
              {parts.map((part, index) => (
                <PreviewSpan key={index} part={part} />
              ))}
            </ins>
          )}
          beforeLine={(index) => (index === 1 ? <p>Located marker</p> : null)}
        />,
      ),
    );
    expect(host.querySelector('td ins')?.textContent).toContain('Cell');
    expect(host.querySelector('p')?.nextElementSibling?.tagName).toBe('TABLE');
  } finally {
    await act(async () => root.unmount());
  }
});

it('keeps an icon with the word right after it, and only that word', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  const render = (text: string) => (
    <Lines lines={parseMarkup(text, { variables: '', titles: '' }).lines} />
  );
  const glued = () =>
    [...host.querySelectorAll('[class*=iconGlue]')].map((glue) => glue.textContent);
  try {
    await act(async () =>
      root.render(render('Gain <solar/>Scorch stacks and <solar Void Breaches />.')),
    );
    expect(glued()).toEqual(['Scorch', 'Void']);
    expect(host.textContent).toBe('Gain Scorch stacks and Void Breaches.');
    // A space after the icon still breaks; a line without an icon-word pair is not wrapped.
    await act(async () => root.render(render('Gain <solar/> Scorch and plain text.')));
    expect(glued()).toEqual([]);
    await act(async () =>
      root.render(render('Gain <arc/><bold Ionic />Traces at 50%<arrow/>40% and 🡅50%.')),
    );
    expect(glued()).toEqual(['IonicTraces', '50%40%', '🡅50%.']);
    expect(
      host.querySelector('[aria-label="leads to"]')?.closest('[class*=iconJoin]')?.textContent,
    ).toBe('%4');
  } finally {
    await act(async () => root.unmount());
  }
});


it('keeps value arrows with both words across spaces, chained values, and word joiners', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  const source = 'Value 10% <arrow/> <pvp 8.5% /> <arrow/> 7%, then (6\u2060<arrow/>\u206012).';
  try {
    await act(async () => root.render(<Lines lines={parseMarkup(source).lines} />));
    expect([...host.querySelectorAll('[class*=iconGlue]')].map((run) => run.textContent)).toEqual([
      '10%  8.5%  7%,',
      '(6\u2060\u206012).',
    ]);
    expect(
      [...host.querySelectorAll('[aria-label="leads to"]')].map(
        (arrow) => arrow.closest('[class*=iconJoin]')?.textContent,
      ),
    ).toEqual(['%  8', '%  7', '6\u2060\u20601']);
    expect(host.textContent).toBe('Value 10%  8.5%  7%, then (6\u2060\u206012).');
  } finally {
    await act(async () => root.unmount());
  }
});


it('keeps the right side of regular arrows only within the wrap limit', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const source =
    '12345<arrow/><bold 123 />456 and 12345<arrow/><bold 123 />4567, ' +
    '25%<arrow/><solar Healing /> or 25%<arrow/><solar Restoration />, ' +
    'x5<arrow/><link One for All [https://example.com/] />';
  try {
    await act(async () => root.render(<Lines lines={parseMarkup(source).lines} />));
    const groups = [...host.querySelectorAll('[aria-label="leads to"]')].map(
      (arrow) => arrow.closest('[class*=iconGlue]')?.textContent,
    );
    expect(groups).toEqual(['12345123456', '12345', '25%Healing', '25%', 'x5']);
    expect(host.querySelectorAll('a[href="https://example.com/"]')).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
  }
});


it('keeps unchanged text between diff marks in a symbol run', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  const linesContent: DiffSpan[] = [
    { classNames: ['kinetic'], diffKind: 'insert' },
    { text: 'Kine', diffKind: 'insert' },
    { text: 't' },
    { text: 'ic', diffKind: 'insert' },
    { text: ' weapon' },
  ];
  try {
    await act(async () =>
      root.render(<MarkupLines lines={[{ linesContent }]} renderParts={diffParts} />),
    );
    const glue = host.querySelector('[class*=iconGlue]')!;
    const [edge, tail, unchanged, last] = glue.children;
    expect(edge.querySelector('ins[data-continues-after]')).not.toBeNull();
    expect(edge.textContent).toBe('K');
    expect(tail.matches('ins')).toBe(true);
    expect(tail.textContent).toBe('ine');
    expect(tail.hasAttribute('data-continues-before')).toBe(true);
    expect(tail.hasAttribute('data-continues-after')).toBe(false);
    expect(unchanged.matches('span')).toBe(true);
    expect(unchanged.textContent).toBe('t');
    expect(last.matches('ins')).toBe(true);
    expect(last.textContent).toBe('ic');
    expect(last.hasAttribute('data-continues-before')).toBe(false);
    expect(glue.textContent).toBe('Kinetic');
    expect(glue.nextSibling?.textContent).toBe(' weapon');
  } finally {
    await act(async () => root.unmount());
  }
});


it('keeps a hovered title open while the pointer crosses the gap into it', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  vi.useFakeTimers();
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  try {
    await act(async () =>
      root.render(
        <TitleAnchor part={{ text: 'Term', title: [{ linesContent: [{ text: 'Body' }] }] }} />,
      ),
    );
    const anchor = host.querySelector<HTMLElement>('[aria-describedby]')!;
    const box = host.querySelector<HTMLElement>('[role="tooltip"]')!;
    const pointer = (type: string, target: HTMLElement, related: Element) =>
      act(async () => {
        target.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: related }));
      });
    await pointer('pointerover', anchor, document.body);
    await wait(160);
    expect(box.hasAttribute('data-open')).toBe(true);
    // Out of the anchor into the gap, then into the box (its child) within the grace.
    await pointer('pointerout', anchor, document.body);
    await wait(50);
    await pointer('pointerover', box, document.body);
    await wait(150);
    expect(box.hasAttribute('data-open')).toBe(true);
    // Leaving for good closes it after the grace.
    await pointer('pointerout', box, document.body);
    expect(box.hasAttribute('data-open')).toBe(true);
    await wait(160);
    expect(box.hasAttribute('data-open')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});


it('keeps a hovered title at the pointer when the anchor is then pressed or focused', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () =>
      root.render(
        <TitleAnchor part={{ text: 'Term', title: [{ linesContent: [{ text: 'Body' }] }] }} />,
      ),
    );
    const anchor = host.querySelector<HTMLElement>('[aria-describedby]')!;
    const box = host.querySelector<HTMLElement>('[role="tooltip"]')!;
    await act(async () => {
      anchor.dispatchEvent(
        new MouseEvent('pointerover', {
          bubbles: true,
          relatedTarget: document.body,
          clientX: 50,
          clientY: 60,
        }),
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });
    expect(box.style.left).toBe('50px');
    await act(async () => {
      anchor.focus();
      anchor.click();
    });
    expect(box.hasAttribute('data-open')).toBe(true);
    expect(box.style.left).toBe('50px');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});


it('opens a hovered title once the pointer rests, at its latest point; Escape keeps it shut', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  const wait = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const at = (type: string, target: Element, x: number, y: number) =>
    act(async () => {
      target.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          relatedTarget: document.body,
          clientX: x,
          clientY: y,
        }),
      );
    });
  try {
    await act(async () =>
      root.render(
        <TitleAnchor part={{ text: 'Term', title: [{ linesContent: [{ text: 'Body' }] }] }} />,
      ),
    );
    const anchor = host.querySelector<HTMLElement>('[aria-describedby]')!;
    const box = host.querySelector<HTMLElement>('[role="tooltip"]')!;
    // Enters at the trigger's edge, moves on before the rest ends: it opens where it stopped.
    await at('pointerover', anchor, 40, 90);
    await wait(100);
    await at('pointermove', anchor, 70, 60);
    await wait(100);
    expect(box.hasAttribute('data-open')).toBe(false);
    await wait(80);
    expect(box.hasAttribute('data-open')).toBe(true);
    expect(box.style.left).toBe('70px');
    // Once open it stays put, like a native title.
    await at('pointermove', anchor, 90, 60);
    await wait(200);
    expect(box.style.left).toBe('70px');
    // Escape closes it; moving on over the anchor does not bring it back until the pointer leaves.
    await act(async () => {
      anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(box.hasAttribute('data-open')).toBe(false);
    await at('pointermove', anchor, 95, 60);
    await wait(200);
    expect(box.hasAttribute('data-open')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});


it('leaves a tapped title open until the next tap', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  const touch = (type: string, target: Element, related: Element | null = null) => {
    const event = new MouseEvent(type, { bubbles: true, relatedTarget: related });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    target.dispatchEvent(event);
  };
  // As browsers send it: the finger leaves before the focus and the click of its tap.
  const tap = (target: HTMLElement, focus: HTMLElement | null = target) =>
    act(async () => {
      touch('pointerover', target, document.body);
      touch('pointerdown', target);
      touch('pointerup', target);
      touch('pointerout', target, document.body);
      focus?.focus();
      target.click();
      await vi.advanceTimersByTimeAsync(1000);
    });
  const title = [{ linesContent: [{ text: 'Body ' }, { text: 'link', link: 'https://a.test' }] }];
  try {
    await act(async () =>
      root.render(
        <>
          <TitleAnchor part={{ text: 'Term', title }} />
          <TitleAnchor part={{ title }}>
            <button>Control</button>
          </TitleAnchor>
          <p>Plain</p>
          <input />
        </>,
      ),
    );
    const anchor = host.querySelector<HTMLElement>('[aria-describedby]')!;
    const [box, controlBox] = host.querySelectorAll<HTMLElement>('[role="tooltip"]');
    const open = () => box.hasAttribute('data-open');
    await tap(anchor);
    expect(open()).toBe(true);
    await tap(anchor);
    expect(open()).toBe(false);
    await tap(anchor);
    // A link in the note takes the focus and keeps the note open; so does a scroll of the note.
    await tap(box.querySelector('a')!);
    box.dispatchEvent(new Event('scroll'));
    expect(open()).toBe(true);
    // Safari moves no focus for a tap on plain text.
    await tap(host.querySelector('p')!, null);
    expect(open()).toBe(false);
    // The page may move the focus after a tap, as Feedback does. Then a mouse press elsewhere, Escape,
    // or Tab closes the note too, wherever the focus is.
    const input = host.querySelector('input')!;
    const key = (name: string) =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
    for (const close of [
      () => input.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })),
      () => key('Escape'),
      () => key('Tab'),
    ]) {
      await tap(anchor);
      await act(async () => input.focus());
      key('a');
      expect(open()).toBe(true);
      close();
      expect(open()).toBe(false);
    }
    // The tap is over: the keyboard's own rule is back.
    await act(async () => anchor.focus());
    expect(open()).toBe(true);
    await act(async () => input.focus());
    expect(open()).toBe(false);
    // Back from elsewhere, the closing tap brings the focus, which must not open the box again.
    await tap(anchor);
    await act(async () => input.focus());
    await tap(anchor);
    expect(open()).toBe(false);
    // A control in the term keeps its taps: the note does not stay over what the tap did.
    await tap(host.querySelector('button')!);
    expect(controlBox.hasAttribute('data-open')).toBe(false);
    // Removed while its note is open, a term leaves no listener behind.
    const removed = vi.spyOn(document, 'removeEventListener');
    await tap(anchor);
    await act(async () => root.render(null));
    expect(removed.mock.calls.map(([type]) => type)).toEqual(['pointerdown', 'keydown']);
    removed.mockRestore();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});


it('hovers open again after Escape closed a keyboard-opened title', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  const host = document.createElement('div'),
    root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () =>
      root.render(
        <TitleAnchor part={{ text: 'Term', title: [{ linesContent: [{ text: 'Body' }] }] }} />,
      ),
    );
    const anchor = host.querySelector<HTMLElement>('[aria-describedby]')!;
    const box = host.querySelector<HTMLElement>('[role="tooltip"]')!;
    await act(async () => anchor.focus());
    await act(async () => {
      anchor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(async () => anchor.blur());
    expect(box.hasAttribute('data-open')).toBe(false);
    await act(async () => {
      anchor.dispatchEvent(
        new MouseEvent('pointerover', {
          bubbles: true,
          relatedTarget: document.body,
          clientX: 70,
          clientY: 60,
        }),
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(160);
    });
    expect(box.hasAttribute('data-open')).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
  }
});
});

describe("PreviewColumn", () => {
const BASE = `Intro line.

Hits required:
• Submachine Guns: #e\${14-#d}
• Auto Rifles: #e\${12-#d}

var d = 0

enhanced (
var d = 1
#e Hit Requirements are decreased by 1.
)`;

const globals = (type: string): MarkupGlobals => ({
  variables: 'var e = 🡅',
  titles: '',
  type,
});

const enhanced: EnhancedView = {
  hash: 11,
  name: 'Perk enhanced',
  text: BASE,
  globals: globals('Weapon Trait Enhanced'),
  derived: true,
};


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
});


async function render(props: Partial<PreviewColumnProps> = {}) {
  const onMode = vi.fn();
  const onVariant = vi.fn();
  await act(async () =>
    root.render(
      <PreviewColumn
        hash={10}
        lang="en"
        name="Perk"
        categoryLabel="Weapon Trait"
        baseText={BASE}
        baseGlobals={globals('Weapon Trait')}
        enhanced={[enhanced]}
        mode="compare"
        onMode={onMode}
        variant={11}
        onVariant={onVariant}
        {...props}
      />,
    ),
  );
  return { onMode, onVariant };
}

const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('[role="group"] button')];

const pressed = () =>
  buttons()
    .filter((button) => button.getAttribute('aria-pressed') === 'true')
    .map((button) => button.textContent);


it('keeps a note after a symbol in one element that can wrap', async () => {
  const { lines } = parseMarkup(
    'title Rounds (\nBody\n)\nGrants <void/><title Volatile Rounds [Rounds] /> and <void/>Void.',
  );
  await act(async () => root.render(<MarkupLines lines={lines} />));
  const [note, plain] = host.querySelectorAll(`.${styles.iconGlue}`);
  expect(note.classList.contains(styles.glueWraps)).toBe(true);
  expect(note.querySelectorAll('[tabindex]')).toHaveLength(1);
  expect(note.querySelector('[aria-hidden=true]')!.textContent).toBe('\u2060');
  expect(plain.textContent).not.toContain('\u2060');
  expect(plain.classList.contains(styles.glueWraps)).toBe(false);
});

it('groups a changed element icon and its touching grapheme in Compare', async () => {
  const before = parseMarkup('Hits with weapons deal extra damage.').lines;
  const after = parseMarkup('Hits with <kinetic Kinetic /> weapons deal extra damage.').lines;
  await act(async () =>
    root.render(<CompareLines comparison={compareRenders(before, after)} preview />),
  );
  const glue = host.querySelector(`.${styles.iconGlue}`)!;
  const [head, tail] = glue.querySelectorAll('ins');
  expect(head.parentElement?.parentElement?.matches(`.${styles.iconJoin}`)).toBe(true);
  expect(head.querySelector(`.${styles.kinetic}:not(.${styles.elementText})`)).not.toBeNull();
  expect(head.textContent).toBe('K');
  expect(tail.textContent).toBe('inetic');
  expect(glue.textContent).toBe('Kinetic');
});


it('continues the Enhanced mark through a tagged Prismatic Facet in Compare', async () => {
  const before = parseMarkup('Collecting a pickup grants the buff.').lines;
  const after = parseMarkup('Collecting <prismatic Facet of Awakening /> grants the buff.').lines;
  const decorate = vi.fn<CompareDecoration>((part) => part.text);
  await act(async () =>
    root.render(
      <CompareLines comparison={compareRenders(before, after, true)} preview decorate={decorate} />,
    ),
  );
  const [head, word, tail] = host.querySelectorAll('ins');
  expect([head?.textContent, word?.textContent, tail?.textContent].join('')).toContain(
    'Facet of Awakening',
  );
  expect(head.querySelector(`.${styles.prismatic}:not(.${styles.elementText})`)).not.toBeNull();
  expect(head.hasAttribute('data-continues-before')).toBe(false);
  expect(head.hasAttribute('data-continues-after')).toBe(true);
  expect(word.hasAttribute('data-continues-before')).toBe(true);
  expect(word.hasAttribute('data-continues-after')).toBe(true);
  expect(tail.hasAttribute('data-continues-before')).toBe(true);
  expect(tail.hasAttribute('data-continues-after')).toBe(false);
  expect(host.querySelector('del')?.textContent).toBe('a ');
  const offset = 'Collecting '.length;
  for (const [text, start] of [
    ['F', offset],
    ['acet', offset + 1],
    ['Awakening', offset + 'Facet of '.length],
  ] as const) {
    expect(decorate.mock.calls.find(([part]) => part.text === text)?.[1]).toEqual([
      { side: 'enhanced', line: after[0], offset: start },
    ]);
  }
});


describe('PreviewColumn', () => {
  it('defaults to the pane width and keeps the cap when the version changes', async () => {
    await render();
    const toggle = host.querySelector<HTMLButtonElement>('[aria-label="Cap preview width"]')!;
    const isCapped = () => !!host.querySelector(`.${styles.fill}.${styles.capped}`);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(isCapped()).toBe(false);
    await act(async () => toggle.click());
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(isCapped()).toBe(true);
    await render({ mode: 'enhanced' });
    expect(isCapped()).toBe(true);
    await act(async () => toggle.click());
    expect(isCapped()).toBe(false);
  });

  it('shows the Manifest destination hash in each version view', async () => {
    const original = useDataStore.getState();
    const data = editorData();
    data.items[10] = { ...data.items[123], hash: 10 };
    data.items[11] = { ...data.items[123], hash: 11 };
    useDataStore.setState({ data });
    try {
      for (const mode of ['base', 'enhanced', 'compare'] as const) {
        await render({ mode });
        const hash = mode === 'enhanced' ? 11 : 10;
        const label = `Weapon Trait · ${hash}`;
        const link = host.querySelector<HTMLAnchorElement>('header a')!;
        expect(link.textContent).toBe(label);
        expect(link.title).toBe(label);
        expect(link.getAttribute('aria-label')).toBe(`${label} — open on Manifest`);
        expect(link.href).toBe(`https://manifest.d2clarity.com/#/i/InventoryItem:${hash}`);
      }
    } finally {
      await act(async () => useDataStore.setState(original));
    }
  });

  it('keeps the shown text in place but hidden through the urgent frame of a step, and never shows a skipped one', async () => {
    const painted = vi.fn();
    const step = (hash: number, baseText: string) =>
      flushSync(() =>
        root.render(
          <PreviewColumn
            hash={hash}
            lang="en"
            name="Perk"
            baseText={baseText}
            baseGlobals={globals('Weapon Trait')}
            enhanced={[]}
            mode="base"
            onMode={vi.fn()}
            variant={undefined}
            onVariant={vi.fn()}
            stepping
            onDocumentPaint={painted}
          />,
        ),
      );
    const shown = () => host.querySelector('[class*="description"]')?.textContent;
    const busy = () => host.querySelector('section[data-tooltip-hash]')?.getAttribute('aria-busy');
    const hidden = () =>
      host.querySelector('[data-other-entry] [class*="description"][data-entry-text]') !== null;
    await render({ hash: 10, baseText: 'Previous content', enhanced: [], mode: 'base' });
    expect(hidden()).toBe(false);
    // Every text the page holds at any time, also between two renders.
    const seen = new Set<string | null | undefined>();
    const watch = new MutationObserver(() => seen.add(shown()));
    watch.observe(host, { subtree: true, childList: true, characterData: true });
    await act(async () => {
      step(11, 'Skipped content');
      expect(shown()).toBe('Previous content');
      expect(hidden()).toBe(true);
      expect(busy()).toBe('true');
      step(12, 'Newest content');
      expect(shown()).toBe('Previous content');
      expect(painted).not.toHaveBeenCalled();
    });
    expect(shown()).toBe('Newest content');
    expect(hidden()).toBe(false);
    expect(busy()).toBeNull();
    await act(async () => vi.waitFor(() => expect(painted).toHaveBeenCalledWith(12)));
    expect(painted).not.toHaveBeenCalledWith(11);
    watch.disconnect();
    expect(seen).not.toContain('Skipped content');
  });
  it('shows only the newest text after a pause in typing', async () => {
    vi.useFakeTimers();
    const shown = () => host.querySelector('[class*="description"]')?.textContent;
    try {
      await render({ baseText: 'Old text', enhanced: [], mode: 'base' });
      await render({ baseText: 'Skipped text', enhanced: [], mode: 'base' });
      await act(async () => vi.advanceTimersByTimeAsync(20));
      await render({ baseText: 'New text', enhanced: [], mode: 'base' });
      expect(shown()).toBe('Old text');
      await act(async () => vi.advanceTimersByTimeAsync(39));
      expect(shown()).toBe('Old text');
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(shown()).toBe('New text');
      await render({ hash: 99, baseText: 'Different document', enhanced: [], mode: 'base' });
      expect(shown()).toBe('Different document');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows ONE perk header above Base | Enhanced | Compare', async () => {
    await render();
    expect(host.querySelectorAll('header')).toHaveLength(1);
    expect(buttons().map((button) => button.textContent)).toEqual(['Base', 'Enhanced', 'Compare']);
    const header = host.querySelector('header')!;
    const bar = host.querySelector('[role="group"]')!;
    // Header first, then the switch, then the body.
    expect(header.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelectorAll('img[alt]')).toHaveLength(0);
  });

  it('keeps the switch for an item with no enhanced version, with Enhanced and Compare dimmed', async () => {
    await render({ enhanced: [], mode: 'base', variant: undefined });
    expect(host.querySelector('[role="group"]')).not.toBeNull();
    expect(buttons().map((button) => [button.textContent, button.disabled])).toEqual([
      ['Base', false],
      ['Enhanced', true],
      ['Compare', true],
    ]);
    expect(pressed()).toEqual(['Base']);
    expect(host.querySelector('select')).toBeNull();
    expect(host.querySelectorAll('header')).toHaveLength(1);
  });

  it('compares in place: changed values, the enhanced-only line, and the count', async () => {
    await render();
    expect(pressed()).toEqual(['Compare']);
    expect(host.querySelector('[aria-live]')?.textContent).toBe('3 changes vs Base');
    expect(host.querySelectorAll('[data-kind="changed"]')).toHaveLength(2);
    expect(host.querySelectorAll('[data-kind="added"]')).toHaveLength(1);
    // The comparison shows both changed values and leaves the context unmarked.
    const row = host.querySelector('[data-kind="changed"]')!;
    expect(row.textContent).toContain('• Submachine Guns:');
    const ink = (selector: string) =>
      [...row.querySelectorAll(selector)]
        .map((mark) => mark.textContent)
        .join('')
        .trim();
    expect(ink('del[title="Base only"]')).toBe('14');
    expect(ink('ins[title="Enhanced only"]')).toBe('🡅13');
    expect(row.textContent).toContain('14 🡅13');
    expect(row.querySelectorAll(`.${styles.enhancedArrow}, .${styles.arrow}`)).toHaveLength(1);
    // Compare is one body under the one header: no second perk header.
    expect(host.querySelectorAll('header')).toHaveLength(1);
  });

  it('marks a deletion without adding an enhanced arrow or repeating unchanged text', async () => {
    await render({
      baseText: 'Grants extra damage for several seconds.',
      enhanced: [{ ...enhanced, text: 'Grants damage for several seconds.' }],
    });
    const body = host.querySelector('[data-compare]')!;
    expect(body.querySelector('del')?.textContent?.trim()).toBe('extra');
    expect(body.querySelector('ins, [role="img"]')).toBeNull();
    expect(body.textContent).toBe('Grants extra damage for several seconds.');
  });

  it('marks enhanced-only text without inserting an enhanced arrow', async () => {
    await render({
      baseText: 'Grants damage for several seconds.',
      enhanced: [{ ...enhanced, text: 'Grants extra damage for several seconds.' }],
    });
    const body = host.querySelector('[data-compare]')!;
    expect(body.querySelector('[aria-label="enhanced"]')).toBeNull();
    expect(body.querySelector('ins[title="Enhanced only"]')?.textContent?.trim()).toBe('extra');
    expect(body.textContent).toBe('Grants extra damage for several seconds.');
  });

  it('separates changed values with a space and renders only authored arrow artwork', async () => {
    const before = parseMarkup('Grants 20% damage for several seconds.').lines;
    const selector = `.${styles.enhancedArrow}, .${styles.arrow}, [aria-label="becomes"]`;
    for (const [prefix, arrows] of [
      ['', 0],
      ['<enhanced/> <arrow/> ', 2],
    ] as const) {
      const after = parseMarkup(`Grants ${prefix}15% damage for several seconds.`).lines;
      await act(async () =>
        root.render(<CompareLines comparison={compareRenders(before, after)} preview />),
      );
      const body = host.querySelector('[data-compare]')!;
      expect(body.querySelectorAll(selector)).toHaveLength(arrows);
      if (!arrows) expect(body.textContent).toBe('Grants 20% 15% damage for several seconds.');
    }
  });

  it('renders the authored enhanced arrow and tracks its source offset', async () => {
    const before = parseMarkup('Grants damage for several seconds.').lines;
    const after = parseMarkup('Grants <enhanced/> extra damage for several seconds.').lines;
    const arrow = after[0].linesContent!.find((part) =>
      part.classNames?.includes('enhancedArrow'),
    )!;
    const decorate = vi.fn<CompareDecoration>((part) => part.text);
    await act(async () =>
      root.render(
        <CompareLines
          comparison={compareRenders(before, after, true)}
          preview
          decorate={decorate}
        />,
      ),
    );
    expect(host.querySelectorAll(`.${styles.enhancedArrow}`)).toHaveLength(1);
    expect(host.querySelector('[aria-label="enhanced"]')).toBeNull();
    const altered = decorate.mock.calls.filter(([part]) => part.text?.trim() === 'extra');
    expect(altered).toHaveLength(1);
    expect(altered[0][1]).toEqual([
      { side: 'enhanced', line: after[0], offset: 'Grants '.length + arrow.text!.length + 1 },
    ]);
  });

  it('keeps report origins when a coloured span splits at an enhanced glyph', async () => {
    const markup = parseMarkup('Grants <pve <enhanced/>20% damage /> for several seconds.').lines;
    const decorate = vi.fn<CompareDecoration>((part) => part.text);
    await act(async () =>
      root.render(
        <CompareLines
          comparison={compareRenders(markup, markup, true)}
          preview
          decorate={decorate}
        />,
      ),
    );
    expect(host.querySelectorAll(`.${styles.enhancedArrow}`)).toHaveLength(1);
    const styled = markup[0].linesContent!.find((part) => part.text === '20% damage')!;
    const value = decorate.mock.calls.find(([part]) => part.text?.startsWith('0%'));
    expect(value?.[1]).toEqual([
      { side: 'base', part: styled, offset: '2'.length },
      { side: 'enhanced', part: styled, offset: '2'.length },
    ]);
  });

  it('shows unrelated replacement lines together and keeps common lines once', async () => {
    await render({
      baseText:
        'Shared context.\nHits briefly grant increased handling.\nWhile airborne, reloading increases range.',
      enhanced: [
        { ...enhanced, text: 'Shared context.\nWhile airborne, final blows stun combatants.' },
      ],
    });
    const body = host.querySelector('[data-compare]')!;
    const rewrite = body.querySelector('[data-kind="rewrite"]')!;
    expect(rewrite.querySelector('[aria-label="Base"]')?.textContent).toBe(
      'Hits briefly grant increased handling.While airborne, reloading increases range.',
    );
    expect(rewrite.querySelector('[aria-label="Enhanced"]')?.textContent).toBe(
      'While airborne, final blows stun combatants.',
    );
    expect(body.textContent!.split('Shared context.')).toHaveLength(2);
    expect(
      [...rewrite.querySelectorAll('del')]
        .map((mark) => mark.textContent)
        .join('')
        .trim(),
    ).toBe('Hits briefly grant increased handling.reloading increases range.');
    expect(
      [...rewrite.querySelectorAll('ins')]
        .map((mark) => mark.textContent)
        .join('')
        .trim(),
    ).toBe('final blows stun combatants.');
  });

  it('shows the plain Base or Enhanced render without comparison marks', async () => {
    for (const mode of ['base', 'enhanced'] as PreviewMode[]) {
      await render({ mode });
      expect(pressed()).toEqual([mode === 'base' ? 'Base' : 'Enhanced']);
      expect(host.querySelector('[data-compare]')).toBeNull();
      expect(host.querySelector('[aria-live]')?.textContent).toBe('');
      expect(host.textContent?.includes('Hit Requirements are decreased by 1.')).toBe(
        mode === 'enhanced',
      );
    }
  });

  it('reports the chosen view and, with several enhanced versions, which one', async () => {
    const second: EnhancedView = { ...enhanced, hash: 12, name: 'Other enhanced', derived: false };
    const { onMode, onVariant } = await render({ enhanced: [enhanced, second] });
    act(() =>
      buttons()
        .find((button) => button.textContent === 'Base')!
        .click(),
    );
    expect(onMode).toHaveBeenCalledWith('base');
    const select = host.querySelector('select')!;
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'Perk enhanced',
      'Other enhanced',
    ]);
    await act(async () => {
      select.value = '12';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onVariant).toHaveBeenCalledWith(12);
  });

  it('tells versions with the same name apart', () => {
    const version = (hash: number, name: string, derived: boolean) => ({ hash, name, derived });
    expect(
      versionLabels([
        version(11, 'Perk', true),
        version(12, 'Perk', false),
        version(13, 'B', true),
      ]),
    ).toEqual(['Base text', 'Own text', 'B']);
    expect(versionLabels([version(11, 'Perk', false), version(12, 'Perk', false)])).toEqual([
      'Own text 11',
      'Own text 12',
    ]);
  });

  it('says so when nothing differs', async () => {
    await render({ enhanced: [{ ...enhanced, globals: globals('Weapon Trait') }] });
    expect(host.querySelector('[aria-live]')?.textContent).toBe('No changes vs Base');
  });
});


it('renders native arms in Base, Enhanced, and Compare, including an enhanced importer', async () => {
  const base = 'Damage {{10}{20}}.';
  const props = {
    baseText: base,
    enhanced: [
      {
        ...enhanced,
        text: 'import main from 10',
        derived: false,
        globals: { ...globals('Weapon Trait Enhanced'), imports: { 10: base } },
      },
    ],
  };
  await render({ ...props, mode: 'base' });
  expect(host.textContent).toContain('Damage 10.');
  expect(host.textContent).not.toContain('Damage 20.');
  await render({ ...props, mode: 'enhanced' });
  expect(host.textContent).toContain('Damage 20.');
  expect(host.textContent).not.toContain('Damage 10.');
  await render({ ...props, mode: 'compare' });
  expect(host.textContent).toContain('1 change');
  expect(host.textContent).toContain('10');
  expect(host.textContent).toContain('20');
  expect(host.textContent).not.toContain('{{');
});
});

describe("ReadingCompare", () => {
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const data = guidedFixture().editor;
  data.categories = [
    { id: 'base', label: 'Base', group: 'Weapons', order: 1, legacyType: 'Weapon Trait' },
    {
      id: 'enhanced',
      label: 'Enhanced',
      group: 'Weapons',
      order: 2,
      legacyType: 'Weapon Trait Enhanced',
    },
  ];
  for (const [hash, categoryId] of [
    [7, 'base'],
    [8, 'enhanced'],
  ] as const)
    data.items[hash] = {
      hash,
      categoryId,
      name: 'Example',
      icon: '',
      inGameDescription: '',
      definitionType: 'DestinyInventoryItemDefinition',
    };
  useDataStore.setState({ data });
  useDraftStore.setState({ drafts: {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useDataStore.setState({ data: null });
  useDraftStore.setState({ drafts: {} });
  vi.unstubAllGlobals();
});

const pair = {
  baseText: 'Gain 5 stacks. Damage 10.',
  baseHash: 7,
  enhancedText: 'Gain 5 stacks. Damage 20.',
  enhancedHash: 8,
};


it('keeps default Compare DOM byte-identical when slot data is absent or belongs to another source', async () => {
  await act(async () => root.render(<ReadingCompare {...pair} />));
  const original = host.innerHTML;
  await act(async () =>
    root.render(
      <ReadingSlots.Provider value={undefined}>
        <ReadingCompare {...pair} />
      </ReadingSlots.Provider>,
    ),
  );
  expect(host.innerHTML).toBe(original);
  await act(async () =>
    root.render(
      <ReadingSlots.Provider value={{ text: 'Other 5.', ids: [7] }}>
        <ReadingCompare {...pair} />
      </ReadingSlots.Provider>,
    ),
  );
  expect(host.innerHTML).toBe(original);
});


it('preserves owned source ranges through word slicing and leaves explicit override values plain', async () => {
  await act(async () =>
    root.render(
      <ReadingSlots.Provider value={{ text: pair.baseText, ids: [7, 9] }}>
        <ReadingCompare {...pair} />
      </ReadingSlots.Provider>,
    ),
  );
  expect(host.querySelector('[data-slot="7"]')?.textContent).toBe('5');
  expect(host.querySelector('[data-slot="9"]')?.textContent).toBe('10');
  expect([...host.querySelectorAll('[data-slot]')].some((span) => span.textContent === '20')).toBe(
    false,
  );
  expect(host.textContent).toContain('20');
  await act(async () =>
    root.render(
      <ReadingSlots.Provider value={{ text: pair.baseText, ids: [7, 9] }}>
        <ReadingTooltip text={pair.enhancedText} hash={8} />
      </ReadingSlots.Provider>,
    ),
  );
  expect(host.querySelector('[data-slot]')).toBeNull();
});


it('uses the same source identity for derived base, Compare, and enhanced-only readings', async () => {
  const text = 'Damage ${5+#d}.\nvar d = 0\nenhanced (\nvar d = 5\n<enhanced/> Adds 37.5?% (0.8%<arrow/>1.1?%).\n)';
  const slots = { text, ids: [21, 22, 23, 24, 25, 26], hash: 7 };
  await act(async () =>
    root.render(
      <ReadingSlots.Provider value={slots}>
        <ReadingCompare
          baseText={text}
          baseHash={7}
          enhancedText={text}
          enhancedHash={8}
          enhancedSourceHash={7}
        />
      </ReadingSlots.Provider>,
    ),
  );
  expect([...host.querySelectorAll('[data-slot="21"]')].map((span) => span.textContent)).toEqual([
    '5',
    '10',
  ]);
  expect([...host.querySelectorAll('[data-kind="added"] [data-slot]')].map((span) => span.textContent)).toEqual([
    '37.5?', '0.8', '1.1?',
  ]);
  await act(async () =>
    root.render(
      <ReadingSlots.Provider value={slots}>
        <ReadingTooltip text={text} hash={8} sourceHash={7} />
      </ReadingSlots.Provider>,
    ),
  );
  expect(host.querySelector('[data-slot="21"]')?.textContent).toBe('10');
  await act(async () =>
    root.render(
      <ReadingSlots.Provider value={slots}>
        <ReadingTooltip text={text} hash={8} />
      </ReadingSlots.Provider>,
    ),
  );
  expect(host.querySelector('[data-slot]')).toBeNull();
});


it('keeps compare.ts default DOM exact with optional ranges off, and ignores ranges in content equality', () => {
  const before = parseMarkup(pair.baseText).lines,
    after = parseMarkup(pair.enhancedText).lines;
  const off = (lines: MarkupLine[]) =>
    lines.map((line) => ({
      ...line,
      linesContent: line.linesContent?.map((span) => ({
        ...span,
        slots: undefined,
        variables: undefined,
      })),
    }));
  const render = (a: MarkupLine[], b: MarkupLine[]) =>
    renderToStaticMarkup(<CompareLines comparison={compareRenders(a, b)} />);
  expect(render(off(before), off(after))).toBe(render(before, after));
  const text = 'Value 5.\ntitle Info (\nDetails 10.\n)\n<title Details [Info] />';
  const plain = parseMarkup(text).lines,
    indexed = parseMarkup(text, undefined, { slots: [3, 4] }).lines;
  expect(compareRenders(indexed, plain).changes).toBe(0);
  expect(render(indexed, plain)).toContain('data-slot="3"');
});
});

describe("TooltipPreview", () => {
it('renders token values with locale formatting and preserves the token-free DOM exactly', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'),
    root = createRoot(host);
  const globals = { variables: '', titles: '' };
  const source: Tooltip = {
    hash: 7,
    associated: [],
    text: {
      en: {
        text: 'Lasts 4.5 seconds.',
        updatedAt: '2026-11-15T00:00:00Z',
        updatedBy: 'editor',
      },
    },
  };
  try {
    await act(async () =>
      root.render(
        <TooltipPreview name="Example" text="Literal 4.5." lang="de" globals={globals} />,
      ),
    );
    const original = host.innerHTML;
    const input = previewNumberGlobals(source, 'de', globals);
    await act(async () =>
      root.render(<TooltipPreview name="Example" text="Literal 4.5." lang="de" globals={input} />),
    );
    expect(host.innerHTML).toBe(original);
    await act(async () =>
      root.render(
        <TooltipPreview name="Example" text="Dauert #{=1} Sekunden." lang="de" globals={input} />,
      ),
    );
    expect(host.textContent).toContain('Dauert 4,5 Sekunden.');
    expect(host.textContent).not.toContain('#{=');
  } finally {
    await act(async () => root.unmount());
  }
});
});
