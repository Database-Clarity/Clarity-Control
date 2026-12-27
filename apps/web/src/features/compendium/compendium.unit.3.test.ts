import fixture from './fixtures/owner-reviewed.json';
import records from './owner-reviewed.json';
import hints from './research-hints.json';
import capturedWindow from './fixtures/research-window.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { combineCompendiumMatches, type CompendiumData, compendiumDataSchema, type CompendiumSheet, normaliseCompendiumName, normaliseRuns, parseCompendiumSheet, sameCell, snapshotCompendium, type Tooltip } from '@clarity/core';
import { guidedFixture } from '../../../test/guided-fixture';
import { reviewedOwnerDecision, tentativeOwnerDecision } from './ownerReviewed';
import { advanceHash, proposalFor, recordDecision, restoreLink, type ReviewProposal, shortcutAction } from './rapidReview';
import { type GuidedDecision, guidedDecisions } from './guidedDecisions';
import { emptyProgress, localDecision, readProgress, reviewStorageKey, sourceFingerprint } from './reviewProgress';
import { applyReviewProgress, entryEvidence, matchingEntries, mayDraftLink, reviewEvidence, reviewQueue } from './reviewQueue';
import type { EditorData } from '../../stores/data';
import { backgroundDecodePaused, createPaneDecodeGuard } from './paneDecodeActivity';
import { paneMatch } from './paneMatch';
import { pickerBands } from './pickerBands';
import { decodePrecomputed, encodePrecomputed, encodePrecomputedSteps } from './precomputedCodec';
import { readFileSync } from 'node:fs';
import { categoryId, reviewCategories, type ReviewEntry } from './reviewCategories';
import type { SharedKind } from './sharedDecisions';
import { buildQueue } from './queueView';
import { deriveQueueRow, deriveQueueRows, parseShow, queueCounts, type QueueKind, showMatches } from './queueRows';
import { createDraftStore } from '../../stores/drafts';
import { rebaselineGuidance } from './rebaselineGuidance';
import { currentReferenceLink, referenceCurrent, sampleReference } from './sampleReferences';
import { researchSuggestions } from './researchSuggestions';
import { categorySuggestions, suggestionAnchor } from './suggestions';
import { importContext } from './importContext';
import { confirmCompendiumSelection } from './selection';
import { loadManifestFacts } from './manifestFacts';
import { classifyScope, inScopeCategory, scopeConfig } from './reviewScope';
import { classifyItem } from './itemClassification';
import { displayMatches } from './displayMatches';
import { preparedEvidence, preparedQueueRows, reviewedEntries } from './reviewViewCache';
import { compactDisplay } from './compactMatches';
import type { Drafts } from '../../services/draftStorage';
import { contrastRatio, readableOn, sheetSurfaceColors, sheetTextColors } from './sheetSurface';

describe("ownerReviewed", () => {
it('confirms every reviewed aspect/grenade cell and every multipart/armour destination with the real core', () => {
  const f = guidedFixture();
  f.source = compendiumDataSchema.parse(fixture.source);
  f.editor.items = fixture.items as unknown as EditorData['items'];
  f.editor.bundle.tooltips = fixture.tooltips as unknown as EditorData['bundle']['tooltips'];
  for (const rule of Object.values(records.verified)) {
    const item = f.editor.items[rule.hash];
    const entry = {
      ...f.categories[0].entries[2],
      hash: rule.hash,
      name: rule.name,
      category: item.categoryId,
      sampleEvidence: rule.entryEvidence,
      base: f.editor.bundle.tooltips[rule.hash] ?? { hash: rule.hash, text: {}, associated: [] },
    };
    const proposal = proposalFor(entry.base, f.editor, f.source);
    const decision = reviewedOwnerDecision(entry, proposal, f.source);
    expect(decision, rule.name).toMatchObject({ action: 'link', confidence: 'high' });
    expect(decision!.link!.snapshotAt).toBe(f.source.fetchedAt);
    if (rule.mode === 'multi')
      expect(decision!.link!.parts, rule.name).toHaveLength(rule.rows.length);
    if (rule.mode === 'armor') {
      expect(decision!.link!.parts).toBeUndefined();
      const tab = f.source.tabs.find((t) => t.gid === rule.gid)!;
      const rows = tab.rows.filter((r) => r.name === rule.name);
      expect(rows).toHaveLength(2);
      expect(sameCell(decision!.link!.snapshot, rows[0].cell)).toBe(true);
      expect(decision!.link!.snapshot.plain).not.toMatch(
        /Wraithmetal Mail|Speedloader Slacks|Tight Fit/,
      );
      // Identical text in a DIFFERENT physical cell is not a duplicate card.
      const moved = { ...rows[1], rowIndex: 999, anchor: { row: 999, col: rows[1].anchor!.col } };
      expect(
        combineCompendiumMatches([
          { tab, row: rows[0] },
          { tab, row: moved },
        ])?.parts,
      ).toHaveLength(2);
    }
    const tab = f.source.tabs.find((t) => t.gid === rule.gid)!;
    const row = tab.rows.find(
      (r) => r.anchor?.row === rule.rows[0].anchor.row && r.anchor?.col === rule.rows[0].anchor.col,
    )!;
    const original = structuredClone(row.cell);
    row.cell = {
      plain: 'Wrong neighboring mechanics',
      runs: [{ text: 'Wrong neighboring mechanics' }],
    };
    expect(reviewedOwnerDecision(entry, proposal, f.source)).toMatchObject({ action: 'owner' });
    row.cell = original;
  }
});

it('uses existing fingerprints to reopen every tentative no-equivalent after sheet or item changes', () => {
  const f = guidedFixture();
  expect(records.noEquivalent).toHaveLength(29);
  for (const record of records.noEquivalent) {
    const entry = {
      ...f.categories[0].entries[2],
      hash: record.hash,
      name: record.name,
      category: record.categoryId.slice('catalog:'.length),
      sampleEvidence: record.entryEvidence,
    };
    expect(tentativeOwnerDecision(entry, records.sourceFingerprint), record.name).toBe(true);
    const changed = structuredClone(f.source);
    changed.tabs[0].rows.push({
      ...changed.tabs[0].rows[0],
      name: record.name,
      nameNorm: record.name.toLowerCase(),
    });
    expect(tentativeOwnerDecision(entry, sourceFingerprint(changed.tabs)), record.name).toBe(false);
    expect(
      tentativeOwnerDecision(
        { ...entry, sampleEvidence: 'changed English/catalog evidence' },
        records.sourceFingerprint,
      ),
    ).toBe(false);
  }
});

it('continues to show blank authored-English tooltips and refuses changed multipart identity sets', () => {
  const f = guidedFixture(),
    hash = 1294026524;
  f.editor.items = fixture.items as unknown as EditorData['items'];
  f.editor.bundle.tooltips = {};
  f.source = compendiumDataSchema.parse(fixture.source);
  const queue = reviewQueue(
    f.editor,
    f.source,
    {},
    emptyProgress(),
    sourceFingerprint(f.source.tabs),
  );
  expect(queue.some((e) => e.hash === hash && !e.base.text.en?.text)).toBe(true);
  const rule = records.verified[hash];
  const category = f.categories[0],
    record = f.document.categories[category.id];
  category.id = record.id = 'catalog:weapon-frame';
  record.hashes = [hash];
  record.references = {};
  category.entries = [
    {
      ...category.entries[2],
      hash,
      name: 'Adaptive Frame',
      category: 'weapon-frame',
      sampleEvidence: rule.entryEvidence,
      base: { hash, text: {}, associated: [] },
    },
  ];
  const entry = category.entries[0];
  const proposals = new Map([[hash, proposalFor(entry.base, f.editor, f.source)]]);
  const decide = () =>
    guidedDecisions(f.document, [category], proposals, f.source, f.baseline, f.scope)[0].entries[0];
  expect(decide().link?.parts).toHaveLength(2);
  const tab = f.source.tabs.find((t) => t.gid === rule.gid)!;
  tab.rows.push({ ...tab.rows.find((r) => r.name === 'Adaptive Frame')!, rowIndex: 999 });
  expect(decide()).toMatchObject({ action: 'owner', confidence: 'unresolved' });
});

it('does not parse two exotic armour records from the item name repeated over one merged description', () => {
  const html =
    '<table><tr><th>1</th><td>Name</td><td></td><td>Description</td></tr>' +
    '<tr><th>2</th><td>Swarmers</td><td></td><td rowspan="3">Spawns 2 Threadlings on Tangle destruction.</td></tr>' +
    '<tr><th>3</th><td></td><td></td></tr><tr><th>4</th><td>Swarmers</td><td></td></tr></table>';
  const sheet = parseCompendiumSheet(html, '1500097863', 'Exotic Armors');
  expect(sheet.rows.filter((r) => r.name === 'Swarmers')).toHaveLength(1);
});


it('does not reuse one matching body as proof for several identical-named charged rows', () => {
  const f = guidedFixture();
  f.source = compendiumDataSchema.parse(fixture.source);
  f.editor.items = fixture.items as unknown as EditorData['items'];
  f.editor.bundle.tooltips = fixture.tooltips as unknown as EditorData['bundle']['tooltips'];
  const hash = 2321824285,
    rule = records.verified[hash];
  const tab = f.source.tabs.find((t) => t.gid === rule.gid)!;
  const charged = tab.rows.filter((r) => r.name.includes('(Charged)'));
  expect(charged).toHaveLength(3);
  const entry = {
    ...f.categories[0].entries[2],
    hash,
    name: rule.name,
    category: 'subclass-aspect',
    sampleEvidence: rule.entryEvidence,
    base: f.editor.bundle.tooltips[hash],
  };
  const proposal = proposalFor(entry.base, f.editor, f.source);
  charged[1].cell = structuredClone(charged[0].cell);
  expect(reviewedOwnerDecision(entry, proposal, f.source)?.action).toBe('owner');
});
});


describe("paneDecodeActivity", () => {
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});


it('resumes only after the newest pane commits, rejecting a superseded frame', () => {
  vi.useFakeTimers();
  const frames = new Map<number, FrameRequestCallback>();
  let serial = 0;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++serial, callback);
    return serial;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  const guard = createPaneDecodeGuard();
  try {
    guard.begin(1);
    guard.committed(1);
    const stale = frames.get(1)!;
    guard.begin(2);
    guard.committed(1);
    expect(frames.size).toBe(0);
    guard.committed(2);
    stale(0);
    vi.runAllTimers();
    expect(backgroundDecodePaused()).toBe(true);
    frames.get(2)!(16);
    expect(backgroundDecodePaused()).toBe(true);
    vi.runAllTimers();
    expect(backgroundDecodePaused()).toBe(false);
    // Query/language changes and alias redirects can keep the same entry.
    guard.begin(2);
    expect(backgroundDecodePaused()).toBe(false);
  } finally {
    guard.dispose();
  }
});


it('releases an unmounted pane without releasing another pane', () => {
  const first = createPaneDecodeGuard(),
    second = createPaneDecodeGuard();
  first.begin(1);
  second.begin(2);
  first.dispose();
  first.dispose();
  expect(backgroundDecodePaused()).toBe(true);
  second.dispose();
  expect(backgroundDecodePaused()).toBe(false);
});
});


describe("paneMatch", () => {
describe('pane matcher evidence gates', () => {
  function fixture() {
    const f = guidedFixture();
    const base = f.categories[0].entries.find((entry) => entry.hash === 100)!.base;
    return { ...f, base };
  }
  it('shows current owner-approved HIGH results and never mutates editor data', () => {
    const f = fixture();
    const before = JSON.stringify(f.editor);
    expect(
      paneMatch(f.base, f.editor, f.source, {}, emptyProgress(), f.document, f.scope)?.row.name,
    ).toBe('Sample 100');
    expect(JSON.stringify(f.editor)).toBe(before);
  });
  it('withholds stale baseline, changed evidence, and excluded or unresolved outcomes', () => {
    const f = fixture();
    expect(
      paneMatch(
        f.base,
        f.editor,
        f.source,
        {},
        emptyProgress(),
        { ...f.document, baseline: 'stale' },
        f.scope,
      ),
    ).toBeUndefined();
    f.document.categories[f.categories[0].id].references![100].evidence = 'changed';
    expect(
      paneMatch(f.base, f.editor, f.source, {}, emptyProgress(), f.document, f.scope),
    ).toBeUndefined();
    for (const hash of [103, 104, 105]) {
      const base = f.categories[0].entries.find((entry) => entry.hash === hash)!.base;
      expect(
        paneMatch(base, f.editor, f.source, {}, emptyProgress(), f.document, f.scope),
      ).toBeUndefined();
    }
  });
  it('keeps existing links ahead of matching, including explicit unlink drafts', () => {
    const f = fixture();
    const link = f.proposals.get(100)!.link!;
    const saved = { ...f.base, compendium: link };
    expect(
      paneMatch(saved, f.editor, f.source, {}, emptyProgress(), f.document, f.scope),
    ).toBeUndefined();
    expect(
      paneMatch(
        f.base,
        f.editor,
        f.source,
        { 100: { base: f.base, next: saved } },
        emptyProgress(),
        f.document,
        f.scope,
      ),
    ).toBeUndefined();
    expect(
      paneMatch(
        saved,
        f.editor,
        f.source,
        { 100: { base: saved, next: f.base } },
        emptyProgress(),
        f.document,
        f.scope,
      ),
    ).toBeUndefined();
  });
});
});


describe("pickerBands", () => {
const sheet = (spans: { row: number; rowSpan: number }[]): CompendiumSheet => ({
  gid: '1',
  name: 'spans',
  rows: [],
  grid: spans.map((span) => ({
    ...span,
    col: 0,
    cell: { plain: 'content', runs: [{ text: 'content' }] },
  })),
});

describe('independent picker row bands', () => {
  it('closes intersecting spans transitively before choosing the next boundary', () => {
    expect(
      pickerBands(
        sheet([
          { row: 2, rowSpan: 5 },
          { row: 6, rowSpan: 7 },
        ]),
        1,
        20,
      ),
    ).toEqual([
      { first: 1, last: 1 },
      { first: 2, last: 12 },
      ...Array.from({ length: 8 }, (_, index) => ({ first: 13 + index, last: 13 + index })),
    ]);
  });
  it('keeps a non-separator 19-row span in one band, including a clipped window start', () => {
    expect(pickerBands(sheet([{ row: 2, rowSpan: 19 }]), 5, 21)).toEqual([
      { first: 5, last: 20 },
      { first: 21, last: 21 },
    ]);
    expect(pickerBands(sheet([{ row: 2, rowSpan: 19 }]), 1, 10)).toEqual([
      { first: 1, last: 1 },
      { first: 2, last: 10 },
    ]);
  });
});
});


describe("precomputedCodec", () => {
it('round-trips rich data and interns repeated snapshots without losing array/primitive identity', () => {
  const cell = {
    plain: 'One\nTwo',
    runs: [{ text: 'One\nTwo', bold: true }],
    background: '#123456',
  };
  const input = { a: cell, b: structuredClone(cell), values: [0, 1, null, false, '', [0, 1]] };
  const encoded = encodePrecomputed(input);
  const output = decodePrecomputed(encoded.nodes, encoded.root) as typeof input;
  expect(output).toEqual(input);
  expect(output.a).toBe(output.b);
});


it('produces the identical value table when background encoding yields', () => {
  const shared = { plain: 'Styled', runs: [{ text: 'Styled', bold: true }] };
  const value = {
    matches: new Map([
      [100, shared],
      [101, structuredClone(shared)],
    ]),
    entries: Array.from({ length: 300 }, (_, hash) => ({ hash, shared })),
    optional: undefined,
    data: JSON.parse('{"__proto__":{"safe":true}}'),
  };
  const steps = encodePrecomputedSteps(value);
  let next = steps.next();
  while (!next.done) next = steps.next();
  expect(next.value).toEqual(encodePrecomputed(value));
});
});


describe("queueRows", () => {
const entry = (hash: number, patch: Partial<ReviewEntry> = {}) =>
  ({
    hash,
    name: `Entry ${hash}`,
    category: 'weapon-perk',
    status: 'open',
    reason: 'Unlinked',
    stale: false,
    ...patch,
  }) as ReviewEntry;

const decision = (
  action: GuidedDecision['action'],
  confidence: GuidedDecision['confidence'],
  link?: object,
) => ({ action, confidence, link }) as Pick<GuidedDecision, 'action' | 'confidence' | 'link'>;

const link = { gid: '1' } as GuidedDecision['link'];

const proposal = (withLink: boolean, candidates = 0) =>
  ({
    link: withLink ? link : undefined,
    candidates: Array.from({ length: candidates }, () => ({})),
  }) as unknown as ReviewProposal;


function kindOf(
  e: ReviewEntry,
  d?: ReturnType<typeof decision>,
  p?: ReviewProposal,
  restored: number[] = [],
  shared?: SharedKind,
  approvedChanged = false,
  retained = false,
): QueueKind | undefined {
  return deriveQueueRow(e, {
    decisions: new Map(d ? [[e.hash, d]] : []),
    proposals: new Map(p ? [[e.hash, p]] : []),
    restored: new Set(restored),
    shared: new Map(shared ? [[e.hash, { kind: shared }]] : []),
    approvedChanged: () => approvedChanged,
    hasRetainedApproval: () => retained,
  })?.kind;
}


describe('queue row kinds', () => {
  it('derives one kind per state, local state first', () => {
    expect(kindOf(entry(1, { status: 'drafted' }), decision('link', 'medium', link))).toBe(
      'drafted',
    );
    expect(kindOf(entry(1, { status: 'skipped' }), decision('owner', 'unresolved'))).toBe(
      'skipped',
    );
    expect(kindOf(entry(1, { status: 'no-equivalent' }))).toBe('not-needed');
    expect(kindOf(entry(1, { status: 'saved' }))).toBeUndefined();
    expect(kindOf(entry(1), decision('out-of-scope', 'out-of-scope'))).toBe('not-needed');
    expect(kindOf(entry(1), decision('no-equivalent', 'high'))).toBe('not-needed');
    expect(kindOf(entry(1), decision('link', 'medium', link), proposal(false))).toBe('proposal');
    expect(kindOf(entry(1), decision('owner', 'unresolved'), proposal(true))).toBe('proposal');
    expect(kindOf(entry(1), decision('owner', 'unresolved'), proposal(false, 2))).toBe(
      'candidates',
    );
    expect(kindOf(entry(1), decision('owner', 'unresolved'), proposal(false))).toBe('none');
    expect(kindOf(entry(1), decision('link', 'high', link), proposal(true))).toBe('matched');
    expect(kindOf(entry(1), decision('link', 'out-of-scope', link))).toBe('matched');
    // Undecided stays a human decision even when the live resolver has a link.
    expect(kindOf(entry(1), undefined, proposal(true))).toBe('none');
  });

  it('calls an entry changed only when a link it has or the owner approved lost its source', () => {
    const owner = decision('owner', 'unresolved');
    const repair = entry(1, { reason: 'Needs repair' });
    expect(kindOf(repair, decision('preserve', 'unresolved'))).toBe('changed');
    expect(kindOf(entry(1, { status: 'drafted', reason: 'Changed' }))).toBe('drafted');
    expect(kindOf(entry(1, { status: 'drafted', reason: 'Linked' }))).toBe('drafted');
    expect(kindOf(entry(1), owner, undefined, [], undefined, true)).toBe('changed');
    // An old decision about an entry that never had a link is no change of its source.
    expect(kindOf(entry(1, { stale: true }), owner)).toBe('none');
    // The matcher still proves the approval's source.
    expect(kindOf(entry(1), decision('link', 'high', link), undefined, [], undefined, true)).toBe(
      'matched',
    );
    expect(kindOf({ ...repair, status: 'skipped' })).toBe('skipped');
  });

  it('routes a retained approval out of match review and preserves repair and decline decisions', () => {
    const owner = decision('owner', 'unresolved');
    const classify = (patch: Partial<ReviewEntry> = {}, shared?: SharedKind) =>
      kindOf(entry(1, patch), owner, undefined, [], shared, true, true);
    expect(classify()).toBeUndefined();
    expect(classify({ reason: 'Needs repair' })).toBe('changed');
    expect(classify({ status: 'skipped' })).toBe('skipped');
    expect(classify({ status: 'no-equivalent' })).toBe('not-needed');
    expect(classify({}, 'not-needed')).toBe('not-needed');
    expect(classify({}, 'no-match')).toBe('no-match');
    expect(classify({ stale: true })).toBe('changed');
  });

  it('ends a skip at a confident match, and only marks an earlier Not needed choice', () => {
    const confident = decision('link', 'high', link);
    const skipped = entry(1, { status: 'skipped' });
    expect(kindOf(skipped, confident)).toBe('matched');
    expect(kindOf(skipped, decision('link', 'medium', link))).toBe('skipped');
    const row = (d: typeof confident) =>
      deriveQueueRow(entry(1, { status: 'no-equivalent' }), {
        decisions: new Map([[1, d]]),
        proposals: new Map(),
        restored: new Set(),
        shared: new Map(),
        approvedChanged: () => false,
      });
    expect(row(confident)).toMatchObject({ kind: 'not-needed', excluded: 'local', matches: true });
    expect(row(decision('owner', 'unresolved'))).not.toHaveProperty('matches');
  });

  it('hides a maintainer decision for everyone, until a link or a confident match ends No match', () => {
    const open = decision('owner', 'unresolved');
    expect(kindOf(entry(1), open, proposal(true), [], 'not-needed')).toBe('not-needed');
    expect(kindOf(entry(1), open, proposal(true), [], 'no-match')).toBe('no-match');
    expect(kindOf(entry(1), undefined, undefined, [], 'no-match')).toBe('no-match');
    expect(kindOf(entry(1, { status: 'skipped' }), open, undefined, [], 'no-match')).toBe(
      'no-match',
    );
    const confident = decision('link', 'high', link);
    expect(kindOf(entry(1), confident, proposal(true), [], 'no-match')).toBe('matched');
    expect(kindOf(entry(1), confident, proposal(true), [], 'not-needed')).toBe('not-needed');
    expect(kindOf(entry(1, { reason: 'Needs repair' }), undefined, undefined, [], 'no-match')).toBe(
      'changed',
    );
    expect(kindOf(entry(1, { status: 'drafted' }), open, undefined, [], 'not-needed')).toBe(
      'drafted',
    );
  });

  it('re-including an excluded entry reopens it from its resolver state', () => {
    const rule = decision('out-of-scope', 'out-of-scope');
    expect(kindOf(entry(7), rule, proposal(false), [7])).toBe('none');
    expect(kindOf(entry(7), rule, proposal(true), [7])).toBe('proposal');
    expect(kindOf(entry(8), rule, proposal(true), [7])).toBe('not-needed');
  });

  it('marks why a not-needed row is excluded', () => {
    const rows = deriveQueueRows({
      entries: [entry(1, { status: 'no-equivalent' }), entry(2), entry(3)],
      decisions: new Map([[2, decision('out-of-scope', 'out-of-scope')]]),
      proposals: new Map(),
      restored: new Set(),
      shared: new Map([[3, { kind: 'not-needed' }]]),
      approvedChanged: () => false,
    });
    expect(rows.map((row) => row.excluded)).toEqual(['local', 'rule', 'shared']);
  });

  it('counts open, matched, no match, not needed, and decided separately', () => {
    const rows = [
      'proposal',
      'none',
      'changed',
      'drafted',
      'skipped',
      'matched',
      'no-match',
      'not-needed',
    ].map((kind, hash) => ({ hash, name: '', category: '', kind }) as never);
    expect(queueCounts(rows)).toEqual({
      open: 3,
      matched: 1,
      noMatch: 1,
      notNeeded: 1,
      decided: 2,
    });
  });
});


describe('show filter', () => {
  it('defaults unknown values to open and filters by kind', () => {
    expect(parseShow(null)).toBe('open');
    expect(parseShow('bogus')).toBe('open');
    expect(parseShow('all')).toBe('all');
    expect(showMatches('open', 'proposal')).toBe(true);
    expect(showMatches('open', 'drafted')).toBe(false);
    expect(showMatches('open', 'matched')).toBe(false);
    expect(showMatches('none', 'candidates')).toBe(true);
    expect(showMatches('decided', 'skipped')).toBe(true);
    expect(showMatches('matched', 'matched')).toBe(true);
  });

  it('opens a set-aside group asked for on its own, and folds it beside the open work', () => {
    const rows = [
      { hash: 1, name: 'Open', category: 'a', kind: 'none' as const },
      { hash: 2, name: 'Later', category: 'a', kind: 'no-match' as const },
      { hash: 3, name: 'Never', category: 'a', kind: 'not-needed' as const },
    ];
    const model = (show: string, toggled: string[] = []) =>
      buildQueue({
        rows,
        filters: { show: parseShow(show), query: '', group: '' },
        categories: new Map(),
        toggled: new Set(toggled),
      });
    expect(model('open').steps.map((row) => row.hash)).toEqual([1]);
    expect(model('open', ['no-match']).steps.map((row) => row.hash)).toEqual([1, 2]);
    expect(model('no-match').steps.map((row) => row.hash)).toEqual([2]);
    expect(model('no-match', ['no-match']).steps.map((row) => row.hash)).toEqual([2]);
    expect(model('no-match', ['only:no-match']).steps).toEqual([]);
    expect(model('not-needed').items.map((item) => item.key)).toEqual(['group:not-needed', 3]);
  });
});


describe('shipped precomputed census (154 to review, 271 not needed, the rest saved; 2026-12-26 refresh)', () => {
  it('reproduces the design counts', () => {
    const file = new URL('./precomputed.v1.json', import.meta.url);
    const { nodes, root } = JSON.parse(readFileSync(file, 'utf8')) as {
      nodes: unknown[];
      root: number;
    };
    const value = decodePrecomputed(nodes, root) as {
      display: {
        decisions: (GuidedDecision & { hash: number })[];
        evidence: Parameters<typeof applyReviewProgress>[0];
        scopeHashes: number[];
      };
      proposals: [number, ReviewProposal][];
    };
    const entries = applyReviewProgress(value.display.evidence, emptyProgress());
    const rows = deriveQueueRows({
      entries,
      decisions: new Map(value.display.decisions.map((d) => [d.hash, d])),
      proposals: new Map(value.proposals),
      restored: new Set(),
      shared: new Map(),
      approvedChanged: () => false,
    });
    expect(rows).toHaveLength(425);
    const counts = queueCounts(rows);
    expect(counts).toMatchObject({ open: 154, matched: 0, notNeeded: 271, decided: 0 });
    const byKind = Object.fromEntries(
      [...new Set(rows.map((row) => row.kind))].map((kind) => [
        kind,
        rows.filter((row) => row.kind === kind).length,
      ]),
    );
    expect(byKind).toMatchObject({ proposal: 4, candidates: 13, none: 137 });
  });
});
});


describe("rapidReview", () => {
const source: CompendiumData = {
  fetchedAt: '2026-10-31T00:00:00Z',
  tabs: [
    {
      gid: '1662574278',
      name: 'Weapon Perks',
      rows: [
        {
          rowIndex: 10,
          name: 'Test',
          nameNorm: 'test',
          section: 'Intrinsic Traits',
          cell: { plain: 'Description', runs: [{ text: 'Description', bold: true }] },
        },
      ],
    },
  ],
};

const base: Tooltip = { hash: 100, text: {}, associated: [{ hash: 200, kind: 'related' as const }] };

const editor: EditorData = {
  categories: [],
  aliases: {},
  items: {
    100: { hash: 100, name: 'Test', categoryId: 'weapon-frame', icon: '', inGameDescription: '' },
  },
  bundle: {
    sourceCommit: 'a',
    generatedAt: source.fetchedAt,
    permissions: { users: {} },
    pushed: {},
    tooltips: { 100: base },
  },
};


describe('rapid review decisions', () => {
  it('advances within the filtered order, handles the last item and empty queue', () => {
    expect(advanceHash([3, 7, 9], 0)).toBe(7);
    expect(advanceHash([3, 7, 9], 2)).toBe(7);
    expect(advanceHash([3], 0)).toBeUndefined();
    expect(advanceHash([], -1)).toBeUndefined();
  });
  it('records local decisions and reopens changed evidence without affecting other decisions', () => {
    const before = recordDecision(emptyProgress(), 2, 'old', 'skipped', 100);
    const next = recordDecision(before, 100, 'evidence', 'no-equivalent', 101);
    expect(next.selected).toBe(101);
    expect(next.decisions[2]).toEqual(before.decisions[2]);
    expect(localDecision(next, 100, 'evidence')).toBe('no-equivalent');
    expect(localDecision(next, 100, 'new')).toBe('open');
    expect(before.decisions[100]).toBeUndefined();
  });
  it('proposes round-trippable resolver links, never fuzzy candidate links', () => {
    expect(proposalFor(base, editor, source).link?.snapshot.plain).toBe('Description');
    const unknown = { ...editor, items: { 100: { ...editor.items[100], name: 'Unrelated' } } };
    expect(
      proposalFor(
        {
          ...base,
          text: { en: { text: 'Description', updatedAt: source.fetchedAt, updatedBy: 'test' } },
        },
        unknown,
        source,
      ).link,
    ).toBeUndefined();
  });
  it('uses reviewed name rules rather than arbitrary research hints', () => {
    expect(proposalFor(base, editor, { ...source, tabs: [] }).link).toBeUndefined();
  });
  it('undoes accepted links through normal drafts while preserving text and associations', async () => {
    const store = createDraftStore({ read: async () => ({}), write: async () => {} });
    await store.getState().hydrate();
    const link = proposalFor(base, editor, source).link!;
    store.getState().updateDraft(base, (next) => ({ ...next, compendium: link }));
    store.getState().edit(base, 'en', 'Later text edit', 'alice');
    store.getState().updateDraft(base, (next) => ({ ...next, associated: [{ hash: 200, kind: 'related' as const }, { hash: 201, kind: 'related' as const }] }));
    store.getState().updateDraft(base, (next) => restoreLink(next, undefined, link)!);
    expect(store.getState().drafts[100].next.compendium).toBeUndefined();
    expect(store.getState().drafts[100].next.text.en?.text).toBe('Later text edit');
    expect(store.getState().drafts[100].next.associated).toEqual([{ hash: 200, kind: 'related' as const }, { hash: 201, kind: 'related' as const }]);
  });
  it('refuses undo if link metadata has subsequently changed', () => {
    const link = proposalFor(base, editor, source).link!;
    expect(
      restoreLink({ ...base, compendium: { ...link, rowKey: 'Changed' } }, undefined, link),
    ).toBeUndefined();
  });
  it('removes a link-only draft on undo and preserves an earlier link', async () => {
    const store = createDraftStore({ read: async () => ({}), write: async () => {} });
    await store.getState().hydrate();
    const link = proposalFor(base, editor, source).link!;
    store.getState().updateDraft(base, (next) => ({ ...next, compendium: link }));
    store.getState().updateDraft(base, (next) => restoreLink(next, undefined, link)!);
    expect(store.getState().drafts[100]).toBeUndefined();
    const oldLink = { ...link, rowKey: 'Previous' };
    expect(restoreLink({ ...base, compendium: link }, oldLink, link)?.compendium).toEqual(oldLink);
  });
  it('maps shortcuts and ignores typing, modifiers, and unknown keys', () => {
    const event = { key: 'A', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
    expect(shortcutAction(event, false)).toBe('accept');
    expect(shortcutAction({ ...event, key: 'u' }, false)).toBe('undo');
    expect(shortcutAction(event, true)).toBeUndefined();
    expect(shortcutAction({ ...event, ctrlKey: true }, false)).toBeUndefined();
    expect(shortcutAction({ ...event, key: 'x' }, false)).toBeUndefined();
  });
});


it('batches bulk drafts into one persistence operation and rejects invalid batches atomically', async () => {
  const writes: unknown[] = [];
  const store = createDraftStore({
    read: async () => ({}),
    write: async (drafts) => {
      writes.push(drafts);
    },
  });
  await store.getState().hydrate();
  const link = proposalFor(base, editor, source).link!;
  store.getState().updateDrafts(
    [100, 101, 102].map((hash) => ({
      base: { ...base, hash },
      update: (next) => ({ ...next, compendium: link }),
    })),
  );
  await store.getState().flush();
  expect(writes).toHaveLength(1);
  expect(Object.keys(store.getState().drafts)).toHaveLength(3);
  const before = store.getState().drafts;
  expect(() =>
    store.getState().updateDrafts([
      { base, update: (next) => ({ ...next, associated: [] }) },
      { base: { ...base, hash: 101 }, update: (next) => ({ ...next, hash: 999 }) },
    ]),
  ).toThrow('cannot change');
  expect(store.getState().drafts).toBe(before);
  await store.getState().flush();
  expect(writes).toHaveLength(1);
});


it('preselects the suggested rename for manual review without enabling bulk acceptance', () => {
  const linked = {
    ...base,
    compendium: {
      gid: '1',
      rowKey: 'Gone',
      snapshotAt: source.fetchedAt,
      snapshot: { plain: 'Description!', runs: [{ text: 'Description!', bold: true as const }] },
    },
  };
  const proposal = proposalFor(linked, editor, source);
  expect(proposal.suggested).toBe(true);
  expect(proposal.candidates[0].row.name).toBe('Test');
  expect(proposal.link).toBeUndefined();
  expect(proposal.match).toBeUndefined();
  expect(linked.compendium.rowKey).toBe('Gone');
});
});


describe("rebaselineGuidance", () => {
it('renews commit-only changes without mutating owner evidence, notes, timestamps or membership', () => {
  const f = guidedFixture();
  const before = JSON.stringify(f.document);
  const baseline = 'migrated|same-source';
  const result = rebaselineGuidance(f.document, f.categories, f.source, baseline, f.scope);
  expect(result.renewed).toHaveLength(5);
  expect(result.changed).toEqual([]);
  expect(JSON.stringify(f.document)).toBe(before);
  const copy = structuredClone(result.document);
  copy.baseline = f.baseline;
  for (const ref of Object.values(copy.categories[f.categories[0].id].references!))
    ref.baseline = f.baseline;
  expect(copy).toEqual(f.document);
  for (const entry of f.categories[0].entries) {
    const ref = result.document.categories[f.categories[0].id].references?.[entry.hash];
    if (ref) expect(referenceCurrent(ref, entry, baseline, f.source)).toBe(true);
  }
});


it('withholds changed English, manifest identity, selected source and absent membership', () => {
  for (const change of ['evidence', 'source', 'missing', 'membership'] as const) {
    const f = guidedFixture();
    if (change === 'evidence') f.categories[0].entries[0].sampleEvidence += 'changed';
    if (change === 'source')
      f.source.tabs[0].rows[0].cell = { plain: 'Changed', runs: [{ text: 'Changed' }] };
    if (change === 'missing')
      f.categories[0].entries = f.categories[0].entries.filter((entry) => entry.hash !== 100);
    if (change === 'membership') {
      f.document.categories[f.categories[0].id].hashes = [101, 102, 103, 104, 105];
      f.document.categories[f.categories[0].id].count = 5;
    }
    const result = rebaselineGuidance(f.document, f.categories, f.source, 'new', f.scope);
    expect(result.changed.map((ref) => ref.hash)).toEqual([100]);
    expect(result.document.categories[f.categories[0].id].references![100].baseline).toBe(
      f.baseline,
    );
  }
});


it('rejects scope changes and never adds newly discovered entries to recorded scope', () => {
  const f = guidedFixture();
  expect(() => rebaselineGuidance(f.document, f.categories, f.source, 'new', 'other')).toThrow(
    /dataset/,
  );
  f.document.categories[f.categories[0].id].hashes = [100];
  f.document.categories[f.categories[0].id].count = 1;
  f.document.categories[f.categories[0].id].references = {
    100: f.document.categories[f.categories[0].id].references![100],
  };
  expect(
    rebaselineGuidance(f.document, f.categories, f.source, 'new', f.scope).document.categories[
      f.categories[0].id
    ].hashes,
  ).toEqual([100]);
});
});


describe("referenceFormatting", () => {
it('refreshes only a proven formatter-only multipart reference and preserves its authority/date', () => {
  const f = guidedFixture(),
    entry = f.categories[0].entries[2];
  const cell = (plain: string) => ({ plain, runs: [{ text: plain }] });
  const tab = {
    gid: '1186062409',
    name: 'Solar',
    rows: [0, 1].map((i) => {
      const name = `Nova Dive (${i ? 'Empowered' : 'Normal'})`;
      return {
        name,
        nameNorm: normaliseCompendiumName(name),
        rowIndex: 10 + i,
        anchor: { row: 10 + i, col: 1 },
        cell: cell(`Effect ${i}\nBase Cooldown: 90 seconds`),
      };
    }),
    grid: [0, 1].flatMap((i) => [
      { row: 10 + i, col: 3, cell: cell(`Effect ${i}`) },
      { row: 10 + i, col: 13, cell: cell('Base Cooldown: 90 seconds') },
    ]),
  };
  f.source.tabs = [tab];
  f.baseline = `synthetic|${sourceFingerprint(f.source.tabs)}`;
  const combined = combineCompendiumMatches(tab.rows.map((row) => ({ tab, row })))!;
  const reference = sampleReference(
    entry,
    f.categories[0].id,
    f.baseline,
    '',
    'picked',
    combined,
    f.source,
  );
  const parts = ['Old generated label one', 'Old generated label two'];
  const old = {
    ...snapshotCompendium(combined, '2026-11-01T00:00:00Z'),
    parts,
    snapshot: normaliseRuns(
      tab.rows.flatMap((row, i) => [
        ...(i ? [{ text: '\n\n' }] : []),
        { text: `${parts[i]}\n`, bold: true },
        ...row.cell.runs,
      ]),
    ),
  };
  reference.link = old;
  reference.sourceHash = sourceFingerprint([
    old.gid,
    old.rowKey,
    old.section,
    old.cells,
    old.snapshot,
  ]);
  expect(referenceCurrent(reference, entry, f.baseline, f.source)).toBe(true);
  const upgraded = currentReferenceLink(reference, f.source)!;
  expect(upgraded.parts).toEqual(['Normal', 'Empowered']);
  expect(upgraded.snapshot.plain.match(/Base Cooldown:/g)).toHaveLength(1);
  expect(upgraded.snapshotAt).toBe(old.snapshotAt);
  expect(currentReferenceLink(reference, f.source)).toEqual(upgraded);
  const invalid = { ...reference, sourceHash: 'invalid-source-hash' };
  expect(referenceCurrent(invalid, entry, f.baseline, f.source)).toBe(false);
  tab.rows.push({ ...tab.rows[0], rowIndex: 100 });
  expect(referenceCurrent(reference, entry, f.baseline, f.source)).toBe(false);
  tab.rows.pop();
  tab.rows[0].cell = cell('Changed mechanics\nBase Cooldown: 90 seconds');
  tab.grid[0].cell = cell('Changed mechanics');
  expect(referenceCurrent(reference, entry, f.baseline, f.source)).toBe(false);
});
});


describe("researchSuggestions", () => {
const cell = (plain: string) => ({ plain, runs: [{ text: plain }] });

const data: CompendiumData = {
  fetchedAt: '2026-10-31T00:00:00Z',
  tabs: [
    {
      gid: '1662574278',
      name: 'Weapon Perks',
      rows: [],
      grid: [{ row: 300, col: 0, cell: cell('Enhanced Range') }],
    },
  ],
};

it('offers dated human proposals by identity, follows moved anchors and warns on changed evidence', () => {
  const suggestions = researchSuggestions(299264772, data, 'weapon-mod', 'Adept Range');
  expect(suggestions[0]).toMatchObject({
    anchor: { row: 300, col: 0 },
    stale: true,
    observedAt: hints.observedAt,
  });
  expect(suggestions[0].rationale).toContain('confirm scope');
  expect(suggestionAnchor(data.tabs[0], suggestions[0])?.name).toBe('Enhanced Range');
  const moved = structuredClone(data);
  moved.tabs[0].grid![0].row += 10;
  expect(researchSuggestions(299264772, moved, 'weapon-mod', 'Adept Range')[0].anchor?.row).toBe(
    310,
  );
  const duplicate = structuredClone(data);
  duplicate.tabs[0].grid!.push({ row: 301, col: 0, cell: cell('Enhanced Range') });
  expect(researchSuggestions(299264772, duplicate, 'weapon-mod', 'Adept Range')[0]).toMatchObject({
    stale: true,
  });
  expect(
    researchSuggestions(299264772, duplicate, 'weapon-mod', 'Adept Range')[0].anchor,
  ).toBeUndefined();
});

it('keeps unknown component sections unknown and retains description availability as navigation only', () => {
  const result = researchSuggestions(1002206008, data, 'weapon-perk', 'Steady Rounds');
  expect(result[0].section).toBeUndefined();
  expect(result[0].rationale).toContain('component-specific section not located');
  expect(result[0].rationale).toContain('full search');
});

it('invalidates changed item identity and keeps every unresolved research record traceable', () => {
  expect(
    researchSuggestions(299264772, data, 'weapon-mod', 'Different name')[0].observedAt,
  ).toBeUndefined();
  expect(Object.keys(hints.entries)).toHaveLength(523); // 571 minus 48 bounded rules
  for (const e of Object.values(hints.entries))
    for (const index of e.places) expect(hints.places[index]).toBeDefined();
});

it('exposes missing and cyclic authored imports without changing the text', () => {
  const source = 'import main from 1';
  const tooltip = {
    hash: 1,
    text: {
      en: { text: 'import main from 1', updatedAt: '2026-10-31T00:00:00Z', updatedBy: 'audit' },
    },
    associated: [],
  };
  expect(importContext(source, { '1': tooltip }, {}).join('\n')).toContain('cyclic dependency');
  expect(importContext(source, {}, {})).toEqual(['Import 1:\nMissing English source.']);
  expect(tooltip.text.en.text).toBe(source);
});


it('keeps captured evidence current through schema loading but detects actual text and style changes', () => {
  const raw = capturedWindow as CompendiumData;
  const loaded = compendiumDataSchema.parse(capturedWindow);
  const hint = (value: CompendiumData) =>
    researchSuggestions(299264772, value, 'weapon-mod', 'Adept Range')[0];
  expect(hint(raw).stale).toBe(false);
  expect(hint(loaded).stale).toBe(false);
  const moved = structuredClone(loaded);
  for (const tab of moved.tabs) {
    for (const cell of tab.grid ?? []) cell.row += 3;
    for (const row of tab.rows) {
      row.rowIndex += 3;
      if (row.anchor) row.anchor.row += 3;
    }
  }
  expect(hint(moved).stale).toBe(false);
  const textChange = structuredClone(loaded);
  textChange.tabs[0].grid![0].cell.runs[0].text += ' updated';
  expect(hint(textChange).stale).toBe(true);
  const styleChange = structuredClone(loaded);
  const run = styleChange.tabs[0].grid![0].cell.runs[0];
  if (run.bold) delete run.bold;
  else run.bold = true;
  expect(hint(styleChange).stale).toBe(true);
});

it('resolves a place once per loaded sheet, for every entry that shares it', () => {
  const sheet = structuredClone(data);
  let reads = 0;
  const grid = sheet.tabs[0].grid;
  Object.defineProperty(sheet.tabs[0], 'grid', { get: () => (reads++, grid) });
  const [hash, entry] = Object.entries(hints.entries).find(([, { places }]) =>
    places.some((index) => hints.places[index].gid === sheet.tabs[0].gid),
  )!;
  const shared = Object.entries(hints.entries).find(
    ([other, { places }]) => other !== hash && places.join() === entry.places.join(),
  )!;
  const first = researchSuggestions(Number(hash), sheet, entry.category, entry.name);
  const before = reads;
  expect(before).toBeGreaterThan(0);
  expect(researchSuggestions(Number(shared[0]), sheet, shared[1].category, shared[1].name)).toEqual(
    first,
  );
  expect(reads).toBe(before);
});
});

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


describe('exactNameElsewhere', () => {
  // The sheet's rows of November 2026, when both links were confirmed the wrong way round.
  const harvest = { gid: '1907852650', tab: 'Void', name: 'Harvest', section: 'Fragments', row: 21 };
  const grim = { gid: '1088259962', tab: 'Stasis', name: 'Grim Harvest', section: 'Aspect', row: 59 };
  type Place = typeof harvest;
  /** Decides `name`, with `learned` holding the category's only sample. */
  function decide(categoryId: string, name: string, learned: Place, others: Place[], pick?: Place) {
    const f = guidedFixture();
    const row = ({ name, section, row }: Place) => ({
      rowIndex: row,
      name,
      nameNorm: name.toLowerCase(),
      section,
      anchor: { row, col: 1 },
      cell: { plain: `About ${name}`, runs: [{ text: `About ${name}` }] },
    });
    const sample = { ...learned, name: 'Owner Sample', row: 5 };
    f.source.tabs = [learned, ...others].map((place) => ({
      gid: place.gid,
      name: place.tab,
      rows: place === learned ? [row(sample), row(place)] : [row(place)],
    }));
    f.editor.items = Object.fromEntries(
      [sample.name, name].map((name, i) => [
        100 + i,
        { ...f.editor.items[100 + i], name, categoryId },
      ]),
    );
    const fingerprint = sourceFingerprint(f.source.tabs);
    const baseline = `synthetic|${fingerprint}`;
    const entries = reviewQueue(f.editor, f.source, {}, emptyProgress(), fingerprint);
    const proposals = new Map(entries.map((e) => [e.hash, proposalFor(e.base, f.editor, f.source)]));
    if (others.length > 1) {
      const tab = f.source.tabs.find((tab) => tab.gid === pick?.gid);
      proposals.set(101, { match: tab && { tab, row: tab.rows[0] }, candidates: [] });
    }
    const [category] = reviewCategories(entries, f.editor, proposals, false, false, f.source);
    const [tab] = f.source.tabs;
    const reference = sampleReference(
      category.entries.find((e) => e.hash === 100)!,
      category.id,
      baseline,
      '',
      'accepted',
      { tab, row: tab.rows[0] },
      f.source,
    );
    const { id, rule } = category;
    const record = { id, name: category.name, rule, active: true, count: 2, hashes: [100, 101] };
    const document = {
      ...f.document,
      baseline,
      categories: { [id]: { ...record, comment: '', references: { 100: reference } } },
    };
    return guidedDecisions(document, [category], proposals, f.source, baseline, f.scope)[0]
      .entries.find((entry) => entry.hash === 101);
  }
  const suggests = (place: Place, ruleId = 'uncovered-element-tab') => ({
    action: 'link',
    confidence: 'medium',
    ruleId,
    link: { gid: place.gid, rowKey: place.name },
  });

  it('suggests Stasis "Grim Harvest", not the similar Void "Harvest"', () => {
    expect(decide('subclass-aspect', 'Grim Harvest', harvest, [grim])).toMatchObject(
      suggests(grim),
    );
  });

  it('suggests Void "Harvest" for Echo of Harvest, not the similar Stasis "Grim Harvest"', () => {
    expect(decide('subclass-fragment', 'Echo of Harvest', grim, [harvest])).toMatchObject(
      suggests(harvest),
    );
  });

  it('still suggests a similar name when no row has the exact one', () => {
    const other = { ...grim, name: 'Unrelated' };
    expect(decide('subclass-aspect', 'Grim Harvest', harvest, [other])).toMatchObject(
      suggests(harvest, 'separated-fuzzy-name'),
    );
  });

  it('takes the row the resolver chose of several exact ones, and none without a choice', () => {
    const strand = { ...grim, gid: '1870531554', tab: 'Strand' };
    const rows = [grim, strand];
    expect(decide('subclass-aspect', 'Grim Harvest', harvest, rows, strand)).toMatchObject(
      suggests(strand),
    );
    const open = decide('subclass-aspect', 'Grim Harvest', harvest, rows);
    expect(open).toMatchObject({ action: 'owner', confidence: 'unresolved' });
    expect(open?.link).toBeUndefined();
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
