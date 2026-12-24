import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { EditorView } from '@codemirror/view';
import type { MarkupGlobals } from '@clarity/core';
import { Popover } from '../../../ui/Popover';
import { focusOnOpen, isCoarsePointer } from '../../../ui/focus';
import { fuzzyScore } from '../suggest/source';
import type { UsageCorpus } from '../suggest/usage';
import { stickyChromeBottom } from './dock';
import { EntryGlyph } from './EntryGlyph';
import {
  customEntries,
  establishedSnippets,
  entryGroups,
  entryMessage,
  markupEntries,
  pressEntry,
  rowEntries,
  rowSeparator,
  tagEntryId,
  type MarkupEntry,
} from './entries';
import { emptyCatalogue, snippetLang, useSnippetCatalogue } from '../suggest/custom';
import styles from './MarkupRow.module.scss';

/** The editor's text: another one when a step brings the next entry while the list is open. */
export const EditorText = createContext('');

function AllList({
  view,
  globals,
  liveGlobals,
  usage,
  switchedOn,
  close,
  onResult,
  docked,
}: {
  view: RefObject<EditorView | null>;
  globals: MarkupGlobals;
  /** What an insertion reads (MarkupRow). */
  liveGlobals: { readonly current: MarkupGlobals };
  usage?: UsageCorpus;
  switchedOn: string | null;
  close(restoreFocus?: boolean): void;
  onResult(message: string): void;
  docked: boolean;
}) {
  const [query, setQuery] = useState('');
  const [currentId, setCurrentId] = useState<string | null>(null);
  const filter = useRef<HTMLInputElement>(null);
  // Typing in the filter is optional, so a touch screen leaves it unfocused until tapped.
  useEffect(() => {
    focusOnOpen(filter.current);
  }, []);
  // Team and personal snippets for this editor's language (none until loaded, or signed out).
  const lang = view.current?.state.facet(snippetLang);
  const catalogue = useSnippetCatalogue((state) => (lang && state.byLang[lang]) || emptyCatalogue);
  // The variables of the entry that is showing.
  const text = useContext(EditorText);
  const entries = useMemo(
    () => [
      ...markupEntries(globals, text, establishedSnippets(catalogue, globals)),
      ...customEntries(catalogue, globals),
    ],
    [globals, text, catalogue],
  );
  const current = entries.find(({ id }) => id === currentId);
  const groups = useMemo(() => {
    // Unfiltered, the row tools lead in the bar's order; a search keeps its own match order.
    const row = query ? [] : rowEntries(entries).filter((entry) => entry !== rowSeparator);
    const rowIds = new Set(row.map(({ id }) => id));
    const all = [
      ...row.map((entry) => ({ ...entry, group: 'Markup tools' })),
      ...entries.filter(({ id }) => !rowIds.has(id)),
    ];
    const typed = query.trim().toLowerCase();
    const named = (entry: MarkupEntry) => !!typed && entry.label.toLowerCase() === typed;
    // Equal names: Mine, then Team, then built-in.
    const rank = ({ group, entries: [first] }: { group: string; entries: MarkupEntry[] }) =>
      !named(first!) ? 3 : group === 'Mine' ? 0 : group === 'Team' ? 1 : 2;
    return (
      ['Markup tools', ...entryGroups]
        .map((group) => ({
          group,
          entries: all
            .filter((entry) => entry.group === group)
            .map((entry) => ({
              entry,
              score: query
                ? Math.max(
                    fuzzyScore(`${entry.label} ${entry.markup}`.replace(/[<>/]/g, ' '), query) ??
                      -1,
                    (fuzzyScore(entry.keys, query) ?? 0) - 15,
                  )
                : 0,
            }))
            .filter(({ score }) => !query || score > 0)
            .sort((a, b) => +named(b.entry) - +named(a.entry) || b.score - a.score)
            .map(({ entry }) => entry),
        }))
        .filter(({ entries: found }) => found.length)
        // An option of exactly the typed name leads, so Enter takes it.
        .sort((a, b) => rank(a) - rank(b))
    );
  }, [entries, query]);
  // Docked (a phone), Escape hands the caret back to the text, so the keyboard stays where the
  // author was typing. The window listener runs before the popover's own (document) one.
  useEffect(() => {
    if (!docked) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close(false);
      view.current?.focus();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [docked, close, view]);
  const on = (entry: MarkupEntry) => switchedOn !== null && tagEntryId(switchedOn) === entry.id;
  const used = current?.usage && usage ? usage.count(current.usage) : undefined;

  function insert(entry: MarkupEntry) {
    const editor = view.current;
    if (!editor) return;
    const result = pressEntry(entry, editor, liveGlobals.current);
    onResult(entryMessage(result));
    // The text gets the caret back; the popover has done its job.
    close(false);
    if (result !== 'inserted') editor.focus();
  }

  function keyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = {
      ArrowDown: 1,
      ArrowRight: 1,
      ArrowUp: -1,
      ArrowLeft: -1,
    };
    const step = moves[event.key];
    if (!step) return;
    const target = event.target as HTMLElement;
    const inField = target.tagName === 'INPUT';
    // Left and right belong to the filter field's caret while the focus is in it.
    if (inField && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return;
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-all-button]'),
    ];
    const at = buttons.indexOf(target as HTMLButtonElement);
    const next = inField
      ? step > 0
        ? buttons[0]
        : undefined
      : at + step < 0
        ? event.currentTarget.querySelector<HTMLInputElement>('input')
        : buttons[Math.min(at + step, buttons.length - 1)];
    if (!next) return;
    next.focus();
    event.preventDefault();
  }

  return (
    <div className={styles.all} onKeyDown={keyDown} data-all-popover>
      <input
        ref={filter}
        type="search"
        className={styles.filter}
        placeholder="Filter"
        aria-label="Filter markup"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            // The text takes the focus now: the same key must not type a line break into it.
            event.preventDefault();
            const first = groups[0]?.entries[0];
            if (first) insert(first);
          }
        }}
      />
      <div className={styles.groups}>
        {groups.map(({ group, entries: found }) => (
          <div key={group} className={styles.group} role="group" aria-label={group}>
            <div className={styles.groupTitle}>{group}</div>
            <div className={styles.groupItems}>
              {found.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={styles.chip}
                  data-all-button
                  title={`${entry.label}: ${on(entry) ? 'remove the tag, keep the text' : entry.markup}`}
                  aria-label={entry.label}
                  aria-pressed={on(entry) || undefined}
                  onFocus={() => setCurrentId(entry.id)}
                  onMouseEnter={() => setCurrentId(entry.id)}
                  onClick={() => insert(entry)}
                >
                  <EntryGlyph glyph={entry.glyph} />
                </button>
              ))}
            </div>
          </div>
        ))}
        {!groups.length && <p className={styles.empty}>Nothing matches “{query}”.</p>}
      </div>
      <p className={styles.footer}>
        {current ? (
          <>
            <code>{current.markup}</code>
            <span>
              {current.about}
              {used !== undefined &&
                (used === 0
                  ? ' Unused so far.'
                  : ` In ${new Intl.NumberFormat().format(used)} ${used === 1 ? 'tooltip' : 'tooltips'}.`)}
            </span>
          </>
        ) : (
          <span>
            {isCoarsePointer() ? 'Tap to insert' : 'Hover for details'} · Enter inserts the first
            match
          </span>
        )}
      </p>
    </div>
  );
}

/**
 * "All": every markup option, grouped and filterable, in a popover by its trigger. On the docked bar
 * it stands flush on the bar and reaches up to the sticky header and tabs at most, so its top edge
 * sits on a row boundary instead of cutting a line of the text behind it.
 */
export function AllPopover({
  view,
  globals,
  liveGlobals,
  usage,
  switchedOn,
  onResult,
  docked = false,
}: {
  view: RefObject<EditorView | null>;
  globals: MarkupGlobals;
  /** What an insertion reads (MarkupRow). */
  liveGlobals: { readonly current: MarkupGlobals };
  usage?: UsageCorpus;
  /** The name of the tag around the caret whose button is switched on. */
  switchedOn: string | null;
  onResult(message: string): void;
  /** On the docked bar (bottom of the page): flush on the bar, below the sticky chrome. */
  docked?: boolean;
}) {
  return (
    <Popover
      label="All markup"
      className={styles.allButton}
      trigger={
        <>
          All <span className={styles.chevron} aria-hidden="true" />
        </>
      }
      triggerTitle="Every markup option, grouped, with a filter"
      gap={docked ? 0 : 4}
      clearTop={docked ? stickyChromeBottom : undefined}
    >
      {(close) => (
        <AllList
          view={view}
          globals={globals}
          liveGlobals={liveGlobals}
          usage={usage}
          switchedOn={switchedOn}
          close={close}
          onResult={onResult}
          docked={docked}
        />
      )}
    </Popover>
  );
}
