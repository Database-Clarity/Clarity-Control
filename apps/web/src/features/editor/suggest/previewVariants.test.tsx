// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { enhancedMarkupType, type MarkupGlobals } from '@clarity/core';
import { MarkupSnippet } from '../../preview/TooltipPreview';
import { documentDefinitions } from './source';
import { showsBoth } from './SuggestMenu';

/**
 * The Ctrl+Space preview of a line: the document's definitions, then the line, drawn once with
 * base and once with enhanced globals (SuggestMenu). Real tooltips from the review (2026-11-28).
 */
// The app's globals carry the arrow as `#e` (PreviewColumn.test.tsx).
const base: MarkupGlobals = { variables: 'var e = 🡅', titles: '' };
const enhanced: MarkupGlobals = { ...base, type: enhancedMarkupType };

let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

function drawn(text: string, globals: MarkupGlobals) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  act(() => root?.unmount());
  root = createRoot(host);
  act(() => root!.render(<MarkupSnippet text={text} lang="en" globals={globals} />));
  return host.textContent ?? '';
}

/** The first line's preview, as the popover builds it. */
function preview(doc: string) {
  const line = doc.split('\n')[0]!;
  const definitions = documentDefinitions(doc);
  const text = `${definitions}\n${line}`;
  return {
    both: showsBoth(line, definitions),
    base: drawn(text, base),
    enhanced: drawn(text, enhanced),
  };
}

describe('Ctrl+Space preview of base and enhanced', () => {
  test('a variable redefined in the enhanced section keeps its base value in Base (3708227201)', () => {
    const doc =
      'Being within 15 meters of 3 Enemies grants <enhanced/>${140*#d-100}% increased damage.\n\nvar d = 1\nenhanced (\nvar d = 1.05\n<enhanced/> Damage is increased by a further 5%. (40%<arrow/>47%)\n)';
    const result = preview(doc);
    expect(result.both).toBe(true);
    expect(result.base).toContain('grants 40% increased');
    expect(result.enhanced).toContain('47% increased');
  });

  test('a base variable shadowed only in the section still resolves in Base (25606670)', () => {
    const doc =
      'Reloading loads <enhanced/>${1+#d} additional #plural into the magazine at a time.\n\nvar plural = round\n\nenhanced (\nvar plural = rounds\nvar d = 1\n<enhanced/> Loads in 1 more round at a time.\n)';
    const result = preview(doc);
    expect(result.base).toContain('loads 1 additional round into');
    expect(result.enhanced).toContain('2 additional rounds into');
  });

  test('a section without variables still keeps the arrow out of Base (654512643)', () => {
    const doc =
      "Grants 1 stack of 'Gear Shift' for <enhanced/>${15} seconds.\n\nenhanced (\n<enhanced/> Buff duration is increased.\n)";
    const result = preview(doc);
    expect(result.base).toBe("Grants 1 stack of 'Gear Shift' for 15 seconds.");
    expect(result.enhanced).toBe("Grants 1 stack of 'Gear Shift' for 🡅15 seconds.");
  });

  test('a definition after the enhanced section wins in both previews', () => {
    const doc = 'Lasts <enhanced/>${7+#{d}} seconds.\nenhanced (\nvar d = 1\n)\nvar d = 0';
    const result = preview(doc);
    expect(result.base).toBe('Lasts 7 seconds.');
    expect(result.enhanced).toBe('Lasts 🡅7 seconds.');
  });

  test('a pair whose base arm holds a braced variable previews both', () => {
    const result = preview('Loads {{#{rounds} rounds}{3 rounds}}.\n\nvar rounds = 2');
    expect(result.both).toBe(true);
    expect(result.base).toContain('Loads 2 rounds.');
    expect(result.enhanced).toContain('Loads 3 rounds.');
  });
});
