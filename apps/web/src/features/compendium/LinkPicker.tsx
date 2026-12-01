import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  compendiumCellAt,
  compendiumNameVariants,
  compendiumPreferredTabs,
  normaliseCompendiumName,
  resolveCompendiumLink,
  selectCompendiumCells,
  snapshotCompendium,
  type CompendiumData,
  type CompendiumMatch,
  type CompendiumPosition,
  type CompendiumRow,
  type CompendiumSheet,
  type Tooltip,
} from '@clarity/core';
import { useDraftStore } from '../../stores/drafts';
import { errorMessage } from '../../services/http';
import { useCompendiumStore } from './store';
import { SourceRef } from './SourceRef';
import { RichCell } from './RichCell';
import { cellLocation, descriptionCells, matchLocation, regionRange } from './sourceLocation';
import { confirmedCompendiumMatch } from './selection';
import { categorySuggestions, suggestionAnchor, type CompendiumSuggestion } from './suggestions';
import { mayDraftLink } from './reviewQueue';
import { useAuthStore } from '../../stores/auth';
import { useSaveState } from '../../services/save/state';
import { apiUrl } from '../../services/api';
import { pickerRowDetail } from './pickerRows';
import { pickerOccupancy } from './pickerGridMarkup';
import { pickerColumnWidths, pickerTracks } from './pickerTracks';
import { allBands, bandOf, PickerGrid, type PickerCellKey, type PickerTarget } from './PickerGrid';
import { pickerGridHtml } from './pickerGridMarkup';
import { pickerIdleScheduler } from './pickerRows';
import { PickerFind } from './PickerFind';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import styles from './PickerStage.module.scss';

/** Tabs in the order the picker searches them for the item's own name: preferred tabs first. */
function searchOrder(data: CompendiumData, category: string, name: string) {
  const preferred = compendiumPreferredTabs(category, name);
  const position = (gid: string) =>
    preferred.includes(gid) ? preferred.indexOf(gid) : preferred.length;
  return [...data.tabs].sort((a, b) => position(a.gid) - position(b.gid));
}

/** The tab, exact row, and suggested section row a new picker opens on. */
function pickerStart(
  data: CompendiumData,
  category: string,
  name: string,
  remembered: string | null,
) {
  const names = compendiumNameVariants(category, name).map(normaliseCompendiumName);
  const preferred = compendiumPreferredTabs(category, name);
  const suggested = searchOrder(data, category, name).find((tab) =>
    tab.rows.some((row) =>
      pickerRowDetail(row).identifiers.some((identifier) => names.includes(identifier)),
    ),
  );
  const initialGid =
    data.tabs.find((tab) => tab.gid === remembered)?.gid ??
    suggested?.gid ??
    data.tabs.find((tab) => preferred.includes(tab.gid))?.gid ??
    data.tabs.find((tab) => tab.rows.length || tab.grid?.length)?.gid ??
    '';
  const initialTab = data.tabs.find((tab) => tab.gid === initialGid);
  const initialSection = categorySuggestions(data, category, name).find(
    (hint) => hint.gid === initialGid,
  )?.section;
  const exactRow = initialTab?.rows.find((row) => names.includes(pickerRowDetail(row).name));
  return {
    gid: initialGid,
    exact: exactRow,
    row:
      exactRow ??
      (initialSection ? initialTab?.rows.find((row) => row.section === initialSection) : undefined),
  };
}

/**
 * What is picked: a name cell, and description cells in the order picked. A row picked by its
 * name (or opened preselected) stays `untouched` until its cells are edited, and then links as the
 * row itself; edited, it links the cells.
 */
type Pick = {
  anchor?: CompendiumPosition;
  row?: CompendiumRow;
  cells: CompendiumPosition[];
  untouched: boolean;
  /** False when a picked row's description cells could not be found in the grid. */
  located: boolean;
};
const nothing: Pick = { cells: [], untouched: false, located: true };
const cellLimit = 256;

/** The row whose name is at `anchor`: the parser's, else one named by the cell's text. */
function anchorRow(tab: CompendiumSheet, anchor: CompendiumPosition): CompendiumRow | undefined {
  const parsed = tab.rows.find(
    (entry) => entry.anchor?.row === anchor.row && entry.anchor?.col === anchor.col,
  );
  if (parsed) return parsed;
  const cell = compendiumCellAt(tab, anchor);
  return cell
    ? {
        name: cell.cell.plain.trim(),
        nameNorm: normaliseCompendiumName(cell.cell.plain.trim()),
        rowIndex: anchor.row,
        anchor,
        cell: cell.cell,
      }
    : undefined;
}

/**
 * A row picked by its name: its description cells are those of the row the link resolves to, so a
 * multipart row (one name in several places) selects every part it links, in the resolver's order.
 */
function rowPick(tab: CompendiumSheet, row: CompendiumRow, data: CompendiumData): Pick {
  const parts = confirmedCompendiumMatch({ tab, row }, data)?.componentRows;
  const rows =
    parts?.length &&
    parts.every((part) =>
      tab.rows.some(
        (entry) => entry.rowIndex === part.rowIndex && samePosition(entry.anchor, part.anchor),
      ),
    )
      ? parts
      : [row];
  const found = rows.map(
    (part) => part.anchor && descriptionCells(tab, part.anchor, part.cell.plain),
  );
  const located = found.every((cells) => !!cells);
  return {
    anchor: row.anchor,
    row,
    cells: located ? found.flatMap((cells) => cells!.map(({ row, col }) => ({ row, col }))) : [],
    untouched: true,
    located,
  };
}

const samePosition = (a?: CompendiumPosition, b?: CompendiumPosition) =>
  a?.row === b?.row && a?.col === b?.col;
/** The same place: row links carry no anchor, so the row's key and section count too. */
const sameLink = (a: NonNullable<Tooltip['compendium']>, b: NonNullable<Tooltip['compendium']>) =>
  a.gid === b.gid &&
  a.rowKey === b.rowKey &&
  (a.section ?? '') === (b.section ?? '') &&
  samePosition(a.sourceAnchor, b.sourceAnchor) &&
  JSON.stringify(a.cells ?? []) === JSON.stringify(b.cells ?? []);

/** The stage's width for the sheet, from the window (no DOM measuring), in rem. */
function useSheetRoom(phone: boolean) {
  // The window's width and the root font size (UI scale), read again on resize or a scale change.
  const read = () =>
    typeof window === 'undefined'
      ? { width: 1280, rem: 16 }
      : {
          width: window.innerWidth,
          rem: parseFloat(getComputedStyle(document.documentElement).fontSize) || 16,
        };
  const [{ width, rem }, setRoom] = useState(read);
  useEffect(() => {
    const update = () =>
      setRoom((old) => {
        const next = read();
        return next.width === old.width && next.rem === old.rem ? old : next;
      });
    window.addEventListener('resize', update);
    window.addEventListener('clarity-ui-scale', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('clarity-ui-scale', update);
    };
  }, []);
  return useMemo(() => {
    const gutter = phone ? 2 : 2.75;
    // The stage is the window less 1rem each side (up to 96rem); phones are full screen. The
    // desktop scrollbar keeps its gutter.
    const stage = phone ? width / rem : Math.min(96, width / rem - 2);
    return { gutter, available: stage - gutter - (phone ? 0 : 1) - 2 / rem };
  }, [width, rem, phone]);
}

/**
 * The picker's per-tab work for one entry, done ahead on idle (the input-aware idle scheduler):
 * where it opens, the tab's cell map, column tracks, bands, and the markup of the bands its first
 * paint shows. Opening then finds them cached. Returns a cancel function.
 */
export function warmLinkPicker(
  data: CompendiumData,
  category: string,
  name: string,
  link?: Tooltip['compendium'],
) {
  const steps: (() => void)[] = [];
  let tab: CompendiumSheet | undefined;
  let row = 1;
  steps.push(() => {
    const saved = link && resolveCompendiumLink(link, data);
    if (saved && 'row' in saved) {
      tab = saved.tab;
      row = (link?.sourceAnchor ?? saved.row.anchor)?.row ?? saved.row.rowIndex;
      return;
    }
    let remembered: string | null = null;
    try {
      remembered = localStorage.getItem(`clarity-compendium-tab:${category}`);
    } catch {
      // The picker reports an unreadable preference itself when it opens.
    }
    const start = pickerStart(data, category, name, remembered);
    tab = data.tabs.find((entry) => entry.gid === start.gid);
    row = start.row?.anchor?.row ?? 1;
  });
  steps.push(() => tab?.grid && pickerOccupancy(tab));
  steps.push(() => tab?.grid && pickerTracks(tab));
  steps.push(() => tab?.grid && allBands(tab));
  steps.push(() => {
    if (!tab?.grid) return;
    const bands = allBands(tab);
    const at = bandOf(bands, row);
    const columns = pickerTracks(tab).columns;
    for (const band of bands.slice(Math.max(0, at - 3), at + 4))
      pickerGridHtml(tab, band.first, band.last, columns);
  });
  const idle = pickerIdleScheduler(() => {
    steps.shift()?.();
    if (steps.length) idle.schedule();
    else idle.cancel();
  });
  idle.schedule();
  return idle.cancel;
}

export function LinkPicker({
  base,
  name,
  category,
  onLinked,
  onBack,
  onBeforeLinked,
  readOnly = false,
  suggestions,
  sourceLink,
  onReference,
}: {
  base: Tooltip;
  name: string;
  category: string;
  onLinked(): void;
  onBack(): void;
  onBeforeLinked?(link: NonNullable<Tooltip['compendium']>): void;
  readOnly?: boolean;
  suggestions?: CompendiumSuggestion[];
  sourceLink?: Tooltip['compendium'];
  onReference?(match: CompendiumMatch): void;
}) {
  const data = useCompendiumStore((state) => state.data);
  const user = useAuthStore((state) => state.user);
  const hydrated = useDraftStore((state) => state.hydrated);
  const locked = useSaveState((state) => state.locked);
  const mayLink = mayDraftLink(user?.role, !!apiUrl, hydrated, locked);
  const canEdit = !readOnly && (!!onReference || mayLink);
  const preferenceKey = `clarity-compendium-tab:${category}`;
  const initial = useMemo(() => {
    const empty = { gid: '', pick: nothing, target: { row: 1 }, error: null as string | null };
    if (!data) return { ...empty, current: undefined };
    if (sourceLink) {
      const saved = resolveCompendiumLink(sourceLink, data);
      if ('row' in saved) {
        const anchor = sourceLink.sourceAnchor ?? saved.row.anchor;
        const pick: Pick =
          sourceLink.cells?.length && anchor
            ? {
                anchor,
                row: anchorRow(saved.tab, anchor),
                cells: sourceLink.cells.map(({ dRow, dCol }) => ({
                  row: anchor.row + dRow,
                  col: anchor.col + dCol,
                })),
                untouched: false,
                located: true,
              }
            : rowPick(saved.tab, saved.row, data);
        return {
          gid: saved.tab.gid,
          pick,
          target: { row: anchor?.row ?? saved.row.rowIndex, col: anchor?.col },
          error: null,
          current: { tab: saved.tab, row: saved.row },
        };
      }
      if (data.tabs.some((tab) => tab.gid === sourceLink.gid))
        return { ...empty, gid: sourceLink.gid, current: undefined };
    }
    let remembered: string | null = null;
    let error: string | null = null;
    try {
      remembered = localStorage.getItem(preferenceKey);
    } catch (problem) {
      error = `Cannot read remembered tab: ${errorMessage(problem)}`;
    }
    const start = pickerStart(data, category, name, remembered);
    const tab = data.tabs.find((entry) => entry.gid === start.gid);
    return {
      gid: start.gid,
      pick: tab && start.exact ? rowPick(tab, start.exact, data) : nothing,
      target: start.row?.anchor
        ? { row: start.row.anchor.row, col: start.row.anchor.col }
        : { row: tab ? pickerOccupancy(tab).firstRow : 1 },
      error,
      current: undefined,
    };
  }, [data, name, category, preferenceKey, sourceLink]);
  const [initialized, setInitialized] = useState(initial);
  const [gid, setGid] = useState(initial.gid);
  const [pick, setPick] = useState(initial.pick);
  const [target, setTarget] = useState<PickerTarget>(initial.target);
  const [cursor, setCursor] = useState<CompendiumPosition | undefined>(initial.pick.anchor);
  const [error, setError] = useState<string | null>(initial.error);
  const [preview, setPreview] = useState(false);
  // Whole tab (opt-in): off on every open, never remembered.
  const [whole, setWhole] = useState(false);
  if (initialized !== initial) {
    // Reconcile a reopened picker for another entry before committing a stale sheet.
    setInitialized(initial);
    setGid(initial.gid);
    setPick(initial.pick);
    setTarget(initial.target);
    setCursor(initial.pick.anchor);
    setError(initial.error);
    setPreview(false);
  }
  const updateDraft = useDraftStore((state) => state.updateDraft);
  const phone = useMedia(phoneQuery);
  const room = useSheetRoom(phone);
  const tab = data?.tabs.find((entry) => entry.gid === gid);
  const widths = useMemo(
    () => (tab?.grid ? pickerColumnWidths(pickerTracks(tab), room.available, phone) : []),
    [tab, room.available, phone],
  );
  const wide = widths.reduce((sum, value) => sum + value, 0) > room.available + 0.05;
  const hints = useMemo(
    () => (data ? (suggestions ?? categorySuggestions(data, category, name)) : []),
    [data, suggestions, category, name],
  );

  // What the pick would link, and whether that resolves uniquely.
  const nameRow = tab && pick.anchor ? anchorRow(tab, pick.anchor) : undefined;
  const { match, resolved, accepted } = useMemo(() => {
    if (!tab || !data || !pick.anchor || !nameRow) return {};
    let match: CompendiumMatch | undefined;
    if (pick.untouched && pick.row) match = { tab, row: pick.row };
    else if (pick.cells.length) {
      const offsets = pick.cells.map((cell) => ({
        dRow: cell.row - pick.anchor!.row,
        dCol: cell.col - pick.anchor!.col,
      }));
      const cell = selectCompendiumCells(tab, pick.anchor, offsets);
      if (cell) match = { tab, row: { ...nameRow, cell }, cells: offsets };
    }
    const resolved = match && confirmedCompendiumMatch(match, data);
    return { match, resolved, accepted: resolved && snapshotCompendium(resolved) };
  }, [tab, data, pick, nameRow]);
  const unchanged = !!accepted && !!sourceLink && sameLink(accepted, sourceLink);
  const canLink = canEdit && !!accepted && !unchanged;

  // Whole tab off: back to the rows around the cursor (or the pick).
  const wholeOff = useRef(() => {});
  wholeOff.current = () => {
    if (!whole) return;
    setWhole(false);
    const at = cursor ?? pick.anchor;
    setTarget(at ? { row: at.row, col: at.col } : { ...target });
  };

  const section = useRef<HTMLElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const focusSheet = () =>
    section.current
      ?.querySelector<HTMLElement>('[data-picker-sheet]')
      ?.focus({ preventScroll: true });
  // Focus starts in the sheet, so Enter links a preselected row at once: the stage focuses it
  // after showModal (on mount the dialog is still closed, so a focus here only forced a style
  // pass inside the route's commit).
  // Esc closes the linked-text preview before the stage goes Back.
  // Whether the preview is shown (set below, once its cells are known).
  const previewRef = useRef(false);
  useEffect(() => {
    const dialog = section.current?.closest('dialog');
    if (!dialog) return;
    const escape = (event: Event) => {
      if (!previewRef.current) return;
      event.preventDefault();
      setPreview(false);
    };
    dialog.addEventListener('pickerstage:escape', escape);
    // Whole tab is per open: closing the stage turns it off, as its button does.
    const closed = () => wholeOff.current();
    dialog.addEventListener('close', closed);
    return () => {
      dialog.removeEventListener('pickerstage:escape', escape);
      dialog.removeEventListener('close', closed);
    };
  }, []);

  function link() {
    if (!canLink || !match || !accepted) return;
    if (onReference) onReference(match);
    else {
      onBeforeLinked?.(accepted);
      updateDraft(base, (tooltip) => ({ ...tooltip, compendium: accepted }));
    }
    try {
      localStorage.setItem(preferenceKey, match.tab.gid);
    } catch (problem) {
      setError(`Selection recorded, but cannot remember tab: ${errorMessage(problem)}`);
    }
    onLinked();
  }
  const linkRef = useRef(link);
  linkRef.current = link;

  const toggle = (position: CompendiumPosition) =>
    setPick((old) => {
      const index = old.cells.findIndex((cell) => samePosition(cell, position));
      if (index < 0 && old.cells.length >= cellLimit) return old;
      return {
        ...old,
        untouched: false,
        cells: index >= 0 ? old.cells.filter((_, at) => at !== index) : [...old.cells, position],
      };
    });
  const nameAt = (position: CompendiumPosition) => {
    if (!tab) return;
    const parsed = tab.rows.find((row) => samePosition(row.anchor, position));
    setPick(
      parsed && data
        ? rowPick(tab, parsed, data)
        : { anchor: position, cells: [], untouched: false, located: true },
    );
  };
  const onCell = useCallback(
    (position: CompendiumPosition, kind: PickerCellKey) => {
      setCursor(position);
      if (!canEdit || !tab) return;
      if (kind === 'pick' || kind === 'name') nameAt(position);
      else toggle(position);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canEdit, tab],
  );
  const cursorRef = useRef(cursor);
  cursorRef.current = cursor;
  const onKey = useCallback(
    (kind: PickerCellKey | 'toggle') => {
      if (kind === 'link') return linkRef.current();
      const at = cursorRef.current;
      if (!at || !canEdit || !tab) return;
      const isName = pickerOccupancy(tab).names.has(`${at.row}:${at.col}`);
      if (kind === 'name' || (kind === 'toggle' && isName)) nameAt(at);
      else toggle(at);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [canEdit, tab],
  );
  const onCursor = useCallback((position: CompendiumPosition, remount?: boolean) => {
    setCursor(position);
    if (remount) setTarget({ row: position.row, col: position.col });
  }, []);

  const goTo = (row: CompendiumRow | undefined, picked?: boolean) => {
    if (!tab || !row?.anchor) return;
    if (picked && canEdit && data) setPick(rowPick(tab, row, data));
    setTarget({ row: row.anchor.row, col: row.anchor.col });
    setCursor(row.anchor);
    focusSheet();
  };
  const showTab = (next: string, keepFocus = false) => {
    const sheet = data?.tabs.find((entry) => entry.gid === next);
    setGid(next);
    setPick(nothing);
    setCursor(undefined);
    setTarget({ row: sheet ? pickerOccupancy(sheet).firstRow : 1 });
    if (!keepFocus) focusSheet();
  };

  if (!data) return null;
  const tabs = data.tabs.filter((entry) => entry.rows.length || entry.grid?.length);
  // An untouched row shows what its link resolves to (every part of a multipart row).
  const location =
    match && tab
      ? matchLocation(pick.untouched && resolved ? resolved : match, data)
      : tab && pick.anchor
        ? (() => {
            const cell = compendiumCellAt(tab, pick.anchor!);
            return cell
              ? cellLocation(tab, {
                  row: cell.row,
                  col: cell.col,
                  rows: cell.rowSpan ?? 1,
                  cols: cell.colSpan ?? 1,
                })
              : undefined;
          })()
        : undefined;
  const count = pick.cells.length;
  // The linked text is the draft's own snapshot (a multipart row keeps its part headings).
  const previewCell =
    count > 1 && tab && pick.anchor
      ? (accepted?.snapshot ??
        selectCompendiumCells(
          tab,
          pick.anchor,
          pick.cells.map((cell) => ({
            dRow: cell.row - pick.anchor!.row,
            dCol: cell.col - pick.anchor!.col,
          })),
        ))
      : undefined;
  // The preview closes when its cells go (Clear, or down to one cell); only a shown one takes Esc.
  if (preview && !previewCell) setPreview(false);
  previewRef.current = preview && !!previewCell;
  const duplicates =
    match && !accepted && tab && nameRow
      ? tab.rows.filter(
          (row) => row.anchor && pickerRowDetail(row).name === pickerRowDetail(nameRow).name,
        )
      : [];
  const readOnlyReason = canEdit
    ? undefined
    : readOnly
      ? 'Linking is not available right now.'
      : locked
        ? 'Finish or cancel the open save review first.'
        : 'Sign in as an editor to link.';
  const verb = onReference ? 'Use as reference' : sourceLink ? 'Relink' : 'Link';
  const cursorCell = cursor && tab ? compendiumCellAt(tab, cursor) : undefined;
  return (
    <section
      ref={section}
      className={styles.picker}
      aria-label="Link a Compendium row"
      data-sheet-pending={false}
      onKeyDown={(event) => {
        const typing = (event.target as HTMLElement).closest('input, select, textarea');
        if (event.key === '/' && !typing) {
          event.preventDefault();
          event.stopPropagation();
          findInput.current?.focus();
        }
      }}
    >
      <header className={styles.title}>
        <button type="button" className={styles.back} onClick={onBack}>
          Back <kbd>Esc</kbd>
        </button>
        <h2>
          {sourceLink ? 'Relink' : 'Link'} {name}
        </h2>
        <button
          type="button"
          className={styles.toggle}
          aria-pressed={whole}
          title="Show every row of this tab instead of the rows around the pick"
          onClick={() => (whole ? wholeOff.current() : setWhole(true))}
        >
          Whole tab
        </button>
        <div className={styles.nav}>
          <select
            aria-label="Compendium tab"
            value={gid}
            onChange={(event) => showTab(event.target.value, true)}
          >
            {tabs.map((entry) => (
              <option key={entry.gid} value={entry.gid}>
                {entry.name}
              </option>
            ))}
          </select>
          <PickerFind
            data={data}
            tab={tab}
            category={category}
            suggestions={hints}
            current={initial.current}
            inputRef={findInput}
            onName={(row) => goTo(row, true)}
            onCell={(entry) => {
              setTarget({ row: entry.row, col: entry.col });
              setCursor({ row: entry.row, col: entry.col });
              focusSheet();
            }}
            onSection={(row) => goTo(row)}
            onSuggestion={(hint) => {
              const sheet = data.tabs.find((entry) => entry.gid === hint.gid);
              if (!sheet) return;
              if (sheet.gid !== gid) showTab(sheet.gid);
              const row = suggestionAnchor(sheet, hint);
              if (row?.anchor) {
                setTarget({ row: row.anchor.row, col: row.anchor.col });
                setCursor(row.anchor);
              }
              focusSheet();
            }}
            onCurrent={() => {
              setGid(initial.gid);
              setPick(initial.pick);
              setTarget({ ...initial.target });
              setCursor(initial.pick.anchor);
              focusSheet();
            }}
            onTab={(next) => showTab(next, true)}
          />
        </div>
      </header>
      {error && <InlineAlert>{plainError(error)}</InlineAlert>}
      {tab?.grid?.length ? (
        <PickerGrid
          tab={tab}
          widths={widths}
          gutter={room.gutter}
          wide={wide}
          target={target}
          anchor={pick.anchor}
          cells={pick.cells}
          cursor={cursor}
          label={`${tab.name} sheet`}
          whole={whole}
          onCell={onCell}
          onCursor={onCursor}
          onKey={onKey}
        />
      ) : (
        <p className={styles.noGrid}>This tab has no cell data. Refresh the Compendium data.</p>
      )}
      <footer className={styles.confirm}>
        <div className={styles.summary} aria-live="polite">
          {pick.anchor && nameRow ? (
            <>
              <strong className={styles.picked}>{nameRow.name}</strong>
              {location && <SourceRef location={location} />}
              {pick.untouched && !pick.located ? (
                <span className={styles.meta}>Cells not located; links the row by name.</span>
              ) : (
                <span className={styles.meta}>
                  {count} {count === 1 ? 'cell' : 'cells'}
                  {previewCell && (
                    <>
                      {' · '}
                      <button
                        type="button"
                        className={styles.quiet}
                        aria-expanded={preview}
                        onClick={() => setPreview((open) => !open)}
                      >
                        Preview
                      </button>
                    </>
                  )}
                </span>
              )}
              {unchanged && <span className={styles.tag}>Current link</span>}
              {preview && previewCell && (
                <div className={styles.preview} role="dialog" aria-label="Linked text">
                  <p className={styles.meta}>Linked text, in the order picked</p>
                  <div className={styles.previewText}>
                    <RichCell cell={previewCell} links={false} />
                  </div>
                </div>
              )}
            </>
          ) : (
            <span className={styles.meta}>
              {readOnlyReason ?? 'Nothing picked. Click a name cell in the sheet, or find one.'}
              {canEdit && cursorCell && (
                <>
                  {' '}
                  <button
                    type="button"
                    className={styles.quiet}
                    onClick={() => cursor && nameAt(cursor)}
                  >
                    Use{' '}
                    {regionRange({
                      row: cursorCell.row,
                      col: cursorCell.col,
                      rows: cursorCell.rowSpan ?? 1,
                      cols: cursorCell.colSpan ?? 1,
                    })}{' '}
                    as name
                  </button>
                </>
              )}
            </span>
          )}
          {match && !accepted && (
            <InlineAlert>
              {duplicates.length > 1
                ? `“${nameRow!.name}” is in this tab ${duplicates.length === 2 ? 'twice' : `${duplicates.length} times`} (${duplicates
                    .map((row) => regionRange({ ...row.anchor!, rows: 1, cols: 1 }))
                    .join(', ')}), so it cannot identify a row. Pick a name cell that is unique.`
                : 'This selection cannot be resolved uniquely. Pick a nearby unique name cell.'}
            </InlineAlert>
          )}
          {pick.anchor && readOnlyReason && <span className={styles.meta}>{readOnlyReason}</span>}
        </div>
        <span className={styles.hint}>
          {onReference
            ? 'Records a local reference only.'
            : unchanged
              ? 'Pick different cells to relink.'
              : 'Linking drafts a link. Save as usual.'}
        </span>
        <button
          type="button"
          disabled={!canEdit || (!count && !pick.anchor)}
          onClick={() =>
            setPick((old) => (old.cells.length ? { ...old, cells: [], untouched: false } : nothing))
          }
        >
          Clear
        </button>
        <button type="button" className={styles.primary} disabled={!canLink} onClick={link}>
          {verb} <kbd aria-hidden="true">⏎</kbd>
        </button>
      </footer>
    </section>
  );
}
