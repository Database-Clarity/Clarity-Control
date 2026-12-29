import type { Tooltip } from '@clarity/core';
import type { EditorDraft } from '../../../services/editorDrafts';
import type { EditorData } from '../../../stores/data';
import drafts from './fixtures/drafts.json';

/** Real drafts from the branch, in no order: four sizes, two that ask the owner, one first draft. */
export const realDrafts = drafts as unknown as EditorDraft[];

/** A real draft that only adds how long something lasts. */
export const durationDraft: EditorDraft = {
  ...realDrafts[0]!,
  hash: 1679262379,
  basedOn:
    "Taking self-damage from the explosion grants 'Worm Byproduct', increasing other weapon's damage by 15%. \n\nThis damage buff stacks with all other Empowering buffs. ",
  english:
    "Taking self-damage from the explosion grants 'Worm Byproduct', increasing other weapon's damage by 15% for 10 seconds. \n\nThis damage buff stacks with all other Empowering buffs. ",
  mismatchNote: 'Added the 10 s duration.',
};
/** A saved text, and a first draft for a copy that leaves its Fragments out. */
const sunspots =
  "Entering a <solar Sunspot /> grants <solar Restoration /> x1 for 5 seconds (7.5 with <solar Ember of Solace />) and 'Sol Invictus'. Standing in the Sunspot continuously extends its lifetime up to a maximum 12 seconds.\n\n<solar Sunspots /> deal damage and inflict 5 <solar Scorch /> (8 with <solar Ember of Ashes />) every 0.167 seconds to enemies within them.";
export const prismaticCopy: EditorDraft = {
  ...realDrafts.at(-1)!,
  hash: 4100,
  english: sunspots.replace(/ \([^)]*\)/g, ''),
  copyOf: { hash: realDrafts[0]!.hash, text: sunspots },
};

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
