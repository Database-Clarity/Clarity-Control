import shipped from './approved-guidance.v1.json';
import approved from './approved-guidance.v1.json';
import reviewed from './owner-reviewed.json';
import fixture from './fixtures/compendium-links.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type CompendiumCell, type CompendiumData, compendiumDataSchema, type CompendiumLink, type CompendiumMatch, type CompendiumRun, type CompendiumSheet, diffCompendium, normaliseCompendiumName, sameCell, selectCompendiumCells, snapshotCompendium } from '@clarity/core';
import { type GuidanceDocument, type GuidanceReference, guidanceSchema } from './guidanceSchema';
import { reviewCategories, type ReviewSample } from './reviewCategories';
import { reviewQueue } from './reviewQueue';
import { emptyProgress, rawFingerprint, sourceFingerprint } from './reviewProgress';
import { proposalFor } from './rapidReview';
import { guidedDecisions } from './guidedDecisions';
import { currentReferenceLink, groupReferenceCurrent, referenceCurrent, sampleReference } from './sampleReferences';
import type { EditorData } from '../../stores/data';
import { approvalEvidence, approvedLink, approvedSourceChanged } from './approvalEvidence';
import { candidateBlocks } from './candidateBlocks';
import { loadManifestFacts } from './manifestFacts';
import { artifactParents } from './artifactIdentity';
import { guidedFixture } from '../../../test/guided-fixture';
import { classifyScope, inScopeCategory } from './reviewScope';
import { inferredClassItemPerkDecision } from './safeSourceRules';
import { compactMatch, compactProposal } from './compactMatches';
import { confirmCompendiumSelection } from './selection';
import { changedShare, type DiffLine, HOIST_MIN_LINES, INLINE_MAX_SHARE, lineAlign, PAIR_MIN_SIMILARITY, projectCompendiumDiff, similarity, splitLines } from './compendiumDiffProjection';
import { gzipSync } from 'node:zlib';
import { compressedJson } from './compressedJson';
import { displayMatches } from './displayMatches';
import { matchingInputs } from './matchingInputs';
import { rebaselineGuidance } from './rebaselineGuidance';
import { GuidancePersistence } from './guidancePersistence';

describe("aliasGroupEvidence", () => {
const timestamp = '2026-11-01T00:00:00Z';


function fixture(texts: Record<number, string> = {}) {
  const source: CompendiumData = {
    fetchedAt: timestamp,
    tabs: [
      {
        gid: '1662574278',
        name: 'Weapon Perks',
        rows: Array.from({ length: 6 }, (_, i) => ({
          rowIndex: i + 10,
          name: `Sample ${100 + i}`,
          nameNorm: `sample ${100 + i}`,
          section: 'Traits',
          cell: { plain: `Mechanics ${i}`, runs: [{ text: `Mechanics ${i}` }] },
        })),
      },
    ],
  };
  const editor: EditorData = {
    items: Object.fromEntries(
      Array.from({ length: 6 }, (_, i) => [
        100 + i,
        {
          hash: 100 + i,
          name: `Sample ${100 + i}`,
          categoryId: 'weapon-trait',
          icon: '',
          inGameDescription: `Mechanics ${i}`,
        },
      ]),
    ),
    categories: [],
    aliases: {},
    generatorAliases: {},
    bundle: {
      sourceCommit: 'synthetic',
      generatedAt: timestamp,
      permissions: { users: {} },
      pushed: {},
      tooltips: Object.fromEntries(
        Object.entries(texts).map(([hash, text]) => [
          hash,
          { hash: Number(hash), text: { en: { text, updatedAt: timestamp, updatedBy: 'test' } }, associated: [] },
        ]),
      ),
    },
  };
  const fingerprint = sourceFingerprint(source.tabs);
  const baseline = `synthetic|${fingerprint}`;
  const build = (target: EditorData) => {
    const entries = reviewQueue(target, source, {}, emptyProgress(), fingerprint);
    const proposals = new Map(
      entries.map((entry) => [entry.hash, proposalFor(entry.base, target, source)]),
    );
    return { entries, proposals, categories: reviewCategories(entries, target, proposals, false) };
  };
  return { source, editor, baseline, build, fingerprint };
}


function documentFor(
  categoryId: string,
  hashes: number[],
  references: Record<string, unknown>,
  baseline: string,
) {
  return guidanceSchema.parse({
    version: 1,
    scope: 'synthetic-only',
    baseline,
    categories: {
      [categoryId]: {
        id: categoryId,
        name: 'Weapon traits',
        rule: '',
        active: true,
        count: hashes.length,
        hashes,
        comment: '',
        references,
      },
    },
  });
}


const reference = (
  context: { categories: ReturnType<typeof reviewCategories>; proposals: Map<number, ReturnType<typeof proposalFor>> },
  hash: number,
  f: ReturnType<typeof fixture>,
) => {
  const category = context.categories[0];
  const entry = category.entries.find((candidate) => candidate.hash === hash)!;
  return sampleReference(
    entry,
    category.id,
    f.baseline,
    '',
    'accepted',
    context.proposals.get(hash)?.match,
    f.source,
  );
};


it('keeps owner evidence when an accepted alias group adopts the member', () => {
  const f = fixture();
  const plain = f.build(f.editor);
  const entry = plain.categories[0].entries.find((candidate) => candidate.hash === 101)!;
  const member = reference(plain, 101, f);

  // Adopt 101 into 100's accepted name group: the member's tooltip now lives on 100.
  f.editor.aliases = { 101: { to: 100, kind: 'name' } };
  f.editor.generatorAliases = {};
  f.editor.bundle.aliasGroups = {
    version: 1,
    groups: {
      100: { members: [100, 101], kind: 'S', basis: { name: 'sample 100', categoryId: 'weapon-trait' }, by: { id: '1', login: 'test' }, at: timestamp },
    },
    rejected: {},
  } as unknown as EditorData['bundle']['aliasGroups'];
  const grouped = f.build(f.editor);
  expect(grouped.categories[0].entries.some((candidate) => candidate.hash === 101)).toBe(false);
  const canonical = grouped.categories[0].entries.find((candidate) => candidate.hash === 100)!;
  expect(canonical.groupMembers).toEqual([101]);

  // The member's evidence no longer replays, but its saved source proof still carries.
  expect(groupReferenceCurrent(member, canonical, f.source)).toBe(true);
  const skipped = sampleReference(canonical, grouped.categories[0].id, f.baseline, '', 'skipped');
  const categories = guidedDecisions(
    documentFor(
      grouped.categories[0].id,
      [100, 101, 102, 103, 104, 105],
      { 100: skipped, 101: member },
      f.baseline,
    ),
    grouped.categories,
    grouped.proposals,
    f.source,
    f.baseline,
    'synthetic-only',
  );
  const decision = categories[0].entries.find((candidate) => candidate.hash === 100)!;
  expect(decision).toMatchObject({ ruleId: 'alias-group-owner', action: 'link', confidence: 'high' });
  expect(decision.link).toEqual(currentReferenceLink(member, f.source));
  expect(categories[0].entries.find((candidate) => candidate.hash === 102)).toMatchObject({
    ruleId: 'unique-name-in-learned-tab',
    action: 'link',
    confidence: 'high',
  });

  // Another category or a changed source does not carry the member's proof.
  expect(groupReferenceCurrent(member, { ...canonical, category: 'other' }, f.source)).toBe(false);
  const changed = structuredClone(f.source);
  changed.tabs[0].rows[1].cell = { plain: 'Changed', runs: [{ text: 'Changed' }] };
  expect(groupReferenceCurrent(member, canonical, changed)).toBe(false);
  expect(referenceCurrent(member, entry, f.baseline, f.source)).toBe(true);
});


it('replays an exact grouped fingerprint for a saved no-equivalent reference', () => {
  const f = fixture();
  f.editor.aliases = { 101: { to: 100, kind: 'name' } };
  f.editor.generatorAliases = f.editor.aliases;
  const category = f.build(f.editor).categories[0];
  const entry = category.entries.find((candidate) => candidate.hash === 100)!;
  const saved = sampleReference(entry, category.id, f.baseline, '', 'no-equivalent');
  saved.evidence = sourceFingerprint([entry.hash, entry.evidence, entry.evidenceManifest]);
  expect(saved.evidence).not.toBe(entry.sampleEvidence);
  expect(referenceCurrent(saved, entry, f.baseline, f.source)).toBe(true);
  expect(referenceCurrent(saved, entry, 'other baseline', f.source)).toBe(false);
});


it('groups owner evidence by the generator aliases, not adopted name groups', () => {
  const f = fixture();
  const before = f.build(f.editor).categories[0].entries.find((entry) => entry.hash === 100)!;
  f.editor.aliases = { 101: { to: 100, kind: 'name' } };
  f.editor.generatorAliases = {};
  const after = f.build(f.editor).categories[0].entries.find((entry) => entry.hash === 100)!;
  expect(after.sampleEvidence).toBe(before.sampleEvidence);
  expect(after.evidenceManifest).toEqual(before.evidenceManifest);
});


it('replays presentation-only owner text and never wording, numbers or symbols', () => {
  const f = fixture({ 100: 'Grants 10% (8🠚10) and <yellow DMT />' });
  const before = f.build(f.editor);
  const entry = before.categories[0].entries.find((candidate) => candidate.hash === 100)!;
  const owner = reference(before, 100, f);
  const text = (value: string) => {
    f.editor.bundle.tooltips[100] = {
      hash: 100,
      text: { en: { text: value, updatedAt: timestamp, updatedBy: 'test' } },
      associated: [],
    };
    return f
      .build(f.editor)
      .categories[0].entries.find((candidate) => candidate.hash === 100)!;
  };
  // Parser markup migrations: the same consumer text.
  expect(referenceCurrent(owner, text('Grants 10% (8<arrow/>10) and <exotic DMT />'), f.baseline, f.source)).toBe(true);
  expect(referenceCurrent(owner, text('Grants 10% (8<arrow/>11) and <exotic DMT />'), f.baseline, f.source)).toBe(false);
  expect(referenceCurrent(owner, text('Grants 11% (8<arrow/>10) and <exotic DMT />'), f.baseline, f.source)).toBe(false);
  expect(referenceCurrent(owner, text('Reduces 10% (8<arrow/>10) and <exotic DMT />'), f.baseline, f.source)).toBe(false);
  expect(entry.hash).toBe(100);
});


it('accepts formatting-only cell churn and refuses wording or number changes', () => {
  const f = fixture();
  const before = f.build(f.editor);
  const entry = before.categories[0].entries.find((candidate) => candidate.hash === 100)!;
  const owner = reference(before, 100, f);
  const row = f.source.tabs[0].rows[0];
  const setCell = (plain: string) => {
    row.cell = { plain, runs: [{ text: plain }] };
  };
  // Dash, quote and whitespace variants only.
  setCell('Mechanics\u200b  0');
  const reformatted = { ...owner };
  expect(currentReferenceLink(reformatted, f.source)).toBeDefined();
  // Word, number and symbol changes stay unconfident.
  setCell('Mechanics 1');
  expect(currentReferenceLink({ ...owner }, f.source)).toBeUndefined();
  setCell('Mechanic 0');
  expect(currentReferenceLink({ ...owner }, f.source)).toBeUndefined();
  expect(referenceCurrent(owner, entry, f.baseline, f.source)).toBe(false);
});


it('carries a relocated row only when its identical cell text exists exactly once', () => {
  const f = fixture();
  const before = f.build(f.editor);
  const owner = reference(before, 100, f);
  const rows = f.source.tabs[0].rows;
  // The recorded row is renamed; its text still exists exactly once elsewhere.
  rows[0].name = 'Sample 100 renamed';
  rows[0].nameNorm = 'sample 100 renamed';
  rows[0].cell = { plain: 'Changed', runs: [{ text: 'Changed' }] };
  rows.push({
    rowIndex: 40,
    name: 'Moved Sample',
    nameNorm: 'moved sample',
    cell: { plain: 'Mechanics 0', runs: [{ text: 'Mechanics 0' }] },
  });
  expect(currentReferenceLink(owner, f.source)?.rowKey).toBe('Moved Sample');
  rows.push({
    rowIndex: 41,
    name: 'Duplicate Sample',
    nameNorm: 'duplicate sample',
    cell: { plain: 'Mechanics 0', runs: [{ text: 'Mechanics 0' }] },
  });
  // A fresh sheet object: relocation indexes one immutable source per load.
  expect(currentReferenceLink(owner, structuredClone(f.source))).toBeUndefined();
});


it('never relocates a real content change at the recorded row', () => {
  const f = fixture();
  const before = f.build(f.editor);
  const owner = reference(before, 100, f);
  const rows = f.source.tabs[0].rows;
  // The recorded row keeps its place but its text changes for real; the old text now
  // exists exactly once elsewhere. A content change is never a relocation.
  rows[0].cell = { plain: 'Mechanics 0 changed', runs: [{ text: 'Mechanics 0 changed' }] };
  rows.push({
    rowIndex: 40,
    name: 'Other Sample',
    nameNorm: 'other sample',
    cell: { plain: 'Mechanics 0', runs: [{ text: 'Mechanics 0' }] },
  });
  expect(currentReferenceLink(owner, f.source)).toBeUndefined();
  const entry = before.categories[0].entries.find((candidate) => candidate.hash === 100)!;
  expect(referenceCurrent(owner, entry, f.baseline, f.source)).toBe(false);
});


it('rejects changed styled text boundaries even when the style sequence is unchanged', () => {
  const f = fixture();
  const row = f.source.tabs[0].rows[0];
  row.cell = {
    plain: 'Mechanics 0',
    runs: [{ text: 'Mechanics', bold: true }, { text: ' 0' }],
  };
  const owner = reference(f.build(f.editor), 100, f);
  const changed = structuredClone(f.source);
  changed.tabs[0].rows[0].cell = {
    plain: 'Mechanics 0',
    runs: [{ text: 'Mechanics ', bold: true }, { text: '0' }],
  };
  // Moving whitespace alone is formatting churn.
  expect(currentReferenceLink(owner, changed)).toBeDefined();
  changed.tabs[0].rows[0].cell.runs = [
    { text: 'Mech', bold: true }, { text: 'anics 0' },
  ];
  expect(currentReferenceLink(owner, changed)).toBeUndefined();
});


it('never relocates a selected-cell reference to a different projected cell', () => {
  const f = fixture();
  const owner = reference(f.build(f.editor), 100, f);
  const old = owner.link!;
  old.cells = [{ dRow: 0, dCol: 2 }];
  old.sourceAnchor = { row: 10, col: 1 };
  owner.sourceHash = sourceFingerprint([old.gid, old.rowKey, old.section, old.cells, old.snapshot]);
  const changed = structuredClone(f.source);
  const row = changed.tabs[0].rows[0];
  row.name = 'Moved sample';
  row.nameNorm = 'moved sample';
  row.anchor = { row: 40, col: 1 };
  row.rowIndex = 40;
  changed.tabs[0].grid = [
    { row: 40, col: 1, cell: { plain: 'Moved sample', runs: [{ text: 'Moved sample' }] } },
    { row: 40, col: 3, cell: { plain: 'Unrelated mechanics', runs: [{ text: 'Unrelated mechanics' }] } },
  ];
  expect(currentReferenceLink(owner, changed)).toBeUndefined();
});
});

describe("approvalEvidence", () => {
it('uses source snapshots from ordinary shipped approvals and rejects a different identity', () => {
  const record = Object.values(shipped.categories)
    .flatMap((c) => Object.values(c.references ?? {}))
    .find((r) => 'link' in r && r.link)! as unknown as {
    hash: number;
    name: string;
    categoryId: string;
    link: { gid: string; rowKey: string; snapshot: unknown };
  };
  const match = {
    tab: { gid: record.link.gid },
    row: { name: record.link.rowKey },
  } as CompendiumMatch;
  expect(approvalEvidence(record.hash, record.name, record.categoryId.slice(8), match)).toEqual(
    record.link.snapshot,
  );
  expect(
    approvalEvidence(record.hash, 'Wrong name', record.categoryId.slice(8), match),
  ).toBeUndefined();
  expect(approvalEvidence(record.hash, record.name, 'wrong-category', match)).toBeUndefined();
  expect(
    approvalEvidence(record.hash, record.name, record.categoryId.slice(8), {
      ...match,
      tab: { ...match.tab, gid: 'wrong' },
    }),
  ).toBeUndefined();
});


it('says an approved link changed only while its own source differs, not for other sheet edits', () => {
  const record = Object.values(shipped.categories)
    .flatMap((c) => Object.values(c.references ?? {}))
    .find(
      (r) => 'link' in r && r.link && !('parts' in r.link) && !('cells' in r.link),
    )! as unknown as {
    hash: number;
    name: string;
    categoryId: string;
    link: CompendiumLink;
  };
  const entry = { hash: record.hash, name: record.name, category: record.categoryId.slice(8) };
  const { gid, rowKey, snapshot } = record.link;
  const row = (name: string, cell: CompendiumCell) => ({
    name,
    nameNorm: normaliseCompendiumName(name),
    rowIndex: 1,
    anchor: { row: 1, col: 0 },
    cell,
  });
  const other = row('Unrelated', { plain: 'Edited elsewhere', runs: [] });
  const source = (cell: CompendiumCell): CompendiumData => ({
    fetchedAt: '2026-11-23T00:00:00Z',
    tabs: [{ gid, name: 'Weapon Perks', rows: [row(rowKey, cell), other] }],
  });
  expect(approvedSourceChanged(entry, source(snapshot))).toBe(false);
  const edited = { plain: `${snapshot.plain} more`, runs: [{ text: `${snapshot.plain} more` }] };
  expect(approvedSourceChanged(entry, source(edited))).toBe(true);
  expect(approvedSourceChanged({ ...entry, hash: 5 }, source(edited))).toBe(false);
  // The approved row as it is now comes first, with a fresh snapshot to confirm.
  const [block] = candidateBlocks({
    source: source(edited),
    changed: approvedLink(entry),
    proposal: { candidates: [{ tab: source(edited).tabs[0], row: other }] },
    hints: [],
  });
  expect(block).toMatchObject({ origin: 'proposal', match: { row: { name: rowKey } } });
  expect(block.link?.snapshot.plain).toBe(edited.plain);
});


it('reads a verified source as all of its rows, repeated ones included', () => {
  const [hash, record] = Object.entries(reviewed.verified).find(
    ([, record]) => record.mode === 'multi' && record.rows.length > 1,
  )!;
  const entry = { hash: Number(hash), name: record.name, category: record.categoryId.slice(8) };
  const cell = (text: string): CompendiumCell => ({ plain: text, runs: [{ text }] });
  // The stored proofs digest their cells: stand in for them with rows of the same names.
  const proof = record.rows.map((row) => row.cellEvidence);
  const rows = (texts: string[]) =>
    texts.map((text, index) => ({
      name: record.rows[0].name,
      nameNorm: normaliseCompendiumName(record.rows[0].name),
      rowIndex: index,
      cell: cell(text),
    }));
  const source = (texts: string[]): CompendiumData => ({
    fetchedAt: '2026-11-23T00:00:00Z',
    tabs: [{ gid: record.gid, name: 'Weapon Perks', rows: rows(texts) }],
  });
  const names = record.rows.map((row) => row.name);
  try {
    record.rows.forEach((row, index) => {
      row.name = record.rows[0].name;
      row.cellEvidence = sourceFingerprint(cell(index ? 'b' : 'a'));
    });
    const approved = record.rows.map((_, index) => (index ? 'b' : 'a'));
    expect(approvedSourceChanged(entry, source(approved))).toBe(false);
    expect(approvedSourceChanged(entry, source([...approved].reverse()))).toBe(false);
    expect(approvedSourceChanged(entry, source([...approved, 'added']))).toBe(true);
    expect(approvedSourceChanged(entry, source([...approved, 'b']))).toBe(true);
    expect(approvedSourceChanged(entry, source(approved.slice(1)))).toBe(true);
  } finally {
    record.rows.forEach((row, index) => {
      row.name = names[index];
      row.cellEvidence = proof[index];
    });
  }
});
});

describe("artifactIdentity", () => {
it('uses artifact loadout socket owners, not the reused preview artifact family', () => {
  const f = guidedFixture(),
    entry = f.categories[0].entries[2];
  const facts = loadManifestFacts();
  entry.manifestFacts = { item: facts.items['2903198437'], version: facts.source.manifestVersion };
  // 3369784250 is its sandbox-perk alias, not a second inventory plug/parent.
  expect(facts.items['3369784250']).toBeUndefined();
  expect(artifactParents(entry).sort()).toEqual(['Encrypted Data Disk', 'Queensfoil Censer']);
  entry.artifactSunset = true;
  const category = { ...f.categories[0], id: 'catalog:armor-mod-seasonal', entries: [entry] };
  expect(classifyScope(entry, category.id)).toBe('artifact-sunset');
  expect(inScopeCategory(category).entries).toHaveLength(0);
});
});

describe("classItemPerks", () => {
// Two perks share each sheet row in the Exotic Class tab (columns A and D), as in the live sheet.
function source(names: string[][], gid = '20898389'): CompendiumData {
  return compendiumDataSchema.parse({
    fetchedAt: '2026-11-12T00:00:00.000Z',
    tabs: [
      {
        gid,
        name: gid === '20898389' ? 'Exotic Class' : 'Exotic Armors',
        rows: names.flatMap((pair, index) =>
          pair.map((name, column) => ({
            name,
            nameNorm: name.toLowerCase(),
            section: 'Warlock-exclusive Perks',
            rowIndex: 20 + index,
            anchor: { row: 20 + index, col: column * 3 },
            cell: { plain: `${name} mechanics`, runs: [{ text: `${name} mechanics` }] },
          })),
        ),
      },
    ],
  });
}

const entry = (name: string, category = 'armor-trait-exotic-class-item') =>
  ({ hash: 1, name, category }) as unknown as ReviewSample;

const sheet = source([
  ['Spirit of the Swarm', 'Spirit of Galanor'],
  ['Spirit of the Inmost Light', 'Spirit of the Claw'],
]);


it('links an exact unique perk name in the Exotic Class tab as high confidence', () => {
  for (const name of ['Spirit of the Swarm', 'Spirit of Galanor']) {
    const decision = inferredClassItemPerkDecision(entry(name), sheet)!;
    expect(decision).toMatchObject({
      action: 'link',
      confidence: 'high',
      ruleId: 'exotic-class-item-perk',
    });
    expect(decision.link).toMatchObject({ gid: '20898389', rowKey: name });
    expect(decision.link!.snapshot.plain).toBe(`${name} mechanics`);
  }
});


it('links both live "Spirit of the" article cases only while the stem is unique', () => {
  const live = source([
    ['Spirit of the Inmost Light', 'Spirit of the Synthoceps'],
    ['Spirit of the Swarm', 'Spirit of Galanor'],
  ]);
  for (const name of ['Spirit of Inmost Light', 'Spirit of Synthoceps']) {
    const decision = inferredClassItemPerkDecision(entry(name), live, ['Spirit of the Swarm'])!;
    expect(decision).toMatchObject({
      action: 'link',
      confidence: 'high',
      ruleId: 'exotic-class-item-article',
    });
    expect(decision.link?.rowKey).toBe(name.replace('Spirit of ', 'Spirit of the '));
  }
  // Another class item perk sharing the stem keeps a proposal, never an automatic match.
  expect(
    inferredClassItemPerkDecision(entry('Spirit of Inmost Light'), live, [
      'Spirit of the Inmost Light ',
    ]),
  ).toMatchObject({ action: 'link', confidence: 'medium', ruleId: 'exotic-class-item-article' });
});


it('rejects duplicate, missing, other-tab, and other-category names', () => {
  const duplicate = source([['Spirit of the Swarm', 'Spirit of the Swarm']]);
  expect(inferredClassItemPerkDecision(entry('Spirit of the Swarm'), duplicate)).toMatchObject({
    action: 'owner',
    confidence: 'unresolved',
  });
  // An exact row wins over the article variant; two rows sharing the stem stay unresolved.
  const stems = source([['Spirit of Renewal', 'Spirit of the Renewal']]);
  expect(inferredClassItemPerkDecision(entry('Spirit of Renewal'), stems)?.ruleId).toBe(
    'exotic-class-item-perk',
  );
  const twoStems = source([
    ['Spirit of the Renewal', 'Spirit of the Coyote'],
    ['Spirit of the Renewal', 'Spirit of Vesper'],
  ]);
  expect(inferredClassItemPerkDecision(entry('Spirit of Renewal'), twoStems)).toMatchObject({
    action: 'owner',
    ruleId: 'exotic-class-item-perk',
  });
  expect(inferredClassItemPerkDecision(entry('Spirit of the Bear'), sheet)?.action).toBe('owner');
  const otherTab = source([['Spirit of the Swarm', 'Spirit of Galanor']], '1500097863');
  expect(inferredClassItemPerkDecision(entry('Spirit of the Swarm'), otherTab)?.action).toBe(
    'owner',
  );
  expect(
    inferredClassItemPerkDecision(entry('Spirit of the Swarm', 'armor-trait-exotic'), sheet),
  ).toBeUndefined();
});


it('ships active membership for all 36 class item perks', () => {
  const record = (approved.categories as Record<string, { active: boolean; hashes: number[] }>)[
    'catalog:armor-trait-exotic-class-item'
  ];
  expect(record.active).toBe(true);
  expect(new Set(record.hashes).size).toBe(36);
});
});

describe("compactMatches", () => {
it('keeps styled multi-cell link confirmation valid without duplicating the source grid', () => {
  const cell = (plain: string): CompendiumCell => ({
    plain,
    runs: [{ text: plain, bold: true }],
    background: '#123456',
  });
  const row = {
    name: 'Name',
    nameNorm: 'name',
    rowIndex: 2,
    anchor: { row: 2, col: 0 },
    cell: cell('Name'),
  };
  const tab: CompendiumSheet = {
    gid: 'g1',
    name: 'Tab',
    rows: [row],
    grid: [
      { row: 2, col: 0, cell: row.cell },
      { row: 2, col: 1, cell: cell('One') },
      { row: 3, col: 1, cell: cell('Two') },
    ],
  };
  const cells = [
    { dRow: 0, dCol: 1 },
    { dRow: 1, dCol: 1 },
  ];
  const match = {
    tab,
    row: { ...row, cell: selectCompendiumCells(tab, row.anchor, cells)! },
    cells,
  };
  const compact = compactMatch(match);
  const proposal = compactProposal({ match, candidates: [match] });
  expect(compact.tab.rows).toEqual([]);
  expect(compact.tab.grid).toBeUndefined();
  expect(proposal.candidates[0].tab).toBe(compact.tab);
  expect(snapshotCompendium(compact, '2026-11-04T00:00:00Z')).toEqual(
    snapshotCompendium(match, '2026-11-04T00:00:00Z'),
  );
  const confirmed = confirmCompendiumSelection(compact, {
    fetchedAt: '2026-11-04T00:00:00Z',
    tabs: [tab],
  });
  expect(confirmed?.snapshot.plain).toBe('One\nTwo');
  expect(confirmed?.cells).toEqual(cells);
  expect(tab.grid).toHaveLength(3);
});
});

describe("compendiumDiffProjection", () => {
const cell = (...runs: CompendiumRun[]): CompendiumCell => ({
  plain: runs.map((run) => run.text).join(''),
  runs,
});

const text = (plain: string, style: Omit<CompendiumRun, 'text'> = {}) =>
  cell({ text: plain, ...style });

/** The approved snapshot and the current sheet cell of a real changed entry. */
function real(hash: 4019266109 | 1888882410) {
  const approval = reviewed.reapproved[hash];
  const after = fixture.source.tabs
    .find((tab) => tab.gid === approval.gid)!
    .rows.find((row) => row.rowIndex === approval.sourceRow)!.cell as CompendiumCell;
  return { before: approval.approvedSnapshot as CompendiumCell, after };
}

const lineOf = (cell: CompendiumCell, start: string) =>
  splitLines(cell).find((line) => line.plain.startsWith(start))!;

const share = (before: CompendiumCell, after: CompendiumCell) =>
  changedShare(diffCompendium(before, after));

const shownText = (line: DiffLine) =>
  line.kind === 'equal'
    ? line.cell.plain
    : line.kind === 'inline'
      ? line.after.plain
      : line.after.map((item) => item.plain).join('\n');

type Block = Extract<DiffLine, { kind: 'block' }>;

const lastBlock = (lines: DiffLine[]) =>
  lines.filter((line): line is Block => line.kind === 'block').at(-1)!;

const styled = (lines: DiffLine[]) =>
  lines.filter((line) => line.kind !== 'block' && line.style).length;


it('names the thresholds', () => {
  expect([INLINE_MAX_SHARE, PAIR_MIN_SIMILARITY, HOIST_MIN_LINES]).toEqual([0.4, 0.3, 3]);
});


it('keeps the real small edits inline and turns the real rewrite into a block', () => {
  const demolition = real(4019266109);
  const pugilism = real(1888882410);
  // "Scoring damage instances ..." -> "Each scored damage instance ...": the closest real edit.
  const scoring = share(lineOf(pugilism.before, 'Scoring'), lineOf(pugilism.after, 'Each scored'));
  expect(scoring).toBeGreaterThan(0.3);
  expect(scoring).toBeLessThanOrEqual(INLINE_MAX_SHARE);
  // "... duration seconds, up to" -> "... duration, up to".
  expect(
    share(lineOf(pugilism.before, 'Additional'), lineOf(pugilism.after, 'Additional')),
  ).toBeLessThan(0.2);
  // "Grenade Ability Gains:" pairs with its replacement heading, but reads as a rewrite.
  const heading = [
    lineOf(demolition.before, 'Grenade Ability Gains:'),
    lineOf(demolition.after, 'Approximate Grenade Ability Gains'),
  ] as const;
  expect(similarity(heading[0].plain, heading[1].plain)).toBeGreaterThan(PAIR_MIN_SIMILARITY);
  expect(share(...heading)).toBeGreaterThan(0.6);

  const lines = projectCompendiumDiff(pugilism.before, pugilism.after).lines;
  const inline = lines.filter((line) => line.kind === 'inline');
  expect(inline.map((line) => line.after.plain.slice(0, 11))).toEqual([
    'Each scored',
    'Additional ',
  ]);
  expect(inline[1].parts.filter((part) => part.kind !== 'equal')).toMatchObject([
    { kind: 'removed', cell: { plain: 'duration' } },
    { kind: 'added', cell: { plain: 'duration,' } },
    { kind: 'removed', cell: { plain: 'seconds, ' } },
  ]);
  const rewrite = lastBlock(lines);
  expect(rewrite.before).toHaveLength(8);
  expect(rewrite.after).toHaveLength(9);
  // Every line of the current cell is shown once, in order.
  expect(lines.map(shownText).join('\n')).toBe(pugilism.after.plain);
});


it('draws removed lines with the alignment of the sheet when the snapshot stores none', () => {
  const { before, after } = real(4019266109);
  expect(before.runs.some((run) => run.textAlign)).toBe(false);
  const rewrite = lastBlock(projectCompendiumDiff(before, after).lines);
  expect(rewrite.before.map((line) => [line.plain, lineAlign(line)])).toEqual([
    ['Grenade Ability Gains:', 'center'],
    ['PENDING AT SOME POINT :)', 'center'],
    ['PENDING AT SOME POINT :)', 'center'],
    ['PENDING AT SOME POINT :)', 'center'],
  ]);
  // The snapshot itself is never changed.
  expect(before.runs.some((run) => run.textAlign)).toBe(false);
});


it('inherits alignment for removed-only lines from a neighbour and keeps a stored alignment', () => {
  const right = text('Kept\n', { textAlign: 'right' });
  const after = cell(...right.runs, { text: 'Last', textAlign: 'center' });
  const removedOnly = projectCompendiumDiff(text('Kept\nGone entirely\nLast'), after).lines;
  expect(removedOnly.map((line) => line.kind)).toEqual(['equal', 'block', 'equal']);
  const block = removedOnly[1] as Block;
  expect(block.after).toEqual([]);
  expect(lineAlign(block.before[0])).toBe('right');

  const stored = projectCompendiumDiff(
    cell({ text: 'Kept\n', textAlign: 'right' }, { text: 'Old words here', textAlign: 'left' }),
    cell({ text: 'Kept\n', textAlign: 'right' }, { text: 'Fresh text now', textAlign: 'center' }),
  ).lines[1] as Block;
  expect(lineAlign(stored.before[0])).toBe('left');
});


it('keeps a synthetic small edit inline and mixes inline and block in one cell', () => {
  const before = text('Grants 10% increased damage.\nBuff can be activated while stowed.');
  const small = projectCompendiumDiff(
    before,
    text('Grants 12% increased damage.\nBuff can be activated while stowed.'),
  ).lines;
  expect(small.map((line) => line.kind)).toEqual(['inline', 'equal']);
  expect(share(splitLines(before)[0], text('Grants 12% increased damage.'))).toBeLessThanOrEqual(
    0.15,
  );
  const mixed = projectCompendiumDiff(
    before,
    text('Grants 12% increased damage.\nLasts only while the weapon is held.\nNew last line.'),
  ).lines;
  expect(mixed).toMatchObject([
    { kind: 'inline' },
    {
      kind: 'block',
      before: [{ plain: 'Buff can be activated while stowed.' }],
      after: [{ plain: 'Lasts only while the weapon is held.' }, { plain: 'New last line.' }],
    },
  ]);
});


it('shows added-only lines as a one-sided block', () => {
  // A side with no text has no lines: a first revision is all added, with no removed blank line.
  expect(projectCompendiumDiff({ plain: '', runs: [] }, text('One\nTwo')).lines).toMatchObject([
    { kind: 'block', before: [], after: [{ plain: 'One' }, { plain: 'Two' }] },
  ]);
  const lines = projectCompendiumDiff(text('One\nThree'), text('One\nTwo\nThree')).lines;
  expect(lines).toMatchObject([
    { kind: 'equal' },
    { kind: 'block', before: [], after: [{ plain: 'Two' }] },
    { kind: 'equal' },
  ]);
});


it('marks a style-only line once and hoists a change shared by three lines', () => {
  const plain = ['First line', 'Second line', 'Third line', 'Fourth line'];
  const sized = (sizes: (number | undefined)[]) =>
    cell(
      ...plain.map((line, index) => ({
        text: line + (index < plain.length - 1 ? '\n' : ''),
        sizePt: sizes[index],
      })),
    );
  const two = projectCompendiumDiff(sized([9, 9, 9, 9]), sized([7, 7, 9, 9]));
  expect(two.cellStyle).toBeUndefined();
  expect(two.lines.map((line) => line.kind)).toEqual(['equal', 'equal', 'equal', 'equal']);
  expect(styled(two.lines)).toBe(2);
  expect(two.lines[0]).toMatchObject({ style: { description: 'size: 9 → 7' } });

  const three = projectCompendiumDiff(
    sized([9, 9, 9, 9]),
    cell(...sized([7, 7, 6, 9]).runs.slice(0, 3), { text: plain[3], sizePt: 9, bold: true }),
  );
  expect(three.cellStyle).toBe('size: 9 → 7, 9 → 6 (3 lines)');
  // The line with another signature keeps its own marker.
  expect(styled(three.lines)).toBe(1);
  expect(three.lines[3]).toMatchObject({ style: { description: 'bold: off → true' } });
});


it('never marks a difference that is only alignment', () => {
  const before = text('Centred heading\nBody text');
  const after = cell(
    { text: 'Centred heading\n', textAlign: 'center' },
    { text: 'Body text', textAlign: 'right' },
  );
  const diff = projectCompendiumDiff(before, after);
  expect(diff).toEqual({ lines: splitLines(after).map((line) => ({ kind: 'equal', cell: line })) });
  // With a text change elsewhere, the realigned line still carries no note.
  const edited = projectCompendiumDiff(
    before,
    cell(...after.runs, { text: '\nAdded', textAlign: 'center' }),
  );
  expect(edited.cellStyle).toBeUndefined();
  expect(styled(edited.lines)).toBe(0);
  expect(JSON.stringify(edited)).not.toMatch(/alignment/i);
});
});

describe("compressedJson", () => {
it('reads both raw gzip assets and responses already decoded by the HTTP stack', async () => {
  const value = { key: 'input-hash', nodes: ['styled source', { bold: true }] };
  const text = JSON.stringify(value);
  expect(await compressedJson(new Response(gzipSync(text)))).toEqual(value);
  expect(
    await compressedJson(new Response(text, { headers: { 'content-encoding': 'gzip' } })),
  ).toEqual(value);
});
});

describe("displayMatches", () => {
it('ships the pinned approval snapshot with all 118 references, independently of browser storage', () => {
  const input = guidanceSchema.parse(approved);
  expect(
    Object.values(input.categories).reduce((n, c) => n + Object.keys(c.references ?? {}).length, 0),
  ).toBe(118);
});

it('displays current high links, withholds uncertain links, and never mutates inputs', () => {
  const f = guidedFixture();
  const before = JSON.stringify([f.editor, f.source, f.document]);
  const result = displayMatches(
    f.editor,
    f.source,
    {},
    emptyProgress(),
    undefined,
    f.scope,
    f.proposals,
    f.document,
  );
  expect(result.matches.get(100)?.row.name).toBe('Sample 100');
  for (const [hash] of result.matches) {
    const d = result.decisions.find((d) => d.hash === hash)!;
    expect(d.action).toBe('link');
    expect(['high', 'out-of-scope']).toContain(d.confidence);
  }
  expect(JSON.stringify([f.editor, f.source, f.document])).toBe(before);
});

it('preserves local unresolved references and saved/draft precedence', () => {
  const f = guidedFixture();
  const local = structuredClone(f.document);
  const record = local.categories[f.categories[0].id].references![100];
  delete record.link;
  record.decision = 'skipped';
  const result = displayMatches(
    f.editor,
    f.source,
    {},
    emptyProgress(),
    local,
    f.scope,
    f.proposals,
    f.document,
  );
  expect(result.matches.has(100)).toBe(false);
  const base = f.categories[0].entries.find((e) => e.hash === 100)!.base;
  const drafts = { 100: { base, next: { ...base, compendium: f.proposals.get(100)!.link! } } };
  expect(
    displayMatches(
      f.editor,
      f.source,
      drafts,
      emptyProgress(),
      undefined,
      f.scope,
      f.proposals,
      f.document,
    ).matches.has(100),
  ).toBe(false);
});


it('reuses unchanged content after transport/commit metadata changes without bypassing local baseline gates', () => {
  const f = guidedFixture();
  const editor = {
    ...f.editor,
    bundle: { ...f.editor.bundle, sourceCommit: 'new-commit', generatedAt: '2026-11-04T00:00:00Z' },
  };
  const source = { ...f.source, fetchedAt: '2026-11-04T00:00:00Z' };
  expect(matchingInputs(editor, source)).toEqual(matchingInputs(f.editor, f.source));
  // The finder's artifact lists leave the shipped cache key byte-identical.
  const listed = {
    ...editor,
    categories: editor.categories.map((c) => ({
      ...c,
      artifacts: [{ hash: 1, name: 'Artifact', perks: [100] }],
    })),
  };
  expect(JSON.stringify(matchingInputs(listed, source))).toBe(
    JSON.stringify(matchingInputs(f.editor, f.source)),
  );
  const before = displayMatches(
    f.editor,
    f.source,
    {},
    emptyProgress(),
    undefined,
    f.scope,
    f.proposals,
    f.document,
  );
  const after = displayMatches(
    editor,
    source,
    {},
    emptyProgress(),
    undefined,
    f.scope,
    f.proposals,
    f.document,
  );
  expect([...after.matches.keys()]).toEqual([...before.matches.keys()]);
  expect(after.decisions.map((d) => [d.hash, d.confidence, d.action, d.ruleId])).toEqual(
    before.decisions.map((d) => [d.hash, d.confidence, d.action, d.ruleId]),
  );
  const local = displayMatches(
    editor,
    source,
    {},
    emptyProgress(),
    f.document,
    f.scope,
    f.proposals,
    f.document,
  );
  expect(local.matches.has(100)).toBe(false);
  const changed = structuredClone(editor);
  changed.items[100].name += ' changed';
  expect(matchingInputs(changed, source)).not.toEqual(matchingInputs(editor, source));
});
});

describe("evidenceDrift", () => {
it('ignores background and alignment but retains rendered run styles and cell structure', () => {
  const cell = { plain: 'ab', runs: [{ text: 'ab', bold: true as const }] };
  const display = {
    plain: 'ab',
    background: '#123456',
    runs: [
      { text: 'a', bold: true as const, textAlign: 'center' as const },
      { text: 'b', bold: true as const, textAlign: 'left' as const },
    ],
  };
  expect(sameCell(cell, display)).toBe(true);
  expect(sourceFingerprint(cell)).toBe(sourceFingerprint(display));
  expect(sameCell(cell, { plain: 'ab', runs: [{ text: 'ab' }] })).toBe(false);
  expect(sourceFingerprint([{ row: 1, cell }])).not.toBe(sourceFingerprint([{ row: 2, cell }]));
});


it('renews legacy positive evidence across unrelated sheet changes only after exact source replay', () => {
  const f = guidedFixture();
  const record = f.document.categories[f.categories[0].id];
  record.references = { 100: record.references![100] };
  // Legacy hashes use the exact pre-normalization representation.
  const ref = record.references[100];
  ref.sourceHash = rawFingerprint([
    ref.link!.gid,
    ref.link!.rowKey,
    ref.link!.section,
    ref.link!.cells,
    ref.link!.snapshot,
  ]);
  f.source.tabs[0].rows[1].cell = { plain: 'Unrelated edit', runs: [{ text: 'Unrelated edit' }] };
  f.source.tabs[0].rows[0].cell.background = '#123456';
  f.source.tabs[0].rows[0].cell.runs[0].textAlign = 'center';
  const fingerprint = sourceFingerprint(f.source.tabs);
  const entries = reviewQueue(f.editor, f.source, {}, emptyProgress(), fingerprint);
  const categories = reviewCategories(entries, f.editor, f.proposals, false);
  const result = rebaselineGuidance(
    f.document,
    categories,
    f.source,
    `new|${fingerprint}`,
    f.scope,
  );
  expect(result.renewed).toEqual([100]);
  f.source.tabs[0].rows[0].cell = { plain: 'Real change', runs: [{ text: 'Real change' }] };
  expect(
    rebaselineGuidance(f.document, categories, f.source, 'new', f.scope).changed.map((r) => r.hash),
  ).toEqual([100]);
  f.editor.items[100].name = 'Changed identity';
  const changed = reviewCategories(
    reviewQueue(f.editor, f.source, {}, emptyProgress(), fingerprint),
    f.editor,
    f.proposals,
    false,
  );
  expect(rebaselineGuidance(f.document, changed, f.source, 'new', f.scope).renewed).toEqual([]);
});


it('keeps positive, negative and skipped approvals when only the sheet presentation changes', () => {
  const f = guidedFixture();
  for (const row of f.source.tabs[0].rows) {
    row.cell.background = '#abcdef';
    row.cell.runs[0].textAlign = 'right';
  }
  const fingerprint = sourceFingerprint(f.source.tabs);
  const categories = reviewCategories(
    reviewQueue(f.editor, f.source, {}, emptyProgress(), fingerprint),
    f.editor,
    f.proposals,
    false,
  );
  const result = rebaselineGuidance(
    f.document,
    categories,
    f.source,
    `new|${fingerprint}`,
    f.scope,
  );
  expect(result.renewed).toHaveLength(5);
  expect(result.changed).toEqual([]);
});
});

describe("guidancePersistence", () => {
const categories = [
  {
    id: 'catalog:weapon-trait',
    name: 'Weapon traits',
    rule: 'categoryId = weapon-trait',
    count: 1,
    hashes: [10],
    active: true,
  },
];

function fixture() {
  let document: GuidanceDocument | null = null;
  let revision: string | null = null;
  let writes = 0;
  const cache = new Map<string, string>();
  const storage = {
    getItem: (key: string) => cache.get(key) ?? null,
    setItem: (key: string, value: string) => {
      cache.set(key, value);
    },
  };
  const request = vi.fn<typeof fetch>(async (_url, init) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      if (payload.revision !== revision) return new Response('changed', { status: 409 });
      document = payload.document;
      revision = String(++writes);
    }
    return Response.json({ document, revision });
  });
  const create = () =>
    new GuidancePersistence('scope', 'http://localhost/__review-guidance', storage, request);
  return { create, request, cache, storage, document: () => document, writes: () => writes };
}

afterEach(() => vi.useRealTimers());

it('does not rewrite unchanged production guidance on flush, route teardown, or remount', async () => {
  const data = fixture();
  const writes = vi.spyOn(data.storage, 'setItem');
  const create = () => new GuidancePersistence('scope', '', data.storage, data.request, false);
  const first = create();
  await first.start();
  first.synchronize(categories, 'baseline');
  writes.mockClear();
  const reads = vi.spyOn(data.storage, 'getItem');
  await first.flush();
  first.dispose();
  expect(writes).not.toHaveBeenCalled();
  expect(reads).not.toHaveBeenCalled();
  const second = create();
  await second.start();
  second.synchronize(categories, 'baseline');
  expect(writes).not.toHaveBeenCalled();
  second.comment(categories[0].id, 'Authored guidance remains immediately backed up');
  expect(writes).toHaveBeenCalledTimes(1);
  expect([...data.cache.values()][0]).toContain('Authored guidance remains immediately backed up');
  second.dispose();
  expect(writes).toHaveBeenCalledTimes(1);
});


it('does not persist a later derived scaffold when flushing an earlier authored snapshot', async () => {
  const data = fixture();
  const owner = new GuidancePersistence('scope', '', data.storage, data.request, false);
  await owner.start();
  owner.synchronize(categories, 'authored-baseline');
  owner.comment(categories[0].id, 'Actual owner comment');
  const original = new Map(data.cache);
  const writes = vi.spyOn(data.storage, 'setItem');
  owner.synchronize([{ ...categories[0], hashes: [10, 20], count: 2 }], 'derived-baseline');
  expect(owner.getSnapshot().document.baseline).toBe('derived-baseline');
  await owner.flush();
  owner.dispose();
  expect(data.cache).toEqual(original);
  expect(writes).not.toHaveBeenCalled();
});


it('keeps loaded membership frozen while applying current owner edits', async () => {
  const data = fixture();
  const writer = data.create();
  await writer.start();
  writer.synchronize(categories, 'baseline');
  writer.save();
  await writer.flush();
  const reader = data.create();
  await reader.start();
  const loaded = reader.getSnapshot().proposalInput;
  reader.synchronize([{ ...categories[0], count: 2, hashes: [10, 11] }], 'new-baseline');
  reader.comment(categories[0].id, 'New comment');
  expect(reader.getSnapshot().proposalInput?.categories[categories[0].id].comment).toBe(
    'New comment',
  );
  expect(reader.getSnapshot().proposalInput?.categories[categories[0].id].hashes).toEqual([10]);
  expect(loaded?.categories[categories[0].id].hashes).toEqual([10]);
  expect(loaded?.baseline).toBe('baseline');
  await reader.flush();
  await reader.reloadDisk();
  expect(reader.getSnapshot().proposalInput?.categories[categories[0].id].hashes).toEqual([10, 11]);
  reader.dispose();
  writer.dispose();
});

it('retains typed comments and references during conflicts without overwriting newer disk guidance', async () => {
  const data = fixture();
  const first = data.create();
  await first.start();
  first.synchronize(categories, 'baseline');
  first.save();
  await first.flush();
  const second = data.create();
  await second.start();
  first.comment(categories[0].id, 'Latest disk instruction');
  await first.flush();
  second.comment(categories[0].id, 'Local note');
  await second.flush();
  expect(second.getSnapshot().conflict).toBe(true);
  second.comment(categories[0].id, 'I can still type after conflict');
  const reference: GuidanceReference = {
    categoryId: categories[0].id,
    hash: 10,
    name: 'Example',
    evidence: 'evidence',
    baseline: 'baseline',
    timestamp: '2026-11-01T00:00:00Z',
    decision: 'no-equivalent',
    note: 'Local reference',
  };
  second.reference(categories[0].id, reference);
  await second.flush();
  expect(second.getSnapshot().document.categories[categories[0].id]).toMatchObject({
    comment: 'I can still type after conflict',
    references: { 10: reference },
  });
  expect(data.document()?.categories[categories[0].id].comment).toBe('Latest disk instruction');
  expect([...data.cache.values()][0]).toContain('Local reference');
  await second.reloadDisk();
  first.dispose();
  second.dispose();
});

it('autosaves reference notes and resolutions, preserves legacy comments and retains references through membership changes', async () => {
  vi.useFakeTimers();
  const data = fixture();
  const owner = data.create();
  await owner.start();
  owner.synchronize(categories, 'baseline');
  owner.comment(categories[0].id, 'Existing owner guidance');
  const reference: GuidanceReference = {
    categoryId: categories[0].id,
    hash: 10,
    name: 'Example',
    evidence: 'evidence',
    baseline: 'baseline',
    timestamp: '2026-11-01T00:00:00Z',
    decision: 'no-equivalent',
    note: 'No source',
  };
  owner.reference(categories[0].id, reference);
  await vi.advanceTimersByTimeAsync(401);
  expect(data.document()?.categories[categories[0].id]).toMatchObject({
    comment: 'Existing owner guidance',
    references: { 10: reference },
  });
  const phone = data.create();
  await phone.start();
  expect(phone.getSnapshot().document).toEqual(owner.getSnapshot().document);
  owner.synchronize([], 'new evidence');
  expect(owner.getSnapshot().document.categories[categories[0].id]).toMatchObject({
    active: false,
    references: { 10: reference },
    comment: 'Existing owner guidance',
  });
  await owner.flush();
  owner.dispose();
  phone.dispose();
});

it('pauses editing/retries during a delayed reload and preserves text and backup changed after it starts', async () => {
  const data = fixture();
  const owner = data.create();
  await owner.start();
  owner.synchronize(categories, 'baseline');
  owner.comment(categories[0].id, 'Previously saved');
  await owner.flush();
  const original = data.request.getMockImplementation()!;
  let release = () => {};
  data.request.mockImplementationOnce(async (url, init) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return original(url, init);
  });
  const reloading = owner.reloadDisk();
  expect(owner.getSnapshot().reloading).toBe(true);
  owner.comment(categories[0].id, 'New owner instruction typed while reloading');
  owner.synchronize([], 'changed membership while reloading');
  const reads = data.request.mock.calls.length;
  await owner.reloadDisk();
  await owner.flush();
  expect(data.request).toHaveBeenCalledTimes(reads);
  release();
  await reloading;
  expect(owner.getSnapshot()).toMatchObject({ reloading: false, diskSaved: false });
  expect(owner.getSnapshot().document.categories[categories[0].id]).toMatchObject({
    comment: 'New owner instruction typed while reloading',
    active: true,
  });
  expect(owner.getSnapshot().error).toContain('browser comments retained');
  expect(JSON.parse([...data.cache.values()][0])).toMatchObject({
    pending: true,
    document: {
      categories: {
        [categories[0].id]: {
          comment: 'New owner instruction typed while reloading',
        },
      },
    },
  });
  expect(data.document()?.categories[categories[0].id].comment).toBe('Previously saved');
  await owner.flush();
  expect(owner.getSnapshot().diskSaved).toBe(true);
  expect(data.document()?.categories[categories[0].id].comment).toBe(
    'New owner instruction typed while reloading',
  );
  owner.dispose();
});

it('does not start a reload over an outstanding save, then reloads its exact acknowledgement', async () => {
  const data = fixture();
  const owner = data.create();
  await owner.start();
  owner.synchronize(categories, 'baseline');
  owner.comment(categories[0].id, 'Saved after delay');
  const original = data.request.getMockImplementation()!;
  let release = () => {};
  data.request.mockImplementationOnce(async (url, init) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return original(url, init);
  });
  const saving = owner.flush();
  const calls = data.request.mock.calls.length;
  await owner.reloadDisk();
  expect(data.request).toHaveBeenCalledTimes(calls);
  expect(owner.getSnapshot()).toMatchObject({ saving: true, reloading: false });
  release();
  await saving;
  await owner.reloadDisk();
  expect(owner.getSnapshot()).toMatchObject({ saving: false, reloading: false, diskSaved: true });
  expect(owner.getSnapshot().document.categories[categories[0].id].comment).toBe(
    'Saved after delay',
  );
  owner.dispose();
});

it('reenables editing after a failed reload without discarding the pending backup', async () => {
  const data = fixture();
  const owner = data.create();
  await owner.start();
  owner.synchronize(categories, 'baseline');
  owner.comment(categories[0].id, 'Keep this unsaved text');
  data.request.mockRejectedValueOnce(new Error('offline'));
  await owner.reloadDisk();
  expect(owner.getSnapshot()).toMatchObject({ reloading: false, diskSaved: false });
  expect(owner.getSnapshot().error).toContain('browser comments retained');
  expect([...data.cache.values()][0]).toContain('Keep this unsaved text');
  await owner.flush();
  owner.dispose();
});

it('autosaves as the owner types, persists definitions and reloads comments without exporting', async () => {
  vi.useFakeTimers();
  const fixtureData = fixture();
  const owner = fixtureData.create();
  await Promise.all([owner.start(), owner.start()]);
  expect(fixtureData.request).toHaveBeenCalledTimes(1);
  owner.synchronize(categories, 'baseline');
  owner.comment(categories[0].id, 'Only link mechanics, not lore.');
  expect([...fixtureData.cache.values()][0]).toContain('Only link mechanics');
  expect(fixtureData.writes()).toBe(0);
  await vi.advanceTimersByTimeAsync(401);
  expect(fixtureData.document()?.categories[categories[0].id]).toEqual({
    ...categories[0],
    comment: 'Only link mechanics, not lore.',
  });
  expect(owner.getSnapshot().diskSaved).toBe(true);
  const phone = fixtureData.create();
  await phone.start();
  expect(phone.getSnapshot().document.categories[categories[0].id].comment).toBe(
    'Only link mechanics, not lore.',
  );
  owner.dispose();
  phone.dispose();
});

it('keeps comments attached to stable ids as counts change and retains inactive category guidance', async () => {
  const fixtureData = fixture();
  const owner = fixtureData.create();
  await owner.start();
  owner.synchronize(categories, 'baseline');
  owner.comment(categories[0].id, 'Preserve this instruction.');
  owner.synchronize([{ ...categories[0], count: 2, hashes: [10, 20] }], 'new baseline');
  expect(owner.getSnapshot().document.categories[categories[0].id]).toMatchObject({
    comment: 'Preserve this instruction.',
    count: 2,
    hashes: [10, 20],
  });
  owner.synchronize([], 'latest baseline');
  expect(owner.getSnapshot().document.categories[categories[0].id]).toMatchObject({
    active: false,
    comment: 'Preserve this instruction.',
  });
  await owner.flush();
  owner.dispose();
});

it('never overwrites concurrent phone/tab guidance; retains unsaved backup and allows explicit disk reload', async () => {
  const fixtureData = fixture();
  const first = fixtureData.create();
  await first.start();
  first.synchronize(categories, 'baseline');
  first.save();
  await first.flush();
  const second = fixtureData.create();
  await second.start();
  first.comment(categories[0].id, 'First tab guidance');
  await first.flush();
  second.comment(categories[0].id, 'Conflicting phone guidance');
  await second.flush();
  expect(second.getSnapshot()).toMatchObject({ conflict: true, diskSaved: false });
  expect(fixtureData.document()?.categories[categories[0].id].comment).toBe('First tab guidance');
  expect([...fixtureData.cache.values()][0]).toContain('Conflicting phone guidance');
  await second.reloadDisk();
  expect(second.getSnapshot()).toMatchObject({ conflict: false, diskSaved: true });
  expect(second.getSnapshot().document.categories[categories[0].id].comment).toBe(
    'First tab guidance',
  );
  first.dispose();
  second.dispose();
});

it('recovers pending browser comments after a disk outage and makes local-only failure explicit', async () => {
  const fixtureData = fixture();
  fixtureData.request.mockRejectedValueOnce(new Error('offline'));
  const owner = fixtureData.create();
  await owner.start();
  owner.synchronize(categories, 'baseline');
  owner.comment(categories[0].id, 'Recovered guidance');
  fixtureData.request.mockRejectedValueOnce(new Error('offline'));
  await owner.flush();
  expect(owner.getSnapshot().error).toContain('Not saved to disk');
  const resumed = fixtureData.create();
  await resumed.start();
  expect(resumed.getSnapshot().document.categories[categories[0].id].comment).toBe(
    'Recovered guidance',
  );
  resumed.save(); // Explicit retry; reopening alone does not replay approval writes.
  await resumed.flush();
  expect(fixtureData.document()?.categories[categories[0].id].comment).toBe('Recovered guidance');
  owner.dispose();
  resumed.dispose();
});

it('serializes saves without dropping text typed during an outstanding write', async () => {
  const fixtureData = fixture();
  const owner = fixtureData.create();
  await owner.start();
  owner.synchronize(categories, 'baseline');
  const original = fixtureData.request.getMockImplementation()!;
  let release = () => {};
  fixtureData.request.mockImplementationOnce(async (url, init) => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return original(url, init);
  });
  owner.comment(categories[0].id, 'First');
  const saving = owner.flush();
  owner.comment(categories[0].id, 'Latest typing');
  await owner.flush();
  release();
  await saving;
  expect(owner.getSnapshot().diskSaved).toBe(false);
  await owner.flush();
  expect(fixtureData.document()?.categories[categories[0].id].comment).toBe('Latest typing');
  owner.dispose();
});

it('reports corrupt backups and unavailable storage and refuses a different disk dataset', async () => {
  const fixtureData = fixture();
  const owner = new GuidancePersistence(
    'scope',
    '/guidance',
    {
      getItem: (key) => (key.includes(':pre-renewal:') ? null : 'broken json'),
      setItem: () => {
        throw new Error('quota');
      },
    },
    fixtureData.request,
  );
  await owner.start();
  expect(owner.getSnapshot().localError).toContain('could not be recovered');
  owner.synchronize(categories, 'baseline');
  owner.comment(categories[0].id, 'Explicit edit with unavailable browser storage');
  expect(owner.getSnapshot().localError).toContain('quota');
  await owner.flush();
  expect(owner.getSnapshot().diskSaved).toBe(true);
  expect(owner.getSnapshot().localError).toContain('quota');
  const other = new GuidancePersistence(
    'other',
    '/guidance',
    fixtureData.storage,
    fixtureData.request,
  );
  await other.start();
  expect(other.getSnapshot().error).toContain('another dataset');
  owner.dispose();
  other.dispose();
});

it('does not replay a pending browser backup over newer disk guidance after reopening', async () => {
  const data = fixture();
  const first = data.create();
  await first.start();
  first.synchronize(categories, 'baseline');
  first.save();
  await first.flush();
  const stale = data.create();
  await stale.start();
  first.comment(categories[0].id, 'New disk guidance');
  await first.flush();
  stale.comment(categories[0].id, 'Unsaved stale backup');
  const reopened = data.create();
  await reopened.start();
  expect(reopened.getSnapshot()).toMatchObject({ conflict: true, diskSaved: false });
  expect(reopened.getSnapshot().document.categories[categories[0].id].comment).toBe(
    'Unsaved stale backup',
  );
  await reopened.flush();
  expect(data.document()?.categories[categories[0].id].comment).toBe('New disk guidance');
  await stale.reloadDisk();
  first.dispose();
  stale.dispose();
  reopened.dispose();
});

it('never reports disk success for an acknowledgement of different guidance', async () => {
  const data = fixture();
  const owner = data.create();
  await owner.start();
  owner.synchronize(categories, 'baseline');
  owner.save();
  data.request.mockResolvedValueOnce(
    Response.json({
      revision: 'bad-ack',
      document: { version: 1, scope: 'scope', baseline: 'wrong data', categories: {} },
    }),
  );
  await owner.flush();
  expect(owner.getSnapshot()).toMatchObject({ diskSaved: false });
  expect(owner.getSnapshot().error).toContain('invalid acknowledgement');
  await owner.flush();
  owner.dispose();
});


it('imports validated same-scope backups, freezes planning membership and rejects scope/conflict', async () => {
  const data = fixture();
  const writer = data.create();
  await writer.start();
  writer.synchronize(categories, 'old');
  const imported = structuredClone(writer.getSnapshot().document);
  imported.baseline = 'renewed';
  const revision = writer.getSnapshot().planningRevision;
  writer.importBackup(imported);
  expect(writer.getSnapshot().proposalInput).toEqual(imported);
  expect(writer.getSnapshot().planningRevision).toBeGreaterThan(revision);
  expect(() => writer.importBackup({ ...imported, scope: 'other' })).toThrow(/dataset/);
  expect(() => writer.importBackup({ version: 999 })).toThrow();
  writer.synchronize([{ ...categories[0], count: 2, hashes: [10, 11] }], 'current');
  expect(writer.getSnapshot().proposalInput?.categories[categories[0].id].hashes).toEqual([10]);
  await writer.flush();
  writer.dispose();
});


it('keeps hosted guidance in the browser across reloads without any dev endpoint access', async () => {
  const f = fixture();
  const hosted = () =>
    new GuidancePersistence('scope', '/__review-guidance', f.storage, f.request, false);
  const first = hosted();
  await first.start();
  first.synchronize(categories, 'baseline');
  first.comment(categories[0].id, 'Keep this hosted note');
  first.reference(categories[0].id, {
    categoryId: categories[0].id,
    hash: 10,
    name: 'Example',
    evidence: 'evidence',
    baseline: 'baseline',
    timestamp: '2026-11-01T00:00:00Z',
    decision: 'skipped',
    note: 'Revisit later',
  });
  await first.flush();
  expect(first.getSnapshot()).toMatchObject({
    browserSaved: true,
    diskAvailable: false,
    diskSaved: false,
    error: null,
  });
  first.dispose();
  const second = hosted();
  await second.start();
  expect(second.getSnapshot().document.categories[categories[0].id].comment).toBe(
    'Keep this hosted note',
  );
  expect(second.getSnapshot().document.categories[categories[0].id].references?.[10].decision).toBe(
    'skipped',
  );
  await second.reloadDisk();
  second.dispose();
  expect(f.request).not.toHaveBeenCalled();
});

it('does not claim hosted browser persistence after storage fails', async () => {
  const request = vi.fn<typeof fetch>();
  const persistence = new GuidancePersistence(
    'scope',
    '/__review-guidance',
    {
      getItem: () => null,
      setItem: () => {
        throw new Error('<html>quota</html>' + 'x'.repeat(1000));
      },
    },
    request,
    false,
  );
  await persistence.start();
  expect(persistence.getSnapshot().browserSaved).toBe(false);
  expect(persistence.getSnapshot().localError).toBeNull();
  persistence.synchronize(categories, 'baseline');
  persistence.comment(categories[0].id, 'Actual authored edit');
  expect(persistence.getSnapshot().localError).toContain('Browser backup failed');
  expect(persistence.getSnapshot().localError).not.toContain('<html>');
  expect(persistence.getSnapshot().localError!.length).toBeLessThan(350);
  persistence.dispose();
  expect(request).not.toHaveBeenCalled();
});
});
