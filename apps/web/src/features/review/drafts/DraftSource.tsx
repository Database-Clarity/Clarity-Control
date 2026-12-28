import { useMemo } from 'react';
import {
  normaliseRuns,
  resolveCompendiumLink,
  type CompendiumCell,
  type CompendiumData,
  type CompendiumLink,
} from '@clarity/core';
import { rangeCells, type EditorDraft } from '../../../services/editorDrafts';
import { isPendingLink } from '../../../services/pendingCopy';
import { useDataStore } from '../../../stores/data';
import { CopiesPending } from '../../compendium/CopiesPending';
import { SourceRef } from '../../compendium/SourceRef';
import { sourceHref } from '../../compendium/sourceLocation';
import { useCompendiumStore } from '../../compendium/store';
import { CompendiumCause } from '../CompendiumCause';

/** Today's cell of the tooltip's link, else the cells the draft was written from, as one. */
function cellNow(
  draft: EditorDraft,
  link: CompendiumLink | undefined,
  source: CompendiumData,
): CompendiumCell | undefined {
  const linked = link && resolveCompendiumLink(link, source);
  if (linked && 'row' in linked) return linked.row.cell;
  const cells = rangeCells(source, draft.source.gid, draft.source.range);
  if (!cells?.length) return undefined;
  const runs = cells.flatMap(({ runs }, index) => (index ? [{ text: '\n' }, ...runs] : runs));
  return { ...normaliseRuns(runs), background: cells[0]!.background };
}

/** The Compendium cell a draft follows: the copy stored with the tooltip, and the cell today. */
export function DraftSource({
  draft,
  link,
}: {
  draft: EditorDraft;
  link: CompendiumLink | undefined;
}) {
  const source = useCompendiumStore((state) => state.data);
  // The copies arrive inside the same tooltip objects, so this must render again by itself.
  const copiesReady = useDataStore((state) => state.copies === 'ready');
  const after = useMemo(() => source && cellNow(draft, link, source), [draft, link, source]);
  if (!after) return null;
  if (!copiesReady && isPendingLink(link)) return <CopiesPending />;
  const { tab, gid, range } = draft.source;
  return (
    <CompendiumCause
      before={link?.snapshot}
      after={after}
      source={
        <SourceRef
          location={{ tab, gid, range, label: `${tab} · ${range}`, href: sourceHref(gid, range) }}
        />
      }
      beforeName="the saved version"
    />
  );
}
