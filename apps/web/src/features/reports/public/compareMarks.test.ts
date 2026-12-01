import { describe, expect, it } from 'vitest';
import { compareReportMarks, projectReportMark } from './compareMarks';
import { markRange, reanchorDraft, type ReportDraft } from './draft';
import { renderLines, type ReportRender } from './tooltipRender';

const render = (text: string) => {
  const { text: display, ...offsets } = renderLines(text, { variables: '', titles: '' });
  return { ...offsets, display } as ReportRender;
};

describe('report compare marks', () => {
  it('expands one changed word to the paired section and keeps unchanged marks precise', () => {
    const base = render('Grants blue damage when equipped.');
    const enhanced = render('Grants crimson damage when equipped.');
    const { changes } = compareReportMarks(base, enhanced);
    expect(projectReportMark(changes, 'base', { start: 8, end: 9 }, 'base')).toEqual([
      { start: 7, end: 12 },
    ]);
    expect(projectReportMark(changes, 'base', { start: 8, end: 9 }, 'enhanced')).toEqual([
      { start: 7, end: 15 },
    ]);
    expect(projectReportMark(changes, 'base', { start: 0, end: 3 }, 'base')).toEqual([
      { start: 0, end: 3 },
    ]);
    expect(projectReportMark(changes, 'base', { start: 0, end: 3 }, 'enhanced')).toEqual([]);
  });

  it('keeps a pure addition on the owning arm', () => {
    const base = render('Grants damage while equipped.');
    const enhanced = render('Grants massive damage while equipped.');
    const { changes } = compareReportMarks(base, enhanced);
    expect(projectReportMark(changes, 'enhanced', { start: 9, end: 10 }, 'base')).toEqual([]);
    expect(
      projectReportMark(changes, 'enhanced', { start: 9, end: 10 }, 'enhanced'),
    ).toContainEqual({ start: 7, end: 15 });
  });

  it('keeps overlapping coordinates in two renditions as two notes and restores only the matching side', () => {
    const mark = { start: 7, end: 9 };
    const a = markRange([], mark, 'en', undefined, { viewed_hash: 123, variant: 'base' }, 123);
    const b = markRange(
      a.notes,
      mark,
      'en',
      undefined,
      { viewed_hash: 124, variant: 'enhanced' },
      123,
    );
    expect(b.notes).toHaveLength(2);
    const draft: ReportDraft = {
      lang: 'en',
      notes: b.notes,
      source: '',
      links: [],
      overall: '',
      anchors: {
        [b.notes[1].id]: { ...mark, rev: 'old', exact: '10', prefix: '', suffix: '', line: 0 },
      },
    };
    expect(
      reanchorDraft(draft, 'Grants big 10% damage', 'new', 124).notes.map((note) => note.mark),
    ).toEqual([mark, { start: 11, end: 13 }]);
  });
});
