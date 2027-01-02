import {
  Fragment,
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import type { MarkupLine, MarkupSpan } from '@clarity/core';
import {
  arrowGlueLimit,
  enhancedArrowSlices,
  symbolWrapEdges,
  symbolWrapRuns,
  type WrapPart,
} from '../../../../../packages/core/src/markup/renderWrapping';
import { HOVER_REST } from '../../ui/anchorPlacement';
import {
  closeTitlePopover,
  isTitlePopoverOpen,
  isTitlePopoverTapped,
  openTitlePopover,
  tapTitlePopover,
} from './titlePopover';
import styles from './TooltipPreview.module.scss';

export function classNames(names?: (string | undefined)[]) {
  return names?.flatMap((name) => (name && styles[name] ? [styles[name]] : [])).join(' ');
}

export function linkUrl(url: string): string | undefined {
  return /^(https?:\/\/|mailto:)/i.test(url.trim()) ? url.trim() : undefined;
}

/**
 * A term with a tooltip: hover or focus opens its body as a top-layer popover (titlePopover.ts), Esc
 * closes it. Opened by a tap, it stays until the next press, on the term or elsewhere, or a scroll.
 * The body stays rendered, so opening costs one placement and no React work.
 */
export function TitleAnchor({
  part,
  id: suppliedId,
  children,
  inertLinks,
  noteParts,
  focusable = true,
}: {
  part: MarkupSpan;
  id?: string;
  children?: ReactNode;
  inertLinks?: boolean;
  /** Draws the spans of the note, for a view that decorates them. */
  noteParts?: RenderParts;
  /** False for a hint that only repeats what a screen reader already hears: no stop for Tab. */
  focusable?: boolean;
}) {
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  const box = useRef<HTMLSpanElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout>>();
  // The mouse over the anchor: its latest point, and the rest timer that opens the box there.
  const hovered = useRef<{ x: number; y: number }>();
  const resting = useRef<ReturnType<typeof setTimeout>>();
  // Escape keeps it closed until the pointer leaves, as a native title does.
  const dismissed = useRef(false);
  // What the tap under way does, from its press to its click. A control that is the term keeps its
  // own taps. (Safari says that the click after a tap came from a mouse.)
  const tap = useRef<'opens' | 'closes'>();
  // One stable function: it is also the scroll listener, since scrolling anything while the popover
  // is open would leave a fixed box behind its anchor. A finger may scroll a long box itself.
  const hide = useMemo(() => {
    const close = (event?: Event) => {
      if (box.current && event?.target === box.current && isTitlePopoverTapped(box.current)) return;
      clearTimeout(leaving.current);
      clearTimeout(resting.current);
      window.removeEventListener('scroll', close, true);
      if (box.current) closeTitlePopover(box.current);
    };
    return close;
  }, []);
  const open = (pointer?: { x: number; y: number }) => {
    clearTimeout(resting.current);
    if (!anchor.current || !box.current) return;
    // Open already (hovered, then pressed or focused): it stays where it is.
    if (isTitlePopoverOpen(box.current)) return;
    openTitlePopover(anchor.current, box.current, pointer, !pointer && tap.current === 'opens');
    window.addEventListener('scroll', hide, { capture: true, passive: true });
  };
  // The box opens once the mouse has rested HOVER_REST ms, where it is then (like a native title).
  const rest = (event: ReactPointerEvent) => {
    if (event.pointerType === 'touch' || dismissed.current) return;
    if (box.current && isTitlePopoverOpen(box.current)) return;
    hovered.current = { x: event.clientX, y: event.clientY };
    clearTimeout(resting.current);
    resting.current = setTimeout(() => open(hovered.current), HOVER_REST);
  };
  useEffect(() => {
    const element = box.current;
    return () => {
      hide();
      // The ref is empty by now when the term is removed.
      if (element) closeTitlePopover(element);
    };
  }, [hide]);
  return (
    <span
      ref={anchor}
      className={styles.titleAnchor}
      tabIndex={focusable ? 0 : undefined}
      aria-describedby={focusable ? id : undefined}
      onPointerEnter={(event) => {
        clearTimeout(leaving.current);
        // A new entry may open again (Escape on a keyboard-opened box set this with no leave).
        dismissed.current = false;
        // Back from the gap into the open box (a child) keeps it where it is.
        rest(event);
      }}
      onPointerMove={rest}
      onPointerDown={(event) => {
        tap.current = undefined;
        if (event.pointerType !== 'touch' || !box.current) return;
        const target = event.target as Element;
        if (box.current.contains(target)) {
          tapTitlePopover(box.current);
          return;
        }
        const control = target.closest('a, button:enabled');
        if (control && event.currentTarget.contains(control)) return;
        tap.current = isTitlePopoverOpen(box.current) ? 'closes' : 'opens';
      }}
      onPointerCancel={() => {
        tap.current = undefined;
      }}
      // A short grace lets the pointer cross the gap below the anchor into the box. A finger leaves
      // as it lifts, before the focus and the click of its tap: that closes nothing.
      onPointerLeave={(event) => {
        const kept = tap.current || (box.current && isTitlePopoverTapped(box.current));
        if (event.pointerType === 'touch' && kept) return;
        hovered.current = undefined;
        dismissed.current = false;
        clearTimeout(resting.current);
        clearTimeout(leaving.current);
        leaving.current = setTimeout(hide, 150);
      }}
      // Not left to the click, which a disabled button in the term does not send.
      onPointerUp={() => {
        if (tap.current === 'closes') hide();
      }}
      // Pressed before the rest ends: at the pointer; keyboard focus and taps: at the anchor.
      onFocus={() => {
        if (tap.current !== 'closes') open(hovered.current);
      }}
      onClick={() => {
        if (tap.current !== 'closes') open(hovered.current);
        tap.current = undefined;
      }}
      // A tapped box stays when the focus moves on: a link in it takes the focus, and so does the
      // comment field of a tapped mark in Feedback.
      onBlur={(event) => {
        // No click ends the tap on a disabled button.
        if (!event.currentTarget.contains(event.relatedTarget)) tap.current = undefined;
        if (!box.current || !isTitlePopoverTapped(box.current)) hide();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !box.current || !isTitlePopoverOpen(box.current)) return;
        // The term closes first; a host dialog would otherwise cancel on Escape's default action.
        event.preventDefault();
        event.stopPropagation();
        dismissed.current = true;
        hide();
      }}
    >
      {children ?? part.text}
      <span
        ref={box}
        {...{ popover: 'manual' }}
        className={styles.titleContainer}
        role="tooltip"
        id={id}
      >
        <MarkupLines
          lines={part.title ?? []}
          renderParts={inertLinks ? inertLinkParts : noteParts}
        />
      </span>
    </span>
  );
}

/** One span of rendered markup: text, icon, link or title anchor. */
function numberText(part: MarkupSpan): ReactNode {
  if ((!part.slots?.length && !part.variables?.length) || !part.text) return part.text;
  const out: ReactNode[] = [];
  let at = 0;
  const ranges = [...(part.slots ?? []), ...(part.variables ?? [])].sort((a, b) => a.from - b.from);
  for (const slot of ranges) {
    if (slot.from > at) out.push(part.text.slice(at, slot.from));
    out.push(
      <span
        key={`${'id' in slot ? slot.id : slot.name}:${slot.from}`}
        data-slot={'id' in slot ? slot.id : undefined}
        data-source-variable={'name' in slot ? slot.name : undefined}
      >
        {part.text.slice(slot.from, slot.to)}
      </span>,
    );
    at = slot.to;
  }
  if (at < part.text.length) out.push(part.text.slice(at));
  return out;
}
export function PreviewSpan({
  part,
  renderText = numberText,
  inertLinks = false,
  noteParts,
}: {
  part: MarkupSpan;
  renderText?: (part: MarkupSpan) => ReactNode;
  inertLinks?: boolean;
  noteParts?: RenderParts;
}) {
  const id = useId();
  const link = part.link ? linkUrl(part.link) : undefined;
  if (part.classNames?.includes('arrow'))
    return <span className={classNames(part.classNames)} aria-label="leads to" />;
  return (
    <span className={classNames(part.classNames)}>
      {part.title ? (
        <TitleAnchor part={part} id={id} inertLinks={inertLinks} noteParts={noteParts}>
          {renderText(part)}
        </TitleAnchor>
      ) : link && !inertLinks ? (
        <a href={link} target="_blank" rel="noreferrer">
          {renderText(part)}
        </a>
      ) : part.link && !inertLinks ? (
        <TitleAnchor
          part={{ text: part.text, title: [{ linesContent: [{ text: 'Unsafe link omitted' }] }] }}
          id={id}
        />
      ) : (
        <span>{renderText(part)}</span>
      )}
    </span>
  );
}

// A keystroke usually changes one line. Parsed lines are plain render data, so retain
// the unchanged React subtrees even when a fresh parse creates new line objects.
// Memoized props keep their immutable line objects; do not serialize those same
// objects again on every key. Weak keys also release obsolete parse results.
const lineKeys = new WeakMap<MarkupLine, string>();
function lineKey(line: MarkupLine) {
  let key = lineKeys.get(line);
  if (key === undefined) {
    key = JSON.stringify(line);
    lineKeys.set(line, key);
  }
  return key;
}
export interface PartBoundaries {
  /** Adjacent input spans across a wrap boundary, including the same span when sliced. */
  before?: MarkupSpan;
  after?: MarkupSpan;
  inSymbolJoin?: boolean;
}
export type RenderParts = (
  parts: MarkupSpan[],
  inSymbolRun?: boolean,
  boundaries?: PartBoundaries,
) => ReactNode;
type MarkupRow = NonNullable<MarkupLine['table']>[number];
type SlicePart = (source: MarkupSpan, slice: MarkupSpan, start: number) => MarkupSpan;
type MarkupAttributes = (
  block: MarkupLine | MarkupRow,
) => HTMLAttributes<HTMLDivElement | HTMLTableRowElement> | undefined;
/** A comparison draws the enhanced value beside a base one itself, in one piece with its arrow. */
const drawnWhole = (part: MarkupSpan & { enhanced?: string }) => !!part.enhanced;
export function previewSymbol(part: MarkupSpan): WrapPart['symbol'] {
  if (drawnWhole(part)) return undefined;
  if (part.classNames?.includes('arrow')) return 'arrow';
  if (
    (!part.text && !part.title && part.classNames?.length) ||
    part.classNames?.includes('enhancedArrow')
  )
    return 'icon';
}
function textPart(part: MarkupSpan, from: number, to = part.text!.length): MarkupSpan {
  return {
    ...part,
    text: part.text!.slice(from, to),
    ...(part.slots && {
      slots: part.slots
        .filter((slot) => slot.to > from && slot.from < to)
        .map((slot) => ({
          id: slot.id,
          from: Math.max(slot.from, from) - from,
          to: Math.min(slot.to, to) - from,
        })),
    }),
    ...(part.variables && {
      variables: part.variables
        .filter((variable) => variable.to > from && variable.from < to)
        .map((variable) => ({
          name: variable.name,
          from: Math.max(variable.from, from) - from,
          to: Math.min(variable.to, to) - from,
        })),
    }),
  };
}
const normalParts: RenderParts = (parts) =>
  parts.map((part, index) => <PreviewSpan key={index} part={part} />);
const inertLinkParts: RenderParts = (parts) =>
  parts.map((part, index) => <PreviewSpan key={index} part={part} inertLinks />);

/**
 * Symbols at the start of a join that ends in a note or link. Safari breaks the line between the
 * two even where no break is allowed; an invisible word joiner (U+2060) beside the symbols' box
 * stops it. It is display only: hidden from screen readers, and never selected or copied.
 */
const HeldSymbols = ({ children }: { children: ReactNode }) => (
  <span className={styles.held}>
    <span>{children}</span>
    <span aria-hidden="true">{'\u2060'}</span>
  </span>
);

const hasInlineEnhancedArrow = (part: MarkupSpan) =>
  !part.title &&
  !part.link &&
  !part.classNames?.includes('enhancedArrow') &&
  part.text?.includes('🡅');
/** The part with each arrow in its text as a span of its own. */
export const splitArrows = (part: MarkupSpan, slicePart?: SlicePart): MarkupSpan[] =>
  hasInlineEnhancedArrow(part)
    ? enhancedArrowSlices(part.text!).map(({ from, to, arrow }) => {
        const slice = textPart(part, from, to);
        if (arrow) slice.classNames = ['enhancedArrow'];
        return slicePart ? slicePart(part, slice, from) : slice;
      })
    : [part];

export function renderWrappedParts(
  parts: MarkupSpan[],
  draw: RenderParts = normalParts,
  slicePart?: SlicePart,
) {
  if (parts.some(hasInlineEnhancedArrow))
    parts = parts.flatMap((part) => (drawnWhole(part) ? [part] : splitArrows(part, slicePart)));
  if (!parts.some(previewSymbol)) return draw(parts);
  const layout = parts.map((part) => ({
    text: part.text,
    symbol: previewSymbol(part),
    atomic: Boolean(part.title || part.link),
    ranges:
      part.slots?.length || part.variables?.length
        ? [...(part.slots ?? []), ...(part.variables ?? [])]
        : undefined,
  }));
  const runs = symbolWrapRuns(layout, arrowGlueLimit);
  if (!runs.some((run) => run.glued)) return draw(parts);
  const content = (
    slices: (typeof runs)[number]['slices'],
    inSymbolRun?: boolean,
    inSymbolJoin?: boolean,
  ) => {
    const first = slices[0];
    const last = slices[slices.length - 1];
    const lastLength = parts[last.index].text?.length ?? 0;
    return draw(
      slices.map(({ index, from, to }) => {
        const part = parts[index];
        if (from === 0 && to === (part.text?.length ?? 0)) return part;
        const slice = textPart(part, from, to);
        return slicePart ? slicePart(part, slice, from) : slice;
      }),
      inSymbolRun,
      {
        before: parts[first.from > 0 ? first.index : first.index - 1],
        after: parts[last.to < lastLength ? last.index : last.index + 1],
        inSymbolJoin,
      },
    );
  };
  const join = (slices: (typeof runs)[number]['slices']) => {
    const symbols = layout[slices[slices.length - 1].index].atomic
      ? slices.findIndex(({ index }) => !layout[index].symbol)
      : 0;
    if (!symbols) return content(slices, true, true);
    return (
      <>
        <HeldSymbols>{content(slices.slice(0, symbols), true, true)}</HeldSymbols>
        {content(slices.slice(symbols), true, true)}
      </>
    );
  };
  return runs.map(({ glued, slices }, index) =>
    glued ? (
      <span
        key={index}
        className={
          slices.some((slice) => layout[slice.index].atomic)
            ? `${styles.iconGlue} ${styles.glueWraps}`
            : styles.iconGlue
        }
      >
        {symbolWrapEdges(layout, slices).map((edge, key) =>
          edge.glued ? (
            <span
              key={key}
              className={
                edge.slices.some((slice) => slice.space)
                  ? `${styles.iconJoin} ${styles.spacedJoin}`
                  : styles.iconJoin
              }
            >
              {join(edge.slices)}
            </span>
          ) : (
            <Fragment key={key}>{content(edge.slices, true)}</Fragment>
          ),
        )}
      </span>
    ) : (
      <Fragment key={index}>{content(slices)}</Fragment>
    ),
  );
}
const PreviewLine = memo(
  function PreviewLine({
    line,
    renderParts = normalParts,
    extraClass,
    attributes,
    slicePart,
  }: {
    line: MarkupLine;
    renderParts?: RenderParts;
    extraClass?: string;
    attributes?: MarkupAttributes;
    slicePart?: SlicePart;
  }) {
    // Without a decoration the preview's DOM stays exactly as before.
    const className = extraClass
      ? [classNames(line.classNames), extraClass].filter(Boolean).join(' ')
      : classNames(line.classNames);
    return line.table ? (
      <table className={className}>
        <tbody>
          {line.table.map((row, rowIndex) => (
            <tr key={rowIndex} {...blockProps(row)}>
              {row.rowContent?.map((cell, cellIndex) => (
                <td
                  key={cellIndex}
                  colSpan={cell.colSpan}
                  rowSpan={cell.rowSpan}
                  className={classNames(cell.classNames)}
                >
                  {renderWrappedParts(cell.cellContent, renderParts, slicePart)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    ) : (
      <div {...blockProps(line, className)}>
        {renderWrappedParts(line.linesContent ?? [], renderParts, slicePart)}
      </div>
    );

    function blockProps(block: MarkupLine | MarkupRow, names = classNames(block.classNames)) {
      const props = attributes?.(block);
      return props?.className
        ? { ...props, className: names ? `${names} ${props.className}` : props.className }
        : { ...props, className: names };
    }
  },
  (previous, next) =>
    previous.renderParts === next.renderParts &&
    previous.extraClass === next.extraClass &&
    previous.attributes === next.attributes &&
    previous.slicePart === next.slicePart &&
    (previous.line === next.line || lineKey(previous.line) === lineKey(next.line)),
);

export function Lines({ lines }: { lines: MarkupLine[] }) {
  return <MarkupLines lines={lines} />;
}

/** One markup tree renderer; comparison views may decorate spans and positions. */
export function MarkupLines({
  lines,
  renderParts,
  beforeLine,
  afterLines,
  lineClass,
  attributes,
  slicePart,
}: {
  lines: MarkupLine[];
  renderParts?: RenderParts;
  beforeLine?: (index: number) => ReactNode;
  afterLines?: ReactNode;
  lineClass?: (line: MarkupLine) => string | undefined;
  /** Reading surfaces can attach controls to display lines, including individual table rows. */
  attributes?: MarkupAttributes;
  /** Preserve a caller's annotation position when a symbol wrap splits a span. */
  slicePart?: SlicePart;
}) {
  return (
    <>
      {lines.map((line, index) => (
        <Fragment key={index}>
          {beforeLine?.(index)}
          <PreviewLine
            line={line}
            renderParts={renderParts}
            extraClass={lineClass?.(line)}
            attributes={attributes}
            slicePart={slicePart}
          />
        </Fragment>
      ))}
      {afterLines}
    </>
  );
}
