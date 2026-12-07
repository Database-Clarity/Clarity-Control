import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import { rememberReturnPath, safeReturnPath, takeReturnPath } from './returnPath';
import { exportLegacy, isLegacyAliasStub, parseMarkup, type Tooltip } from '@clarity/core';
import { previewNumberGlobals, tooltipImports } from './tooltipImports';
import type { Drafts } from './draftStorage';

describe("returnPath", () => {
describe('safeReturnPath', () => {
  it('keeps in-app routes with a query', () => {
    expect(safeReturnPath('/t/12345')).toBe('/t/12345');
    expect(safeReturnPath('/t/12345?lang=de')).toBe('/t/12345?lang=de');
  });
  it('rejects protocol-relative and absolute URLs', () => {
    expect(safeReturnPath('//evil.example')).toBe('/');
    expect(safeReturnPath('https://evil.example')).toBe('/');
    expect(safeReturnPath('/\\evil.example')).toBe('/');
  });
  it('rejects the auth routes', () => {
    expect(safeReturnPath('/auth/callback')).toBe('/');
    expect(safeReturnPath('/auth/callback?session=x')).toBe('/');
    expect(safeReturnPath('/auth')).toBe('/');
  });
  it('rejects auth routes however the router would normalise them', () => {
    expect(safeReturnPath('/%61uth/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/%41UTH/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/AUTH/callback')).toBe('/');
    expect(safeReturnPath('/Auth')).toBe('/');
    expect(safeReturnPath('/auth/')).toBe('/');
    expect(safeReturnPath('/t/../auth/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/t/%2e%2e/auth/callback')).toBe('/');
    expect(safeReturnPath('/./auth/callback')).toBe('/');
    expect(safeReturnPath('/t/1/../../auth')).toBe('/');
    expect(safeReturnPath('/auth#fragment')).toBe('/');
    expect(safeReturnPath('/t/..//auth/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/.//auth/callback?session=secret')).toBe('/');
    expect(safeReturnPath('/t//../auth/callback')).toBe('/');
  });
  it('keeps ordinary routes that merely resemble auth or contain dot segments', () => {
    expect(safeReturnPath('/authors')).toBe('/authors');
    expect(safeReturnPath('/t/1/../2?lang=de')).toBe('/t/1/../2?lang=de');
    expect(safeReturnPath('/t/1?next=/auth/callback')).toBe('/t/1?next=/auth/callback');
  });
  it('rejects encoded slashes, backslashes, controls and malformed escapes', () => {
    expect(safeReturnPath('/t%2f..%2fauth/callback')).toBe('/');
    expect(safeReturnPath('/t%2F1')).toBe('/');
    expect(safeReturnPath('/t%5cevil')).toBe('/');
    expect(safeReturnPath('/t%5Cevil')).toBe('/');
    expect(safeReturnPath('/t/%0a1')).toBe('/');
    expect(safeReturnPath('/t/%00')).toBe('/');
    expect(safeReturnPath('/t/%7f')).toBe('/');
    expect(safeReturnPath('/t/%zz')).toBe('/');
    expect(safeReturnPath('/t/%')).toBe('/');
    expect(safeReturnPath('/t/%e0%a4%a')).toBe('/');
  });
  it('rejects missing and malformed values', () => {
    expect(safeReturnPath(null)).toBe('/');
    expect(safeReturnPath(undefined)).toBe('/');
    expect(safeReturnPath('')).toBe('/');
    expect(safeReturnPath('t/1')).toBe('/');
    expect(safeReturnPath(42)).toBe('/');
    expect(safeReturnPath('/t/1\n/evil')).toBe('/');
    expect(safeReturnPath(`/${'a'.repeat(3000)}`)).toBe('/');
  });
});


describe('remembered return path', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('returns the remembered path once, then clears it', () => {
    rememberReturnPath({ pathname: '/t/12345', search: '?lang=de' });
    expect(takeReturnPath()).toBe('/t/12345?lang=de');
    expect(takeReturnPath()).toBe('/');
  });
  it('does not store auth routes', () => {
    rememberReturnPath({ pathname: '/auth/callback', search: '?session=secret' });
    expect(takeReturnPath()).toBe('/');
  });
  it('never stores or returns an encoded callback with its session value', () => {
    rememberReturnPath({ pathname: '/%61uth/callback', search: '?session=secret' });
    expect(takeReturnPath()).toBe('/');
    rememberReturnPath({ pathname: '/t/../auth/callback', search: '?session=secret' });
    expect(takeReturnPath()).toBe('/');
    sessionStorage.setItem('clarity-editor-return-path', '/%61uth/callback?session=secret');
    expect(takeReturnPath()).toBe('/');
    rememberReturnPath({ pathname: '/t/..//auth/callback', search: '?session=secret' });
    expect(takeReturnPath()).toBe('/');
    sessionStorage.setItem('clarity-editor-return-path', '/.//auth/callback?session=secret');
    expect(takeReturnPath()).toBe('/');
  });
  it('falls back to / when storage throws', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    });
    expect(() => rememberReturnPath({ pathname: '/t/1', search: '' })).not.toThrow();
    expect(takeReturnPath()).toBe('/');
  });
});
});

describe("tooltipImports", () => {
const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  text: { en: { text, updatedAt: '2026-10-27T00:00:00Z', updatedBy: 'owner' } },
  associated: [],
});


test('Review uses the exported dependency language and authored lookup keeps its own cell', () => {
  const translated = (
    hash: number,
    en: string,
    de: string,
    sourceUpdatedAt = '2025-01-01T00:00:00Z',
  ) => {
    const doc = tooltip(hash, en);
    doc.text.de = { ...doc.text.en!, text: de, sourceUpdatedAt };
    return doc;
  };
  const retired = translated(14, 'New 7.', 'Alt #{=1}.', '2026-10-27T00:00:00Z');
  retired.text.en!.numbers = { ids: [2], next: 3, retired: { 1: null } };
  const saved = {
    2: translated(2, 'var damage = 10', 'var damage = 5'),
    3: translated(3, 'title Detail (\nimport main from 11\n)', 'title Detail (\nAlt\n)'),
    11: translated(11, 'Nested', ''),
    12: translated(12, 'Fresh', '', '2026-10-27T00:00:00Z'),
    13: tooltip(13, 'Missing German'),
    14: retired,
  };
  const live = tooltipImports(saved, {}, 'de', {}, { lookupOnly: true, live: true });
  const authored = tooltipImports(saved, {}, 'de', {}, { lookupOnly: true });
  const exported = exportLegacy(Object.values(saved), 0);
  for (const key of Object.keys(saved)) {
    const entry = exported[key];
    expect(isLegacyAliasStub(entry)).toBe(false);
    if (!isLegacyAliasStub(entry)) expect(live[key]).toBe(entry.editor.de?.main ?? '');
  }
  expect(authored[2]).toBe('var damage = 5');
  expect(authored[11]).toBe('');
  const text = '#damage damage\n<title Info [Detail] />';
  const render = (imports: typeof live) =>
    JSON.stringify(parseMarkup(text, { variables: imports[2], titles: imports[3], imports }).lines);
  expect(render(live)).toContain('10 damage');
  expect(render(live)).toContain('Nested');
  expect(render(authored)).toContain('5 damage');
  expect(render(authored)).toContain('Alt');
});


test('constructing editor globals never reads translation text; fallback inspection waits for parsing', () => {
  const owner = tooltip(10, 'Value 4.5.');
  let reads = 0;
  owner.text.de = {
    ...owner.text.en!,
    get text() {
      reads++;
      return 'Wert #{=1}.';
    },
    sourceUpdatedAt: owner.text.en!.updatedAt,
  };
  const globals = previewNumberGlobals(owner, 'de', { variables: '', titles: '' });
  expect(reads).toBe(0);
  expect(JSON.stringify(parseMarkup('Wert #{=1}.', globals))).toContain('Wert 4,5.');
  expect(reads).toBeGreaterThan(0);
});


test('fallback remains isolated between translations with the same English number map', () => {
  const owner = tooltip(10, 'Value 4.5.');
  const fresh: Tooltip = {
    ...owner,
    text: {
      ...owner.text,
      de: { ...owner.text.en!, text: 'Wert #{=1}.', sourceUpdatedAt: owner.text.en!.updatedAt },
    },
  };
  const old: Tooltip = {
    ...fresh,
    text: { ...fresh.text, de: { ...fresh.text.de!, sourceUpdatedAt: '2025-01-01T00:00:00Z' } },
  };
  const globals = { variables: '', titles: '' };
  expect(
    JSON.stringify(parseMarkup(fresh.text.de!.text, previewNumberGlobals(fresh, 'de', globals))),
  ).toContain('Wert 4,5.');
  expect(
    JSON.stringify(parseMarkup(old.text.de!.text, previewNumberGlobals(old, 'de', globals))),
  ).toContain('Value 4.5.');
});


test('resolves nested alias imports inside titles and preserves the real cycle diagnostic', () => {
  const translated = (hash: number, english: string, german: string): Tooltip => {
    const base = tooltip(hash, english);
    return {
      ...base,
      text: {
        ...base.text,
        de: { ...base.text.en!, text: german, sourceUpdatedAt: base.text.en!.updatedAt },
      },
    };
  };
  const owner = translated(
    10,
    'Value 1.',
    'title Info (\nimport main from 12\n)\n<title Detail [Info] />',
  );
  const inner = translated(11, 'Value 4.5.', 'Schaden #{=1}.');
  const middle = translated(12, 'Value 9.', 'import main from 20');
  const a = translated(40, 'Value 2.', 'Wert #{=1}.\nimport main from 41');
  const b = translated(41, 'Value 3.', 'Wert #{=1}.\nimport main from 40');
  for (const lookupOnly of [false, true]) {
    const imports = tooltipImports(
      { 10: owner, 11: inner, 12: middle, 40: a, 41: b },
      {},
      'de',
      { 20: { to: 11, kind: 'name' } },
      { lookupOnly },
    );
    const globals = previewNumberGlobals(owner, 'de', { variables: '', titles: '', imports });
    expect(JSON.stringify(parseMarkup(owner.text.de!.text, globals))).toContain('Schaden 4,5.');
    const cycle = parseMarkup('import main from 40', globals);
    expect(cycle.diagnostics.some((issue) => issue.message.includes('possible cycle'))).toBe(true);
    expect(JSON.stringify(cycle)).not.toContain('#{=');
    expect(JSON.stringify(cycle)).toContain('Wert 2.');
    expect(JSON.stringify(cycle)).toContain('Wert 3.');
  }
});


test('resolves each imported document with its own English map, in both import modes', () => {
  const translated = (hash: number, english: string, german: string): Tooltip => {
    const base = tooltip(hash, english);
    return {
      ...base,
      text: {
        ...base.text,
        de: { ...base.text.en!, text: german, sourceUpdatedAt: base.text.en!.updatedAt },
      },
    };
  };
  const owner = translated(10, 'Value 1.5.', 'Wert #{=1}.\nimport main from 11');
  const imported = translated(11, 'Value ${2.5*2}.', 'Schaden #{=1}.');
  for (const lookupOnly of [false, true]) {
    const imports = tooltipImports({ 10: owner, 11: imported }, {}, 'de', {}, { lookupOnly });
    expect(imports[10]).toBe('Wert 1.5.\nimport main from 11');
    expect(imports[11]).toBe('Schaden ${2.5*2}.');
    const globals = previewNumberGlobals(owner, 'de', { variables: '', titles: '', imports });
    const parsed = parseMarkup(owner.text.de!.text, globals);
    expect(
      parsed.lines.flatMap((line) => line.linesContent?.map((part) => part.text) ?? []).join(' '),
    ).toBe('Wert 1,5. Schaden 5.');
  }
});


test('formats an actual token-bearing import and keeps a wholly token-free preview unchanged', () => {
  const owner = tooltip(10, 'Original 9.');
  const imported: Tooltip = {
    ...tooltip(11, 'Value ${0.5*0.5}.'),
    text: {
      en: tooltip(11, 'Value ${0.5*0.5}.').text.en!,
      de: {
        text: 'Schaden #{=1}.',
        updatedAt: '2026-10-27T00:00:00Z',
        sourceUpdatedAt: '2026-10-27T00:00:00Z',
        updatedBy: 'translator',
      },
    },
  };
  const globals = {
    variables: '',
    titles: '',
    imports: tooltipImports({ 10: owner, 11: imported }, {}, 'de', {}),
  };
  const rendered = parseMarkup('import main from 11', previewNumberGlobals(owner, 'de', globals));
  expect(rendered.lines[0].linesContent?.[0].text).toBe('Schaden 0,25.');
  expect(parseMarkup('Literal 4.5.', previewNumberGlobals(owner, 'de', globals))).toEqual(
    parseMarkup('Literal 4.5.', globals),
  );
});


test('cached saved imports stay isolated from draft edits, removal, languages and new aliases', () => {
  const saved = { 10: tooltip(10, 'saved') };
  const aliases = { 20: { to: 10, kind: 'frame' as const } };
  const draft = (text: string) => ({ 10: { base: saved[10], next: tooltip(10, text) } });
  expect(tooltipImports(saved, draft('first'), 'en', aliases)[20]).toBe('first');
  expect(tooltipImports(saved, draft('second'), 'en', aliases)[20]).toBe('second');
  expect(tooltipImports(saved, {}, 'en', aliases)[20]).toBe('saved');
  expect(tooltipImports(saved, {}, 'de', aliases)[20]).toBe('');
  expect(tooltipImports(saved, {}, 'en', {})[20]).toBeUndefined();
  expect(tooltipImports({ 10: tooltip(10, 'new saved') }, {}, 'en', aliases)[20]).toBe('new saved');
});

test('editor and preview imports resolve aliases to canonical draft text, not stale alias drafts', () => {
  const imports = tooltipImports(
    { 10: tooltip(10, 'saved') },
    {
      10: { base: tooltip(10, 'saved'), next: tooltip(10, 'canonical draft') },
      20: { base: tooltip(20, 'old'), next: tooltip(20, 'stale alias draft') },
    },
    'en',
    { 20: { to: 10, kind: 'frame' }, 99: { to: 20, kind: 'sandbox' } },
  );
  expect(imports).toEqual({ 10: 'canonical draft', 20: 'canonical draft', 99: 'canonical draft' });
});


test('lookup-only imports match indexed aliases, draft snapshots, missing languages, and nested imports', () => {
  const saved = {
    1: tooltip(1, 'Global body'),
    2: tooltip(2, 'var amount = 10'),
    3: tooltip(3, 'title Detail (\nSaved title\n)'),
    10: tooltip(10, 'import main from 31\n#amount damage\n<title Info [Detail] />'),
    11: tooltip(11, '<pve Nested />'),
    40: tooltip(40, 'import main from 41'),
    41: tooltip(41, 'import main from 40'),
  };
  const aliases = {
    20: { to: 10, kind: 'frame' as const },
    30: { to: 20, kind: 'sandbox' as const },
    31: { to: 11, kind: 'name' as const },
  };
  const draft = (hash: keyof typeof saved, text: string) => ({
    base: saved[hash],
    next: tooltip(hash, text),
  });
  const snapshots: Drafts[] = [
    {},
    {
      2: draft(2, 'var amount = 20'),
      3: draft(3, 'title Detail (\nDraft title\n)'),
      11: draft(11, '<pvp Draft nested />'),
      20: { base: tooltip(20, 'stale'), next: tooltip(20, 'stale alias draft') },
      50: { base: tooltip(50, ''), next: tooltip(50, 'draft only') },
    },
    { 10: { base: saved[10], next: { ...saved[10], text: {} } } },
  ];
  for (const drafts of snapshots)
    for (const lang of ['en', 'de'] as const) {
      const indexed = tooltipImports(saved, drafts, lang, aliases);
      const lookup = tooltipImports(saved, drafts, lang, aliases, { lookupOnly: true });
      for (const key of [...Object.keys(indexed), '999', '01', 'bad', '1.1']) {
        expect(lookup[key], `${lang}:${key}`).toEqual(indexed[key]);
        expect(key in lookup).toBe(key in indexed);
      }
      const resolve = (imports: Record<string, string>, text: string) =>
        parseMarkup(text, {
          imports,
          variables: imports[2] ?? '',
          titles: imports[3] ?? '',
        });
      for (const text of [
        'import main from 30',
        'import main from 40',
        'import main from global',
        'title Ref (\nimport main from 31\n)\n<title Info [Ref] />',
      ]) {
        expect(resolve(lookup, text)).toEqual(resolve(indexed, text));
      }
      if (lang === 'en') {
        expect(JSON.stringify(resolve(lookup, 'import main from global'))).toContain('Global body');
        if (drafts === snapshots[1]) {
          const result = JSON.stringify(resolve(lookup, 'import main from 30'));
          expect(result).toContain('Draft nested');
          expect(result).toContain('20 damage');
          expect(result).toContain('Draft title');
          expect(result).not.toContain('stale alias draft');
        }
      }
    }
});


test('lookup-only resolution reads requested documents without enumerating the catalogue', () => {
  const saved = new Proxy(
    { 10: tooltip(10, 'saved') },
    {
      ownKeys() {
        throw Error('Unexpected catalogue enumeration');
      },
    },
  );
  const imports = tooltipImports(saved, {}, 'en', {}, { lookupOnly: true });
  expect(imports[10]).toBe('saved');
  expect(imports[99]).toBeUndefined();
});
});
