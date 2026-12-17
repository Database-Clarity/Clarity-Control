import { globalDocument, globalIdSchema, langSchema, type Lang, type Tooltip } from '@clarity/core';
import { z } from 'zod';
import { useAuthStore } from '../../stores/auth';
import { useConflictStore } from '../../stores/conflicts';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import type { SaveConflict } from '../api';
import { savedGlobals } from '../globalDrafts';

/** Where globals kept their own drafts before they shared the tooltips' store. */
const prefix = 'clarity:global-draft:';
const draftSchema = z.object({ body: z.string(), revision: z.string().optional() });

interface OldDraft {
  key: string;
  lang: Lang;
  body: string;
  revision?: string;
}

/** This account's old drafts by stable ID. Values nobody can read stay where they are. */
function oldDrafts(account: string): Map<string, OldDraft[]> {
  const found = new Map<string, OldDraft[]>();
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index);
    if (!key?.startsWith(`${prefix}${account}:`)) continue;
    const [id = '', language] = key.slice(prefix.length + account.length + 1).split(':');
    const lang = langSchema.safeParse(language);
    if (!globalIdSchema.safeParse(id).success || !lang.success) continue;
    let value: unknown;
    try {
      value = JSON.parse(localStorage.getItem(key) ?? 'null');
    } catch {
      continue;
    }
    const draft = draftSchema.safeParse(value);
    if (draft.success)
      found.set(id, [...(found.get(id) ?? []), { key, lang: lang.data, ...draft.data }]);
  }
  return found;
}

/**
 * Moves them into the ordinary drafts, once: each is deleted only after the new one is stored.
 * An edit of text that was saved again since opens as a conflict, mine against theirs.
 */
async function carryOver(account: string, author: string): Promise<void> {
  const { drafts, generation } = useDraftStore.getState();
  const { data } = useDataStore.getState();
  if (!data) return;
  const entries = new Map(savedGlobals(data.bundle).map((entry) => [entry.id, entry]));
  const moved: string[] = [];
  const conflicts: SaveConflict[] = [];
  for (const [id, old] of oldDrafts(account)) {
    const entry = entries.get(id);
    if (!entry) continue;
    // Removed since: the draft keeps its text, and saving it asks what to do.
    const saved = globalDocument({ ...entry, tombstone: undefined });
    const current = drafts[id]?.next ?? saved;
    const at = new Date().toISOString();
    const stale: Lang[] = [];
    let next: Tooltip = current;
    for (const { key, lang, body, revision } of old) {
      const text = saved.text[lang]?.text;
      // An edit made in the new editor is the newer one.
      if (current.text[lang]?.text !== text) continue;
      moved.push(key);
      if (body === (text ?? '')) continue;
      if (text !== undefined && revision !== undefined && revision !== entry.revision)
        stale.push(lang);
      next = {
        ...next,
        text: { ...next.text, [lang]: { text: body, updatedAt: at, updatedBy: author } },
      };
    }
    if (next === current) continue;
    useDraftStore.getState().updateDraftsAt([{ key: id, base: saved, update: () => next }]);
    if (!stale.length) continue;
    // What the edit started from is not known any more, so nothing merges by itself.
    const text = { ...saved.text };
    for (const lang of stale) text[lang] = { ...text[lang]!, text: '' };
    conflicts.push({
      hash: saved.hash,
      global: id,
      entry,
      base: { ...saved, text },
      head: saved,
      next,
      fields: stale.map((lang) => `text.${lang}`),
    });
  }
  if (conflicts.length) useConflictStore.getState().begin(conflicts);
  if (!moved.length) return;
  await useDraftStore.getState().flush();
  const after = useDraftStore.getState();
  if (after.error || after.generation !== generation) return;
  for (const key of moved) localStorage.removeItem(key);
}

/** Runs the move for each account once its drafts and the globals are loaded. */
export function startGlobalDraftCarryOver(): () => void {
  let done: string | undefined;
  const run = () => {
    const { user, loading } = useAuthStore.getState();
    const { hydrated, owner, external, error } = useDraftStore.getState();
    const account = user?.login ?? 'signed-out';
    if (loading || !hydrated || external || error) return;
    if (done === account || owner !== (user ? String(user.id) : null)) return;
    if (!useDataStore.getState().data?.bundle.globals) return;
    done = account;
    // Without local storage there are no old drafts to move.
    void carryOver(account, user?.login ?? 'local draft').catch(() => {});
  };
  const stops = [
    useAuthStore.subscribe(run),
    useDraftStore.subscribe(run),
    useDataStore.subscribe(run),
  ];
  run();
  return () => stops.forEach((stop) => stop());
}
