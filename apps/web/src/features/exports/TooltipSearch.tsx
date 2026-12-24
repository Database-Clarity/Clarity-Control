// The export preview searches its file's entries. The partner Tooltips view searches the catalog.
// Sandbox pointers keep their own hash in both.
import { resolveAlias, showcaseId, showcaseName, showcaseTooltipHash } from '@clarity/core';
import type { ExportFile } from '@clarity/export/config';
import {
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useDataStore, type EditorData } from '../../stores/data';
import { scaledPx } from '../../ui/scale';
import { phoneQuery, touchQuery, useMedia } from '../../ui/useMedia';
import { classifiedCategory, editorName, itemFor, navigationGroups } from '../navigation/catalog';
import { FinderIcon } from '../navigation/FinderIcon';
import {
  FinderField,
  FinderFrame,
  FinderHint,
  FinderListbox,
  FinderOptionView,
  FinderVirtualRows,
} from '../navigation/FinderView';
import { finderActiveIndex, finderWindow, retainedFinderRows } from '../navigation/finderWindow';
import { useCategoryIcons } from '../navigation/useCategoryIcons';
import finder from '../navigation/TooltipFinder.module.scss';
import { fold, searchEntries } from '../reports/public/feedbackFinderCatalog';
import type { PreviewClient } from './previewClient';
import type { LiveRef } from './previewCore';
import type { FileTooltip } from './previewWorker';
import styles from './Exports.module.scss';

export interface Pick {
  hash: string;
  name: string;
  detail?: string;
  sandbox?: true;
}

const limit = 40;
export const unpublishedSandbox =
  'Not in the published data yet: sandbox pointers arrive with the production refresh at cut-over.';

const namedSandbox = (hash: string, name: string): Pick => ({
  hash,
  name,
  detail: `Sandbox perk · ${hash}`,
  sandbox: true,
});

export function sandboxOwner(data: EditorData, hash: string) {
  if (data.aliases[hash]?.kind === 'sandbox')
    return itemFor(resolveAlias(Number(hash), data.aliases), data);
}

/** The editor finder groups by editor identity. Export consumers look up the sandbox hash itself. */
function sandboxPick(data: EditorData, hash: string): Pick | undefined {
  const owner = sandboxOwner(data, hash);
  if (owner) return namedSandbox(hash, data.items[hash]?.name ?? editorName(owner));
}

const sandboxIndexes = new WeakMap<EditorData, Pick[]>();
function sandboxPicks(data: EditorData) {
  let picks = sandboxIndexes.get(data);
  if (!picks) {
    picks = [];
    for (const hash of Object.keys(data.aliases)) {
      const pick = sandboxPick(data, hash);
      if (pick) picks.push(pick);
    }
    sandboxIndexes.set(data, picks);
  }
  return picks;
}

/** Reuse the verified snapshot's index for finder results and unresolved deep links. */
export function usePinnedSandboxNames(client: PreviewClient | null, needed: boolean) {
  const [published, setPublished] = useState<{
    client: PreviewClient;
    names: Record<string, string>;
  }>();
  const pinned = published?.client === client ? published.names : undefined;
  useEffect(() => {
    if (!client || !needed || pinned) return;
    let current = true;
    void client.sandboxNames().then(
      (names) => {
        if (current) setPublished({ client, names });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [client, needed, pinned]);
  return pinned;
}

/** The Finder on Exports browses the exact output's entries, with recent matches first. */
export function FileTooltipSearch({
  client,
  fileJson,
  live,
  language,
  current,
  recent,
  lead,
  onPick,
}: {
  client: PreviewClient | null;
  fileJson: string;
  live: LiveRef | null;
  language: string | null;
  current: string | null;
  recent: readonly Pick[];
  lead?: ReactNode;
  onPick(pick: Pick): void;
}) {
  const data = useDataStore((state) => state.data);
  useCategoryIcons(data);
  const phone = useMedia(phoneQuery);
  const touch = useMedia(touchQuery);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [viewport, setViewport] = useState({ top: 0, height: 416, rowHeight: 28 });
  const [loaded, setLoaded] = useState<{
    client: PreviewClient;
    scope: string;
    entries: FileTooltip[] | null;
  }>();
  const scope = `${fileJson}\n${language}\n${JSON.stringify(live)}`;
  const index = loaded?.scope === scope && loaded.client === client ? loaded : undefined;
  useEffect(() => {
    if (!client || !open || index) return;
    let current = true;
    void client.fileTooltips(JSON.parse(fileJson) as ExportFile, live, language).then(
      (entries) => current && setLoaded({ client, scope, entries }),
      () => current && setLoaded({ client, scope, entries: null }),
    );
    return () => {
      current = false;
    };
  }, [client, fileJson, index, language, live, open, scope]);

  const entries = useMemo(() => {
    const recency = new Map(recent.map(({ hash }, index) => [hash, index]));
    return (index?.entries ?? [])
      .map((entry) => {
        const { hash, sandbox } = entry;
        const item = data && itemFor(Number(hash), data);
        const owner = data && (item ?? sandboxOwner(data, hash));
        const name = item
          ? editorName(item)
          : (entry.name ?? (hash === showcaseId ? showcaseName : `Hash ${hash}`));
        const category = sandbox
          ? 'Sandbox perk'
          : data && owner && classifiedCategory(owner, data)?.label;
        const detail = category ? `${category} · ${hash}` : hash;
        const key = fold(
          [name, detail, entry.name, owner?.itemName, owner?.itemHash, owner?.setName].join(' '),
        );
        return { ...entry, name, detail, icon: owner?.icon, key };
      })
      .sort((a, b) => {
        const first = recency.get(a.hash) ?? Infinity;
        const second = recency.get(b.hash) ?? Infinity;
        return first === second ? a.name.localeCompare(b.name) : first - second;
      });
  }, [data, index, recent]);
  const rows = useMemo(() => {
    const search = query.trim();
    if (!search) return entries;
    const exact = entries.find((entry) => entry.hash === search);
    const matches = searchEntries(entries, search, entries.length);
    return exact ? [exact, ...matches.filter((entry) => entry !== exact)] : matches;
  }, [entries, query]);
  const selected = Math.min(active, Math.max(0, rows.length - 1));
  const optionId = (hash: string) => `${listId}-${hash}`;
  const selectedId = rows[selected] && optionId(rows[selected].hash);

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    const measure = () => {
      const large = document.documentElement.dataset.touch === 'large';
      const tap = large ? Math.max(44, scaledPx(44)) : scaledPx(36);
      const rowHeight = Math.round((touch ? tap : scaledPx(28)) * 64) / 64;
      const height = element.clientHeight || 416;
      setViewport((previous) =>
        previous.height === height && previous.rowHeight === rowHeight
          ? previous
          : { ...previous, height, rowHeight },
      );
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  }, [open, touch]);

  const move = (next: number) => {
    const { height, rowHeight } = viewport;
    const element = list.current;
    if (element) {
      const top = next * rowHeight;
      element.scrollTop =
        top < element.scrollTop ? top : Math.max(element.scrollTop, top + rowHeight - height);
    }
    setActive(next);
  };
  const reset = () => {
    if (list.current) list.current.scrollTop = 0;
    setViewport((previous) => (previous.top ? { ...previous, top: 0 } : previous));
    setActive(0);
  };
  useLayoutEffect(() => {
    reset();
  }, [scope]);
  const show = () => {
    if (open) return;
    if (index?.entries === null) setLoaded(undefined);
    reset();
    setOpen(true);
  };
  const choose = ({ hash, name, detail, sandbox }: Pick) => {
    onPick({ hash, name, detail, sandbox });
    setQuery('');
    reset();
    setOpen(false);
  };
  const handleKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setQuery('');
      reset();
      setOpen(false);
      return;
    }
    if (event.key === 'F4' || (event.altKey && event.key === 'ArrowDown')) {
      event.preventDefault();
      if (open && !event.altKey) setOpen(false);
      else show();
      return;
    }
    if (event.altKey) return;
    const page = Math.max(1, Math.floor(viewport.height / viewport.rowHeight));
    const next = finderActiveIndex(event.key, selected, rows.length, page, Boolean(query));
    if (next === undefined && event.key !== 'Enter') return;
    event.preventDefault();
    if (!open) show();
    else if (event.key === 'Enter' && rows[selected]) choose(rows[selected]);
    else if (next !== undefined && rows.length) move(next);
  };
  const virtual = rows.length > retainedFinderRows;
  const range = virtual
    ? finderWindow(rows.length, viewport.rowHeight, viewport.height, viewport.top)
    : { start: 0, end: rows.length };
  const indexes = Array.from(
    { length: range.end - range.start },
    (_, offset) => range.start + offset,
  );
  if (rows[selected] && (selected < range.start || selected >= range.end)) indexes.push(selected);
  const options =
    open &&
    indexes.map((at) => {
      const row = rows[at];
      return (
        <FinderOptionView
          key={row.hash}
          id={optionId(row.hash)}
          index={at}
          active={at === selected}
          current={row.hash === current}
          total={rows.length}
          virtual={virtual}
          rowHeight={viewport.rowHeight}
          twoLine={phone}
          narrow={phone}
          stacked={false}
          global={false}
          name={row.name}
          allCategories
          enhanced={false}
          tail={row.detail}
          icon={<FinderIcon icon={row.icon} />}
          onActive={setActive}
          onCommit={() => {
            choose(row);
            if (phone) field.current?.blur();
          }}
        />
      );
    });
  const status = !index
    ? 'Loading tooltips in this file…'
    : !index.entries
      ? 'Could not load this file. Reopen the Finder to retry.'
      : rows.length
        ? ''
        : query.trim()
          ? 'No matching tooltips in this file.'
          : 'This file has no tooltips.';

  return (
    <div className={styles.fileFinder}>
      <div className={styles.fileFinderControl}>
        <FinderFrame variant="bar">
          <div
            className={`${finder.combo} ${styles.fileFinderCombo}`}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
            }}
          >
            <FinderField
              fieldRef={field}
              placeholder="Find a tooltip"
              disabled={!client}
              value={query}
              aria-expanded={open}
              aria-controls={open ? listId : undefined}
              aria-activedescendant={open ? selectedId : undefined}
              onFocus={show}
              onClick={show}
              onChange={(event) => {
                setQuery(event.target.value);
                if (open) reset();
                else show();
              }}
              onKeyDown={handleKey}
            />
            {open && (
              <div className={`${finder.popup} ${styles.fileFinderPopup}`} data-variant="bar">
                <FinderListbox
                  listRef={list}
                  id={listId}
                  tabIndex={-1}
                  count={rows.length}
                  rowHeight={viewport.rowHeight}
                  aria-busy={!index}
                  onScroll={(event) => {
                    const top = event.currentTarget.scrollTop;
                    setViewport((previous) =>
                      previous.top === top ? previous : { ...previous, top },
                    );
                  }}
                >
                  {virtual ? (
                    <FinderVirtualRows height={rows.length * viewport.rowHeight}>
                      {options}
                    </FinderVirtualRows>
                  ) : (
                    options
                  )}
                </FinderListbox>
                <FinderHint list={list} activeId={selectedId} />
                {status && (
                  <p className={finder.empty} role="status">
                    {status}
                  </p>
                )}
              </div>
            )}
          </div>
        </FinderFrame>
      </div>
      {lead}
    </div>
  );
}

export function TooltipSearch({
  onPick,
  recent,
  label = 'Find a perk',
  current,
  lead,
  client,
}: {
  onPick(pick: Pick): void;
  recent: readonly Pick[];
  label?: string;
  /** The hash on show: its pick reads as pressed. */
  current?: string | null;
  /** A fixed first pick (the feature showcase). */
  lead?: ReactNode;
  client: PreviewClient | null;
}) {
  const data = useDataStore((state) => state.data);
  useCategoryIcons(data);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const deferred = useDeferredValue(query);
  const id = useId();
  const pinned = usePinnedSandboxNames(client, open);
  const results = useMemo<Pick[]>(() => {
    const search = deferred.trim();
    if (!search) return [];
    const found: Pick[] = [];
    if (/^\d{2,10}$/.test(search) && Number(search) !== showcaseTooltipHash) {
      const pinnedName = pinned?.[search];
      found.push(
        (pinnedName !== undefined
          ? namedSandbox(search, pinnedName)
          : data && sandboxPick(data, search)) || {
          hash: search,
          name: data?.items[search]?.name ?? `Hash ${search}`,
          detail: search,
        },
      );
    }
    const lower = search.toLocaleLowerCase();
    // Merge exact hash/name matches with the editor finder's richer (owner, category, variant)
    // matches. Give named sandbox results a slot even when the canonical result list is full.
    const matches = (hash: string, name: string) =>
      hash.includes(search) || name.toLocaleLowerCase().includes(lower);
    const sandbox = Object.entries(pinned ?? {}).flatMap(([hash, name]) =>
      Number(hash) !== showcaseTooltipHash && matches(hash, name) ? [namedSandbox(hash, name)] : [],
    );
    // The editor catalog supplies discoverable pointers ahead of the production refresh.
    if (data) {
      for (const pick of sandboxPicks(data))
        if (pinned?.[pick.hash] === undefined && matches(pick.hash, pick.name)) sandbox.push(pick);
    }
    const ordinary: Pick[] = [];
    for (const group of data ? navigationGroups(data, search) : [])
      for (const section of group.sections)
        for (const item of section.items) {
          if (ordinary.length >= limit) break;
          ordinary.push({ hash: String(item.hash), name: item.name, detail: section.label });
        }
    const seen = new Set(found.map((pick) => pick.hash));
    for (
      let index = 0;
      found.length < limit && index < Math.max(ordinary.length, sandbox.length);
      index++
    ) {
      for (const pick of [ordinary[index], sandbox[index]]) {
        if (!pick || seen.has(pick.hash) || found.length === limit) continue;
        seen.add(pick.hash);
        found.push(pick);
      }
    }
    return found;
  }, [data, deferred, pinned]);
  const choose = (pick: Pick) => {
    onPick(pick);
    setQuery('');
    setOpen(false);
  };
  const currentResults = deferred === query && results.length > 0;
  const showList = open && currentResults;
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && currentResults) {
      event.preventDefault();
      setOpen(true);
      setActive((index) => Math.min(results.length - 1, index + 1));
    } else if (event.key === 'ArrowUp' && showList) {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === 'Enter' && showList && results[active]) {
      event.preventDefault();
      choose(results[active]);
    } else if (event.key === 'Escape') {
      if (query) setQuery('');
      setOpen(false);
    }
  };
  return (
    <div className={styles.search}>
      <input
        className={styles.field}
        type="search"
        role="combobox"
        aria-label={label}
        aria-expanded={showList}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={showList ? `${id}-${active}` : undefined}
        placeholder={data || client ? 'Find a perk by name or hash' : 'Loading tooltips…'}
        disabled={!data && !client}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {showList && (
        <ul id={`${id}-list`} role="listbox" className={styles.results} aria-label="Tooltips">
          {results.map((pick, index) => (
            <li
              key={pick.hash}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === active}
              className={styles.result}
              onMouseDown={(event) => {
                event.preventDefault();
                choose(pick);
              }}
              onMouseEnter={() => setActive(index)}
            >
              <span className={styles.resultName}>{pick.name}</span>
              <span className={styles.meta}>{pick.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {(recent.length > 0 || lead) && (
        <div className={styles.recent} role="group" aria-label="Recent picks">
          {lead}
          {recent.map((pick) => (
            <button
              key={pick.hash}
              type="button"
              className={styles.recentPick}
              data-sandbox={pick.sandbox}
              aria-pressed={current === undefined ? undefined : pick.hash === current}
              title={`${pick.name} (${pick.hash})`}
              onClick={() => onPick(pick)}
            >
              {pick.sandbox ? `${pick.name} (${pick.hash})` : pick.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Recent picks per scope (project or the Tooltips view), on this device only. */
export function recentPicks(scope: string): Pick[] {
  try {
    const raw = JSON.parse(localStorage.getItem(`exports:recent:${scope}`) ?? '[]') as unknown;
    return Array.isArray(raw)
      ? raw.filter(
          (pick): pick is Pick =>
            typeof pick?.hash === 'string' &&
            /^\d+$/.test(pick.hash) &&
            Number(pick.hash) !== showcaseTooltipHash &&
            typeof pick.name === 'string',
        )
      : [];
  } catch {
    return [];
  }
}

export function rememberPick(scope: string, pick: Pick): Pick[] {
  const next = [pick, ...recentPicks(scope).filter((old) => old.hash !== pick.hash)].slice(0, 6);
  try {
    localStorage.setItem(`exports:recent:${scope}`, JSON.stringify(next));
  } catch {
    // Private windows: recent picks stay for this page only.
  }
  return next;
}
