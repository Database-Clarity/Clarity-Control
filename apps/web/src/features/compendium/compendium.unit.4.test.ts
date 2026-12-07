import { beforeEach, describe, expect, it } from 'vitest';
import { type CompendiumData, snapshotCompendium } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { emptyProgress, readProgress, reviewStorageKey, sourceFingerprint } from './reviewProgress';
import { applyReviewProgress, entryEvidence, matchingEntries, mayDraftLink, reviewEvidence, reviewQueue } from './reviewQueue';
import { proposalFor, type ReviewProposal } from './rapidReview';
import { categoryId, reviewCategories } from './reviewCategories';
import { createDraftStore } from '../../stores/drafts';
import { confirmCompendiumSelection } from './selection';
import { categorySuggestions, suggestionAnchor } from './suggestions';
import { guidedFixture } from '../../../test/guided-fixture';
import { guidedDecisions } from './guidedDecisions';
import { loadManifestFacts } from './manifestFacts';
import { classifyScope, inScopeCategory, scopeConfig } from './reviewScope';
import { classifyItem } from './itemClassification';
import { displayMatches } from './displayMatches';
import { preparedEvidence, preparedQueueRows, reviewedEntries } from './reviewViewCache';
import { compactDisplay } from './compactMatches';
import type { Drafts } from '../../services/draftStorage';
import { readFileSync } from 'node:fs';
import { contrastRatio, readableOn, sheetSurfaceColors, sheetTextColors } from './sheetSurface';
import { sampleReference } from './sampleReferences';

describe("reviewCategories", () => {
const source: CompendiumData = { fetchedAt: '2026-11-01T00:00:00Z', tabs: [] };

const item = (hash: number, categoryId: string, description = 'Manifest description') => ({
  hash,
  name: `Entry ${hash}`,
  categoryId,
  inGameDescription: description,
  icon: '',
});

function fixture(): EditorData {
  return {
    items: {
      10: item(10, 'weapon-trait'),
      11: item(11, 'weapon-frame', ''),
      12: item(12, 'weapon-frame-enhanced', ''),
      13: item(13, 'weapon-trait-enhanced'),
      14: item(14, 'future-category'),
      15: item(15, 'weapon-trait', ''),
      16: item(16, 'weapon-trait'),
    },
    aliases: { 12: { to: 11, kind: 'frame' }, 16: { to: 15, kind: 'sandbox' } },
    categories: [
      { id: 'weapon-trait', label: 'Weapon traits', group: 'Weapons', order: 1 },
      { id: 'weapon-frame', label: 'Weapon frames', group: 'Weapons', order: 2 },
      { id: 'weapon-trait-enhanced', label: 'Enhanced traits', group: 'Weapons', order: 3 },
    ],
    bundle: {
      sourceCommit: 'test',
      generatedAt: source.fetchedAt,
      permissions: { users: {} },
      pushed: {},
      tooltips: {
        10: { hash: 10, text: {}, associated: [] },
        17: {
          hash: 17,
          text: {},
          associated: [],
          custom: { name: 'Custom', categoryId: 'custom' },
        },
      },
    },
  };
}

it('withholds manifest predicates when generator identity or description differs', () => {
  const editor = fixture();
  editor.items = {
    5699512: {
      hash: 5699512, name: 'Tempered Truss Rod', icon: '',
      categoryId: 'weapon-perk', inGameDescription: '',
    },
  };
  const sample = () => {
    const entries = reviewQueue(editor, source, {}, emptyProgress(), '');
    return reviewCategories(entries, editor, new Map(), false)
      .flatMap((category) => category.entries).find((entry) => entry.hash === 5699512)!;
  };
  const original = sample();
  expect(original.manifestFacts?.item.inventory?.displayName).toBe('Tempered Truss Rod');
  editor.items[5699512].name = 'Changed identity';
  expect(sample().manifestFacts).toBeUndefined();
  editor.items[5699512].name = 'Tempered Truss Rod';
  editor.items[5699512].inGameDescription = 'New behavior from generator';
  expect(sample().manifestFacts).toBeUndefined();
});

it('assigns every queue entry exactly once, including enhanced/custom/unknown categories but not aliases', () => {
  const editor = fixture();
  const entries = reviewQueue(editor, source, {}, emptyProgress(), '');
  const categories = reviewCategories(entries, editor, new Map(), false);
  const hashes = categories.flatMap((category) => category.entries.map((entry) => entry.hash));
  expect(hashes.sort()).toEqual([10, 11, 13, 14, 15, 17]);
  expect(new Set(hashes).size).toBe(entries.length);
  expect(categories.flatMap((category) => Object.values(category.reasons).flat()).length).toBe(
    entries.length,
  );
  expect(categories.find((category) => category.id === categoryId('weapon-trait'))?.rule).toContain(
    '"weapon-trait"',
  );
});

it('keeps ids and deterministic samples stable across input order, matching changes and catalog labels', () => {
  const editor = fixture();
  const entries = reviewQueue(editor, source, {}, emptyProgress(), '');
  const first = reviewCategories(entries, editor, new Map(), false);
  editor.categories.reverse();
  editor.categories[0].label = 'Renamed by generator';
  const second = reviewCategories([...entries].reverse(), editor, new Map(), true);
  expect(first.map((category) => category.id)).toEqual(second.map((category) => category.id));
  expect(first.map((category) => category.samples.map((entry) => entry.hash))).toEqual(
    second.map((category) => category.samples.map((entry) => entry.hash)),
  );
  expect(categoryId('a b')).not.toBe(categoryId('a-b'));
  expect(categoryId('a/b')).not.toBe(categoryId('a%2Fb'));
});

it('uses explicit missing-description/pending/failure reasons rather than silently treating failed matching as no candidate', () => {
  const editor = fixture();
  const entries = reviewQueue(editor, source, {}, emptyProgress(), '');
  for (const [matching, failed, reason] of [
    [true, false, 'pending'],
    [false, true, 'failed'],
    [false, false, 'none'],
  ] as const) {
    const categories = reviewCategories(entries, editor, new Map(), matching, failed);
    const traits = categories.find((category) => category.id === categoryId('weapon-trait'))!;
    expect(traits.reasons[reason].map((entry) => entry.hash)).toEqual([10, 15]);
    expect(
      categories
        .find((category) => category.id === categoryId('weapon-frame'))!
        .reasons['missing-description'].map((entry) => entry.hash),
    ).toEqual([11]);
  }
});

it('samples different matching reasons and caps samples at five without dropping category membership', () => {
  const editor = fixture();
  for (let hash = 20; hash < 40; hash++) editor.items[hash] = item(hash, 'weapon-trait');
  const entries = reviewQueue(editor, source, {}, emptyProgress(), '');
  const match = {
    tab: { gid: '1', name: 'Weapon perks', rows: [] },
    row: {
      rowIndex: 1,
      name: 'Entry',
      nameNorm: 'entry',
      cell: { plain: 'Text', runs: [{ text: 'Text' }] },
    },
  };
  const proposals = new Map<number, ReviewProposal>([
    [20, { candidates: [match] }],
    [
      21,
      {
        candidates: [],
        match,
        link: {
          gid: '1',
          rowKey: 'Entry',
          snapshotAt: source.fetchedAt,
          snapshot: match.row.cell,
        },
      },
    ],
  ]);
  const traits = reviewCategories(entries, editor, proposals, false).find(
    (category) => category.id === categoryId('weapon-trait'),
  )!;
  expect(traits.entries).toHaveLength(22);
  expect(traits.samples).toHaveLength(5);
  expect(traits.samples.map((entry) => entry.hash)).toEqual(expect.arrayContaining([20, 21]));
  expect(traits.reasons.fuzzy.map((entry) => entry.hash)).toEqual([20]);
  expect(traits.reasons.validated.map((entry) => entry.hash)).toEqual([21]);
});

it('covers available subtype and description-pattern variety deterministically, not just alphabetical names', () => {
  const editor = fixture();
  editor.items = Object.fromEntries([
    [20, item(20, 'weapon-trait', 'Simple text')],
    [21, { ...item(21, 'weapon-trait', 'When you reload, gain a bonus.'), owners: [100, 101] }],
    [22, { ...item(22, 'weapon-trait', 'Gain 20% damage.'), baseHash: 200 }],
    [23, item(23, 'weapon-trait', 'First line\nSecond line')],
    [24, item(24, 'weapon-trait', 'A long description. '.repeat(20))],
    [25, item(25, 'weapon-trait', 'Simple text')],
    [26, item(26, 'weapon-trait', 'Simple text')],
  ]);
  editor.aliases = {};
  editor.bundle.tooltips = {};
  const entries = reviewQueue(editor, source, {}, emptyProgress(), '');
  const sampleHashes = (input: typeof entries) =>
    reviewCategories(input, editor, new Map(), false)[0].samples.map((entry) => entry.hash);
  expect(sampleHashes(entries)).toEqual(expect.arrayContaining([21, 22, 23, 24]));
  expect(sampleHashes([...entries].reverse())).toEqual(sampleHashes(entries));
  expect(new Set(sampleHashes(entries)).size).toBe(5);
});

it('fingerprints displayed manifest and alias evidence independently of the authored bundle revision', () => {
  const editor = fixture();
  const entries = reviewQueue(editor, source, {}, emptyProgress(), '');
  const evidence = () =>
    reviewCategories(entries, editor, new Map(), false)
      .flatMap((category) => category.entries)
      .find((entry) => entry.hash === 15)!.sampleEvidence;
  const original = evidence();
  // A member's manifest facts are not the entry's identity evidence: grouping or ungrouping
  // duplicates must not rewrite an approval's fingerprint.
  editor.items[16].inGameDescription = 'Changed alias mechanics';
  expect(evidence()).toBe(original);
  const changed = evidence();
  editor.items[15].owners = [100, 101];
  expect(evidence()).not.toBe(changed);
  expect(editor.bundle.sourceCommit).toBe('test');
});
});

describe("reviewQueue", () => {
const cell = { plain: 'Description', runs: [{ text: 'Description', bold: true as const }] };

const row = {
  rowIndex: 10,
  name: 'Test',
  nameNorm: 'test',
  section: 'Intrinsic Traits',
  anchor: { row: 10, col: 0 },
  cell,
};

const tab = {
  gid: '1662574278',
  name: 'Weapon Perks',
  rows: [row],
  grid: [
    { row: 10, col: 0, cell: { plain: 'Test', runs: [{ text: 'Test' }] } },
    { row: 10, col: 2, cell },
  ],
};

const source: CompendiumData = { fetchedAt: '2026-10-31T00:00:00Z', tabs: [tab] };

const fingerprint = sourceFingerprint(source.tabs);

const item = (hash: number) => ({
  hash,
  name: `Test ${hash}`,
  categoryId: 'weapon-frame',
  icon: '',
  inGameDescription: '',
});

function fixture(): EditorData {
  return {
    categories: [],
    items: { 100: item(100), 101: item(101), 102: item(102) },
    aliases: { 101: { to: 100, kind: 'frame' } },
    bundle: {
      sourceCommit: 'abc',
      generatedAt: source.fetchedAt,
      permissions: { users: {} },
      pushed: {},
      tooltips: {
        100: {
          hash: 100,
          text: { en: { text: 'English', updatedBy: 'alice', updatedAt: source.fetchedAt } },
          associated: [{ hash: 200, kind: 'related' as const }],
        },
        103: {
          hash: 103,
          text: {},
          associated: [],
          compendium: {
            ...snapshotCompendium({ tab, row }),
            rowKey: 'Gone',
            snapshot: { plain: 'zzz', runs: [{ text: 'zzz' }] },
          },
        },
        104: { hash: 104, text: {}, associated: [], compendium: snapshotCompendium({ tab, row }) },
        105: {
          hash: 105,
          text: {},
          associated: [],
          compendium: { ...snapshotCompendium({ tab, row }), rowKey: 'Other' },
        },
      },
    },
  };
}

let editor: EditorData;

beforeEach(() => {
  editor = fixture();
});

it('includes canonical unlinked, missing and candidate repairs, but excludes aliases and healthy links', () => {
  const queue = reviewQueue(editor, source, {}, emptyProgress(), fingerprint);
  expect(queue.map((entry) => entry.hash).sort()).toEqual([100, 102, 103]);
  expect(queue.find((entry) => entry.hash === 103)?.reason).toBe('Needs repair');
});

it('round-trips selected relative cells through normal drafts, preserving other edits; discard reopens, save is authoritative', async () => {
  const store = createDraftStore({ read: async () => ({}), write: async () => {} });
  await store.getState().hydrate();
  const base = editor.bundle.tooltips[100];
  store.getState().edit(base, 'en', 'Edited English', 'alice');
  store.getState().updateDraft(base, (next) => ({ ...next, associated: [{ hash: 200, kind: 'related' as const }, { hash: 201, kind: 'related' as const }] }));
  const link = confirmCompendiumSelection({ tab, row, cells: [{ dRow: 0, dCol: 2 }] }, source)!;
  expect(link.cells).toEqual([{ dRow: 0, dCol: 2 }]);
  store.getState().updateDraft(base, (next) => ({ ...next, compendium: link }));
  let queue = reviewQueue(editor, source, store.getState().drafts, emptyProgress(), fingerprint);
  expect(queue.find((entry) => entry.hash === 100)).toMatchObject({
    status: 'drafted',
    next: {
      text: { en: { text: 'Edited English' } },
      associated: [{ hash: 200, kind: 'related' as const }, { hash: 201, kind: 'related' as const }],
    },
  });
  const progress = emptyProgress();
  progress.decisions[100] = {
    kind: 'open',
    fingerprint: queue.find((entry) => entry.hash === 100)!.evidence,
  };
  store.getState().discard(100);
  expect(
    reviewQueue(editor, source, store.getState().drafts, progress, fingerprint).find(
      (entry) => entry.hash === 100,
    )?.status,
  ).toBe('open');
  editor.bundle.tooltips[100] = { ...base, compendium: link };
  queue = reviewQueue(editor, source, {}, progress, fingerprint);
  expect(queue.find((entry) => entry.hash === 100)?.status).toBe('saved');
});

it('keeps archived tooltips out of the unresolved queue', () => {
  editor = fixture();
  editor.bundle.tooltips[100].archive = {
    removedAt: '2026-10-01T00:00:00.000Z',
    lastSeen: { name: 'Gone', categoryId: 'weapon-frame', manifestVersion: 'v1' },
  };
  expect(reviewEvidence(editor, source, {}, fingerprint).map((entry) => entry.hash)).not.toContain(
    100,
  );
});

it('persists filters, position, skip/no-equivalent and reopen; only the entry itself reopens them', () => {
  for (const kind of ['skipped', 'no-equivalent', 'open'] as const) {
    editor = fixture();
    const progress = emptyProgress();
    const entry = reviewQueue(editor, source, {}, progress, fingerprint).find(
      (entry) => entry.hash === 100,
    )!;
    progress.decisions[entry.hash] = { kind, fingerprint: entryEvidence(entry) };
    Object.assign(progress, {
      query: 'Test',
      category: 'weapon-frame',
      selected: entry.hash,
      filter: 'all',
    });
    const loaded = readProgress({ getItem: () => JSON.stringify(progress) }, 'key');
    expect(loaded).toEqual(progress);
    expect(
      reviewQueue(editor, source, {}, loaded, fingerprint).find((entry) => entry.hash === 100)!
        .status,
    ).toBe(kind);
    expect(
      reviewQueue(editor, source, {}, loaded, 'new-source').find((entry) => entry.hash === 100)!,
    ).toMatchObject({ status: kind, reason: 'Unlinked', stale: false });
    editor.bundle.tooltips[100].text.en!.text = 'New English evidence';
    expect(
      reviewQueue(editor, source, {}, loaded, fingerprint).find((entry) => entry.hash === 100)!
        .status,
    ).toBe('open');
  }
});

it('keeps decisions recorded with an earlier sheet, and never calls an unlinked entry changed', () => {
  // The fingerprint earlier versions recorded: the whole sheet and the entry in one digest.
  const old = reviewEvidence(editor, source, {}, 'earlier sheet').find(
    (entry) => entry.hash === 100,
  )!.evidence;
  for (const kind of ['skipped', 'no-equivalent', 'open'] as const) {
    const progress = emptyProgress();
    progress.decisions[100] = { kind, fingerprint: old };
    const entry = reviewQueue(editor, source, {}, progress, fingerprint).find(
      (entry) => entry.hash === 100,
    )!;
    expect(entry).toMatchObject({ status: kind, reason: 'Unlinked' });
    // The matcher still looks for a match, whatever this device decided.
    const matching = matchingEntries(reviewEvidence(editor, source, {}, fingerprint), progress);
    expect(matching.find((entry) => entry.hash === 100)).toMatchObject({
      status: 'open',
      stale: false,
    });
  }
});

it('isolates identity/data scopes and rejects corrupt/unavailable storage defensively', () => {
  expect(reviewStorageKey('data', 'alice')).not.toBe(reviewStorageKey('data', 'bob'));
  expect(reviewStorageKey('data')).not.toBe(reviewStorageKey('data', 'anonymous'));
  expect(reviewStorageKey('data', 1)).not.toBe(reviewStorageKey('other', 1));
  expect(readProgress({ getItem: () => null }, 'key')).toEqual(emptyProgress());
  for (const raw of ['oops', '{"version":2}', '{"version":1}']) {
    expect(() => readProgress({ getItem: () => raw }, 'key')).toThrow();
  }
  expect(() =>
    readProgress(
      {
        getItem: () => {
          throw new Error('denied');
        },
      },
      'key',
    ),
  ).toThrow('denied');
});

it('gates every link mutation to recovered, unlocked editor/trial/maintainer sessions with an API', () => {
  for (const role of [null, undefined, 'translator', 'unknown'])
    expect(mayDraftLink(role, true, true, false)).toBe(false);
  for (const role of ['editor', 'trial', 'maintainer']) {
    expect(mayDraftLink(role, true, true, false)).toBe(true);
    expect(mayDraftLink(role, false, true, false)).toBe(false);
    expect(mayDraftLink(role, true, false, false)).toBe(false);
    expect(mayDraftLink(role, true, true, true)).toBe(false);
  }
});

it('suggests only configured tabs and actual sections, with rationale rather than confidence', () => {
  expect(categorySuggestions(source, 'weapon-frame', 'Absent')).toEqual([
    expect.objectContaining({
      gid: tab.gid,
      section: 'Intrinsic Traits',
      rationale: expect.stringContaining('not a confirmed match'),
    }),
  ]);
  expect(categorySuggestions(source, 'weapon-trait', 'Absent')[0].section).toBeUndefined();
  expect(categorySuggestions(source, 'unknown', 'Absent')).toEqual([]);
});


it('research suggestions navigate to parsed or arbitrary grid anchors without confirming links', () => {
  expect(
    suggestionAnchor(tab, { gid: tab.gid, section: row.section, rationale: 'configuration' }),
  ).toEqual(row);
  expect(
    suggestionAnchor(tab, { gid: tab.gid, anchor: { row: 10, col: 2 }, rationale: 'observed' }),
  ).toMatchObject({
    name: 'Description',
    anchor: { row: 10, col: 2 },
  });
  expect(
    suggestionAnchor(tab, { gid: tab.gid, anchor: { row: 999, col: 2 }, rationale: 'stale' }),
  ).toBeUndefined();
});


it('reuses resolved evidence for local navigation and decisions; changed source rebuilds repair status', () => {
  const evidence = reviewEvidence(editor, source, {}, fingerprint);
  const progress = emptyProgress();
  const healthy = evidence.find((entry) => entry.hash === 104)!;
  const unlinked = evidence.find((entry) => entry.hash === 100)!;
  const decision = { kind: 'skipped' as const, fingerprint: entryEvidence(unlinked) };
  progress.decisions[100] = decision;
  progress.decisions[104] = { kind: 'open', fingerprint: entryEvidence(healthy) };
  // Repeated navigation/filter changes reuse the same evidence and preserve decisions.
  for (const selected of [100, 104, 103]) {
    const entries = applyReviewProgress(evidence, {
      ...progress,
      selected,
      query: 'Test',
      filter: 'all',
    });
    expect(entries.find((entry) => entry.hash === 100)?.status).toBe('skipped');
    expect(entries.find((entry) => entry.hash === 104)?.status).toBe('saved');
  }
  const changedSource = { ...source, tabs: [] };
  const refreshed = reviewEvidence(
    editor,
    changedSource,
    {},
    sourceFingerprint(changedSource.tabs),
  );
  const entries = applyReviewProgress(refreshed, progress);
  expect(entries.find((entry) => entry.hash === 100)).toMatchObject({
    status: 'skipped',
    reason: 'Unlinked',
  });
  expect(entries.find((entry) => entry.hash === 104)).toMatchObject({
    status: 'open',
    reason: 'Needs repair',
  });
  expect(progress.decisions[100]).toBe(decision);
});


it('hides selectors from review worklists without deleting their tooltip records', () => {
  const editor = fixture();
  editor.items[100] = { ...editor.items[100], name: 'Set Bonus: Example', hiddenFromEditor: true };
  const before = JSON.stringify(editor);
  expect(reviewEvidence(editor, source, {}, fingerprint).some((entry) => entry.hash === 100)).toBe(
    false,
  );
  expect(JSON.stringify(editor)).toBe(before);
});


it('hides inactive unlinked, repair, and saved-link rows, then restores their unchanged evidence and links', () => {
  const original = reviewEvidence(editor, source, {}, fingerprint);
  const progress = emptyProgress();
  progress.decisions[104] = {
    kind: 'open',
    fingerprint: original.find((entry) => entry.hash === 104)!.evidence,
  };
  const saved = JSON.stringify(editor.bundle.tooltips);
  const link = editor.bundle.tooltips[104].compendium;
  const stamp = { by: 1, at: '2026-11-14T00:00:00Z' };
  editor.bundle.inactiveMoves = { 100: stamp, 103: stamp, 104: stamp };
  expect(reviewEvidence(editor, source, {}, fingerprint).map((entry) => entry.hash)).not.toEqual(
    expect.arrayContaining([100, 103, 104]),
  );
  for (const hash of [100, 103, 104]) {
    expect(
      reviewEvidence(editor, source, {}, fingerprint).some((entry) => entry.hash === hash),
    ).toBe(false);
    expect(
      reviewQueue(editor, source, {}, progress, fingerprint).some((entry) => entry.hash === hash),
    ).toBe(false);
  }
  expect(JSON.stringify(editor.bundle.tooltips)).toBe(saved);
  editor.bundle.inactiveMoves = Object.fromEntries(
    [100, 103, 104].map((hash) => [hash, { ...stamp, inactive: false as const }]),
  );
  const restored = reviewEvidence(editor, source, {}, fingerprint);
  expect(restored).toEqual(original);
  expect(editor.bundle.tooltips[104].compendium).toBe(link);
  const queue = reviewQueue(editor, source, {}, progress, fingerprint);
  expect(queue.find((entry) => entry.hash === 100)?.reason).toBe('Unlinked');
  expect(queue.find((entry) => entry.hash === 103)?.reason).toBe('Needs repair');
  expect(queue.find((entry) => entry.hash === 104)?.status).toBe('saved');
});


it('preserves the shared English-equivalence helper across an inactive round trip', () => {
  editor.bundle.tooltips[100].text.en!.text = '#e4 damage';
  const old = reviewEvidence(editor, source, {}, fingerprint).find((entry) => entry.hash === 100)!;
  const stamp = { by: 1, at: '2026-11-14T00:00:00Z' };
  editor.bundle.inactiveMoves = { 100: stamp };
  editor.bundle.tooltips[100].text.en!.text = '<enhanced/>4 damage';
  expect(reviewEvidence(editor, source, {}, fingerprint).some((entry) => entry.hash === 100)).toBe(
    false,
  );
  editor.bundle.inactiveMoves = { 100: { ...stamp, inactive: false } };
  expect(
    reviewEvidence(editor, source, {}, fingerprint).find((entry) => entry.hash === 100)!.evidence,
  ).toBe(old.evidence);
});


it('keeps a similar rename in the repair queue until explicitly confirmed', () => {
  const base = editor.bundle.tooltips[104];
  base.compendium = {
    ...base.compendium!,
    rowKey: 'Gone',
    snapshot: {
      plain: 'Description!',
      runs: [{ text: 'Description!', bold: true }],
    },
  };
  const pending = reviewQueue(editor, source, {}, emptyProgress(), fingerprint);
  expect(pending.find((entry) => entry.hash === 104)).toMatchObject({
    status: 'open',
    reason: 'Needs repair',
  });
  const confirmed = confirmCompendiumSelection({ tab, row }, source)!;
  const drafts = { 104: { base, next: { ...base, compendium: confirmed } } };
  const queue = reviewQueue(editor, source, drafts, emptyProgress(), fingerprint);
  expect(queue.find((entry) => entry.hash === 104)).toMatchObject({ status: 'drafted' });
});


it('keeps duplicate identical rename matches in the candidate repair queue', () => {
  const duplicateSource = {
    ...source,
    tabs: [
      {
        ...tab,
        rows: [
          row,
          {
            ...row,
            name: 'Other identity',
            nameNorm: 'other identity',
            rowIndex: 11,
            anchor: { row: 11, col: 0 },
          },
        ],
      },
    ],
  };
  const queue = reviewQueue(
    editor,
    duplicateSource,
    {},
    emptyProgress(),
    sourceFingerprint(duplicateSource.tabs),
  );
  expect(queue.find((entry) => entry.hash === 105)).toMatchObject({
    status: 'open',
    reason: 'Needs repair',
  });
});
});

describe("reviewScope", () => {
it('classifies ghost mods and stat-only manifest entries while protecting decisions', () => {
  const f = guidedFixture();
  const entry = f.categories[0].entries[0];
  expect(scopeConfig.includeGhostMods).toBe(false);
  expect(classifyScope(entry, 'catalog:ghost-mod')).toBe('ghost-mod');
  expect(classifyScope(entry, 'catalog:ghost-mod', { includeGhostMods: true })).toBeUndefined();
  const facts = loadManifestFacts();
  entry.manifestFacts = {
    item: structuredClone(facts.items['830282363']),
    version: facts.source.manifestVersion,
  };
  expect(classifyScope(entry, 'catalog:weapon-perk')).toBeUndefined();
  entry.manifestFacts.item = structuredClone(facts.items['5699512']);
  expect(classifyScope(entry, 'catalog:weapon-perk')).toBe('manifest-weapon-stat');
  entry.scopeRestored = true;
  expect(classifyScope(entry, 'catalog:weapon-perk')).toBeUndefined();
  entry.scopeRestored = false;
  entry.next.compendium = {} as NonNullable<typeof entry.next.compendium>;
  expect(classifyScope(entry, 'catalog:weapon-perk')).toBeUndefined();
});


it('keeps references and entries while scope takes precedence over an explicit reference', () => {
  const f = guidedFixture();
  const category = f.categories[0];
  const record = f.document.categories[category.id];
  const facts = loadManifestFacts();
  category.entries[0].manifestFacts = {
    item: structuredClone(facts.items['5699512']),
    version: facts.source.manifestVersion,
  };
  const oldId = category.id;
  category.id = 'catalog:weapon-perk';
  record.id = category.id;
  delete f.document.categories[oldId];
  f.document.categories[category.id] = record;
  const [group] = guidedDecisions(
    f.document,
    f.categories,
    f.proposals,
    f.source,
    f.baseline,
    f.scope,
  );
  expect(group.entries[0]).toMatchObject({
    confidence: 'out-of-scope',
    action: 'out-of-scope',
    ruleId: 'manifest-weapon-stat',
  });
  expect(group.outOfScope).toBe(1);
  expect(group.referenceEvidence).toHaveLength(Object.keys(record.references!).length);
  expect(group.entries).toHaveLength(record.hashes.length);
  expect(group.samples).not.toContain(category.entries[0].hash);
});


it('projects only in-scope owner reasons and samples while preserving canonical categories', () => {
  const f = guidedFixture();
  const category = f.categories[0];
  category.id = 'catalog:ghost-mod';
  const original = JSON.stringify(category);
  const ghost = inScopeCategory(category);
  expect(ghost.entries).toEqual([]);
  expect(ghost.samples).toEqual([]);
  expect(Object.values(ghost.reasons).flat()).toEqual([]);
  expect(JSON.stringify(category)).toBe(original);
  category.id = 'catalog:weapon-perk';
  const excluded = category.entries[0];
  excluded.manifestFacts = {
    item: structuredClone(loadManifestFacts().items['5699512']),
    version: 'test',
  };
  const mixed = inScopeCategory(category);
  expect(mixed.entries).toHaveLength(category.entries.length - 1);
  expect(mixed.samples).not.toContain(excluded);
  expect(Object.values(mixed.reasons).flat()).not.toContain(excluded);
});


it('never puts an enhanced weapon part in scope', () => {
  const f = guidedFixture();
  const entry = f.categories[0].entries[0];
  const classification = classifyItem({
    hash: entry.hash,
    name: entry.name,
    icon: '',
    categoryId: 'weapon-perk-enhanced',
    inGameDescription: '',
    baseHash: 1,
  });
  expect(classification).toMatchObject({ ruleId: 'enhanced-part', excluded: true });
  entry.classification = classification;
  expect(classifyScope(entry, 'catalog:weapon-perk-enhanced')).toBe('enhanced-part');
  // An existing link is preserved, like every other out-of-scope rule.
  entry.next.compendium = {} as NonNullable<typeof entry.next.compendium>;
  expect(classifyScope(entry, 'catalog:weapon-perk-enhanced')).toBeUndefined();
});


it('excludes only generator-paired enhanced mods, while preserving existing links', () => {
  const f = guidedFixture();
  const entry = f.categories[0].entries[0];
  const mod = {
    hash: entry.hash,
    name: entry.name,
    icon: '',
    categoryId: 'weapon-mod-enhanced',
    inGameDescription: '',
    baseHash: 1,
  };
  entry.classification = classifyItem(mod);
  expect(entry.classification).toMatchObject({ ruleId: 'enhanced-mod', excluded: true });
  expect(classifyScope(entry, 'catalog:weapon-mod-enhanced')).toBe('enhanced-mod');
  expect(classifyItem({ ...mod, baseHash: undefined })?.ruleId).not.toBe('enhanced-mod');
  entry.next.compendium = {} as NonNullable<typeof entry.next.compendium>;
  expect(classifyScope(entry, 'catalog:weapon-mod-enhanced')).toBeUndefined();
});
});

describe("reviewViewCache", () => {
it('keeps worker clones usable as evidence while preserving real draft text', () => {
  const { editor, source, proposals, scope, document, categories } = guidedFixture();
  const progress = emptyProgress();
  const bases = categories.flatMap((category) => category.entries.map((entry) => entry.base));
  for (const base of bases) {
    editor.bundle.tooltips[base.hash] = {
      ...base,
      text: {
        ...base.text,
        en: {
          text: `Current English ${base.hash}`,
          updatedAt: source.fetchedAt,
          updatedBy: 'fixture',
        },
        de: {
          text: 'Current German translation',
          updatedAt: source.fetchedAt,
          updatedBy: 'fixture',
        },
      },
    };
  }
  const prepared = structuredClone(
    compactDisplay(
      displayMatches(editor, source, {}, progress, undefined, scope, proposals, document),
    ),
  );
  expect(prepared.evidence.every((entry) => entry.base.text.de === undefined)).toBe(true);
  const drafts: Drafts = {};
  const evidence = preparedEvidence(prepared, drafts, editor, source);
  expect(evidence.every((e) => e.base === editor.bundle.tooltips[e.hash])).toBe(true);
  expect(preparedEvidence(prepared, drafts, editor, source)).toBe(evidence);
  const entries = reviewedEntries(evidence, progress);
  const link = proposals.get(entries[0].hash)!.link!;
  const base = entries[0].base;
  const next = structuredClone(base);
  next.text = { ...next.text, en: { ...next.text.en!, text: 'Current unsaved English' } };
  const edited = { [base.hash]: { base, next } };
  const current = preparedEvidence(prepared, edited, editor, source).find(
    (e) => e.hash === base.hash,
  )!;
  expect(current.next).toBe(next);
  expect(current.base).toBe(base);
  expect(current.next.text).toBe(next.text);
  expect(current.next.text.de?.text).toBe('Current German translation');
  const linked = { ...next, compendium: link };
  const linkedEvidence = preparedEvidence(
    prepared,
    { [base.hash]: { base, next: linked } },
    editor,
    source,
  );
  const accepted = reviewedEntries(linkedEvidence, progress).find(
    (entry) => entry.hash === base.hash,
  )!;
  expect(accepted.status).toBe('drafted');
  expect(accepted.next).toBe(linked);
  expect(
    preparedQueueRows([accepted], prepared, proposals, source, new Set(), new Map(), new Map())[0]
      .kind,
  ).toBe('drafted');
});
});

describe("sheetSurface", () => {
const tokens = readFileSync(new URL('../../ui/tokens.scss', import.meta.url), 'utf8');

const sheetBg = [...tokens.matchAll(/--sheet-bg:\s*(#[0-9a-f]{6})/gi)].map((m) => m[1]);

const sheetText = [...tokens.matchAll(/--sheet-text:\s*(#[0-9a-f]{3,6})/gi)].map((m) => m[1]);

const red = (hex: string) => parseInt(hex.slice(1, 3), 16);


describe('Compendium editor surface', () => {
  it('keeps the TypeScript colours in step with the dark and light tokens', () => {
    expect(sheetBg).toEqual([sheetSurfaceColors.dark, sheetSurfaceColors.light]);
    expect(sheetText).toHaveLength(2);
    expect(
      sheetText.map((text) => text.toLowerCase().replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3')),
    ).toEqual([sheetTextColors.dark, sheetTextColors.light]);
  });

  it('raises the light theme cell a little, and the default text is AA on both', () => {
    expect(red(sheetSurfaceColors.light)).toBeGreaterThan(red(sheetSurfaceColors.dark));
    expect(contrastRatio(sheetTextColors.dark, sheetSurfaceColors.dark)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(sheetTextColors.light, sheetSurfaceColors.light)).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it('readableOn leaves AA colours alone and lifts the rest to AA, keeping them coloured', () => {
    const bg = sheetSurfaceColors.light;
    expect(readableOn('#89cdd1', bg)).toBe('#89cdd1');
    for (const dark of ['#783f04', '#3c78d8', '#2c3436', '#e06666', '#a481e1']) {
      const lifted = readableOn(dark, bg);
      expect(contrastRatio(lifted, bg)).toBeGreaterThanOrEqual(4.5);
      expect(lifted).not.toBe(dark);
    }
    // The brown stays warm (red above blue) instead of washing out to grey.
    const brown = readableOn('#783f04', bg);
    expect(red(brown)).toBeGreaterThan(parseInt(brown.slice(5, 7), 16));
  });

  it('goes toward black on a light sheet background', () => {
    const lifted = readableOn('#cccccc', '#efeded');
    expect(contrastRatio(lifted, '#efeded')).toBeGreaterThanOrEqual(4.5);
    expect(red(lifted)).toBeLessThan(0xcc);
  });
});
});

describe("siblingElementTabs", () => {
function keywordFixture() {
  const f = guidedFixture();
  const hash = 100;
  const name = 'Amplified';
  const cell = {
    plain: 'Increased movement speed.',
    runs: [{ text: 'Increased movement speed.' }],
  };
  const row = {
    name,
    nameNorm: 'amplified',
    rowIndex: 6,
    section: 'Glossary',
    anchor: { row: 6, col: 1 },
    cell,
  };
  const arc = { gid: '618967225', name: 'Arc', rows: [row], grid: [{ row: 6, col: 3, cell }] };
  const solar = { gid: '1186062409', name: 'Solar', rows: [] as typeof arc.rows };
  f.source.tabs = [arc, solar];
  const item = {
    ...f.editor.items[hash],
    categoryId: 'verbs',
    definitionType: 'DestinyTraitDefinition',
    name,
    inGameDescription: 'Rapidly defeating targets with [Arc] Arc damage makes you amplified.',
  };
  f.editor.items = { [hash]: item };
  const decide = (options: { stale?: boolean; frozen?: boolean } = {}) => {
    const fingerprint = sourceFingerprint(f.source.tabs);
    const baseline = `synthetic|${fingerprint}`;
    const progress = emptyProgress();
    if (options.stale) progress.decisions[hash] = { kind: 'skipped', fingerprint: 'old' };
    const entries = reviewQueue(f.editor, f.source, {}, progress, fingerprint);
    const proposals = new Map(
      entries.map((e) => [e.hash, proposalFor(e.base, f.editor, f.source)]),
    );
    const categories = reviewCategories(entries, f.editor, proposals, false, false, f.source);
    const [category] = categories;
    const record = {
      id: category.id,
      name: category.name,
      rule: category.rule,
      active: true,
      count: 1,
      hashes: options.frozen ? [] : [hash],
      comment: '',
    };
    const document = { ...f.document, baseline, categories: { [category.id]: record } };
    return guidedDecisions(document, categories, proposals, f.source, baseline, f.scope)[0]
      .entries[0];
  };
  return { decide, row, arc, solar, item };
}


it('promotes a sole manifest keyword in an uncovered element Glossary', () => {
  const f = keywordFixture();
  expect(f.decide()).toMatchObject({
    confidence: 'high',
    action: 'link',
    ruleId: 'sole-compendium-candidate',
    link: { gid: f.arc.gid, rowKey: 'Amplified', section: 'Glossary' },
  });
  expect(f.decide({ frozen: true })).toBeUndefined();
  expect(f.decide({ stale: true })?.confidence).toBe('medium');
});


it.each(['Amplified', 'Amplify', 'Amqlifieq'])(
  'withholds promotion for the cross-tab competitor %s',
  (name) => {
    const f = keywordFixture();
    f.solar.rows.push({ ...f.row, name, nameNorm: name.toLowerCase() });
    expect(f.decide()?.confidence).not.toBe('high');
  },
);


it('withholds promotion for a manifest mismatch or a multipart description', () => {
  const f = keywordFixture();
  const description = f.item.inGameDescription;
  f.item.inGameDescription = description.replace('[Arc] Arc', '[Solar] Solar');
  expect(f.decide()?.confidence).toBe('medium');
  f.item.inGameDescription = description;
  const extra = { plain: 'Further information.', runs: [{ text: 'Further information.' }] };
  f.arc.grid.push({ row: 6, col: 4, cell: extra });
  f.row.cell = {
    plain: f.row.cell.plain + '\n' + extra.plain,
    runs: [{ text: f.row.cell.plain + '\n' + extra.plain }],
  };
  expect(f.decide()?.confidence).toBe('medium');
});


it('requires the original manifest keyword rather than a fragment alias', () => {
  const f = keywordFixture();
  f.item.name = 'Thread of Amplified';
  expect(f.decide()?.confidence).toBe('medium');
});


it('checks the element named in plain manifest text', () => {
  const f = keywordFixture();
  f.item.inGameDescription = 'Gain Solar energy for increasing movement speed.';
  expect(f.decide()?.confidence).toBe('medium');
  f.item.inGameDescription = 'Both Arc and Solar abilities can grant this effect.';
  expect(f.decide()?.confidence).toBe('medium');
});


it('accepts an exact first-line identifier in a single Glossary cell', () => {
  const f = keywordFixture();
  f.row.name = 'Amplified\nArc Buff';
  f.row.nameNorm = 'amplified arc buff';
  expect(f.decide()).toMatchObject({
    ruleId: 'sole-compendium-candidate',
    link: { gid: f.arc.gid, rowKey: f.row.name },
  });
});


it('ignores exact names in tabs that cannot hold the keyword', () => {
  const f = keywordFixture();
  f.solar.gid = '1662574278';
  f.solar.name = 'Weapon Perks';
  f.solar.rows.push({ ...f.row, section: 'Weapon Traits' });
  expect(f.decide()).toMatchObject({
    ruleId: 'sole-compendium-candidate',
    link: { gid: f.arc.gid },
  });
});


function siblingFixture(fragment = false) {
  const f = guidedFixture();
  const categoryId = fragment ? 'subclass-fragment' : 'subclass-aspect';
  const tabs = [
    { gid: '618967225', name: 'Arc', hashes: [100, 104, 105], prefix: 'Spark' },
    { gid: '1186062409', name: 'Solar', hashes: [101], prefix: 'Ember' },
    { gid: '1918152785', name: 'Prismatic', hashes: [103], prefix: 'Facet' },
    { gid: '1870531554', name: 'Strand', hashes: [102], prefix: 'Thread' },
  ];
  f.source.tabs = tabs.map(({ hashes, prefix, ...tab }) => ({
    ...tab,
    rows: hashes.map((hash) => {
      f.editor.items[hash].categoryId = categoryId;
      f.editor.items[hash].name = fragment ? prefix + ' of Sample ' + hash : 'Sample ' + hash;
      return {
        rowIndex: hash,
        name: 'Sample ' + hash,
        nameNorm: 'sample ' + hash,
        section: fragment ? 'Fragments' : 'Aspects',
        cell: { plain: 'Mechanics ' + hash, runs: [{ text: 'Mechanics ' + hash }] },
      };
    }),
  }));
  const fingerprint = sourceFingerprint(f.source.tabs);
  f.baseline = 'synthetic|' + fingerprint;
  const entries = reviewQueue(f.editor, f.source, {}, emptyProgress(), fingerprint);
  f.proposals = new Map(entries.map((e) => [e.hash, proposalFor(e.base, f.editor, f.source)]));
  f.categories = reviewCategories(entries, f.editor, f.proposals, false, false, f.source);
  const category = f.categories[0];
  const references = Object.fromEntries(
    [100, 101, 103].map((hash) => {
      const tab = f.source.tabs.find((tab) => tab.rows.some((row) => row.rowIndex === hash))!;
      return [
        hash,
        sampleReference(
          category.entries.find((e) => e.hash === hash)!,
          category.id,
          f.baseline,
          '',
          'accepted',
          { tab, row: tab.rows.find((row) => row.rowIndex === hash)! },
          f.source,
        ),
      ];
    }),
  );
  f.document = {
    version: 1,
    scope: f.scope,
    baseline: f.baseline,
    categories: {
      [category.id]: {
        id: category.id,
        name: category.name,
        rule: category.rule,
        active: true,
        count: entries.length,
        hashes: entries.map((e) => e.hash),
        comment: '',
        references,
      },
    },
  };
  const record = f.document.categories[category.id];
  const decide = () =>
    guidedDecisions(
      f.document,
      f.categories,
      f.proposals,
      f.source,
      f.baseline,
      f.scope,
    )[0].entries.find((d) => d.hash === 102);
  return { ...f, record, decide };
}


it.each([false, true])(
  'extends exact names across three element tabs, including Prismatic (fragment: %s)',
  (fragment) => {
    const f = siblingFixture(fragment);
    expect(f.decide()).toMatchObject({
      action: 'link',
      confidence: 'high',
      ruleId: 'exact-name-in-sibling-element-tab',
      link: { gid: '1870531554', rowKey: 'Sample 102' },
    });
  },
);


it('requires three distinct usable positive element tabs', () => {
  const f = siblingFixture();
  delete f.record.references![103];
  expect(f.decide()).toMatchObject({ confidence: 'medium', ruleId: 'uncovered-element-tab' });
  const entry = f.categories[0].entries.find((e) => e.hash === 104)!;
  const tab = f.source.tabs[0];
  f.record.references![104] = sampleReference(
    entry,
    f.record.id,
    f.baseline,
    '',
    'accepted',
    { tab, row: tab.rows.find((r) => r.rowIndex === 104)! },
    f.source,
  );
  expect(f.decide()).toMatchObject({ confidence: 'medium', ruleId: 'uncovered-element-tab' });
});


it.each(['stale', 'negative', 'skipped', 'renamed', 'selected', 'multipart'] as const)(
  'does not learn the third tab from a %s reference',
  (kind) => {
    const f = siblingFixture();
    const ref = f.record.references![103];
    if (kind === 'stale') ref.evidence = 'changed';
    if (kind === 'negative' || kind === 'skipped') {
      ref.decision = kind === 'negative' ? 'no-equivalent' : 'skipped';
      delete ref.link;
    }
    if (kind === 'renamed') {
      // A valid picked source with a different name may teach its own tab, not siblings.
      const tab = f.source.tabs[2],
        row = tab.rows[0];
      row.name = 'Different source';
      row.nameNorm = 'different source';
      f.record.references![103] = sampleReference(
        f.categories[0].entries.find((e) => e.hash === 103)!,
        f.record.id,
        f.baseline,
        '',
        'picked',
        { tab, row },
        f.source,
      );
    }
    if (kind === 'selected') ref.link!.cells = [{ dRow: 0, dCol: 2 }];
    if (kind === 'multipart') ref.link!.parts = ['One', 'Two'];
    expect(f.decide()?.confidence).not.toBe('high');
  },
);


it('preserves an explicit owner negative and frozen membership', () => {
  const f = siblingFixture();
  f.record.references![102] = sampleReference(
    f.categories[0].entries.find((e) => e.hash === 102)!,
    f.record.id,
    f.baseline,
    '',
    'no-equivalent',
  );
  expect(f.decide()).toMatchObject({ action: 'no-equivalent', ruleId: 'explicit-owner' });
  delete f.record.references![102];
  f.record.hashes = f.record.hashes.filter((h) => h !== 102);
  expect(f.decide()).toBeUndefined();
});


it('withholds duplicate exact names, non-exact names, and unconfigured tabs', () => {
  const f = siblingFixture(),
    tab = f.source.tabs[3],
    row = tab.rows[0];
  tab.rows.push({
    ...row,
    rowIndex: 999,
    cell: { plain: 'Other body', runs: [{ text: 'Other body' }] },
  });
  expect(f.decide()?.confidence).not.toBe('high');
  tab.rows.pop();
  row.name = 'Sample 102 changed';
  row.nameNorm = 'sample 102 changed';
  expect(f.decide()?.confidence).not.toBe('high');
  row.name = 'Sample 102';
  row.nameNorm = 'sample 102';
  tab.gid = '1662574278';
  tab.name = 'Weapon Perks';
  expect(f.decide()).toMatchObject({ confidence: 'medium', ruleId: 'uncovered-element-tab' });
});


it('retains baseline, owner-sample, and source-evidence gates', () => {
  const f = siblingFixture();
  f.document.baseline = 'stale';
  expect(f.decide()?.confidence).not.toBe('high');
  f.document.baseline = f.baseline;
  f.record.references![102] = sampleReference(
    f.categories[0].entries.find((e) => e.hash === 102)!,
    f.record.id,
    f.baseline,
    '',
    'skipped',
  );
  expect(f.decide()?.confidence).not.toBe('high');
  delete f.record.references![102];
  // A real source edit withdraws that sample's own link but still demonstrates its tab.
  f.source.tabs[2].rows[0].cell = { plain: 'Changed source', runs: [{ text: 'Changed source' }] };
  expect(f.decide()).toMatchObject({
    confidence: 'high',
    ruleId: 'exact-name-in-sibling-element-tab',
  });
  // The owner's own sample evidence changed: the tab is no longer demonstrated.
  f.categories[0].entries.find((entry) => entry.hash === 103)!.sampleEvidence += 'changed';
  expect(f.decide()).toMatchObject({ confidence: 'medium', ruleId: 'uncovered-element-tab' });
});
});
