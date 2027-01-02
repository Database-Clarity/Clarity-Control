import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import type { MarkupSpan } from '@clarity/core';
import { CompareLines, type CompareOrigin } from '../../preview/CompareLines';
import preview from '../../preview/TooltipPreview.module.scss';
import armsDiff from '../../../ui/diff/ArmsDiff.module.scss';
import type { PublicAnchor, ReportCatalog } from '../../../services/reports';
import { AnnotatedTooltip, publicAnchorTitle, type LineKey } from './AnnotatedTooltip';
import { compareReportMarks, projectReportMark } from './compareMarks';
import type { DraftNote, Mark } from './draft';
import { lineAt, type RenderLine, type ReportRender } from './tooltipRender';
import { sameRendition, versionLabel } from './versions';
import styles from './ReportPage.module.scss';

export type ReportCompareNote = DraftNote & { sourceLabel?: string; number?: number };

type Side = CompareOrigin['side'];
type Located = { side: Side; render: ReportRender; start: number; length: number };

function comparePoint(node: Node | null) {
  const part = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(
    '[data-report-side][data-o]',
  );
  return part && { part, side: part.dataset.reportSide as Side, start: Number(part.dataset.o) };
}

export function ReportCompare({
  base,
  enhanced,
  primary,
  notes,
  existing = [],
  catalog,
  counterpartStatus,
  onTap,
  onSelect,
  onLineKey,
  onMarked,
  reserved = false,
}: {
  base?: ReportRender;
  enhanced?: ReportRender;
  primary: number;
  notes: ReportCompareNote[];
  existing?: PublicAnchor[];
  catalog?: ReportCatalog;
  counterpartStatus?: 'loading' | 'unavailable';
  reserved?: boolean;
  onMarked?(id: string): void;
  onTap?(render: ReportRender, line: RenderLine, offset: number): void;
  onSelect?(render: ReportRender, mark: Mark, extend: boolean): void;
  onLineKey?(render: ReportRender, line: RenderLine, key: LineKey): void;
}) {
  const diff = useMemo(
    () => (base && enhanced ? compareReportMarks(base, enhanced) : undefined),
    [base, enhanced],
  );
  const box = useRef<HTMLDivElement>(null);
  const dragged = useRef(false);
  const pointer = useRef('mouse');
  const selectCurrent = useRef<(extend: boolean) => boolean>(() => false);
  const selectable = Boolean(onSelect && diff);
  useEffect(() => {
    if (!selectable) return;
    let timer: ReturnType<typeof setTimeout>;
    const follow = () => {
      if (pointer.current === 'mouse') return;
      clearTimeout(timer);
      timer = setTimeout(() => selectCurrent.current(true), 350);
    };
    document.addEventListener('selectionchange', follow);
    return () => {
      document.removeEventListener('selectionchange', follow);
      clearTimeout(timer);
    };
  }, [selectable]);
  if (!base || !enhanced || !diff) {
    const render = base ?? enhanced;
    if (!render) return null;
    const label = base ? 'Enhanced' : 'Base';
    return (
      <>
        <AnnotatedTooltip
          render={render}
          notes={notes.filter((note) => !note.source || note.source.viewed_hash === render.viewed)}
          existing={existing.filter((anchor) => anchor.variant === render.item.variant)}
          onTap={onTap && ((line, offset) => onTap(render, line, offset))}
          onSelect={onSelect && ((mark, extend) => onSelect(render, mark, extend))}
          onLineKey={onLineKey && ((line, key) => onLineKey(render, line, key))}
        />
        {reserved && (
          <div className={styles.pairSlot}>
            {counterpartStatus && (
              <p className={styles.muted} role="status">
                {counterpartStatus === 'loading'
                  ? `Loading ${label} text…`
                  : `${label} text is unavailable in this language.`}
              </p>
            )}
          </div>
        )}
      </>
    );
  }
  const arms = { base, enhanced };
  const shared: Side = primary === enhanced.viewed ? 'enhanced' : 'base';
  const sources: Side[] = ['base', 'enhanced'];
  const projected = { base: [], enhanced: [] } as Record<
    Side,
    { note?: ReportCompareNote; title?: string; n: number; mark: Mark; origin: Side }[]
  >;
  const project = (
    origin: Side,
    mark: Mark,
    n: number,
    metadata: { note?: ReportCompareNote; title?: string },
  ) => {
    for (const side of sources)
      for (const range of projectReportMark(diff.changes, origin, mark, side))
        projected[side].push({ ...metadata, n, mark: range, origin });
  };
  notes.forEach((note, index) => {
    const viewed = note.source?.viewed_hash ?? primary;
    const side = sources.find((side) => arms[side].viewed === viewed);
    if (side && note.mark) project(side, note.mark, note.number ?? index + 1, { note });
  });
  for (const anchor of existing) {
    const side = sources.find((side) => {
      const render = arms[side];
      return (
        render.rev === anchor.rev &&
        render.item.variant === anchor.variant &&
        (anchor.viewed_hash === undefined ||
          anchor.viewed_hash === render.viewed ||
          (catalog && sameRendition(catalog, anchor.viewed_hash, anchor.variant, render.item)))
      );
    });
    if (side && anchor.start !== null && anchor.end !== null)
      project(side, { start: anchor.start, end: anchor.end }, anchor.n, {
        title: publicAnchorTitle(anchor),
      });
  }

  const locate = (origin: CompareOrigin, text: string): Located | undefined => {
    const render = arms[origin.side];
    const start = origin.line
      ? render.blockOffsets.get(origin.line)?.start
      : origin.part && render.partOffsets.get(origin.part);
    if (start === undefined) return;
    return {
      side: origin.side,
      render,
      start: start + origin.offset,
      length: Math.min(text.length, origin.length ?? text.length),
    };
  };

  const badgeStarts = new Map<string, number>();
  for (const note of notes) {
    if (!note.mark) continue;
    const viewed = note.source?.viewed_hash ?? primary;
    const render = sources.map((side) => arms[side]).find((arm) => arm.viewed === viewed);
    if (!render) continue;
    let at = note.mark.start;
    for (const [part, offset] of render.partOffsets) {
      if (offset > at) break;
      if (part.classNames?.includes('enhancedArrow')) {
        const end = offset + (part.text?.length ?? 0);
        if (at < end && end < note.mark.end) at = end;
      }
    }
    badgeStarts.set(note.id, at);
  }

  const paint = (part: MarkupSpan, origins: readonly CompareOrigin[]) => {
    const text = part.text ?? '';
    const locations = origins.flatMap((origin) => locate(origin, text) ?? []);
    const source = locations.find(({ side }) => side === shared) ?? locations[0];
    if (!source || !text) return text;
    const cuts = new Set([0, text.length, ...locations.map(({ length }) => length)]);
    for (const { side, start } of locations)
      for (const { mark } of projected[side]) {
        if (mark.start > start && mark.start < start + text.length) cuts.add(mark.start - start);
        if (mark.end > start && mark.end < start + text.length) cuts.add(mark.end - start);
      }
    for (const { side, start } of locations)
      for (const hit of projected[side]) {
        const badge = hit.note && badgeStarts.get(hit.note.id);
        if (
          hit.origin === side &&
          badge !== undefined &&
          badge > start &&
          badge < start + text.length
        )
          cuts.add(badge - start);
      }
    const points = [...cuts].sort((a, b) => a - b);
    const line = lineAt(source.render.lines, source.start);
    const nodes: ReactNode[] = [];
    for (let i = 0; i < points.length - 1; i++) {
      const [from, to] = points.slice(i, i + 2);
      const hits = locations.flatMap(({ side, start, length }) =>
        from < length
          ? projected[side].filter(({ mark }) => mark.start < start + to && start + from < mark.end)
          : [],
      );
      const badges = [
        ...new Map(
          hits.flatMap((hit) => {
            if (
              !hit.note?.mark ||
              !locations.some(
                ({ side, start }) =>
                  side === hit.origin && badgeStarts.get(hit.note!.id) === start + from,
              )
            )
              return [];
            return [[hit.note.id, hit] as const];
          }),
        ).values(),
      ];
      const ownedMark = hits.find(({ note, origin }) => note && origin === source.side);
      const marked = ownedMark ?? hits.find(({ note }) => note);
      // Shared words belong to both versions, so clicking a note switched to the other version
      // still focuses that note instead of creating a duplicate.
      const actionNote = onMarked || locations.length > 1 ? marked : ownedMark;
      const title = [...new Set(hits.flatMap((hit) => hit.title ?? []))].join('\n');
      const value = text.slice(from, to);
      const at = source.start + from;
      const offsets = Object.fromEntries(
        locations
          .filter(({ length }) => from < length)
          .map(({ side, start }) => [side, start + from]),
      );
      const node = (
        <span
          data-o={at}
          data-report-side={from < source.length ? source.side : undefined}
          data-report-base={offsets.base}
          data-report-enhanced={offsets.enhanced}
          key={from}
          className={title ? styles.existing : undefined}
          title={title || undefined}
        >
          {value}
        </span>
      );
      nodes.push(
        marked ? (
          <mark key={from} className={styles.mark} data-note={actionNote?.note?.id}>
            {badges.length > 0 && (
              <span className={styles.badgeAnchor} aria-hidden={onMarked ? undefined : true}>
                <span
                  className={styles.badge}
                  data-labeled={
                    (onMarked && badges.some(({ note }) => note?.sourceLabel)) || undefined
                  }
                >
                  {badges.map(({ note, n }) => {
                    const label = note?.sourceLabel ? `${n} ${note.sourceLabel}` : String(n);
                    return onMarked ? (
                      <button
                        type="button"
                        key={note!.id}
                        data-note={note!.id}
                        aria-label={`Open report for note ${label}`}
                      >
                        {label}
                      </button>
                    ) : (
                      <span key={note!.id}>{n}</span>
                    );
                  })}
                </span>
              </span>
            )}
            {node}
          </mark>
        ) : (
          node
        ),
      );
    }
    if (
      !onSelect ||
      !source.length ||
      !text.trim() ||
      part.classNames?.includes('enhancedArrow') ||
      (locations.length > 1 &&
        (!line || /[^\s🡅]/u.test(source.render.display.slice(line.start, source.start))))
    )
      return nodes;
    return (
      <span
        className={styles.line}
        tabIndex={0}
        role="button"
        data-line={line?.index}
        aria-label={`${locations.length > 1 ? 'Base and Enhanced' : versionLabel(source.render.item.variant)}: ${text.trim()}`}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const targets = [...(box.current?.querySelectorAll<HTMLElement>('[data-line]') ?? [])];
            const rowOf = (target: HTMLElement) =>
              target.closest('tr,[data-compare-line],[data-kind]');
            const current = targets.indexOf(event.currentTarget);
            const row = rowOf(event.currentTarget);
            const inDirection =
              event.key === 'ArrowDown'
                ? targets.slice(current + 1)
                : targets.slice(0, current).reverse();
            const nextRow = inDirection.find((target) => rowOf(target) !== row);
            if (nextRow) targets.find((target) => rowOf(target) === rowOf(nextRow))?.focus();
            event.preventDefault();
          } else if (
            line &&
            onLineKey &&
            event.shiftKey &&
            (event.key === 'ArrowRight' || event.key === 'ArrowLeft')
          ) {
            event.preventDefault();
            onLineKey(source.render, line, event.key === 'ArrowRight' ? 'next' : 'prev');
          } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            if (line && locations.length > 1 && onLineKey) onLineKey(source.render, line, 'mark');
            else
              onSelect(
                source.render,
                { start: source.start, end: source.start + source.length },
                false,
              );
          }
        }}
      >
        {nodes}
      </span>
    );
  };

  const selection = (extend: boolean) => {
    const selected = getSelection();
    if (!selected?.rangeCount || selected.isCollapsed || !box.current) return false;
    const range = selected.getRangeAt(0);
    if (!box.current.contains(range.commonAncestorContainer)) return false;
    const anchor = comparePoint(selected.anchorNode) ?? comparePoint(range.startContainer);
    const side = anchor?.side ?? shared;
    let start = Infinity;
    let end = -1;
    for (const part of box.current.querySelectorAll<HTMLElement>(`[data-report-${side}]`)) {
      if (!range.intersectsNode(part)) continue;
      const at = Number(part.getAttribute(`data-report-${side}`));
      const length = part.textContent?.length ?? 0;
      const endpoint = (node: Node, offset: number, limit: number) =>
        node === part ? (offset ? length : 0) : part.contains(node) ? offset : limit;
      start = Math.min(start, at + endpoint(range.startContainer, range.startOffset, 0));
      end = Math.max(end, at + endpoint(range.endContainer, range.endOffset, length));
    }
    if (end <= start) return false;
    onSelect?.(arms[side], { start, end }, extend);
    return true;
  };
  selectCurrent.current = selection;

  const hasDiff = diff.comparison.lines.some((line) => line.kind !== 'same');

  return (
    <div
      ref={box}
      role="group"
      aria-label="Compare Base and Enhanced tooltip text"
      className={`${preview.preview} ${preview.armsCompare} ${styles.tooltip}`}
      lang={base.lang}
      onPointerDown={(event) => {
        pointer.current = event.pointerType;
        dragged.current = false;
      }}
      onPointerUp={
        onSelect &&
        ((event) => {
          pointer.current = event.pointerType;
          if (pointer.current === 'mouse' && selection(false)) {
            dragged.current = true;
            getSelection()?.removeAllRanges();
          }
        })
      }
      onClick={(event) => {
        if (dragged.current || getSelection()?.isCollapsed === false) return;
        const element = event.target as Element;
        if (element.closest(`.${styles.compareKey}`)) return;
        const note = element.closest<HTMLElement>('[data-note]')?.dataset.note;
        if (note && onMarked) return onMarked(note);
        if (note) {
          document.getElementById(`field-${note}`)?.focus();
          return;
        }
        const point = comparePoint(element);
        if (!point) return;
        if (pointer.current !== 'mouse' && selection(true)) return;
        const length = point.part.textContent?.length ?? 0;
        if (length)
          onSelect?.(arms[point.side], { start: point.start, end: point.start + length }, false);
      }}
    >
      {onSelect && (
        <div className={styles.compareKey} aria-label="Base and Enhanced key">
          {hasDiff ? (
            <>
              <p className={styles.compareKeyLegend}>
                <strong className={styles.compareKeyLabel}>Both versions shown:</strong>{' '}
                <span className={armsDiff.base}>Base</span>
                <span className={styles.compareKeySep} aria-hidden="true">
                  /
                </span>
                <span className={armsDiff.enhanced}>
                  <span className={preview.enhancedArrow} aria-hidden="true">
                    <span>🡅</span>
                  </span>
                  Enhanced
                </span>
              </p>
              <p className={styles.compareKeyHint}>
                Mark a Base or Enhanced part for that version only. Other words count for both, or
                pick one on your note.
              </p>
            </>
          ) : (
            <p className={styles.compareKeyHint}>Base and Enhanced share the same text.</p>
          )}
        </div>
      )}
      <div className={`${preview.description} ${onSelect ? styles.annotatable : ''}`}>
        <CompareLines comparison={diff.comparison} preview decorate={paint} />
      </div>
    </div>
  );
}
