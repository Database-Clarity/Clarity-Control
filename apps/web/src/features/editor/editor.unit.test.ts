import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import { type Lang, type MarkupGlobals, markupLanguage, maskConflicts, parseMarkup, type Tooltip, validateText } from '@clarity/core';
import type { EditorData } from '../../stores/data';
import { useGlobalIdentities } from '../../stores/globalIdentities';
import { definitionPath } from './definitionPath';
import { insertionRejection } from './markupInsertion';
import { computeDiagnostics, type DiagnosticInput, type DiagnosticResult } from './diagnosticRequest';
import { diagnosticGlobals, requestDiagnostics } from './diagnosticWorker';
import { validateEditorText } from './diagnostics';
import { EditorState } from '@codemirror/state';
import { requestItems, suggestContext, suggestItems, unavailableReasons } from './suggest/source';
import { coverMargins, editorScrollMargins } from './scrollMargins';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { clarityLanguage } from './language';
import { rowEntries } from './markupRow/entries';
import { markupEntries, seedMigratedSnippets } from './suggest/snippetTestSupport';
import { helpRows } from './help/reference';
import { describeGap, type ParityGap, readableProse, translationParity } from './parity';
import { isInComment, locateBlocks, locateVariables, referenceInLine, type ResolveContext, resolveReference, tooltipTextSources } from './references';
import { localTargetTransaction, referenceAtPosition } from './referenceActions';

describe("definitionPath", () => {
const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-01-01T00:00:00Z', updatedBy: 'fixture' } },
  associated: [],
});

const data = {
  categories: [],
  items: {},
  aliases: {},
  bundle: {
    tooltips: {
      1: tooltip(
        1,
        'export anti_barrier (\nA\n)\n\nexport overload (\nB\nC\n)\n\nexport unstoppable (\nD\n)',
      ),
      2: tooltip(2, '// note\nvar e = x\n\nvar Damage = 10%\nvar Range = 5'),
      3: tooltip(3, 'title G_refill (\nR\n)\n\ntitle G_conegrowth (\nC\n)'),
      42: tooltip(42, 'Text'),
    },
  },
} as unknown as EditorData;


afterEach(() => useGlobalIdentities.setState({ identities: {}, status: 'idle', error: '' }));


describe('definitionPath', () => {
  it('opens the global entry the aggregate line declares, not the first entry of its kind', () => {
    useGlobalIdentities.setState({
      identities: {
        g_damage0001: { kind: 'variables', name: 'Damage', definitions: {} },
        g_range00001: { kind: 'variables', name: 'Range', definitions: {} },
        g_cone000001: { kind: 'titles', name: 'G_conegrowth', definitions: {} },
        g_barrier001: { kind: 'exports', name: 'anti_barrier', definitions: {} },
        g_overload01: { kind: 'exports', name: 'overload', definitions: {} },
        g_unstop0001: { kind: 'exports', name: 'unstoppable', definitions: {} },
      },
      status: 'ready',
    });
    const at = (hash: number, line: number) =>
      definitionPath({ type: 'tooltip', hash, lang: 'en', line }, data, true);
    expect(at(2, 5)).toBe('/globals/g_range00001?lang=en');
    expect(at(2, 4)).toBe('/globals/g_damage0001?lang=en');
    expect(at(3, 5)).toBe('/globals/g_cone000001?lang=en');
    // Find results can land inside a block: the enclosing declaration opens.
    expect(at(1, 7)).toBe('/globals/g_overload01?lang=en');
    // Each of the three split exports opens its own entry.
    expect(at(1, 1)).toBe('/globals/g_barrier001?lang=en');
    expect(at(1, 5)).toBe('/globals/g_overload01?lang=en');
    expect(at(1, 10)).toBe('/globals/g_unstop0001?lang=en');
  });

  it('resolves by name before the catalogue loads, and leaves tooltip targets alone', () => {
    expect(definitionPath({ type: 'tooltip', hash: 3, lang: 'en', line: 1 }, data, true)).toBe(
      '/globals/titles/G_refill?lang=en',
    );
    expect(definitionPath({ type: 'tooltip', hash: 42, lang: 'en', line: 3 }, data, true)).toBe(
      '/t/42?lang=en&line=3&variant=42',
    );
    // Globals off: the aggregates are ordinary tooltips.
    expect(definitionPath({ type: 'tooltip', hash: 2, lang: 'en', line: 4 }, data, false)).toBe(
      '/t/2?lang=en&line=4&variant=2',
    );
  });
});
});

describe("diagnosticWorker", () => {
describe('worker diagnostic snapshots', () => {
  it('preserves validation across nested/global/missing/cyclic imports and declaration types', () => {
    const globals: MarkupGlobals = {
      variables: 'var damage = 5',
      titles: 'title Detail (\n#damage\n)',
      imports: {
        1: 'export nested (\nimport main from 42\n)',
        42: 'var local = 7\nimport main from 43\n#local',
        43: '<title Label [Detail] />',
        44: 'import main from 45',
        45: 'import main from 44',
        99: 'unused',
      },
    };
    for (const text of [
      '',
      '#damage',
      '#missing',
      'import nested from global',
      'import main from 999',
      'import main from 44',
      'import self',
      'enhanced (\n#missing\n)',
      '<<<<<<< mine\n#damage\n=======\n#missing\n>>>>>>> theirs',
      'plain\u200b text',
    ])
      for (const type of [undefined, 'Weapon Trait', 'Weapon Trait Enhanced'])
        for (const lang of ['en', 'de'] as const)
          for (const selfHash of [2, 10]) {
            const full = { ...globals, type };
            const input = { text, lang, globals: full, requireEnglish: true, selfHash };
            expect(
              computeDiagnostics({ ...input, globals: diagnosticGlobals(text, full) }),
            ).toEqual(computeDiagnostics(input));
          }
  });

  it('reads only reachable dependencies and invalidates when a transitive source changes', () => {
    const imports: Record<string, string> = {
      42: 'import main from 43',
      43: '#missing',
      99: 'unused',
    };
    const lazy = new Proxy(imports, {
      ownKeys() {
        throw new Error('Do not enumerate the catalogue');
      },
    });
    const globals = { variables: '', titles: '', imports: lazy };
    const first = diagnosticGlobals('import main from 42', globals);
    expect(Object.keys(first.imports!)).toEqual(['42', '43']);
    imports[99] = 'unrelated edit';
    expect(diagnosticGlobals('import main from 42', globals)).toBe(first);
    imports[43] = 'resolved';
    const changed = diagnosticGlobals('import main from 42', globals);
    expect(changed).not.toBe(first);
    expect(changed.imports?.[43]).toBe('resolved');
    expect(first.imports?.[43]).toBe('#missing');
    expect(diagnosticGlobals('ordinary typing', globals).imports).toEqual({});
  });

  it('shares the status and decoration worker request for the same effective input', async () => {
    const messages: { id: number; input: DiagnosticInput }[] = [];
    const instances: FakeWorker[] = [];
    class FakeWorker {
      onmessage: ((event: MessageEvent<{ id: number; result: DiagnosticResult }>) => void) | null =
        null;
      onerror: (() => void) | null = null;
      constructor() {
        instances.push(this);
      }
      postMessage(message: { id: number; input: DiagnosticInput }) {
        messages.push(message);
      }
    }
    vi.stubGlobal('Worker', FakeWorker);
    try {
      const input: DiagnosticInput = {
        text: '#missing',
        lang: 'en',
        globals: { variables: '', titles: '' },
        requireEnglish: true,
        selfHash: 71,
      };
      const first = requestDiagnostics(input);
      const second = requestDiagnostics({
        ...input,
        globals: { ...input.globals, imports: { 99: 'unrelated' } },
      });
      expect(second).toBe(first);
      expect(messages).toHaveLength(1);
      const expected = computeDiagnostics(input);
      instances[0].onmessage!({ data: { id: messages[0].id, result: expected } } as MessageEvent);
      expect(await first).toEqual(expected);
      expect(await second).toEqual(expected);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
});

describe("diagnostics", () => {
it('keeps cached status/decoration validation equal across globals, imports, languages and self hashes', () => {
  const contexts = [
    { variables: 'var damage = 5', titles: '', imports: { 42: '#missing' } },
    { variables: 'var damage = 5', titles: '', imports: { 42: 'resolved' } },
    { variables: '', titles: '', imports: { 42: 'resolved' } },
    {
      variables: '',
      titles: 'title Detail (\nimport main from 42\n)',
      imports: { 42: '#missing' },
    },
    {
      variables: '',
      titles: 'title Detail (\nimport main from 42\n)',
      imports: { 42: 'resolved' },
    },
    { variables: '', titles: '', type: 'Weapon Trait' },
    { variables: '', titles: '', type: 'Weapon Trait Enhanced' },
  ];
  const texts = [
    '',
    '#damage',
    'var damage = 6\n#damage',
    'import main from 42',
    '<title Label [Detail] />',
    'enhanced (\n#missing\n)',
    '<<<<<<< mine\n#damage\n=======\n#missing\n>>>>>>> theirs',
  ];
  for (const text of texts)
    for (const globals of contexts)
      for (const lang of ['en', 'de'] as Lang[])
        for (const selfHash of [2, 10])
          for (const requireEnglish of [true, false]) {
            expect(validateEditorText(text, lang, globals, requireEnglish, selfHash)).toEqual(
              validateText(maskConflicts(text), lang, globals, requireEnglish, selfHash),
            );
          }
});
});

describe("editor", () => {
const globals: MarkupGlobals = {
  variables: 'var damage = 25\nvar duration = 10',
  titles: 'title Details (\nMore details\n)',
  imports: { '1': 'export hidden Shared (\nShared text\n)', '42': 'export Other (\nOther text\n)' },
};


function complete(text: string) {
  const state = EditorState.create({ doc: text, selection: { anchor: text.length } });
  const context = suggestContext(state, true);
  return context ? { from: context.from, options: suggestItems(context, state, globals) } : null;
}


describe('shared parser symbols drive completion', () => {
  test.each([
    ['#da', '#damage'],
    ['var local = hello\n#lo', '#local'],
    ['<title More [De', 'Details'],
    ['import ', 'Shared'],
    ['import Shared from ', 'global'],
    ['import main from 4', '42'],
    ['<so', '<solar/>'],
  ])('%s offers %s', (text, label) => {
    expect(complete(text)?.options.map((option) => option.label)).toContain(label);
  });
  test('completion replaces only the active reference', () => {
    expect(complete('<title More [De')?.from).toBe('<title More ['.length);
    expect(complete('import main from 4')?.from).toBe('import main from '.length);
  });
});


test('legacy language keys map to native browser BCP-47 tags', () => {
  expect(markupLanguage('zh-chs')).toBe('zh-Hans');
  expect(markupLanguage('zh-cht')).toBe('zh-Hant');
  expect(markupLanguage('es-mx')).toBe('es-mx');
});


describe('editor scroll margins', () => {
  const scroller = { top: 100, bottom: 500, left: 0, right: 600 };
  test('keeps the caret clear of an overlay over the lower half, plus a gap', () => {
    const overlay = { top: 400, bottom: 500, left: 0, right: 600 };
    expect(coverMargins(scroller, [overlay])).toEqual({ top: 0, bottom: 108 });
    expect(coverMargins(scroller, [overlay], 0)).toEqual({ top: 0, bottom: 100 });
  });
  test('takes a panel at the bottom of the text in view for one, even high on a short screen', () => {
    const panel = { top: 150, bottom: 330, left: 0, right: 600, floor: 400 };
    expect(coverMargins(scroller, [panel])).toEqual({ top: 0, bottom: 258 });
  });
  test('keeps the caret clear of a notice hanging over the top', () => {
    const notice = { top: 0, bottom: 130, left: 0, right: 600 };
    expect(coverMargins(scroller, [notice])).toEqual({ top: 38, bottom: 0 });
  });
  test('ignores anything that does not overlap the scroller', () => {
    expect(coverMargins(scroller, [{ top: 500, bottom: 524, left: 0, right: 600 }])).toEqual({
      top: 0,
      bottom: 0,
    });
    expect(coverMargins(scroller, [{ top: 400, bottom: 500, left: 700, right: 900 }])).toEqual({
      top: 0,
      bottom: 0,
    });
  });
  test('is a CodeMirror extension that can be added to a state', () => {
    const state = EditorState.create({ doc: 'x', extensions: editorScrollMargins() });
    expect(state.doc.toString()).toBe('x');
  });
});


test('retired scoped syntax is no longer offered by completion', () => {
  for (const text of ['<wea', '<weapons Sn', '< weapon type (Sn', '</we']) {
    const labels = complete(text)?.options.map((option) => option.label) ?? [];
    expect(labels).not.toContain('<weapons');
    expect(labels).not.toContain('</weapons>');
    expect(labels).not.toContain('Sniper Rifle');
  }
});
});

describe("language", () => {
const highlighter = tagHighlighter([
  { tag: tags.keyword, class: 'keyword' },
  { tag: tags.string, class: 'string' },
  { tag: tags.variableName, class: 'variable' },
  { tag: tags.number, class: 'number' },
  { tag: tags.typeName, class: 'type' },
  { tag: tags.tagName, class: 'tag' },
  { tag: tags.comment, class: 'comment' },
]);

function highlights(text: string) {
  const ranges: { text: string; kind: string }[] = [];
  highlightTree(clarityLanguage.parser.parse(text), highlighter, (from, to, kind) => {
    ranges.push({ text: text.slice(from, to), kind });
  });
  return ranges;
}


it('distinguishes base and enhanced arms, including formulas inside tags', () => {
  expect(highlights('<pve {{${1+2}}{#damage}} />')).toEqual(
    expect.arrayContaining([
      { text: '{{', kind: 'tag' },
      { text: '${1+2}', kind: 'number' },
      { text: '}{', kind: 'tag' },
      { text: '#damage', kind: 'variable' },
      { text: '}}', kind: 'tag' },
    ]),
  );
  expect(highlights('<pvp [{{5}{8}}] />')).toEqual(
    expect.arrayContaining([
      { text: '{{', kind: 'tag' },
      { text: '5', kind: 'number' },
      { text: '}{', kind: 'tag' },
      { text: '8', kind: 'variable' },
      { text: '}}', kind: 'tag' },
    ]),
  );
  // Two pairs on a line and the prose after them; a pair never runs onto the next line.
  expect(highlights('a {{1}{2}} b {{x y}{z}} c\n{{3}')).toEqual([
    { text: '{{', kind: 'tag' },
    { text: '1', kind: 'number' },
    { text: '}{', kind: 'tag' },
    { text: '2', kind: 'variable' },
    { text: '}}', kind: 'tag' },
    { text: '{{', kind: 'tag' },
    { text: 'x y', kind: 'number' },
    { text: '}{', kind: 'tag' },
    { text: 'z', kind: 'variable' },
    { text: '}}', kind: 'tag' },
  ]);
});


it('retains markup and comment boundaries inside long unstyled prose', () => {
  const prefix = 'Ordinary prose with Unicode 🡅 and punctuation. '.repeat(40);
  const text = [
    prefix + '#damage ${20+#d} <solar/> [Detail] end',
    prefix + '<title Label [Detail] />',
    'https://example.test/plain // comment #ignored',
    '/* multiline',
    '#hidden */ #visible',
  ].join('\n');
  const ranges = highlights(text);
  expect(ranges).toEqual(
    expect.arrayContaining([
      { text: '#damage', kind: 'variable' },
      { text: '${', kind: 'tag' },
      { text: '20', kind: 'number' },
      { text: '+#d', kind: 'variable' },
      { text: '}', kind: 'tag' },
      { text: '<solar/>', kind: 'tag' },
      { text: '[Detail]', kind: 'tag' },
      { text: '#visible', kind: 'variable' },
    ]),
  );
  expect(ranges.some((r) => r.kind === 'comment' && r.text.includes('// comment #ignored'))).toBe(
    true,
  );
  expect(ranges.some((r) => r.kind === 'comment' && r.text.includes('#hidden'))).toBe(true);
  expect(ranges.filter((r) => r.kind === 'variable').map((r) => r.text)).toEqual([
    '#damage',
    '+#d',
    '#visible',
  ]);
  expect(ranges.some((r) => r.kind === 'comment' && r.text.includes('https:'))).toBe(false);
});


it('keeps declaration names highlighted after spaces and punctuation', () => {
  const ranges = highlights('title Shared (\nBody\n)\nvar damage = 25\nexport hidden Value (');
  for (const name of ['Shared', 'damage', '25', 'Value']) {
    expect(ranges).toContainEqual({ text: name, kind: 'string' });
  }
  for (const keyword of ['title', 'var', 'export hidden ']) {
    expect(ranges).toContainEqual({ text: keyword, kind: 'keyword' });
  }
});


describe('enhanced numbers (#e${base+#d})', () => {
  it('colours the base number as a number and only the rest as the enhanced part', () => {
    const ranges = highlights('Lasts #e${4.5+#d} seconds and #e${12.5*#d}% more.');
    expect(ranges).toEqual([
      { text: '#e', kind: 'variable' },
      { text: '${', kind: 'tag' },
      { text: '4.5', kind: 'number' },
      { text: '+#d', kind: 'variable' },
      { text: '}', kind: 'tag' },
      { text: '#e', kind: 'variable' },
      { text: '${', kind: 'tag' },
      { text: '12.5', kind: 'number' },
      { text: '*#d', kind: 'variable' },
      { text: '}', kind: 'tag' },
    ]);
  });

  it('keeps a lone number in the number colour, its braces in the pair-mark colour', () => {
    expect(highlights('A ${10} B ${x} C ${}')).toEqual([
      { text: '${', kind: 'tag' },
      { text: '10', kind: 'number' },
      { text: '}', kind: 'tag' },
      { text: '${', kind: 'tag' },
      { text: 'x', kind: 'number' },
      { text: '}', kind: 'tag' },
      // Adjacent ranges of one class merge: the empty block's two marks are one run.
      { text: '${}', kind: 'tag' },
    ]);
  });

  it('never carries the enhanced part to the next line, and survives an unclosed brace', () => {
    const ranges = highlights(['${5+#d', 'plain ${6'].join('\n'));
    expect(ranges).toEqual([
      { text: '${', kind: 'tag' },
      { text: '5', kind: 'number' },
      { text: '+#d', kind: 'variable' },
      { text: '${', kind: 'tag' },
      { text: '6', kind: 'number' },
    ]);
  });

  it('keeps slash operators out of the comment scanner', () => {
    const ranges = highlights('${8/*#d} after');
    expect(ranges).toEqual([
      { text: '${', kind: 'tag' },
      { text: '8', kind: 'number' },
      { text: '/*#d', kind: 'variable' },
      { text: '}', kind: 'tag' },
    ]);
  });
});


describe('pipes', () => {
  it('leaves stack pipes next to percent signs unhighlighted', () => {
    const text = [
      'Bonuses at 1|2|3|4|5 Stacks:',
      '• 16.7% | 28.6% | 37.5% decreased',
      '• 2.5%|10%|13%|b2',
    ].join('\n');
    expect(highlights(text)).toEqual([]);
  });

  it('still highlights the cell pipes inside a table block, and stops after it', () => {
    const text = ['< table x >', '|h Name |c 5', '<$>', 'After 1|2'].join('\n');
    expect(highlights(text)).toEqual([
      { text: '< table x >', kind: 'type' },
      { text: '|h', kind: 'type' },
      { text: '|c', kind: 'type' },
      { text: '<$>', kind: 'type' },
    ]);
  });
});


it('colours a formula like a pair: base number in the base colour, the rest enhanced', () => {
  const arms = tagHighlighter([
    { tag: tags.special(tags.number), class: 'base' },
    { tag: tags.special(tags.variableName), class: 'enhanced' },
    { tag: tags.number, class: 'number' },
  ]);
  const text = 'for #e${7+#d} s, ${10} flat';
  const ranges: { text: string; kind: string }[] = [];
  highlightTree(clarityLanguage.parser.parse(text), arms, (from, to, kind) =>
    ranges.push({ text: text.slice(from, to), kind }),
  );
  expect(ranges).toEqual([
    { text: '7', kind: 'base' },
    { text: '+#d', kind: 'enhanced' },
    { text: '10', kind: 'number' },
  ]);
});


it('gives math delimiters the same class as base/enhanced pair braces', () => {
  const marks = tagHighlighter([{ tag: tags.special(tags.tagName), class: 'pair-mark' }]);
  const text = 'within {{1}{2}} ↑${1+#d} and ${5} ';
  const ranges: { text: string; kind: string }[] = [];
  highlightTree(clarityLanguage.parser.parse(text), marks, (from, to, kind) =>
    ranges.push({ text: text.slice(from, to), kind }),
  );
  expect(ranges.map((range) => range.text)).toEqual(['{{', '}{', '}}', '${', '}', '${', '}']);
  expect(new Set(ranges.map((range) => range.kind))).toEqual(new Set(['pair-mark']));
});
});

describe("markupScope", () => {
beforeEach(seedMigratedSnippets);


describe('base/enhanced insertion scope', () => {
  it.each([true, false])('uses category scope %s in the row, All, and Ctrl+Space', (allowed) => {
    const globals = { variables: '', titles: '', allowBaseEnhanced: allowed };
    const all = markupEntries(globals);
    expect(all.some((entry) => entry.id === 'base-enhanced-pair')).toBe(allowed);
    expect(
      rowEntries(all).some((entry) => entry !== '|' && entry.id === 'base-enhanced-pair'),
    ).toBe(allowed);
    for (const doc of ['', 'base enhanced']) {
      const state = EditorState.create({ doc });
      const items = requestItems(suggestContext(state, true)!, state, globals);
      const pair = items.find((item) => item.id === 'snippet:base-enhanced-pair');
      expect(pair).toBeDefined();
      expect(pair?.unavailable).toBe(allowed ? undefined : unavailableReasons.enhanced);
    }
    expect(parseMarkup('{{10%}{15%}}', globals).diagnostics).toEqual([]);
  });
  it('still documents the markup', () => {
    expect(helpRows().some((row) => row.id === 'base-enhanced-pair')).toBe(true);
  });
});
});

describe("parity", () => {
const gap = (
  kind: ParityGap['kind'],
  key: string,
  english: number,
  translation: number,
): ParityGap => ({ kind, key, english, translation });


describe('translationParity', () => {
  it.each<[string, string, string, ParityGap[]]>([
    [
      'identical structure',
      'Deals <solar/> damage.\nLasts 5s.',
      'Verursacht <solar/> Schaden.\nHält 5 s.',
      [],
    ],
    ['empty translation is untranslated, not incomplete', 'Deals 25 damage.', '   \n', []],
    ['missing icon', 'Grants <arc/> energy.', 'Gewährt Energie.', [gap('icon', 'arc', 1, 0)]],
    ['icon count short', '<solar/> and <solar/>', 'nur <solar/>', [gap('icon', 'solar', 2, 1)]],
    ['element tag counts as its icon', '<void Volatile />', 'Instabil <void/>', []],
    [
      'missing element tag',
      'Applies <void Volatile />.',
      'Wendet Instabil an.',
      [gap('icon', 'void', 1, 0)],
    ],
    ['enhanced arrow: symbol and legacy #e are one icon', '<enhanced/> 10', '#e 10', []],
    [
      'missing variable',
      'Deals #dmg damage.',
      'Verursacht Schaden.',
      [gap('variable', 'dmg', 1, 0)],
    ],
    ['braced and greedy variables are the same name', 'Deals #{dmg}x damage.', '#dmg Schaden', []],
    ['missing number', 'Lasts 10 seconds.', 'Hält Sekunden.', [gap('number', '10', 1, 0)]],
    ['decimal comma equals decimal point', 'Gain 1.5x.', 'Erhalte 1,5x.', []],
    ['repeated number counted', '10 and 10', 'nur 10', [gap('number', '10', 2, 1)]],
    ['numbers glued to letters count', 'x2 for 10s', 'x2 für 10 s', []],
    ['full-width digits read as digits', 'Lasts 10 seconds.', '持续１０秒。', []],
    [
      'numbers inside variable names and maths ignored',
      'Deals #dmg2 ${#a * 3}',
      'Verursacht #dmg2 ${#a * 3}',
      [],
    ],
    ['extra numbers in the translation are fine', 'Lasts 5s.', 'Hält 5 s (oder 7).', []],
    [
      'missing line',
      'First line.\nSecond line.\nThird.',
      'Erste Zeile. Zweite Zeile.\nDritte.',
      [gap('lines', 'lines', 3, 2)],
    ],
    ['blank lines do not count', 'One.\n\nTwo.', 'Eins.\nZwei.', []],
    ['comments do not count', 'One. // note 5\nTwo.', 'Eins.\nZwei.', []],
    [
      'declaration and block lines do not count',
      'var dmg = 25\ntitle Info (\nDeals #dmg.\n)\nLine.',
      'Verursacht #dmg.\nZeile.',
      [],
    ],
  ])('%s', (_name, english, translation, expected) => {
    expect(translationParity(english, translation)).toEqual(expected);
  });

  it('orders lines first, then icons, variables, and numbers', () => {
    expect(translationParity('A <arc/> #v 3\nB', 'A').map((entry) => entry.kind)).toEqual([
      'lines',
      'icon',
      'variable',
      'number',
    ]);
  });
});


describe('describeGap', () => {
  it.each<[ParityGap, string]>([
    [gap('lines', 'lines', 3, 2), 'English has 3 lines; the translation has 2.'],
    [gap('icon', 'arc', 1, 0), 'Icon <arc/> is missing.'],
    [gap('icon', 'arc', 2, 1), 'Icon <arc/> appears twice in English, once here.'],
    [gap('icon', 'enhanced', 1, 0), 'The enhanced arrow is missing.'],
    [gap('variable', 'dmg', 1, 0), 'Variable #dmg is missing.'],
    [gap('number', '10', 3, 1), 'Number 10 appears 3 times in English, once here.'],
  ])('%j', (entry, text) => {
    expect(describeGap(entry)).toBe(text);
  });
});


describe('computeDiagnostics parity', () => {
  const base = {
    lang: 'de' as const,
    globals: { variables: '', titles: '' },
    requireEnglish: false,
  };
  it('checks parity only while translating', () => {
    expect(computeDiagnostics({ ...base, text: 'Text' }).parity).toEqual([]);
    expect(computeDiagnostics({ ...base, text: 'Text', sourceText: 'Text 5' }).parity).toEqual([
      gap('number', '5', 1, 0),
    ]);
  });
});


describe('readableProse', () => {
  it('keeps what a reader sees and drops markup, maths, variables, comments, and structure', () => {
    const english = [
      'var d = 1',
      'Applies <arc/>Jolt and <void Volatile />. // note',
      'For #d ${#d * 2} seconds.',
      ')',
    ].join('\n');
    expect(readableProse(english).split('\n')).toEqual([
      'Applies   Jolt and  Volatile .',
      'For     seconds.',
    ]);
  });

  // Code review 2026-11-14: coloured, bold, PvE, link, and title text is visible; targets are not.
  it.each([
    ['Applies <yellow Voltshot />.', 'Applies  Voltshot .'],
    ['<bold Grants /> <pve 3 /> stacks', ' Grants   3  stacks'],
    ['<title Accuracy Cone Growth [G_conegrowth] /> up', ' Accuracy Cone Growth  up'],
    ['See <link the wiki [https://example.com] /> now', 'See  the wiki  now'],
    ['<arc/> <center/>Arc', '     Arc'],
  ])('reads %j as %j', (line, expected) => {
    expect(readableProse(line)).toBe(expected);
  });
});


describe('translationParity with visible token text', () => {
  it('counts numbers inside colour, PvE, and title tokens', () => {
    expect(translationParity('Grants <green 10 /> handling.', 'Gewährt Handhabung.')).toEqual([
      gap('number', '10', 1, 0),
    ]);
    expect(translationParity('Grants <green 10 /> handling.', 'Gewährt <green 10 />.')).toEqual([]);
    expect(translationParity('<pve 3 /> stacks', '3 Stapel')).toEqual([]);
    // A title's target is not read: its digits are not the reader's numbers.
    expect(translationParity('<title Cone [G_cone2] />', '<title Kegel [G_cone2] />')).toEqual([]);
  });
});
});

describe("references", () => {
function tooltip(hash: number, text: Partial<Record<Lang, string>>): Tooltip {
  return {
    hash,
    text: Object.fromEntries(
      Object.entries(text).map(([lang, value]) => [lang, { text: value, updatedAt: 'x' }]),
    ),
  } as unknown as Tooltip;
}


const store: Record<string, Tooltip> = {
  '2': tooltip(2, {
    en: 'var damage = 25\nvar empty1 = empty\nvar onlyEn = <blue>English</blue>',
    de: 'var damage = 30',
  }),
  '3': tooltip(3, {
    en: 'title Details (\nEnglish details\n)\n\ntitle OnlyEn (\nonly\n)',
    de: 'title Details (\nDeutsche Details\n)',
  }),
  '42': tooltip(42, {
    en: 'Main text\n\nexport Perk (\nPerk body\n)\n\nexport hidden Quiet (\nquiet\n)',
    de: 'Haupttext\n\nexport Perk (\nPerk Körper\n)',
  }),
};

const sources = tooltipTextSources(store, {}, {});


function context(doc: string, lang: Lang, selfHash?: number): ResolveContext {
  const text = (hash: number) => store[hash]?.text[lang]?.text ?? '';
  const globals: MarkupGlobals = {
    variables: text(2),
    titles: text(3),
    imports: { '2': text(2), '3': text(3), '42': text(42) },
  };
  return { doc, lang, globals, sources, selfHash };
}


function resolveAt(line: string, column: number, ctx: ResolveContext) {
  const ref = referenceInLine(line, column);
  if (!ref) throw new Error(`no reference at ${column} in ${line}`);
  return resolveReference(ref, ctx);
}


describe('reference tokens', () => {
  test('finds variables, title names and import lines, edges included', () => {
    expect(referenceInLine('Deal #damage now', 7)).toMatchObject({
      kind: 'variable',
      name: 'damage',
      from: 5,
      to: 12,
    });
    expect(referenceInLine('Deal #damage now', 12)).toMatchObject({ name: 'damage' });
    expect(referenceInLine('Deal #damage now', 4)).toBeNull();
    const title = '<title See [Details] />';
    expect(referenceInLine(title, title.indexOf('Details') + 2)).toMatchObject({
      kind: 'title',
      name: 'Details',
      from: title.indexOf('Details'),
      to: title.indexOf('Details') + 'Details'.length,
    });
    expect(referenceInLine(title, 2)).toBeNull();
    expect(referenceInLine('import Perk from 42', 8)).toMatchObject({
      kind: 'import',
      name: 'Perk',
      source: '42',
    });
    expect(referenceInLine('import self', 8)).toBeNull();
    expect(referenceInLine('import Perk from global', 3)).toBeNull();
  });
  test('comments are not references', () => {
    const doc = '// #damage\n/* #damage\n#damage */\n#damage';
    expect(isInComment(doc, 3, 10)).toBe(true);
    expect(isInComment(doc, 15, 22)).toBe(true);
    expect(isInComment(doc, doc.lastIndexOf('#damage'), doc.length)).toBe(false);
    const state = EditorState.create({ doc });
    expect(referenceAtPosition(state.doc, 5)).toBeNull();
    expect(referenceAtPosition(state.doc, doc.length - 2)).toMatchObject({ name: 'damage' });
  });
  test('locators agree with the parser syntax helpers', () => {
    expect([...locateVariables('x\nvar a = 1\nvar b = empty\nvar a = 2').values()]).toMatchObject([
      { name: 'a', value: '2', line: 4 },
      { name: 'b', value: '', line: 3 },
    ]);
    const blocks = locateBlocks('x\nexport hidden Foo bar (\nBody\nmore\n)', 'export');
    expect(blocks.get('Foo bar')).toMatchObject({ value: 'Body\nmore', line: 2 });
  });
});


describe('variables', () => {
  test('a local var resolves in the open document and targets its name', () => {
    const doc = 'intro\nvar mine = <blue>mine</blue>\nUse #mine';
    const resolved = resolveAt('Use #mine', 6, context(doc, 'en'));
    expect(resolved).toMatchObject({ status: 'found', scope: 'local', value: '<blue>mine</blue>' });
    const from = doc.indexOf('mine =');
    expect(resolved.target).toEqual({ type: 'local', from, to: from + 4 });
  });
  test('a global var resolves to the Variables tooltip line', () => {
    const resolved = resolveAt('#onlyEn', 3, context('#onlyEn', 'en'));
    expect(resolved).toMatchObject({ scope: 'global', hash: 2, lang: 'en' });
    expect(resolved.target).toEqual({ type: 'tooltip', hash: 2, lang: 'en', line: 3 });
  });
  test('the global wins over a same-named local, as the exporter merges them', () => {
    const resolved = resolveAt('#damage', 2, context('var damage = 1\n#damage', 'en'));
    expect(resolved).toMatchObject({ scope: 'global', value: '25' });
    expect(resolved.note).toMatch(/Error: also defined in this tooltip/);
  });
  test('an empty variable is found with an empty value', () => {
    expect(resolveAt('#empty1', 2, context('#empty1', 'en'))).toMatchObject({
      status: 'found',
      value: '',
    });
  });
  test('the current language wins; a missing translation falls back to English', () => {
    expect(resolveAt('#damage', 2, context('#damage', 'de'))).toMatchObject({
      value: '30',
      lang: 'de',
    });
    const fallback = resolveAt('#onlyEn', 2, context('#onlyEn', 'de'));
    expect(fallback).toMatchObject({ status: 'found', fallback: true, lang: 'en' });
    expect(fallback.target).toEqual({ type: 'tooltip', hash: 2, lang: 'en', line: 3 });
  });
  test('undefined variables are reported as missing, with no target', () => {
    const resolved = resolveAt('#nope', 2, context('#nope', 'en'));
    expect(resolved).toMatchObject({ status: 'missing' });
    expect(resolved.reason).toMatch(/No variable "nope"/);
    expect(resolved.target).toBeUndefined();
  });
  test('editing the Variables tooltip itself selects in place instead of navigating', () => {
    const doc = store['2'].text.en!.text;
    const resolved = resolveAt('#damage', 2, context(doc, 'en', 2));
    const from = doc.indexOf('damage');
    expect(resolved.target).toEqual({ type: 'local', from, to: from + 'damage'.length });
    expect(resolveAt('#damage', 2, context(doc, 'en', 5)).target?.type).toBe('tooltip');
  });
});


describe('titles', () => {
  const line = '<title see [Details] />';
  const column = line.indexOf('Details') + 1;
  test('global title, in language and via English fallback', () => {
    expect(resolveAt(line, column, context(line, 'de'))).toMatchObject({
      scope: 'global',
      hash: 3,
      value: 'Deutsche Details',
    });
    const only = '<title see [OnlyEn] />';
    const fallback = resolveAt(only, only.indexOf('OnlyEn'), context(only, 'de'));
    expect(fallback).toMatchObject({ fallback: true, lang: 'en', value: 'only' });
    expect(fallback.target).toEqual({ type: 'tooltip', hash: 3, lang: 'en', line: 5 });
  });
  test('local title block targets its header; missing title is reported', () => {
    const doc = 'text\ntitle Mine (\nbody\n)\n<title x [Mine] />';
    const local = resolveAt('<title x [Mine] />', 12, context(doc, 'en'));
    expect(local).toMatchObject({ scope: 'local', value: 'body' });
    expect(local.target).toEqual({
      type: 'local',
      from: doc.indexOf('Mine ('),
      to: doc.indexOf('Mine (') + 4,
    });
    expect(resolveAt('<title x [Gone] />', 12, context('<title x [Gone] />', 'en'))).toMatchObject({
      status: 'missing',
    });
  });
});


describe('imports', () => {
  test('exports resolve to the defining tooltip, language and line', () => {
    const resolved = resolveAt('import Perk from 42', 9, context('import Perk from 42', 'en'));
    expect(resolved).toMatchObject({ status: 'found', value: 'Perk body', hash: 42 });
    expect(resolved.target).toEqual({ type: 'tooltip', hash: 42, lang: 'en', line: 3 });
    const hidden = resolveAt('import Quiet from 42', 9, context('import Quiet from 42', 'en'));
    expect(hidden).toMatchObject({ value: 'quiet' });
    expect(hidden.target).toMatchObject({ line: 7 });
  });
  test('main imports the whole text and opens at line 1', () => {
    const resolved = resolveAt('import main from 42', 9, context('import main from 42', 'de'));
    expect(resolved).toMatchObject({
      whole: true,
      value: 'Haupttext\n\nexport Perk (\nPerk Körper\n)',
    });
    expect(resolved.target).toEqual({ type: 'tooltip', hash: 42, lang: 'de', line: 1 });
  });
  test('English fallback when the export is missing in this language', () => {
    const resolved = resolveAt('import Quiet from 42', 9, context('import Quiet from 42', 'de'));
    expect(resolved).toMatchObject({ fallback: true, lang: 'en', value: 'quiet' });
    expect(resolved.target).toMatchObject({ hash: 42, lang: 'en' });
  });
  test('unknown export or tooltip is missing and cannot be opened', () => {
    const noExport = resolveAt('import Nope from 42', 9, context('import Nope from 42', 'en'));
    expect(noExport.status).toBe('missing');
    expect(noExport.reason).toMatch(/no export "Nope"/);
    const noTooltip = resolveAt('import Perk from 999', 9, context('import Perk from 999', 'en'));
    expect(noTooltip).toMatchObject({ status: 'missing' });
    expect(noTooltip.target).toBeUndefined();
  });
  test('aliases land on the canonical tooltip', () => {
    const aliased = tooltipTextSources(store, {}, { 77: { to: 42, kind: 'sandbox' } });
    expect(aliased.textFor(77, 'en')?.hash).toBe(42);
  });
  test('drafts win over the saved text', () => {
    const drafted = tooltipTextSources(
      store,
      {
        '42': {
          base: tooltip(42, { en: 'export Perk (\nsaved body\n)' }),
          next: tooltip(42, { en: 'export Perk (\ndraft body\n)' }),
        },
      },
      {},
    );
    const resolved = resolveReference(
      { kind: 'import', name: 'Perk', source: '42', from: 7, to: 19 },
      {
        ...context('import Perk from 42', 'en'),
        globals: { variables: '', titles: '' },
        sources: drafted,
      },
    );
    expect(resolved).toMatchObject({ value: 'draft body' });
  });
});


describe('go to definition', () => {
  test('a local jump selects the definition and never changes the text', () => {
    const doc = 'var mine = 1\n\n\n\n#mine';
    const resolved = resolveAt('#mine', 2, context(doc, 'en'));
    if (resolved.target?.type !== 'local') throw new Error('expected a local target');
    const state = EditorState.create({ doc, selection: { anchor: doc.length } });
    const next = state.update(localTargetTransaction(resolved.target)).state;
    expect(next.doc.toString()).toBe(doc);
    expect(next.selection.main.from).toBe(4);
    expect(next.selection.main.to).toBe(8);
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe('mine');
  });
  test('the caret on a token edge still finds the reference (F12 from a typed token)', () => {
    const state = EditorState.create({ doc: 'Hit #damage' });
    expect(referenceAtPosition(state.doc, state.doc.length)).toMatchObject({
      name: 'damage',
      range: { from: 4, to: 11 },
    });
    expect(referenceAtPosition(state.doc, 3)).toBeNull();
  });
});
});

describe('new text around or in place of a whole base and enhanced pair', () => {
  const pair = '{{15}{17}}';
  const check = (insert: string, doc = `Deals ${pair} damage`) => {
    const from = doc.indexOf('{{');
    return insertionRejection(
      EditorState.create({ doc }),
      { from, to: from + pair.length },
      { variables: '', titles: '' },
      { insert },
    );
  };
  it.each([`${pair} or {{1}{2}}`, '{{1}{2}} and {{3}{4}}', 'plain text', `<bold ${pair} />`])(
    'accepts %s',
    (insert) => expect(check(insert)).toBeNull(),
  );
  it.each([`{{${pair}}{enhanced}}`, '<enhanced/>${' + pair + '+#{d}}'])('refuses %s', (insert) =>
    expect(check(insert)).toBe('context'),
  );
});
