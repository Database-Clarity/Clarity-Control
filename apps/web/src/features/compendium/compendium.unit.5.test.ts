import fixture from './fixtures/stat-only-census.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { combineCompendiumMatches, type CompendiumCell, type CompendiumData, type CompendiumMatch, resolveCompendiumLink, snapshotCompendium, type Tooltip } from '@clarity/core';
import { compactMatch } from './compactMatches';
import { cellLocation, columnLabel, compendiumSheetId, descriptionCells, linkLocation, matchLocation, regionRange, regionsOf, sectionLabel, sourceHref } from './sourceLocation';
import { attachmentCategory, classifyItem, describesEffect, effectCategory, listingCategoryId } from './itemClassification';
import { loadManifestFacts } from './manifestFacts';
import { navigationGroups } from '../navigation/catalog';
import type { EditorData } from '../../stores/data';
import type { Item } from '../../services/generator';
import { streamInputs } from './streamInputs';
import { compendiumChanges, prepareCompendiumChanges, preparedCompendiumCount } from './tracking';
import { guidedFixture } from '../../../test/guided-fixture';
import { createWorkerBridge } from './workerBridge';
import { receiveWorkerResult, sendWorkerResult, sendWorkerResultYielding, type WorkerReply } from './workerReplies';
import { backgroundDecodePaused, createPaneDecodeGuard } from './paneDecodeActivity';

describe('remembered item classes', () => {
  it('answers again for the same facts, and anew when the text, category, or move changes', () => {
    const facts = loadManifestFacts();
    // A real stat-only part: text, its own category, and a move each change its class.
    const items = Object.entries(facts.items).map(
      ([hash, fact]): Item => ({
        hash: Number(hash),
        name: fact.inventory?.displayName ?? '',
        icon: '',
        categoryId: 'weapon-perk',
        inGameDescription: '',
      }),
    );
    const part = items.find((item) => classifyItem(item)?.ruleId === 'weapon-attachment')!;
    const tooltip = (text: string, categoryId?: string) =>
      ({
        hash: part.hash,
        text: { en: { text } },
        associated: [],
        ...(categoryId && { custom: { name: part.name, categoryId } }),
      }) as unknown as Tooltip;
    const plain = classifyItem(part);
    expect(classifyItem(part)).toBe(plain);
    expect(classifyItem(part, tooltip(' '))).toBe(plain);
    const written = classifyItem(part, tooltip('Has text'));
    expect(written?.ruleId).toBe('attachment-saved-text');
    expect(classifyItem(part, tooltip('Other text'))).toBe(written);
    expect(classifyItem(part, tooltip('Has text', attachmentCategory))?.categoryId).toBe(
      attachmentCategory,
    );
    expect(classifyItem(part, tooltip('', effectCategory))?.categoryId).toBe(effectCategory);
    const moves = { [part.hash]: { inactive: true } } as unknown as Parameters<
      typeof classifyItem
    >[2];
    expect(classifyItem(part, undefined, moves)?.ruleId).toBe('maintainer-inactive');
    expect(classifyItem(part)).toEqual(plain);
  });
});

describe("sourceLocation", () => {
const cell = (plain: string) => ({ plain, runs: [{ text: plain }] });

const row = (name: string, anchor?: { row: number; col: number }) => ({
  name,
  nameNorm: name.toLowerCase(),
  rowIndex: anchor?.row ?? 5,
  section: 'Raid Specific',
  anchor,
  cell: cell(name),
});


describe('A1 ranges', () => {
  it('labels columns past Z', () => {
    expect([0, 25, 26, 27, 51, 52, 701, 702].map(columnLabel)).toEqual([
      'A',
      'Z',
      'AA',
      'AB',
      'AZ',
      'BA',
      'ZZ',
      'AAA',
    ]);
  });

  it('writes a single cell and a rectangle', () => {
    expect(regionRange({ row: 12, col: 2, rows: 1, cols: 1 })).toBe('C12');
    expect(regionRange({ row: 12, col: 2, rows: 3, cols: 3 })).toBe('C12:E14');
  });

  it('merges adjacent cells into rectangles and keeps separate regions in order', () => {
    expect(
      regionsOf([
        { row: 12, col: 2 },
        { row: 12, col: 3 },
        { row: 13, col: 2 },
        { row: 13, col: 3 },
        { row: 20, col: 0 },
      ]).map(regionRange),
    ).toEqual(['C12:D13', 'A20']);
  });

  it('expands merged-cell spans', () => {
    expect(regionsOf([{ row: 4, col: 1, rows: 2, cols: 3 }]).map(regionRange)).toEqual(['B4:D5']);
  });
});


describe('source labels and links', () => {
  const tab = {
    gid: '77',
    name: 'Armor Mods',
    rows: [],
    grid: [
      { row: 12, col: 0, cell: cell('Mod') },
      { row: 12, col: 2, rowSpan: 1, colSpan: 3, cell: cell('x') },
    ],
  };
  const source: CompendiumData = { fetchedAt: '2026-11-01T00:00:00Z', tabs: [tab] };

  it('labels the description cells, not the name, using the loaded grid when the match is compact', () => {
    const match = {
      tab: { ...tab, grid: undefined },
      row: { ...row('Mod', { row: 12, col: 0 }), cell: cell('x') },
    } as CompendiumMatch;
    const location = matchLocation(match, source);
    expect(location.label).toBe('Armor Mods · Raid Specific · C12:E12');
    expect(location.href).toBe(
      `https://docs.google.com/spreadsheets/d/${compendiumSheetId}/edit#gid=77&range=C12%3AE12`,
    );
  });

  it('lists several description regions in order and opens the first', () => {
    const match = {
      tab: { ...tab, grid: undefined },
      row: row('Mod', { row: 12, col: 0 }),
      cells: [
        { dRow: 0, dCol: 0 },
        { dRow: 0, dCol: 1 },
        { dRow: 8, dCol: 0 },
      ],
    } as CompendiumMatch;
    const location = matchLocation(match);
    expect(location.range).toBe('A12:B12, A20');
    expect(location.href).toContain('range=A12%3AB12');
  });

  it('falls back to the row number when the row has no anchor', () => {
    const match = { tab, row: row('Mod') } as CompendiumMatch;
    expect(matchLocation(match).range).toBe('5:5');
  });

  it('describes a saved link by its own anchor and tab name', () => {
    const location = linkLocation(
      { gid: '77', section: 'Seasonal', sourceAnchor: { row: 12, col: 2 } },
      source,
    );
    expect(location.label).toBe('Armor Mods · Seasonal · C12:E12');
    expect(sourceHref('9')).toBe(
      `https://docs.google.com/spreadsheets/d/${compendiumSheetId}/edit#gid=9`,
    );
  });

  it("lists a saved link's regions in order and expands merged cells", () => {
    const location = linkLocation(
      {
        gid: '77',
        sourceAnchor: { row: 12, col: 2 },
        cells: [
          { dRow: 0, dCol: 0 },
          { dRow: 3, dCol: -2 },
          { dRow: 4, dCol: -2 },
        ],
      },
      {
        ...source,
        tabs: [
          {
            ...tab,
            grid: [
              ...tab.grid,
              { row: 15, col: 0, cell: cell('a') },
              { row: 16, col: 0, cell: cell('b') },
            ],
          },
        ],
      },
    );
    expect(location.range).toBe('C12:E12, A15:A16');
    expect(location.label).toBe('Armor Mods · C12:E12, A15:A16');
    expect(location.href).toContain('gid=77&range=C12%3AE12');
    expect(location.unknown).toBeUndefined();
  });

  it('says the position is unknown without inventing a range', () => {
    const old = linkLocation({ gid: '77', section: 'Seasonal' }, source);
    expect(old.range).toBeUndefined();
    expect(old.unknown).toBe(true);
    expect(old.label).toBe('Armor Mods · Seasonal · position unknown');
    expect(old.href).toBe(sourceHref('77'));

    const stale = linkLocation({ gid: '77', sourceAnchor: { row: 12, col: 2 } }, source, {
      stale: true,
    });
    expect(stale.label).toBe('Armor Mods · position unknown');
    expect(stale.href).not.toContain('range=');
  });

  it('never shows a raw gid as the tab name', () => {
    expect(linkLocation({ gid: '123456' }, source).tab).toBe('Removed sheet tab');
    expect(linkLocation({ gid: '123456' }).tab).toBe('Sheet tab');
    expect(linkLocation({ gid: '123456' }).label).not.toContain('123456');
  });

  it('labels one sheet cell by its A1 address', () => {
    const location = cellLocation(tab, { row: 14, col: 27, rows: 2, cols: 1 });
    expect(location.label).toBe('Armor Mods · AB14:AB15');
    expect(location.href).toContain('range=AB14%3AAB15');
  });

  it('names only the start of a paragraph-long section', () => {
    const prose =
      'Enhanced Weapon Mods are equippable only on Tier 4 and Tier 5 Weapons. They also cost more.';
    const location = linkLocation(
      {
        gid: '77',
        section: prose,
        sourceAnchor: { row: 12, col: 2 },
        cells: [{ dRow: 0, dCol: 0 }],
      },
      source,
    );
    expect(location.section!.length).toBeLessThanOrEqual(40);
    expect(location.section!.endsWith('…')).toBe(true);
    expect(location.label).toBe(`Armor Mods · ${location.section} · C12:E12`);
    expect(sectionLabel('  Raid   Specific ')).toBe('Raid Specific');
  });

  it('finds description cells merged down from the row above, in reading order', () => {
    const sheet = {
      gid: '9',
      name: 'Arc',
      rows: [],
      grid: [
        { row: 35, col: 13, rowSpan: 2, cell: cell('Cooldown') },
        { row: 36, col: 1, cell: cell('Touch of Thunder') },
        { row: 36, col: 3, colSpan: 10, cell: cell('Explodes again') },
      ],
    };
    const text = ['Explodes again', 'Cooldown'].join(String.fromCharCode(10));
    const cells = descriptionCells(sheet, { row: 36, col: 1 }, text);
    expect(cells!.map(regionRange)).toEqual(['D36:M36', 'N35:N36']);
    // Unproven text never borrows the name cell: the row is named instead.
    expect(descriptionCells(sheet, { row: 36, col: 1 }, 'Other text')).toBeUndefined();
    const match = {
      tab: sheet,
      row: { ...row('Touch of Thunder', { row: 36, col: 1 }), cell: cell('Other') },
    };
    expect(matchLocation(match as CompendiumMatch).range).toBe('36:36');
  });

  it('treats a saved anchor whose name cell changed as position unknown', () => {
    const renamed = linkLocation(
      {
        gid: '77',
        rowKey: 'Old name',
        sourceAnchor: { row: 12, col: 0 },
        cells: [{ dRow: 0, dCol: 2 }],
      },
      source,
    );
    expect(renamed.unknown).toBe(true);
    expect(renamed.href).not.toContain('range=');
    const same = linkLocation(
      {
        gid: '77',
        rowKey: 'Mod',
        sourceAnchor: { row: 12, col: 0 },
        cells: [{ dRow: 0, dCol: 2 }],
      },
      source,
    );
    expect(same.range).toBe('C12:E12');
  });

  it('names each part of a multipart excerpt by its own description cells', () => {
    const part = (rowIndex: number, plain: string) => ({
      ...row('Mod', { row: rowIndex, col: 0 }),
      rowIndex,
      cell: cell(plain),
    });
    const sheet = {
      gid: '5',
      name: 'Cards',
      rows: [part(20, 'Second'), part(12, 'First')],
      grid: [
        { row: 12, col: 0, cell: cell('Mod') },
        { row: 12, col: 2, colSpan: 4, cell: cell('First') },
        { row: 20, col: 0, cell: cell('Mod') },
        { row: 20, col: 2, colSpan: 4, cell: cell('Second') },
      ],
    };
    const match = compactMatch(
      combineCompendiumMatches(sheet.rows.map((row) => ({ tab: sheet, row })))!,
    );
    expect(match.componentRows?.map((part) => part.rowIndex)).toEqual([12, 20]);
    expect(snapshotCompendium(match)).not.toHaveProperty('componentRows');
    expect(matchLocation(match, { fetchedAt: '', tabs: [sheet] }).range).toBe('C12:F12, C20:F20');
  });

  it('treats a saved selection whose description cell was deleted as position unknown', () => {
    const gone = linkLocation(
      {
        gid: '77',
        rowKey: 'Mod',
        sourceAnchor: { row: 12, col: 0 },
        cells: [{ dRow: 0, dCol: 9 }],
      },
      source,
    );
    expect(gone.unknown).toBe(true);
    expect(gone.href).not.toContain('range=');
  });

  it('names only the parts of one section category, never a same-named row of another', () => {
    const part = (rowIndex: number, plain: string, section: string) => ({
      ...row('Rampage', { row: rowIndex, col: 0 }),
      rowIndex,
      section,
      cell: cell(plain),
    });
    const sheet = {
      gid: '1662574278', // Weapon Perks: Intrinsic Traits (frame) vs Weapon Traits (trait)
      name: 'Weapon Perks',
      rows: [
        part(12, 'First', 'Intrinsic Traits'),
        part(20, 'Second', 'Intrinsic Traits'),
        part(30, 'Other', 'Weapon Traits'),
      ],
      grid: [12, 20, 30].flatMap((r, i) => [
        { row: r, col: 0, cell: cell('Rampage') },
        { row: r, col: 2, cell: cell(['First', 'Second', 'Other'][i]) },
      ]),
    };
    const source = { fetchedAt: '', tabs: [sheet] };
    const link = {
      ...snapshotCompendium({ tab: sheet, row: sheet.rows[0] }),
      snapshot: cell('Old'),
    };
    const resolved = resolveCompendiumLink(link, source);
    if (!('row' in resolved)) throw new Error('Expected resolved multipart match');
    const match = compactMatch(resolved);
    expect(match.componentRows?.map((part) => part.rowIndex)).toEqual([12, 20]);
    expect(matchLocation(match, source).range).toBe('C12, C20');
    // Missing provenance (including old worker caches) never triggers reconstruction.
    expect(matchLocation({ ...match, componentRows: undefined }, source).unknown).toBe(true);
    expect(matchLocation({ ...match, parts: ['A', 'B', 'C'] }, source).unknown).toBe(true);
  });

  it('uses resolver provenance rather than an uncategorized same-name leading substring (F1)', () => {
    const sheet = {
      gid: '1662574278',
      name: 'Weapon Perks',
      rows: [
        [12, 'Intrinsic Traits', 'First'],
        [15, 'Unclassified', 'Second\nUnrelated body'],
        [20, 'Intrinsic Traits', 'Second'],
        [30, 'Weapon Traits', 'Other'],
      ].map(([rowIndex, section, plain]) => ({
        ...row('Rampage', { row: Number(rowIndex), col: 0 }),
        section: String(section),
        cell: cell(String(plain)),
      })),
      grid: [] as NonNullable<CompendiumMatch['tab']['grid']>,
    };
    sheet.grid = sheet.rows.flatMap((part) => [
      { ...part.anchor!, cell: cell('Rampage') },
      { row: part.rowIndex, col: 2, cell: part.cell },
    ]);
    const source = { fetchedAt: '', tabs: [sheet] };
    const resolved = resolveCompendiumLink(
      { ...snapshotCompendium({ tab: sheet, row: sheet.rows[0] }), snapshot: cell('Old') },
      source,
    );
    if (!('row' in resolved)) throw new Error('Expected resolved multipart match');
    const match = structuredClone(compactMatch(resolved));
    expect(match.parts).toHaveLength(2);
    expect(match.componentRows?.map((part) => part.rowIndex)).toEqual([12, 20]);
    expect(matchLocation(match, source).range).toBe('C12, C20');
    expect(matchLocation(match, source).href).toContain('range=C12');
    // Stale or unavailable source cannot silently supply a different physical component.
    const changed = structuredClone(source);
    changed.tabs[0].rows[2].cell = cell('New content');
    for (const unavailable of [
      changed,
      { ...source, tabs: [] },
      { ...source, tabs: [{ ...sheet, grid: undefined }] },
    ]) {
      const location = matchLocation(match, unavailable);
      expect(location.unknown).toBe(true);
      expect(location.href).toBe(sourceHref(sheet.gid));
    }
    expect(matchLocation(match).unknown).toBe(true); // compact worker result, no loaded grid
  });
});
});

describe("statOnlyListing", () => {
// Real records from the live catalogue (owner 2026-11-11: Balanced Tang and Combat Sights were
// listed as Stat-only Parts although they are effect perks of their exotic weapons).
const items = fixture.items as unknown as Record<string, Item>;

const expected = fixture.expected as Record<
  string,
  { before: string; listed: string; ruleId: string; excluded: boolean; group: string }
>;

const saved = (hash: number): Tooltip => ({
  hash,
  text: fixture.savedText.includes(hash)
    ? { en: { text: 'Saved text', updatedAt: '2026-11-11T00:00:00Z', updatedBy: 'fixture' } }
    : {},
  associated: [],
});

const listed = (hash: number, tooltip = saved(hash)) =>
  listingCategoryId(items[hash], classifyItem(items[hash], tooltip));


it('keeps census listings while superseding exotic part tooltip scope', () => {
  for (const [hash, want] of Object.entries(expected)) {
    const c = classifyItem(items[hash], saved(Number(hash)));
    expect(listed(Number(hash)), items[hash].name).toBe(want.listed);
    expect({ ruleId: c?.ruleId, excluded: c?.excluded }, items[hash].name).toEqual({
      ruleId:
        want.ruleId === 'manifest-weapon-stat' && fixture.savedText.includes(Number(hash))
          ? 'exotic-part-no-weapon-row'
          : want.ruleId,
      excluded:
        want.ruleId === 'manifest-weapon-stat' && fixture.savedText.includes(Number(hash))
          ? false
          : want.excluded,
    });
  }
  const groups = Object.values(expected).reduce<Record<string, number>>((n, e) => {
    n[e.group] = (n[e.group] ?? 0) + 1;
    return n;
  }, {});
  expect(groups).toEqual({ moved: 17, unchanged: 20, 'owner-kept': 7 });
});


it('keeps exotic weapon parts under their weapon, also with an editor category override', () => {
  for (const hash of [3514694513, 1408087974]) {
    const item = items[hash];
    expect(item.categoryId).toBe('weapon-perk-exotic');
    // Saved text supersedes the historic stat-only exception and needs source review.
    expect(classifyItem(item, saved(hash))).toMatchObject({
      categoryId: effectCategory,
      ruleId: 'exotic-part-no-weapon-row',
      excluded: false,
    });
    // ...but the finder lists it with its weapon, never in Stat-only Parts or Parts with Effects.
    expect(listed(hash)).toBe('weapon-perk-exotic');
    for (const categoryId of [attachmentCategory, effectCategory])
      expect(listed(hash, { ...saved(hash), custom: { name: item.name, categoryId } })).toBe(
        'weapon-perk-exotic',
      );
  }
  const data = {
    categories: [
      { id: 'weapon-perk-exotic', label: 'Exotic Weapon Parts', group: 'Weapons', order: 152 },
    ],
    items,
    aliases: {},
    bundle: { tooltips: { 3514694513: saved(3514694513), 1408087974: saved(1408087974) } },
  } as unknown as EditorData;
  const sections = navigationGroups(data, '').flatMap((group) => group.sections);
  const section = (id: string) => sections.find((s) => s.id === id)?.items.map((i) => i.hash);
  expect(section('exotic-weapons')).toEqual(expect.arrayContaining([3514694513, 1408087974]));
  expect(section(attachmentCategory)).not.toContain(3514694513);
  expect(section(attachmentCategory)).not.toContain(1408087974);
  expect(items[3514694513].itemName).toBe('Praxic Blade');
  expect(items[1408087974].itemName).toBe('The Queenbreaker');
});


it('never infers stat-only for manifest effect wording (Phase Magazine)', () => {
  const facts = loadManifestFacts();
  const phase = items[830282363];
  expect(describesEffect(facts.items[830282363].inventory!.description ?? '')).toBe(true);
  expect(classifyItem(phase)).toMatchObject({
    categoryId: effectCategory,
    ruleId: 'attachment-evidence-needed',
    excluded: false,
  });
  // Stat wording and flavour lead-ins of the genuinely stat-only spot list never count as effects.
  for (const [hash, want] of Object.entries(expected))
    if (want.group === 'unchanged')
      expect(
        describesEffect(facts.items[hash].inventory!.description ?? ''),
        items[hash].name,
      ).toBe(false);
});


it('never lists a manifest stat-only part with tooltip text as stat-only', () => {
  const rod = items[5699512];
  const text: Tooltip = {
    ...saved(5699512),
    text: { en: { text: 'Text', updatedAt: '2026-11-11T00:00:00Z', updatedBy: 'fixture' } },
  };
  expect(classifyItem(rod, saved(5699512))).toMatchObject({
    categoryId: attachmentCategory,
    ruleId: 'weapon-attachment',
  });
  expect(classifyItem(rod, text)).toMatchObject({
    categoryId: effectCategory,
    ruleId: 'attachment-saved-text',
    excluded: false,
    priority: 'required',
  });
  // An editor can still demote it explicitly; owner decisions are never overridden by text.
  expect(
    classifyItem(rod, { ...text, custom: { name: rod.name, categoryId: attachmentCategory } }),
  ).toMatchObject({ categoryId: attachmentCategory, origin: 'editor' });
  const honed = items[2827049491];
  expect(
    classifyItem(honed, {
      ...saved(2827049491),
      text: { en: { text: 'Text', updatedAt: '2026-11-11T00:00:00Z', updatedBy: 'fixture' } },
    }),
  ).toMatchObject({ categoryId: attachmentCategory, origin: 'owner' });
});
});

describe("streamInputs", () => {
it('transfers bounded UTF-8 chunks without changing JSON model content', async () => {
  const value = {
    empty: undefined,
    rows: Array.from({ length: 2000 }, (_, index) => ({
      index,
      text: 'One\nTwo 😀',
      optional: undefined,
    })),
    values: [undefined, null, true],
  };
  const chunks: Uint8Array[] = [];
  await streamInputs(
    value,
    (bytes) => chunks.push(new Uint8Array(bytes)),
    () => false,
  );
  expect(chunks.length).toBeGreaterThan(1);
  expect(Math.max(...chunks.map((chunk) => chunk.byteLength))).toBeLessThan(34_000);
  const decoder = new TextDecoder();
  const text =
    chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join('') + decoder.decode();
  expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(value)));
});


it('keeps oversized multilingual records in bounded byte transfers without corrupting Unicode', async () => {
  const value = { record: { text: '🠚日本語😀'.repeat(12000), optional: undefined } };
  const chunks: Uint8Array[] = [];
  await streamInputs(
    value,
    (buffer) => chunks.push(new Uint8Array(buffer)),
    () => false,
  );
  expect(Math.max(...chunks.map((chunk) => chunk.byteLength))).toBeLessThanOrEqual(32_768);
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual(JSON.parse(JSON.stringify(value)));
});


it('stops a superseded input stream before transferring another chunk', async () => {
  let count = 0;
  await expect(
    streamInputs(
      Array.from({ length: 10000 }, () => 'row'.repeat(30)),
      () => count++,
      () => count > 0,
    ),
  ).rejects.toThrow('inputs changed');
  expect(count).toBe(1);
});
});

describe("tracking", () => {
const cell = { plain: 'text', runs: [{ text: 'text', color: '#6fa8dc' }] };

const data: CompendiumData = {
  fetchedAt: '2026-10-27T00:00:00Z',
  tabs: [
    {
      gid: '1',
      name: 'Weapon Perks',
      rows: [{ name: 'Test', nameNorm: 'test', rowIndex: 1, cell }],
    },
  ],
};

const tooltip = (
  hash: number,
  snapshot: CompendiumCell = cell,
  date = '2026-10-01T00:00:00Z',
): Tooltip => ({
  hash,
  text: {},
  associated: [],
  compendium: { gid: '1', rowKey: 'Test', snapshot, snapshotAt: date },
});

it('lists style/text changes and relinks distinctly, newest snapshots first, without unlinked/equal rows', () => {
  const missing = {
    ...tooltip(3),
    compendium: {
      ...tooltip(3).compendium!,
      rowKey: 'Gone',
      snapshot: { plain: 'unrelated', runs: [{ text: 'unrelated' }] },
    },
  };
  const { editor } = guidedFixture();
  editor.bundle.tooltips = {
    1: tooltip(1),
    2: tooltip(
      2,
      { plain: 'text', runs: [{ text: 'text', color: '#dd7e6b' }] },
      '2026-10-26T00:00:00Z',
    ),
    3: missing,
    4: { hash: 4, text: {}, associated: [] },
  };
  const result = compendiumChanges(editor, data);
  expect(result.map((entry) => [entry.hash, entry.resolution.status])).toEqual([
    [2, 'changed'],
    [3, 'missing'],
  ]);
});


it('prepares the same cached changes in later tasks and cancels superseded work', async () => {
  vi.useFakeTimers();
  try {
    const { editor } = guidedFixture();
    editor.bundle.tooltips = {
      1: tooltip(1),
      2: tooltip(2, { plain: 'Different', runs: [{ text: 'Different' }] }),
    };
    const ready = vi.fn();
    const failed = vi.fn();
    const cancel = prepareCompendiumChanges(editor, data, ready, failed);
    expect(preparedCompendiumCount(editor, data)).toBeUndefined();
    cancel();
    await vi.runAllTimersAsync();
    expect(ready).not.toHaveBeenCalled();
    expect(preparedCompendiumCount(editor, data)).toBeUndefined();

    prepareCompendiumChanges(editor, data, ready, failed);
    await vi.runAllTimersAsync();
    expect(ready).toHaveBeenCalledOnce();
    expect(failed).not.toHaveBeenCalled();
    expect(preparedCompendiumCount(editor, data)).toBe(1);
    expect(compendiumChanges(editor, data).map(({ hash }) => hash)).toEqual([2]);
  } finally {
    vi.useRealTimers();
  }
});
});

describe("workerBridge", () => {
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});


it('holds background decode while the editor is typed in, keeps priority, and resumes after quiet', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const listeners = new Map<string, EventListener>();
  class FakeElement {
    constructor(readonly editor: boolean) {}
    closest(selector: string) {
      return selector === '.cm-content' && this.editor ? this : null;
    }
  }
  vi.stubGlobal('Element', FakeElement);
  vi.stubGlobal('document', {
    addEventListener: (name: string, listener: EventListener) => listeners.set(name, listener),
  });
  const idle: IdleRequestCallback[] = [];
  vi.stubGlobal('scheduler', undefined);
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => idle.push(callback));
  const deadline = { timeRemaining: () => 50, didTimeout: false };
  const drain = () => {
    while (idle.length) idle.shift()!(deadline);
  };
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  const bridge = createWorkerBridge(worker);
  try {
    const type = (editor: boolean) =>
      listeners.get('beforeinput')!({ target: new FakeElement(editor) } as unknown as Event);
    // Input outside the editor (search fields, dialogs) never holds the prefetch.
    type(false);
    expect(backgroundDecodePaused()).toBe(false);
    const background = bridge.request({ input: {} });
    const published = vi.fn();
    void background.then(published);
    type(true);
    worker.onmessage!.call(worker, { data: { id: 1, value: 'background' } } as MessageEvent);
    drain();
    await Promise.resolve();
    expect(published).not.toHaveBeenCalled();
    const priority = bridge.request({ priority: { hash: 5 } });
    worker.onmessage!.call(worker, { data: { id: 2, value: 'pane' } } as MessageEvent);
    drain();
    expect(await priority).toBe('pane');
    // Each key moves the quiet deadline; the burst holds until 300 ms after its last key.
    vi.advanceTimersByTime(200);
    type(true);
    vi.advanceTimersByTime(299);
    drain();
    await Promise.resolve();
    expect(published).not.toHaveBeenCalled();
    expect(backgroundDecodePaused()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(backgroundDecodePaused()).toBe(false);
    drain();
    expect(await background).toBe('background');
  } finally {
    bridge.dispose();
    vi.useRealTimers();
  }
});


it('pauses an active background graph while a pane opens, without blocking its priority reply', async () => {
  const idle: IdleRequestCallback[] = [];
  vi.stubGlobal('scheduler', undefined);
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => false } });
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    idle.push(callback);
    return idle.length;
  });
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.5));
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  const bridge = createWorkerBridge(worker),
    guard = createPaneDecodeGuard();
  const shared = { text: 'shared' };
  const catalog = {
    rows: Array.from({ length: 4000 }, (_, hash) => ({ hash, cell: shared })),
    shared,
  };
  const background = bridge.request<typeof catalog>({ input: {} });
  const published = vi.fn();
  void background.then(published);
  sendWorkerResult((data) => worker.onmessage!.call(worker, { data } as MessageEvent), 1, catalog);
  const deadline = { timeRemaining: () => 50, didTimeout: false };
  idle.shift()!(deadline);
  await Promise.resolve();
  expect(published).not.toHaveBeenCalled();
  guard.begin(5);
  try {
    while (idle.length) idle.shift()!(deadline);
    expect(published).not.toHaveBeenCalled();
    const priority = bridge.request({ priority: { hash: 5 } });
    worker.onmessage!.call(worker, { data: { id: 2, value: 'pane' } } as MessageEvent);
    while (idle.length) idle.shift()!(deadline);
    expect(await priority).toBe('pane');
    expect(published).not.toHaveBeenCalled();
    guard.dispose();
    while (idle.length) idle.shift()!(deadline);
    const result = await background;
    expect(result).toEqual(catalog);
    expect(result.rows[3999].cell).toBe(result.shared);
  } finally {
    guard.dispose();
    bridge.dispose();
  }
});


it('does not emit per-chunk instrumentation in production', async () => {
  vi.stubEnv('DEV', false);
  const idle: IdleRequestCallback[] = [];
  vi.stubGlobal('scheduler', undefined);
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    idle.push(callback);
    return idle.length;
  });
  const mark = vi.spyOn(performance, 'mark'),
    measure = vi.spyOn(performance, 'measure');
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  const bridge = createWorkerBridge(worker);
  const pending = bridge.request({ priority: { hash: 5 } });
  worker.onmessage!.call(worker, { data: { id: 1, value: 'pane' } } as MessageEvent);
  while (idle.length) idle.shift()!({ timeRemaining: () => 50, didTimeout: false });
  expect(await pending).toBe('pane');
  expect(mark).not.toHaveBeenCalled();
  expect(measure).not.toHaveBeenCalled();
  bridge.dispose();
});


it('queues transferred results without decoding on message delivery or during input', async () => {
  const idle: IdleRequestCallback[] = [];
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    idle.push(callback);
    return idle.length;
  });
  let busy = true;
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => busy } });
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  const bridge = createWorkerBridge(worker);
  const value = { rows: Array.from({ length: 2000 }, (_, i) => ({ hash: i, text: `Name ${i}` })) };
  const pending = bridge.request<typeof value>({ load: { url: 'synthetic' } });
  let published = false;
  void pending.then(() => {
    published = true;
  });
  sendWorkerResult((data) => worker.onmessage!.call(worker, { data } as MessageEvent), 1, value);
  await Promise.resolve();
  expect(published).toBe(false);
  const deadline = { timeRemaining: () => 50, didTimeout: false };
  idle.shift()!(deadline);
  await Promise.resolve();
  expect(published).toBe(false);
  busy = false;
  for (let i = 0; idle.length && i < 10000; i++) idle.shift()!(deadline);
  expect(await pending).toEqual(value);
});


it('preempts a partially decoded catalog for the selected entry, then resumes its graph intact', async () => {
  const idle: IdleRequestCallback[] = [];
  vi.stubGlobal('scheduler', undefined);
  vi.stubGlobal('navigator', { scheduling: { isInputPending: () => false } });
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    idle.push(callback);
    return idle.length;
  });
  let clock = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 0.5));
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  const bridge = createWorkerBridge(worker);
  const order: string[] = [];
  const cell = { plain: 'Shared cell', runs: [{ text: 'Shared cell' }] };
  const catalog = { rows: Array.from({ length: 4000 }, (_, hash) => ({ hash, cell })), cell };
  const background = bridge.request<typeof catalog>({ input: {} }).then((value) => {
    order.push('catalog');
    return value;
  });
  const emit = (id: number, value: unknown) =>
    sendWorkerResult((data) => worker.onmessage!.call(worker, { data } as MessageEvent), id, value);
  emit(1, catalog);
  const deadline = { timeRemaining: () => 50, didTimeout: false };
  idle.shift()!(deadline);
  expect(order).toEqual([]);
  const priority = bridge.request({ priority: { hash: 100 } }).then((value) => {
    order.push('pane');
    return value;
  });
  worker.onmessage!.call(worker, {
    data: structuredClone({ id: 2, value: new Map([[100, cell]]) }),
  } as MessageEvent);
  for (let i = 0; idle.length && i < 10000; i++) {
    idle.shift()!(deadline);
    await Promise.resolve();
  }
  expect(order).toEqual(['pane', 'catalog']);
  expect(await priority).toEqual(new Map([[100, cell]]));
  const complete = await background;
  expect(complete).toEqual(catalog);
  expect(complete.rows[3999].cell).toBe(complete.cell);
});


it('rejects an owner that was cancelled while its result was queued', async () => {
  const idle: IdleRequestCallback[] = [];
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    idle.push(callback);
    return idle.length;
  });
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  const bridge = createWorkerBridge(worker),
    owner = {};
  const progress = vi.fn();
  const pending = bridge.request({ input: {} }, owner, progress);
  const matches = new Map([[1, 'source']]);
  sendWorkerResult(
    (data) => worker.onmessage!.call(worker, { data } as MessageEvent),
    1,
    { matches },
    matches,
  );
  bridge.cancel(owner);
  await expect(pending).rejects.toThrow('inputs changed');
  for (let i = 0; idle.length && i < 10000; i++)
    idle.shift()!({ timeRemaining: () => 50, didTimeout: false });
  expect(progress).not.toHaveBeenCalled();
});
});

describe("workerReplies", () => {
it('accepts a selected native-clone value without entering the graph decoder', () => {
  const cell = { plain: 'Selected', runs: [{ text: 'Selected', bold: true }] };
  const value = { matches: new Map([[123, cell]]), snapshot: cell, optional: undefined };
  const receive = receiveWorkerResult();
  const steps = receive.steps(structuredClone({ id: 1, value }));
  const result = steps.next();
  expect(result.done).toBe(true);
  expect(result.value).toEqual({ done: true, value });
  if (!result.done || !result.value.done) throw Error('Selected value was not ready');
  const selected = result.value.value as typeof value;
  expect(selected.matches.get(123)).toBe(selected.snapshot);
  expect(Object.hasOwn(selected, 'optional')).toBe(true);
  expect(receive({ id: 2, value: undefined })).toEqual({ done: true, value: undefined });
});


it('yields background encoding without changing partial matches or shared graph identities', async () => {
  let time = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => ++time);
  const shared = { plain: 'Current row', runs: [{ text: 'Current row', bold: true }] };
  const matches = new Map([[100, shared]]);
  const model = { matches, entries: Array.from({ length: 4000 }, (_, hash) => ({ hash, shared })) };
  const receive = receiveWorkerResult();
  let partial: unknown,
    full: typeof model | undefined,
    yields = 0;
  try {
    await sendWorkerResultYielding(
      (reply) => {
        const result = receive(structuredClone(reply));
        if (result.done) full = result.value as typeof model;
        else if ('partial' in result) partial = result.partial;
      },
      1,
      model,
      matches,
      async () => {
        yields++;
      },
    );
    expect(yields).toBeGreaterThan(1);
    expect(partial).toEqual(matches);
    expect(full).toEqual(model);
    expect(full!.matches).toBe(partial);
    expect(full!.entries[3999].shared).toBe(full!.matches.get(100));
  } finally {
    clock.mockRestore();
  }
});


it('batches rich results while preserving maps, undefined values and shared cell identity', () => {
  const cell = { plain: 'Styled\ncell', runs: [{ text: 'Styled\ncell', bold: true }] };
  const original = {
    matches: new Map([[123, cell]]),
    snapshot: cell,
    optional: undefined,
    rows: Array.from({ length: 4000 }, (_, i) => ({ hash: i, name: `Entry ${i}`, cell })),
  };
  const replies: WorkerReply[] = [];
  sendWorkerResult((reply) => replies.push(structuredClone(reply)), 7, original);
  expect(replies).toHaveLength(1);
  expect(replies[0].buffer).toBeInstanceOf(ArrayBuffer);
  expect(replies[0].sizes!.length).toBeGreaterThan(3);
  const receive = receiveWorkerResult();
  let decoded: typeof original | undefined;
  for (const reply of replies) {
    const result = receive(reply);
    if (result.done) decoded = result.value as typeof original;
  }
  expect(decoded).toEqual(original);
  expect(decoded!.matches.get(123)).toBe(decoded!.snapshot);
  expect(decoded!.rows[3999].cell).toBe(decoded!.snapshot);
  expect(Object.hasOwn(decoded!, 'optional')).toBe(true);
});


it('preserves a JSON __proto__ key as data without changing object prototypes', () => {
  const receive = receiveWorkerResult();
  let value: unknown;
  sendWorkerResult(
    (reply) => {
      const result = receive(reply);
      if (result.done) value = result.value;
    },
    1,
    JSON.parse('{"__proto__":{"field":"data"}}'),
  );
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
  expect(Object.hasOwn(value as object, '__proto__')).toBe(true);
});


it('delivers validated matches before the review model without breaking shared identities', () => {
  const matches = new Map([
    [12, { cell: { plain: 'Styled', runs: [{ text: 'Styled', bold: true }] } }],
  ]);
  const model = {
    matches,
    entries: Array.from({ length: 4000 }, (_, hash) => ({ hash, text: `Review ${hash}` })),
  };
  const receive = receiveWorkerResult();
  let early: unknown;
  let full: typeof model | undefined;
  let chunksAfterEarly = 0;
  sendWorkerResult(
    (reply) => {
      if (early && reply.buffer) chunksAfterEarly++;
      const decoded = receive(structuredClone(reply));
      if (decoded.done) full = decoded.value as typeof model;
      else if ('partial' in decoded) early = decoded.partial;
    },
    8,
    model,
    matches,
  );
  expect(early).toEqual(matches);
  expect(chunksAfterEarly).toBeGreaterThan(0);
  expect(full).toEqual(model);
  expect(full!.matches).toBe(early);
});


it('yields within large containers and preserves prototype-like keys as ordinary data', () => {
  const object = JSON.parse('{"__proto__":{"safe":true}}');
  for (let i = 0; i < 500; i++) object[`field${i}`] = i;
  const value = {
    object,
    list: Array.from({ length: 15000 }, (_, i) => i),
    map: new Map(Array.from({ length: 1000 }, (_, i) => [i, `Value ${i}`])),
  };
  const receiver = receiveWorkerResult();
  let decoded: typeof value | undefined;
  let yields = 0;
  sendWorkerResult(
    (reply) => {
      const steps = receiver.steps(reply);
      let next = steps.next();
      while (!next.done) {
        yields++;
        next = steps.next();
      }
      if (next.value.done) decoded = next.value.value as typeof value;
    },
    9,
    value,
  );
  expect(yields).toBeGreaterThan(15000);
  expect(decoded).toEqual(value);
  expect(Object.getPrototypeOf(decoded!.object)).toBe(Object.prototype);
  expect(Object.hasOwn(decoded!.object, '__proto__')).toBe(true);
});
});
