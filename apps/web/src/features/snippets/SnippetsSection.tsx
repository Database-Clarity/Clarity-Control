import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { languages, type Lang } from '@clarity/core';
import {
  teamSnippetSeeds,
  type CustomSnippet,
} from '../../../../../packages/core/src/customSnippets';
import { languageLabel } from '../../languageLabels';
import {
  copyPersonalSnippetToTeam,
  getTeamSnippets,
  saveTeamSnippet,
  SnippetConflictError,
} from '../../services/snippets';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import { invalidateSnippetCatalogue } from '../editor/suggest/custom';
import { useUnsavedForm } from '../admin/useUnsavedForm';
import { usePersonalSnippets } from './MySnippets';
import {
  afterReload,
  blankSnippet as blank,
  ChangedNotice,
  deletedMessage,
  draftOf,
  SnippetFields,
  saveError,
  snippetErrors,
  unsavedSnippet,
  type SnippetDraft,
  type SnippetErrors,
  type SnippetNotice,
  type ChangedSnippet,
} from './SnippetFields';
import { conflictMessage, SnippetScopeNote } from './SnippetManager';
import { SnippetWords, type SnippetCounts } from './SnippetTranslations';
import styles from './Snippets.module.scss';

const teamId = () => `team:${crypto.randomUUID()}`;
/** Inserted text on one line: line breaks as a return mark, fields as their defaults' markup. */
export const oneLine = (template: string) => template.replace(/\r?\n/g, ' ⏎ ');

/**
 * Management → Snippets: every snippet in one list. Team snippets are edited in place (Delete
 * inside the editor). "Words" shows another language's words for team snippets and fixed tags.
 */
export function SnippetsSection({
  onUnsaved,
}: {
  /** Hears of an open form's unsaved edits, in words (null: none). */
  onUnsaved?(what: string | null): void;
}) {
  const [lang, setLang] = useState<Lang>('en');
  const [query, setQuery] = useState('');
  const [counts, setCounts] = useState<SnippetCounts | null>(null);
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const { ask, dialog } = useUnsavedForm(unsaved, onUnsaved);
  const onCounts = useCallback((next: SnippetCounts | null) => setCounts(next), []);
  const tools = (
    <>
      <input
        type="search"
        aria-label="Search snippets"
        placeholder="Search snippets"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <select
        aria-label="Words"
        value={lang}
        onChange={(event) => {
          const next = event.target.value as Lang;
          // A form holds one language's words, so another language drops them.
          ask(() => {
            setLang(next);
            setCounts(null);
          });
        }}
      >
        {languages.map((value) => (
          <option key={value} value={value}>
            Words: {languageLabel(value)}
          </option>
        ))}
      </select>
      {lang !== 'en' && counts && (
        <span className={styles.muted} role="status">
          {counts.current} current, {counts.outdated} outdated, {counts.missing} missing
        </span>
      )}
    </>
  );
  return (
    <section className={styles.section} aria-label="Snippets">
      {dialog}
      {lang === 'en' ? (
        <TeamList query={query} tools={tools} onUnsaved={setUnsaved} />
      ) : (
        <>
          <div className={styles.sectionTools}>{tools}</div>
          <SnippetWords
            key={lang}
            lang={lang}
            query={query}
            onCounts={onCounts}
            onUnsaved={setUnsaved}
            showScope
          />
        </>
      )}
    </section>
  );
}

function TeamList({
  query,
  tools,
  onUnsaved,
}: {
  query: string;
  tools: ReactNode;
  onUnsaved(what: string | null): void;
}) {
  const [team, setTeam] = useState<CustomSnippet[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CustomSnippet | 'new' | null>(null);
  const [draft, setDraft] = useState<SnippetDraft>(blank);
  const [errors, setErrors] = useState<SnippetErrors>({});
  const [checked, setChecked] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<SnippetNotice | null>(null);
  /** Stays as long as its form: start() clears it. */
  const [changed, setChanged] = useState<ChangedSnippet | null>(null);
  const [source, setSource] = useState('');
  const { ask, dialog } = useUnsavedForm(unsavedSnippet(editing, draft), onUnsaved);
  const mine = usePersonalSnippets(true);
  const root = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    const target = root.current?.querySelector<HTMLElement>(focus);
    if (!target || (target as HTMLButtonElement).disabled) return;
    target.focus();
    setFocus(null);
  }, [focus, busy, team]);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const { snippets } = (await getTeamSnippets()).team;
      setTeam(snippets);
      return snippets;
    } catch (error) {
      setLoadError(`Team snippets could not load: ${saveError(error)}`);
      return null;
    }
  }, []);
  useEffect(() => void load(), [load]);
  /** Reads the list again; an open form keeps its words. */
  async function reload() {
    if (busy) return;
    setBusy(true);
    const found = await load();
    setBusy(false);
    if (!found) return;
    setDeleting(false);
    setNotice(null);
    if (!editing) return;
    setFocus('form');
    const current = editing !== 'new' && found.find((snippet) => snippet.id === editing.id);
    // Deleted: only that is said.
    if (!current) return setChanged(null);
    const next = afterReload(draftOf(editing), draft, draftOf(current), changed);
    setEditing(current);
    setDraft(next.draft);
    setErrors({});
    setChecked(false);
    setChanged(next.changed);
  }

  const list = team ?? [];
  /** The snippet being edited was deleted somewhere else: its form has no row to show in. */
  const missing =
    !!team && !!editing && editing !== 'new' && !list.some((item) => item.id === editing.id);
  const labels = new Set(list.map((snippet) => snippet.label.toLowerCase()));
  const ids = new Set(list.map((snippet) => snippet.id));
  // The starter set (Refills, Enemy Rank): offered while any of it is missing.
  const missingSeeds = teamSnippetSeeds.filter(
    (seed) => !ids.has(seed.id) && !labels.has(seed.label.toLowerCase()),
  );
  const copyable = (mine.entries ?? []).filter(
    (entry) => !labels.has(entry.snippet.label.toLowerCase()),
  );
  const chosen = copyable.find((entry) => entry.snippet.id === source) ?? copyable[0];

  async function run(action: () => Promise<void>, done: string) {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      invalidateSnippetCatalogue();
      setNotice({ text: done, kind: 'done' });
      return true;
    } catch (error) {
      setNotice(
        error instanceof SnippetConflictError
          ? { text: conflictMessage, kind: 'conflict' }
          : { text: saveError(error), kind: 'error' },
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  const write = async (current: CustomSnippet | null, next: CustomSnippet | null) => {
    const id = (next ?? current)!.id;
    setTeam((await saveTeamSnippet({ id, base: current, next })).team.snippets);
  };
  const others = (except: CustomSnippet | 'new' | null) =>
    list.filter((snippet) => except === 'new' || snippet.id !== except?.id).map((s) => s.label);
  function start(target: CustomSnippet | 'new') {
    setEditing(target);
    setDraft(target === 'new' ? blank : draftOf(target));
    setChanged(null);
    setErrors({});
    setChecked(false);
    setDeleting(false);
    setNotice(null);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!editing || busy) return;
    const found = snippetErrors(draft, others(editing));
    setErrors(found);
    setChecked(true);
    if (Object.keys(found).length) return;
    const next: CustomSnippet = {
      id: editing === 'new' ? teamId() : editing.id,
      label: draft.label.trim(),
      template: draft.template,
      ...(draft.keywords.trim() ? { keywords: draft.keywords.trim() } : {}),
    };
    const ok = await run(
      () => write(editing === 'new' ? null : editing, next),
      editing === 'new' ? `Saved “${next.label}”.` : `Updated “${next.label}”.`,
    );
    if (ok) {
      setEditing(null);
      setFocus(`[data-edit="${next.id}"]`);
    } else setFocus('[data-save]');
  }

  const needle = query.trim().toLowerCase();
  const hit = (label: string, template: string, keywords = '') =>
    !needle || [label, template, keywords].some((text) => text.toLowerCase().includes(needle));
  // The one being edited stays, whatever the search says.
  const shownTeam = list.filter(
    (snippet) =>
      (editing && editing !== 'new' && editing.id === snippet.id) ||
      hit(snippet.label, snippet.template, snippet.keywords),
  );

  const form = editing && (
    <li className={styles.editRow}>
      <form
        className={styles.form}
        tabIndex={-1}
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        <SnippetFields
          draft={draft}
          errors={errors}
          disabled={busy}
          autoFocus
          onChange={(next) => {
            setDraft(next);
            if (checked) setErrors(snippetErrors(next, others(editing)));
          }}
        />
        <ChangedNotice changed={changed} />
        <div className={styles.actions}>
          <button type="submit" data-primary data-save disabled={busy}>
            {busy && !notice ? 'Saving…' : editing === 'new' ? 'Save snippet' : 'Save changes'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setFocus(editing === 'new' ? '[data-new]' : `[data-edit="${editing.id}"]`);
              setEditing(null);
            }}
          >
            Cancel
          </button>
          {editing !== 'new' &&
            !missing &&
            (deleting ? (
              <span className={styles.danger} role="group" aria-label="Confirm delete">
                <button
                  type="button"
                  data-confirm
                  aria-label={`Delete “${editing.label}”`}
                  disabled={busy}
                  onClick={() =>
                    void run(() => write(editing, null), `Deleted “${editing.label}”.`).then(
                      (ok) => {
                        if (!ok) return;
                        setEditing(null);
                        setFocus('[data-new]');
                      },
                    )
                  }
                >
                  Delete
                </button>
                <button type="button" disabled={busy} onClick={() => setDeleting(false)}>
                  Keep
                </button>
              </span>
            ) : (
              <button
                type="button"
                className={styles.danger}
                data-delete
                disabled={busy}
                onClick={() => {
                  setDeleting(true);
                  setFocus('[data-confirm]');
                }}
              >
                Delete snippet
              </button>
            ))}
        </div>
      </form>
    </li>
  );

  return (
    <div ref={root} className={styles.manager}>
      {dialog}
      <div className={styles.toolbar}>
        <span className={styles.sectionTools}>{tools}</span>
        {team && missingSeeds.length > 0 && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                for (const seed of missingSeeds) await write(null, seed);
              }, 'Added the starter snippets.')
            }
          >
            Add the starter snippets
          </button>
        )}
        {team && copyable.length > 0 && chosen && (
          <span className={styles.copy}>
            <select
              aria-label="One of my snippets"
              value={chosen.snippet.id}
              disabled={busy}
              onChange={(event) => setSource(event.target.value)}
            >
              {copyable.map((entry) => (
                <option key={entry.snippet.id} value={entry.snippet.id}>
                  {entry.snippet.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const saved = await copyPersonalSnippetToTeam(
                    chosen.snippet.id,
                    chosen.revision,
                    teamId(),
                  );
                  setTeam(saved.team.snippets);
                }, `Copied “${chosen.snippet.label}” to the team.`)
              }
            >
              Copy from my snippets
            </button>
          </span>
        )}
        <button
          type="button"
          data-new
          disabled={busy || !team || editing === 'new'}
          onClick={() => ask(() => start('new'))}
        >
          New snippet
        </button>
      </div>
      {notice &&
        (notice.kind === 'done' ? (
          <p className={styles.notice} role="status">
            {notice.text}
          </p>
        ) : (
          <InlineAlert
            retryLabel="Reload"
            onRetry={notice.kind === 'conflict' ? () => void reload() : undefined}
          >
            {plainError(notice.text)}
          </InlineAlert>
        ))}
      {loadError && (
        <InlineAlert onRetry={() => void reload()}>{plainError(loadError)}</InlineAlert>
      )}
      {missing && <InlineAlert>{deletedMessage}</InlineAlert>}
      <ul className={styles.table} aria-label="Snippets">
        <li className={styles.tableHead} aria-hidden="true">
          <span>
            Label · {shownTeam.length} {shownTeam.length === 1 ? 'snippet' : 'snippets'}
          </span>
          <span>Inserted text</span>
          <span>Search words</span>
          <span />
        </li>
        {(editing === 'new' || missing) && form}
        {!team && !loadError && (
          <li className={styles.muted} role="status">
            Loading team snippets…
          </li>
        )}
        {shownTeam.map((snippet) =>
          editing !== 'new' && editing?.id === snippet.id ? (
            <Fragment key={snippet.id}>{form}</Fragment>
          ) : (
            <li key={snippet.id} className={styles.tableRow}>
              <span className={styles.label}>{snippet.label}</span>
              <code className={styles.text}>{oneLine(snippet.template)}</code>
              <span className={styles.keywords}>{snippet.keywords}</span>
              <span className={styles.rowEnd}>
                <button
                  type="button"
                  data-edit={snippet.id}
                  aria-label={`Edit ${snippet.label}`}
                  disabled={busy || !!editing}
                  title={editing ? 'Save or cancel the open snippet first' : undefined}
                  onClick={() => start(snippet)}
                >
                  Edit
                </button>
              </span>
              <SnippetScopeNote snippet={snippet} />
            </li>
          ),
        )}
      </ul>
    </div>
  );
}
