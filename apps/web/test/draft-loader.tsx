// The real shell (shell.tsx) plus empty tooltips with agent-written drafts from the local fixture
// in fixtures/editor-drafts (the editor-drafts branch format). No network.
import type { CompendiumData } from '@clarity/core';
import './shell';
import index from './fixtures/editor-drafts/index.json';
import draft3000 from './fixtures/editor-drafts/drafts/3000.json';
import { setEditorDraftFetch, type EditorDraft } from '../src/services/editorDrafts';
import { blobSha } from '../src/features/ai/styleGuide';
import { useCompendiumStore } from '../src/features/compendium/store';
import { useDataStore } from '../src/stores/data';
import { manifestFactsLoaded } from '../src/features/compendium/manifestFacts';

await manifestFactsLoaded(); // This page brings its own data, so nothing else waits for them.

const files: Record<string, unknown> = {
  'index.json': index,
  'drafts/3000.json': draft3000,
  // 3001 is listed but its file fails: it must show nothing.
};
const requests: string[] = [];
// Draft updates: tooltips with text and a draft written for it (built below).
const updates: { hash: number; basedOnSha: string; createdAt: string }[] = [];
setEditorDraftFetch(async (path) => {
  requests.push(path);
  const file = path === 'index.json' ? { ...index, updates } : files[path];
  return file ? new Response(JSON.stringify(file)) : new Response('', { status: 404 });
});

const data = useDataStore.getState().data!;
const stamp = '2026-11-11T00:00:00Z';
for (const [hash, name] of [
  [3000, 'Bolt Harvest'],
  [3001, 'Unravelling Rounds'],
  // Empty and not in the index: offers nothing.
  [3002, 'Rampage Spec'],
] as const) {
  data.items[hash] = { hash, name, icon: '', categoryId: 'weapons', inGameDescription: '' };
  data.bundle.tooltips[hash] = { hash, associated: [], text: {} };
}
const trait = 'Final blows with this weapon grant <green [Bolt Charge] />.\n\n';
for (const [hash, name, basedOn, english, mismatchNote, more] of [
  [
    4000,
    'Kill Clip',
    `${trait}Grants <yellow 25% /> damage for <pve 4s /> <pvp [3s] />.`,
    `${trait}Grants <yellow 25% /> damage for <pve 5s /> <pvp [3s] />.`,
    'The sheet lists 5 seconds in PvE. The tooltip said 4.',
    {},
  ],
  [
    4001,
    'Voltshot',
    `${trait}When you reload after a kill, your next hit does a jolt thing to the target.\nIt goes away after a while.`,
    'Reloading after a final blow grants <arc/><blue Voltshot /> for <pve 7s />.\nYour next hit <bold jolts /> the target and ends the effect.\n\n<yellow +2s /> while <enhanced/>.',
    'The old text named no duration and described the trigger loosely. The sheet gives 7 seconds, and 9 seconds for the enhanced trait, so both lines were rewritten.',
    {},
  ],
  [
    4002,
    'Frenzy',
    'Grants <yellow 15% /> damage after <pve 12s /> in combat.',
    'Grants <yellow 15% /> damage and <yellow +100 /> handling after <pve 12s /> in combat.',
    'Handling was missing.',
    {},
  ],
  [
    4102,
    'Frenzy enhanced',
    'Grants <yellow 16% /> damage after <pve 12s /> in combat.',
    'Grants <yellow 16.5% /> damage and <yellow +100 /> handling after <pve 12s /> in combat.',
    'The enhanced trait grants 16.5%, not 16%, and handling was missing.',
    {},
  ],
  [
    4003,
    'Chain Reaction',
    'Final blows cause an explosion.',
    'Final blows cause an explosion for <yellow 80 /> damage.',
    'The damage was missing, and the explosion scales with Bolt Harvest.',
    { references: [{ hash: 3000, kind: 'key-context' }] },
  ],
  [
    4004,
    'Outlaw',
    'Reload faster.',
    'Precision final blows grant <yellow +70 /> reload speed.',
    'The number was missing.',
    {},
  ],
] as const) {
  data.items[hash] = {
    hash,
    name,
    icon: '',
    categoryId: hash === 4102 ? 'weapons-enhanced' : 'weapons',
    inGameDescription: '',
    ...(hash === 4102 ? { baseHash: 4002 } : {}),
  };
  data.bundle.tooltips[hash] = {
    hash,
    associated: [],
    // Outlaw was saved with other text since its draft was written.
    text: {
      en: {
        text: hash === 4004 ? `${basedOn} Edited.` : basedOn,
        updatedAt: stamp,
        updatedBy: 'fixture',
      },
    },
  };
  const createdAt = '2026-12-22T10:00:00Z';
  files[`drafts/${hash}.json`] = {
    ...(draft3000 as EditorDraft),
    hash,
    english,
    basedOn,
    mismatchNote,
    styleGuideSha: 'a'.repeat(40),
    createdAt,
    ...more,
  };
  updates.push({ hash, basedOnSha: await blobSha(new TextEncoder().encode(basedOn)), createdAt });
}
useDataStore.setState({ data: { ...data } });

const sheet = (text: string) =>
  ({
    fetchedAt: stamp,
    tabs: [
      {
        gid: '1047',
        name: 'Weapon Perks',
        rows: [],
        grid: [{ row: 14, col: 2, colSpan: 3, cell: { plain: text, runs: [{ text }] } }],
      },
    ],
  }) as unknown as CompendiumData;
useCompendiumStore.setState({ data: sheet(draft3000.source.text) });

Object.assign(window, {
  draftFixture: {
    requests,
    sourceChanged() {
      useCompendiumStore.setState({ data: sheet(`${draft3000.source.text} Reworded.`) });
    },
    savedElsewhere(hash: number) {
      const now = useDataStore.getState().data!;
      now.bundle.tooltips[hash] = {
        hash,
        associated: [],
        text: { en: { text: 'Saved in another tab', updatedAt: stamp, updatedBy: 'other' } },
      };
      useDataStore.setState({ data: { ...now, bundle: { ...now.bundle } } });
    },
  },
});
