import { languages } from '../../../../../../packages/core/src/languageCodes';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { languageLabel } from '../../../languageLabels';
import { plainError } from '../../../services/httpError';
import { focusOnOpen } from '../../../ui/focus';
import { InlineAlert } from '../../../ui/InlineAlert';
import { phoneQuery, touchQuery, useMedia } from '../../../ui/useMedia';
import { afterPaint, FinderIcon } from '../../navigation/FinderIcon';
import { FinderPickerView, type PickerSection } from '../../navigation/FinderPickerView';
import {
  FinderField,
  FinderFrame,
  FinderHint,
  FinderListButton,
  FinderListbox,
  FinderOptionView,
  FinderVirtualRows,
} from '../../navigation/FinderView';
import { finderActiveIndex, finderWindow, retainedFinderRows } from '../../navigation/finderWindow';
import { finderCategoryId, groupingLabels, groupings } from '../../navigation/finderCategories';
import { finderRowsWidth, useFinderPopupWidth } from '../../navigation/useFinderPopupWidth';
import finder from '../../navigation/TooltipFinder.module.scss';
import { browserLang, readDraft, recentItems } from './draft';
import { ReportExample } from './ReportExample';
import { useReportBase } from './feedbackRoutes';
import {
  finderSections,
  fold,
  pickerEntries,
  pickerHashIndex,
  searchEntries,
  type Entry,
} from './feedbackFinderCatalog';
import {
  finderProjectionAsset,
  type FinderProjection,
  type ProjectedRow,
} from './finderProjection';
import { reportCatalog } from './catalogCache';
import { useReportIcons } from './reportIcons';
import styles from './ReportPage.module.scss';

export { pickerEntries, searchEntries } from './feedbackFinderCatalog';

interface Row extends Entry {
  id: string;
  context: string;
  /** The category of a row whose context names its weapon or activity. */
  under?: string;
}

async function loadFinder() {
  const [catalog, projection] = await Promise.all([
    reportCatalog(),
    fetch(`./${finderProjectionAsset}`)
      .then((response) => {
        if (response.ok && response.headers.get('content-type')?.includes('application/json'))
          return response.json() as Promise<FinderProjection>;
      })
      .catch(() => undefined),
  ]);
  const entries = pickerEntries(catalog);
  return {
    entries: new Map(entries.map((entry) => [entry.hash, entry])),
    byHash: pickerHashIndex(catalog, entries),
    sections: finderSections(entries, catalog, projection),
  };
}

/**
 * The Category, group, and Find picker. On an item's page (`embedded`) it stays above the form so
 * the next entry is one pick away: its category and group travel with the item URL, and its search
 * text stays local (the form reads `q` as a quote to mark).
 */
export function ReportPicker({
  embedded = false,
  typed,
}: {
  embedded?: boolean;
  /** Keeps an embedded picker's search text while the page moves it to another place. */
  typed?: { current: string };
}) {
  const base = useReportBase();
  const [params, setParams] = useSearchParams();
  const [localQuery, setLocalQuery] = useState(typed?.current ?? '');
  const navigate = useNavigate();
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof loadFinder>>>();
  const [failed, setFailed] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [expanded, setOpen] = useState(() => !embedded && Boolean(params.get('q')));
  const open = Boolean(catalog) && expanded;
  const [active, setActive] = useState(0);
  const [viewport, setViewport] = useState({ top: 0, height: 416, rowHeight: 28 });
  const phone = useMedia(phoneQuery);
  const touch = useMedia(touchQuery);
  const variant = phone ? 'sheet' : 'bar';
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const query = embedded ? localQuery : (params.get('q') ?? '');
  const lang = params.get('lang') ?? browserLang();
  const category = finderCategoryId(params.get('category') ?? '');
  const section = catalog?.sections.find(({ id }) => id === category);
  const group = section?.groups?.find(({ id }) => id === params.get('group'));
  // The open item, above its form: the closed field names it, and the open list marks it.
  // An old link to an enhanced variant or alias resolves to its single picker row.
  const { hash: openHash } = useParams();
  const rawCurrent = embedded && openHash ? Number(openHash) : undefined;
  const current =
    rawCurrent === undefined ? undefined : (catalog?.byHash.get(rawCurrent) ?? rawCurrent);
  const currentEntry = current === undefined ? undefined : catalog?.entries.get(current);
  useReportIcons(catalog, section, open, embedded);
  // The second dropdown's row is there before the catalog is. Above a form it also stays when the
  // catalog has no groups (it is newer than this site), so the form below never moves.
  const grouping =
    (embedded || !catalog) && Object.hasOwn(groupings, category)
      ? groupingLabels[groupings[category]]
      : undefined;
  const groupLabel = section?.groupLabel ?? grouping?.group;
  useEffect(() => {
    if (typed) typed.current = localQuery;
  }, [typed, localQuery]);
  const scope = `${section?.id ?? ''}:${group?.id ?? ''}`;

  useEffect(() => {
    let live = true;
    afterPaint(() => {
      if (!live) return;
      loadFinder().then(
        (value) => live && setCatalog(value),
        (error: unknown) =>
          // A request that never reached the server has only the browser's own wording.
          live &&
          setFailed(error instanceof TypeError ? 'Check your connection.' : plainError(error)),
      );
    });
    return () => {
      live = false;
    };
  }, [attempt]);

  const categories = useMemo<PickerSection[]>(() => {
    const byHeading = new Map<string, PickerSection>();
    for (const item of catalog?.sections ?? []) {
      const heading = byHeading.get(item.heading) ?? { label: item.heading, options: [] };
      heading.options.push({ id: item.id, label: item.label });
      byHeading.set(item.heading, heading);
    }
    return [{ options: [{ id: '', label: 'All categories' }] }, ...byHeading.values()];
  }, [catalog]);
  const groups: PickerSection[] = section?.groups
    ? [{ options: [{ id: '', label: section.allLabel! }, ...section.groups] }]
    : [];
  const { rows, reach } = useMemo((): { rows: Row[]; reach?: 'group' | 'categories' } => {
    if (!open || !catalog) return { rows: [] };
    const adapt = (row: ProjectedRow, sectionName: string, groupId = ''): Row => {
      const entry = catalog.entries.get(row.hash)!;
      const name = row.name ?? entry.name;
      const context = groupId
        ? [sectionName, row.context].filter(Boolean).join(' · ')
        : (row.context ?? sectionName);
      return {
        ...entry,
        id: `${row.hash}:${groupId}`,
        name,
        icon: row.icon ?? entry.icon,
        context,
        key: [fold(name), entry.key, fold(context), String(row.hash)].join(' '),
      };
    };
    const within = (own: typeof section, only: typeof group): Row[] => {
      if (only) return only.rows.map((row) => adapt(row, only.label, only.id));
      return (own ? [own] : catalog.sections).flatMap((item) => [
        ...(item.rows ?? []).map((row) => adapt(row, own ? '' : item.label)),
        ...(item.groups ?? []).flatMap(({ id, label, rows }) =>
          rows.map((row) => ({ ...adapt(row, label, id), under: item.label })),
        ),
      ]);
    };
    if (!query.trim()) return { rows: within(section, group) };
    const own = searchEntries(within(section, group), query);
    if (own.length || !section) return { rows: own };
    // Nothing where the search looked: the whole category, then every category.
    if (group) {
      const whole = searchEntries(within(section, undefined), query);
      if (whole.length) return { rows: whole, reach: 'group' };
    }
    const everywhere = searchEntries(within(undefined, undefined), query).map((row) =>
      row.under ? { ...row, context: `${row.context} · ${row.under}` } : row,
    );
    return { rows: everywhere, reach: everywhere.length ? 'categories' : undefined };
  }, [open, catalog, section, group, query]);
  const searched = reach === 'group' ? [group?.label] : [group?.label, section?.label];
  const reachNote =
    reach &&
    `Nothing in ${searched.filter(Boolean).join(' or ')}. From ${
      reach === 'group' ? section?.allLabel?.toLowerCase() : 'all categories'
    }:`;
  const [recent] = useState(recentItems);
  // An item that has left the catalog leaves the list. Keep a visited hash when a saved draft
  // lives under it so notes stay reachable; otherwise collapse old variant hashes to one row.
  const listed = catalog
    ? (() => {
        const byCanonical = new Map<number, { hash: number; entry: Entry; hasDraft: boolean }>();
        for (const hash of recent) {
          const canonical = catalog.byHash.get(hash);
          if (canonical === undefined) continue;
          const entry = catalog.entries.get(canonical);
          if (!entry) continue;
          const hasDraft = Boolean(readDraft(hash));
          const existing = byCanonical.get(canonical);
          if (!existing)
            byCanonical.set(canonical, { hash: hasDraft ? hash : canonical, entry, hasDraft });
          else if (!existing.hasDraft && hasDraft)
            byCanonical.set(canonical, { hash, entry, hasDraft: true });
        }
        return [...byCanonical.values()];
      })()
    : recent.map((hash) => ({ hash, entry: undefined }));
  const target = (hash: number) => {
    const next = new URLSearchParams({ lang });
    if (section) next.set('category', section.id);
    if (group) next.set('group', group.id);
    return `${base}/${hash}?${next}`;
  };
  const select = (hash: number) => {
    setOpen(false);
    setLocalQuery('');
    if (hash === current) return;
    navigate(target(hash));
  };
  const optionId = (row: Row) => `${listId}-${row.id}`;
  const update = ({ q, ...values }: Record<string, string>) => {
    if (embedded && q !== undefined) setLocalQuery(q);
    if (!embedded && q !== undefined) values.q = q;
    if (!Object.keys(values).length) return;
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(values)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );
  };

  const liveRowHeight = () => {
    const rootStyle = getComputedStyle(document.documentElement);
    const rem = parseFloat(rootStyle.fontSize) || 16;
    const large = document.documentElement.dataset.touch === 'large';
    const tap = large ? Math.max(44, 2.75 * rem) : 2.25 * rem;
    return Math.round((touch ? tap : 1.75 * rem) * 64) / 64;
  };
  const measure = () => {
    const element = list.current;
    if (!element) return;
    const rowHeight = liveRowHeight();
    const top = Math.floor(element.scrollTop / rowHeight) * rowHeight;
    const height = element.clientHeight || 416;
    setViewport((previous) =>
      previous.top === top && previous.height === height && previous.rowHeight === rowHeight
        ? previous
        : { top, height, rowHeight },
    );
  };
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
    // The observer reads the committed list and the live scale.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, touch]);
  const onScroll = (element: HTMLUListElement) => {
    setViewport((previous) => {
      const top = Math.floor(element.scrollTop / previous.rowHeight) * previous.rowHeight;
      return previous.top === top ? previous : { ...previous, top };
    });
  };
  // The list opens on the open item: its row is highlighted and in the middle of the view.
  useLayoutEffect(() => {
    if (!open || query.trim() || current === undefined) return;
    const index = rows.findIndex((row) => row.hash === current);
    const element = list.current;
    if (index < 0 || !element) return;
    setActive(index);
    const rowHeight = liveRowHeight();
    element.scrollTop = Math.max(0, (index + 0.5) * rowHeight - element.clientHeight / 2);
    onScroll(element);
    // Only when the list opens: later highlights are the person's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const rewind = () => {
    setActive(0);
    if (list.current) list.current.scrollTop = 0;
  };
  const restart = () => {
    rewind();
    setOpen(true);
  };
  const handleKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
    if (event.key === 'F4' || (event.altKey && event.key === 'ArrowDown')) {
      event.preventDefault();
      setOpen((value) => event.altKey || !value);
      return;
    }
    if (event.altKey) return;
    if (event.key === 'Enter' && open && rows[active]) {
      event.preventDefault();
      select(rows[active].hash);
      return;
    }
    const page = Math.max(1, Math.floor(viewport.height / viewport.rowHeight));
    const next = finderActiveIndex(event.key, active, rows.length, page, !!query || event.shiftKey);
    if (next === undefined && (open || event.key !== 'Enter')) return;
    event.preventDefault();
    if (!open) {
      setOpen(true);
      return;
    }
    if (next === undefined) return;
    const top = next * viewport.rowHeight;
    const element = list.current;
    if (element) {
      element.scrollTop =
        top < element.scrollTop
          ? top
          : Math.max(element.scrollTop, top + viewport.rowHeight - element.clientHeight);
      onScroll(element);
    }
    setActive(next);
  };
  useFinderPopupWidth(root, open && !phone, `${scope}:${!query.trim()}`, () =>
    finderRowsWidth(
      // Rows from outside the scope come while typing, which never changes the width.
      reach ? [] : rows,
      (row) => row.name.length,
      (row) => row.context.length,
    ),
  );
  const virtual = rows.length > retainedFinderRows;
  const range = virtual
    ? finderWindow(rows.length, viewport.rowHeight, viewport.height, viewport.top)
    : { start: 0, end: rows.length };
  const indexes = Array.from(
    { length: range.end - range.start },
    (_, index) => range.start + index,
  );
  if (rows[active] && (active < range.start || active >= range.end)) indexes.push(active);
  const options = indexes.map((index) => {
    const row = rows[index];
    return (
      <FinderOptionView
        key={row.id}
        id={optionId(row)}
        index={index}
        active={index === active}
        current={row.hash === current}
        total={rows.length}
        virtual={virtual}
        rowHeight={viewport.rowHeight}
        twoLine={phone}
        narrow={phone && !!row.context}
        stacked={false}
        global={false}
        name={row.name}
        allCategories={!section || reach === 'categories'}
        enhanced={false}
        tail={row.context}
        onActive={setActive}
        onCommit={() => select(row.hash)}
        icon={<FinderIcon icon={row.icon} />}
      />
    );
  });
  const combo = (
    <div
      className={finder.combo}
      ref={root}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          field.current?.focus({ preventScroll: true });
          setOpen(false);
        }
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <FinderField
        fieldRef={field}
        icon={currentEntry?.icon}
        placeholder={
          catalog || failed ? (open && currentEntry?.name) || 'Find a tooltip' : 'Loading items…'
        }
        disabled={!catalog}
        value={open || query ? query : (currentEntry?.name ?? '')}
        onFocus={(event) => event.currentTarget.select()}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && rows[active] ? optionId(rows[active]) : undefined}
        onClick={() => setOpen(true)}
        indicator={
          <FinderListButton
            open={open}
            onToggle={() => {
              if (!catalog) return;
              setOpen(!open);
              focusOnOpen(field.current, undefined, { preventScroll: true });
            }}
          />
        }
        onChange={(event) => {
          restart();
          update({ q: event.target.value });
        }}
        onKeyDown={handleKey}
      />
      {open && (
        <div className={finder.popup} data-variant={variant}>
          {reachNote && <p className={finder.reach}>{reachNote}</p>}
          <FinderListbox
            listRef={list}
            id={listId}
            tabIndex={-1}
            count={rows.length}
            rowHeight={viewport.rowHeight}
            onScroll={(event) => onScroll(event.currentTarget)}
          >
            {virtual ? (
              <FinderVirtualRows height={rows.length * viewport.rowHeight}>
                {options}
              </FinderVirtualRows>
            ) : (
              options
            )}
          </FinderListbox>
          <FinderHint list={list} activeId={rows[active] && optionId(rows[active])} />
          {!rows.length && <p className={finder.empty}>No tooltips match “{query.trim()}”.</p>}
          {group && rows.length > 0 && !reach && query.trim() && (
            <button
              type="button"
              className={finder.widen}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                restart();
                update({ group: '' });
                field.current?.focus({ preventScroll: true });
              }}
            >
              Search {section?.allLabel?.toLowerCase()}
            </button>
          )}
          {section && rows.length > 0 && reach !== 'categories' && query.trim() && (
            <button
              type="button"
              className={finder.widen}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                restart();
                update({ category: '', group: '' });
                field.current?.focus({ preventScroll: true });
              }}
            >
              Search all categories
            </button>
          )}
        </div>
      )}
      <span role="status" className="sr-only">
        {open
          ? `${reachNote ? `${reachNote} ` : ''}${rows.length} tooltip${rows.length === 1 ? '' : 's'}`
          : ''}
      </span>
    </div>
  );

  return (
    <div className={`${styles.page} ${embedded ? styles.entryPicker : styles.start}`}>
      {!embedded && (
        <div>
          <h1 className={styles.pageTitle}>Report a mistake in a tooltip</h1>
          <p className={styles.lead}>Find the perk, mod, or other item first.</p>
        </div>
      )}
      <div className={embedded ? undefined : styles.startFinder}>
        <FinderFrame variant={variant} feedback>
          <FinderPickerView
            label="Category"
            className={finder.category}
            sections={categories}
            columns={categories.length >= 4}
            value={section?.id ?? ''}
            disabled={!catalog}
            onChange={(category) => {
              rewind();
              setOpen(false);
              update({ category, group: '', q: '' });
            }}
          />
          {groupLabel && (
            <FinderPickerView
              label={groupLabel}
              className={finder.group}
              sections={groups}
              value={group?.id ?? ''}
              disabled={!section?.groups}
              // Blank while the chosen one's name is on its way, never the wrong name.
              empty={!catalog && params.get('group') ? undefined : grouping?.all}
              icons={section?.groups?.some(({ icon }) => !!icon)}
              onChange={(group) => {
                rewind();
                setOpen(false);
                update({ group, q: '' });
              }}
            />
          )}
          {combo}
        </FinderFrame>
        {!embedded && (
          <label className={styles.inline}>
            <span className={styles.label}>Language</span>
            <select
              className={styles.select}
              value={lang}
              onChange={(event) => update({ lang: event.target.value })}
            >
              {languages.map((code) => (
                <option key={code} value={code}>
                  {languageLabel(code)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {failed && (
        <InlineAlert
          onRetry={() => {
            setFailed('');
            setAttempt((value) => value + 1);
          }}
        >
          The item list could not load. {failed}
        </InlineAlert>
      )}
      {!embedded &&
        !(failed && recent.length > 0) &&
        (listed.length > 0 ? (
          <section>
            <h2 className={styles.heading}>Opened recently</h2>
            <ul className={styles.rows}>
              {listed.map(({ hash, entry }) => (
                // The rows keep their place until the names are here.
                <li key={hash}>
                  {entry ? (
                    <Link className={styles.row} to={target(hash)}>
                      {entry.name}
                    </Link>
                  ) : (
                    <span className={styles.row} aria-hidden="true" />
                  )}
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <ReportExample />
        ))}
    </div>
  );
}
