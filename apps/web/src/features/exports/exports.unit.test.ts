import { legacyPresets, newStyleFile, styles, styleShapes } from '@clarity/export';
import { configSchema, type ExportConfig, immutableChanges, migrateConfig, type StyleFile, symbolIds } from '@clarity/export/config';
import { describe, expect, it, test } from 'vitest';
import { addFile, changedRows, everyCategory, fileKey, fromConfig, isDirty, type ProjectState, rebase, removeFile, renameFile, resetRow, resetRows, rowChanged, rowValue, ruleForMode, setArrowFallback, setData, setPreset, setRow, setShape, toConfig, toggleData } from './configModel';
import { randomFiles } from './testConfigs';
import { compile } from 'sass';
import { fileURLToPath } from 'node:url';
import { isStructuredLines, lastEdit, outputRows, renderLine, rowKeys } from './output';
import { elementTagNames, markupSnippetExamples, markupSymbols, markupTags, type MarkupTransform, markupTransforms, parseMarkup, showcaseGlobals, showcaseText } from '@clarity/core';
import { markupEntries } from '../editor/suggest/snippetTestSupport';
import { helpRows } from '../editor/help/reference';
import { isFailure, noticeSchema, noticeText } from './site';

describe("configModel", () => {
const uid = (n: number) => `u${String(n).padStart(15, '0')}`;

const categories = ['weapon-trait', 'weapon-frame', 'armor-set-bonus', 'armor-mod-general'];


/** Fixtures: the P3 load-test project shape, every preset, both shapes, and random files. */
function fixtures(): ExportConfig[] {
  const configs: ExportConfig[] = [];
  configs.push({
    schema: 1,
    id: 'legacy',
    name: 'Every legacy preset',
    files: legacyPresets.slice(0, 3).map((preset, n) => ({
      id: `l-${preset.toLowerCase()}`,
      uid: uid(n),
      formatVersion: 1 as const,
      preset,
    })),
  });
  configs.push({
    schema: 1,
    id: 'legacy-b',
    name: 'More legacy presets',
    files: legacyPresets.slice(3, 6).map((preset, n) => ({
      id: `l-${preset.toLowerCase()}`,
      uid: uid(10 + n),
      formatVersion: 1 as const,
      preset,
    })),
  });
  configs.push({
    schema: 1,
    id: 'legacy-c',
    name: 'Last legacy presets',
    files: legacyPresets.slice(6).map((preset, n) => ({
      id: `l-${preset.toLowerCase()}`,
      uid: uid(20 + n),
      formatVersion: 1 as const,
      preset,
    })),
  });
  for (const shape of ['lines', 'text'] as const)
    configs.push({
      schema: 1,
      id: `styles-${shape}`,
      name: `Styles, ${shape}`,
      files: styles.slice(0, 3).map((style, n) => ({
        ...newStyleFile(`s-${style}`, style, undefined, shape),
        uid: uid(30 + n),
      })),
    });
  configs.push({
    schema: 1,
    id: 'random',
    name: 'Random',
    files: randomFiles(3, categories).map((file, n) => ({ ...file, uid: uid(40 + n) })),
    retained: [
      {
        path: 'random/v1/old.json',
        uid: uid(99),
        formatVersion: 1,
        snapshot: { id: 'old', uid: uid(99), formatVersion: 1, preset: 'dim' },
        until: '2027-02-11T12:00:00.000Z',
      },
    ],
  });
  return configs.map((config) => configSchema.parse(config));
}


const bytes = (config: ExportConfig) => JSON.stringify(config);

const firstKey = (state: ProjectState) => state.config.files[0]!.uid!;


describe('G-ROUNDTRIP', () => {
  it('config -> page state -> config is identical for fixtures and every preset', () => {
    for (const config of fixtures()) {
      const state = fromConfig(config, 'a'.repeat(40));
      expect(bytes(toConfig(state))).toBe(bytes(config));
      expect(isDirty(state)).toBe(false);
      // The stored JSON as the Worker returns it reads back identically too.
      expect(bytes(migrateConfig(JSON.parse(bytes(toConfig(state)))))).toBe(bytes(config));
    }
  });

  it('every page edit undone by hand gives back the saved bytes', () => {
    for (const config of fixtures().filter((candidate) => candidate.id.startsWith('styles'))) {
      const start = fromConfig(config, 'a'.repeat(40));
      const key = firstKey(start);
      const file = start.config.files[0] as StyleFile;
      const steps: [
        string,
        (state: ProjectState) => ProjectState,
        (state: ProjectState) => ProjectState,
      ][] = [
        [
          'category',
          (state) => toggleData(state, key, 'categories', ['weapon-trait'], true),
          (state) => toggleData(state, key, 'categories', ['weapon-trait'], false),
        ],
        [
          'language',
          (state) => toggleData(state, key, 'languages', ['de'], true),
          (state) => toggleData(state, key, 'languages', ['de'], false),
        ],
        [
          'key',
          (state) => toggleData(state, key, 'keys', ['name'], false),
          (state) => toggleData(state, key, 'keys', ['name'], true),
        ],
        [
          'flag',
          (state) => setData(state, key, 'includeShowcase', true),
          (state) => setData(state, key, 'includeShowcase', file.data.includeShowcase),
        ],
        [
          'rename',
          (state) => renameFile(state, key, 'renamed'),
          (state) => renameFile(state, key, file.id),
        ],
      ];
      for (const symbol of symbolIds) {
        const rule = file.format.symbols[symbol];
        const other = rule?.mode === 'drop' ? 'replace' : 'drop';
        steps.push([
          `symbol ${symbol}`,
          (state) =>
            setRow(
              state,
              key,
              symbol,
              ruleForMode(state, state.config.files[0] as StyleFile, symbol, other),
            ),
          (state) =>
            setRow(
              state,
              key,
              symbol,
              ruleForMode(state, state.config.files[0] as StyleFile, symbol, rule!.mode),
            ),
        ]);
      }
      for (const [name, edit, undo] of steps) {
        const edited = edit(start);
        expect(isDirty(edited), name).toBe(true);
        expect(bytes(undo(edited).config), name).toBe(bytes(config));
      }
    }
  });

  it('Replace values come back after switching away and back', () => {
    const config = fixtures().find((candidate) => candidate.id === 'styles-text')!;
    const start = fromConfig(config, 'a'.repeat(40));
    const key = firstKey(start);
    const file = () => (state: ProjectState) => state.config.files[0] as StyleFile;
    let state = setRow(start, key, 'bold', { mode: 'replace', before: '<b>', after: '</b>' });
    state = setRow(state, key, 'bold', ruleForMode(state, file()(state), 'bold', 'drop'));
    state = setRow(state, key, 'bold', ruleForMode(state, file()(state), 'bold', 'replace'));
    expect(file()(state).format.symbols.bold).toEqual({
      mode: 'replace',
      before: '<b>',
      after: '</b>',
    });
  });

  it('marks rows changed from the style and resets rows and sections', () => {
    const config = fixtures().find((candidate) => candidate.id === 'styles-lines')!;
    let state = fromConfig(config, 'a'.repeat(40));
    const key = firstKey(state);
    const file = () => state.config.files[0] as StyleFile;
    expect(changedRows(file())).toEqual([]);
    state = setRow(state, key, 'arc', { mode: 'drop' });
    state = setRow(state, key, 'titles', { mode: 'drop' });
    expect(rowChanged(file(), 'arc')).toBe(true);
    expect(changedRows(file())).toEqual(['arc', 'titles']);
    state = resetRow(state, key, 'arc');
    expect(changedRows(file())).toEqual(['titles']);
    state = resetRows(state, key, changedRows(file()));
    expect(bytes(state.config)).toBe(bytes(config));
  });

  it('switching style seeds its format; legacy presets take no data; shape text drops keep', () => {
    const config = fixtures().find((candidate) => candidate.id === 'styles-lines')!;
    let state = fromConfig(config, 'a'.repeat(40));
    const key = firstKey(state);
    state = setPreset(state, key, 'markdown');
    const markdown = state.config.files[0] as StyleFile;
    expect(markdown.uid).toBe(key);
    expect(markdown.formatVersion).toBe(2);
    expect(markdown.shape).toBe(styleShapes.markdown);
    expect(changedRows(markdown)).toEqual([]);
    state = setPreset(state, key, 'dim');
    expect(state.config.files[0]).toEqual({
      id: markdown.id,
      uid: key,
      formatVersion: 1,
      preset: 'dim',
    });
    state = setPreset(state, key, 'structured');
    state = setShape(state, key, 'text');
    const text = state.config.files[0] as StyleFile;
    expect(text.formatVersion).toBe(2);
    expect(Object.values(text.format.symbols).some((rule) => rule?.mode === 'keep')).toBe(false);
    expect(configSchema.safeParse(state.config).success).toBe(true);
  });

  it('a new file is the approved default: the file DIM had before the partner files were deleted', () => {
    // Live-Clarity-Database 9c3f6238, exports/projects/dim.json, without its uid.
    const sandboxPerks = [
      'exotic-armor', 'exotic-class-item', 'armor-mod', 'armor-set-bonus', 'activity-mod',
      'artifact-perk', 'weapon-part', 'exotic-weapon-part', 'weapon-trait', 'exotic-weapon-trait',
      'origin-trait', 'enhanced-weapon-trait', 'weapon-frame', 'exotic-frame', 'enhanced-frame',
      'exotic-catalyst', 'weapon-mod', 'enhanced-weapon-part', 'enhanced-origin-trait',
      'enhanced-weapon-mod', 'fragment', 'aspect', 'super', 'grenade-ability', 'melee-ability',
      'class-ability', 'ghost-mod',
    ];
    const itemCategories = [
      ...sandboxPerks.filter((id) => id !== 'armor-set-bonus' && id !== 'ghost-mod'),
      'movement-ability', 'keyword', 'ghost-mod',
    ];
    const keep = { mode: 'keep' };
    const dim = {
      id: 'descriptions',
      formatVersion: 2,
      preset: 'structured',
      shape: 'lines',
      data: {
        categories: itemCategories,
        sandboxPerks,
        languages: ['en'],
        languageFiles: 'combined',
        keys: ['name', 'edited'],
        bungieIdentical: false,
      },
      format: {
        symbols: Object.fromEntries(
          [
            'kinetic', 'arc', 'solar', 'stasis', 'void', 'strand', 'prismatic', 'heavy', 'primary',
            'special', 'barrier', 'overload', 'unstoppable', 'hunter', 'titan', 'warlock', 'arrow',
            'enhancedArrow', 'bold', 'exotic', 'pve', 'pvp', 'elementText',
          ].map((symbol) => [symbol, keep]),
        ),
        titles: keep,
        links: keep,
        elementTags: true,
        spacer: 'keep',
      },
    };
    // The generator's category order, with what each category has in the published build.
    const options = [
      ...sandboxPerks.slice(0, -1), 'movement-ability', 'keyword', 'ghost-mod',
    ].map((id) => ({
      id,
      inventoryItems: id !== 'armor-set-bonus',
      sandboxPerks: id !== 'movement-ability' && id !== 'keyword',
      empty: false,
    }));
    const project = configSchema.parse({ schema: 1, id: 'dim', name: 'DIM', files: [] });
    const lists = everyCategory(options);
    const state = addFile(fromConfig(project, 'a'.repeat(40)), 'structured', lists);
    expect(JSON.stringify(state.config.files)).toBe(JSON.stringify([dim]));
    expect(configSchema.safeParse(state.config).success).toBe(true);
  });

  it('without the engine list a new file takes every catalog category, by its current name', () => {
    const ids = ['weapon-trait-exotic', 'armor-mod-combat', 'ghost-mod'].map((id) => ({ id }));
    expect(everyCategory(null, ids)).toEqual({
      categories: ['exotic-weapon-trait', 'ghost-mod'],
      sandboxPerks: ['exotic-weapon-trait', 'ghost-mod'],
    });
  });

  it('adds up to three files with free ids and removes them', () => {
    let state = fromConfig(
      configSchema.parse({ schema: 1, id: 'empty', name: 'Empty', files: [] }),
      'a'.repeat(40),
    );
    state = addFile(addFile(addFile(state)));
    expect(state.config.files.map((file) => file.id)).toEqual(['descriptions', 'file-2', 'file-3']);
    expect(configSchema.safeParse(state.config).success).toBe(true);
    state = removeFile(state, 'new:file-2');
    expect(state.config.files.map((file) => file.id)).toEqual(['descriptions', 'file-3']);
  });

  it('after a 409 keeps the edited files on the newest stored config', () => {
    const config = fixtures().find((candidate) => candidate.id === 'styles-lines')!;
    let state = fromConfig(config, 'a'.repeat(40));
    state = setRow(state, firstKey(state), 'arc', { mode: 'drop' });
    const stored = structuredClone(config);
    stored.name = 'Renamed by a maintainer';
    (stored.files[1] as StyleFile).data.languages = ['en', 'fr'];
    const next = rebase(state, stored, 'b'.repeat(40));
    expect(next.revision).toBe('b'.repeat(40));
    expect(next.config.name).toBe('Renamed by a maintainer');
    expect((next.config.files[0] as StyleFile).format.symbols.arc).toEqual({ mode: 'drop' });
    expect((next.config.files[1] as StyleFile).data.languages).toEqual(['en', 'fr']);
    expect(isDirty(next)).toBe(true);
  });

  it('a page file without a uid is the stored file the server created with its id', () => {
    const config = fixtures().find((candidate) => candidate.id === 'styles-lines')!;
    let state = fromConfig({ ...config, files: config.files.slice(0, 1) }, 'a'.repeat(40));
    state = addFile(state);
    const added = state.config.files[1]!;
    // The server stored the page's own save: the new file now has a uid.
    const stored = { ...state.config, files: [state.config.files[0]!, { ...added, uid: uid(77) }] };
    const unchanged = rebase(state, stored, 'b'.repeat(40));
    expect(unchanged.config.files.map((file) => file.uid)).toEqual([uid(30), uid(77)]);
    expect(isDirty(unchanged)).toBe(false);
    // Edited since (same id): the edit stays, on the stored uid, with no second copy.
    const edited = toggleData(state, fileKey(added), 'languages', ['de'], true);
    const kept = rebase(edited, stored, 'b'.repeat(40));
    expect(kept.config.files).toHaveLength(2);
    expect(kept.config.files[1]).toMatchObject({ id: 'descriptions', uid: uid(77) });
    expect((kept.config.files[1] as StyleFile).data.languages).toContain('de');
    expect(isDirty(kept)).toBe(true);
  });

  it('rebases a legacy draft using a pre-uid saved ID onto a free URL', () => {
    const file = newStyleFile('a1', 'markdown');
    const config: ExportConfig = { schema: 1, id: 'example', name: 'Example', files: [file] };
    let state = fromConfig(config, 'a'.repeat(40));
    state = renameFile(state, fileKey(file), 'renamed');
    state = addFile(state);
    // A draft from before the input reserved saved IDs may already use the original ID.
    state = renameFile(state, fileKey(state.config.files[1]!), 'a1');
    state = toggleData(state, 'new:a1', 'languages', ['de'], true);
    const stored = { ...config, files: [{ ...file, uid: uid(1) }] };

    const next = rebase(state, stored, 'b'.repeat(40));
    expect(next.config.files).toMatchObject([
      { id: 'renamed', uid: uid(1) },
      { id: 'descriptions', data: { languages: ['en', 'de'] } },
    ]);
    expect(next.config.files[1]!.uid).toBeUndefined();
    expect(next.relocatedDrafts).toEqual([{ from: 'a1', to: 'descriptions' }]);
    expect(immutableChanges(stored, configSchema.parse(next.config))).toEqual([]);
  });

  it('migrates schema n -> n+1 on load and refuses unknown keys', () => {
    const v0 = { schema: 1, id: 'old', name: 'Old', files: [], legacyName: 'x' };
    const table = {
      1: (config: Record<string, unknown>) => {
        const next: Record<string, unknown> = { ...config, schema: 2 };
        delete next.legacyName;
        return next;
      },
    };
    const migrated = migrateConfig(v0, table, 2) as unknown as Record<string, unknown>;
    expect(migrated).toEqual({ schema: 2, id: 'old', name: 'Old', files: [] });
    expect(() => migrateConfig({ ...v0 })).toThrow();
    expect(() =>
      migrateConfig({
        schema: 1,
        id: 'x1',
        name: 'X',
        files: [{ ...newStyleFile('a1', 'plain'), extra: true }],
      }),
    ).toThrow();
  });
});


it('clarityV2 arrow formatting restores the original config when toggled back', () => {
  const config: ExportConfig = {
    schema: 1,
    id: 'arrows',
    name: 'Arrows',
    files: [{ id: 'symbol-file', preset: 'clarityV2', formatVersion: 1 }],
  };
  const state = fromConfig(config, 'revision');
  const key = fileKey(config.files[0]);
  const fallback = setArrowFallback(state, key, true);
  expect(fallback.config.files[0]).toHaveProperty('arrowFallback', true);
  expect(setArrowFallback(fallback, key, false).config).toEqual(config);
});


it('changing a structured export to text keeps arrows as portable text', () => {
  const file = newStyleFile('arrow-file', 'structured');
  const state = fromConfig({ schema: 1, id: 'arrows', name: 'Arrows', files: [file] }, 'revision');
  const next = setShape(state, fileKey(file), 'text').config.files[0] as StyleFile;
  expect(next.format.symbols.arrow).toEqual({ mode: 'replace', before: '→', after: '' });
});


it('shows the effective portable arrow default for older text-shape configs', () => {
  const file = newStyleFile('old-arrow', 'plain');
  delete file.format.symbols.arrow;
  expect(rowValue(file.format, 'arrow', file.shape)).toEqual({
    mode: 'replace',
    before: '→',
    after: '',
  });
  expect(rowChanged(file, 'arrow')).toBe(false);

  file.format.symbols.arrow = { mode: 'replace', text: '→' };
  expect(rowChanged(file, 'arrow')).toBe(false);
  file.format.symbols.arrow = { mode: 'replace', before: '', after: '→' };
  expect(rowChanged(file, 'arrow')).toBe(false);
  file.format.symbols.arrow = { mode: 'replace', text: '=>' };
  expect(rowChanged(file, 'arrow')).toBe(true);
});


describe('element tags default', () => {
  const empty: ExportConfig = { schema: 1, id: 'tags', name: 'Tags', files: [] };

  it('is on for a new file and after a style switch, and counts as the style value', () => {
    for (const style of styles) {
      const added = addFile(fromConfig(empty, 'revision'), style);
      const file = added.config.files[0] as StyleFile;
      expect(file.format.elementTags).toBe(true);
      expect(rowChanged(file, 'elementTags')).toBe(false);
      const legacy = setPreset(added, fileKey(file), 'dim');
      const back = setPreset(legacy, fileKey(file), style).config.files[0] as StyleFile;
      expect(back.format.elementTags).toBe(true);
    }
  });

  it('keeps a saved file with element tags off byte for byte, marked as changed', () => {
    const file = newStyleFile('off', 'structured');
    file.format.elementTags = false;
    const config: ExportConfig = { ...empty, files: [{ ...file, uid: uid(1) }] };
    const state = fromConfig(config, 'revision');
    expect(JSON.stringify(toConfig(state))).toBe(JSON.stringify(config));
    expect(rowChanged(state.config.files[0] as StyleFile, 'elementTags')).toBe(true);
  });

  it('element symbols are on without a key; only off is written, and reset removes it', () => {
    const file = { ...newStyleFile('symbols', 'structured'), uid: uid(1) };
    const config: ExportConfig = { ...empty, files: [file] };
    const state = fromConfig(config, 'revision');
    const key = fileKey(file);
    expect(rowValue(file.format, 'elementSymbols')).toBe(true);
    expect(rowChanged(file, 'elementSymbols')).toBe(false);
    const off = setRow(state, key, 'elementSymbols', false);
    const offFile = off.config.files[0] as StyleFile;
    expect(offFile.format.elementSymbols).toBe(false);
    expect(rowChanged(offFile, 'elementSymbols')).toBe(true);
    expect(configSchema.safeParse(toConfig(off)).success).toBe(true);
    const back = resetRow(off, key, 'elementSymbols');
    expect(JSON.stringify(toConfig(back))).toBe(JSON.stringify(config));
    expect(isDirty(back)).toBe(false);
  });
});
});

describe("output", () => {
test('Exotic output uses the themed yellow colour for lines, text, and arrows', () => {
  const line = renderLine({
    style: ['exotic'],
    parts: [
      { text: 'Name', style: ['exotic'] },
      { symbol: 'arrow', style: ['exotic'] },
    ],
  });
  const css = compile(
    fileURLToPath(new URL('../preview/TooltipPreview.module.scss', import.meta.url)),
  ).css;
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) =>
    match[1].split(',').some((selector) => selector.trim() === '.exotic'),
  );
  expect(line.classNames).toEqual(['exotic']);
  expect(line.linesContent?.map((part) => part.classNames)).toEqual([
    ['exotic'],
    ['arrow', 'exotic'],
  ]);
  expect(rule?.[2]).toMatch(/color:\s*var\(--tp-yellow\)/);
});


test('format v2 lines map to the class names the tooltip renderer draws', () => {
  expect(
    renderLine({
      style: ['bold'],
      parts: [
        { icon: 'arc' },
        { text: 'Jolt', element: 'arc' },
        { text: '30%', style: ['pve'] },
        { text: 'Docs', link: 'https://d2clarity.com' },
        { text: 'Term', note: [{ parts: [{ text: 'Hover' }] }] },
      ],
    }),
  ).toEqual({
    classNames: ['bold'],
    linesContent: [
      { classNames: ['arc'] },
      { text: 'Jolt', classNames: ['elementText', 'arc'] },
      { text: '30%', classNames: ['pve'] },
      { text: 'Docs', link: 'https://d2clarity.com', classNames: ['link'] },
      { text: 'Term', title: [{ linesContent: [{ text: 'Hover' }] }], classNames: ['title'] },
    ],
  });
  expect(renderLine({ spacer: true })).toEqual({ classNames: ['spacer'] });
  expect(isStructuredLines([{ parts: [] }, { spacer: true }])).toBe(true);
  // An older engine's lines (class names and spans) are not format v2.
  expect(isStructuredLines([{ linesContent: [{ text: 'a' }] }])).toBe(false);
});


test('output rows hold one tooltip line each, and the last edit names what changed', () => {
  const before = {
    hash: 1,
    descriptions: { en: [{ parts: [{ text: 'A' }] }, { parts: [{ text: 'B' }] }] },
  };
  const rows = outputRows(before);
  expect(rows.filter((row) => row.line).map((row) => row.line)).toEqual([
    { language: 'en', index: 0 },
    { language: 'en', index: 1 },
  ]);
  const keys = new Set(rowKeys(rows));
  const changed = outputRows({
    hash: 1,
    descriptions: { en: [{ parts: [{ text: 'A' }] }, { parts: [{ text: 'C' }] }] },
  });
  const edit = lastEdit(changed, keys);
  expect(edit.message).toBe('1 line changed by your last edit');
  expect([...edit.changed].map((row) => row.line)).toEqual([{ language: 'en', index: 1 }]);
  expect(lastEdit(rows, keys).message).toBe('Your last edit does not change this perk');
  const shorter = outputRows({ hash: 1, descriptions: { en: [{ parts: [{ text: 'A' }] }] } });
  expect(lastEdit(shorter, keys).message).toBe('1 line removed by your last edit');
  // A text-shape string breaks into one row per tooltip line.
  expect(outputRows({ descriptions: { en: 'One\nTwo' } }).filter((row) => row.line)).toHaveLength(
    2,
  );
});


test('equal lines stay apart: within a language (repeats) and across languages', () => {
  const plain = { parts: [{ text: 'Plain' }] };
  const bold = { parts: [{ text: 'Plain', style: ['bold'] }] };
  // Dropping bold turns the second line into a copy of the first: still one changed line.
  const before = new Set(rowKeys(outputRows({ descriptions: { en: [plain, bold] } })));
  const edit = lastEdit(outputRows({ descriptions: { en: [plain, plain] } }), before);
  expect(edit.message).toBe('1 line changed by your last edit');
  expect([...edit.changed].map((row) => row.line)).toEqual([{ language: 'en', index: 1 }]);
  // The same change in a second language whose line already read that way is still marked.
  const both = new Set(rowKeys(outputRows({ descriptions: { en: [bold], de: [plain] } })));
  const after = lastEdit(outputRows({ descriptions: { en: [plain], de: [plain] } }), both);
  expect([...after.changed].map((row) => row.line)).toEqual([{ language: 'en', index: 0 }]);
  // Two equal lines removed count as two.
  const two = new Set(rowKeys(outputRows({ descriptions: { en: [plain, plain, bold] } })));
  expect(lastEdit(outputRows({ descriptions: { en: [bold] } }), two).message).toBe(
    '2 lines removed by your last edit',
  );
});
});

describe("showcase", () => {
const excluded: Record<string, string> = {
  'decl-import': 'Imports need another document; this example has no external data dependencies.',
};

const coveredHelp: Record<string, RegExp> = {
  'list-dot': /^• /m,
  comment: /\/\/.*\n\/\*/,
  blank: /\n\n/,
  'var-empty': /^var optional = empty/m,
  'var-braces': /#\{[a-zA-Z0-9]+\}[a-zA-Z0-9]/,
  math: /\$\{[^}]+\}/,
};


function missing(entries: readonly { id: string; usage?: RegExp }[]) {
  return entries
    .filter(({ id, usage }) => {
      if (excluded[id]) return false;
      const pattern = usage ?? coveredHelp[id];
      return !pattern || !new RegExp(pattern.source, pattern.flags).test(showcaseText);
    })
    .map(({ id }) => id);
}


const completionEntries = () => [
  ...markupSnippetExamples,
  ...markupSymbols,
  ...markupTags,
  ...markupTransforms,
  ...markupEntries({ variables: '', titles: '', allowBaseEnhanced: true }),
];


test('showcase covers the core, markup row, completion, and help registries', () => {
  const entries = markupEntries({ variables: '', titles: '', allowBaseEnhanced: true });
  expect(missing(completionEntries())).toEqual([]);
  expect(
    missing(
      helpRows()
        .filter((row) => !row.keys)
        .map((row) => ({
          id: row.id,
          usage: entries.find((entry) => entry.id === row.id)?.usage,
        })),
    ),
  ).toEqual([]);
  for (const element of elementTagNames)
    expect(showcaseText).toMatch(new RegExp(`<${element} [^<>]+ />`));
  expect(missing([{ id: 'synthetic-new-option', usage: /<new-option\/>/ }])).toEqual([
    'synthetic-new-option',
  ]);
  expect(missing([{ id: 'synthetic-new-option' }])).toEqual(['synthetic-new-option']);
});


test('adding a transform to the real registry fails the same coverage guard', () => {
  const registry = markupTransforms as MarkupTransform[];
  registry.push({ ...registry[0]!, id: 'synthetic-new-transform', usage: /<new-option\/>/ });
  try {
    expect(missing(completionEntries())).toEqual(['synthetic-new-transform']);
  } finally {
    registry.pop();
  }
});


test('standalone showcase parses with no diagnostics in base and enhanced previews', () => {
  for (const type of ['Weapon Trait', 'Weapon Trait Enhanced']) {
    const result = parseMarkup(showcaseText, { ...showcaseGlobals, type });
    expect(result.diagnostics).toEqual([]);
    // Compact: one line per feature, the icons in four lines (owner 2026-11-16).
    expect(result.lines.length).toBeLessThanOrEqual(20);
    const rendered = JSON.stringify(result.lines);
    expect(rendered).toContain(
      type === 'Weapon Trait Enhanced'
        ? 'Enhanced perks get this line; base perks get their own.'
        : 'Base perks get this line; Enhanced perks get their own.',
    );
    expect(showcaseText).not.toContain('PvP override');
  }
});
});

describe("site", () => {
describe('build notices', () => {
  it('reads compile notices from detail, even when the message is cut', () => {
    const hashes = Array.from({ length: 200 }, (_, n) => 1_000_000 + n);
    const detail = { kind: 'uncategorised', hashes };
    const notice = noticeSchema.parse({
      project: 'p1',
      file: 'f1',
      path: 'p1/v1/f1.json',
      kind: 'compile',
      message: JSON.stringify(detail).slice(0, 300),
      detail,
    });
    expect(noticeText(notice)).toBe('200 tooltips have no item category and are left out');
    expect(isFailure(notice)).toBe(false);
  });

  it('shows plain compile messages and other kinds as written', () => {
    const plain = noticeSchema.parse({
      project: 'p1',
      kind: 'compile',
      message: 'Categories the pinned catalog lacks: x',
    });
    expect(noticeText(plain)).toBe('Categories the pinned catalog lacks: x');
    const failed = noticeSchema.parse({
      path: 'p1/v1/f1.json',
      kind: 'build-failed',
      message: 'x',
    });
    expect(noticeText(failed)).toBe('x');
    expect(isFailure(failed)).toBe(true);
  });
});
});
