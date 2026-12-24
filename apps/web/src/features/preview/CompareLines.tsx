import { memo, type ReactNode } from 'react';
import type { MarkupLine, MarkupSpan } from '@clarity/core';
import { rewriteParts, type CompareLine, type CompareSegment, type Comparison } from './compare';
import {
  classNames,
  Lines,
  MarkupLines,
  PreviewSpan,
  previewSymbol,
  renderWrappedParts,
  type PartBoundaries,
} from './MarkupRenderer';
import styles from './PreviewColumn.module.scss';
import previewStyles from './TooltipPreview.module.scss';
import arms from '../../ui/diff/ArmsDiff.module.scss';
import { INLINE_MAX_SHARE } from '../compendium/compendiumDiffProjection';

/** The Compare rows of a comparison (compare.ts), as the preview column draws them. */
export function CompareLines({
  comparison,
  preview = false,
  decorate,
}: {
  comparison: Comparison;
  preview?: boolean;
  decorate?: CompareDecoration;
}) {
  const rows: ReactNode[] = [];
  const { lines } = comparison;
  for (let index = 0; index < lines.length; index++) {
    const entry = lines[index];
    if (preview && entry.kind === 'removed') {
      // Unrelated lines have no word-level pairing. Keep a consecutive replacement together.
      let next = index;
      while (lines[next]?.kind === 'removed') next++;
      let end = next;
      while (lines[end]?.kind === 'added') end++;
      if (end > next) {
        rows.push(
          <ComparePair
            key={index}
            decorate={decorate}
            before={lines.slice(index, next).map(({ line }) => line)}
            after={lines.slice(next, end).map(({ line }) => line)}
          />,
        );
        index = end - 1;
        continue;
      }
      for (; index < next; index++) {
        rows.push(<CompareRow key={index} entry={lines[index]} preview decorate={decorate} />);
      }
      index--;
      continue;
    }
    rows.push(<CompareRow key={index} entry={entry} preview={preview} decorate={decorate} />);
  }
  return (
    <div
      className={preview ? `${styles.compare} ${arms.comparison}` : styles.compare}
      data-compare=""
    >
      {rows}
    </div>
  );
}

const hasInk = (part: MarkupSpan) => part.text === undefined || Boolean(part.text.trim());

function isRewrite(segments: CompareSegment[]) {
  const ink = (parts: MarkupSpan[]) =>
    parts.reduce((sum, part) => sum + (part.text?.replace(/\s+/gu, '').length ?? 1), 0);
  let same = 0;
  let changed = 0;
  for (const segment of segments) {
    if (segment.kind === 'same') same += ink(segment.spans);
    else
      changed +=
        ink(segment.was) +
        ink(segment.now.filter((span) => !span.classNames?.includes('enhancedArrow')));
  }
  return changed > (2 * same + changed) * INLINE_MAX_SHARE;
}

export type CompareOrigin = {
  side: 'base' | 'enhanced';
  line?: MarkupLine;
  part?: MarkupSpan;
  offset: number;
  length?: number;
};

export type CompareDecoration = (part: MarkupSpan, origins: readonly CompareOrigin[]) => ReactNode;

function ComparePair({
  before,
  after,
  decorate,
}: {
  before: MarkupLine[];
  after: MarkupLine[];
  decorate?: CompareDecoration;
}) {
  const sides = rewriteParts(before, after);
  const draw = (lines: MarkupLine[], side: 'base' | 'enhanced', column: 0 | 1) =>
    lines.map((line, index) =>
      line.table ? (
        <ComparePlain key={index} line={line} origins={[{ side, offset: 0 }]} decorate={decorate} />
      ) : (
        <div
          key={index}
          className={classNames(line.classNames)}
          data-compare-line={decorate ? '' : undefined}
        >
          {drawRewrite(sides[column][index], line, side, decorate)}
        </div>
      ),
    );
  return (
    <div className={arms.pair} data-kind="rewrite">
      <div className={arms.compareArm} role="group" aria-label="Base" title="Base">
        {draw(before, 'base', 0)}
      </div>
      <div
        className={`${arms.compareArm} ${arms.enhancedSide}`}
        role="group"
        aria-label="Enhanced"
        title="Enhanced"
      >
        {draw(after, 'enhanced', 1)}
      </div>
    </div>
  );
}

function drawRewrite(
  tokens: { span: MarkupSpan; changed: boolean }[],
  line: MarkupLine,
  side: CompareOrigin['side'],
  decorate?: CompareDecoration,
) {
  let offset = 0;
  const parts = tokens.map<ComparisonSpan>(({ span, changed }) => {
    const start = offset;
    offset += span.text?.length ?? 0;
    return {
      ...span,
      ...(changed && hasInk(span) && { compareSide: side }),
      ...(decorate && { compareOrigins: [{ side, line, offset: start }] }),
    };
  });
  return drawCompareParts(parts, decorate);
}

interface ComparisonSpan extends MarkupSpan {
  compareClass?: string;
  compareSide?: 'base' | 'enhanced';
  compareOrigins?: CompareOrigin[];
}

function shiftedOrigins(origins: readonly CompareOrigin[], from: number) {
  return origins.map((origin) => ({
    ...origin,
    offset: origin.offset + from,
    ...(origin.length !== undefined && { length: Math.max(0, origin.length - from) }),
  }));
}

function drawCompareParts(parts: MarkupSpan[], decorate?: CompareDecoration) {
  return renderWrappedParts(
    parts,
    (parts, inSymbolRun, boundaries) => compareParts(parts, inSymbolRun, boundaries, decorate),
    decorate &&
      ((source: ComparisonSpan, slice, from) => ({
        ...slice,
        compareOrigins: shiftedOrigins(source.compareOrigins ?? [], from),
      })),
  );
}

function ComparePlain({
  line,
  origins,
  decorate,
}: {
  line: MarkupLine;
  origins: CompareOrigin[];
  decorate?: CompareDecoration;
}) {
  if (!decorate) return <Lines lines={[line]} />;
  const partsOf = (entry: MarkupLine) =>
    entry.linesContent ??
    entry.table?.flatMap((row) => row.rowContent?.flatMap((cell) => cell.cellContent) ?? []) ??
    [];
  const indices = new Map(partsOf(line).map((part, index) => [part, index]));
  const sources = origins.map((origin) => origin.line && partsOf(origin.line));
  const slices = new WeakMap<MarkupSpan, { part: MarkupSpan; from: number }>();
  const draw = (parts: MarkupSpan[]) =>
    parts.map((part, index) => {
      const slice = slices.get(part);
      const original = slice?.part ?? part;
      const at = indices.get(original);
      return (
        <PreviewSpan
          key={index}
          part={part}
          inertLinks
          renderText={() =>
            decorate(
              part,
              shiftedOrigins(
                origins.map((origin, side) => ({
                  side: origin.side,
                  part: at === undefined ? original : (sources[side]?.[at] ?? original),
                  offset: 0,
                })),
                slice?.from ?? 0,
              ),
            )
          }
        />
      );
    });
  const slice = (part: MarkupSpan, slice: MarkupSpan, from: number) => {
    const prior = slices.get(part);
    slices.set(slice, { part: prior?.part ?? part, from: (prior?.from ?? 0) + from });
    return slice;
  };
  return line.table ? (
    <MarkupLines lines={[line]} renderParts={draw} slicePart={slice} />
  ) : (
    renderWrappedParts(line.linesContent ?? [], draw, slice)
  );
}

function compareParts(
  parts: MarkupSpan[],
  inSymbolRun?: boolean,
  boundaries?: PartBoundaries,
  decorate?: CompareDecoration,
) {
  const span = (part: ComparisonSpan, key?: number) => (
    <PreviewSpan
      key={key}
      part={part}
      inertLinks={Boolean(decorate)}
      renderText={decorate && (() => decorate(part, part.compareOrigins ?? []))}
    />
  );
  const groups: ComparisonSpan[][] = [];
  for (const part of parts as ComparisonSpan[]) {
    const previous = groups.at(-1);
    if (
      (part.compareSide === 'enhanced' || (inSymbolRun && part.compareSide === 'base')) &&
      previous?.[0].compareSide === part.compareSide
    )
      previous.push(part);
    else groups.push([part]);
  }
  return groups.map((group, index) => {
    const [part] = group;
    if (part.compareSide === 'base')
      return (
        <del key={index} className={arms.base} title="Base only">
          {group.map(span)}
        </del>
      );
    if (part.compareSide === 'enhanced') {
      const continuesBefore =
        index === 0 &&
        (boundaries?.before as ComparisonSpan | undefined)?.compareSide === 'enhanced';
      const continuesAfter =
        index === groups.length - 1 &&
        (boundaries?.after as ComparisonSpan | undefined)?.compareSide === 'enhanced';
      const containsSymbol = group.some(previewSymbol);
      const mark = (
        <ins
          key={index}
          className={arms.enhanced}
          title="Enhanced only"
          data-continues-before={continuesBefore || undefined}
          data-continues-after={continuesAfter || undefined}
          data-contains-symbol={containsSymbol || undefined}
        >
          {group.map(span)}
        </ins>
      );
      // Let the wrapper take the flex alignment so the stripe stays on an inline text box.
      return boundaries?.inSymbolJoin ? <span key={index}>{mark}</span> : mark;
    }
    return part.compareClass ? (
      <span key={index} className={part.compareClass}>
        <PreviewSpan part={part} />
      </span>
    ) : (
      span(part, index)
    );
  });
}

const CompareRow = memo(
  function CompareRow({
    entry,
    preview,
    decorate,
  }: {
    entry: CompareLine;
    preview: boolean;
    decorate?: CompareDecoration;
  }) {
    const baseLine = entry.baseLine;
    const enhancedLine = entry.kind === 'changed' ? entry.line : entry.enhancedLine;
    const plainOrigins: CompareOrigin[] =
      entry.kind === 'removed'
        ? [{ side: 'base', offset: 0 }]
        : entry.kind === 'same' && baseLine && enhancedLine
          ? [
              { side: 'base', line: baseLine, offset: 0 },
              { side: 'enhanced', line: enhancedLine, offset: 0 },
            ]
          : [{ side: 'enhanced', offset: 0 }];
    if (preview && entry.baseLine && entry.segments && isRewrite(entry.segments)) {
      return <ComparePair before={[entry.baseLine]} after={[entry.line]} decorate={decorate} />;
    }
    // Tables are retired from the markup row but still render in older text.
    if (entry.line.table && (!preview || entry.kind === 'same'))
      return <ComparePlain line={entry.line} origins={plainOrigins} decorate={decorate} />;
    if (entry.kind === 'changed' && entry.segments) {
      let baseOffset = 0;
      let enhancedOffset = 0;
      const parts = entry.segments.flatMap<ComparisonSpan>((segment) => {
        let x = baseOffset;
        let y = enhancedOffset;
        baseOffset += segment.baseLength;
        enhancedOffset += segment.enhancedLength;
        if (segment.kind === 'same') {
          if (!decorate) return segment.spans;
          return segment.spans.map((part, index) => {
            const [baseLength, enhancedLength] = segment.lengths?.[index] ?? [0, 0];
            const compareOrigins: CompareOrigin[] = [
              { side: 'base', line: baseLine, offset: x, length: baseLength },
              { side: 'enhanced', line: enhancedLine, offset: y, length: enhancedLength },
            ];
            x += baseLength;
            y += enhancedLength;
            return { ...part, compareOrigins };
          });
        }
        const separate = segment.was.some(hasInk) && segment.now.some(hasInk);
        return [
          ...segment.was.map((part, index) => {
            const offset = x;
            x += part.text?.length ?? 0;
            return {
              ...part,
              text: separate && index === segment.was.length - 1 ? part.text?.trimEnd() : part.text,
              ...(decorate && {
                compareOrigins: [{ side: 'base' as const, line: baseLine, offset }],
              }),
              ...(preview
                ? hasInk(part) && { compareSide: 'base' }
                : { compareClass: previewStyles.was }),
            };
          }),
          ...(separate ? [{ text: ' ' }] : []),
          ...segment.now.map((part) => {
            const offset = y;
            y += part.text?.length ?? 0;
            return {
              ...part,
              ...(decorate && {
                compareOrigins: [{ side: 'enhanced' as const, line: enhancedLine, offset }],
              }),
              ...(preview
                ? hasInk(part) && { compareSide: 'enhanced' }
                : { compareClass: previewStyles.now }),
            };
          }),
        ];
      });
      return (
        <div className={classNames(entry.line.classNames)} data-kind="changed">
          {drawCompareParts(parts, decorate)}
        </div>
      );
    }
    if (preview && (entry.kind === 'removed' || (entry.kind === 'added' && entry.line.table))) {
      const removed = entry.kind === 'removed';
      const label = removed ? 'Base only' : 'Enhanced only';
      return (
        <div
          className={`${entry.line.table ? arms.compareArm : ''} ${removed ? arms.base : arms.enhancedSide}`.trim()}
          data-kind={entry.kind}
          role="group"
          aria-label={label}
          title={label}
        >
          <ComparePlain line={entry.line} origins={plainOrigins} decorate={decorate} />
        </div>
      );
    }
    const className = [
      classNames(entry.line.classNames),
      entry.kind === 'added' ? previewStyles.added : '',
      entry.kind === 'removed' ? previewStyles.removed : '',
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <div
        className={className || undefined}
        data-kind={entry.kind}
        title={preview && entry.kind === 'added' ? 'Enhanced only' : undefined}
      >
        {decorate ? (
          <ComparePlain line={entry.line} origins={plainOrigins} decorate={decorate} />
        ) : (
          renderWrappedParts(entry.line.linesContent ?? [])
        )}
      </div>
    );
  },
  (previous, next) =>
    previous.preview === next.preview &&
    previous.decorate === next.decorate &&
    (previous.entry === next.entry ||
      JSON.stringify(previous.entry) === JSON.stringify(next.entry)),
);
