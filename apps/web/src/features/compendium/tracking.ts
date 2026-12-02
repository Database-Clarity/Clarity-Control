import {
  resolveCompendiumLink,
  retainCompendiumMatchingIndex,
  withCompendiumMatchingIndex,
  type CompendiumData,
  type CompendiumLink,
  type CompendiumResolution,
} from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { retainedApprovalChanges } from './approvalEvidence';
import type { SharedDecisions } from './sharedDecisions';

/** The linked text changed or the link needs relinking; a moved row with the same text does not. */
export function sourceNeedsUpdate(resolution: CompendiumResolution): boolean {
  return !('row' in resolution) || resolution.changed;
}

type Change = {
  hash: number;
  link: CompendiumLink;
  resolution: CompendiumResolution;
  approved: boolean;
};
type Changes = { data: CompendiumData; saved: Change[]; all: Change[] };
const cache = new WeakMap<EditorData, Changes>();

function visibleChanges(cached: Changes, shared?: SharedDecisions) {
  if (!shared) return cached.saved;
  return shared.size
    ? cached.all.filter(({ hash, approved }) => !approved || !shared.has(hash))
    : cached.all;
}

function finishChanges(editor: EditorData, data: CompendiumData, changes: Change[]) {
  changes.sort((a, b) => b.link.snapshotAt.localeCompare(a.link.snapshotAt) || a.hash - b.hash);
  const cached = { data, saved: changes.filter(({ approved }) => !approved), all: changes };
  cache.set(editor, cached);
  return cached;
}
/** Saved links and, with a known shared snapshot, retained approvals whose source changed. */
export function compendiumChanges(
  editor: EditorData,
  data: CompendiumData,
  shared?: SharedDecisions,
) {
  let cached = cache.get(editor);
  if (cached?.data !== data) {
    cached = withCompendiumMatchingIndex(data, () =>
      finishChanges(
        editor,
        data,
        [...findChanges(editor, data)].filter((change) => !!change),
      ),
    );
  }
  return visibleChanges(cached, shared);
}

export function preparedCompendiumCount(
  editor: EditorData,
  data: CompendiumData,
  shared?: SharedDecisions,
): number | undefined {
  const cached = cache.get(editor);
  return cached?.data === data ? visibleChanges(cached, shared).length : undefined;
}

/** Prime the tab badge's cache in short tasks so a cold count cannot block a wheel gesture. */
export function prepareCompendiumChanges(
  editor: EditorData,
  data: CompendiumData,
  ready: () => void,
  failed: () => void,
) {
  // The downloaded source is replaced on refresh. Reuse its lookup tables between slices.
  retainCompendiumMatchingIndex(data);
  const changes: Change[] = [];
  const entries = findChanges(editor, data);
  function run() {
    try {
      if (cache.get(editor)?.data === data) {
        ready();
        return;
      }
      const end = performance.now() + 6;
      const complete = withCompendiumMatchingIndex(data, () => {
        do {
          const entry = entries.next();
          if (entry.done) return true;
          if (entry.value) changes.push(entry.value);
        } while (performance.now() < end);
        return false;
      });
      if (complete) {
        finishChanges(editor, data, changes);
        ready();
      } else timer = setTimeout(run, 0);
    } catch {
      failed();
    }
  }
  let timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
}

function* findChanges(editor: EditorData, data: CompendiumData): Generator<Change | undefined> {
  for (const { hash, compendium: link } of Object.values(editor.bundle.tooltips)) {
    if (!link) continue;
    const resolution = resolveCompendiumLink(link, data);
    yield resolution.status === 'ok' ? undefined : { hash, link, resolution, approved: false };
  }
  for (const { hash, link, resolution } of retainedApprovalChanges(editor, data).values())
    yield { hash, link, resolution, approved: true };
}
