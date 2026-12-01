// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { parseMarkup } from '@clarity/core';
import { rowEntries } from './markupRow/entries';
import { markupEntries, seedMigratedSnippets } from './suggest/snippetTestSupport';

beforeEach(seedMigratedSnippets);
import { requestItems, suggestContext, unavailableReasons } from './suggest/source';
import { helpRows } from './help/reference';

describe('base/enhanced insertion scope', () => {
  it.each([true, false])('uses category scope %s in the row, All, and Ctrl+Space', (allowed) => {
    const globals = { variables: '', titles: '', allowBaseEnhanced: allowed };
    const all = markupEntries(globals);
    expect(all.some((entry) => entry.id === 'base-enhanced-pair')).toBe(allowed);
    expect(
      rowEntries(all).some((entry) => entry !== '|' && entry.id === 'base-enhanced-pair'),
    ).toBe(allowed);
    for (const doc of ['', 'base enhanced']) {
      const state = EditorState.create({ doc });
      const items = requestItems(suggestContext(state, true)!, state, globals);
      const pair = items.find((item) => item.id === 'snippet:base-enhanced-pair');
      expect(pair).toBeDefined();
      expect(pair?.unavailable).toBe(allowed ? undefined : unavailableReasons.enhanced);
    }
    expect(parseMarkup('{{10%}{15%}}', globals).diagnostics).toEqual([]);
  });
  it('still documents the markup', () => {
    expect(helpRows().some((row) => row.id === 'base-enhanced-pair')).toBe(true);
  });
});
