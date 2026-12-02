// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseMarkup, type MarkupGlobals } from '@clarity/core';
import { editorData } from '../../services/save/fixtures.testSupport';
import { useDataStore } from '../../stores/data';
import { compareRenders } from './compare';
import {
  CompareLines,
  PreviewColumn,
  versionLabels,
  type CompareDecoration,
  type EnhancedView,
  type PreviewColumnProps,
} from './PreviewColumn';
import type { PreviewMode } from './previewMode';
import styles from './TooltipPreview.module.scss';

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

  it.each([false, true])('removes old text immediately and cancels obsolete previews with stepping %s (PRODUCT Live stepping)', async (stepping) => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) =>
      setTimeout(() => run(0), 16),
    );
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    const painted = vi.fn();
    try {
      await render({ hash: 10, baseText: 'Previous content', enhanced: [], mode: 'base' });
      await render({
        hash: 11,
        baseText: 'Skipped content',
        enhanced: [],
        mode: 'base',
        stepping,
        onDocumentPaint: painted,
      });
      expect(host.textContent).not.toContain('Previous content');
      expect(host.querySelector('[data-tooltip-hash="11"]')?.getAttribute('aria-busy')).toBe('true');
      await render({
        hash: 12,
        baseText: 'Newest content',
        enhanced: [],
        mode: 'base',
        stepping,
        onDocumentPaint: painted,
      });
      expect(host.textContent).not.toContain('Previous content');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(17);
      });
      expect(host.textContent).toContain('Newest content');
      expect(host.textContent).not.toContain('Skipped content');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(17);
      });
      expect(painted).toHaveBeenCalledWith(12);
      expect(painted).not.toHaveBeenCalledWith(11);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
  it('acknowledges only the text that its deferred body actually committed', async () => {
    vi.useFakeTimers();
    const commits: { expected: string; rendered: string }[] = [];
    function Acknowledge({ expected }: { expected: string }) {
      useLayoutEffect(() => {
        commits.push({
          expected,
          rendered: host.querySelector('[class*="description"]')?.textContent ?? '',
        });
      });
      return null;
    }
    try {
      await render({
        baseText: 'Old text',
        enhanced: [],
        mode: 'base',
        acknowledgement: <Acknowledge expected="Old text" />,
      });
      await render({
        baseText: 'Skipped text',
        enhanced: [],
        mode: 'base',
        acknowledgement: <Acknowledge expected="Skipped text" />,
      });
      await act(async () => vi.advanceTimersByTimeAsync(20));
      await render({
        baseText: 'New text',
        enhanced: [],
        mode: 'base',
        acknowledgement: <Acknowledge expected="New text" />,
      });
      expect(host.querySelector('[class*="description"]')?.textContent).toBe('Old text');
      expect(commits.map((c) => c.expected)).toEqual(['Old text']);
      await act(async () => vi.advanceTimersByTimeAsync(40));
      expect(commits.map((c) => c.expected)).toEqual(['Old text', 'New text']);
      expect(commits.every(({ expected, rendered }) => expected === rendered)).toBe(true);
      await render({ hash: 99, baseText: 'Different document', enhanced: [], mode: 'base' });
      expect(host.querySelector('[class*="description"]')?.textContent).toBe('Different document');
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
    const styled = markup[0].linesContent!.find((part) => part.text?.includes('🡅'))!;
    const value = decorate.mock.calls.find(([part]) => part.text?.startsWith('0%'));
    expect(value?.[1]).toEqual([
      { side: 'base', part: styled, offset: '🡅2'.length },
      { side: 'enhanced', part: styled, offset: '🡅2'.length },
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
