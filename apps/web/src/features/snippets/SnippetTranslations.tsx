import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Lang } from '@clarity/core';
import {
  localizableBuiltIns,
  localizedSnippetSources,
  snippetEnglishHash,
  validateSnippetTranslation,
  type SnippetTranslation,
} from '../../../../../packages/core/src/localizedSnippets';
import { languageLabel } from '../../languageLabels';
import {
  getLocalizedSnippets,
  getSnippetTranslations,
  getTeamSnippets,
  saveSnippetTranslation,
  SnippetConflictError,
} from '../../services/snippets';
import { invalidateSnippetCatalogue } from '../editor/suggest/custom';
import {
  afterReload,
  ChangedNotice,
  deletedMessage,
  draftOf,
  sameDraft,
  SnippetFields,
  saveError,
  type SnippetDraft,
  type SnippetErrors,
  type SnippetNotice,
  type ChangedSnippet,
} from './SnippetFields';
import { conflictMessage, SnippetScopeNote } from './SnippetManager';
import styles from './Snippets.module.scss';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';
import { useUnsavedForm } from '../admin/useUnsavedForm';

interface EnglishSnippet {
  id: string;
  label: string;
  keywords: string;
  template: string;
}

/** What a translation must keep: the English skeleton (tags, fields, references, names). */
function translationErrors(english: EnglishSnippet, draft: SnippetDraft): SnippetErrors {
  const errors: SnippetErrors = {};
  const label = draft.label.trim();
  if (!label) errors.label = 'Label is required';
  else if (label.length > 40) errors.label = 'Label must be at most 40 characters';
  if (draft.keywords.length > 2000) errors.keywords = 'Keywords must be at most 2,000 characters';
  if (!draft.template) errors.template = 'Text is required';
  else
    try {
      validateSnippetTranslation(english.template, draft.template);
    } catch (error) {
      errors.template = error instanceof Error ? error.message : String(error);
    }
  return errors;
}

/** A language's snippet totals: the Translations progress row and the Words select's summary. */
export interface SnippetCounts {
  current: number;
  outdated: number;
  missing: number;
}

/**
 * Snippet words in one language (Management → Snippets, Translations → Snippet words): the words
 * of fixed tags and team snippets, edited by that language's translation managers and maintainers.
 * A translation keeps the English skeleton; one made for an older English text is listed as
 * outdated, and the menus show English until it is saved again.
 */
export function SnippetWords({
  lang,
  query = '',
  onCounts,
  onUnsaved,
  showScope = false,
}: {
  lang: Lang;
  /** Shows only the snippets whose label or text contains it. */
  query?: string;
  onCounts?(counts: SnippetCounts | null): void;
  /** Hears of the open form's unsaved edits, in words (null: none); must be stable. */
  onUnsaved?(what: string | null): void;
  showScope?: boolean;
}) {
  const [english, setEnglish] = useState<EnglishSnippet[] | null>(null);
  const [translations, setTranslations] = useState<Record<string, SnippetTranslation>>({});
  const [outdated, setOutdated] = useState<ReadonlySet<string>>(new Set());
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<EnglishSnippet | null>(null);
  /**
   * The translation the open form started from: its save is compared with this one, never with a
   * newer one the list has got since (after removing another row's words).
   */
  const [opened, setOpened] = useState<SnippetTranslation | null>(null);
  const [draft, setDraft] = useState<SnippetDraft>({ label: '', keywords: '', template: '' });
  const [errors, setErrors] = useState<SnippetErrors>({});
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [notice, setNotice] = useState<SnippetNotice | null>(null);
  /** Stays as long as its form: start() clears it. */
  const [changed, setChanged] = useState<ChangedSnippet | null>(null);

  const { ask, dialog } = useUnsavedForm(
    editing && !sameDraft(draft, draftOf(opened ?? editing))
      ? `unsaved changes to the ${languageLabel(lang)} words for “${editing.label}”`
      : null,
    onUnsaved,
  );

  // Where keyboard focus goes after an action, so it never drops out of the dialog.
  const root = useRef<HTMLDivElement>(null);
  const loadVersion = useRef(0);
  const [focus, setFocus] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!focus) return;
    const target = root.current?.querySelector<HTMLElement>(focus);
    if (!target || (target as HTMLButtonElement).disabled) return;
    target.focus();
    setFocus(null);
  }, [focus, busy, english, loadError]);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoadError(null);
    setRemoving(null);
    try {
      const [team, stored, effective] = await Promise.all([
        getTeamSnippets(),
        getSnippetTranslations(lang),
        getLocalizedSnippets(lang),
      ]);
      if (version !== loadVersion.current) return null;
      const snippets = localizedSnippetSources(team.team.snippets).map((snippet) => ({
        ...snippet,
        keywords: snippet.keywords ?? '',
      }));
      setEnglish(snippets);
      setTranslations(stored.translations);
      setOutdated(new Set(effective.outdated));
      return { snippets, translations: stored.translations };
    } catch (error) {
      if (version === loadVersion.current) {
        setLoadError(`Snippet translations could not load: ${saveError(error)}`);
        setFocus('[data-retry]');
      }
      return null;
    }
  }, [lang]);
  /** Reads everything again; an open form keeps its words. */
  async function reload() {
    if (busy) return;
    setBusy(true);
    const found = await load();
    setBusy(false);
    if (!found) return;
    setNotice(null);
    setFocus(editing ? 'form' : '[data-edit]');
    const source = editing && found.snippets.find((snippet) => snippet.id === editing.id);
    // Deleted: only that is said.
    if (!source) return setChanged(null);
    const current = found.translations[source.id] ?? null;
    const next = afterReload(
      draftOf(opened ?? editing),
      draft,
      draftOf(current ?? source),
      changed,
    );
    setEditing(source);
    setOpened(current);
    setDraft(next.draft);
    setErrors({});
    setChecked(false);
    setChanged(
      source.template === editing.template || next.changed !== changed
        ? next.changed
        : {
            text: 'The English changed somewhere else. The form shows it as it is now.',
          },
    );
  }
  useEffect(() => {
    setEnglish(null);
    setEditing(null);
    setNotice(null);
    void load();
    return () => {
      // This is a request generation, not a DOM ref: invalidate the latest reload on cleanup.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      loadVersion.current++;
    };
  }, [load]);

  function start(snippet: EnglishSnippet) {
    const current = translations[snippet.id] ?? null;
    setEditing(snippet);
    setOpened(current);
    setDraft(draftOf(current ?? snippet));
    setChanged(null);
    setErrors({});
    setChecked(false);
    setNotice(null);
  }

  async function write(
    snippet: EnglishSnippet,
    base: SnippetTranslation | null,
    next: SnippetTranslation | null,
    done: string,
    /** Focus after a refused write: Save, or the remove confirm. */
    retry: string,
  ) {
    setBusy(true);
    setNotice(null);
    try {
      const saved = await saveSnippetTranslation(lang, {
        id: snippet.id,
        base,
        next,
      });
      setTranslations(saved.translations);
      setOutdated((ids) => new Set([...ids].filter((id) => id !== snippet.id)));
      // Removing another snippet's words leaves the open form alone.
      setEditing((open) => (open?.id === snippet.id ? null : open));
      setRemoving(null);
      setNotice({ text: done, kind: 'done' });
      setFocus(`[data-edit="${snippet.id}"]`);
      invalidateSnippetCatalogue();
    } catch (error) {
      setFocus(retry);
      setNotice(
        error instanceof SnippetConflictError
          ? { text: conflictMessage, kind: 'conflict' }
          : { text: saveError(error), kind: 'error' },
      );
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!editing || busy) return;
    const found = translationErrors(editing, draft);
    setErrors(found);
    setChecked(true);
    if (Object.keys(found).length) return;
    await write(
      editing,
      opened,
      {
        label: draft.label.trim(),
        keywords: draft.keywords.trim(),
        template: draft.template,
        enHash: await snippetEnglishHash(editing.template),
      },
      `Saved the ${languageLabel(lang)} words for “${editing.label}”.`,
      '[data-save]',
    );
  }

  const stateOf = (id: string) =>
    outdated.has(id) ? 'outdated' : translations[id] ? 'translated' : 'missing';
  const stale = (english ?? []).filter((snippet) => outdated.has(snippet.id));
  /** The snippet being translated was deleted somewhere else: its form keeps the words. */
  const missing = !!english && !!editing && !english.some((snippet) => snippet.id === editing.id);
  const ordered = [...(missing ? [editing] : []), ...(english ?? [])].sort(
    (a, b) => Number(outdated.has(b.id)) - Number(outdated.has(a.id)),
  );
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? ordered.filter(
        (snippet) =>
          // The one being edited stays, whatever the search says.
          snippet.id === editing?.id ||
          [snippet.label, snippet.template, translations[snippet.id]?.label ?? ''].some((text) =>
            text.toLowerCase().includes(needle),
          ),
      )
    : ordered;
  const counts = english
    ? english.reduce(
        (total, snippet) => {
          const state = stateOf(snippet.id);
          total[state === 'translated' ? 'current' : state]++;
          return total;
        },
        { current: 0, outdated: 0, missing: 0 },
      )
    : null;
  const countsKey = JSON.stringify(counts);
  useEffect(() => {
    onCounts?.(countsKey === 'null' ? null : (JSON.parse(countsKey) as SnippetCounts));
  }, [countsKey, onCounts]);

  return (
    <div ref={root} className={styles.manager} aria-busy={busy || undefined}>
      {dialog}
      <p className={styles.hintText}>
        While translating into {languageLabel(lang)}, Ctrl+Space and the markup menus use these
        words; snippets without a current translation show in English, marked EN. Change only the
        words: tags, fields, references, names, and line breaks stay as in English.
      </p>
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
      {!english ? (
        !loadError && (
          <p className={styles.muted} role="status">
            Loading snippet translations…
          </p>
        )
      ) : (
        <>
          {stale.length > 0 && (
            <div className={styles.outdated} role="group" aria-label="Outdated">
              <p>
                Outdated ({stale.length}): the English changed after these were translated. The
                menus show English until each is saved again.
              </p>
            </div>
          )}
          <ul className={styles.list} aria-label={`${languageLabel(lang)} snippet words`}>
            {shown.map((snippet) => {
              const state = stateOf(snippet.id);
              const current = translations[snippet.id];
              const offered = current && state !== 'outdated' ? current : snippet;
              return (
                <li key={snippet.id} className={styles.row}>
                  {editing?.id === snippet.id ? (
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
                        english={{
                          label: snippet.label,
                          keywords: snippet.keywords,
                          template: snippet.template,
                        }}
                        onChange={(next) => {
                          setDraft(next);
                          if (checked) setErrors(translationErrors(snippet, next));
                        }}
                      />
                      <ChangedNotice changed={changed} />
                      <div className={styles.actions}>
                        <button type="submit" data-primary data-save disabled={busy}>
                          {busy && !notice ? 'Saving…' : 'Save translation'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setEditing(null);
                            setFocus(`[data-edit="${snippet.id}"]`);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <div className={styles.summary}>
                        <span className={styles.label}>{offered.label}</span>
                        <code className={styles.text}>{offered.template}</code>
                      </div>
                      <span className={styles.state} data-state={state}>
                        {state === 'outdated'
                          ? 'Outdated · shows English'
                          : state === 'translated'
                            ? 'Current'
                            : 'Missing · shows English'}
                      </span>
                      <span className={styles.rowActions}>
                        <button
                          type="button"
                          data-edit={snippet.id}
                          aria-label={`Translate ${snippet.label}`}
                          disabled={busy}
                          onClick={() => ask(() => start(snippet))}
                        >
                          {current ? 'Edit' : 'Translate'}
                        </button>
                        {current &&
                          (removing === snippet.id ? (
                            <>
                              <button
                                type="button"
                                data-confirm
                                disabled={busy}
                                onClick={() =>
                                  void write(
                                    snippet,
                                    current,
                                    null,
                                    `Removed the ${languageLabel(lang)} words for “${snippet.label}”.`,
                                    '[data-confirm]',
                                  )
                                }
                              >
                                Remove translation
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setRemoving(null);
                                  setFocus(`[data-remove="${snippet.id}"]`);
                                }}
                              >
                                Keep
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              data-remove={snippet.id}
                              aria-label={`Remove the ${languageLabel(lang)} words for ${snippet.label}`}
                              disabled={busy}
                              onClick={() => {
                                setRemoving(snippet.id);
                                setFocus('[data-confirm]');
                              }}
                            >
                              Remove
                            </button>
                          ))}
                      </span>
                      {showScope && snippet.id.startsWith('team:') && (
                        <SnippetScopeNote
                          snippet={{ id: snippet.id, template: offered.template }}
                        />
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

/**
 * A language's snippet totals from the same three reads the words view makes, loaded after the
 * page (the Translations left side's "Snippet words" row). null while loading or not wanted.
 */
export function useSnippetCounts(lang: Lang | null): SnippetCounts | null | 'failed' {
  const [counts, setCounts] = useState<{ lang: Lang; value: SnippetCounts | 'failed' } | null>(
    null,
  );
  useEffect(() => {
    if (!lang) return;
    let live = true;
    Promise.all([getTeamSnippets(), getSnippetTranslations(lang), getLocalizedSnippets(lang)])
      .then(([team, stored, effective]) => {
        const outdated = new Set(effective.outdated);
        const value = { current: 0, outdated: 0, missing: 0 };
        for (const id of [
          ...localizableBuiltIns.map((snippet) => snippet.id),
          ...team.team.snippets.map((snippet) => snippet.id),
        ])
          value[outdated.has(id) ? 'outdated' : stored.translations[id] ? 'current' : 'missing']++;
        if (live) setCounts({ lang, value });
      })
      .catch(() => live && setCounts({ lang, value: 'failed' }));
    return () => {
      live = false;
    };
  }, [lang]);
  return lang && counts?.lang === lang ? counts.value : null;
}
