import { describe, expect, it } from 'vitest';
import { compareReportMarks, projectReportMark } from './compareMarks';
import { markRange, reanchorDraft, type ReportDraft } from './draft';
import { renderLines, type ReportRender } from './tooltipRender';

const render = (text: string, type = 'Weapon Trait') => {
  const { text: display, ...offsets } = renderLines(text, {
    variables: 'var e = 🡅',
    titles: '',
    type,
  });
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

  it('counts hidden Enhance symbols without projecting unchanged words', () => {
    const text =
      'The cone size is decreased by #e${20+#delta}%.\n\nvar delta = 0\n\nenhanced (\nvar delta = 5\n)';
    const base = render(text);
    const enhanced = render(text, 'Weapon Trait Enhanced');
    expect(enhanced.display).toContain('🡅');
    const { changes } = compareReportMarks(base, enhanced);
    const start = base.display.indexOf('decreased');
    const mark = { start, end: start + 'decreased'.length };
    expect(projectReportMark(changes, 'base', mark, 'base')).toEqual([mark]);
    expect(projectReportMark(changes, 'base', mark, 'enhanced')).toEqual([]);

    const value = base.display.indexOf('20%');
    const projected = projectReportMark(
      changes,
      'base',
      { start: value, end: value + 1 },
      'enhanced',
    );
    expect(projected.map(({ start, end }) => enhanced.display.slice(start, end).trim())).toEqual([
      '🡅25%.',
    ]);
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
