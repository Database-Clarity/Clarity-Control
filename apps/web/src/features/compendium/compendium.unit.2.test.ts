import frozen from './fixtures/frozen-matcher.json';
import census from './fixtures/stat-only-census.json';
import exceptions from './owner-exceptions.json';
import raw from './manifest-facts.json';
import fixture from './fixtures/owner-reviewed.json';
import records from './owner-reviewed.json';
import { describe, expect, it } from 'vitest';
import { compendiumDataSchema, type InactiveMoves, resolveCompendiumLink, sameCell, type Tooltip } from '@clarity/core';
import { guidedFixture } from '../../../test/guided-fixture';
import { guidedDecisions, guidedDecisionSteps } from './guidedDecisions';
import { reviewQueue } from './reviewQueue';
import { reviewCategories, type ReviewSample } from './reviewCategories';
import { proposalFor } from './rapidReview';
import { emptyProgress, sourceFingerprint } from './reviewProgress';
import type { EditorData } from '../../stores/data';
import { GuidancePersistence } from './guidancePersistence';
import { classifyItem, inactiveCategory } from './itemClassification';
import { loadManifestFacts, manifestFactsSchema } from './manifestFacts';
import { classifiedCategory, navigationGroups, sharedPerkLabel } from '../navigation/catalog';
import { translatableEntry } from '../translations/queue';
import type { Item } from '../../services/generator';
import { groupManifestItems } from './manifestItems';
import { manifestRule } from './manifestRule';
import type { GuidanceReference } from './guidanceSchema';
import { matchingSessionFingerprint } from './matchingSessionFingerprint';
import { displayMatches } from './displayMatches';
import { completeMatchingSteps, finishMatchingPlan, matchingPlanSteps, prepareMatchingPlan } from './matchingSessionPlanning';
import type { DisplayInput } from './matchingSession';
import { sampleReference } from './sampleReferences';
import { notCurrentArtifact } from './artifactIdentity';
import { classifyScope, inScopeCategory } from './reviewScope';
import { reviewedOwnerDecision } from './ownerReviewed';

describe("exoticParts", () => {
function partsFixture() {
  const f = guidedFixture();
  f.editor.items = frozen.items as unknown as EditorData['items'];
  f.editor.aliases = frozen.aliases;
  f.editor.bundle.tooltips = Object.fromEntries(
    Object.keys(exceptions.exoticStats).map((hash) => [
      hash,
      {
        hash: Number(hash),
        associated: [],
        text: census.savedText.includes(Number(hash))
          ? {
              en: {
                text: 'Authored part text',
                updatedAt: f.source.fetchedAt,
                updatedBy: 'fixture',
              },
            }
          : {},
      },
    ]),
  );
  f.source = compendiumDataSchema.parse(frozen.source);
  const fingerprint = sourceFingerprint(f.source.tabs);
  f.baseline = `${f.editor.bundle.sourceCommit}|${fingerprint}`;
  const entries = reviewQueue(f.editor, f.source, {}, emptyProgress(), fingerprint);
  f.proposals = new Map(entries.map((e) => [e.hash, proposalFor(e.base, f.editor, f.source)]));
  f.categories = reviewCategories(entries, f.editor, f.proposals, false, false, f.source);
  f.document.baseline = f.baseline;
  f.document.categories = Object.fromEntries(
    f.categories.map((c) => [
      c.id,
      {
        id: c.id,
        name: c.name,
        rule: c.rule,
        active: true,
        count: c.entries.length,
        hashes: c.entries.map((e) => e.hash),
        comment: '',
        references: {},
      },
    ]),
  );
  const decide = () =>
    guidedDecisions(f.document, f.categories, f.proposals, f.source, f.baseline, f.scope).flatMap(
      (g) => g.entries,
    );
  return { ...f, decide };
}


it('withholds all seventeen historic weapon-row links through the real category pipeline', () => {
  const f = partsFixture();
  const decisions = f.decide();
  for (const [hash, name] of Object.entries(exceptions.exoticStats)) {
    const decision = decisions.find((e) => e.hash === Number(hash))!;
    expect(decision, name).toMatchObject({
      action: census.savedText.includes(Number(hash)) ? 'owner' : 'out-of-scope',
      confidence: census.savedText.includes(Number(hash)) ? 'unresolved' : 'out-of-scope',
    });
    expect(decision.link, name).toBeUndefined();
    expect(decision.reason, name).toContain('weapon row is not its text');
  }
});


it.each([3492498209, 2931483505])(
  'never promotes barrel/ornament %s on the same exotic, even with a selected candidate',
  (hash) => {
    const f = partsFixture();
    const entry = f.categories.flatMap((c) => c.entries).find((e) => e.hash === hash)!;
    entry.exoticParentNames = ['Revision Zero'];
    const tab = f.source.tabs.find((t) => t.name === 'Exotic Weapons')!;
    const row = tab.rows.find((r) => r.name.startsWith('Revision Zero'))!;
    f.proposals.set(hash, { match: { tab, row }, candidates: [{ tab, row }] });
    expect(f.decide().find((e) => e.hash === hash)?.link).toBeUndefined();
    // Saved/draft links, and human decisions, always take precedence over the guard.
    const link = {
      gid: tab.gid,
      rowKey: row.name,
      rowIndex: row.rowIndex,
      snapshot: row.cell,
      snapshotAt: f.source.fetchedAt,
    };
    for (const target of [entry.base, entry.next]) {
      target.compendium = link;
      expect(f.decide().find((e) => e.hash === hash)?.action).toBe('preserve');
      expect(target.compendium).toBe(link);
      delete target.compendium;
    }
    entry.status = 'skipped';
    expect(f.decide().find((e) => e.hash === hash)?.action).toBe('preserve');
  },
);
});

describe("guidanceRenewal", () => {
it.each([false, true])(
  'keeps renewal in memory, backing up original bytes only on an authored edit (backup failure: %s)',
  async (fail) => {
    const f = guidedFixture();
    f.categories[0].entries[0].sampleEvidence += ' changed';
    const cache = new Map<string, string>();
    const key = `clarity-review-guidance:v1:${encodeURIComponent(f.scope)}`;
    const original = JSON.stringify({ document: f.document, revision: null, pending: true });
    cache.set(key, original);
    const storage = {
      getItem: (k: string) => cache.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (fail && k.includes(':pre-renewal:')) throw new Error('quota');
        cache.set(k, v);
      },
    };
    const request = async () => {
      throw new Error('offline');
    };
    const owner = new GuidancePersistence(f.scope, '/guidance', storage, request as typeof fetch);
    await owner.start();
    const revision = owner.getSnapshot().planningRevision;
    expect(owner.renew(f.categories, f.source, 'new')).toBe(true);
    expect(cache.get(key)).toBe(original);
    expect(cache.size).toBe(1);
    expect(owner.getSnapshot().renewalNotice).toBe('4 references carried over, 1 need re-check');
    expect(
      owner.getSnapshot().document.categories[f.categories[0].id].references![100].baseline,
    ).toBe(f.baseline);
    expect(owner.getSnapshot().planningRevision).toBeGreaterThan(revision);
    owner.comment(f.categories[0].id, 'An explicit owner edit');
    if (fail) {
      expect(cache.get(key)).toBe(original);
      expect(owner.getSnapshot().localError).toContain('quota');
    } else {
      const backup = [...cache.entries()].find(([k]) => k.includes(':pre-renewal:'))!;
      expect(backup[1]).toBe(original);
      expect(owner.renew(f.categories, f.source, 'new')).toBe(true);
      expect([...cache.keys()].filter((k) => k.includes(':pre-renewal:'))).toHaveLength(1);
    }
    owner.dispose();
  },
);
});

describe("inactiveOverride", () => {
const stamp = { by: 1, at: '2026-11-14T00:00:00Z' };

const item: Item = {
  hash: 9999000,
  name: 'Example',
  categoryId: 'weapon-trait-exotic',
  icon: '',
  inGameDescription: '',
};

const tooltip: Tooltip = {
  hash: item.hash,
  associated: [],
  text: {
    en: { text: 'Retained English', updatedAt: stamp.at, updatedBy: 'alice' },
  },
};

const data = (moves: InactiveMoves): EditorData => ({
  items: { [item.hash]: item },
  aliases: {},
  categories: [],
  bundle: {
    sourceCommit: 'fixture',
    generatedAt: stamp.at,
    tooltips: { [item.hash]: tooltip },
    permissions: { users: {} },
    pushed: {},
    inactiveMoves: moves,
  },
});


it('overrides computed rules and authored text, then restores the native classification', () => {
  const enhanced = { ...item, categoryId: 'weapon-mod-enhanced', baseHash: 9999001 };
  expect(classifyItem(enhanced, tooltip)?.ruleId).toBe('enhanced-mod');
  expect(classifyItem(enhanced, tooltip, { [item.hash]: stamp })).toMatchObject({
    categoryId: inactiveCategory,
    ruleId: 'maintainer-inactive',
    excluded: true,
  });
  expect(classifyItem(enhanced, tooltip, {})).toEqual(classifyItem(enhanced, tooltip));
  const facts = loadManifestFacts();
  const deprecated = Object.entries(facts.items).find(
    ([, fact]) => fact.inventory?.plug?.plugCategoryIdentifier === 'deprecated',
  );
  expect(deprecated).toBeDefined();
  const [hash, fact] = deprecated!;
  const manifestItem = {
    ...item,
    hash: Number(hash),
    name: fact.inventory!.displayName ?? '',
    inGameDescription: fact.inventory!.description ?? '',
  };
  const original = classifyItem(manifestItem);
  expect(original?.categoryId).toBe(inactiveCategory);
  expect(classifyItem(manifestItem, undefined, { [hash]: stamp })?.ruleId).toBe(
    'maintainer-inactive',
  );
  expect(classifyItem(manifestItem, undefined, {})).toEqual(original);
});


it('moves an exotic entry into Inactive in the finder and removes it from translation work', () => {
  const moved = data({ [item.hash]: stamp });
  expect(classifiedCategory(item, moved)?.id).toBe(inactiveCategory);
  const section = navigationGroups(moved, '')
    .flatMap((group) => group.sections)
    .find((group) => group.id === inactiveCategory);
  expect(section?.items.map((entry) => entry.hash)).toContain(item.hash);
  expect(translatableEntry(tooltip, moved)).toBeNull();
  const restored = data({});
  expect(classifiedCategory(item, restored)?.id).toBe(item.categoryId);
  expect(translatableEntry(tooltip, restored)?.hash).toBe(item.hash);
  expect(moved.bundle.tooltips[item.hash]).toBe(tooltip);
});


it('passes inactive decisions into Compendium sample classification, and restores native rules on move-out', () => {
  const editor = data({});
  const source = { fetchedAt: stamp.at, tabs: [] };
  // Capture ordinary entries first: the reviewQueue exclusion is a separate, still-locked hook.
  const entries = reviewQueue(editor, source, {}, emptyProgress(), '');
  const sample = (moves: InactiveMoves) =>
    reviewCategories(
      entries,
      { ...editor, bundle: { ...editor.bundle, inactiveMoves: moves } },
      new Map(),
      false,
    )
      .flatMap((category) => category.entries)
      .find((entry) => entry.hash === item.hash)!;
  const native = sample({}).classification;
  expect(sample({ [item.hash]: stamp }).classification).toMatchObject({
    categoryId: inactiveCategory,
    ruleId: 'maintainer-inactive',
    excluded: true,
  });
  expect(sample({ [item.hash]: { ...stamp, inactive: false } }).classification).toEqual(native);
});
});

describe("manifestFacts", () => {
it('validates the packaged facts and preserves the validated consumer output', () => {
  expect(loadManifestFacts()).toEqual(manifestFactsSchema.parse(raw));
  expect(loadManifestFacts()).toBe(loadManifestFacts());
});


it('still validates explicitly supplied facts', () => {
  expect(() =>
    loadManifestFacts({ ...raw, source: { ...raw.source, manifestSha256: 'bad' } }),
  ).toThrow();
  const facts = loadManifestFacts(raw);
  expect(facts).toEqual(loadManifestFacts());
  expect(facts).not.toBe(loadManifestFacts());
});
});

describe("manifestItems", () => {
it('groups manifest facts through alias chains while keeping distinct names and descriptions', () => {
  const item = (hash: number, name: string, inGameDescription: string) => ({
    hash,
    name,
    inGameDescription,
    categoryId: 'frame',
    icon: '',
  });
  const groups = groupManifestItems(
    {
      100: item(100, 'Base', 'Base text'),
      101: item(101, 'Alias', 'Other text'),
      102: item(102, 'Third', ''),
      200: item(200, 'Separate', 'Text'),
    },
    { 101: { to: 100, kind: 'frame' }, 102: { to: 101, kind: 'sandbox' } },
  );
  expect(groups.get(100)?.map(({ name, inGameDescription }) => [name, inGameDescription])).toEqual([
    ['Base', 'Base text'],
    ['Alias', 'Other text'],
    ['Third', ''],
  ]);
  expect(groups.get(200)?.[0].name).toBe('Separate');
  expect(groups.has(101)).toBe(false);
});
});

describe("manifestRule", () => {
const facts = loadManifestFacts();

const support = (hash: number) => new Map([[hash, {} as GuidanceReference]]);

const sample = (hash: number) =>
  ({
    manifestFacts: {
      item: structuredClone(facts.items[String(hash)]),
      version: facts.source.manifestVersion,
    },
  }) as ReviewSample;


describe('manifest exclusion rules', () => {
  it.each([830282363, 194952923, 360593482, 893526895, 911046886, 1617987574])(
    'preserves functional lead-in behavior for real item %i',
    (hash) => {
      expect(manifestRule(sample(hash), 'catalog:weapon-perk', support(5699512))).toBeUndefined();
    },
  );
  it.each([
    [5699512, 'catalog:weapon-perk', 'manifest-weapon-stat'],
    [309000506, 'catalog:armor-mod-general', 'manifest-armor-stat'],
    [91797877, 'catalog:weapon-perk', 'manifest-weapon-ornament'],
    [1285109625, 'catalog:armor-mod-general', 'manifest-retired-mod'],
    [299264772, 'catalog:weapon-mod', 'manifest-adept-mod'],
  ])('classifies %i with current owner support', (hash, category, rule) => {
    expect(manifestRule(sample(hash), category, support(hash))?.ruleId).toBe(rule);
    expect(manifestRule(sample(hash), category, new Map())).toBeUndefined();
  });
  it('rejects behavioral bullets and redacted items', () => {
    const entry = sample(5699512);
    entry.manifestFacts!.item.inventory!.description += '\n• Increases damage after a kill';
    expect(manifestRule(entry, 'catalog:weapon-perk', support(5699512))).toBeUndefined();
    entry.manifestFacts!.item.inventory!.redacted = true;
    expect(manifestRule(entry, 'catalog:weapon-perk', support(5699512))).toBeUndefined();
  });
  it.each([839105230, 791862061, 3142289711])(
    'recognizes audited stat wording and first-two-column use for real item %i',
    (hash) => {
      expect(manifestRule(sample(hash), 'catalog:weapon-perk', support(5699512))?.ruleId).toBe(
        'manifest-weapon-stat',
      );
    },
  );
  it('requires positive first-two-column evidence even for a pure-stat item', () => {
    const entry = sample(3142289711);
    entry.manifestFacts!.item.plugUsages = entry.manifestFacts!.item.plugUsages.map((usage) => ({
      ...usage,
      ordinal: 2,
    }));
    expect(manifestRule(entry, 'catalog:weapon-perk', support(5699512))).toBeUndefined();
  });
  it('rejects future fizzle', () => {
    const entry = sample(1285109625);
    entry.manifestFacts!.item.inventory!.tooltipNotifications = [
      { displayString: 'This mod will fizzle at the conclusion of the event.' },
    ];
    expect(manifestRule(entry, 'catalog:weapon-mod', support(1285109625))).toBeUndefined();
  });
  it('requires attached facts', () => {
    expect(
      manifestRule({} as ReviewSample, 'catalog:weapon-perk', support(5699512)),
    ).toBeUndefined();
  });
});
});

describe("matchingSessionFingerprint", () => {
it('preserves canonical review evidence, including repeated cells and display-only styles', () => {
  const runs = [
    { text: 'A', bold: true, textAlign: 'left' as const },
    { text: 'B', bold: true },
  ];
  const value = [
    {
      gid: 'g',
      name: 'Tab',
      rows: [
        {
          name: 'Row',
          nameNorm: 'row',
          rowIndex: 1,
          cell: { plain: 'stale', runs, background: '#fff' },
        },
      ],
      grid: [{ row: 1, col: 1, cell: { plain: 'AB', runs, background: '#000' } }],
    },
  ];
  expect(matchingSessionFingerprint(value)).toBe(sourceFingerprint(value));
  runs[0].bold = false;
  expect(matchingSessionFingerprint(value)).toBe(sourceFingerprint(value));
});


it('treats prototype-like keys as evidence data', () => {
  const value = JSON.parse(
    '{"__proto__":{"safe":true},"constructor":"data","nested":{"b":2,"a":1}}',
  );
  const before = JSON.stringify(value);
  expect(matchingSessionFingerprint(value)).toBe(sourceFingerprint(value));
  expect(JSON.stringify(value)).toBe(before);
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
});


it('preserves JSON property enumeration, escaping, and omitted optional values', () => {
  const value = {
    '10': 'ten',
    '2': 'two',
    '4294967295': 'not an index',
    '01': 'not an index either',
    optional: undefined,
    array: [undefined, null, true, '\n"\\\u0000', { z: 1, a: 2 }],
  };
  expect(matchingSessionFingerprint(value)).toBe(sourceFingerprint(value));
});


it('preserves strict adjacent-run evidence across shared styles and property orders', () => {
  const styles = [
    {},
    { bold: true },
    { bold: false },
    { bold: undefined },
    { italic: true, link: 'https://example.test' },
    { color: '#123456', fontSize: 11, underline: true },
  ];
  const cells = styles.flatMap((left) =>
    styles.map((right) => ({
      plain: 'Ignored display text',
      background: '#ffffff',
      runs: [
        { ...left, text: 'A', textAlign: 'left' },
        { ...right, text: '' },
        { text: 'B', ...Object.fromEntries(Object.entries(right).reverse()), textAlign: 'right' },
        { text: 'C', ...right },
        { ...left, text: '\n' },
      ],
    })),
  );
  expect(matchingSessionFingerprint(cells)).toBe(sourceFingerprint(cells));
});
});

describe("matchingSessionPlanning", () => {
it.each([
  'confident',
  'saved',
  'proposed',
  'unowned',
  'draft',
  'revoked',
  'selected-confident',
  'selected-saved',
  'selected-with-unowned-duplicate',
] as const)(
  'matches Threadling only when its near-name row has an independent owner (%s)',
  async (ownership) => {
    const f = guidedFixture();
    const threadling = 100,
      grenade = 101;
    f.editor.items = {
      [threadling]: {
        ...f.editor.items[threadling],
        name: 'Threadling',
        categoryId: 'verbs',
        definitionType: 'DestinyTraitDefinition',
        inGameDescription: 'A Strand creature that seeks enemies.',
      },
      ...(ownership !== 'unowned'
        ? {
            [grenade]: {
              ...f.editor.items[grenade],
              name: 'Threadling Grenade',
              categoryId: 'subclass-grenade',
              inGameDescription: 'A grenade that creates Threadlings.',
            },
          }
        : {}),
    };
    const cell = {
      plain: 'A Strand creature that seeks enemies.',
      runs: [{ text: 'A Strand creature that seeks enemies.' }],
    };
    const grenadeCell = {
      plain: 'Creates three Threadlings.',
      runs: [{ text: 'Creates three Threadlings.' }],
    };
    const tab = {
      gid: '1870531554',
      name: 'Strand',
      grid: [
        { row: 8, col: 3, cell },
        { row: 42, col: 3, cell: grenadeCell },
      ],
      rows: [
        {
          name: 'Threadling',
          nameNorm: 'threadling',
          rowIndex: 8,
          section: 'Glossary',
          anchor: { row: 8, col: 1 },
          cell,
        },
        {
          name: 'Threadling Grenade',
          nameNorm: 'threadling grenade',
          rowIndex: 42,
          section: 'Fragments',
          anchor: { row: 42, col: 1 },
          cell: grenadeCell,
        },
      ],
    };
    if (ownership === 'selected-with-unowned-duplicate')
      tab.rows.push({ ...tab.rows[1], anchor: { row: 42, col: 7 } });
    f.source.tabs = [tab];
    const input: DisplayInput = { drafts: {}, progress: emptyProgress(), scope: f.scope };
    const guidance = { ...f.document, categories: {} };
    const initial = prepareMatchingPlan(f.editor, f.source, input, new Map(), guidance);
    const [keyword] = initial.categories.find((c) => c.id === 'catalog:verbs')!.entries;
    const owner = initial.categories.find((c) => c.id === 'catalog:subclass-grenade')?.entries[0];
    const document = {
      ...guidance,
      baseline: initial.baseline,
      categories: Object.fromEntries(
        initial.categories.map((group) => [
          group.id,
          {
            ...Object.values(f.document.categories)[0],
            id: group.id,
            count: group.entries.length,
            hashes: group.entries.map((e) => e.hash),
            references: {},
          },
        ]),
      ),
    };
    const proposal = proposalFor(keyword.base, f.editor, f.source);
    const proposals = new Map([[threadling, proposal]]);
    if (owner) {
      const selected = ownership.startsWith('selected-');
      const match = {
        tab,
        row: tab.rows[1],
        ...(selected ? { cells: [{ dRow: 0, dCol: 2 }], sourceAnchor: tab.rows[1].anchor } : {}),
      };
      const reference = sampleReference(
        owner,
        'catalog:subclass-grenade',
        initial.baseline,
        '',
        'accepted',
        match,
        f.source,
      );
      if (selected)
        expect(resolveCompendiumLink(reference.link!, f.source)).toMatchObject({
          status: 'ok',
          row: { anchor: { row: 42, col: 1 } },
        });
      proposals.set(grenade, { match, link: reference.link, candidates: [] });
      if (
        ownership === 'confident' ||
        ownership === 'revoked' ||
        ownership === 'selected-confident'
      ) {
        document.categories['catalog:subclass-grenade'].references = { [grenade]: reference };
        if (ownership === 'revoked') {
          const category = document.categories['catalog:subclass-grenade'];
          input.local = {
            ...document,
            categories: {
              [category.id]: {
                ...category,
                references: {
                  [grenade]: sampleReference(owner, category.id, initial.baseline, '', 'skipped'),
                },
              },
            },
          };
        }
      } else if (ownership === 'saved' || selected) {
        f.editor.bundle.tooltips[grenade] = { ...owner.base, compendium: reference.link };
      } else if (ownership === 'draft') {
        input.drafts[grenade] = {
          base: owner.base,
          next: { ...owner.base, compendium: reference.link },
        };
      }
    }
    const expected = ['confident', 'saved', 'selected-confident', 'selected-saved'].includes(
      ownership,
    );
    const full = displayMatches(
      f.editor,
      f.source,
      input.drafts,
      input.progress,
      input.local,
      input.scope,
      proposals,
      document,
    );
    expect(full.matches.has(threadling)).toBe(expected);
    expect(full.decisions.find((decision) => decision.hash === threadling)).toMatchObject(
      expected
        ? { ruleId: 'sole-compendium-candidate', confidence: 'high' }
        : { ruleId: 'uncovered-element-tab', confidence: 'medium' },
    );
    const priorityProposals = new Map([[threadling, proposal]]);
    const targeted = prepareMatchingPlan(
      f.editor,
      f.source,
      input,
      priorityProposals,
      document,
      threadling,
    );
    const result = await completeMatchingSteps(
      f.source,
      matchingPlanSteps(targeted, f.source, priorityProposals, threadling),
    );
    expect(result.matches.get(threadling)).toEqual(full.matches.get(threadling));
  },
);


it('returns exactly the full plan for each priority, including local overrides and preserved links', async () => {
  const f = guidedFixture();
  const base = f.categories[0].entries[0].base;
  const local = structuredClone(f.document);
  local.categories[f.categories[0].id].references![100].decision = 'skipped';
  delete local.categories[f.categories[0].id].references![100].link;
  const inputs: DisplayInput[] = [
    { drafts: {}, progress: emptyProgress(), scope: f.scope },
    { drafts: {}, progress: emptyProgress(), scope: f.scope, local },
    {
      drafts: { 100: { base, next: { ...base, compendium: f.proposals.get(100)!.link } } },
      progress: emptyProgress(),
      scope: f.scope,
    },
  ];
  for (const input of inputs) {
    const expected = displayMatches(
      f.editor,
      f.source,
      input.drafts,
      input.progress,
      input.local,
      input.scope,
      f.proposals,
      f.document,
    );
    const full = prepareMatchingPlan(f.editor, f.source, input, f.proposals, f.document);
    expect(await finishMatchingPlan(full, f.source, f.proposals)).toEqual(expected);
    // Proposals for other hashes have not been computed on the priority path.
    const priority = prepareMatchingPlan(f.editor, f.source, input, new Map(), f.document);
    for (const entry of priority.evidence) {
      const proposals = new Map([[entry.hash, proposalFor(entry.base, f.editor, f.source)]]);
      const targeted = prepareMatchingPlan(
        f.editor,
        f.source,
        input,
        new Map(),
        f.document,
        entry.hash,
      );
      const steps = matchingPlanSteps(targeted, f.source, proposals, entry.hash);
      let next = steps.next();
      while (!next.done) next = steps.next();
      expect(next.value.decisions).toEqual(expected.decisions.filter((d) => d.hash === entry.hash));
      expect(next.value.matches.get(entry.hash)).toEqual(expected.matches.get(entry.hash));
    }
  }
});


it('keeps a current no-equivalent reference in another category when prioritizing one entry', () => {
  const f = guidedFixture();
  const targetId = 'catalog:weapon-mod',
    supportId = 'catalog:armor-mod-general';
  for (const item of Object.values(f.editor.items)) item.categoryId = 'weapon-mod';
  f.editor.items[1285109625] = {
    hash: 1285109625,
    name: 'Support',
    icon: '',
    inGameDescription: 'Synthetic owner support',
    categoryId: 'armor-mod-general',
  };
  const original = f.document.categories[f.categories[0].id];
  f.document.categories = {
    [targetId]: { ...original, id: targetId, references: {} },
    [supportId]: { ...original, id: supportId, hashes: [1285109625], count: 1, references: {} },
  };
  const input = { drafts: {}, progress: emptyProgress(), scope: f.scope };
  const initial = prepareMatchingPlan(f.editor, f.source, input, f.proposals, f.document);
  const support = initial.categories.find((c) => c.id === supportId)!.entries[0];
  f.document.categories[supportId].references![1285109625] = sampleReference(
    support,
    supportId,
    initial.baseline,
    '',
    'no-equivalent',
  );
  const facts = loadManifestFacts();
  const plan = (hash?: number) => {
    const prepared = prepareMatchingPlan(f.editor, f.source, input, f.proposals, f.document, hash);
    const target = prepared.categories
      .find((c) => c.id === targetId)!
      .entries.find((e) => e.hash === 100)!;
    target.classification = undefined;
    target.manifestFacts = {
      item: facts.items['1285109625'],
      version: facts.source.manifestVersion,
    };
    const steps = matchingPlanSteps(prepared, f.source, f.proposals, hash);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value.decisions.filter((d) => d.hash === 100);
  };
  expect(plan(100)).toEqual(plan());
  expect(plan(100)[0]).toMatchObject({
    action: 'no-equivalent',
    ruleId: 'manifest-retired-mod',
    references: [1285109625],
  });
});


it('scopes category planning after collecting global owner-reference context', () => {
  const f = guidedFixture();
  const category = f.categories[0];
  const other = { ...category, id: 'catalog:second', name: 'Second', entries: [] };
  const record = f.document.categories[category.id];
  f.document.categories[other.id] = { ...record, id: other.id, hashes: [999], references: {} };
  const categories = [category, other];
  const full = guidedDecisions(f.document, categories, f.proposals, f.source, f.baseline, f.scope);
  for (const id of [category.id, other.id]) {
    const steps = guidedDecisionSteps(
      f.document,
      categories,
      f.proposals,
      f.source,
      f.baseline,
      f.scope,
      undefined,
      undefined,
      id,
    );
    let next = steps.next();
    let decisionsVisited = 0;
    while (!next.done) {
      decisionsVisited++;
      next = steps.next();
    }
    expect(next.value).toEqual(full.filter((group) => group.id === id));
    expect(decisionsVisited).toBe(f.document.categories[id].hashes.length);
  }
});
});

describe("ownerDecisions", () => {
function fixture(hash = 2903198437, name = 'Armorsmith') {
  const f = guidedFixture(),
    category = f.categories[0];
  const record = f.document.categories[category.id];
  category.id = record.id = 'catalog:armor-mod-seasonal';
  const facts = loadManifestFacts();
  const entry = {
    ...category.entries[2],
    hash,
    name,
    manifestFacts: { item: facts.items[hash], version: facts.source.manifestVersion },
  };
  category.entries = [entry];
  record.hashes = [hash];
  record.references = {};
  f.source = compendiumDataSchema.parse({ ...f.source, tabs: [frozen.artifactSource] });
  const decide = () =>
    guidedDecisions(f.document, [category], new Map(), f.source, f.baseline, f.scope)[0];
  return { ...f, category, entry, decide };
}

it('links Armorsmith under BOTH current artifacts with stable multipart headings and styled descriptions', () => {
  const f = fixture(),
    group = f.decide(),
    decision = group.entries[0];
  expect(decision).toMatchObject({
    action: 'link',
    confidence: 'high',
    link: {
      parts: ['Encrypted Data Disk (Renegades)', 'Queensfoil Censer (Wish)'],
    },
  });
  expect(group.unresolved).toBe(0);
  const resolved = resolveCompendiumLink(decision.link!, f.source);
  expect(resolved.status).toBe('ok');
  if (!('row' in resolved)) throw new Error('Missing multipart source');
  expect(sameCell(resolved.row.cell, decision.link!.snapshot)).toBe(true);
  const rows = f.source.tabs[0].rows.filter((r) => r.name === 'Armorsmith');
  for (const row of rows) expect(decision.link!.snapshot.plain).toContain(row.cell.plain);
  expect(decision.link!.snapshot.plain).not.toContain('Kinetic Synthesis\n');
  f.editor.items[f.entry.hash] = {
    hash: f.entry.hash,
    name: f.entry.name,
    categoryId: 'armor-mod-seasonal',
    icon: '',
    inGameDescription: '',
  };
  expect(sharedPerkLabel(f.entry.hash, f.editor, f.source)).toBe(
    'Shared perk — used on: Encrypted Data Disk, Queensfoil Censer',
  );
  // Owner 2026-11-21: a same-name third card in another current artifact section joins the link.
  f.source.tabs[0].rows.push({ ...rows[0], rowIndex: 200, section: 'Unknown' });
  expect(f.decide().entries[0]).toMatchObject({
    action: 'link',
    link: {
      parts: [
        'Encrypted Data Disk (Renegades)',
        'Queensfoil Censer (Wish)',
        'NPA Repulsion Regulator (Deep)',
      ],
    },
  });
});

it('drops the twelve absent plugs without socket parents with the owner-specified reason', () => {
  const hashes = [
    4217417017, 4217417018, 3619040079, 3619040074, 3619040077, 3619040075, 4217417019, 4217417020,
    4217417023, 4217417022, 4217417021, 3619040078,
  ];
  for (const hash of hashes) {
    const facts = loadManifestFacts();
    const f = fixture(hash, facts.items[hash].inventory!.displayName!);
    f.entry.artifactSunset = notCurrentArtifact(f.entry, f.source);
    expect(classifyScope(f.entry, f.category.id)).toBe('artifact-source-absent');
    expect(inScopeCategory(f.category).entries).toHaveLength(0);
    expect(f.decide()).toMatchObject({
      outOfScope: 1,
      unresolved: 0,
      entries: [
        {
          action: 'out-of-scope',
          reason: 'not in a current artifact',
        },
      ],
    });
  }
});


it('preserves the protected Impact, Shock, Gravity owner sample outside the twelve-entry exclusion', () => {
  const f = fixture(3619040072, 'Impact, Shock, Gravity');
  expect(notCurrentArtifact(f.entry, f.source)).toBe(false);
});
});

describe("ownerEvidenceDrift", () => {
it('replays every owner-reviewed styled body across display-only changes and rejects text changes', () => {
  for (const record of Object.values(records.verified)) {
    const f = guidedFixture();
    f.editor.items = fixture.items as unknown as EditorData['items'];
    f.editor.bundle.tooltips = fixture.tooltips as unknown as EditorData['bundle']['tooltips'];
    const source = compendiumDataSchema.parse(fixture.source);
    const item = f.editor.items[record.hash];
    const base = f.editor.bundle.tooltips[record.hash];
    const entry = {
      ...f.categories[0].entries[0],
      hash: record.hash,
      name: item.name,
      category: item.categoryId,
      base,
      next: base,
    };
    for (const tab of source.tabs)
      for (const cell of [...tab.rows, ...(tab.grid ?? [])]) {
        cell.cell.background = '#123456';
        for (const run of cell.cell.runs) run.textAlign = 'center';
      }
    const decide = () => reviewedOwnerDecision(entry, proposalFor(base, f.editor, source), source);
    expect(decide()?.action, record.name).toBe('link');
    if (record.mode === 'armor') {
      const tab = source.tabs.find((t) => t.gid === record.gid)!;
      const matches = tab.rows.filter((r) => r.name === record.rows[0].name);
      expect(matches).toHaveLength(2);
      // Parser keeps the first anchor inside the approved spanning description.
      tab.rows = tab.rows.filter((r) => r !== matches[1]);
      expect(decide()?.action, record.name + ' duplicate removed').toBe('link');
    }
    const tab = source.tabs.find((t) => t.gid === record.gid)!;
    const row = tab.rows.find((r) => r.name === record.rows[0].name)!;
    row.cell = { plain: 'Changed text', runs: [{ text: 'Changed text' }] };
    expect(decide()?.action, record.name + ' text changed').toBe('owner');
    expect(
      reviewedOwnerDecision(
        { ...entry, name: 'Wrong identity' },
        proposalFor(base, f.editor, source),
        source,
      )?.action,
    ).toBe('owner');
  }
});
});
