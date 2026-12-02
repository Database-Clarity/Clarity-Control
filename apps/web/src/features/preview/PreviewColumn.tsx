import { LoadingSkeleton, useSkeletonVisible } from '../../ui/Skeleton';
import {
  memo,
  startTransition,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  parseMarkup,
  type Lang,
  type MarkupGlobals,
  type MarkupLine,
  type MarkupSpan,
} from '@clarity/core';
import {
  compareRenders,
  rewriteParts,
  type CompareLine,
  type CompareSegment,
  type Comparison,
} from './compare';
import { classNames, Lines, PreviewSpan, TooltipPreview } from './TooltipPreview';
import {
  MarkupLines,
  previewSymbol,
  renderWrappedParts,
  TitleAnchor,
  type PartBoundaries,
} from './MarkupRenderer';
import styles from './PreviewColumn.module.scss';
import previewStyles from './TooltipPreview.module.scss';
import { Segmented } from '../../ui/RightPane';
import arms from '../../ui/diff/ArmsDiff.module.scss';
import { INLINE_MAX_SHARE } from '../compendium/compendiumDiffProjection';

import type { PreviewMode } from './previewMode';

/** One enhanced version the column can show next to the base. */
export interface EnhancedView {
  hash: number;
  name: string;
  text: string;
  globals: MarkupGlobals;
  /** Derived versions are the base text read as the enhanced type: seeing one is seeing the base. */
  derived: boolean;
}

/**
 * The version picker's labels: names, except that versions sharing one (a member taken out of its
 * group keeps its name) say whether they read the base's text or their own, with the hash if that
 * is shared too.
 */
export function versionLabels(
  enhanced: readonly Pick<EnhancedView, 'hash' | 'name' | 'derived'>[],
): string[] {
  const shared = (list: readonly string[], label: string) =>
    list.indexOf(label) !== list.lastIndexOf(label);
  const names = enhanced.map(({ name }) => name);
  const labels = enhanced.map(({ name, derived }) => {
    if (!shared(names, name)) return name;
    return derived ? 'Base text' : 'Own text';
  });
  return labels.map((label, index) =>
    shared(labels, label) ? `${label} ${enhanced[index].hash}` : label,
  );
}

export interface PreviewColumnProps {
  hash: number;
  lang: Lang;
  name: string;
  /** Exotic armour: the piece carrying this perk, shown above the perk's name. */
  piece?: string;
  /** The piece's icon beside the piece row. */
  pieceIcon?: string;
  icon?: string;
  categoryLabel?: string;
  archiveIcon?: boolean;
  baseText: string;
  baseGlobals: MarkupGlobals;
  enhanced: EnhancedView[];
  /** The view in effect (`effectiveMode`); items without an enhanced version are always Base. */
  mode: PreviewMode;
  onMode(mode: PreviewMode): void;
  /** Which enhanced version is shown, when there are several. */
  variant: number | undefined;
  onVariant(hash: number): void;
  /** Effects that acknowledge the current text, after its deferred render commits. */
  acknowledgement?: ReactNode;
  /** Keep document parsing behind the urgent editor/header render during stepping. */
  stepping?: boolean;
  /** The current document committed and had an opportunity to paint. */
  onDocumentPaint?(hash: number): void;
  pendingDocument?: boolean;
  loadingContent?: boolean;
  /**
   * Scheduled changes: the Current / Upcoming switch, drawn above the preview at once (never
   * deferred with the document). The page switches what the text props render; this only shows it.
   */
  source?: ReactNode;
}

const labels: Record<PreviewMode, string> = {
  base: 'Base',
  enhanced: 'Enhanced',
  compare: 'Compare',
};

/**
 * The preview column: ONE perk header, then Base | Enhanced | Compare (the last two dimmed when the
 * item has no enhanced version), then one body. Base and Enhanced are the renders a consumer sees; Compare is
 * a working view of the two, so only Base and Enhanced ever count as "previewed".
 */
export function PreviewColumn(props: PreviewColumnProps) {
  const [settled, setSettled] = useState(props);
  const changedDocument = settled.hash !== props.hash || settled.lang !== props.lang;
  const deferDocument = props.stepping || (changedDocument && Boolean(props.onDocumentPaint));
  // The workspace gives its editor one frame before preview parsing on a new
  // entry. Standalone previews without that handoff update on navigation.
  if (changedDocument && !deferDocument) setSettled(props);
  useEffect(() => {
    if (settled === props) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      timer = setTimeout(() => startTransition(() => setSettled(props)), deferDocument ? 0 : 40);
    };
    // Paint the urgent editor and header before parsing the preview. New input
    // cancels this snapshot instead of queuing intermediate documents.
    const frame = deferDocument ? requestAnimationFrame(settle) : undefined;
    if (!deferDocument) settle();
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [props, settled, deferDocument]);
  const deferred = useDeferredValue(settled);
  // A different document/language must never display the previous one's contents.
  // Same-document typing can let the editor paint before parsing its live preview.
  const content =
    deferDocument || (deferred.hash === props.hash && deferred.lang === props.lang)
      ? deferred
      : props;
  const pendingDocument = content.hash !== props.hash || content.lang !== props.lang;
  return (
    <>
      {props.source}
      <PreviewColumnBody
        {...(pendingDocument ? props : content)}
        source={undefined}
        mode={props.mode}
        variant={props.variant}
        onMode={props.onMode}
        onVariant={props.onVariant}
        onDocumentPaint={props.onDocumentPaint}
        pendingDocument={pendingDocument}
        acknowledgement={content === props ? props.acknowledgement : undefined}
      />
    </>
  );
}

const PreviewColumnBody = memo(function PreviewColumnBody({
  hash,
  lang,
  name,
  piece,
  pieceIcon,
  icon,
  categoryLabel,
  archiveIcon,
  baseText,
  baseGlobals,
  enhanced,
  mode,
  onMode,
  variant,
  onVariant,
  pendingDocument,
  loadingContent,
  onDocumentPaint,
  acknowledgement,
}: PreviewColumnProps) {
  const [capWidth, setCapWidth] = useState(false);
  // PRODUCT: remove the previous entry on navigation, then show a skeleton
  // only if the new preview misses its second frame. Use the shared minimum.
  const pending = Boolean(loadingContent || pendingDocument);
  const skeletonShown = useSkeletonVisible(pending, hash, true);
  const showingContent = !pending && !skeletonShown;
  useEffect(() => {
    if (!showingContent || !onDocumentPaint) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => onDocumentPaint(hash), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [showingContent, hash, lang, onDocumentPaint]);
  const selected = enhanced.find((entry) => entry.hash === variant) ?? enhanced[0];
  const effective: PreviewMode = selected ? mode : 'base';
  const selectedText = selected?.text;
  const selectedGlobals = selected?.globals;
  const comparison = useMemo<Comparison | undefined>(() => {
    if (!showingContent || selectedText === undefined || !selectedGlobals || effective !== 'compare')
      return undefined;
    return compareRenders(
      parseMarkup(baseText, baseGlobals).lines,
      parseMarkup(selectedText, selectedGlobals).lines,
    );
  }, [baseText, baseGlobals, selectedText, selectedGlobals, effective, showingContent]);

  const shown = effective === 'enhanced' && selected ? selected : undefined;
  // "n changes" always; " vs Base" while the strip has room (a narrow column drops it).
  const summary =
    effective === 'compare' && comparison
      ? comparison.changes === 0
        ? { count: 'No changes', rest: ' vs Base' }
        : {
            count: `${comparison.changes} ${comparison.changes === 1 ? 'change' : 'changes'}`,
            rest: ' vs Base',
          }
      : undefined;

  // The row is always there, so stepping onto an item with no enhanced version moves nothing: the
  // views it lacks are dimmed, the chosen view is kept by the page and returns on the next item
  // that has one.
  const versions = versionLabels(enhanced);
  const bar = (
    <div className={styles.bar}>
      <VersionSwitch
        label="Preview version"
        value={effective}
        hasEnhanced={Boolean(selected)}
        onChange={onMode}
      />
      <button
        type="button"
        className={styles.widthToggle}
        aria-label="Cap preview width"
        aria-pressed={capWidth}
        title="Cap preview width"
        onClick={() => setCapWidth((capped) => !capped)}
      >
        <span aria-hidden="true">↔</span>
      </button>
      {selected && enhanced.length > 1 && (
        <select
          className={styles.versions}
          aria-label="Enhanced version"
          title={`${selected.name} · ${selected.hash}`}
          value={selected.hash}
          onChange={(event) => onVariant(Number(event.target.value))}
        >
          {versions.map((label, index) => (
            <option key={enhanced[index].hash} value={enhanced[index].hash}>
              {label}
            </option>
          ))}
        </select>
      )}
      <span className={styles.summary} aria-live="polite">
        {summary && (
          <>
            <span className={styles.changeCount}>{summary.count}</span>
            <span className={styles.vsBase}>{summary.rest}</span>
          </>
        )}
      </span>
    </div>
  );

  return (
    <section
      className={styles.column}
      aria-label={`${name} preview`}
      aria-busy={!showingContent || undefined}
      data-tooltip-hash={hash}
    >
      <TooltipPreview
        text={shown ? shown.text : baseText}
        lang={lang}
        name={name}
        identityHash={hash}
        piece={piece}
        pieceIcon={pieceIcon}
        icon={icon}
        categoryLabel={[categoryLabel, hash].filter(Boolean).join(' · ')}
        globals={shown ? shown.globals : baseGlobals}
        archiveIcon={archiveIcon}
        tooltipHash={shown ? shown.hash : hash}
        bar={bar}
        fill
        capWidth={capWidth}
        pending={!showingContent}
      >
        {!showingContent ? (
          <LoadingSkeleton
            label="Loading preview text…"
            count={12}
            text={baseText || undefined}
            visible={skeletonShown}
          />
        ) : (
          comparison && <CompareLines comparison={comparison} preview />
        )}
      </TooltipPreview>
      {showingContent && acknowledgement}
    </section>
  );
});

/**
 * Base | Enhanced | Compare: the preview's version strip, also the translate-mode English pane's
 * (one control, one look). Without an enhanced version the last two stay, dimmed.
 */
export function VersionSwitch({
  label,
  value,
  hasEnhanced,
  onChange,
}: {
  label: string;
  value: PreviewMode;
  hasEnhanced: boolean;
  onChange(mode: PreviewMode): void;
}) {
  return (
    <Segmented
      className={styles.segmented}
      label={label}
      value={value}
      onChange={onChange}
      options={modes.map((mode) =>
        !hasEnhanced && mode !== 'base'
          ? { value: mode, label: labels[mode], disabled: true, wrap: noEnhancedHint }
          : { value: mode, label: labels[mode] },
      )}
    />
  );
}

const modes = ['base', 'enhanced', 'compare'] as const;
const noEnhancedHint = (button: ReactElement) => (
  <TitleAnchor
    part={{ title: [{ linesContent: [{ text: 'This item has no enhanced version' }] }] }}
  >
    {button}
  </TitleAnchor>
);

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
