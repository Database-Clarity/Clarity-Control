import type { MarkupLine } from '@clarity/core';
import { compareRenders } from '../../preview/compare';
import type { Mark } from './draft';
import type { ReportRender } from './tooltipRender';

type Side = 'base' | 'enhanced';
type Change = Partial<Record<Side, Mark>>;

const overlap = (a: Mark, b: Mark) => a.start < b.end && b.start < a.end;
const range = (start: number, length: number) => ({ start, end: start + length });

function block(render: ReportRender, line: MarkupLine): Mark | undefined {
  if (!line.table) return render.blockOffsets.get(line);
  const rows = line.table.flatMap((row) => {
    const offsets = render.blockOffsets.get(row);
    return offsets ? [offsets] : [];
  });
  return rows.length ? { start: rows[0].start, end: rows.at(-1)!.end } : undefined;
}

/** All changed ranges retain the offsets of the two original consumer renders. */
export function compareReportMarks(base: ReportRender, enhanced: ReportRender) {
  const comparison = compareRenders(base.markup, enhanced.markup, true);
  const changes: Change[] = [];
  for (const entry of comparison.lines) {
    if (entry.kind === 'same') continue;
    if (entry.kind === 'added' || entry.kind === 'removed') {
      const side = entry.kind === 'added' ? 'enhanced' : 'base';
      const span = block(side === 'base' ? base : enhanced, entry.line);
      if (span) changes.push({ [side]: span });
      continue;
    }
    const a = entry.baseLine && block(base, entry.baseLine);
    const b = block(enhanced, entry.line);
    if (!a || !b || !entry.segments) continue;
    let x = a.start;
    let y = b.start;
    const offsets: Change[] = [];
    for (const segment of entry.segments) {
      const { baseLength, enhancedLength } = segment;
      if (segment.kind === 'change') {
        offsets.push({
          ...(baseLength && { base: range(x, baseLength) }),
          ...(enhancedLength && { enhanced: range(y, enhancedLength) }),
        });
      }
      x += baseLength;
      y += enhancedLength;
    }
    if (x === a.end && y === b.end) changes.push(...offsets);
  }
  return { comparison, changes };
}

/** A precise source mark plus each full changed section it intersects, on either arm. */
export function projectReportMark(
  changes: Change[],
  source: Side,
  mark: Mark,
  target: Side,
): Mark[] {
  const projected = [
    ...(source === target ? [mark] : []),
    ...changes.flatMap((change) => {
      const from = change[source];
      const to = change[target];
      return from && to && overlap(from, mark) ? [to] : [];
    }),
  ];
  const ranges: Mark[] = [];
  for (const range of projected.sort((a, b) => a.start - b.start)) {
    const prior = ranges.at(-1);
    if (prior && prior.end >= range.start) prior.end = Math.max(prior.end, range.end);
    else ranges.push({ ...range });
  }
  return ranges;
}
