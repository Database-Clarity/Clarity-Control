import { memo, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import type { MarkupSpan } from '../../../../../../packages/core/src/markup/types';
import { MarkupLines, PreviewSpan } from '../../preview/MarkupRenderer';
import preview from '../../preview/TooltipPreview.module.scss';
import type { PublicAnchor } from '../../../services/reports';
import {
  categoryLabels,
  isWholeLine,
  type DraftNote,
  type Mark,
  type ReportCategory,
} from './draft';
import type { RenderLine, ReportRender } from './tooltipRender';
import styles from './ReportPage.module.scss';

export type LineKey = 'mark' | 'next' | 'prev';

export interface VisibleReportMark {
  note: DraftNote & { mark: Mark };
  n: number;
  sourceLabel?: string;
}

interface Props {
  render: ReportRender;
  notes?: DraftNote[];
  projected?: VisibleReportMark[];
  modified?: { ranges: Mark[]; side: 'base' | 'enhanced' };
  /** Open reports from other players whose revision matches this text. */
  existing?: PublicAnchor[];
  onMarked?(id: string): void;
  onTap?(line: RenderLine, at: number): void;
  onSelect?(range: Mark, extend: boolean): void;
  onLineKey?(line: RenderLine, key: LineKey): void;
}

/** The age of an open report as a short phrase ("3 d", "5 h"). */
function age(seconds: number): string {
  const elapsed = Math.max(0, Date.now() / 1000 - seconds);
  if (elapsed < 3600) return `${Math.max(1, Math.round(elapsed / 60))} min`;
  if (elapsed < 86400) return `${Math.round(elapsed / 3600)} h`;
  return `${Math.round(elapsed / 86400)} d`;
}

export function publicAnchorTitle(anchor: PublicAnchor) {
  const category = categoryLabels[anchor.category as ReportCategory] ?? anchor.category;
  return `Open report: ${category}, ${age(anchor.age)} old`;
}

/** The display offset a DOM point stands for, or undefined outside the text. */
function offsetOf(node: Node, offset: number): number | undefined {
  const parent = node instanceof Element ? node : node.parentElement;
  if (!parent || parent.closest('[role="tooltip"]')) return;
  const pieces = (from: Element) => [...from.querySelectorAll<HTMLElement>('[data-o]')];
  if (node.nodeType === Node.TEXT_NODE) {
    const piece = parent.closest<HTMLElement>('[data-o]');
    if (piece) return Number(piece.dataset.o) + offset;
  } else {
    const child = parent.childNodes[offset];
    if (child) {
      const first =
        child instanceof HTMLElement && child.dataset.o !== undefined
          ? child
          : child instanceof Element
            ? pieces(child)[0]
            : undefined;
      if (first) return Number(first.dataset.o);
    }
    const before = [...parent.childNodes].slice(0, offset).reverse();
    for (const previous of before) {
      const last = previous instanceof Element ? pieces(previous).at(-1) : undefined;
      if (last) return Number(last.dataset.o) + (last.textContent?.length ?? 0);
    }
  }
  const line = parent.closest<HTMLElement>('[data-line]');
  if (!line) return;
  // In a symbol, or in the word joiner beside it, which are not in the text: where the next text
  // starts, or the start of the line when none follows.
  const point = document.createRange();
  point.setStart(node, offset);
  const next = pieces(line).find(
    (piece) => !piece.closest('[role="tooltip"]') && point.comparePoint(piece, 0) >= 0,
  );
  return Number(next ? next.dataset.o : line.dataset.start);
}

function caretAt(x: number, y: number): { node: Node; offset: number } | undefined {
  const doc = document as Document & {
    caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?(x: number, y: number): Range | null;
  };
  const position = doc.caretPositionFromPoint?.(x, y);
  if (position) return { node: position.offsetNode, offset: position.offset };
  const range = doc.caretRangeFromPoint?.(x, y);
  return range ? { node: range.startContainer, offset: range.startOffset } : undefined;
}

/**
 * The tooltip in the preview's own styles, with every annotatable display
 * line focusable. Marks are `<mark>` + `text-decoration`, numbers are absolutely placed badges, so
 * marking never changes a line box. Pointer: click or tap a line to mark it, tap a word in a
 * marked line to narrow, drag (or extend the native selection) to mark any text. Keyboard: Tab or
 * ↑↓ between lines, Enter marks, Shift+←/→ narrows to a word.
 */
export const AnnotatedTooltip = memo(function AnnotatedTooltip({
  render,
  notes = [],
  projected,
  modified,
  existing = [],
  onTap,
  onMarked,
  onSelect,
  onLineKey,
}: Props) {
  const box = useRef<HTMLDivElement>(null);
  const annotating = Boolean(onSelect);
  const handlers = useRef({ onSelect, onTap });
  handlers.current = { onSelect, onTap };
  /** The last pointer kind; a mouse drag is applied on release, touch handles as they settle. */
  const pointer = useRef<string>('mouse');
  /** The click that ends a drag selection is not also a tap. */
  const dragged = useRef(false);

  const selected = (): Mark | undefined => {
    const selection = getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount || !box.current) return;
    const range = selection.getRangeAt(0);
    if (!box.current.contains(range.commonAncestorContainer)) return;
    const start = offsetOf(range.startContainer, range.startOffset);
    const end = offsetOf(range.endContainer, range.endOffset);
    return start !== undefined && end !== undefined && end > start ? { start, end } : undefined;
  };

  // Touch selection handles: follow the native selection while it settles.
  useEffect(() => {
    if (!annotating) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const follow = () => {
      clearTimeout(timer);
      if (pointer.current === 'mouse') return;
      timer = setTimeout(() => {
        const range = selected();
        if (range) handlers.current.onSelect?.(range, true);
      }, 350);
    };
    document.addEventListener('selectionchange', follow);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', follow);
    };
  }, [annotating]);

  const pointerUp = (event: React.PointerEvent) => {
    pointer.current = event.pointerType;
    if (event.pointerType !== 'mouse') return;
    const range = selected();
    if (!range) return;
    dragged.current = true;
    handlers.current.onSelect?.(range, false);
    getSelection()?.removeAllRanges();
  };

  const click = (event: React.MouseEvent) => {
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    if (getSelection()?.isCollapsed === false) return;
    const element = event.target as Element;
    if (element.closest(`.${preview.titleAnchor}`)) return;
    const line = element.closest<HTMLElement>('[data-line]');
    if (!line) return;
    const target = render.lines[Number(line.dataset.line)];
    const caret = caretAt(event.clientX, event.clientY);
    const at = caret ? offsetOf(caret.node, caret.offset) : undefined;
    handlers.current.onTap?.(
      target,
      at !== undefined && at >= target.start && at <= target.end ? at : target.start,
    );
  };

  const key = (event: KeyboardEvent<HTMLElement>, line: RenderLine) => {
    if (event.currentTarget !== event.target) return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>('[data-line]') ?? [])];
    const index = all.indexOf(event.currentTarget);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      all[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onLineKey?.(line, 'mark');
    } else if (event.shiftKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      event.preventDefault();
      onLineKey?.(line, event.key === 'ArrowRight' ? 'next' : 'prev');
    }
  };

  const marks: VisibleReportMark[] =
    projected ??
    notes.flatMap((note, index) =>
      note.mark ? [{ note: { ...note, mark: note.mark }, n: index + 1 }] : [],
    );
  const current = existing.filter(
    (anchor) =>
      anchor.rev === render.rev &&
      anchor.start !== null &&
      anchor.end !== null &&
      anchor.end > anchor.start,
  );

  const badgeAt = new Map<string, number>();
  if (marks.length) {
    const arrows = new Map<number, number>();
    for (const [part, start] of render.partOffsets)
      if (part.classNames?.includes('enhancedArrow')) arrows.set(start, start + part.text!.length);
    for (const { note } of marks) {
      let at = note.mark.start;
      // Prefer visible text when a projected section starts with a zero-width arrow glyph.
      const afterArrow = arrows.get(at);
      if (afterArrow !== undefined && afterArrow < note.mark.end) at = afterArrow;
      // Block separators have display offsets but no text span to hold a badge.
      while (at < note.mark.end && /[\n\t]/.test(render.display[at])) at++;
      if (at < note.mark.end && at < (badgeAt.get(note.id) ?? Infinity)) badgeAt.set(note.id, at);
    }
  }
  const slices = new WeakMap<MarkupSpan, number>();
  const startOf = (part: MarkupSpan) => slices.get(part) ?? render.partOffsets.get(part);
  const piecesOf = (part: MarkupSpan) => {
    const start = startOf(part);
    if (start === undefined || !part.text) return part.text;
    const end = start + part.text.length;
    const cuts = new Set([start, end]);
    for (const range of modified?.ranges ?? []) cuts.add(range.start).add(range.end);
    for (const { note } of marks) cuts.add(note.mark!.start).add(note.mark!.end);
    for (const anchor of current) cuts.add(anchor.start!).add(anchor.end!);
    const points = [...cuts].filter((c) => c >= start && c <= end).sort((a, b) => a - b);
    const out: ReactNode[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const [from, to] = [points[i], points[i + 1]];
      const text = part.text.slice(from - start, to - start);
      const covering = marks.filter(({ note }) => note.mark.start <= from && note.mark.end >= to);
      const mark = covering[0];
      const badges = covering.filter(({ note }) => badgeAt.get(note.id) === from);
      const open = current.filter((anchor) => anchor.start! <= from && anchor.end! >= to);
      const title = open.length ? open.map(publicAnchorTitle).join('\n') : undefined;
      const changed = modified?.ranges.some((range) => range.start <= from && range.end >= to);
      const classes = [
        open.length ? styles.existing : '',
        changed && (modified?.side === 'base' ? preview.was : preview.now),
      ]
        .filter(Boolean)
        .join(' ');
      let node: ReactNode = (
        <span data-o={from} className={classes || undefined} title={title}>
          {text}
        </span>
      );
      if (mark) {
        node = (
          <mark
            className={styles.mark}
            data-note={mark.note.id}
            aria-describedby={annotating ? `note-${mark.note.id}` : undefined}
          >
            {badges.length > 0 && (
              <span className={styles.badgeAnchor} aria-hidden={onMarked ? undefined : true}>
                <span
                  className={styles.badge}
                  data-labeled={
                    (onMarked && badges.some(({ sourceLabel }) => sourceLabel)) || undefined
                  }
                >
                  {badges.map(({ note, n, sourceLabel }) =>
                    onMarked ? (
                      <button
                        key={note.id}
                        type="button"
                        data-note={note.id}
                        aria-label={`Open report for note ${n}${sourceLabel ? ` ${sourceLabel}` : ''}`}
                      >
                        {sourceLabel ? `${n} ${sourceLabel}` : n}
                      </button>
                    ) : (
                      <span key={note.id} data-note={note.id}>
                        {n}
                      </span>
                    ),
                  )}
                </span>
              </span>
            )}
            {node}
          </mark>
        );
      }
      out.push(<span key={from}>{node}</span>);
    }
    return out;
  };

  return (
    <div
      className={`${preview.preview} ${styles.tooltip} ${modified ? preview.armsCompare : ''}`}
      lang={render.lang}
    >
      <div
        ref={box}
        className={`${preview.description} ${annotating ? styles.annotatable : ''}`}
        onPointerDown={
          annotating
            ? (event) => {
                pointer.current = event.pointerType;
                dragged.current = false;
              }
            : undefined
        }
        onPointerUp={annotating ? pointerUp : undefined}
        onClick={
          annotating
            ? click
            : onMarked &&
              ((event) => {
                const id = (event.target as Element).closest<HTMLElement>('[data-note]')?.dataset
                  .note;
                if (id) onMarked(id);
              })
        }
      >
        <MarkupLines
          lines={render.markup}
          renderParts={(parts) =>
            parts.map((part, index) => (
              <PreviewSpan key={index} part={part} renderText={piecesOf} inertLinks />
            ))
          }
          slicePart={(source, slice, from) => {
            const start = startOf(source);
            if (start !== undefined) slices.set(slice, start + from);
            return slice;
          }}
          attributes={(block) => {
            if (!annotating) return { className: styles.line };
            const line = render.blockOffsets.get(block);
            if (!line) return;
            return {
              className: styles.line,
              'data-line': line.index,
              'data-start': line.start,
              'data-marked':
                marks.some(({ note }) => isWholeLine(render.display, line, note.mark)) || undefined,
              tabIndex: 0,
              role: 'button',
              onKeyDown: (event: KeyboardEvent<HTMLElement>) => key(event, line),
            };
          }}
        />
      </div>
    </div>
  );
});
