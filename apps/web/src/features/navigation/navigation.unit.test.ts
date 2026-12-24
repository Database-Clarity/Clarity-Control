import { afterEach, describe, expect, it, vi } from 'vitest';
import { showcaseCategory, showcaseName, showcaseTooltipHash, type Tooltip } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { armorStatCategory, classifyItem } from '../compendium/itemClassification';
import { activityDisplay } from '../../services/activityLabels';
import { categoryDisplay } from '../../services/categoryLabels';
import { categorySchema, type Category } from '../../services/generatorSchema';
import { classifiedCategory, exoticWeaponsCategory, finderCategoryId, groupedSection, itemFor, navigationGroups } from './catalog';
import { groupIcon } from './groupIcons';
import { links, visibleLinks, workspaceMenu, workspacePath } from './links';
import { warmStepIcons } from './stepIcons';
import { createStepping, createWheelStepper, type Entry, parseScope, resolvePlace, scopeValue, stepTarget, tooltipPath, wheelStep } from './stepping';
import { SWIPE_DISTANCE, SWIPE_DURATION, SWIPE_EDGE, SWIPE_RATIO, swipeStep } from './swipeStep';

describe("catalog.groups", () => {
const item = (hash: number, name: string, categoryId: string, extra = {}) => ({
  hash,
  name,
  icon: '',
  categoryId,
  inGameDescription: '',
  ...extra,
});

const weapon = (hash: number, name: string) => ({
  itemHash: hash,
  itemName: name,
  owners: [hash],
  ownerNames: { [hash]: name },
});

const categories = [
  { id: 'weapon-trait-exotic', label: 'Exotic Weapon Perks', group: 'Weapons', order: 102 },
  { id: 'weapon-frame-exotic', label: 'Exotic Frames', group: 'Weapons', order: 122 },
  { id: 'weapon-catalyst-exotic', label: 'Exotic Catalysts', group: 'Weapons', order: 130 },
  { id: 'weapon-perk-exotic', label: 'Exotic Weapon Parts', group: 'Weapons', order: 152 },
  { id: 'armor-mod-general', label: 'Armor Mods', group: 'Armor', order: 220 },
  { id: 'armor-mod-activity', label: 'Activity Mods', group: 'Armor', order: 240 },
];

const dead = weapon(1001, 'Dead Messenger');

const hard = weapon(1002, 'Hard Light');

const whisper = weapon(1003, 'Whisper of the Worm');

const items = {
  // Dead Messenger: a frame, a shared perk, a catalyst, a part (kind order, whatever the hash order).
  107: item(107, 'Dead Part', 'weapon-perk-exotic', dead),
  102: item(102, 'Dead Catalyst', 'weapon-catalyst-exotic', dead),
  101: item(101, 'The Fundamentals', 'weapon-trait-exotic', {
    itemHash: 1001,
    itemName: 'Dead Messenger',
    owners: [1001, 1002],
    ownerNames: { 1001: 'Dead Messenger', 1002: 'Hard Light' },
  }),
  100: item(100, 'Dead Frame', 'weapon-frame-exotic', dead),
  103: item(103, 'Light Frame', 'weapon-frame-exotic', hard),
  105: item(105, 'Worm Perk B', 'weapon-trait-exotic', whisper),
  104: item(104, 'Worm Perk A', 'weapon-trait-exotic', whisper),
  // A second definition of Whisper (same name): one weapon, not two groups.
  106: item(106, 'Worm Catalyst', 'weapon-catalyst-exotic', {
    itemHash: 1004,
    itemName: 'Whisper of the Worm',
    owners: [1004],
    ownerNames: { 1004: 'Whisper of the Worm' },
  }),
  // Real manifest hashes: the plug categories enhancements.raid_v520 and enhancements.season_maverick.
  518521232: item(518521232, 'Precise Oracle Disruptor', 'armor-mod-activity'),
  1560574695: item(1560574695, 'Nightmare Breaker', 'armor-mod-activity'),
  900: item(900, 'No Manifest Mod', 'armor-mod-activity'),
};

const data = {
  categories,
  items,
  aliases: {},
  bundle: {
    sourceCommit: 'fixture',
    generatedAt: '2026-11-09T00:00:00Z',
    tooltips: {},
    permissions: { users: {} },
    pushed: {},
  },
} as unknown as EditorData;


const section = (id: string, source = data, query = '') =>
  navigationGroups(source, query)
    .flatMap((group) => group.sections)
    .find((candidate) => candidate.id === id);

const names = (hashes: { hash: number }[]) => hashes.map((entry) => entry.hash);


it('gives maintainers one final showcase category and keeps the ordinary Finder intact', () => {
  const source = {
    ...data,
    items: { ...data.items, 120: item(120, 'Ordinary enhanced trait', 'weapon-trait-enhanced') },
    bundle: {
      ...data.bundle,
      tooltips: {
        [showcaseTooltipHash]: {
          hash: showcaseTooltipHash,
          custom: { name: showcaseName, categoryId: showcaseCategory },
          text: {},
          associated: [],
        },
      },
    },
  };
  const sections = (query: string, maintainer: boolean) =>
    navigationGroups(source, query, [], true, maintainer).flatMap((group) => group.sections);
  const ordinary = sections('', false);
  expect(ordinary.flatMap(({ items }) => names(items))).not.toContain(showcaseTooltipHash);
  expect(names(ordinary.find(({ id }) => id === 'weapon-trait-enhanced')!.items)).toEqual([120]);
  const maintainer = sections('', true);
  expect(maintainer.slice(0, -1)).toEqual(ordinary);
  const showcase = maintainer.at(-1)!;
  expect(showcase.label).toBe(showcaseName);
  expect(names(showcase.items)).toEqual([showcaseTooltipHash]);
  expect(classifiedCategory(itemFor(showcaseTooltipHash, source), source)?.id).toBe(showcase.id);
  expect(sections('', false)).toEqual(ordinary);
  for (const query of [showcaseName, String(showcaseTooltipHash)]) {
    expect(sections(query, true).find(({ id }) => id === showcase.id)).toEqual(showcase);
    expect(sections(query, false).flatMap(({ items }) => names(items))).not.toContain(
      showcaseTooltipHash,
    );
  }
});


it('searches by filtering the open list: the same rows, in its order', () => {
  const source = {
    ...data,
    categories: [
      ...categories,
      { id: 'armor-trait-exotic', label: 'Exotic Armor', group: 'Armor', order: 200 },
    ],
    items: {
      ...data.items,
      201: item(201, 'Biotic Enhancements', 'armor-trait-exotic', weapon(1010, 'Synthoceps')),
    },
  };
  const rows = (query: string) =>
    navigationGroups(source, query, []).flatMap((group) => group.sections.flatMap((s) => s.items));
  const open = rows('');
  for (const [query, hashes] of [
    ['WORM', [104, 105, 106]],
    ['oracle', [518521232]],
    ['1001', [100, 101, 102, 107]],
    // Exotic armour is listed as its piece, and found by its own name too.
    ['biotic', [201]],
    ['synthoceps', [201]],
    ['nothing like this', []],
  ] as const) {
    const found = rows(query);
    expect(names(found).sort((a, b) => a - b)).toEqual(hashes);
    // The very objects of the open list: nothing was classified, named, or sorted again.
    expect(found).toEqual(open.filter((row) => found.includes(row)));
  }
  expect(rows('')).toEqual(open);
});


describe('Exotic Weapons category', () => {
  it('replaces the four kind categories in the first dropdown with one', () => {
    const ids = navigationGroups(data, '').flatMap((group) => group.sections.map((s) => s.id));
    expect(ids).toEqual([exoticWeaponsCategory, 'armor-mod-activity']);
    expect(section(exoticWeaponsCategory)?.label).toBe('Exotic Weapons');
    for (const kind of categories.slice(0, 4)) {
      expect(finderCategoryId(kind.id)).toBe(exoticWeaponsCategory);
    }
    expect(finderCategoryId('armor-mod-general')).toBe('armor-mod-general');
  });

  it('keeps the generator category on each item (the editor kicker and export are unchanged)', () => {
    expect(classifiedCategory(items[101], data)?.id).toBe('weapon-trait-exotic');
    expect(classifiedCategory(items[100], data)?.label).toBe('Exotic Frames');
  });

  it('groups by owner, weapons A–Z, entries Frame, Perk, Catalyst, Part', () => {
    const grouped = groupedSection(section(exoticWeaponsCategory)!, data)!;
    expect(grouped.groups.map((group) => [group.label, names(group.entries)])).toEqual([
      ['Dead Messenger', [100, 101, 102, 107]],
      ['Hard Light', [103, 101]],
      ['Whisper of the Worm', [104, 105, 106]],
    ]);
    expect(names(grouped.all)).toEqual([100, 101, 102, 107, 103, 101, 104, 105, 106]);
  });

  it('lists a shared perk under each owner and names the other one', () => {
    const grouped = groupedSection(section(exoticWeaponsCategory)!, data)!;
    expect(grouped.owners.get(101)?.map((group) => group.label)).toEqual([
      'Dead Messenger',
      'Hard Light',
    ]);
    expect(grouped.owners.has(100)).toBe(false);
    expect(grouped.firstGroup.get(101)).toBe('1001');
  });

  it('treats two definitions of one weapon name as one group, identified by its lowest hash', () => {
    const grouped = groupedSection(section(exoticWeaponsCategory)!, data)!;
    expect(grouped.byId.get('1003')?.label).toBe('Whisper of the Worm');
    expect(grouped.byId.has('1004')).toBe(false);
    expect(grouped.firstGroup.get(106)).toBe('1003');
  });

  it('keeps group ids when a search narrows the section', () => {
    const found = groupedSection(section(exoticWeaponsCategory, data, 'worm catalyst')!, data)!;
    expect(found.groups.map((group) => [group.id, names(group.entries)])).toEqual([
      ['1003', [106]],
    ]);
  });

  it('indexes every entry by hash and group, so a hash listed twice is two positions', () => {
    const grouped = groupedSection(section(exoticWeaponsCategory)!, data)!;
    expect(grouped.allIndex.get('101:1001')).toBe(1);
    expect(grouped.allIndex.get('101:1002')).toBe(5);
    expect(grouped.byId.get('1002')?.index.get('101:1002')).toBe(1);
  });
});


describe('Activity Mods', () => {
  it('groups by the manifest plug category in registry order, never by name', () => {
    const grouped = groupedSection(section('armor-mod-activity')!, data)!;
    expect(grouped.groups.map((group) => [group.label, names(group.entries)])).toEqual([
      ['Vault of Glass', [518521232]],
      ['Nightmares (Shadowkeep)', [1560574695]],
      ['Unknown activity', [900]],
    ]);
    expect(grouped.allLabel).toBe('All activities');
    expect(grouped.groupLabel).toBe('Activity');
  });

  it('names the ten activities and falls back visibly for an unknown plug', () => {
    const labels = [
      'season_outlaw',
      'raid_garden',
      'raid_descent',
      'raid_v520',
      'raid_v600',
      'raid_v620',
      'raid_v700',
      'raid_v720',
      'raid_v800',
      'season_maverick',
    ].map((plug) => activityDisplay(`enhancements.${plug}`).label);
    expect(labels).toEqual([
      'Last Wish',
      'Garden of Salvation',
      'Deep Stone Crypt',
      'Vault of Glass',
      'Vow of the Disciple',
      "King's Fall",
      'Root of Nightmares',
      "Crota's End",
      "Salvation's Edge",
      'Nightmares (Shadowkeep)',
    ]);
    const orders = ['raid_v700', 'raid_v720', 'raid_v800', 'season_maverick'].map(
      (plug) => activityDisplay(`enhancements.${plug}`).order,
    );
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(activityDisplay('enhancements.raid_v900').label).toBe('Other: enhancements.raid_v900');
    expect(
      activityDisplay('enhancements.raid_v900', 'Active only in the "Hall of Echoes" raid.').label,
    ).toBe('Hall of Echoes');
    expect(activityDisplay(undefined).label).toBe('Unknown activity');
    expect(activityDisplay('enhancements.raid_v900').order).toBeGreaterThan(
      activityDisplay('enhancements.season_maverick').order,
    );
  });
});


describe('Stat-only Armor Mods', () => {
  const stat = (hash: number, name: string, description: string) =>
    item(hash, name, 'armor-mod-general', { inGameDescription: description });
  const statData = {
    ...data,
    categories,
    items: {
      309000506: stat(
        309000506,
        '+Grenade / -Melee',
        "Increases this armor's Tuned stat at the cost of a small amount of the Melee stat.",
      ),
      350061697: stat(350061697, 'Minor Super Mod', ''),
      12: item(12, 'Ordinary Mod', 'armor-mod-general'),
    },
  } as unknown as EditorData;

  it('classifies a manifest stat/tuning plug as Stat-only Armor Mods, scope unchanged', () => {
    for (const hash of [309000506, 350061697]) {
      const result = classifyItem(statData.items[hash]);
      expect(result?.categoryId).toBe(armorStatCategory);
      expect(result?.ruleId).toBe('manifest-armor-stat');
      expect(result?.excluded).toBe(true);
    }
    expect(classifyItem(statData.items[12])).toBeUndefined();
  });

  it('lists them apart from Armor Mods in the finder', () => {
    const lists = (id: string) => names(section(id, statData)?.items ?? []);
    expect(lists('armor-mod-stat').sort()).toEqual([309000506, 350061697]);
    expect(lists('armor-mod-general')).toEqual([12]);
    expect(section('armor-mod-stat', statData)?.label).toBe('Stat-only Armor Mods');
    expect(classifiedCategory(statData.items[309000506], statData)?.label).toBe(
      'Stat-only Armor Mods',
    );
  });

  it('lets an editor move one back to Armor Mods without changing its matching scope', () => {
    const moved: Tooltip = {
      hash: 309000506,
      text: {},
      associated: [],
      custom: { name: '+Grenade / -Melee', categoryId: 'armor-mod-general' },
    };
    const result = classifyItem(statData.items[309000506], moved);
    expect(result?.categoryId).toBe('armor-mod-general');
    expect(result?.ruleId).toBe('manifest-armor-stat');
    expect(result?.excluded).toBe(true);
  });
});


describe('Artifact Perks', () => {
  // Real manifest hashes: Armorsmith is offered by the sockets of Encrypted Data Disk and
  // Queensfoil Censer, Dielectric by Encrypted Data Disk only, and Unstoppable Bow by no current
  // artifact (an earlier Implement of Curiosity definition).
  const disk = {
    hash: 1014202826,
    name: 'Encrypted Data Disk',
    icon: '/common/destiny2_content/icons/d567549c87bb8fb18c1972027341a5f4.jpg',
    perks: [2903198437, 2903198438],
  };
  const censer = { hash: 3518286241, name: 'Queensfoil Censer', perks: [2903198437] };
  const withArtifacts = (artifacts: Category['artifacts']) =>
    ({
      ...artifactData,
      categories: artifactData.categories.map((category) =>
        category.id === 'armor-mod-seasonal' ? { ...category, artifacts } : category,
      ),
    }) as EditorData;
  const perk = (hash: number, name: string) => item(hash, name, 'armor-mod-seasonal');
  const artifactData = {
    ...data,
    categories: [
      ...categories,
      {
        id: 'armor-mod-seasonal',
        label: 'Armor Mod Seasonal',
        group: 'Armor',
        order: 50,
        artifacts: [disk, censer],
      },
    ].map((category) => ({ ...category, ...categoryDisplay(category.id) })),
    items: {
      2903198437: perk(2903198437, 'Armorsmith'),
      2903198438: perk(2903198438, 'Dielectric'),
      4217417021: perk(4217417021, 'Unstoppable Bow'),
      12: item(12, 'Ordinary Mod', 'armor-mod-general'),
    },
  } as unknown as EditorData;

  it('is its own category, outside Armor', () => {
    const groups = navigationGroups(artifactData, '');
    const owner = groups.find((group) => group.sections.some((s) => s.id === 'armor-mod-seasonal'));
    expect(owner?.name).toBe('Artifact');
    expect(groups.map((group) => group.name)).toEqual(['Armor', 'Artifact']);
    expect(section('armor-mod-seasonal', artifactData)?.label).toBe('Artifact Perks');
  });

  it('groups by owning artifact, newest first, and lists a shared perk under each', () => {
    const grouped = groupedSection(section('armor-mod-seasonal', artifactData)!, artifactData)!;
    expect(grouped.groups.map((group) => [group.id, group.label, names(group.entries)])).toEqual([
      ['1014202826', 'Encrypted Data Disk', [2903198437, 2903198438]],
      ['3518286241', 'Queensfoil Censer', [2903198437]],
      ['none', 'No current artifact', [4217417021]],
    ]);
    expect(grouped.owners.get(2903198437)?.map((group) => group.label)).toEqual([
      'Encrypted Data Disk',
      'Queensfoil Censer',
    ]);
    expect(grouped.firstGroup.get(2903198437)).toBe('1014202826');
    expect(grouped.allLabel).toBe('All artifacts');
    expect(grouped.groupLabel).toBe('Artifact');
  });

  it('shows an invented eighth artifact first, with its icon, from the generator data alone', () => {
    const known = [disk, censer, ...[4, 5, 6, 7, 8].map((hash) => ({ ...censer, hash }))];
    const invented = {
      hash: 4000000001,
      name: 'Invented Artifact',
      icon: '/common/destiny2_content/icons/invented.jpg',
      perks: [2903198437, 4217417021],
    };
    const next = withArtifacts(
      categorySchema.shape.artifacts.parse(JSON.parse(JSON.stringify([invented, ...known]))),
    );
    const grouped = groupedSection(section('armor-mod-seasonal', next)!, next)!;
    expect(grouped.groups.map((group) => group.id)).toEqual(
      [invented, ...known].map(({ hash }) => String(hash)),
    );
    expect(grouped.groups[0]!.label).toBe('Invented Artifact');
    expect(names(grouped.groups[0]!.entries)).toEqual([2903198437, 4217417021]);
    expect(groupIcon(grouped, '4000000001')).toBe(invented.icon);
    expect(groupIcon(grouped, '1014202826')).toBe(disk.icon);
    expect(groupIcon(grouped, '3518286241')).toBeUndefined();
  });

  it('lists every perk under "No current artifact" while the catalog has no artifact list', () => {
    const old = withArtifacts(undefined);
    const grouped = groupedSection(section('armor-mod-seasonal', old)!, old)!;
    expect(grouped.groups.map((group) => [group.id, group.entries.length])).toEqual([['none', 3]]);
  });
});


describe('navigationGroups cache', () => {
  it('reuses the unfiltered item groups of one data set and still lists the current globals', () => {
    const first = navigationGroups(data, '', []);
    const again = navigationGroups(data, '', []);
    // The workspace finder remounts on every return to the editor: the same sections come back.
    expect(again).not.toBe(first);
    expect(again.flatMap((group) => group.sections)).toEqual(first.flatMap((g) => g.sections));
    expect(again[0]!.sections[0]).toBe(first[0]!.sections[0]);
    const definition = { kind: 'variables', hash: 2, name: 'Speed', definitions: {} };
    const withGlobals = navigationGroups(data, '', [definition] as never);
    expect(withGlobals.at(-1)?.name).toBe('Globals');
    expect(withGlobals.at(-1)?.sections[0]?.items[0]?.global).toBe(definition);
    expect(withGlobals[0]!.sections[0]).toBe(first[0]!.sections[0]);
    // A search is never cached, and other data is computed for itself.
    expect(names(section(exoticWeaponsCategory, data, 'worm')!.items).sort()).toEqual([
      104, 105, 106,
    ]);
    const other = { ...data, items: { 900: items[900] } } as EditorData;
    expect(navigationGroups(other, '', []).flatMap((g) => g.sections.map((s) => s.id))).toEqual([
      'armor-mod-activity',
    ]);
  });
});
});

describe("links", () => {
const split = (role: Parameters<typeof workspaceMenu>[0]) => {
  const { primary, more } = workspaceMenu(role);
  return { primary: primary.map(({ to }) => to), more: more.map(({ to }) => to) };
};


describe('workspaceMenu', () => {
  it('lists every workspace page in order, Globals included only as a page', () => {
    expect(links.map(({ to }) => to)).toEqual([
      '/',
      '/review',
      '/compendium',
      '/translations',
      '/drift',
      '/lost-text',
      '/reports',
      '/sandbox-perks',
      '/archive',
      '/globals',
      '/management',
      '/exports',
      '/tooltips',
    ]);
  });

  it.each([
    [
      'maintainer',
      {
        primary: ['/', '/review', '/compendium', '/translations'],
        more: ['/drift', '/lost-text', '/sandbox-perks', '/archive', '/management', '/exports'],
      },
    ],
    [
      'editor',
      {
        primary: ['/', '/review', '/compendium', '/translations'],
        more: ['/drift', '/lost-text', '/archive'],
      },
    ],
    ['trial', { primary: ['/', '/compendium', '/translations', '/drift'], more: [] }],
    ['translator', { primary: ['/', '/translations'], more: [] }],
    [null, { primary: ['/'], more: [] }],
  ] as const)('role %s sees %j', (role, expected) => {
    expect(split({ role })).toEqual(expected);
  });

  it('gives translators Review only while they can publish their own languages', () => {
    const user = {
      role: 'translator' as const,
      languages: ['de' as const],
      translationPublish: { version: 'translation-publish-v1' as const, partRows: 12 },
    };
    const without = { primary: ['/', '/translations'], more: [] };
    expect(split(user)).toEqual(without); // This build has no publisher.
    vi.stubEnv('VITE_PUBLISHER_ENABLED', '1');
    try {
      expect(split(user)).toEqual({ primary: ['/', '/review', '/translations'], more: [] });
      expect(split({ ...user, translationPublish: undefined })).toEqual(without);
      // The server's capability decides, not the assignments.
      expect(split({ ...user, languages: [] }).primary).toContain('/review');
      expect(split({ ...user, role: 'trial' }).primary).not.toContain('/review');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('gives export partners their project and the published tooltips only', () => {
    expect(split({ role: null, projects: ['dim'] })).toEqual({
      primary: ['/exports', '/tooltips'],
      more: [],
    });
    // An editing role decides; being a partner too adds nothing.
    expect(split({ role: 'editor', projects: ['dim'] }).primary).toContain('/');
  });

  it('gives signed-out, loading and role-less visitors the read-only Editor only', () => {
    for (const user of [null, undefined, { role: null }]) {
      expect(split(user)).toEqual({ primary: ['/'], more: [] });
    }
  });

  it('never offers Globals as a tab to anyone', () => {
    for (const role of ['maintainer', 'editor', 'trial', 'translator', null] as const) {
      expect(visibleLinks({ role }).some(({ to }) => to === '/globals')).toBe(false);
    }
  });

  it('keeps labels intact and returns fresh arrays', () => {
    const { primary } = workspaceMenu({ role: 'translator' });
    expect(primary.map(({ label }) => label)).toEqual(['Editor', 'Translations']);
    primary.pop();
    expect(workspaceMenu({ role: 'translator' }).primary).toHaveLength(2);
  });
});


describe('workspacePath', () => {
  it('maps pages to their workspace', () => {
    expect(workspacePath('/t/12')).toBe('/');
    expect(workspacePath('/')).toBe('/');
    expect(workspacePath('/compendium/review')).toBe('/compendium');
    expect(workspacePath('/globals/variable/damage')).toBe('/');
    expect(workspacePath('/globals/g_damage0001')).toBe('/');
    expect(workspacePath('/globals')).toBe('/');
  });
});
});

describe("stepIcons", () => {
const item = (hash: number, icon: string) => ({
  hash,
  name: `Item ${hash}`,
  icon,
  categoryId: 'armor-mod-general',
  inGameDescription: '',
});

const data = (items: EditorData['items'], aliases: EditorData['aliases'] = {}) =>
  ({ items, aliases, bundle: { tooltips: {} } }) as EditorData;

const warm = (catalog: EditorData, hash: number) =>
  warmStepIcons(
    catalog,
    [
      { hash: 0, group: '' },
      { hash, group: '' },
    ],
    0,
    undefined,
    '',
  );


function captureImages(decode = vi.fn().mockResolvedValue(undefined)) {
  const requested: string[] = [];
  vi.stubGlobal(
    'Image',
    class {
      set src(url: string) {
        requested.push(url);
      }
      decode = decode;
    },
  );
  return requested;
}


afterEach(() => vi.unstubAllGlobals());


it('warms both the finder alias and its canonical preview icon', () => {
  const requested = captureImages();
  const catalog = data(
    { 10: item(10, '/common/step-alias.png'), 11: item(11, '/common/step-canonical.png') },
    { 10: { to: 11, kind: 'name' } },
  );
  warm(catalog, 10);
  expect(requested).toEqual([
    'https://www.bungie.net/common/step-alias.png',
    'https://www.bungie.net/common/step-canonical.png',
  ]);
});


it('handles a speculative decode rejection alongside other icons', async () => {
  const decode = vi
    .fn()
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValue(undefined);
  const requested = captureImages(decode);
  const catalog = data({
    21: item(21, '/common/step-rejected.png'),
    22: item(22, '/common/step-decodes.png'),
  });
  warm(catalog, 21);
  await Promise.resolve();
  warm(catalog, 22);
  expect(decode).toHaveBeenCalledTimes(2);
  expect(requested).toHaveLength(2);
});


it('releases the oldest image after warming more than 64 URLs', () => {
  const requested = captureImages();
  const catalog = data(
    Object.fromEntries(
      Array.from({ length: 65 }, (_, i) => [i + 1, item(i + 1, `/common/step-evict-${i}.png`)]),
    ),
  );
  for (let hash = 1; hash <= 65; hash += 1) warm(catalog, hash);
  warm(catalog, 65);
  expect(requested).toHaveLength(65);
  warm(catalog, 1);
  expect(requested).toHaveLength(66);
  expect(requested.at(-1)).toBe(requested[0]);
});
});

describe("stepping.frames", () => {
afterEach(() => vi.useRealTimers());


it('cancels a queued step when an overlay opens before paint, retaining the last landed back entry', () => {
  vi.useFakeTimers();
  let paint: (() => void) | undefined;
  let allowed = true;
  const navigate = vi.fn();
  const frames = {
    request: (run: () => void) => {
      paint = run;
      return 1;
    },
    cancel: vi.fn(),
    allow: () => allowed,
  };
  const stepping = createStepping(navigate, frames);
  stepping.step('/t/10', '/t/11');
  paint!();
  stepping.step('/t/11', '/t/12');
  allowed = false;
  paint!();
  expect(stepping.target).toBe('/t/11');
  expect(navigate.mock.calls).toEqual([['/t/11', { replace: true, flushSync: true }]]);
  vi.advanceTimersByTime(1000);
  expect(navigate.mock.calls.slice(1)).toEqual([
    ['/t/10', { replace: true }],
    ['/t/11', { replace: false }],
  ]);
});


it('lands only the final wheel target in a frame and preserves the gesture back entry', () => {
  vi.useFakeTimers();
  let paint: (() => void) | undefined;
  const navigate = vi.fn();
  const frames = {
    request: (run: () => void) => {
      paint = run;
      return 1;
    },
    cancel: vi.fn(),
  };
  const stepping = createStepping(navigate, frames);
  for (let hash = 10; hash < 310; hash++) stepping.step(`/t/${hash}`, `/t/${hash + 1}`);
  expect(navigate).not.toHaveBeenCalled();
  expect(stepping.target).toBe('/t/310');
  paint!();
  expect(navigate.mock.calls).toEqual([['/t/310', { replace: true, flushSync: true }]]);
  vi.advanceTimersByTime(1000);
  expect(navigate.mock.calls.slice(1)).toEqual([
    ['/t/10', { replace: true }],
    ['/t/310', { replace: false }],
  ]);
});


it('cancels queued navigation on Back', () => {
  vi.useFakeTimers();
  let paint: (() => void) | undefined;
  const navigate = vi.fn();
  const frames = {
    request: (run: () => void) => {
      paint = run;
      return 1;
    },
    cancel: vi.fn(),
  };
  const stepping = createStepping(navigate, frames);
  stepping.step('/t/10', '/t/12');
  stepping.cancel();
  expect(frames.cancel).toHaveBeenCalledWith(1);
  paint!();
  expect(navigate).not.toHaveBeenCalled();
});
});

describe("stepping.groups", () => {
const wheel = (init: Partial<Parameters<typeof wheelStep>[0]> = {}) => ({
  shiftKey: true,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  deltaX: 0,
  deltaY: 100,
  ...init,
});

// 101 is listed under Dead Messenger (1001) and Hard Light (1002); its first owner is 1001.
const firstGroup = new Map([
  [100, '1001'],
  [101, '1001'],
  [103, '1002'],
]);


describe('scope parameter', () => {
  it('parses all, all with a group, and a group; ignores anything else', () => {
    expect(parseScope('all')).toEqual({ all: true });
    expect(parseScope('all:1002')).toEqual({ all: true, group: '1002' });
    expect(parseScope('1002')).toEqual({ all: false, group: '1002' });
    expect(parseScope('enhancements.raid_v520')).toEqual({
      all: false,
      group: 'enhancements.raid_v520',
    });
    expect(parseScope('')).toBeUndefined();
    expect(parseScope(null)).toBeUndefined();
    expect(parseScope('a b')).toBeUndefined();
    expect(parseScope('<x>')).toBeUndefined();
  });

  it('writes g only when the item cannot imply it', () => {
    // A group scope is implied by the item's first owner; All always says so.
    expect(scopeValue({ hash: 100, group: '1001' }, false, firstGroup)).toBeUndefined();
    expect(scopeValue({ hash: 100, group: '1001' }, true, firstGroup)).toBe('all');
    // A shared perk opened under its non-first owner needs the group, in either scope.
    expect(scopeValue({ hash: 101, group: '1002' }, false, firstGroup)).toBe('1002');
    expect(scopeValue({ hash: 101, group: '1002' }, true, firstGroup)).toBe('all:1002');
  });

  it('resolves the place from g, else from the item, and never trusts a group without the item', () => {
    const has = (hash: number, group: string) => firstGroup.get(hash) === group || hash === 101;
    expect(resolvePlace(undefined, 103, firstGroup, has)).toEqual({ all: false, group: '1002' });
    expect(resolvePlace({ all: true }, 103, firstGroup, has)).toEqual({ all: true, group: '1002' });
    expect(resolvePlace({ all: false, group: '1002' }, 101, firstGroup, has)).toEqual({
      all: false,
      group: '1002',
    });
    expect(resolvePlace({ all: true, group: '1002' }, 101, firstGroup, has)).toEqual({
      all: true,
      group: '1002',
    });
    // 100 is not listed under 1002: fall back to its own group.
    expect(resolvePlace({ all: false, group: '1002' }, 100, firstGroup, has)).toEqual({
      all: false,
      group: '1001',
    });
  });

  it('keeps ?lang= and ?g= in a route, and drops a malformed or explicitly cleared g', () => {
    expect(tooltipPath(5, '?lang=fr&g=all&line=2')).toBe('/t/5?lang=fr&g=all');
    expect(tooltipPath(5, '?g=1002')).toBe('/t/5?g=1002');
    expect(tooltipPath(5, '?g=a%20b')).toBe('/t/5');
    expect(tooltipPath(5, '?lang=fr&g=all', null)).toBe('/t/5?lang=fr');
    expect(tooltipPath(5, '?lang=fr', 'all:1002')).toBe('/t/5?lang=fr&g=all:1002');
  });
});


describe('wheel gestures', () => {
  const options = { swap: false, grouped: true };
  it('steps entries on Shift and groups on Alt+Shift by default', () => {
    expect(wheelStep(wheel(), options)).toEqual({ kind: 'entry', direction: 1 });
    expect(wheelStep(wheel({ altKey: true, deltaY: -100 }), options)).toEqual({
      kind: 'group',
      direction: -1,
    });
  });

  it('swaps them with the device setting', () => {
    const swapped = { swap: true, grouped: true };
    expect(wheelStep(wheel(), swapped)).toEqual({ kind: 'group', direction: 1 });
    expect(wheelStep(wheel({ altKey: true }), swapped)).toEqual({ kind: 'entry', direction: 1 });
  });

  it('steps entries either way in a category without groups, and ignores a wheel without Shift', () => {
    for (const swap of [false, true])
      for (const altKey of [false, true])
        expect(wheelStep(wheel({ altKey }), { swap, grouped: false })?.kind).toBe('entry');
    expect(wheelStep(wheel({ shiftKey: false }), options)).toBeUndefined();
    expect(wheelStep(wheel({ ctrlKey: true }), options)).toBeUndefined();
  });
});


describe('stepping within a scope', () => {
  const list: Entry[] = [
    { hash: 100, group: '1001' },
    { hash: 101, group: '1001' },
    { hash: 103, group: '1002' },
    { hash: 101, group: '1002' },
  ];
  const index = new Map(list.map((entry, i) => [`${entry.hash}:${entry.group}`, i]));
  const link = (entry: Entry) => `/t/${entry.hash}?g=${entry.group}`;
  const at = (current: Entry, direction: number) =>
    stepTarget(
      { pathname: `/t/${current.hash}`, search: '' },
      direction,
      list,
      index,
      current,
      link,
    );

  it('crosses from one weapon to the next and tells the second listing of a hash apart', () => {
    expect(at({ hash: 101, group: '1001' }, 1)?.entry).toEqual({ hash: 103, group: '1002' });
    expect(at({ hash: 103, group: '1002' }, 1)?.entry).toEqual({ hash: 101, group: '1002' });
    expect(at({ hash: 101, group: '1002' }, -1)?.entry).toEqual({ hash: 103, group: '1002' });
  });

  it('stops at both ends of the scope', () => {
    expect(at({ hash: 100, group: '1001' }, -1)).toBeUndefined();
    expect(at({ hash: 101, group: '1002' }, 1)).toBeUndefined();
    // Not listed under that group: nothing to step from.
    expect(at({ hash: 100, group: '1002' }, 1)).toBeUndefined();
  });
});
});

describe("swipeStep", () => {
const width = 390;

const point = (x: number, y = 400, time = 1000) => ({ x, y, time });

const swipe = (dx: number, dy = 0, duration = 200, x = 100) =>
  swipeStep(point(x), point(x + dx, 400 + dy, 1000 + duration), width);


describe('finder swipe', () => {
  it('steps next on a left swipe and previous on a right swipe', () => {
    expect(swipe(-80)).toBe(1);
    expect(swipe(80)).toBe(-1);
  });
  it('needs horizontal travel of 40 px', () => {
    expect(swipe(-SWIPE_DISTANCE)).toBe(1);
    expect(swipe(-(SWIPE_DISTANCE - 1))).toBe(0);
  });
  it('needs a clearly horizontal gesture', () => {
    expect(swipe(-60, 39)).toBe(1);
    expect(swipe(-60, 40)).toBe(0);
    expect(swipe(-60, -60)).toBe(0);
    expect(swipe(60, -SWIPE_RATIO * 60)).toBe(0);
  });
  it('finishes within 600 ms', () => {
    expect(swipe(-80, 0, SWIPE_DURATION)).toBe(1);
    expect(swipe(-80, 0, SWIPE_DURATION + 1)).toBe(0);
    expect(swipe(-80, 0, -1)).toBe(0);
  });
  it('ignores a swipe that starts in a screen edge zone', () => {
    expect(swipe(-80, 0, 200, SWIPE_EDGE)).toBe(0);
    expect(swipe(80, 0, 200, width - SWIPE_EDGE)).toBe(0);
    expect(swipe(-80, 0, 200, SWIPE_EDGE + 1)).toBe(1);
    expect(swipe(80, 0, 200, width - SWIPE_EDGE - 1)).toBe(-1);
  });
  it('ignores vertical drags and taps', () => {
    expect(swipe(0, 100)).toBe(0);
    expect(swipe(0, 0, 50)).toBe(0);
  });
});
});

describe("wheelStepper", () => {
const pixel = (deltaY: number, wheelDeltaY?: number) => ({
  deltaY,
  deltaX: 0,
  deltaMode: 0,
  wheelDeltaY,
});

const play = (deltas: number[], legacy = false) => {
  const stepper = createWheelStepper();
  return deltas.map((delta, index) =>
    stepper.feed(pixel(delta, legacy ? -delta * 3 : undefined), index * 16),
  );
};


describe('wheel stepper', () => {
  it.each([100, 120, 80, 125, 48, 57, 48.5])(
    'steps immediately for each %s px mouse notch, including ten in 300 ms',
    (delta) => {
      const stepper = createWheelStepper();
      for (let i = 0; i < 10; i++) expect(stepper.feed(pixel(delta), i * 30)).toBe(1);
      expect(stepper.feed(pixel(-delta), 301)).toBe(-1);
    },
  );
  it('handles Firefox pixel-mode notch variation without accumulating two notches', () => {
    expect(play([48, 57, 48, 50, 57, 48])).toEqual([1, 1, 1, 1, 1, 1]);
  });
  it.each([1, 2])('treats every line/page event as a discrete step (mode %s)', (deltaMode) => {
    const stepper = createWheelStepper();
    for (const [i, delta] of [1, 3, 0.5, -1].entries()) {
      expect(stepper.feed({ ...pixel(delta), deltaMode }, i)).toBe(Math.sign(delta));
    }
  });
  it('preserves notch signals regardless of scaled pixel distance or smooth state', () => {
    const stepper = createWheelStepper();
    for (let i = 0; i < 12; i++) stepper.feed(pixel(6.25, -18.75), i * 16);
    for (const [i, delta] of [1, 16.7, 33, 48.3, 20, 12].entries()) {
      expect(stepper.feed(pixel(delta, -120), 193 + i)).toBe(1);
    }
  });
  it('supports Shift-remapped X deltas with either legacy axis', () => {
    const stepper = createWheelStepper();
    expect(stepper.feed({ deltaY: 0, deltaX: 5, deltaMode: 0, wheelDeltaX: -120 }, 0)).toBe(1);
    expect(stepper.feed({ deltaY: 0, deltaX: -5, deltaMode: 0, wheelDeltaY: 120 }, 1)).toBe(-1);
    expect(stepper.feed({ deltaY: 0, deltaX: 80, deltaMode: 0 }, 2)).toBe(1);
  });
  it('uses distance for sustained trackpad input, preserving the remainder', () => {
    const result = play(Array<number>(50).fill(12));
    expect(result.reduce((a, b) => a + b, 0)).toBe(6);
    expect(result.slice(0, 8)).toEqual(Array<number>(8).fill(0));
    expect(result[8]).toBe(1);
    expect(result[16]).toBe(1);
  });
  it('bounds a macOS trackpad flick and ignores its long momentum tail', () => {
    const active = [2.5, 7.5, 18.25, 35.5, 62.25, 83.5, 65, 51, 39];
    const tail = Array.from({ length: 70 }, (_, i) => 28 * 0.94 ** i);
    const result = play([...active, ...tail], true);
    expect(result.reduce((a, b) => a + b, 0)).toBe(3);
    expect(result.slice(active.length)).toEqual(Array<number>(tail.length).fill(0));
  });
  it('bounds a pixel-only accelerated flick with no legacy fields', () => {
    const result = play([8, 24, 95, 76, 58, 43, 30, 22, 15, 10, 5, 2]);
    expect(result.reduce((a, b) => a + b, 0)).toBe(3);
    expect(result.slice(5)).toEqual(Array<number>(7).fill(0));
  });
  it('handles a Magic Mouse smooth swipe without stepping for every event', () => {
    const result = play([1, 3, 7, 12, 18, 24, 28, 25, 21, 17, 13, 9, 6, 3, 1], true);
    expect(result.reduce((a, b) => a + b, 0)).toBe(1);
  });
  it('restarts distance on reversal or quiet and lets renewed motion escape momentum', () => {
    const stepper = createWheelStepper();
    expect(stepper.feed(pixel(60, -180), 0)).toBe(0);
    expect(stepper.feed(pixel(-60, 180), 16)).toBe(0);
    expect(stepper.feed(pixel(-60, 180), 32)).toBe(-1);
    for (const [i, delta] of [30, 20, 10, 5].entries())
      stepper.feed(pixel(-delta, delta * 3), 48 + i * 16);
    expect(stepper.feed(pixel(-35, 105), 112)).toBe(0);
    expect(stepper.feed(pixel(-35, 105), 128)).toBe(0);
    expect(stepper.feed(pixel(-35, 105), 144)).toBe(-1);
    expect(stepper.feed(pixel(60, -180), 500)).toBe(0);
    expect(stepper.feed(pixel(60, -180), 516)).toBe(1);
  });
  it('ignores zero and invalid deltas', () => {
    const stepper = createWheelStepper();
    for (const delta of [0, NaN, Infinity]) expect(stepper.feed(pixel(delta), 0)).toBe(0);
  });
});
});
