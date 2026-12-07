import fixture from '../compendium/fixtures/triage.json';
import { describe, expect, it } from 'vitest';
import { enhancedMarkupType, languages, type MarkupLine, parseMarkup, type Tooltip } from '@clarity/core';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { identityLines, TooltipDiff } from './TooltipDiff';
import { known, lastEdit } from './lastEdit';
import { rawDiff, rawTokens } from './rawDiff';
import { alignRows, changedSourceLines, type DiffSpan, presentDiff, renderedDiff, variantGlobals } from './renderedDiff';
import { restoreLegacyText, revertDraft } from './revert';
import { carriedFromTrailer, changesFromTrailer, classifyRevision, englishScope, isRelevant, noImpactFromTrailer, projectHistory, viewScope } from './scope';
import { uploadChanged } from './UploadRollback';

describe("TooltipDiff", () => {
const item = fixture.items['2467967826'] as never as Parameters<typeof identityLines>[2] & {
  name: string;
};

const plain: Tooltip = { hash: 1, text: {}, associated: [] };

const withCustom = (name: string, categoryId: string): Tooltip => ({
  ...plain,
  custom: { name, categoryId },
});

const F = 'Category: Stat-only Parts → Parts with Effects';

const R = 'Category: Parts with Effects → Stat-only Parts';

it('renders every published language immediately, including language removals', () => {
  const before: Tooltip = {
    ...plain,
    text: Object.fromEntries(
      languages.map((lang) => [
        lang,
        {
          text: `Historical ${lang}`,
          updatedAt: '2024-01-01T00:00:00Z',
          updatedBy: 'author',
        },
      ]),
    ),
  };
  const html = renderToStaticMarkup(
    createElement(TooltipDiff, {
      before,
      current: plain,
      raw: false,
      eagerLanguages: true,
    }),
  );
  for (const language of languages) expect(html).toContain(`Historical ${language}`);
  expect(html).not.toContain('data-pending-render');
  expect(html).not.toContain('aria-busy="true"');
});

it('shows only the friendly category line when category is the sole change', () => {
  const promoted = withCustom(item!.name, 'attachment-effect');
  expect(identityLines(plain, promoted, item)).toEqual([F]);
  expect(identityLines(promoted, plain, item)).toEqual([R]);
  expect(identityLines(null, promoted, item)).toEqual([F]);
  expect(identityLines(withCustom(item!.name, 'weapon-attachment'), promoted, item)).toEqual([F]);
});

it('keeps identity changes visible next to the category line', () => {
  expect(identityLines(plain, withCustom('Arbitrary', 'attachment-effect'), item)).toEqual([
    F,
    `Custom identity name: ${item!.name} → Arbitrary`,
  ]);
  expect(identityLines(null, withCustom('Arbitrary', 'attachment-effect'), item)).toEqual([
    F,
    `Custom identity name: ${item!.name} → Arbitrary`,
  ]);
  expect(
    identityLines(
      withCustom('Old', 'weapon-attachment'),
      withCustom('New', 'attachment-effect'),
      item,
    ),
  ).toEqual([F, 'Custom identity name: Old → New']);
});

it('keeps the raw line for other custom changes or when the item is unknown', () => {
  const other = withCustom('X', 'other');
  expect(identityLines(plain, other, item)).toEqual([
    `Custom identity: (none) → ${JSON.stringify(other.custom)}`,
  ]);
  expect(identityLines(plain, withCustom('X', 'attachment-effect'))).toHaveLength(1);
  expect(identityLines(plain, withCustom('X', 'attachment-effect'))[0]).toMatch(
    /^Custom identity:/,
  );
  expect(identityLines(other, other, item)).toEqual([]);
});


it('shows styled Compendium snapshot edits, additions and removals in history/review', () => {
  const linked = (text: string): Tooltip => ({
    ...plain,
    compendium: {
      gid: '1',
      rowKey: 'Fixture',
      snapshotAt: '2026-11-02T00:00:00Z',
      snapshot: { plain: text, runs: [{ text, textAlign: 'center' }] },
    },
  });
  for (const [before, current] of [
    [linked('old'), linked('new')],
    [plain, linked('new')],
    [linked('old'), plain],
  ]) {
    const html = renderToStaticMarkup(createElement(TooltipDiff, { before, current }));
    expect(html).toContain('Compendium diff view');
    expect(html).toContain('Before / After');
    expect(html).toContain('text-align:center');
  }
});


it('explains frozen removed numbers and English fallback even when translated text did not change', () => {
  const stamp = { updatedAt: '2026-11-15T00:00:00Z', updatedBy: 'author' };
  const current: Tooltip = {
    hash: 10,
    associated: [],
    text: {
      en: { text: 'Grants stacks.', ...stamp, numbers: { ids: [], next: 2, retired: { 1: '5' } } },
      de: { text: '#{=1} Stapel', ...stamp },
    },
  };
  const render = () =>
    renderToStaticMarkup(createElement(TooltipDiff, { before: current, current, raw: false }));
  expect(render()).toContain('Numbers removed from English;');
  expect(render()).toContain('tokens keep their frozen old values until removed.');
  current.text.en!.numbers!.retired[1] = null;
  expect(render()).toContain('this translation exports in English.');
  current.text.de!.text = 'Stapel';
  expect(render()).not.toContain('Numbers removed');
});
});

describe("lastEdit", () => {
const entry = (updatedAt: string, updatedBy: string) => ({ text: 'x', updatedAt, updatedBy });


describe('lastEdit', () => {
  it('takes the newest recorded edit in any language', () => {
    const tooltip = {
      hash: 1,
      associated: [],
      text: {
        en: entry('2026-10-01T00:00:00Z', 'ann'),
        de: entry('2026-10-03T00:00:00Z', 'bo'),
        fr: entry('2026-10-02T00:00:00Z', 'cy'),
      },
    } as Tooltip;
    expect(lastEdit(tooltip)).toEqual({ at: '2026-10-03T00:00:00Z', by: 'bo' });
  });
  it('ignores epoch-0 and missing times, then falls back to the legacy upload', () => {
    const tooltip = {
      hash: 1,
      associated: [],
      text: { en: entry('1970-01-01T00:00:00.000Z', '') },
      legacy: { lastUpload: '2025-01-01T00:00:00Z', uploadedBy: 'legacy' },
    } as unknown as Tooltip;
    expect(lastEdit(tooltip)).toEqual({ at: '2025-01-01T00:00:00Z', by: 'legacy' });
    expect(lastEdit({ hash: 1, associated: [], text: {} })).toEqual({});
    expect(known(undefined)).toBeUndefined();
  });
});
});

describe("rawDiff", () => {
it('keeps a whole tag as one token', () => {
  expect(rawTokens('<stasis/>Slow ${4.5} #name x')).toEqual([
    '<stasis/>',
    'Slow',
    ' ',
    '${4.5}',
    ' ',
    '#name',
    ' ',
    'x',
  ]);
});


it('marks whole tags and numbers aligned source lines', () => {
  const diff = rawDiff('Apply <stasis/>Slow\nSame', 'Apply <stasis Slow />\nSame');
  const after = diff.after[0].parts.filter((part) => part.kind).map((part) => part.text);
  const before = diff.before[0].parts.filter((part) => part.kind).map((part) => part.text);
  expect(before).toEqual(['<stasis/>Slow']);
  expect(after).toEqual(['<stasis Slow />']);
  expect(diff.rows).toEqual([
    [0, 0],
    [1, 1],
  ]);
  expect(diff.after.map((line) => line.number)).toEqual([1, 2]);
});


it('marks a removed line break on the line it joins, and one-sided texts have one side', () => {
  const joined = rawDiff('One\nTwo', 'One Two');
  expect(joined.before[0].breakKind).toBe('delete');
  expect(rawDiff('', 'New\nText').before).toEqual([]);
  expect(rawDiff('', 'New\nText').rows).toEqual([
    [null, 0],
    [null, 1],
  ]);
});
});

describe("renderedDiff", () => {
const globals = { variables: '', titles: '' };

it('normalizes an enhanced item to the default base parser mode', () => {
  const source = 'Shared {{base}{enhanced}}\nenhanced (\nExtra\n)';
  const enhanced = { ...globals, type: enhancedMarkupType };
  const base = variantGlobals(enhanced, false);
  expect(base.type).toBeUndefined();
  expect(parseMarkup(source, base).lines).toEqual(parseMarkup(source, globals).lines);
  expect(parseMarkup(source, variantGlobals(base, true)).lines).toEqual(
    parseMarkup(source, enhanced).lines,
  );
  expect(parseMarkup(source, base).lines).not.toEqual(parseMarkup(source, enhanced).lines);
  const otherMode = { ...globals, type: 'Weapon Catalyst Exotic' };
  expect(variantGlobals(otherMode, false)).toEqual(otherMode);
});

const parts = (lines: MarkupLine[]): DiffSpan[] =>
  lines.flatMap((line) => [
    ...(line.linesContent ?? []),
    ...(line.table?.flatMap((row) => row.rowContent?.flatMap((cell) => cell.cellContent) ?? []) ??
      []),
  ]);

it.each([false, true])(
  'renders one-sided changes without word alignment (removed=%s)',
  (removed) => {
    const text = '<pve Damage /> <primary/>\n< table wide >\n| Cell\n<$>';
    const result = renderedDiff(removed ? text : '', removed ? '' : text, globals);
    const shown = removed ? result.before : result.after;
    const expected = parseMarkup(text, globals).lines;
    expect(JSON.stringify(shown, (key, value) => (key === 'diffKind' ? undefined : value))).toBe(
      JSON.stringify(expected),
    );
    expect(parts(shown).every((part) => part.diffKind === (removed ? 'delete' : 'insert'))).toBe(
      true,
    );
    expect(removed ? result.after : result.before).toEqual(parseMarkup('', globals).lines);
  },
);

it('marks changed words on both sides, preserves unchanged words, and never parses broken source fragments', () => {
  const result = renderedDiff('<pve Deals 20 damage />', '<pve Deals 30 damage />', globals);
  expect(
    parts(result.before)
      .filter((part) => part.diffKind)
      .map((part) => part.text)
      .join(''),
  ).toBe('20');
  expect(
    parts(result.after)
      .filter((part) => part.diffKind)
      .map((part) => part.text)
      .join(''),
  ).toBe('30');
  expect(
    parts(result.after)
      .map((part) => part.text)
      .join(''),
  ).toBe('Deals 30 damage');
});

it.each([
  ['<pve Same />', '<pvp Same />'],
  ['<background Same />', 'Same'],
  ['<primary/>', '<special/>'],
  ['<link Same [https://example.com/a] />', '<link Same [https://example.com/b] />'],
])('keeps semantic changes visible: %s → %s', (before, after) => {
  const result = renderedDiff(before, after, globals);
  expect(parts(result.before).some((part) => part.diffKind === 'delete')).toBe(true);
  expect(parts(result.after).some((part) => part.diffKind === 'insert')).toBe(true);
  expect(changedSourceLines(before, after)).toContain('line 1');
});

it('locates a source-only change even when the real renderer outputs identical lines', () => {
  const before = 'Same\nvar unused = 1',
    after = 'Same\nvar unused = 2';
  expect(parseMarkup(before, globals).lines).toEqual(parseMarkup(after, globals).lines);
  expect(changedSourceLines(before, after)).toBe(
    'Source changed: previous line 2; current line 2. Raw shows markup edits.',
  );
});

it('renders real imports and legacy tables without dropping their differences', () => {
  const result = renderedDiff(
    'import main from 42\n< table wide >\n| Old\n<$>',
    'import main from 43\n< table wide >\n| New\n<$>',
    {
      ...globals,
      imports: { 42: '<pve Previous />', 43: '<pvp Current />' },
    },
  );
  expect(
    parts(result.before)
      .filter((part) => part.diffKind)
      .map((part) => part.text)
      .join(''),
  ).toContain('Previous');
  expect(
    parts(result.after)
      .filter((part) => part.diffKind)
      .map((part) => part.text)
      .join(''),
  ).toContain('New');
});


it('marks changed title bodies even when the visible anchor text is unchanged', () => {
  const result = renderedDiff(
    'title Detail (\nOld detail\n)\n<title Info [Detail] />',
    'title Detail (\nNew detail\n)\n<title Info [Detail] />',
    globals,
  );
  const before = parts(result.before).find((part) => part.title);
  const after = parts(result.after).find((part) => part.title);
  expect(before?.text).toBe('Info');
  expect(after?.text).toBe('Info');
  expect(before?.diffKind).toBe('delete');
  expect(after?.diffKind).toBe('insert');
  expect(
    parts(after?.title ?? [])
      .map((part) => part.text)
      .join(''),
  ).toContain('New detail');
});


const marked = (lines: MarkupLine[]) =>
  parts(lines)
    .filter((part) => part.diffKind)
    .map((part) => part.text);

it('joins adjacent changed words into one highlighted run', () => {
  // 6 changed of 20 ink characters: a small edit stays inline.
  const result = presentDiff(renderedDiff('Keep a b c ending', 'Keep x y z ending', globals));
  expect(marked(result.before)).toEqual(['a b c']);
  expect(marked(result.after)).toEqual(['x y z']);
  expect(parts(result.after).map((part) => part.text)).toEqual(['Keep ', 'x y z', ' ending']);
});

it('keeps the spaces at a run edge with the unchanged text', () => {
  // The owner's Working diff: three replaced words, then unchanged text.
  const result = presentDiff(
    renderedDiff(
      'Being in Combat for 12 seconds grants a Stack of Chaos Reshaped for 7 seconds.',
      'Whilst fighting foes for 12 seconds grants a Stack of Chaos Reshaped for 7 seconds.',
      globals,
    ),
  );
  expect(marked(result.before)).toEqual(['Being in Combat']);
  expect(marked(result.after)).toEqual(['Whilst fighting foes']);
});

it('marks only the changed words of a rewritten line; common words stay unmarked', () => {
  const result = presentDiff(
    renderedDiff('The quick brown fox jumps', 'A slow red fox sleeps', globals),
  );
  expect(marked(result.before)).toEqual(['The quick brown', 'jumps']);
  expect(marked(result.after)).toEqual(['A slow red', 'sleeps']);
  expect(result.rows).toEqual([[0, 0]]);
});

it('aligns rows: a split line keeps its first part beside the old line, the rest below', () => {
  const result = presentDiff(
    renderedDiff(
      'Head! While holding a charge.\nSame tail',
      'Head!\nWhile Chaos Reshaped is active now.\nSame tail',
      globals,
    ),
  );
  expect(result.rows).toEqual([
    [0, 0],
    [null, 1],
    [1, 2],
  ]);
});

it('pairs unlinked lines between anchors in order (a total rewrite sits beside its old line)', () => {
  expect(
    alignRows(3, 3, [
      [0, 0],
      [2, 2],
    ]),
  ).toEqual([
    [0, 0],
    [1, 1],
    [2, 2],
  ]);
  expect(alignRows(2, 1, [[1, 0]])).toEqual([
    [0, null],
    [1, 0],
  ]);
  expect(alignRows(0, 2, [])).toEqual([
    [null, 0],
    [null, 1],
  ]);
});

it('keeps unchanged lines and one-sided diffs as they were', () => {
  const result = presentDiff(renderedDiff('Same line\nOld', 'Same line\nNew', globals));
  expect(marked(result.before)).toEqual(['Old']);
  expect(marked(result.after)).toEqual(['New']);
  expect(parts(result.after)[0]).toEqual({ text: 'Same line' });
  const added = presentDiff(renderedDiff('', 'Only new', globals));
  expect(marked(added.after)).toEqual(['Only new']);
});


it('compares both production variants', async () => {
  const { compareDiffOutput } = await import('./renderedDiff');
  const { before, after } = await import('./fixtures/golden-tricorn.json');
  const globals = { variables: 'var e = 🡅', titles: '' };
  expect(compareDiffOutput(before, after, globals)).toMatchObject({
    base: false,
    enhanced: false,
  });
  expect(compareDiffOutput(after, after.replace('8 seconds', '9 seconds'), globals)).toMatchObject({
    base: false,
    enhanced: true,
  });
  expect(
    compareDiffOutput(
      after,
      after.replace(
        'var refresh = refresh the buff duration.',
        'var refresh = renew the buff duration.',
      ),
      globals,
    ),
  ).toMatchObject({ base: true, enhanced: false });
  expect(compareDiffOutput('Same\n// old', 'Same\n// new', globals)).toMatchObject({
    base: false,
    enhanced: false,
  });
});


it('detects the recorded Chaos Reshaped history text change', async () => {
  const { compareDiffOutput } = await import('./renderedDiff');
  const { before, after } = await import('./fixtures/chaos-reshaped.json');
  expect(compareDiffOutput(before, after, { variables: '', titles: '' })).toMatchObject({
    base: true,
    enhanced: true,
  });
});
});

describe("revert", () => {
const current: Tooltip = {
  hash: 123,
  text: {
    en: { text: 'Current', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'alice' },
    de: { text: 'Aktuell', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'bob' },
    fr: { text: 'Courant', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'carol' },
  },
  associated: [{ hash: 456, kind: 'related' as const }],
};

const version: Tooltip = {
  hash: 123,
  text: { en: { text: 'Old', updatedAt: '2025-01-01T00:00:00Z', updatedBy: 'dan' } },
  associated: [],
};

describe('history draft restoration', () => {
  it('restores legacy text while preserving every non-text field', () => {
    const rich: Tooltip = {
      ...current,
      custom: { name: 'Custom', categoryId: 'weapon-mod' },
      bungieSnapshot: { description: 'Snapshot', snapshotAt: '2026-10-01T00:00:00Z' },
      compendium: {
        gid: '1',
        rowKey: 'row',
        snapshot: { plain: '', runs: [] },
        snapshotAt: '2026-10-01T00:00:00Z',
      },
      archive: {
        removedAt: '2026-10-01T00:00:00Z',
        lastSeen: { name: 'Old name', categoryId: 'weapon-mod', manifestVersion: 'pinned' },
        note: 'Keep',
      },
      legacy: { uploadedBy: 'owner' },
    };
    const result = restoreLegacyText(
      rich,
      version,
      { id: 1, login: 'alice', role: 'editor' },
      true,
    );
    expect({ ...result, text: {} }).toEqual({ ...rich, text: {} });
    expect(result.text.en?.text).toBe('Old');
    expect(result.text.de).toEqual(rich.text.de);
    expect(rich.text.de).toBeDefined();
  });
  it('limits legacy restore to assigned languages and verified identities', () => {
    const user = { id: 2, login: 'bob', role: 'translator' as const, languages: ['de' as const] };
    const result = restoreLegacyText(current, version, user, true);
    expect(result.text.en).toEqual(current.text.en);
    expect(result.text.de).toEqual(current.text.de);
    expect(result.associated).toEqual(current.associated);
    expect(() => restoreLegacyText(current, version, user, false)).toThrow('not verified');
    expect(() => restoreLegacyText(current, version, { ...user, role: null }, true)).toThrow(
      'permission',
    );
    expect(() => restoreLegacyText(current, { ...version, hash: 456 }, user, true)).toThrow(
      'different tooltip',
    );
  });
  it('restores English and shown fields without changing hidden languages', () => {
    const result = revertDraft(
      current,
      version,
      { id: 1, login: 'alice', role: 'editor' },
      englishScope,
    );
    expect(result).toEqual({ ...version, text: { ...current.text, en: version.text.en } });
    expect(result).not.toBe(version);
    expect(current.associated).toEqual([{ hash: 456, kind: 'related' as const }]);
  });
  it('restores only assigned translator languages, including absent historical text', () => {
    const result = revertDraft(
      current,
      version,
      {
        id: 2,
        login: 'bob',
        role: 'translator',
        languages: ['de'],
      },
      { languages: ['en', 'de'], fields: ['associated'] },
    );
    expect(result.text.de).toBeUndefined();
    expect(result.text.en).toEqual(current.text.en);
    expect(result.text.fr).toEqual(current.text.fr);
    expect(result.associated).toEqual(current.associated);
  });
  it('restored translations keep the English revision they were written against', () => {
    const old: Tooltip = {
      hash: 123,
      text: {
        en: { text: 'Old', updatedAt: '2025-01-01T00:00:00Z', updatedBy: 'dan' },
        de: {
          text: 'Alt',
          updatedAt: '2025-01-02T00:00:00Z',
          updatedBy: 'eve',
          sourceUpdatedAt: '2024-12-01T00:00:00Z',
        },
        fr: { text: 'Ancien', updatedAt: '2025-01-02T00:00:00Z', updatedBy: 'eve' },
      },
      associated: [],
    };
    const manager = {
      id: 5,
      login: 'erin',
      role: 'translator' as const,
      languages: ['de', 'fr'] as ['de', 'fr'],
    };
    const scope = { languages: ['en', 'de'] as const, fields: [] };
    const scoped = revertDraft(current, old, manager, scope, true);
    expect(scoped.text.de?.sourceUpdatedAt).toBe('2024-12-01T00:00:00Z');
    expect(scoped.text.en).toEqual(current.text.en);
    // A legacy entry without a source: that revision's English.
    const whole = revertDraft(current, old, manager, undefined, true);
    expect(whole.text.fr?.sourceUpdatedAt).toBe('2025-01-01T00:00:00Z');
    // A rebased draft base copies the stored entry exactly.
    expect(revertDraft(current, old, manager).text.fr).toEqual(old.text.fr);
  });
  it('rejects users without permissions and versions for another hash', () => {
    expect(() => revertDraft(current, version, { id: 1, login: 'x', role: null })).toThrow(
      'permission',
    );
    expect(() =>
      revertDraft(current, { ...version, hash: 456 }, { id: 1, login: 'x', role: 'editor' }),
    ).toThrow('different tooltip');
  });
});


describe('upload rollback', () => {
  it('offers an upload only for /save commits that changed the language', () => {
    const message = 'Translate\n\nClarity-Changed: 123=de,fr;124=en,associations';
    expect(uploadChanged(message, 'de')).toBe(true);
    expect(uploadChanged(message, 'fr')).toBe(true);
    expect(uploadChanged(message, 'es')).toBe(false);
    expect(uploadChanged('Publish batch', 'de')).toBe(false);
    // Only the Worker-written final paragraph counts; a line in the person's message does not.
    const forged = 'Fix typo\n\nClarity-Changed: 125=fr\n\nClarity-Changed: 125=de;126=de';
    expect(uploadChanged(forged, 'de')).toBe(true);
    expect(uploadChanged(forged, 'fr')).toBe(false);
    expect(uploadChanged('Clarity-Changed: 1=de\n\nPlain message', 'de')).toBe(false);
  });
});
});

describe("scope", () => {
const stamp = { updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'a' };

const current: Tooltip = {
  hash: 1,
  associated: [{ hash: 2, kind: 'related' as const }],
  text: {
    en: { text: 'Current', ...stamp },
    de: { text: 'Aktuell', ...stamp },
    fr: { text: 'Actuel', ...stamp },
  },
};

const old: Tooltip = {
  hash: 1,
  associated: [],
  text: {
    en: { text: 'Old', ...stamp },
    de: { text: 'Alt', ...stamp },
    fr: { text: 'Vieux', ...stamp },
  },
};

describe('history view scope', () => {
  it('classifies single-language, multilingual, shared-only, and initial/deleted revisions', () => {
    const german = { ...current, text: { ...current.text, de: old.text.de } };
    expect(classifyRevision(current, german)).toEqual({ languages: ['de'], fields: [] });
    expect(isRelevant(classifyRevision(current, german), englishScope)).toBe(false);
    expect(isRelevant(classifyRevision(current, german), viewScope('de', false))).toBe(true);
    expect(classifyRevision(current, old)).toEqual({
      languages: ['en', 'de', 'fr'],
      fields: ['associated'],
    });
    expect(classifyRevision(current, { ...current, associated: [] })).toEqual({
      languages: [],
      fields: ['associated'],
    });
    expect(isRelevant(classifyRevision(null, old), englishScope)).toBe(true);
    expect(isRelevant(classifyRevision(current, null), englishScope)).toBe(true);
  });
  it('projects both sides of comparison without hidden text or fields', () => {
    const scope = viewScope('de', true);
    const before = projectHistory(old, scope)!;
    const after = projectHistory(current, scope)!;
    expect(Object.keys(before.text)).toEqual(['en', 'de']);
    expect(Object.keys(after.text)).toEqual(['en', 'de']);
    expect(before.associated).toEqual(after.associated);
    expect(projectHistory(null, scope)).toBeNull();
  });
  it('restores English and shown fields while preserving German, French, and hidden metadata', () => {
    const result = revertDraft(current, old, { id: 1, login: 'a', role: 'editor' }, englishScope);
    expect(result.text.en).toEqual(old.text.en);
    expect(result.text.de).toEqual(current.text.de);
    expect(result.text.fr).toEqual(current.text.fr);
    expect(result.associated).toEqual(old.associated);
    expect(current.text.en?.text).toBe('Current');
  });
  it('intersects translator permissions with the shown language, always preserving English', () => {
    const result = revertDraft(
      current,
      old,
      { id: 1, login: 't', role: 'translator', languages: ['en', 'de', 'fr'] },
      viewScope('de', false),
    );
    expect(result.text.en).toEqual(current.text.en);
    expect(result.text.de).toEqual(old.text.de);
    expect(result.text.fr).toEqual(current.text.fr);
    expect(result.associated).toEqual(current.associated);
  });
  it('restores only legacy English text, preserving hidden languages and shared fields', () => {
    const result = restoreLegacyText(current, old, { id: 1, login: 'a', role: 'editor' }, true);
    expect(result.text.en).toEqual(old.text.en);
    expect(result.text.de).toEqual(current.text.de);
    expect(result.associated).toEqual(current.associated);
  });
});


it('reads the "No translation impact" audit line only from the Worker-written final block', () => {
  const saved =
    'Fix typo\n\nClarity-No-Translation-Impact: 123,77\nClarity-Changed: 123=en;77=en;8=en';
  expect(noImpactFromTrailer(saved, 123)).toBe(true);
  expect(noImpactFromTrailer(saved, 77)).toBe(true);
  expect(noImpactFromTrailer(saved, 8)).toBe(false);
  expect(noImpactFromTrailer(saved, 12)).toBe(false);
  expect(noImpactFromTrailer(saved.replace(/\n/g, '\r\n'), 123)).toBe(true);
  // A commit message's own text cannot forge it: the Worker's block follows it.
  expect(
    noImpactFromTrailer(
      'Fix\n\nClarity-No-Translation-Impact: 123\n\nClarity-Changed: 123=en',
      123,
    ),
  ).toBe(false);
  expect(noImpactFromTrailer('Clarity-No-Translation-Impact: 123', 123)).toBe(false);
  expect(noImpactFromTrailer('Fix\n\nClarity-Changed: 123=en', 123)).toBe(false);
});


it('reads only this tooltip from the last save trailer, and rejects unknown hints', () => {
  expect(
    changesFromTrailer(
      'Batch\n\nClarity-Changed: 123=fr\n\nClarity-Changed: 123=en,associations;124=de',
      123,
    ),
  ).toEqual({ languages: ['en'], fields: ['associated'] });
  expect(changesFromTrailer('Clarity-Changed: 123=en;124=de', 124)).toEqual({
    languages: ['de'],
    fields: [],
  });
  expect(changesFromTrailer('Clarity-Changed: 123=none', 123)).toEqual({
    languages: [],
    fields: [],
  });
  for (const message of [
    'Old revision',
    'Clarity-Changed: 123=en,unknown',
    'Clarity-Changed: 123=en;123=de',
    'Clarity-Changed: 456=fr',
  ])
    expect(changesFromTrailer(message, 123)).toBeUndefined();
});


it('reads per-tooltip carry hints independently of trailer order, including CRLF', () => {
  for (const lines of [
    'Clarity-Changed: 123=en,de;456=en,it\nClarity-Carried: 123=de,fr;456=it',
    'Clarity-Carried: 123=de,fr;456=it\nClarity-Changed: 123=en,de;456=en,it',
  ]) {
    const message = `Balance\n\nClarity-No-Translation-Impact: 123\n${lines}`;
    expect(carriedFromTrailer(message, 123)).toEqual(['de', 'fr']);
    expect(carriedFromTrailer(message.replaceAll('\n', '\r\n'), 456)).toEqual(['it']);
    expect(carriedFromTrailer(message, 12)).toEqual([]);
    expect(changesFromTrailer(message, 123)?.languages).toEqual(['en', 'de']);
    expect(noImpactFromTrailer(message, 123)).toBe(true);
  }
});

it('ignores absent, forged body, and malformed carry hints without errors', () => {
  for (const value of [
    '',
    'de,fr',
    '123=en',
    '123=xx',
    '123=de,de',
    '123=de;123=fr',
    '123=de;',
    '123=de;456=xx',
  ]) {
    expect(carriedFromTrailer(`Save\n\nClarity-Carried: ${value}`, 123)).toEqual([]);
  }
  expect(
    carriedFromTrailer('Clarity-Carried: 123=de\n\nSave\n\nClarity-Changed: 123=en', 123),
  ).toEqual([]);
  expect(
    carriedFromTrailer('Save\n\nClarity-Carried: 123=de\nClarity-Carried: 123=fr', 123),
  ).toEqual([]);
});
});
