import type { Tooltip } from '@clarity/core';
import type { EditorDraft } from '../../../services/editorDrafts';
import type { EditorData } from '../../../stores/data';
import drafts from './fixtures/drafts.json';

/** Real drafts from the branch, in no order: four sizes, two that ask the owner, one first draft. */
export const realDrafts = drafts as unknown as EditorDraft[];

export const savedTooltip = (hash: number, text: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: { text, updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'fixture' } },
});

/** Every draft's tooltip as it was when the draft was written. */
export function dataFor(list: readonly EditorDraft[] = realDrafts): EditorData {
  return {
    items: Object.fromEntries(
      list.map(({ hash }, at) => [
        hash,
        {
          hash,
          name: `Item ${at}`,
          icon: '',
          categoryId: at % 2 ? 'perks' : 'other',
          inGameDescription: '',
        },
      ]),
    ),
    aliases: {},
    categories: [],
    bundle: {
      tooltips: Object.fromEntries(
        list.flatMap(({ hash, basedOn }) =>
          basedOn === undefined ? [] : [[hash, savedTooltip(hash, basedOn)]],
        ),
      ),
      sourceCommit: 'a',
      generatedAt: '',
      permissions: { users: {} },
      pushed: {},
    },
  } as unknown as EditorData;
}
export const byHash = (list: readonly EditorDraft[] = realDrafts) =>
  new Map(list.map((draft) => [draft.hash, draft]));
