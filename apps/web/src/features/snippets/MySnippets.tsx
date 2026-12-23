import { useCallback, useEffect, useState } from 'react';
import type { CustomSnippet } from '../../../../../packages/core/src/customSnippets';
import {
  getPersonalSnippets,
  savePersonalSnippet,
  SnippetConflictError,
} from '../../services/snippets';
import { useAuthStore } from '../../stores/auth';
import { useUnsavedWork } from '../../stores/leaveGuard';
import { invalidateSnippetCatalogue } from '../editor/suggest/custom';
import { draftOf, sameDraft, saveError, unsavedSnippet } from './SnippetFields';
import { SnippetManager, type OpenSnippet } from './SnippetManager';

export interface PersonalEntry {
  snippet: CustomSnippet;
  revision: string;
}

/** Your saved snippets with their revisions, as Settings and "Copy from my snippets" read them. */
export function usePersonalSnippets(enabled: boolean) {
  const [entries, setEntries] = useState<PersonalEntry[] | null>(null);
  const [status, setStatus] = useState({ loading: false, error: null as string | null });
  const reload = useCallback(async () => {
    if (!enabled) return null;
    setStatus({ loading: true, error: null });
    try {
      const found = (await getPersonalSnippets()).snippets.flatMap((entry) =>
        entry.snippet && entry.revision
          ? [{ snippet: entry.snippet, revision: entry.revision }]
          : [],
      );
      setEntries(found);
      setStatus({ loading: false, error: null });
      return found.map((entry) => entry.snippet);
    } catch (error) {
      setStatus({ loading: false, error: `Snippets could not load: ${saveError(error)}` });
      return null;
    }
  }, [enabled]);
  useEffect(() => void reload(), [reload]);
  return { entries, setEntries, status, reload };
}

/** The form Settings was closed on, kept for this visit and for the account that typed it. */
let left: { by: string | number | undefined; form: OpenSnippet } | null = null;
/** A tab close or reload would lose it, also while Settings is closed: the browser asks first. */
const keepPage = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = '';
};

/**
 * Settings → Snippets: your own snippets (every editor role; account-scoped, never shared).
 * Saved ones show in Ctrl+Space and the typed menu marked "Mine".
 */
export function MySnippets() {
  const { entries, setEntries, status, reload } = usePersonalSnippets(true);
  const by = useAuthStore((state) => state.user?.id);
  const keep = useCallback(
    (form: OpenSnippet | null) => {
      left = form && { by, form };
      const what = form && unsavedSnippet(form.editing, form.draft);
      if (what) window.addEventListener('beforeunload', keepPage);
      else window.removeEventListener('beforeunload', keepPage);
      useUnsavedWork.setState({ kept: what ? { what, drop: () => keep(null) } : null });
    },
    [by],
  );
  async function save(current: CustomSnippet | null, next: CustomSnippet | null) {
    const id = (next ?? current)!.id;
    const entry = current && entries?.find((item) => item.snippet.id === current.id);
    // A form kept while Settings was closed may be older than the list loaded since.
    if (current && !(entry && sameDraft(draftOf(entry.snippet), draftOf(current))))
      throw new SnippetConflictError(entry?.snippet ?? null);
    const revision = entry?.revision ?? null;
    const saved = await savePersonalSnippet(id, next, revision);
    setEntries((list) => {
      const rest = (list ?? []).filter((entry) => entry.snippet.id !== id);
      return saved.snippet && saved.revision
        ? current
          ? (list ?? []).map((entry) =>
              entry.snippet.id === id
                ? { snippet: saved.snippet!, revision: saved.revision! }
                : entry,
            )
          : [...rest, { snippet: saved.snippet, revision: saved.revision }]
        : rest;
    });
    invalidateSnippetCatalogue();
  }
  return (
    <SnippetManager
      key={by}
      name="Your snippets"
      snippets={entries?.map((entry) => entry.snippet) ?? null}
      limit={50}
      status={status}
      onReload={reload}
      save={save}
      newId={() => `me:${crypto.randomUUID()}`}
      unfinished={left && left.by === by ? left.form : null}
      onUnfinished={keep}
    />
  );
}
