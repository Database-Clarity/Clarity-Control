/**
 * Review's Drafts view: which agent-written drafts wait, in which group each one is, and what this
 * browser holds of it already. The group comes from the texts and the note, never from a label.
 */
import { showcaseTooltipHash, type Tooltip } from '@clarity/core';
import { inSlices, isDraftUpdate, type EditorDraft } from '../../../services/editorDrafts';
import { sameContent } from '../../../services/sameContent';
import { combinedDraftBase } from '../../../services/save/openReview';
import type { Drafts } from '../../../services/draftStorage';
import type { EditorData } from '../../../stores/data';
import { rejectedAt } from '../../ai/draftNotes';
import { draftReferenceAdds } from '../../associations/associations';
import { editorName, itemFor } from '../../navigation/catalog';
import { tooltipFor } from '../../navigation/catalogItem';
import { draftGroups, savedItems, worklistAvailable } from '../../queue/savedSources';
import { draftSize, onlyLeavesOut } from './size';

/** In list order. */
export const draftGroupIds = [
  'numbers',
  'durations',
  'copies',
  'small',
  'large',
  'call',
  'new',
] as const;
export type DraftGroupId = (typeof draftGroupIds)[number];
export const groupLabels: Record<DraftGroupId, string> = {
  numbers: 'Numbers only',
  durations: 'Durations only',
  copies: 'Prismatic copies',
  small: 'Small edits',
  large: 'Larger edits',
  call: 'Needs your call',
  new: 'New texts',
};
/** The filter's own choice beside the groups: what this account rejected. */
export const rejectedGroup = 'rejected';
/** Rows that show their whole change in the list. */
export const isTrivial = (group: DraftGroupId) => !['large', 'call', 'new'].includes(group);

export interface DraftRow {
  hash: number;
  name: string;
  category: { id: string; label: string };
  /** Its page in the editor. */
  path: string;
  draft: EditorDraft;
  group: DraftGroupId;
}

/** What deciding a row, and undoing that, needs of it. */
export type DecidedDraft = Pick<DraftRow, 'hash' | 'name' | 'draft'>;

const groups = new WeakMap<EditorDraft, DraftGroupId>();
function groupOf(draft: EditorDraft): DraftGroupId {
  let group = groups.get(draft);
  if (!group) {
    const { copyOf, question, mismatchNote = '' } = draft;
    // The writer asks the owner to decide something; older drafts ask in their note.
    if (question || /\bowner:/i.test(mismatchNote)) group = 'call';
    else if (isDraftUpdate(draft)) group = draftSize(draft.basedOn, draft.english);
    else group = copyOf && onlyLeavesOut(copyOf.text, draft.english) ? 'copies' : 'new';
    groups.set(draft, group);
  }
  return group;
}
/** The normal version a Prismatic copy is compared with. One that adds words is a new text. */
const originalOf = (draft: EditorDraft) =>
  !isDraftUpdate(draft) && groupOf(draft) !== 'new' ? draft.copyOf : undefined;
/** The text a draft changes: the saved one, or the original's for a Prismatic copy. */
export const textBefore = (draft: EditorDraft) => draft.basedOn ?? originalOf(draft)?.text ?? '';
export function originalName(draft: EditorDraft, data: EditorData): string | undefined {
  const original = originalOf(draft);
  if (!original) return undefined;
  const item = itemFor(original.hash, data);
  return item ? editorName(item) : 'the normal version';
}
/** "Shortened from Jolt.", for a Prismatic copy that comes with the normal version's text. */
export function originNote(draft: EditorDraft, data: EditorData): string | undefined {
  const name = originalName(draft, data);
  if (!name) return undefined;
  return onlyLeavesOut(textBefore(draft), draft.english)
    ? `Shortened from ${name}.`
    : `Based on ${name}, with other changes.`;
}
/** Compares every draft's texts ahead, in slices: the rows are then ready at once. */
export const prepareGroups = (drafts: Iterable<EditorDraft>) => inSlices(drafts, groupOf);

export const savedEnglish = (hash: number, data: EditorData) =>
  data.bundle.tooltips[hash]?.text.en?.text ?? '';

/** A draft counts for the saved text it was written for only, and an empty tooltip has none. */
const fits = (draft: EditorDraft, saved: string) =>
  isDraftUpdate(draft) ? draft.basedOn === saved : !/\S/.test(saved);

/** The saved text is still the one this draft was written for. */
export const fitsSaved = (draft: EditorDraft, data: EditorData) =>
  fits(draft, savedEnglish(draft.hash, data));

/** The drafts that Review can show, by category in finder order. */
function rowsOf(
  data: EditorData,
  drafts: ReadonlyMap<number, EditorDraft>,
  wanted: (draft: EditorDraft) => boolean,
): DraftRow[] {
  const listed = [...drafts.values()].filter(
    (draft) =>
      draft.hash > 3 &&
      draft.hash !== showcaseTooltipHash &&
      wanted(draft) &&
      worklistAvailable(draft.hash, data) &&
      combinedDraftBase(draft.hash, data) === undefined,
  );
  const items = savedItems(
    listed.map(({ hash }) => ({ hash, name: editorName(itemFor(hash, data)!) })),
    data,
  );
  return draftGroups(items, data).flatMap(({ id, label, items }) =>
    items.map(({ hash, name, path }): DraftRow => {
      const draft = drafts.get(hash)!;
      return {
        hash,
        name,
        path: path!,
        category: { id, label },
        draft,
        group: groupOf(draft),
      };
    }),
  );
}

/** Every draft that can be decided now: by group, and in a group by category in finder order. */
export function waitingDrafts(
  data: EditorData,
  drafts: ReadonlyMap<number, EditorDraft>,
  rejected: Readonly<Record<string, string>>,
): DraftRow[] {
  const rows = rowsOf(
    data,
    drafts,
    (draft) => rejected[draft.hash] !== draft.createdAt && fitsSaved(draft, data),
  );
  return draftGroupIds.flatMap((group) => rows.filter((row) => row.group === group));
}

/**
 * What this account rejected, newest first. When, only the browser knows that did it: the others
 * follow, the newest draft first. A draft that was replaced since is gone.
 */
export function rejectedRows(
  data: EditorData,
  drafts: ReadonlyMap<number, EditorDraft>,
  rejected: Readonly<Record<string, string>>,
): DraftRow[] {
  return rowsOf(data, drafts, (draft) => rejected[draft.hash] === draft.createdAt)
    .map((row) => ({
      row,
      at: rejectedAt(row.draft) ?? 0,
      written: Date.parse(row.draft.createdAt),
    }))
    .sort((a, b) => b.at - a.at || b.written - a.written)
    .map(({ row }) => row);
}

export interface DraftFilter {
  query: string;
  group: string;
  category: string;
}
export function matchesDraft(row: DraftRow, { query, group, category }: DraftFilter): boolean {
  if (group && group !== rejectedGroup && row.group !== group) return false;
  if (category && row.category.id !== category) return false;
  const words = query.trim().toLowerCase();
  if (!words) return true;
  const { question = '', mismatchNote = '' } = row.draft;
  return `${row.name} ${row.category.label} ${row.hash} ${question} ${mismatchNote}`
    .toLowerCase()
    .includes(words);
}

/** The associations accepting a draft adds, as loading it in the editor does. */
export const addedReferences = (draft: EditorDraft, base: Tooltip, data: EditorData) =>
  draft.references?.length
    ? draftReferenceAdds(data, draft.hash, base.associated, draft.references)
    : [];

/** The tooltip as accepting the draft leaves it, for the comparison beside the list. */
export function withDraft(
  draft: EditorDraft,
  data: EditorData,
): { before: Tooltip; after: Tooltip } {
  const before = tooltipFor(draft.hash, data);
  return {
    before,
    after: {
      ...before,
      associated: [...before.associated, ...addedReferences(draft, before, data)],
    },
  };
}

/** `accepted`: this browser's unsaved edit is this draft and nothing else. `own`: any other edit. */
export type DraftState = 'waiting' | 'accepted' | 'own' | 'rejected';
const states = new WeakMap<
  Drafts[string],
  { draft: EditorDraft; data: EditorData; own: boolean }
>();
export function draftState(
  row: DecidedDraft,
  local: Drafts[string] | undefined,
  data: EditorData,
): DraftState {
  if (!local) return 'waiting';
  let known = states.get(local);
  if (known?.draft !== row.draft || known.data !== data) {
    const { base, next } = local;
    known = {
      draft: row.draft,
      data,
      own: !(
        next.text.en?.text === row.draft.english &&
        fits(row.draft, base.text.en?.text ?? '') &&
        !local.translationRevisions &&
        sameContent(next, {
          ...base,
          associated: [...base.associated, ...addedReferences(row.draft, base, data)],
          text: { ...base.text, en: next.text.en },
        })
      ),
    };
    states.set(local, known);
  }
  return known.own ? 'own' : 'accepted';
}

export { isDraftUpdate, type EditorDraft };
