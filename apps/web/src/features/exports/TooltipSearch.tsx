// Tooltip search for the export preview and the partner Tooltips view: the editor finder's search
// (navigationGroups) as one combobox, plus recent picks. Sandbox pointers keep their own hash.
import { resolveAlias } from '@clarity/core';
import {
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useDataStore, type EditorData } from '../../stores/data';
import { editorName, itemFor, navigationGroups } from '../navigation/catalog';
import type { PreviewClient } from './previewClient';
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
    if (/^\d{2,10}$/.test(search)) {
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
      matches(hash, name) ? [namedSandbox(hash, name)] : [],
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
