import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type {
  CompendiumData,
  CompendiumGridCell,
  CompendiumRow,
  CompendiumSheet,
} from '@clarity/core';
import { When } from '../../ui/When';
import { pickerRows } from './pickerRows';
import { pickerOccupancy } from './pickerGridMarkup';
import { isPickerSeparator } from './pickerSeparators';
import { regionRange, sectionLabel } from './sourceLocation';
import type { CompendiumSuggestion } from './suggestions';
import styles from './PickerStage.module.scss';

/** Results the list renders at most. */
const shownResults = 50;

type Item = {
  key: string;
  group: string;
  label: ReactNode;
  meta?: ReactNode;
  address?: string;
  run(): void;
};

const addressOf = (entry: CompendiumGridCell) =>
  regionRange({
    row: entry.row,
    col: entry.col,
    rows: entry.rowSpan ?? 1,
    cols: entry.colSpan ?? 1,
  });

type CellText = { entry: CompendiumGridCell; lower: string; name: boolean };
const cellTexts = new WeakMap<CompendiumSheet, CellText[]>();
/** A tab's cell text, lower-cased once per tab on first use. */
function textsOf(tab: CompendiumSheet) {
  let texts = cellTexts.get(tab);
  if (!texts) {
    const { names } = pickerOccupancy(tab);
    texts = (tab.grid ?? [])
      .filter((entry) => entry.cell.plain.trim() && !isPickerSeparator(entry.cell))
      .map((entry) => ({
        entry,
        lower: entry.cell.plain.toLowerCase(),
        name: names.has(`${entry.row}:${entry.col}`),
      }));
    cellTexts.set(tab, texts);
  }
  return texts;
}

/** The line of `plain` holding the match, with the match underlined. */
function matchLine(plain: string, lower: string, query: string) {
  const at = lower.indexOf(query);
  const start = plain.lastIndexOf('\n', at) + 1;
  const end = plain.indexOf('\n', at);
  const line = plain.slice(start, end < 0 ? undefined : end);
  const from = at - start;
  return (
    <>
      {line.slice(0, from)}
      <u>{line.slice(from, from + query.length)}</u>
      {line.slice(from + query.length)}
    </>
  );
}

/**
 * Find in sheet: one field. Empty and focused it lists places to jump to (current link,
 * suggestions, the tab's sections); typing lists names, text in cells, and other tabs with
 * their match counts (counted in a follow-up task, so typing never waits on them).
 */
export function PickerFind({
  data,
  tab,
  category,
  suggestions,
  current,
  inputRef,
  onName,
  onCell,
  onSection,
  onSuggestion,
  onCurrent,
  onTab,
}: {
  data: CompendiumData;
  tab: CompendiumSheet | undefined;
  category: string;
  suggestions: CompendiumSuggestion[];
  /** The entry's current link (relink only). */
  current?: { tab: CompendiumSheet; row: CompendiumRow };
  inputRef: RefObject<HTMLInputElement>;
  onName(row: CompendiumRow): void;
  onCell(entry: CompendiumGridCell): void;
  onSection(row: CompendiumRow): void;
  onSuggestion(hint: CompendiumSuggestion): void;
  onCurrent(): void;
  onTab(gid: string): void;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const trimmed = query.trim().toLowerCase();
  // Every tab's count for the query, once per query: switching to another tab with the same
  // query shows the rest at once, so the list does not shift while it is open.
  const [others, setOthers] = useState<{ query: string; counts: [string, number][] }>({
    query: '',
    counts: [],
  });
  useEffect(() => {
    if (!trimmed) return;
    // After the open tab's results paint (the next frame), then one tab per task.
    const counts: [string, number][] = [];
    let index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const step = () => {
      const other = data.tabs[index++];
      if (!other) return setOthers({ query: trimmed, counts });
      if (other.grid?.length) {
        const count = textsOf(other).filter((text) => text.lower.includes(trimmed)).length;
        if (count) counts.push([other.gid, count]);
      }
      timer = setTimeout(step, 0);
    };
    const frame = requestAnimationFrame(() => (timer = setTimeout(step, 0)));
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [data, trimmed]);

  // Results run the picker's current handlers (permissions and locks can change while a list is
  // shown); the list itself is rebuilt only when what it shows changes.
  const handlers = useRef({ onName, onCell, onSection, onSuggestion, onCurrent, onTab });
  handlers.current = { onName, onCell, onSection, onSuggestion, onCurrent, onTab };
  const items = useMemo(() => {
    const list: Item[] = [];
    if (!tab) return list;
    if (!trimmed) {
      if (current)
        list.push({
          key: 'current',
          group: 'Current link',
          label: current.row.name,
          meta: [current.tab.name, sectionLabel(current.row.section)].filter(Boolean).join(' · '),
          run: () => handlers.current.onCurrent(),
        });
      suggestions.forEach((hint, index) => {
        const where = data.tabs.find((entry) => entry.gid === hint.gid);
        list.push({
          key: `hint:${index}`,
          group: 'Suggested for this item',
          label: [where?.name ?? 'Removed sheet tab', hint.section && sectionLabel(hint.section)]
            .filter(Boolean)
            .join(' · '),
          meta: hint.rationale,
          run: () => handlers.current.onSuggestion(hint),
        });
      });
      const seen = new Set<string>();
      for (const row of tab.rows) {
        if (!row.section || seen.has(row.section)) continue;
        seen.add(row.section);
        list.push({
          key: `section:${row.section}`,
          group: `Sections in ${tab.name}`,
          label: sectionLabel(row.section),
          address: row.anchor ? `${regionRange({ ...row.anchor, rows: 1, cols: 1 })}` : undefined,
          run: () => handlers.current.onSection(row),
        });
      }
      return list.slice(0, shownResults);
    }
    for (const row of pickerRows(tab, category, query, '').rows) {
      if (list.length >= shownResults) break;
      list.push({
        key: `name:${row.rowIndex}:${row.anchor?.col}`,
        group: 'Names',
        label: row.name,
        meta: sectionLabel(row.section),
        address: row.anchor ? regionRange({ ...row.anchor, rows: 1, cols: 1 }) : undefined,
        run: () => handlers.current.onName(row),
      });
    }
    for (const text of textsOf(tab)) {
      if (list.length >= shownResults) break;
      if (text.name || !text.lower.includes(trimmed)) continue;
      list.push({
        key: `cell:${text.entry.row}:${text.entry.col}`,
        group: 'Text in cells',
        label: matchLine(text.entry.cell.plain, text.lower, trimmed),
        address: addressOf(text.entry),
        run: () => handlers.current.onCell(text.entry),
      });
    }
    if (others.query === trimmed)
      for (const [gid, count] of others.counts) {
        if (gid === tab.gid) continue;
        list.push({
          key: `tab:${gid}`,
          group: 'Other tabs',
          label: data.tabs.find((entry) => entry.gid === gid)?.name,
          address: `${count} ${count === 1 ? 'cell' : 'cells'}`,
          run: () => handlers.current.onTab(gid),
        });
      }
    return list;
  }, [tab, data, category, query, trimmed, others, suggestions, current]);
  const shown = open && (items.length > 0 || !!trimmed);
  const index = Math.min(active, Math.max(0, items.length - 1));

  // Esc closes the list first (the stage hands it Escape before going Back).
  const box = useRef<HTMLDivElement>(null);
  const openRef = useRef(shown);
  openRef.current = shown;
  useEffect(() => {
    const dialog = box.current?.closest('dialog');
    if (!dialog) return;
    const escape = (event: Event) => {
      if (!openRef.current) return;
      event.preventDefault();
      setOpen(false);
      setActive(0);
    };
    dialog.addEventListener('pickerstage:escape', escape);
    return () => dialog.removeEventListener('pickerstage:escape', escape);
  }, []);

  // A keyboard move keeps the active result in the list's view (the list scrolls, nothing else).
  const reveal = (at: number) => {
    const list = document.getElementById(`${id}-list`);
    const option = document.getElementById(`${id}-${at}`);
    if (!list || !option) return;
    const box = list.getBoundingClientRect(),
      row = option.getBoundingClientRect();
    if (row.top < box.top) list.scrollTop -= box.top - row.top;
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
  };
  const choose = (item: Item) => {
    // Another tab keeps the query and the list; everything else returns to the sheet.
    if (!item.key.startsWith('tab:')) setOpen(false);
    setActive(0);
    item.run();
  };
  let group = '';
  return (
    <div ref={box} className={styles.find}>
      <input
        ref={inputRef}
        type="search"
        role="combobox"
        aria-label="Find in sheet"
        aria-expanded={shown}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={shown && items.length ? `${id}-${index}` : undefined}
        placeholder="Find in sheet"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            const next = shown ? Math.min(items.length - 1, index + 1) : 0;
            setActive(next);
            reveal(next);
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            const next = Math.max(0, index - 1);
            setActive(next);
            reveal(next);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            if (shown && items[index]) choose(items[index]);
          }
        }}
      />
      <kbd aria-hidden="true">/</kbd>
      {shown && (
        <div id={`${id}-list`} role="listbox" aria-label="Find results" className={styles.results}>
          {items.map((item, at) => {
            const heading = item.group !== group;
            group = item.group;
            return (
              <div key={item.key} role="presentation">
                {heading && (
                  <div role="presentation" className={styles.group}>
                    {item.group}
                  </div>
                )}
                <div
                  id={`${id}-${at}`}
                  role="option"
                  aria-selected={at === index}
                  className={styles.result}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    choose(item);
                  }}
                  onMouseEnter={() => setActive(at)}
                >
                  <span className={styles.resultLabel}>{item.label}</span>
                  {item.meta && <span className={styles.resultMeta}>{item.meta}</span>}
                  {item.address && <span className={styles.resultAddress}>{item.address}</span>}
                </div>
              </div>
            );
          })}
          {trimmed && !items.length && <p className={styles.group}>No matches in {tab?.name}.</p>}
          {!trimmed && (
            <p className={styles.fetched}>
              Sheet data from <When value={data.fetchedAt} />
            </p>
          )}
        </div>
      )}
    </div>
  );
}
