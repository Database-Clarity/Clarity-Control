import { create } from 'zustand';
import { publishableHashInput, stableStringify, type Tooltip } from '@clarity/core';
import { getHistory, getVersion, type HistoryCommit } from '../../services/history';
import { serverError } from '../../services/httpError';
import type { PublishOp } from '../../services/publisher/opStore';
import { translationKey } from '../../services/translationPublish';
import { sameUser, useAuthStore } from '../../stores/auth';
import { applyHeadToData } from '../../stores/conflicts';
import { useDataStore } from '../../stores/data';
import { savedTooltipAt, savedTooltipCommit } from '../../stores/savedOverlay';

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

/** When the English was written. Only its times are in the order of the saves: the Worker sees to it. */
const englishAt = (tooltip: Tooltip | null | undefined) =>
  Date.parse(tooltip?.text.en?.updatedAt ?? '');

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

/** GitHub's clock dates the commits and the Worker's this tab's saves: allow them to differ a little. */
const clockSkewMs = 5 * 1000;

/** A bundle this much newer than a save holds it, however long its build took. */
const buildTimeMs = 60 * 60 * 1000;

/**
 * The newest save of a tooltip, and its text where this page shows another one. No `newest` when
 * that is not known.
 */
async function readNewest(
  hash: number,
  name: string,
  signal?: AbortSignal,
): Promise<{ shown: Tooltip | undefined; newest?: HistoryCommit; newer?: NewerSave }> {
  // Taken before asking: a text that lands here meanwhile can be newer than the answer.
  const shown = shownText(hash);
  const [newest, ...older] = (await getHistory(hash, 1, signal)).commits;
  const { data } = useDataStore.getState();
  if (!newest || !data) return { shown, newest };
  const known = shown && savedTooltipCommit(shown);
  if (known === newest.commit) return { shown, newest };
  // Either the history does not list this page's save yet, or that save wrote nothing and its
  // commit is another tooltip's.
  const unlisted = known && !older.some(({ commit }) => commit === known);
  const at = (newest.date !== null && Date.parse(newest.date)) || undefined;
  if (!known && at && at + buildTimeMs < Date.parse(data.bundle.generatedAt))
    return { shown, newest };
  const saved = await versionAt(hash, newest.commit, signal);
  if (publishes(saved) === publishes(shown)) return { shown, newest };
  // Without the listing, only a later save is surely not the one before this page's.
  const savedAt = shown && savedTooltipAt(shown);
  const later = !!at && !!savedAt && at > savedAt + clockSkewMs;
  return unlisted && !later && !(englishAt(saved) > englishAt(shown))
    ? { shown }
    : { shown, newest, newer: { hash, name, shown, saved, commit: newest.commit, at } };
}

/**
 * Shows the newer texts. That takes them out of the selection, because a tick belongs to one
 * exact saved text. A tooltip this page changed while its text was being read is left alone.
 */
function show(newer: readonly NewerSave[]): void {
  const current = newer.filter(({ hash, shown }) => same(shownText(hash), shown));
  if (current.length)
    useNewerSaves.setState(({ names }) => ({
      names: new Map([...names, ...current.map(({ hash, name }) => [hash, name] as const)]),
    }));
  for (const { hash, saved, at, commit } of current) applyHeadToData(hash, saved, at, commit);
}

/**
 * Who saved the open tooltip last, with that save's text on the page. Null when that is not known,
 * so no name stands beside another text.
 */
export async function newestSave(
  hash: number,
  name: string,
  signal: AbortSignal,
): Promise<HistoryCommit | null> {
  const { user } = useAuthStore.getState();
  const { shown, newest, newer } = await readNewest(hash, name, signal);
  if (
    !newest ||
    signal.aborted ||
    !sameUser(useAuthStore.getState().user, user) ||
    !same(shownText(hash), shown)
  )
    return null;
  if (newer) show([newer]);
  return newest;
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
    for (const read of await Promise.all(
      rows.slice(at, at + 6).map(({ hash, name }) => readNewest(hash, name)),
    ))
      if (read.newer) newer.push(read.newer);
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
