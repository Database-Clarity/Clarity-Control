import {
  compendiumCellSchema,
  normaliseCompendiumName,
  resolveCompendiumLink,
  withCompendiumMatchingIndex,
  type CompendiumCell,
  type CompendiumData,
  type CompendiumLink,
  type CompendiumMatch,
} from '@clarity/core';
import reviewed from './owner-reviewed.json';
import shipped from './approved-guidance.v1.json';
import type { EditorData } from '../../stores/data';
import { itemFor } from '../navigation/catalog';
import type { GuidanceDocument, GuidanceReference } from './guidanceSchema';
import { categoryId, reviewCategories } from './reviewCategories';
import { emptyProgress, sourceFingerprint } from './reviewProgress';
import { applyReviewProgress, reviewEvidence } from './reviewQueue';
import { classifyScope } from './reviewScope';
import { provenSourceLink, referenceEvidenceCurrent } from './sampleReferences';

type Approval = { name: string; categoryId: string; gid: string; approvedSnapshot?: unknown };
const approvals: Record<string, Approval> = { ...reviewed.verified, ...reviewed.reapproved };
const cells = new WeakMap<object, CompendiumCell>();
function approvalCell(input: unknown) {
  if (!input || typeof input !== 'object') return;
  const cached = cells.get(input);
  if (cached) return cached;
  const parsed = compendiumCellSchema.safeParse(input);
  if (!parsed.success) return;
  cells.set(input, parsed.data);
  return parsed.data;
}

/** Read-only comparison evidence; never creates a tooltip snapshot or approval. */
export function approvalEvidence(
  hash: number,
  name: string,
  categoryId: string,
  match: CompendiumMatch,
) {
  const approval = approvals[hash];
  if (
    approval?.name === name &&
    approval.categoryId === `catalog:${categoryId}` &&
    approval.gid === match.tab.gid &&
    approval.name === match.row.name &&
    approval.approvedSnapshot
  ) {
    const cell = approvalCell(approval.approvedSnapshot);
    if (cell) return cell;
  }
  const reference = shippedReference(hash, categoryId);
  if (
    reference?.name !== name ||
    reference.link?.gid !== match.tab.gid ||
    reference.link.rowKey !== match.row.name ||
    reference.link.setBonusPieces !== match.setBonusPieces
  )
    return;
  return approvalCell(reference.link.snapshot);
}

interface Proof {
  gid: string;
  name: string;
  categoryId: string;
  mode?: string;
  rows: { name: string; cellEvidence: string }[];
}
const proofs: Record<string, Proof> = {
  ...reviewed.verified,
  ...Object.fromEntries(
    Object.entries(reviewed.reapproved).map(([hash, record]) => [
      hash,
      { ...record, rows: [record] },
    ]),
  ),
};

/** Whether the approved rows are still the source, as reviewedOwnerDecision reads them. */
function proofHolds({ gid, mode, rows: approved }: Proof, source: CompendiumData) {
  const key = (name: string, evidence: string) => JSON.stringify([name, evidence]);
  const name = normaliseCompendiumName(approved[0].name);
  const now = (source.tabs.find((tab) => tab.gid === gid)?.rows ?? [])
    .filter((row) => row.nameNorm === name)
    .map((row) => key(row.name, sourceFingerprint(row.cell)));
  const then = approved.map((row) => key(row.name, row.cellEvidence));
  // A verified source is all of its rows; a re-approved row or armour card is the one named.
  return mode === 'multi' || mode === 'single'
    ? now.length === then.length && now.sort().join() === then.sort().join()
    : now.includes(then[0]);
}

/** The link the owner approved for this entry, as it was then. */
export function approvedLink({
  hash,
  name,
  category,
}: {
  hash: number;
  name: string;
  category: string;
}): CompendiumLink | undefined {
  const reference = shippedReference(hash, category);
  return reference?.name === name ? reference.link : undefined;
}

const changedIn = new WeakMap<CompendiumData, Map<string, boolean>>();
/** Whether the owner approved a link for this entry whose source cells are no longer the same. */
export function approvedSourceChanged(
  entry: { hash: number; name: string; category: string },
  source: CompendiumData,
): boolean {
  let answers = changedIn.get(source);
  if (!answers) changedIn.set(source, (answers = new Map()));
  const key = `${entry.hash}|${entry.category}|${entry.name}`;
  let answer = answers.get(key);
  if (answer === undefined) answers.set(key, (answer = sourceChanged(entry, source)));
  return answer;
}

function sourceChanged(
  entry: { hash: number; name: string; category: string },
  source: CompendiumData,
): boolean {
  const proof = proofs[entry.hash];
  if (proof?.name === entry.name && proof.categoryId === `catalog:${entry.category}`)
    return !proofHolds(proof, source);
  const link = approvedLink(entry);
  if (!link) return false;
  const resolution = resolveCompendiumLink(link, source);
  return !('row' in resolution) || resolution.changed;
}

function shippedReference(hash: number, categoryId: string) {
  const category = shipped.categories[`catalog:${categoryId}` as keyof typeof shipped.categories];
  return (category?.references as Record<string, GuidanceReference> | undefined)?.[hash];
}

const shippedReferences = Object.values(shipped.categories).flatMap(
  ({ references }) => Object.values(references ?? {}) as GuidanceReference[],
);
const retained = new WeakMap<
  EditorData,
  { source: CompendiumData; changes: ReturnType<typeof findRetained> }
>();

/** A local reference for a different decision keeps its precedence over shipped evidence. */
export function overridesApproval(
  local: GuidanceDocument | undefined,
  candidate: { reference: GuidanceReference },
) {
  const { reference } = candidate;
  const override = local?.categories[reference.categoryId]?.references?.[reference.hash];
  return (
    !!override &&
    (override.decision !== reference.decision || override.sourceHash !== reference.sourceHash)
  );
}

/** Original owner selections that still resolve, kept as read-only comparison evidence. */
export function retainedApprovalChanges(editor: EditorData, source: CompendiumData) {
  const cached = retained.get(editor);
  if (cached?.source === source) return cached.changes;
  const changes = withCompendiumMatchingIndex(source, () => findRetained(editor, source));
  retained.set(editor, { source, changes });
  return changes;
}

function findRetained(editor: EditorData, source: CompendiumData) {
  const candidates = new Map(
    shippedReferences.flatMap((reference) => {
      const { hash, name } = reference;
      if (reference.decision !== 'accepted' && reference.decision !== 'picked') return [];
      if (editor.bundle.tooltips[hash]?.compendium || proofs[hash]) return [];
      const item = itemFor(hash, editor);
      if (!item || item.name !== name || categoryId(item.categoryId) !== reference.categoryId)
        return [];
      const link = provenSourceLink(reference);
      if (!link) return [];
      const resolution = resolveCompendiumLink(link, source);
      if (!('row' in resolution) || resolution.status === 'ok') return [];
      return [[hash, { hash, link, resolution, reference }] as const];
    }),
  );
  if (!candidates.size) return candidates;
  const entries = applyReviewProgress(
    reviewEvidence(editor, source, {}, '', candidates.keys()),
    emptyProgress(),
  );
  const groups = reviewCategories(entries, editor, new Map(), false, false, source);
  const confirmed = new Set(
    groups.flatMap(({ id, entries }) =>
      entries.flatMap((entry) =>
        !classifyScope(entry, id) &&
        referenceEvidenceCurrent(candidates.get(entry.hash)!.reference, entry)
          ? [entry.hash]
          : [],
      ),
    ),
  );
  for (const hash of candidates.keys()) if (!confirmed.has(hash)) candidates.delete(hash);
  return candidates;
}

/**
 * Whether an entry has approval evidence its matched row may be compared with, before that row
 * is known. Loading geometry only: the row still decides whether the evidence applies.
 */
export function mayHaveApprovalEvidence(hash: number, name: string, categoryId: string) {
  const approval = approvals[hash];
  if (
    approval?.name === name &&
    approval.categoryId === `catalog:${categoryId}` &&
    approval.approvedSnapshot
  )
    return true;
  const reference = shippedReference(hash, categoryId);
  return reference?.name === name && !!reference.link?.snapshot;
}
