import { Fragment, memo, useMemo, type ReactNode } from 'react';
import {
  categoryMarkupType,
  markupLanguage,
  type Lang,
  type MarkupGlobals,
  type MarkupLine,
  type MarkupSpan,
} from '@clarity/core';
import type { Drafts } from '../../services/draftStorage';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { tooltipImports } from '../../services/tooltipImports';
import { Popover } from '../../ui/Popover';
import { Segmented } from '../../ui/RightPane';
import { SkeletonBoundary } from '../../ui/Skeleton';
import { previewDrafts } from '../conflicts/previewDrafts';
import {
  MarkupLines,
  PreviewSpan,
  previewSymbol,
  splitArrows,
  TitleAnchor,
  type PartBoundaries,
} from '../preview/MarkupRenderer';
import preview from '../preview/TooltipPreview.module.scss';
import { useRawDiff } from './diffPreference';
import { lineChanged, spansOf, withEnhancedValues, type DiffSide as Side } from './enhancedValues';
import { keepWords, onlySide } from './keptWords';
import { rawDiff, type RawLine } from './rawDiff';
import { variantGlobals, type DiffLine, type DiffRow, type DiffSpan } from './renderedDiff';
import type { SourceMarker } from './sourceOnlyChanges';
import { useRenderedDiff } from './useRenderedDiff';
import styles from './DiffView.module.scss';

/** The markup globals a rendered comparison of `hash` uses (imports, variables, item type). */
export function diffGlobals(
  data: EditorData | null,
  drafts: Drafts,
  lang: Lang,
  hash: number,
  mode: 'authored' | 'live' = 'authored',
): MarkupGlobals {
  const imports = data
    ? tooltipImports(data.bundle.tooltips, drafts, lang, data.aliases, {
        lookupOnly: true,
        live: mode === 'live',
      })
    : {};
  const type = categoryMarkupType(
    data?.categories.find((category) => category.id === data.items[hash]?.categoryId),
  );
  return variantGlobals(
    { variables: imports[2] ?? '', titles: imports[3] ?? '', imports, type },
    false,
  );
}

/** Rendered lines in the preview's look (plain reading surfaces). */
export const Body = memo(function Body({ lines, lang }: { lines: MarkupLine[]; lang: Lang }) {
  return (
    <div
      data-rendered-body
      className={`${preview.snippet} ${styles.plain}`}
      lang={markupLanguage(lang)}
    >
      <MarkupLines lines={lines} />
    </div>
  );
});

/** The per-device `Rendered | Raw` switch (one per diff, or one per list that shares it). */
export function RawSwitch() {
  const [raw, setRaw] = useRawDiff();
  return (
    <Segmented
      className={styles.switch}
      label="Diff view"
      value={raw ? 'raw' : 'rendered'}
      options={[
        { value: 'rendered', label: 'Rendered' },
        { value: 'raw', label: 'Raw' },
      ]}
      onChange={(value) => setRaw(value === 'raw')}
    />
  );
}

/**
 * The label line: `before → after`, each label wearing its side's mark, so the line is also the
 * legend. A one-sided text has one label ("New in …" / "Removed in …"). The switch sits at its end.
 */
export function DiffCaption({
  beforeLabel,
  afterLabel,
  sides = 'both',
  tag,
  lead,
  toggle = true,
  trail,
}: {
  beforeLabel: ReactNode;
  afterLabel: ReactNode;
  sides?: 'both' | 'new' | 'removed';
  tag?: ReactNode;
  lead?: ReactNode;
  toggle?: boolean;
  /** A control after the switch (Collapse all). */
  trail?: ReactNode;
}) {
  return (
    <div className={styles.caption} data-trailing-control={trail ? true : undefined}>
      {lead}
      {sides === 'both' ? (
        <span className={styles.labels}>
          <span className={styles.oldLabel}>{beforeLabel}</span>
          <span aria-label="to"> → </span>
          <span className={styles.newLabel}>{afterLabel}</span>
        </span>
      ) : (
        <span className={styles.labels}>
          {sides === 'new' ? 'New in ' : 'Removed in '}
          {afterLabel}
        </span>
      )}
      {tag && <span className={styles.tag}>{tag}</span>}
      {trail ? (
        <div className={styles.captionControls}>
          {toggle && <RawSwitch />}
          {trail}
        </div>
      ) : toggle ? (
        <RawSwitch />
      ) : null}
    </div>
  );
}

export interface DiffViewProps {
  before: string;
  after: string;
  lang: Lang;
  hash: number;
  beforeLabel: ReactNode;
  afterLabel: ReactNode;
  /** The render context of the new text (default: the editor's imports and drafts). */
  globals?: MarkupGlobals;
  /** The render context of the old text, when it differs (Review's live globals). */
  previous?: MarkupGlobals;
  /** The switch on this diff's label line; false where a list header carries it. */
  toggle?: boolean;
  /** No label line (rows under a list header that already names both sides). */
  caption?: boolean;
  /** Text before the labels on the label line (Review's kind word). */
  lead?: ReactNode;
  /** Force a view (old per-surface switches); default the per-device preference. */
  mode?: 'rendered' | 'raw';
}

/**
 * The one diff on every surface: a label line, then the rendered (default) or raw body. Wide
 * containers show the whole diff in two columns (old | new, lines aligned); narrow ones one
 * column with each changed line's old version directly above its new one.
 */
export function DiffView(props: DiffViewProps) {
  const [preference] = useRawDiff();
  const raw = (props.mode ?? (preference ? 'raw' : 'rendered')) === 'raw';
  return (
    <div className={styles.view} data-diff-view>
      {raw ? <RawView {...props} /> : <RenderedView {...props} />}
    </div>
  );
}

const sidesOf = (before: string, after: string) =>
  !before && after ? 'new' : before && !after ? 'removed' : 'both';

function RawView({
  before,
  after,
  beforeLabel,
  afterLabel,
  toggle = true,
  caption = true,
  lead,
}: DiffViewProps) {
  return (
    <>
      {caption && (
        <DiffCaption
          beforeLabel={beforeLabel}
          afterLabel={afterLabel}
          sides={sidesOf(before, after)}
          lead={lead}
          toggle={toggle}
          tag={before === after ? 'No change' : undefined}
        />
      )}
      <RawBody before={before} after={after} />
    </>
  );
}

/** Source lines: monospace, line numbers, the same marks and rows as the rendered body. */
export const RawBody = memo(function RawBody({
  before,
  after,
  compact = false,
}: {
  before: string;
  after: string;
  /** Without line numbers (a markup-change popover). */
  compact?: boolean;
}) {
  const diff = useMemo(() => rawDiff(before, after), [before, after]);
  const oneSided = !compact && (!before || !after);
  const changed = (line?: RawLine) =>
    !!line && (!!line.breakKind || line.parts.some((part) => part.kind));
  const lineText = (line: RawLine) => line.parts.map(({ text }) => text).join('');
  // Only a break was added after it: the line itself did not change, and the new line below shows.
  const onlySplit = (old?: RawLine, line?: RawLine) =>
    line?.breakKind === 'insert' &&
    line.parts.some(({ text }) => text.trim()) &&
    !line.parts.some(({ kind }) => kind) &&
    !!old &&
    !changed(old) &&
    lineText(old) === lineText(line);
  const cell = (line: RawLine | undefined, side: 'old' | 'new', split = false) =>
    line ? (
      <div
        className={styles.cell}
        data-side={oneSided ? undefined : side}
        data-blank={(!line.breakKind && line.parts.every((part) => !part.text.trim())) || undefined}
      >
        {!compact && (
          <span className={styles.number} aria-hidden="true">
            {line.number}
          </span>
        )}
        <code>
          {line.parts.map((part, index) =>
            oneSided || !part.kind ? (
              <Fragment key={index}>{part.text}</Fragment>
            ) : part.kind === 'delete' ? (
              <del key={index}>{part.text}</del>
            ) : (
              <ins key={index}>{part.text}</ins>
            ),
          )}
          {!oneSided && !split && line.breakKind && <Break kind={line.breakKind} />}
          {!line.parts.length && !line.breakKind && '​'}
        </code>
      </div>
    ) : (
      <div className={styles.cell} data-empty />
    );
  return (
    <div
      className={`${styles.body} ${styles.raw}`}
      aria-label="Changes: removed and added text"
      data-raw-body
    >
      <Folded
        rows={diff.rows}
        same={([a, b]) =>
          a !== null &&
          b !== null &&
          !changed(diff.before[a]) &&
          (!changed(diff.after[b]) || onlySplit(diff.before[a], diff.after[b]))
        }
        render={([a, b], same) => (
          <Row same={same} oneSided={oneSided}>
            {cell(a === null || oneSided ? undefined : diff.before[a], 'old')}
            {cell(
              oneSided && a !== null ? diff.before[a] : b === null ? undefined : diff.after[b],
              'new',
              a !== null && b !== null && onlySplit(diff.before[a], diff.after[b]),
            )}
          </Row>
        )}
      />
      {!before && !after && <p className={styles.foot}>No text</p>}
    </div>
  );
});

function Break({ kind }: { kind: 'insert' | 'delete' }) {
  return kind === 'delete' ? (
    <del className={styles.break} title="Line break removed">
      ↵
    </del>
  ) : (
    <ins className={styles.break} title="Line break added">
      ↵
    </ins>
  );
}

function Row({
  same,
  oneSided,
  once,
  children,
}: {
  same: boolean;
  oneSided?: boolean;
  /** The one side that a narrow comparison shows of this row (default: both). */
  once?: 'old' | 'new';
  children: ReactNode;
}) {
  return (
    <div
      className={styles.row}
      data-same={same || undefined}
      data-single={oneSided || undefined}
      data-once={once}
    >
      {children}
    </div>
  );
}

/**
 * Rows, with runs of four or more unchanged rows folded to "N unchanged lines" (one row of
 * context kept on each side) once the text is longer than ten lines.
 */
function Folded({
  rows,
  same,
  render,
}: {
  rows: DiffRow[];
  same(row: DiffRow): boolean;
  render(row: DiffRow, same: boolean): ReactNode;
}) {
  const flags = rows.map(same);
  const parts: ReactNode[] = [];
  for (let index = 0; index < rows.length;) {
    let end = index;
    while (end < rows.length && flags[end] === flags[index]) end++;
    const from = index > 0 ? index + 1 : index,
      to = end < rows.length ? end - 1 : end;
    const run = (start: number, stop: number) =>
      rows
        .slice(start, stop)
        .map((row, offset) => (
          <Fragment key={start + offset}>{render(row, flags[start + offset])}</Fragment>
        ));
    if (flags[index] && rows.length > 10 && to - from >= 4) {
      parts.push(run(index, from));
      parts.push(
        <details key={`fold-${from}`} className={styles.fold}>
          <summary>{to - from} unchanged lines</summary>
          {run(from, to)}
        </details>,
      );
      parts.push(run(to, end));
    } else parts.push(run(index, end));
    index = end;
  }
  return <>{parts}</>;
}

/** A line that keeps unchanged ink: its own break changed (a join or split), not the whole line. */
const keepsInk = (line: DiffLine) =>
  !line.table && spansOf(line).some((span) => !span.diffKind && span.text?.trim());

const enhancedNote: MarkupLine = { linesContent: [{ text: 'Enhanced' }] };

/** The arrow with the first value after it, which no line break may part, and the rest. */
function arrowHead(parts: MarkupSpan[]): { head: MarkupSpan[]; rest: MarkupSpan[] } {
  const all = parts.flatMap((part) => splitArrows(part));
  const [arrow, value, ...rest] = all;
  const text = value?.text ?? '';
  const first = value?.link || value?.title ? text : (/^[^|]*\|?/.exec(text)?.[0] ?? '');
  if (!arrow.classNames?.includes('enhancedArrow') || !first || first.length > 24)
    return { head: [], rest: all };
  const more = text.slice(first.length);
  return {
    head: [arrow, { ...value, text: first }],
    rest: more ? [{ ...value, text: more }, ...rest] : rest,
  };
}

/** The enhanced value beside the base one: in the game's gold, and named on hover. */
function EnhancedValue({
  parts,
  sign,
  continues,
  inNote,
  draw,
}: {
  parts: MarkupSpan[];
  sign: DiffSpan['enhanced'];
  /** The rest of a value that a mark or a line wrap cut. */
  continues: boolean;
  inNote?: boolean;
  draw(part: MarkupSpan, key: number): ReactNode;
}) {
  const noted = parts.some((part) => part.title);
  // A value with a hover note of its own is named in that note.
  const show = (part: MarkupSpan, index: number) =>
    draw(part.title ? { ...part, title: [enhancedNote, ...part.title] } : part, index);
  const { head, rest } = arrowHead(parts);
  const value = (
    <span className={styles.enhancedValue} data-sign={sign}>
      {!continues && <span className="sr-only">Enhanced </span>}
      {head.length > 0 && <span className={styles.whole}>{head.map(show)}</span>}
      {rest.map(show)}
    </span>
  );
  // Inside a hover note, a note of its own would close the one it stands in.
  if (noted || inNote) return value;
  return (
    <TitleAnchor part={{ title: [enhancedNote] }} focusable={false}>
      {value}
    </TitleAnchor>
  );
}

function Parts({
  parts,
  plain,
  inNote,
  inSymbolRun,
  boundaries,
}: {
  parts: MarkupSpan[];
  plain?: boolean;
  inNote?: boolean;
  inSymbolRun?: boolean;
  boundaries?: PartBoundaries;
}) {
  const groups: { kind: DiffSpan['diffKind']; parts: MarkupSpan[] }[] = [];
  for (const part of parts) {
    const kind = plain ? undefined : (part as DiffSpan).diffKind;
    const last = groups.at(-1);
    if (last && last.kind === kind) last.parts.push(part);
    else groups.push({ kind, parts: [part] });
  }
  // Plain text already inherits the preview font and colour. Only semantic
  // spans need PreviewSpan's classes, link policy, and interactive title tree.
  // Inside a symbol run the adjacent-mark selectors also need to see unchanged text.
  const draw = (part: MarkupSpan, key: number, kind?: DiffSpan['diffKind']) =>
    !part.classNames?.length && !part.link && !part.title ? (
      inSymbolRun && !kind && part.text ? (
        <span key={key}>{part.text}</span>
      ) : (
        part.text
      )
    ) : (
      <PreviewSpan key={key} part={part} noteParts={noteParts} />
    );
  let previous = boundaries?.before as DiffSpan | undefined;
  return groups.map((group, i) => {
    const content: ReactNode[] = [];
    for (let from = 0, to; from < group.parts.length; from = to) {
      const { enhanced } = group.parts[from] as DiffSpan;
      to = from + 1;
      while (to < group.parts.length && (group.parts[to] as DiffSpan).enhanced === enhanced) to++;
      const run = group.parts.slice(from, to);
      if (enhanced)
        content.push(
          <EnhancedValue
            key={from}
            parts={run}
            sign={enhanced}
            continues={!!previous?.enhanced}
            inNote={inNote}
            draw={draw}
          />,
        );
      else content.push(...run.map((part, index) => draw(part, from + index, group.kind)));
      previous = run.at(-1);
    }
    if (group.kind === 'delete') return <del key={i}>{content}</del>;
    if (group.kind !== 'insert') return <Fragment key={i}>{content}</Fragment>;
    const continuesBefore =
      i === 0 && (boundaries?.before as DiffSpan | undefined)?.diffKind === 'insert';
    const continuesAfter =
      i === groups.length - 1 && (boundaries?.after as DiffSpan | undefined)?.diffKind === 'insert';
    const containsSymbol = group.parts.some(previewSymbol);
    const mark = (
      <ins
        key={i}
        data-continues-before={continuesBefore || undefined}
        data-continues-after={continuesAfter || undefined}
        data-contains-symbol={containsSymbol || undefined}
      >
        {content}
      </ins>
    );
    return boundaries?.inSymbolJoin ? <span key={i}>{mark}</span> : mark;
  });
}
export const diffParts = (
  parts: MarkupSpan[],
  inSymbolRun?: boolean,
  boundaries?: PartBoundaries,
) => <Parts parts={parts} inSymbolRun={inSymbolRun} boundaries={boundaries} />;
const plainParts = (parts: MarkupSpan[]) => <Parts parts={parts} plain />;
const noteParts = (parts: MarkupSpan[]) => <Parts parts={parts} plain inNote />;

const rowsOf = (diff: Side): DiffRow[] =>
  diff.rows ?? diff.after.map((_, index) => [diff.before[index] ? index : null, index]);
const rowChanged = (diff: Side, [a, b]: DiffRow) =>
  a === null || b === null || lineChanged(diff.before[a]) || lineChanged(diff.after[b]);
function RenderedView({
  before,
  after,
  lang,
  hash,
  beforeLabel,
  afterLabel,
  globals: given,
  previous,
  toggle = true,
  caption = true,
  lead,
}: DiffViewProps) {
  const data = useDataStore((state) => state.data);
  // Read when the comparison receives a source snapshot; do not subscribe this
  // renderer to every authoring keystroke (the Changes view already waits for idle).
  const drafts = useDraftStore.getState().drafts;
  const globals = useMemo(
    () => given ?? diffGlobals(data, previewDrafts(drafts), lang, hash),
    [given, lang, hash, data, drafts],
  );
  const state = useRenderedDiff(before, after, globals, previous);
  return (
    <RenderedDiffView
      {...{ before, after, lang, hash, beforeLabel, afterLabel, toggle, caption, lead }}
      {...state}
    />
  );
}

/** The rendered body for a prepared comparison (the UI gallery shows its states with this). */
export function RenderedDiffView({
  before,
  after,
  lang,
  hash,
  beforeLabel,
  afterLabel,
  toggle = true,
  caption = true,
  lead,
  result,
  busy,
  sourceAnalysis,
  sourceUnavailable,
}: Omit<DiffViewProps, 'globals' | 'previous' | 'mode'> & ReturnType<typeof useRenderedDiff>) {
  const sides = sidesOf(before, after);
  const output = result.output;
  const enhancedOnly =
    sides === 'both' && !!result.enhanced && !!output && !output.base && output.enhanced;
  // Both versions in one text: the enhanced values stand beside the base ones. A text with one side
  // keeps two full versions when Enhanced drops or rewords a line, so no line reads as shared.
  const merged = useMemo(() => {
    const { enhanced } = result;
    if (!enhanced) return undefined;
    const both = withEnhancedValues(result, enhanced, enhancedOnly ? 'enhanced' : 'base');
    const lines = result.before.length + result.after.length;
    return sides === 'both' || (lines && both.complete) ? both : undefined;
  }, [result, enhancedOnly, sides]);
  const shown = useMemo<Side>(() => keepWords(merged?.diff ?? result), [merged, result]);
  const enhanced = useMemo(() => result.enhanced && keepWords(result.enhanced), [result]);
  const rows = rowsOf(shown);
  // Enhanced lines with no place in the text above.
  const extra = enhanced && merged && !enhancedOnly ? merged.rest : [];
  const additionalVariant = merged ? undefined : enhanced;
  const anyMarks = rows.some((row) => rowChanged(shown, row));
  const markupOnly =
    sides === 'both' && before !== after && (output ? !output.base && !output.enhanced : !anyMarks);
  // Source changes the rendered marks do not show: a `</>` on their line, the rest in the foot.
  const markers = sides === 'both' ? (sourceAnalysis?.markers ?? []) : [];
  const rowsByPosition =
    !enhancedOnly && markers.length ? new Map(rows.map((row) => [row[1], row])) : undefined;
  const onLine = new Map<number, SourceMarker[]>();
  const foot: SourceMarker[] = [];
  for (const marker of markers) {
    const row = rowsByPosition?.get(marker.position);
    if (row && !rowChanged(shown, row))
      onLine.set(marker.position, [...(onLine.get(marker.position) ?? []), marker]);
    else foot.push(marker);
  }
  const tag = markupOnly
    ? 'Markup only'
    : !result.enhanced || !output || sides !== 'both'
      ? undefined
      : enhancedOnly
        ? 'Enhanced only'
        : output.base && !output.enhanced
          ? 'Base only'
          : extra.length || !output.enhanced
            ? undefined
            : 'Base and Enhanced';
  const plain = sides !== 'both' || markupOnly;
  const line = (diff: Side, row: DiffRow, side: 'old' | 'new', rowMarkers?: SourceMarker[]) => {
    const index = side === 'old' ? row[0] : row[1];
    const source = index === null ? undefined : (side === 'old' ? diff.before : diff.after)[index];
    if (!source) return <div className={styles.cell} data-empty />;
    const blank =
      !source.table &&
      !source.linesContent?.some(
        (span) =>
          span.text?.trim() ||
          span.link ||
          span.title ||
          (span.text === undefined && span.classNames?.length),
      );
    return (
      <div
        className={styles.cell}
        data-side={plain ? undefined : side}
        data-unmarked={!lineChanged(source) || undefined}
        data-blank={blank || undefined}
      >
        <div className={styles.line}>
          <MarkupLines lines={[source]} renderParts={plain ? plainParts : diffParts} />
        </div>
        {!plain && source.diffKind && keepsInk(source) && <Break kind={source.diffKind} />}
        {rowMarkers && <MarkupMarker markers={rowMarkers} before={before} after={after} />}
      </div>
    );
  };
  const body = (diff: Side, list: DiffRow[], fold: boolean, withMarkers: boolean) => {
    const markersOf = (row: DiffRow) =>
      withMarkers && row[1] !== null ? onLine.get(row[1]) : undefined;
    const same = (row: DiffRow) => !rowChanged(diff, row) && !markersOf(row);
    const render = (row: DiffRow, canFold: boolean) => {
      const rowMarkers = markersOf(row);
      return (
        <Row
          same={canFold || !!rowMarkers}
          oneSided={plain && sides !== 'both'}
          once={plain ? undefined : onlySide(diff, row)}
        >
          {line(diff, row, 'old')}
          {line(diff, row, 'new', rowMarkers)}
        </Row>
      );
    };
    return fold ? (
      <Folded rows={list} same={same} render={render} />
    ) : (
      list.map((row, index) => <Fragment key={index}>{render(row, same(row))}</Fragment>)
    );
  };
  const oneSide = (diff: Side, list = rowsOf(diff)) => {
    const removed = sides === 'removed';
    const lines = removed ? diff.before : diff.after;
    return body(
      { after: lines, before: [] },
      list.map((row) => [null, removed ? row[0] : row[1]]),
      true,
      false,
    );
  };
  return (
    <SkeletonBoundary
      pending={busy}
      error={sourceUnavailable}
      identity={`${hash}:${lang}:${before}:${after}`}
      label="Preparing rendered comparison…"
      text={after || before}
    >
      {caption && (
        <DiffCaption
          beforeLabel={beforeLabel}
          afterLabel={afterLabel}
          sides={sides}
          tag={tag}
          lead={lead}
          toggle={toggle}
        />
      )}
      <div
        className={`${preview.snippet} ${styles.body}`}
        lang={markupLanguage(lang)}
        aria-busy={busy || undefined}
        aria-label="Changes: removed and added text"
        data-rendered-body
      >
        {additionalVariant && (
          <p className={styles.enhancedHead}>
            <span>Base</span>
          </p>
        )}
        {sides === 'both' ? body(shown, rows, true, true) : oneSide(shown)}
        {additionalVariant && (
          <>
            <p className={styles.enhancedHead}>
              <span>Enhanced</span>
            </p>
            {oneSide(additionalVariant)}
          </>
        )}
        {extra.length > 0 && (
          <>
            <p className={styles.enhancedHead}>
              <span aria-hidden="true">↑ </span>
              <span>
                {sides !== 'both'
                  ? 'Enhanced also has'
                  : extra.some((row) => rowChanged(enhanced!, row))
                    ? 'Enhanced also changes'
                    : 'Enhanced does not change'}
              </span>
            </p>
            {sides === 'both' ? body(enhanced!, extra, false, false) : oneSide(enhanced!, extra)}
          </>
        )}
        {foot.length > 0 && (
          <p className={styles.foot}>
            <MarkupMarker markers={foot} before={before} after={after} />{' '}
            {foot.length === 1 ? '1 markup-only change' : `${foot.length} markup-only changes`}
          </p>
        )}
        {!before && !after && <p className={styles.foot}>No text</p>}
      </div>
      {sourceUnavailable && before !== after && (
        <div className={styles.fallback} data-source-unchecked>
          <p className={styles.foot}>Rendered check unavailable: showing the markup.</p>
          <RawBody before={before} after={after} />
        </div>
      )}
    </SkeletonBoundary>
  );
}

/** `</>`: markup changed where the text reads the same; its popover shows that raw change. */
function MarkupMarker({
  markers,
  before,
  after,
}: {
  markers: SourceMarker[];
  before: string;
  after: string;
}) {
  return (
    <span className={styles.markerSlot} data-source-change>
      <Popover
        label="Markup change"
        trigger="</>"
        triggerLabel="Markup changed, the text reads the same"
        className={styles.marker}
        openOnHover
        width={420}
      >
        <p className={styles.markerHead}>Markup changed, the text reads the same</p>
        {markers
          .flatMap((marker) => marker.parts)
          .map((part, index) => (
            <RawBody
              key={index}
              compact
              before={before.slice(part.from, part.to)}
              after={after.slice(part.nextFrom, part.nextTo)}
            />
          ))}
      </Popover>
    </span>
  );
}
