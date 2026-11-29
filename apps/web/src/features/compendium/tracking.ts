import {
  resolveCompendiumLink,
  withCompendiumMatchingIndex,
  type CompendiumData,
  type CompendiumResolution,
} from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { retainedApprovalChanges } from './approvalEvidence';
import type { SharedDecisions } from './sharedDecisions';

/** The linked text changed or the link needs relinking; a moved row with the same text does not. */
export function sourceNeedsUpdate(resolution: CompendiumResolution): boolean {
  return !('row' in resolution) || resolution.changed;
}

const cache = new WeakMap<
  EditorData,
  {
    data: CompendiumData;
    saved: ReturnType<typeof findChanges>;
    all: ReturnType<typeof findChanges>;
  }
>();
/** Saved links and, with a known shared snapshot, retained approvals whose source changed. */
export function compendiumChanges(
  editor: EditorData,
  data: CompendiumData,
  shared?: SharedDecisions,
) {
  let cached = cache.get(editor);
  if (cached?.data !== data) {
    const changes = withCompendiumMatchingIndex(data, () => findChanges(editor, data));
    cache.set(
      editor,
      (cached = { data, saved: changes.filter(({ approved }) => !approved), all: changes }),
    );
  }
  if (!shared) return cached.saved;
  return shared.size
    ? cached.all.filter(({ hash, approved }) => !approved || !shared.has(hash))
    : cached.all;
}

function findChanges(editor: EditorData, data: CompendiumData) {
  const saved = Object.values(editor.bundle.tooltips).flatMap(({ hash, compendium: link }) => {
    if (!link) return [];
    const resolution = resolveCompendiumLink(link, data);
    return resolution.status === 'ok' ? [] : [{ hash, link, resolution, approved: false }];
  });
  const approved = [...retainedApprovalChanges(editor, data).values()].map(
    ({ hash, link, resolution }) => ({ hash, link, resolution, approved: true }),
  );
  return [...saved, ...approved].sort(
    (a, b) => b.link.snapshotAt.localeCompare(a.link.snapshotAt) || a.hash - b.hash,
  );
}
