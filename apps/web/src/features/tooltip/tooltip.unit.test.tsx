import { describe, expect, it } from 'vitest';
import { nextFit } from './EditorPaneHeader';
import { renderToStaticMarkup } from 'react-dom/server';
import { languageLabel } from '../../languageLabels';
import { LanguageSummary } from './LanguageSummary';
import { type Lang, parseMarkup, type Tooltip } from '@clarity/core';
import type { BatchMember } from '@clarity/core/schedule';
import { upcomingOf } from './UpcomingSwitch.load';
import type { User } from '../../services/api';
import { editorAccess, type EditorAccessInput } from './access';
import type { EditorData } from '../../stores/data';
import { entryView, groupedPerks } from './grouping';
import { defaultLanguage, firstAssignedLanguage, withLanguage } from './language';
import { requireEnglish } from './requireEnglish';
import { englishStructure } from '../editor/numbers/englishStructure';
import { numberContext, numberSource, numberVersions } from '../editor/numbers/model';
import { convertChineseDraft } from './chineseDraft';
import type { Drafts } from '../../services/draftStorage';
import { categoriesWithEnhanced, editableOverrides, editLabel, enhancedPairs, enhancedRender, enhancedVariants, isBlankCopy, isEnhancedPair, previewedVariants, variantForm, variantMatchesBase } from './variants';

describe("EditorPaneHeader.fit", () => {
// The desktop tool line: 513px of room (1280 window, maintainer). The spare tools in spill order,
// each with its gap: Grouped 54, Move to Inactive 40, Add to worklist 102. More: 30 with its gap.
const tools = [54, 40, 102];

const more = 30;

const fit = (moved: number, wrap = false) => ({ moved, wrap });


describe('desktop tool line fit', () => {
  it('keeps every tool inline while the line fits', () => {
    expect(nextFit(500, 513, tools, 0, more)).toEqual(fit(0));
  });
  it('moves only as many tools as the line needs, the rarest first', () => {
    // 20px over: Grouped alone (54 out, More 30 in) is enough.
    expect(nextFit(533, 513, tools, 0, more)).toEqual(fit(1));
    // 60px over: Grouped and Move to Inactive (94 out, More 30 in).
    expect(nextFit(573, 513, tools, 0, more)).toEqual(fit(2));
    // 150px over: all three.
    expect(nextFit(663, 513, tools, 0, more)).toEqual(fit(3));
  });
  it('wraps only when even every tool in More does not fit', () => {
    expect(nextFit(900, 513, tools, 0, more)).toEqual(fit(3, true));
  });
  it('wraps a line with nothing to move instead of clipping it', () => {
    expect(nextFit(600, 513, [], 0, more)).toEqual(fit(0, true));
  });
  it('brings tools back one at a time as room comes back', () => {
    // Two in More: the line is 573 - 94 + 30 = 509 now.
    expect(nextFit(509, 513, tools, 2, more)).toEqual(fit(2));
    expect(nextFit(509, 560, tools, 2, more)).toEqual(fit(1));
    expect(nextFit(509, 580, tools, 2, more)).toEqual(fit(0));
  });
  it('does not flip at an exact fit when scrollWidth rounds one of the two layouts', () => {
    // Full Auto Trigger System in a 625px line: the same width measures 625.64, then 625.2.
    const spare = [66.59375, 45.5, 127.046875, 70.34375];
    expect(nextFit(625.640625, 625, spare, 3, 37.5)).toEqual(fit(4));
    expect(nextFit(554.859375, 625, spare, 4, 37.5)).toEqual(fit(4));
  });
  it('counts no More while only the marks have become a count', () => {
    expect(nextFit(600, 513, [100, 102], 0, more, 1)).toEqual(fit(1));
    expect(nextFit(500, 513, [100, 102], 1, more, 1)).toEqual(fit(1));
    expect(nextFit(500, 605, [100, 102], 1, more, 1)).toEqual(fit(0));
    expect(nextFit(680, 513, [100, 102], 0, more, 1)).toEqual(fit(2));
  });
  it('is stable: an answer never flips on the measurement it produces', () => {
    for (const inline of [520, 560, 620, 700]) {
      const first = nextFit(inline, 513, tools, 0, more);
      const moved = tools.slice(0, first.moved).reduce((sum, width) => sum + width, 0);
      const now = inline - moved + (first.moved ? more : 0);
      expect(nextFit(now, 513, tools, first.moved, more)).toEqual(first);
    }
  });
});
});

describe("LanguageSummary", () => {
describe('language presentation', () => {
  it('names known languages and preserves unknown codes', () => {
    expect(languageLabel('zh-chs')).toBe('Chinese (Simplified)');
    expect(languageLabel('other')).toBe('other');
    expect(languageLabel('')).toBe('Unknown language');
  });
  it('distinguishes saved metadata, missing metadata, and unsaved text', () => {
    const base: Tooltip = {
      hash: 1,
      associated: [],
      text: { en: { text: 'x', updatedAt: '1970-01-01T00:00:00.000Z', updatedBy: '' } },
    };
    const html = renderToStaticMarkup(<LanguageSummary base={base} lang="en" draft />);
    expect(html).toContain('Local draft');
    expect(html).toContain('unknown author, unknown time');
    expect(html).toContain('<details>');
    expect(html).toContain('Legacy tooltip upload');
    expect(renderToStaticMarkup(<LanguageSummary base={base} lang="fr" draft={false} />)).toContain(
      'No saved language text',
    );
  });
});
});

describe("UpcomingSwitch", () => {
const stamp = { updatedAt: '2026-11-01T00:00:00.000Z', updatedBy: 'a' };

const tooltip = (en: string, extra: Partial<Record<'de' | 'fr', string>> = {}): Tooltip => ({
  hash: 10,
  associated: [],
  text: {
    en: { text: en, ...stamp },
    ...Object.fromEntries(
      Object.entries(extra).map(([lang, text]) => [
        lang,
        { text, ...stamp, sourceUpdatedAt: stamp.updatedAt },
      ]),
    ),
  },
});

const member = (base: Tooltip | null, proposed: Tooltip): BatchMember => ({
  hash: 10,
  base,
  baseCommit: 'a'.repeat(40),
  proposed,
  updatedAt: '2026-11-13T12:00:00.000Z',
  updatedBy: 'm',
});


describe('upcomingOf (activation preview)', () => {
  it('applies the batch fields over current saved and keeps what the batch did not change', () => {
    const result = upcomingOf(
      member(tooltip('Old'), tooltip('New')),
      tooltip('Old', { de: 'Alt' }),
    );
    expect(result.stale).toEqual([]);
    expect(result.tooltip.text.en?.text).toBe('New');
    expect(result.tooltip.text.de?.text).toBe('Alt');
  });

  it('marks a field current changed under the batch as stale and shows the batch value', () => {
    const result = upcomingOf(member(tooltip('Old'), tooltip('New')), tooltip('Changed'));
    expect(result.stale).toEqual(['text.en']);
    expect(result.tooltip.text.en?.text).toBe('New');
  });

  it('takes an upcoming translation even when current changed it meanwhile (Q4)', () => {
    const result = upcomingOf(
      member(tooltip('Old', { de: 'Alt' }), tooltip('Old', { de: 'Neu' })),
      tooltip('Old', { de: 'Anders' }),
    );
    expect(result.stale).toEqual([]);
    expect(result.tooltip.text.de?.text).toBe('Neu');
  });

  it('follows the existence rule', () => {
    expect(upcomingOf(member(null, tooltip('Created')), null)).toEqual({
      tooltip: tooltip('Created'),
      stale: [],
    });
    const raced = upcomingOf(member(null, tooltip('Mine')), tooltip('Theirs', { fr: 'Le leur' }));
    expect(raced.stale).toEqual(['$exists']);
    expect(raced.tooltip.text.en?.text).toBe('Mine');
    const deleted = upcomingOf(member(tooltip('Old'), tooltip('New')), null);
    expect(deleted).toEqual({ tooltip: tooltip('New'), stale: ['$exists'] });
  });
});


describe('upcomingOf (clean merges beside a conflict)', () => {
  it('keeps a clean association merge when English conflicts', () => {
    const withAssociations = (en: string, associated: number[]): Tooltip => ({
      ...tooltip(en),
      associated: associated.map((hash) => ({ hash, kind: 'related' })),
    });
    const result = upcomingOf(
      member(withAssociations('Old', [1]), withAssociations('New', [1, 2])),
      withAssociations('Changed', [1, 3]),
    );
    expect(result.stale).toEqual(['text.en']);
    expect(result.tooltip.text.en?.text).toBe('New');
    expect(result.tooltip.associated.map(({ hash }) => hash).sort()).toEqual([1, 2, 3]);
  });
});
});

describe("access", () => {
const ready: EditorAccessInput = {
  apiConfigured: true,
  hydrated: true,
  saving: false,
  user: { id: 1, login: 'e', role: 'editor' },
  lang: 'en',
};

const translator = (languages?: User['languages']): User => ({
  id: 2,
  login: 't',
  role: 'translator',
  languages,
});


describe('editor read-only reason', () => {
  it('is editable with a role for the language', () => {
    expect(editorAccess(ready)).toEqual({ reason: null });
    expect(editorAccess({ ...ready, user: translator(['de']), lang: 'de' })).toEqual({
      reason: null,
    });
  });
  it.each([
    ['no API', { apiConfigured: false }, /not connected to the save API/],
    ['drafts not loaded', { hydrated: false }, /loading your local drafts/],
    ['saving lock', { saving: true }, /open save review/],
    ['signed out', { user: null }, /sign in to edit/],
    ['no role', { user: { id: 3, login: 'n', role: null } }, /no editing role/],
  ] as const)('explains %s without a shortcut', (_name, patch, message) => {
    const access = editorAccess({ ...ready, ...patch });
    expect(access.reason).toMatch(message);
    expect(access.switchTo).toBeUndefined();
  });
  it('names the assigned languages and offers the first one to a translator on the wrong language', () => {
    expect(editorAccess({ ...ready, user: translator(['fr', 'de']), lang: 'en' })).toEqual({
      reason: 'Read-only: you can translate French, German, not English.',
      switchTo: 'fr',
    });
  });
  it('reports a translator without assignments and offers no shortcut', () => {
    for (const languages of [undefined, []]) {
      const access = editorAccess({ ...ready, user: translator(languages) });
      expect(access.reason).toMatch(/no languages are assigned/);
      expect(access.switchTo).toBeUndefined();
    }
  });
  it('ranks the API, loading and saving causes before the role', () => {
    const wrongLang = { ...ready, user: translator(['de']) };
    expect(editorAccess({ ...wrongLang, saving: true }).switchTo).toBeUndefined();
    expect(editorAccess({ ...wrongLang, apiConfigured: false }).reason).toMatch(/save API/);
  });
});
});

describe("grouping", () => {
const item = (hash: number, name: string, categoryId: string, extra = {}) => ({
  hash,
  name,
  icon: '',
  categoryId,
  inGameDescription: '',
  ...extra,
});


function build(): EditorData {
  return {
    categories: [
      { id: 'weapon-trait', label: 'Trait', group: 'W', order: 1, legacyType: 'Weapon Trait' },
      {
        id: 'weapon-trait-enhanced',
        label: 'Enhanced',
        group: 'W',
        order: 2,
        legacyType: 'Weapon Trait Enhanced',
      },
      { id: 'weapon-frame', label: 'Frame', group: 'W', order: 3, legacyType: 'Weapon Frame' },
      { id: 'weapon-frame-exotic', label: 'Intrinsic', group: 'W', order: 4 },
    ],
    items: {
      // A trait, its enhanced pair, an alias group member, and an alias of the enhanced pair.
      10: item(10, 'Rampage', 'weapon-trait'),
      11: item(11, 'Rampage', 'weapon-trait-enhanced', { baseHash: 10 }),
      20: item(20, 'Rampage', 'weapon-trait'),
      21: item(21, 'Rampage', 'weapon-trait-enhanced'),
      // A legendary frame group.
      30: item(30, 'Adaptive Frame', 'weapon-frame'),
      31: item(31, 'Adaptive Frame', 'weapon-frame'),
      32: item(32, 'Adaptive Frame', 'weapon-frame'),
      // An exotic intrinsic and its numbered copy; the perk is shared by two exotics.
      40: item(40, 'Fan Fire', 'weapon-frame-exotic', {
        owners: [400, 401],
        ownerNames: { 400: 'Thorn', 401: 'Malfeasance' },
      }),
      41: item(41, 'Fan Fire II', 'weapon-frame-exotic'),
    },
    aliases: {
      20: { to: 10, kind: 'name' },
      21: { to: 11, kind: 'name' },
      31: { to: 30, kind: 'frame' },
      32: { to: 30, kind: 'frame' },
      41: { to: 40, kind: 'name' },
    },
    bundle: {
      sourceCommit: 'x',
      generatedAt: '2026-11-01T00:00:00Z',
      tooltips: {},
      permissions: { users: {} },
      pushed: {},
    },
  } as unknown as EditorData;
}


const summary = (hash: number, data: EditorData) =>
  groupedPerks(hash, data).map(({ hash, enhanced, reason }) => [hash, enhanced, reason]);


describe('groupedPerks', () => {
  const data = build();

  it('lists the canonical, its enhanced pair, and alias group members', () => {
    expect(summary(10, data)).toEqual([
      [10, false, 'canonical'],
      [11, true, 'enhanced'],
      [20, false, 'alias'],
      [21, true, 'alias'],
    ]);
  });

  it('is the same list from any hash of the entry', () => {
    for (const hash of [11, 20, 21]) expect(groupedPerks(hash, data)).toBe(groupedPerks(10, data));
  });

  it('lists a legendary frame group', () => {
    expect(summary(31, data)).toEqual([
      [30, false, 'canonical'],
      [31, false, 'frame'],
      [32, false, 'frame'],
    ]);
  });

  it('marks a numbered exotic intrinsic and names the owners of a shared perk', () => {
    expect(summary(41, data)).toEqual([
      [40, false, 'canonical'],
      [41, false, 'numbered'],
    ]);
    expect(groupedPerks(40, data)[0]).toMatchObject({
      name: 'Fan Fire',
      sharedBy: ['Thorn', 'Malfeasance'],
    });
  });

  it('marks a sandbox alias of the enhanced version as enhanced', () => {
    // Collective Pugilism: each version has its own sandbox perk; neither is a catalog item.
    const pugilism = build();
    pugilism.items[60] = item(60, 'Collective Pugilism', 'weapon-trait');
    pugilism.items[61] = item(61, 'Collective Pugilism', 'weapon-trait-enhanced', {
      baseHash: 60,
    });
    pugilism.aliases[600] = { to: 60, kind: 'sandbox' };
    pugilism.aliases[610] = { to: 61, kind: 'sandbox' };
    expect(summary(60, pugilism)).toEqual([
      [60, false, 'canonical'],
      [61, true, 'enhanced'],
      [600, false, 'sandbox'],
      [610, true, 'sandbox'],
    ]);
  });

  it('lists a lone perk as just its canonical', () => {
    const lone = build();
    lone.items[50] = item(50, 'Solo', 'weapon-trait');
    expect(summary(50, lone)).toEqual([[50, false, 'canonical']]);
  });
});


describe('entryView', () => {
  const view = (hash: number, data: EditorData) => {
    const { blocks, summary } = entryView(groupedPerks(hash, data), data);
    return {
      summary,
      blocks: blocks.map(({ title, rows }) => [
        title,
        rows.map((row) => [row.kind, row.hash, row.mark ?? row.joined ?? row.unattached?.why]),
      ]),
    };
  };
  /** Ancillary Ordinance: the base's only perk effect (600) is one its enhanced version lists too. */
  const ancillary = () => {
    const data = build();
    data.items[60] = item(60, 'Ancillary', 'weapon-trait', { sandboxPerkHashes: [600] });
    data.items[61] = item(61, 'Ancillary', 'weapon-trait-enhanced', {
      baseHash: 60,
      sandboxPerkHashes: [610, 600],
    });
    data.bundle.tooltips[60] = data.bundle.tooltips[61] = {
      text: { en: { text: 'Same' } },
    } as never;
    data.aliases[610] = { to: 61, kind: 'sandbox' };
    data.sandboxConflicts = { 600: [60, 61] };
    return data;
  };

  it('splits items and perk effects by version, with the unattached effect under both', () => {
    const missing = 'Not attached: used by base and enhanced';
    expect(view(60, ancillary())).toEqual({
      summary: '3 share this text: 2 items, 1 sandbox perk. 1 more sandbox perk is not attached.',
      blocks: [
        [
          'Base',
          [
            ['Item', 60, 'Text is here'],
            ['Sandbox perk', 600, missing],
          ],
        ],
        [
          'Enhanced',
          [
            ['Item', 61, undefined],
            ['Sandbox perk', 610, undefined],
            ['Sandbox perk', 600, missing],
          ],
        ],
      ],
    });
  });

  it('shows the effect once, under the base, when it is attached to the base', () => {
    const data = ancillary();
    data.aliases = { ...data.aliases, 600: { to: 60, kind: 'sandbox' } };
    data.sandboxConflicts = {};
    expect(view(60, data)).toEqual({
      summary: '4 share this text: 2 items, 2 sandbox perks.',
      blocks: [
        [
          'Base',
          [
            ['Item', 60, 'Text is here'],
            ['Sandbox perk', 600, 'Also used by enhanced'],
          ],
        ],
        [
          'Enhanced',
          [
            ['Item', 61, undefined],
            ['Sandbox perk', 610, undefined],
          ],
        ],
      ],
    });
  });

  it('says why else an effect is not attached, and whether it can be reviewed', () => {
    const why = (change: (data: EditorData) => void) => {
      const data = ancillary();
      change(data);
      const rows = entryView(groupedPerks(60, data), data).blocks[0]!.rows;
      return rows.find((row) => row.hash === 600)!.unattached;
    };
    expect(why((data) => (data.sandboxConflicts = { 600: [60, 61, 20, 30] }))).toEqual({
      why: 'Not attached: also used by 2 other entries',
      others: 'Rampage and Adaptive Frame',
      review: true,
    });
    // Grouped hashes are one other entry.
    expect(why((data) => (data.sandboxConflicts = { 600: [60, 20, 11] }))).toEqual({
      why: 'Not attached: also used by Rampage',
      review: true,
    });
    expect(
      why((data) => {
        data.items[70] = item(70, 'Ancillary', 'weapon-trait');
        data.sandboxConflicts = { 600: [60, 70] };
      }),
    ).toEqual({ why: 'Not attached: also used by Ancillary 70', review: true });
    expect(
      why((data) => {
        data.bundle.sandboxPointers = {
          version: 1,
          pointers: { 600: { none: true, candidates: [60, 61], by: 1, at: '' } },
        };
      }),
    ).toEqual({ why: 'Not attached: set to no tooltip', review: true });
    expect(why((data) => (data.aliases[600] = { to: 10, kind: 'sandbox' }))).toEqual({
      why: 'Attached to Rampage instead',
      review: true,
    });
    expect(why((data) => delete data.sandboxConflicts)).toEqual({
      why: 'Not attached: used by base and enhanced',
      review: false,
    });
  });

  it('marks an enhanced version that does not share the text', () => {
    const mark = (text: string) => {
      const data = ancillary();
      data.bundle.tooltips[61] = { text: { en: { text } } } as never;
      expect(view(60, data).summary).toMatch(/^3 are grouped here: /);
      return view(60, data).blocks[1]![1]![0];
    };
    expect(mark('Other')).toEqual(['Item', 61, 'Has its own text']);
    expect(mark('')).toEqual(['Item', 61, 'Has no text']);
  });

  it('names copies, frames, and the items of an entry with one version plainly', () => {
    const data = build();
    expect(view(40, data).blocks).toEqual([
      [
        '',
        [
          ['Item', 40, 'Text is here'],
          ['Item', 41, 'Numbered copy'],
        ],
      ],
    ]);
    expect(view(40, data).summary).toBe('2 share this text: 2 items.');
    expect(view(30, data).blocks[0]![0]).toBe('Base frames');
    data.items[50] = item(50, 'Solo', 'weapon-trait');
    expect(view(50, data).summary).toBe('Only 1 item uses this text.');
    expect(view(10, data).blocks[0]![1]).toContainEqual(['Item', 20, 'Same-name copy']);
    data.items[20] = item(20, 'Rampage', 'weapon-trait', { sandboxPerkHashes: [700] });
    data.sandboxConflicts = { 700: [10, 20] };
    expect(view(10, data).blocks[0]![1]).toContainEqual([
      'Sandbox perk',
      700,
      'Not attached: used by 2 items here',
    ]);
  });
});
});

describe("language", () => {
const translator: User = { id: 1, login: 't', role: 'translator', languages: ['de', 'fr'] };

const editor: User = { id: 2, login: 'e', role: 'editor', languages: ['ja'] };

const query = (value: string) => new URLSearchParams(value);


describe('default tooltip language', () => {
  it.each<[string, User | null, string, Lang | undefined, Lang]>([
    ['URL beats remembered choice and assignment', translator, '?lang=es', 'fr', 'es'],
    ['remembered choice beats assignment', translator, '', 'fr', 'fr'],
    ['first assigned language for a translator', translator, '', undefined, 'de'],
    [
      'invalid URL language falls through to the assignment',
      translator,
      '?lang=xx',
      undefined,
      'de',
    ],
    [
      'invalid URL language falls through to the remembered choice',
      translator,
      '?lang=',
      'fr',
      'fr',
    ],
    ['English for an editor even with languages listed', editor, '', undefined, 'en'],
    ['English when signed out', null, '', undefined, 'en'],
    [
      'English for a translator without assignments',
      { ...translator, languages: [] },
      '',
      undefined,
      'en',
    ],
    [
      'English for a translator with unset languages',
      { id: 3, login: 'x', role: 'translator' },
      '',
      undefined,
      'en',
    ],
    ['URL English is respected for a translator', translator, '?lang=en', undefined, 'en'],
  ])('%s', (_name, user, search, stored, expected) => {
    expect(defaultLanguage(user, query(search), stored)).toBe(expected);
  });
  it('only translators have an assigned language', () => {
    expect(firstAssignedLanguage(translator)).toBe('de');
    expect(firstAssignedLanguage(editor)).toBeUndefined();
    expect(firstAssignedLanguage(undefined)).toBeUndefined();
  });
});


describe('changing language', () => {
  it('preserves variant and line and does not mutate the current query', () => {
    const current = query('variant=11&line=4&lang=en');
    const next = withLanguage(current, 'de');
    expect(Object.fromEntries(next)).toEqual({ variant: '11', line: '4', lang: 'de' });
    expect(current.get('lang')).toBe('en');
  });
  it('adds lang when absent', () => {
    expect(withLanguage(query('line=2'), 'fr').toString()).toBe('line=2&lang=fr');
  });
});
});

describe("requireEnglish", () => {
describe('requireEnglish (editor empty-English diagnostic)', () => {
  it('stays quiet on an untouched, unwritten English', () => {
    expect(requireEnglish(123, 'en', '', '')).toBe(false);
  });
  it('stays quiet while typing over unwritten English, and after clearing back to it', () => {
    expect(requireEnglish(123, 'en', '', 'Typed')).toBe(false);
    expect(requireEnglish(123, 'en', '', '')).toBe(false);
  });
  it('reports blank text edited over unwritten English, as saving does', () => {
    expect(requireEnglish(123, 'en', '', '  ')).toBe(true);
    expect(requireEnglish(123, 'en', '  ', '  ')).toBe(false);
    expect(requireEnglish(123, 'en', '  ', '')).toBe(true);
  });
  it('requires written English, so clearing it (or undoing back to blank) is an error', () => {
    expect(requireEnglish(123, 'en', 'Saved', 'Saved')).toBe(true);
    expect(requireEnglish(123, 'en', 'Saved', '')).toBe(true);
    expect(requireEnglish(123, 'en', 'Saved', '', true)).toBe('clears');
    expect(requireEnglish(123, 'en', '', '  ', true)).toBe(true);
  });
  it('is constant for translations and exempts the reserved global documents', () => {
    expect(requireEnglish(123, 'fr', '', '')).toBe(true);
    expect(requireEnglish(123, 'fr', '', '', true)).toBe(true);
    expect(requireEnglish(2, 'en', 'x', '')).toBe(false);
    expect(requireEnglish(3, 'en', '', '')).toBe(false);
  });
});
});

describe("translationDraft", () => {
it('preserves the Keep Away scaffolding and clears prose and variable references', () => {
  const text = [
    'While no enemies are within 15 meters:',
    'Grants 10 Range, <enhanced/>${30+#d} Reload Speed, and decreases Accuracy Cone Growth.',
    'var tempGrowth = 5%',
    'enhanced (',
    'var d = 5',
    'var f = 2.5',
    'var tempGrowth = <enhanced/>7.5?%',
    '<enhanced/> Grants an additional #d Reload Speed.',
    ')',
  ].join('\n');
  expect(englishStructure(text)).toBe(
    [
      '',
      '',
      'var tempGrowth = 5%',
      'enhanced (',
      'var d = 5',
      'var f = 2.5',
      'var tempGrowth = <enhanced/>7.5?%',
      '<enhanced/>',
      ')',
    ].join('\n'),
  );
  expect(englishStructure('Deal 10 damage.')).toBe('');
  expect(englishStructure('var x = 5\nenhanced (\nText\n)')).toBe('\nvar x = 5\nenhanced (\n\n)');
});


it('keeps styled table rows and their empty cell positions', () => {
  const structure = englishStructure('< table wide >\n<bold/> | Damage |r Range\n<$>');
  expect(structure).toBe('< table wide >\n<bold/> | |r\n<$>');
  const [row] = parseMarkup(structure).lines[0]!.table!;
  expect(row.classNames).toContain('bold');
  expect(row.rowContent).toHaveLength(2);
  expect(row.rowContent?.[1]?.classNames).toContain('right');
});


it('describes one formula token with both evaluated variants and source context', () => {
  const source = numberSource(
    'Gain <enhanced/>${0.8+#d}% Super Energy.\nenhanced (\nvar d = 0.3\n)',
    undefined,
    'de',
  );
  const slot = source.slots[0]!;
  expect(numberContext(slot, '1,1')).toBe('Gain 1,1 % Super');
  expect(numberVersions(slot)).toBe('Base 0,8 · Enhanced 1,1');
});


it('converts prose in either Chinese script and preserves references and logic', async () => {
  const source = [
    '获得 <title 伤害 [额外伤害] /> #{=12} 和 ${1+#d}。',
    'import 伤害 [123]',
    'title 额外伤害 (',
    '获得额外伤害。 // 伤害',
    ')',
  ].join('\n');
  const traditional = await convertChineseDraft(source, 'zh-cht');
  expect(traditional).toBe(
    [
      '獲得 <title 傷害 [额外伤害] /> #{=12} 和 ${1+#d}。',
      'import 伤害 [123]',
      'title 额外伤害 (',
      '獲得額外傷害。 // 伤害',
      ')',
    ].join('\n'),
  );
  expect(await convertChineseDraft(traditional, 'zh-chs')).toBe(source);
});
});

describe("variants", () => {
const stamp = { updatedAt: '2026-01-01T00:00:00.000Z', updatedBy: 'x' };

const tip = (hash: number, text: Record<string, string>): Tooltip => ({
  hash,
  associated: [],
  text: Object.fromEntries(
    Object.entries(text).map(([lang, value]) => [lang, { text: value, ...stamp }]),
  ),
});

const item = (hash: number, categoryId: string, extra = {}) => ({
  hash,
  name: `Item ${hash}`,
  icon: '',
  categoryId,
  inGameDescription: '',
  ...extra,
});


const BASE = 'Deals #e${1+#d} damage.\n\nenhanced (\n#e Bonus\n)';

function build(tooltips: Tooltip[], aliases = {}, extraItems = {}): EditorData {
  return {
    categories: [
      { id: 'trait', label: 'Trait', group: 'W', order: 1, legacyType: 'Weapon Trait' },
      {
        id: 'enhanced',
        label: 'Enhanced',
        group: 'W',
        order: 2,
        legacyType: 'Weapon Trait Enhanced',
      },
      { id: 'origin', label: 'Origin', group: 'W', order: 3, legacyType: 'Weapon Trait Origin' },
      { id: 'frame', label: 'Frame', group: 'W', order: 4, legacyType: 'Weapon Frame' },
    ],
    items: {
      10: item(10, 'trait'),
      11: item(11, 'enhanced', { baseHash: 10 }),
      12: item(12, 'enhanced', { baseHash: 10 }),
      13: item(13, 'enhanced', { baseHash: 10 }),
      ...extraItems,
    },
    aliases,
    bundle: {
      sourceCommit: 'x',
      generatedAt: '2026-11-01T00:00:00Z',
      tooltips: Object.fromEntries(tooltips.map((tooltip) => [tooltip.hash, tooltip])),
      permissions: { users: {} },
      pushed: {},
    },
  } as unknown as EditorData;
}


describe('variants', () => {
  const data = build([
    tip(2, { en: '' }),
    tip(3, { en: '' }),
    tip(10, { en: BASE, de: 'Verursacht #e${1+#d} Schaden.' }),
    tip(11, { en: 'import main from 10', de: 'import main from 10' }),
    tip(12, { en: 'Adhesive text of its own', de: 'Verursacht #e${1+#d} Schaden.' }),
  ]);

  it('lists the variants of a base, from any of its hashes, without the base', () => {
    expect(enhancedVariants(10, data)).toEqual([11, 12, 13]);
    expect(enhancedVariants(11, data)).toEqual([11, 12, 13].filter((hash) => hash !== 10));
    expect(enhancedVariants(404, data)).toEqual([]);
  });

  it('renders unsaved drafts and caches per drafts snapshot', () => {
    const draftsOf = (hash: number, text: string): Drafts => ({
      [hash]: { base: tip(hash, { en: 'old' }), next: tip(hash, { en: text }) },
    });
    const none: Drafts = {};
    expect(enhancedRender(10, 11, 'en', data, none)).toBe(enhancedRender(10, 11, 'en', data, none));
    // A draft on the base shows in the derived version; the stored form stays derived.
    const drafts = draftsOf(10, 'Drafted base');
    expect(enhancedRender(10, 11, 'en', data, drafts)).toEqual({
      text: 'Drafted base',
      type: 'Weapon Trait Enhanced',
      form: 'derived',
    });
    // An override shows its own draft, not the base's.
    expect(enhancedRender(10, 12, 'en', data, draftsOf(12, 'Own draft')).text).toBe('Own draft');
    expect(enhancedRender(10, 12, 'en', data, drafts).text).toBe('Adhesive text of its own');
    // A later snapshot is never served the earlier answer.
    expect(enhancedRender(10, 11, 'en', data, draftsOf(10, 'Next')).text).toBe('Next');
  });

  it('is derived when the stored text imports the base, in every language', () => {
    expect(variantForm(10, 11, data)).toBe('derived');
  });

  it('is an override when any language has text of its own', () => {
    expect(variantForm(10, 12, data)).toBe('override');
    // English alone differs; German renders like the base.
    expect(variantMatchesBase(10, 12, 'en', data)).toBe(false);
    expect(variantMatchesBase(10, 12, 'de', data)).toBe(true);
  });

  it('is an override when empty over a base that has text, and derived when both are empty', () => {
    expect(variantForm(10, 13, data)).toBe('override');
    const empty = build([tip(2, {}), tip(3, {}), tip(10, {}), tip(11, {})]);
    expect(variantForm(10, 11, empty)).toBe('derived');
  });

  it('treats text that differs only in how it is written as derived when it renders the same', () => {
    const same = build([
      tip(2, { en: '' }),
      tip(3, { en: '' }),
      tip(10, { en: 'Plain text' }),
      tip(11, { en: 'Plain text\n// a comment' }),
    ]);
    expect(variantForm(10, 11, same)).toBe('derived');
  });

  it('reads the base with the variant type: enhanced blocks survive only for the enhanced type', () => {
    const derived = enhancedRender(10, 11, 'en', data);
    expect(derived).toEqual({ text: BASE, type: 'Weapon Trait Enhanced', form: 'derived' });
    const override = enhancedRender(10, 12, 'en', data);
    expect(override).toEqual({
      text: 'Adhesive text of its own',
      type: 'Weapon Trait Enhanced',
      form: 'override',
    });
    // The same base text renders differently under the two types, which is why derived uses the variant's.
    const lines = (type: string) =>
      JSON.stringify(parseMarkup(BASE, { variables: '', titles: '', type }).lines);
    expect(lines(derived.type!)).toContain('Bonus');
    expect(lines('Weapon Trait')).not.toContain('Bonus');
  });

  it('keeps enhanced origin text when the generator publishes the same type for both versions', () => {
    const data = build(
      [tip(30, { en: BASE }), tip(31, { en: 'import main from 30' })],
      {},
      {
        30: item(30, 'weapon-trait-origin'),
        31: item(31, 'weapon-trait-origin-enhanced', { baseHash: 30 }),
      },
    );
    data.categories = ['weapon-trait-origin', 'weapon-trait-origin-enhanced'].map((id) => ({
      id,
      label: id,
      group: 'W',
      order: 1,
      legacyType: 'Weapon Trait Origin',
    }));
    expect(isEnhancedPair(30, 31, data)).toBe(true);
    const enhanced = enhancedRender(30, 31, 'en', data);
    expect(enhanced.form).toBe('derived');
    const lines = parseMarkup(enhanced.text, {
      variables: 'd = 2',
      titles: '',
      type: enhanced.type,
    }).lines;
    expect(JSON.stringify(lines)).toContain('Bonus');
  });

  it('keeps frame groups and aliases out of the variant list', () => {
    const frames = build(
      [tip(2, {}), tip(3, {}), tip(10, { en: 'Frame' })],
      {
        11: { to: 10, kind: 'frame' },
        12: { to: 10, kind: 'frame' },
        99: { to: 10, kind: 'sandbox' },
      },
      { 11: item(11, 'frame'), 12: item(12, 'frame', { baseHash: 10 }), 13: item(13, 'frame') },
    );
    // A frame group owns one editor: its members are aliases, never variants.
    expect(enhancedVariants(10, frames)).toEqual([]);
    expect(enhancedVariants(11, frames)).toEqual([]);
    expect(enhancedVariants(99, frames)).toEqual([]);
  });

  it('resolves a sandbox alias of a variant to its base', () => {
    const aliased = build([tip(10, {})], { 99: { to: 11, kind: 'sandbox' } });
    expect(enhancedVariants(99, aliased)).toEqual([11, 12, 13]);
  });
});


describe('enhanced pairs, override candidates and blank copies', () => {
  // 11 derives from 10; 12 keeps text of its own; 13 is a blank same-name copy; 14 is a same-type
  // copy (a weapon-perk duplicate) with identical text; 15 is a same-type copy with its own text.
  const data = build(
    [
      tip(2, { en: '' }),
      tip(3, { en: '' }),
      tip(10, { en: BASE, de: 'Verursacht #e${1+#d} Schaden.' }),
      tip(11, { en: 'import main from 10', de: 'import main from 10' }),
      tip(12, { en: 'Adhesive text of its own', de: 'Verursacht #e${1+#d} Schaden.' }),
      tip(13, { en: '' }),
      tip(14, { en: BASE, de: 'Verursacht #e${1+#d} Schaden.' }),
      tip(15, { en: 'A copy with its own words' }),
    ],
    {},
    {
      13: item(13, 'trait', { baseHash: 10 }),
      14: item(14, 'trait', { baseHash: 10 }),
      15: item(15, 'trait', { baseHash: 10 }),
    },
  );

  it('counts only the base + " Enhanced" category as an enhanced pair', () => {
    expect([11, 12].map((variant) => isEnhancedPair(10, variant, data))).toEqual([true, true]);
    expect([13, 14, 15].map((variant) => isEnhancedPair(10, variant, data))).toEqual([
      false,
      false,
      false,
    ]);
    expect(enhancedPairs(10, data)).toEqual([11, 12]);
    // From the variant's own hash too, and for a base with none.
    expect(enhancedPairs(11, data)).toEqual([11, 12]);
    expect(enhancedPairs(404, data)).toEqual([]);
  });

  it('never calls an exotic frame or origin trait variant an enhanced pair', () => {
    const frames = build(
      [tip(2, { en: '' }), tip(3, { en: '' }), tip(20, { en: 'x' }), tip(21, { en: 'y' })],
      {},
      {
        20: item(20, 'frame'),
        21: item(21, 'frame', { baseHash: 20 }),
        22: item(22, 'origin', { baseHash: 20 }),
      },
    );
    expect(enhancedPairs(20, frames)).toEqual([]);
    expect(enhancedVariants(20, frames)).toEqual([21, 22]);
  });

  it('treats a variant with no text in any language while its base has some as a blank copy', () => {
    expect([11, 12, 13, 14, 15].map((variant) => isBlankCopy(10, variant, data))).toEqual([
      false,
      false,
      true,
      false,
      false,
    ]);
    // Both empty is not a blank copy of anything.
    const empty = build([
      tip(2, { en: '' }),
      tip(3, { en: '' }),
      tip(10, { en: '' }),
      tip(13, { en: '' }),
    ]);
    expect(isBlankCopy(10, 13, empty)).toBe(false);
  });

  it('offers Edit enhanced only for variants with text of their own, never for blank copies', () => {
    expect(variantForm(10, 13, data)).toBe('override');
    expect(editableOverrides(10, data)).toEqual([12, 15]);
  });

  it('opens a removed enhanced version for maintainers while it still reads like its base', () => {
    const removed = { 11: { canonical: 12, by: { id: '1', login: 'a' }, at: '' } };
    const after = {
      ...data,
      bundle: { ...data.bundle, aliasGroups: { removed } },
    } as unknown as EditorData;
    expect(variantForm(10, 11, data)).toBe('derived');
    // Its text is its own from then on: the preview shows it, not the base text.
    expect(variantForm(10, 11, after)).toBe('override');
    expect(editableOverrides(10, after, true)).toEqual([11, 12, 15]);
    expect(editableOverrides(10, after)).toEqual([12, 15]);
    expect(previewedVariants(10, after)).toEqual([11, 12, 15]);
    // Once its text differs it opens like any other.
    after.bundle.tooltips[11] = tip(11, { en: 'Different' });
    expect(editableOverrides(10, { ...after })).toEqual([11, 12, 15]);
  });

  it('says what the button opens', () => {
    const target = { hash: 11, name: 'Rampage', enhanced: true };
    expect(editLabel(target, false)).toBe('Edit enhanced');
    expect(editLabel(target, true)).toBe('Edit enhanced: Rampage');
    expect(editLabel({ ...target, enhanced: false }, false)).toBe('Edit separately: Rampage');
  });

  it('previews the enhanced pairs and editable overrides, not blank or identical copies', () => {
    expect(previewedVariants(10, data)).toEqual([11, 12, 15]);
  });
});


describe('enhanced weapon parts', () => {
  // 30 is a part; 31 its enhanced version. 40 and 41 are same-name twin parts in one alias
  // group (canonical 40); 42 is the enhanced version of the non-canonical twin. 50 is an enhanced
  // part with no base; 61 is an enhanced weapon mod hanging off a part (a mod pair).
  const parts = (): EditorData => {
    const data = build(
      [tip(2, { en: '' }), tip(3, { en: '' }), tip(30, { en: 'Part' }), tip(40, { en: 'Twin' })],
      { 41: { to: 40, kind: 'name' } },
      {
        30: item(30, 'weapon-perk'),
        31: item(31, 'weapon-perk-enhanced', { baseHash: 30 }),
        40: item(40, 'weapon-perk'),
        41: item(41, 'weapon-perk'),
        42: item(42, 'weapon-perk-enhanced', { baseHash: 41 }),
        50: item(50, 'weapon-perk-enhanced'),
        60: item(60, 'weapon-perk'),
        61: item(61, 'weapon-mod-enhanced', { baseHash: 60 }),
      },
    );
    data.categories.push(
      { id: 'weapon-perk', label: 'P', group: 'W', order: 5, legacyType: 'Weapon Perk' },
      {
        id: 'weapon-perk-enhanced',
        label: 'PE',
        group: 'W',
        order: 6,
        legacyType: 'Weapon Trait Enhanced',
      },
      {
        id: 'weapon-mod-enhanced',
        label: 'ME',
        group: 'W',
        order: 7,
        legacyType: 'Weapon Trait Enhanced',
      },
    );
    return data;
  };

  it('pairs an enhanced part with its base, from either hash', () => {
    const data = parts();
    expect(enhancedPairs(30, data)).toEqual([31]);
    expect(enhancedPairs(31, data)).toEqual([31]);
    expect(previewedVariants(30, data)).toEqual([31]);
    expect(variantForm(30, 31, data)).toBe('override');
  });

  it('pairs an enhanced part of a grouped twin with the group canonical', () => {
    const data = parts();
    expect(enhancedPairs(40, data)).toEqual([42]);
    expect(enhancedPairs(41, data)).toEqual([42]);
    expect(enhancedPairs(42, data)).toEqual([42]);
  });

  it('leaves an enhanced part without a base on its own and pairs mods off parts', () => {
    const data = parts();
    expect(enhancedPairs(50, data)).toEqual([]);
    expect(enhancedVariants(50, data)).toEqual([]);
    expect(isEnhancedPair(60, 61, data)).toBe(true);
    expect(enhancedPairs(60, data)).toEqual([61]);
  });
});


describe('enhanced origin traits', () => {
  const data = (): EditorData => {
    const value = build(
      [tip(2, { en: '' }), tip(3, { en: '' }), tip(70, { en: 'Origin' })],
      {},
      {
        70: item(70, 'weapon-trait-origin'),
        71: item(71, 'weapon-trait-origin-enhanced', { baseHash: 70 }),
        80: item(80, 'weapon-mod'),
        81: item(81, 'weapon-mod-enhanced', { baseHash: 80 }),
      },
    );
    value.categories.push(
      {
        id: 'weapon-trait-origin',
        label: 'O',
        group: 'W',
        order: 8,
        legacyType: 'Weapon Trait Origin',
      },
      {
        id: 'weapon-trait-origin-enhanced',
        label: 'OE',
        group: 'W',
        order: 9,
        legacyType: 'Weapon Trait Enhanced',
      },
      { id: 'weapon-mod', label: 'M', group: 'W', order: 10, legacyType: 'Weapon Mod' },
      {
        id: 'weapon-mod-enhanced',
        label: 'ME',
        group: 'W',
        order: 11,
        legacyType: 'Weapon Trait Enhanced',
      },
    );
    return value;
  };

  it('pairs enhanced origin traits and weapon mods with their bases', () => {
    const value = data();
    expect(enhancedPairs(70, value)).toEqual([71]);
    expect(enhancedPairs(71, value)).toEqual([71]);
    expect(previewedVariants(70, value)).toEqual([71]);
    expect(enhancedPairs(80, value)).toEqual([81]);
    expect(enhancedPairs(81, value)).toEqual([81]);
    expect(previewedVariants(80, value)).toEqual([81]);
  });
});


it('derives category scope from actual enhanced pairs, not isolated enhanced types or copies', () => {
  const data = build(
    [],
    {},
    {
      20: item(20, 'trait'),
      21: item(21, 'origin', { baseHash: 20 }),
      30: item(30, 'frame'),
      31: item(31, 'frame', { baseHash: 30 }),
    },
  );
  expect([...categoriesWithEnhanced(data)].sort()).toEqual(['enhanced', 'trait']);
  expect(categoriesWithEnhanced(data)).toBe(categoriesWithEnhanced(data));
  expect(
    categoriesWithEnhanced(
      build(
        [],
        {},
        { 11: item(11, 'enhanced'), 12: item(12, 'enhanced'), 13: item(13, 'enhanced') },
      ),
    ).size,
  ).toBe(0);
});


it('leaves unlinked enhanced mods separate, even with a same-name base', () => {
  const data = build(
    [],
    {},
    {
      80: item(80, 'weapon-mod', { name: 'Radar Tuner', plugCategoryHash: 1 }),
      81: item(81, 'weapon-mod-enhanced', { name: 'Radar Tuner', plugCategoryHash: 2 }),
    },
  );
  expect(enhancedPairs(80, data)).toEqual([]);
  expect(enhancedPairs(81, data)).toEqual([]);
  expect(enhancedVariants(81, data)).toEqual([]);
});
});
