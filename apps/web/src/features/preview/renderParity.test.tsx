// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { displayText, type Tooltip } from '@clarity/core';
import { showcaseGlobals, showcaseText } from '@clarity/core/markup/showcase';
import { useDataStore, type EditorData } from '../../stores/data';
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
import styles from './TooltipPreview.module.scss';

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
