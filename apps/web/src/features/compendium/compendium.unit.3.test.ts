import fixture from './fixtures/owner-reviewed.json';
import records from './owner-reviewed.json';
import hints from './research-hints.json';
import capturedWindow from './fixtures/research-window.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { combineCompendiumMatches, type CompendiumData, compendiumDataSchema, type CompendiumSheet, normaliseCompendiumName, normaliseRuns, parseCompendiumSheet, sameCell, snapshotCompendium, type Tooltip } from '@clarity/core';
import { guidedFixture } from '../../../test/guided-fixture';
import { reviewedOwnerDecision, tentativeOwnerDecision } from './ownerReviewed';
import { advanceHash, proposalFor, recordDecision, restoreLink, type ReviewProposal, shortcutAction } from './rapidReview';
import { type GuidedDecision, guidedDecisions } from './guidedDecisions';
import { emptyProgress, localDecision, sourceFingerprint } from './reviewProgress';
import { applyReviewProgress, reviewQueue } from './reviewQueue';
import type { EditorData } from '../../stores/data';
import { backgroundDecodePaused, createPaneDecodeGuard } from './paneDecodeActivity';
import { paneMatch } from './paneMatch';
import { pickerBands } from './pickerBands';
import { decodePrecomputed, encodePrecomputed, encodePrecomputedSteps } from './precomputedCodec';
import { readFileSync } from 'node:fs';
import type { ReviewEntry } from './reviewCategories';
import type { SharedKind } from './sharedDecisions';
import { buildQueue } from './queueView';
import { deriveQueueRow, deriveQueueRows, parseShow, queueCounts, type QueueKind, showMatches } from './queueRows';
import { createDraftStore } from '../../stores/drafts';
import { rebaselineGuidance } from './rebaselineGuidance';
import { currentReferenceLink, referenceCurrent, sampleReference } from './sampleReferences';
import { researchSuggestions } from './researchSuggestions';
import { suggestionAnchor } from './suggestions';
import { importContext } from './importContext';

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


describe('shipped precomputed census (157 to review, 1,533 matched, 272 not needed; 2026-11-23 refresh)', () => {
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
    expect(rows).toHaveLength(1962);
    const counts = queueCounts(rows);
    expect(counts).toMatchObject({ open: 157, matched: 1533, notNeeded: 272, decided: 0 });
    expect(rows.find((row) => row.hash === 3291013836)).toMatchObject({
      name: 'Amplified',
      kind: 'matched',
    });
    expect(rows.find((row) => row.hash === 2724747993)).toMatchObject({
      name: 'Threadling',
      kind: 'matched',
    });
    const byKind = Object.fromEntries(
      [...new Set(rows.map((row) => row.kind))].map((kind) => [
        kind,
        rows.filter((row) => row.kind === kind).length,
      ]),
    );
    expect(byKind).toMatchObject({ proposal: 8, candidates: 11, none: 138 });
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
});
