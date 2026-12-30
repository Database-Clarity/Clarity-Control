import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { EditorDraft } from '../../../services/editorDrafts';
import { useDataStore, type EditorData } from '../../../stores/data';
import { useDraftStore } from '../../../stores/drafts';
import { useRejectedDrafts } from '../../ai/rejectedDrafts';
import {
  draftState,
  matchesDraft,
  rejectedGroup,
  rejectedRows,
  waitingDrafts,
  type DraftFilter,
  type DraftRow,
  type DraftState,
} from './model';
import { useDraftReview } from './store';

/** The view's own part of the URL; Saved and Batches keep theirs. */
export const draftParam = 'draft';
const filterParams = { query: 'draftFind', group: 'draftSize', category: 'draftCategory' } as const;

const none: DraftRow[] = [];
/** The header, the list, and the page share the computed lists. */
let last: { key: readonly unknown[]; waiting: DraftRow[]; rejected: DraftRow[] } | undefined;
function rowsOf(
  data: EditorData,
  drafts: ReadonlyMap<number, EditorDraft>,
  rejected: Readonly<Record<string, string>>,
) {
  const key = [data, drafts, rejected];
  if (!last || last.key.some((part, at) => part !== key[at]))
    last = {
      key,
      waiting: waitingDrafts(data, drafts, rejected),
      rejected: rejectedRows(data, drafts, rejected),
    };
  return last;
}

export interface DraftsView {
  data: EditorData | null;
  /** Every draft that waits; null until they are read. */
  rows: readonly DraftRow[] | null;
  /** What this account rejected, newest first. */
  rejected: readonly DraftRow[];
  /** The filter shows the rejected ones instead of the waiting ones. */
  onRejected: boolean;
  /** The ones the filter shows. */
  matching: readonly DraftRow[];
  /** Those outside collapsed groups, as the keys walk them. */
  shown: readonly DraftRow[];
  current: DraftRow | undefined;
  /** The draft the address names. */
  asked: string | null;
  filter: DraftFilter;
  stateOf(row: DraftRow): DraftState;
  open(hash: number): void;
  setFilter(change: Partial<DraftFilter>): void;
}

/** The rows as shown with the open one: when the open one leaves (saved, rejected), its next one takes over. */
let place: readonly DraftRow[] = [];
function openRow(
  shown: readonly DraftRow[],
  asked: string | null,
  stateOf: (row: DraftRow) => DraftState,
): DraftRow | undefined {
  const named = shown.find(({ hash }) => String(hash) === asked);
  if (named) {
    place = shown;
    return named;
  }
  const from = place.findIndex(({ hash }) => String(hash) === asked);
  if (from >= 0) {
    const left = new Map(shown.map((row) => [row.hash, row]));
    for (const { hash } of place.slice(from)) {
      const row = left.get(hash);
      if (row) return row;
    }
  }
  return shown.find((row) => stateOf(row) === 'waiting') ?? shown[0];
}

export function useDraftsView(): DraftsView {
  const data = useDataStore((state) => state.data);
  const local = useDraftStore((state) => state.drafts);
  const drafts = useDraftReview((state) => state.drafts);
  const collapsed = useDraftReview((state) => state.collapsed);
  const rejected = useRejectedDrafts();
  const [params, setParams] = useSearchParams();
  const lists = data && drafts ? rowsOf(data, drafts, rejected) : null;
  const query = params.get(filterParams.query) ?? '';
  const group = params.get(filterParams.group) ?? '';
  const category = params.get(filterParams.category) ?? '';
  const filter = useMemo(() => ({ query, group, category }), [query, group, category]);
  const onRejected = group === rejectedGroup;
  const listed = (onRejected ? lists?.rejected : lists?.waiting) ?? none;
  const matching = useMemo(
    () => listed.filter((row) => matchesDraft(row, filter)),
    [listed, filter],
  );
  const shown = useMemo(
    () => (onRejected ? matching : matching.filter((row) => !collapsed.has(row.group))),
    [matching, collapsed, onRejected],
  );
  const stateOf = useCallback(
    (row: DraftRow) =>
      rejected[row.hash] === row.draft.createdAt
        ? 'rejected'
        : draftState(row, local[row.hash], data!),
    [local, data, rejected],
  );
  const asked = params.get(draftParam);
  const current = useMemo(() => openRow(shown, asked, stateOf), [shown, asked, stateOf]);
  const change = (edit: (next: URLSearchParams) => void) =>
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        edit(next);
        return next;
      },
      { replace: true },
    );
  return {
    data,
    rows: lists?.waiting ?? null,
    rejected: lists?.rejected ?? none,
    onRejected,
    matching,
    shown,
    current,
    asked,
    filter,
    stateOf,
    open: (hash) => change((next) => next.set(draftParam, String(hash))),
    setFilter: (values) =>
      change((next) => {
        for (const [name, value] of Object.entries(values)) {
          const param = filterParams[name as keyof DraftFilter];
          if (value) next.set(param, value);
          else next.delete(param);
        }
      }),
  };
}
