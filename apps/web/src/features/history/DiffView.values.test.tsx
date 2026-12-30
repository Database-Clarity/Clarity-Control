// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RenderedDiffView } from './DiffView';
import { compareDiffOutput, enhancedDiff, presentDiff, renderedDiff } from './renderedDiff';

const globals = { variables: '', titles: '', imports: {} };
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
async function show(before: string, after: string) {
  const output = compareDiffOutput(before, after, globals);
  const result = {
    ...presentDiff(renderedDiff(before, after, globals)),
    output,
    enhanced: output.variantsDiffer ? enhancedDiff(before, after, globals) : undefined,
  };
  await act(async () =>
    root.render(
      <RenderedDiffView
        {...{ before, after, result }}
        lang="en"
        hash={3}
        beforeLabel="Before"
        afterLabel="After"
        busy={false}
        sourceAnalysis={undefined}
        sourceUnavailable={false}
      />,
    ),
  );
  return host.querySelector('[data-rendered-body]')!;
}

it('names both versions only where both change', async () => {
  const text = 'Lasts {{5}{<enhanced/>6}} seconds.';
  await show(text, text);
  expect(host.textContent).not.toContain('Base and Enhanced');
  await show(text, text.replace('Lasts', 'Stays'));
  expect(host.textContent).toContain('Base and Enhanced');
});

it('names an enhanced value on hover, but opens no second note inside a note', async () => {
  const text = (value: number) =>
    `Gain <title Haste [G_x] /> for {{5}{${value}}}s.\ntitle G_x (\nLasts {{1}{2}} seconds.\n)`;
  const body = await show(text(6), text(7));
  const note = [...body.querySelectorAll('[role=tooltip]')].find((tip) =>
    tip.textContent?.includes('Lasts'),
  )!;
  expect(note.querySelector('[data-sign]')?.textContent).toBe('Enhanced 2');
  expect(note.querySelector('[role=tooltip]')).toBeNull();
  const value = body.querySelector('del [data-sign]')!;
  expect(value.parentElement?.querySelector('[role=tooltip]')?.textContent).toBe('Enhanced');
});

it('tells which side has a mark, and which one a narrow comparison shows', async () => {
  const body = await show(
    'Kinetic Damage.\n<solar Solar /> Damage.\nLasts 5s.',
    '<kinetic Kinetic /> Damage.\nSolar Damage.\nLasts 6s.',
  );
  expect(
    [...body.children].map((row) => [
      row.getAttribute('data-once'),
      ...[...row.children].map((cell) => cell.hasAttribute('data-unmarked')),
    ]),
  ).toEqual([
    ['new', true, false],
    ['old', false, true],
    [null, false, false],
  ]);
});
