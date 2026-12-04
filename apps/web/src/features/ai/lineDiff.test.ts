import { describe, expect, it } from 'vitest';
import { lineEdits, oldLines } from './lineDiff';

/** Applies the edits right to left: the result must be the second text exactly. */
const apply = (before: string, after: string) =>
  lineEdits(before, after)
    .slice()
    .reverse()
    .reduce((text, edit) => text.slice(0, edit.from) + edit.insert + text.slice(edit.to), before);

const cases: [string, string, string][] = [
  ['empty to text', '', 'one\ntwo'],
  ['text to empty', 'one\ntwo', ''],
  ['one line changed', 'a\nb\nc', 'a\nB\nc'],
  ['line added at the end', 'a\nb', 'a\nb\nc'],
  ['last line removed', 'a\nb\nc', 'a\nb'],
  ['line added at the start', 'b\nc', 'a\nb\nc'],
  ['line removed in the middle', 'a\nb\nc', 'a\nc'],
  ['two separate runs', 'a\nb\nc\nd\ne', 'a\nB\nc\nD\ne'],
  ['every line changed', 'a\nb', 'x\ny\nz'],
  ['trailing newline added', 'a\nb', 'a\nb\n'],
  ['blank lines', 'a\n\nb', 'a\n\n\nb'],
];

describe('lineEdits', () => {
  it.each(cases)('%s: the edits turn the first text into the second', (_, before, after) => {
    expect(apply(before, after)).toBe(after);
  });

  it('is empty for equal texts', () => {
    expect(lineEdits('a\nb', 'a\nb')).toEqual([]);
  });

  it('never includes unchanged lines in an edit', () => {
    const edits = lineEdits('keep 1\nold\nkeep 2', 'keep 1\nnew\nkeep 2');
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ old: 'old\n', insert: 'new\n', lead: false, trail: true });
    expect(oldLines(edits[0]!)).toEqual(['old']);
  });

  it('starts a run at the end of a longer text at the line break before it', () => {
    const [edit] = lineEdits('a\nb', 'a\nc\nd');
    expect(edit).toMatchObject({ old: '\nb', insert: '\nc\nd', lead: true, trail: false });
    expect(oldLines(edit!)).toEqual(['b']);
  });

  it('has no old lines for a pure insertion', () => {
    const [edit] = lineEdits('', 'new');
    expect(oldLines(edit!)).toEqual([]);
  });

  it('keeps separate runs separate', () => {
    expect(lineEdits('a\nb\nc\nd\ne', 'a\nB\nc\nD\ne').map((edit) => edit.old)).toEqual([
      'b\n',
      'd\n',
    ]);
  });

  it('keeps a multi-paragraph draft as one insertion, blank lines included', () => {
    const text = 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.';
    const edits = lineEdits('', text);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ from: 0, to: 0, insert: text, old: '' });
  });

  it('keeps a rewrite that shares a blank line as one change', () => {
    expect(
      lineEdits(
        'Old paragraph.\n\nOld second paragraph.',
        'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.',
      ),
    ).toHaveLength(1);
  });

  it('does not split a rewrite at the blank line after a trailing newline', () => {
    expect(lineEdits('Old tooltip\n', 'First paragraph.\n\nSecond paragraph.')).toHaveLength(1);
  });
});
