import { expect, it } from 'vitest';
import { enhancedMarkupType, parseMarkup, type MarkupLine } from '@clarity/core';
import {
  changedSourceLines,
  alignRows,
  presentDiff,
  renderedDiff,
  variantGlobals,
  type DiffSpan,
} from './renderedDiff';

const globals = { variables: '', titles: '' };
it('normalizes an enhanced item to the default base parser mode', () => {
  const source = 'Shared {{base}{enhanced}}\nenhanced (\nExtra\n)';
  const enhanced = { ...globals, type: enhancedMarkupType };
  const base = variantGlobals(enhanced, false);
  expect(base.type).toBeUndefined();
  expect(parseMarkup(source, base).lines).toEqual(parseMarkup(source, globals).lines);
  expect(parseMarkup(source, variantGlobals(base, true)).lines).toEqual(
    parseMarkup(source, enhanced).lines,
  );
  expect(parseMarkup(source, base).lines).not.toEqual(parseMarkup(source, enhanced).lines);
  const otherMode = { ...globals, type: 'Weapon Catalyst Exotic' };
  expect(variantGlobals(otherMode, false)).toEqual(otherMode);
});
const parts = (lines: MarkupLine[]): DiffSpan[] =>
  lines.flatMap((line) => [
    ...(line.linesContent ?? []),
    ...(line.table?.flatMap((row) => row.rowContent?.flatMap((cell) => cell.cellContent) ?? []) ??
      []),
  ]);
it.each([false, true])(
  'renders one-sided changes without word alignment (removed=%s)',
  (removed) => {
    const text = '<pve Damage /> <primary/>\n< table wide >\n| Cell\n<$>';
    const result = renderedDiff(removed ? text : '', removed ? '' : text, globals);
    const shown = removed ? result.before : result.after;
    const expected = parseMarkup(text, globals).lines;
    expect(JSON.stringify(shown, (key, value) => (key === 'diffKind' ? undefined : value))).toBe(
      JSON.stringify(expected),
    );
    expect(parts(shown).every((part) => part.diffKind === (removed ? 'delete' : 'insert'))).toBe(
      true,
    );
    expect(removed ? result.after : result.before).toEqual(parseMarkup('', globals).lines);
  },
);
it('marks changed words on both sides, preserves unchanged words, and never parses broken source fragments', () => {
  const result = renderedDiff('<pve Deals 20 damage />', '<pve Deals 30 damage />', globals);
  expect(
    parts(result.before)
      .filter((part) => part.diffKind)
      .map((part) => part.text)
      .join(''),
  ).toBe('20');
  expect(
    parts(result.after)
      .filter((part) => part.diffKind)
      .map((part) => part.text)
      .join(''),
  ).toBe('30');
  expect(
    parts(result.after)
      .map((part) => part.text)
      .join(''),
  ).toBe('Deals 30 damage');
});
it.each([
  ['<pve Same />', '<pvp Same />'],
  ['<background Same />', 'Same'],
  ['<primary/>', '<special/>'],
  ['<link Same [https://example.com/a] />', '<link Same [https://example.com/b] />'],
])('keeps semantic changes visible: %s → %s', (before, after) => {
  const result = renderedDiff(before, after, globals);
  expect(parts(result.before).some((part) => part.diffKind === 'delete')).toBe(true);
  expect(parts(result.after).some((part) => part.diffKind === 'insert')).toBe(true);
  expect(changedSourceLines(before, after)).toContain('line 1');
});
it('locates a source-only change even when the real renderer outputs identical lines', () => {
  const before = 'Same\nvar unused = 1',
    after = 'Same\nvar unused = 2';
  expect(parseMarkup(before, globals).lines).toEqual(parseMarkup(after, globals).lines);
  expect(changedSourceLines(before, after)).toBe(
    'Source changed: previous line 2; current line 2. Raw shows markup edits.',
  );
});
it('renders real imports and legacy tables without dropping their differences', () => {
  const result = renderedDiff(
    'import main from 42\n< table wide >\n| Old\n<$>',
    'import main from 43\n< table wide >\n| New\n<$>',
    {
      ...globals,
      imports: { 42: '<pve Previous />', 43: '<pvp Current />' },
    },
  );
  expect(
    parts(result.before)
      .filter((part) => part.diffKind)
      .map((part) => part.text)
      .join(''),
  ).toContain('Previous');
  expect(
    parts(result.after)
      .filter((part) => part.diffKind)
      .map((part) => part.text)
      .join(''),
  ).toContain('New');
});

it('marks changed title bodies even when the visible anchor text is unchanged', () => {
  const result = renderedDiff(
    'title Detail (\nOld detail\n)\n<title Info [Detail] />',
    'title Detail (\nNew detail\n)\n<title Info [Detail] />',
    globals,
  );
  const before = parts(result.before).find((part) => part.title);
  const after = parts(result.after).find((part) => part.title);
  expect(before?.text).toBe('Info');
  expect(after?.text).toBe('Info');
  expect(before?.diffKind).toBe('delete');
  expect(after?.diffKind).toBe('insert');
  expect(
    parts(after?.title ?? [])
      .map((part) => part.text)
      .join(''),
  ).toContain('New detail');
});

const marked = (lines: MarkupLine[]) =>
  parts(lines)
    .filter((part) => part.diffKind)
    .map((part) => part.text);
it('joins adjacent changed words into one highlighted run', () => {
  // 6 changed of 20 ink characters: a small edit stays inline.
  const result = presentDiff(renderedDiff('Keep a b c ending', 'Keep x y z ending', globals));
  expect(marked(result.before)).toEqual(['a b c']);
  expect(marked(result.after)).toEqual(['x y z']);
  expect(parts(result.after).map((part) => part.text)).toEqual(['Keep ', 'x y z', ' ending']);
});
it('keeps the spaces at a run edge with the unchanged text', () => {
  // The owner's Working diff: three replaced words, then unchanged text.
  const result = presentDiff(
    renderedDiff(
      'Being in Combat for 12 seconds grants a Stack of Chaos Reshaped for 7 seconds.',
      'Whilst fighting foes for 12 seconds grants a Stack of Chaos Reshaped for 7 seconds.',
      globals,
    ),
  );
  expect(marked(result.before)).toEqual(['Being in Combat']);
  expect(marked(result.after)).toEqual(['Whilst fighting foes']);
});
it('marks only the changed words of a rewritten line; common words stay unmarked', () => {
  const result = presentDiff(
    renderedDiff('The quick brown fox jumps', 'A slow red fox sleeps', globals),
  );
  expect(marked(result.before)).toEqual(['The quick brown', 'jumps']);
  expect(marked(result.after)).toEqual(['A slow red', 'sleeps']);
  expect(result.rows).toEqual([[0, 0]]);
});
it('aligns rows: a split line keeps its first part beside the old line, the rest below', () => {
  const result = presentDiff(
    renderedDiff(
      'Head! While holding a charge.\nSame tail',
      'Head!\nWhile Chaos Reshaped is active now.\nSame tail',
      globals,
    ),
  );
  expect(result.rows).toEqual([
    [0, 0],
    [null, 1],
    [1, 2],
  ]);
});
it('pairs unlinked lines between anchors in order (a total rewrite sits beside its old line)', () => {
  expect(
    alignRows(3, 3, [
      [0, 0],
      [2, 2],
    ]),
  ).toEqual([
    [0, 0],
    [1, 1],
    [2, 2],
  ]);
  expect(alignRows(2, 1, [[1, 0]])).toEqual([
    [0, null],
    [1, 0],
  ]);
  expect(alignRows(0, 2, [])).toEqual([
    [null, 0],
    [null, 1],
  ]);
});
it('keeps unchanged lines and one-sided diffs as they were', () => {
  const result = presentDiff(renderedDiff('Same line\nOld', 'Same line\nNew', globals));
  expect(marked(result.before)).toEqual(['Old']);
  expect(marked(result.after)).toEqual(['New']);
  expect(parts(result.after)[0]).toEqual({ text: 'Same line' });
  const added = presentDiff(renderedDiff('', 'Only new', globals));
  expect(marked(added.after)).toEqual(['Only new']);
});

it('compares both production variants', async () => {
  const { compareDiffOutput } = await import('./renderedDiff');
  const { before, after } = await import('./fixtures/golden-tricorn.json');
  const globals = { variables: 'var e = 🡅', titles: '' };
  expect(compareDiffOutput(before, after, globals)).toMatchObject({
    base: false,
    enhanced: false,
  });
  expect(compareDiffOutput(after, after.replace('8 seconds', '9 seconds'), globals)).toMatchObject({
    base: false,
    enhanced: true,
  });
  expect(
    compareDiffOutput(
      after,
      after.replace(
        'var refresh = refresh the buff duration.',
        'var refresh = renew the buff duration.',
      ),
      globals,
    ),
  ).toMatchObject({ base: true, enhanced: false });
  expect(compareDiffOutput('Same\n// old', 'Same\n// new', globals)).toMatchObject({
    base: false,
    enhanced: false,
  });
});

it('detects the recorded Chaos Reshaped history text change', async () => {
  const { compareDiffOutput } = await import('./renderedDiff');
  const { before, after } = await import('./fixtures/chaos-reshaped.json');
  expect(compareDiffOutput(before, after, { variables: '', titles: '' })).toMatchObject({
    base: true,
    enhanced: true,
  });
});
