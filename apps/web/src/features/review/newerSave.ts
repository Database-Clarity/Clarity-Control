import { create } from 'zustand';
import { publishableHashInput, stableStringify, type Tooltip } from '@clarity/core';
import { getHistory, getVersion, type HistoryCommit } from '../../services/history';
import { serverError } from '../../services/httpError';
import type { PublishOp } from '../../services/publisher/opStore';
import { translationKey } from '../../services/translationPublish';
import { sameUser, useAuthStore } from '../../stores/auth';
import { applyHeadToData } from '../../stores/conflicts';
import { useDataStore } from '../../stores/data';
import { savedTooltipCommit } from '../../stores/savedOverlay';

/**
 * Tooltips whose saved text changed after this page loaded it, by hash, with their names. Review
 * shows the new text, and names them until each is included again or a publish is started.
 */
export const useNewerSaves = create<{ names: ReadonlyMap<number, string>; clear(): void }>(
  (set) => ({
    names: new Map(),
    clear: () => set(({ names }) => (names.size ? { names: new Map() } : {})),
  }),
);

/** "Frenzy changed after this list loaded. It shows the new text now; …" */
export function newerSavesText(names: readonly string[]): string {
  const one = names.length === 1;
  const who =
    names.length > 3 ? `${names.length} tooltips` : new Intl.ListFormat('en').format(names);
  return `${who} changed after this list loaded. Review the new text${one ? '' : 's'} before you publish ${one ? 'it' : 'them'}.`;
}

const shownText = (hash: number) => useDataStore.getState().data?.bundle.tooltips[hash];
const same = (a: Tooltip | null | undefined, b: Tooltip | null | undefined) =>
  stableStringify(a ?? null) === stableStringify(b ?? null);
/** The saved text, and everything else a publish of it depends on. */
const publishes = (tooltip: Tooltip | null | undefined) =>
  tooltip ? stableStringify([tooltip.text, publishableHashInput(tooltip)]) : null;

/** The tooltip as a commit left it; null when that commit removed it. */
async function versionAt(hash: number, commit: string, signal?: AbortSignal) {
  try {
    return (await getVersion(hash, commit, signal)).tooltip;
  } catch (error) {
    // Only the Worker's own words mean a removal; any other 404 stays an error.
    const [, body] = error instanceof Error ? error.message.split('API HTTP 404: ') : [];
    if (body && serverError(body) === 'Tooltip did not exist at that commit') return null;
    throw error;
  }
}

interface NewerSave {
  hash: number;
  name: string;
  shown: Tooltip | undefined;
  saved: Tooltip | null;
  commit: string;
  at: number | undefined;
}

async function readNewer(
  hash: number,
  name: string,
  newest: HistoryCommit,
  signal?: AbortSignal,
): Promise<NewerSave | undefined> {
  const shown = shownText(hash);
  const saved = await versionAt(hash, newest.commit, signal);
  if (publishes(saved) === publishes(shown)) return undefined;
  const at = newest.date === null ? NaN : Date.parse(newest.date);
  return { hash, name, shown, saved, commit: newest.commit, at: at || undefined };
}

/**
 * Shows the newer texts. That takes them out of the selection, because a tick belongs to one
 * exact saved text. A tooltip this page changed while its text was being read is left alone;
 * false then.
 */
function show(newer: readonly NewerSave[]): boolean {
  const current = newer.filter(({ hash, shown }) => same(shownText(hash), shown));
  if (current.length)
    useNewerSaves.setState(({ names }) => ({
      names: new Map([...names, ...current.map(({ hash, name }) => [hash, name] as const)]),
    }));
  for (const { hash, saved, at, commit } of current) applyHeadToData(hash, saved, at, commit);
  return current.length === newer.length;
}

/** A bundle this much newer than a save holds it, however long its build took. */
const buildTimeMs = 60 * 60 * 1000;

/**
 * Review names who saved the open tooltip last. True when the text on the page is that save's
 * text, or has now become it; false when that is not known, so no name may stand beside it.
 */
export async function showNewestSave(
  hash: number,
  name: string,
  commits: readonly HistoryCommit[],
  signal: AbortSignal,
): Promise<boolean> {
  const newest = commits[0];
  const { data } = useDataStore.getState();
  const shown = shownText(hash);
  if (!newest || !data) return true;
  const known = shown && savedTooltipCommit(shown);
  if (known === newest.commit) return true;
  // This page holds a save the history does not list yet.
  if (known && !commits.some(({ commit }) => commit === known)) return false;
  if (
    newest.date !== null &&
    Date.parse(newest.date) + buildTimeMs < Date.parse(data.bundle.generatedAt)
  )
    return true;
  const { user } = useAuthStore.getState();
  const newer = await readNewer(hash, name, newest, signal);
  if (signal.aborted || !sameUser(useAuthStore.getState().user, user)) return false;
  return !newer || show([newer]);
}

const changedReason = /^(Saved text changed after review|The saved tooltip is missing)\b/;

/** The tooltips a finished publish left out because their saved text is not the reviewed one. */
function changedRows(op: PublishOp): { hash: number; name: string }[] {
  if (op.refusedRows?.length) {
    const refused = new Set(op.refusedRows.map(({ key }) => key));
    return (op.translations ?? []).flatMap(({ row, name }) =>
      row.kind === 'tooltip' && refused.has(translationKey(row)) ? [{ hash: row.hash, name }] : [],
    );
  }
  if (op.held?.length) return op.held.filter(({ reason }) => changedReason.test(reason));
  return op.status === 'stale'
    ? op.hashes.map((hash) => ({ hash, name: op.names?.[hash] ?? `Tooltip ${hash}` }))
    : [];
}

/** Reads the newest saved text of these tooltips, a few at a time, and shows what changed. */
export async function showChanged(rows: readonly { hash: number; name: string }[]) {
  const { user } = useAuthStore.getState();
  const newer: NewerSave[] = [];
  for (let at = 0; at < rows.length; at += 6)
    for (const found of await Promise.all(
      rows.slice(at, at + 6).map(async ({ hash, name }) => {
        const [newest] = (await getHistory(hash)).commits;
        return newest && readNewer(hash, name, newest);
      }),
    ))
      if (found) newer.push(found);
  if (sameUser(useAuthStore.getState().user, user)) show(newer);
}

const checked = new Set<string>();

/**
 * Review follows each publish that was refused because a saved text changed: it shows the new
 * text, once per publish. Shared texts and translations also come with the next list.
 */
export function followRefusals(ops: readonly PublishOp[]): void {
  for (const op of ops) {
    const rows = changedRows(op);
    const listed = !!op.refusedGlobals?.length || !!op.refusedRows?.length;
    if ((!rows.length && !listed) || checked.has(op.opId)) continue;
    checked.add(op.opId);
    // A failed read is asked again when the publishes change, or when Review opens again.
    void showChanged(rows).catch(() => checked.delete(op.opId));
    if (listed) void useDataStore.getState().load({ background: true, fresh: true });
  }
}
