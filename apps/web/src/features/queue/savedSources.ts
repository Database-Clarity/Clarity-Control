import { resolveAlias, resolveCompendiumLink, type CompendiumData } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { editorDraftIndex, knownDraftDate, knownDraftUpdates } from '../../services/editorDrafts';
import { blobSha } from '../ai/styleGuide';
import {
  canonicalHash,
  classifiedCategory,
  editorName,
  finderCategoryId,
  itemFor,
  navigationGroups,
} from '../navigation/catalog';
import { compendiumChanges, sourceNeedsUpdate } from '../compendium/tracking';
import { retainedApprovalChanges } from '../compendium/approvalEvidence';
import type { SharedDecisions } from '../compendium/sharedDecisions';
import { editorPath } from './editorPath';
import type { QueueItem } from './model';
import { digest, reviewStamp } from './model';
import type { WorklistEntry } from '../../../../../packages/core/src/worklists';

export function worklistAvailable(hash: number, data: EditorData): boolean {
  try {
    canonicalHash(hash, data); // Reject cyclic identities, while allowing enhanced override paths.
    return (
      resolveAlias(hash, data.aliases) === hash &&
      !data.bundle.tooltips[hash]?.archive &&
      !!itemFor(hash, data)
    );
  } catch {
    return false;
  }
}
export function savedItems(items: WorklistEntry[], data: EditorData): QueueItem[] {
  return items.map((item) => ({
    ...item,
    name:
      item.name ||
      (itemFor(item.hash, data) ? editorName(itemFor(item.hash, data)!) : String(item.hash)),
    key: String(item.hash),
    path: editorPathSafe(item.hash, data),
    detail: worklistStamp(item.hash, data),
  }));
}
/** Unresolvable aliases leave a frozen entry open, without inventing a save baseline. */
export function worklistStamp(hash: number, data: EditorData): string | undefined {
  try {
    return reviewStamp(data.bundle.tooltips[hash], data.aliases);
  } catch {
    return undefined;
  }
}
function editorPathSafe(hash: number, data: EditorData) {
  try {
    return editorPath(hash, data);
  } catch {
    return `/t/${hash}`;
  }
}
/** Empty tooltips with a first draft, except the ones this account rejected in Review. */
export async function draftItems(
  data: EditorData,
  rejected: Record<string, string>,
): Promise<QueueItem[]> {
  const hashes = await editorDraftIndex();
  return savedItems(
    [...hashes]
      .filter(
        (hash) =>
          worklistAvailable(hash, data) &&
          !data.bundle.tooltips[hash]?.text.en?.text.trim() &&
          (!rejected[hash] || rejected[hash] !== knownDraftDate(hash)),
      )
      .map((hash) => ({
        hash,
        name: editorName(itemFor(hash, data)!),
      })),
    data,
  );
}

/** A draft update in a queue: the saved English it is for (a digest), and which draft it is. */
interface DraftUpdateDetail {
  english: string;
  createdAt: string;
}
interface CheckedUpdate {
  text: string;
  basedOnSha: string;
  /** The text's digest when it is the text of `basedOnSha`. */
  english: string | undefined;
}
/** The last check per tooltip: it holds for this text and draft only, whoever saved or asks. */
const checkedUpdates = new Map<number, CheckedUpdate>();
async function checkUpdate(hash: number, text: string, basedOnSha: string) {
  const sha = await blobSha(new TextEncoder().encode(text));
  const checked = { text, basedOnSha, english: sha === basedOnSha ? digest(text) : undefined };
  checkedUpdates.set(hash, checked);
  return checked;
}
/** Tooltips whose saved English is still the text their draft update was written for. */
export async function draftUpdateItems(
  data: EditorData,
  rejected: Record<string, string>,
): Promise<QueueItem[]> {
  await editorDraftIndex();
  const updates = [...knownDraftUpdates()].filter(
    ([hash, { createdAt }]) =>
      data.bundle.tooltips[hash]?.text.en?.text &&
      rejected[hash] !== createdAt &&
      worklistAvailable(hash, data),
  );
  const checked = await Promise.all(
    updates.map(([hash, { basedOnSha }]) => {
      const { text } = data.bundle.tooltips[hash]!.text.en!;
      const last = checkedUpdates.get(hash);
      return last?.text === text && last.basedOnSha === basedOnSha
        ? last
        : checkUpdate(hash, text, basedOnSha);
    }),
  );
  return updates.flatMap(([hash, { createdAt }], index) => {
    const { english } = checked[index]!;
    if (english === undefined) return [];
    const detail: DraftUpdateDetail = { english, createdAt };
    return {
      hash,
      name: editorName(itemFor(hash, data)!),
      key: String(hash),
      path: editorPathSafe(hash, data),
      detail,
    };
  });
}
/** Its English was saved with other text, or the person undid the whole draft. */
export function draftUpdateDone(
  item: QueueItem,
  data: EditorData,
  rejected: Record<string, string>,
): boolean {
  const { english, createdAt } = item.detail as DraftUpdateDetail;
  return (
    rejected[item.hash] === createdAt ||
    digest(data.bundle.tooltips[item.hash]?.text.en?.text ?? '') !== english
  );
}

/** Whether the entry's link asks for a source update or relink. */
export function parityOpen(
  hash: number,
  data: EditorData,
  source: CompendiumData,
  shared?: SharedDecisions,
): boolean {
  if (!worklistAvailable(hash, data)) return false;
  const link = data.bundle.tooltips[hash]?.compendium;
  if (link) return sourceNeedsUpdate(resolveCompendiumLink(link, source));
  return (
    !!shared &&
    !shared.has(hash) &&
    !!retainedApprovalChanges(data, source).get(hash)?.resolution.changed
  );
}
/**
 * The built-in Compendium parity worklist, in finder category order: every saved link whose source
 * text changed since the last English save or review, or that needs relinking.
 */
export function parityItems(
  data: EditorData,
  source: CompendiumData,
  shared?: SharedDecisions,
): QueueItem[] {
  const changed = compendiumChanges(data, source, shared).filter(
    ({ hash, resolution }) => sourceNeedsUpdate(resolution) && worklistAvailable(hash, data),
  );
  const items = savedItems(
    changed.map(({ hash }) => ({ hash, name: editorName(itemFor(hash, data)!) })),
    data,
  );
  return draftGroups(items, data).flatMap((group) => group.items);
}

/** A built-in Drafts worklist: the drafts of one finder category. */
export interface DraftGroup {
  /** The finder section's id. */
  id: string;
  label: string;
  items: QueueItem[];
  /** Drafts for tooltips that already have text. */
  updates?: true;
}
type Section = Omit<DraftGroup, 'items'> & { rank: number };
interface Sections {
  byHash: Map<number, Section>;
  byId: Map<string, Section>;
}
const sections = new WeakMap<EditorData, Sections>();
/** The finder section of every listed entry, ranked in finder order (Globals left out). */
function finderSections(data: EditorData): Sections {
  let found = sections.get(data);
  if (!found) {
    found = { byHash: new Map(), byId: new Map() };
    let groups: ReturnType<typeof navigationGroups> = [];
    try {
      groups = navigationGroups(data, '', []);
    } catch {
      // An alias cycle elsewhere in the catalogue: every draft falls back to its own category.
    }
    for (const group of groups)
      for (const { id, label, items } of group.sections) {
        const section = { id, label, rank: found.byId.size };
        found.byId.set(id, section);
        for (const item of items)
          if (!found.byHash.has(item.hash)) found.byHash.set(item.hash, section);
      }
    sections.set(data, found);
  }
  return found;
}
/**
 * The finder section an entry is listed in. An enhanced variant is listed under its base entry
 * (draftItems already rejected alias cycles); an entry the finder hides (an armor set's selector)
 * goes to its category's section.
 */
function sectionOf(hash: number, data: EditorData): Section {
  const { byHash, byId } = finderSections(data);
  const listed = byHash.get(hash) ?? byHash.get(canonicalHash(hash, data));
  if (listed) return listed;
  const category = classifiedCategory(itemFor(hash, data), data);
  const id = finderCategoryId(category?.id ?? 'other');
  return byId.get(id) ?? { id, label: category?.label ?? 'Other', rank: Infinity };
}
/** Drafts split by finder category, in finder order; categories without drafts are left out. */
export function draftGroups(items: QueueItem[], data: EditorData): DraftGroup[] {
  const groups = new Map<string, DraftGroup & { rank: number }>();
  for (const item of items) {
    const section = sectionOf(item.hash, data);
    const group = groups.get(section.id) ?? { ...section, items: [] };
    group.items.push(item);
    groups.set(section.id, group);
  }
  return [...groups.values()]
    .sort((a, b) => a.rank - b.rank)
    .map(({ id, label, items }) => ({ id, label, items }));
}
