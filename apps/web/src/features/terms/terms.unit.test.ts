import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileTerms, englishEndings, matchTerms, type TermEntry } from './match';
import { buildTermList, mergeGlossary, type TermList } from './termList';
import { computeDiagnostics, computeMissingTerms } from '../editor/diagnosticRequest';
import { createTermsHandler } from './termsRequest';
import { ensureNames, type NamesFile, namesRetryMs, namesUrl, resetNamesForTests, useNamesStore } from './names';
import type { Item } from '../../services/generator';

describe("glossary", () => {
const entry = {
  en: 'Jolt',
  term: 'Aufschrecken',
  forms: ['aufgeschreckt'],
  updatedAt: '2026-11-14T00:00:00Z',
  updatedBy: 'alice',
};


it('agreed Jolt overrides the in-game Jolted while keeping the secondary name', () => {
  const names: TermList = {
    id: 'de:names',
    lang: 'de',
    terms: [
      { en: 'Jolted', kind: 'keyword', official: ['Aufgeschreckt'] },
      { en: 'Voltshot', kind: 'name', official: ['Volt-Schuss'] },
    ],
  };
  const list = mergeGlossary(names, { v: 1, lang: 'de', terms: { jolt: entry } }, 'a');
  expect(list.terms[0]).toMatchObject({
    en: 'Jolt',
    official: ['Aufschrecken'],
    inGame: ['Aufgeschreckt'],
  });
  const found = matchTerms('Jolt JOLTED jolts', compileTerms(list.terms));
  expect(found.map((mark) => list.terms[mark.entry].glossary)).toEqual([entry, entry, entry]);
  expect(list.terms).toHaveLength(2);
});

it('reports missing terms in diagnostics, accepts forms, clears on empty text, and only warns', () => {
  const input = {
    text: 'Gegner',
    lang: 'de' as const,
    globals: { variables: '', titles: '', type: '' },
    requireEnglish: false,
    sourceText: 'Jolt',
    termCheck: { id: 'glossary-test', entries: [entry] },
  };
  expect(computeDiagnostics(input).missingTerms).toEqual(['Jolt']);
  expect(computeDiagnostics(input).issues.filter((issue) => issue.severity === 'error')).toEqual(
    [],
  );
  const byId = { ...input, termCheck: { id: 'glossary-test' } };
  expect(computeMissingTerms({ ...byId, text: 'AUFGESCHRECKTE Gegner' })).toEqual([]);
  expect(computeMissingTerms({ ...byId, text: '' })).toEqual([]);
  expect(computeMissingTerms({ ...byId, text: '#Aufschrecken\nGegner' })).toEqual(['Jolt']);
});
});

describe("match", () => {
const found = (text: string, entries: TermEntry[]) =>
  matchTerms(text, compileTerms(entries)).map(
    (match) => `${text.slice(match.from, match.to)}=${entries[match.entry]!.en}`,
  );


describe('englishEndings', () => {
  it.each([
    ['Jolt', ['jolt', 'jolts', 'jolted', 'jolting']],
    ['Ignite', ['ignited', 'igniting']],
    ['Stun', ['stunned', 'stunning']],
    ['Ally', ['allies', 'allied']],
  ])('%s', (word, forms) => {
    const endings = englishEndings(word);
    for (const form of forms) expect(endings.has(form)).toBe(true);
  });
});


describe('matchTerms', () => {
  it.each<[string, string, TermEntry[], string[]]>([
    [
      'whole words, any case for keywords',
      'Jolt targets; jolted foes.',
      [{ en: 'Jolt' }],
      ['Jolt=Jolt', 'jolted=Jolt'],
    ],
    ['possessive keeps the word', "Jolt's chain", [{ en: 'Jolt' }], ['Jolt=Jolt']],
    ['not inside longer words', 'Joltage and Shatterdive', [{ en: 'Jolt' }, { en: 'Shatter' }], []],
    [
      'longest term first',
      'Kinetic Tremors hit',
      [{ en: 'Kinetic' }, { en: 'Kinetic Tremors' }],
      ['Kinetic Tremors=Kinetic Tremors'],
    ],
    [
      'words joined by a space or a hyphen only',
      'Kinetic-Tremors; Kinetic  Tremors',
      [{ en: 'Kinetic Tremors' }],
      ['Kinetic-Tremors=Kinetic Tremors'],
    ],
    [
      'case-sensitive names',
      'Voltshot fires; a voltshot',
      [{ en: 'Voltshot', matchCase: true }],
      ['Voltshot=Voltshot'],
    ],
    ['also forms', 'Frozen targets', [{ en: 'Freeze', also: ['Frozen'] }], ['Frozen=Freeze']],
    [
      'punctuation inside a name, straight or curly (code review 2026-11-14)',
      "Ager's Scepter, Traveler’s Chosen, and Fourth Time's the Charm; Agers Scepter",
      [
        { en: "Ager's Scepter", matchCase: true },
        { en: "Traveler's Chosen", matchCase: true },
        { en: "Fourth Time's the Charm", matchCase: true },
      ],
      [
        "Ager's Scepter=Ager's Scepter",
        "Traveler’s Chosen=Traveler's Chosen",
        "Fourth Time's the Charm=Fourth Time's the Charm",
      ],
    ],
    ['separate lines never join', 'Kinetic\nTremors', [{ en: 'Kinetic Tremors' }], []],
  ])('%s', (_name, text, entries, expected) => {
    expect(found(text, entries)).toEqual(expected);
  });
});


describe('createTermsHandler', () => {
  it('compiles a list once and then answers by id', () => {
    const handle = createTermsHandler();
    expect(handle({ listId: 'a', text: 'Jolt' })).toEqual({ unknownList: true });
    expect(handle({ listId: 'a', entries: [{ en: 'Jolt' }], text: 'Jolt' })).toEqual({
      matches: [{ from: 0, to: 4, entry: 0 }],
    });
    expect(handle({ listId: 'a', text: 'a Jolt' })).toEqual({
      matches: [{ from: 2, to: 6, entry: 0 }],
    });
  });
});


describe('buildTermList', () => {
  const item = (hash: number, name: string, extra: Partial<Item> = {}): Item => ({
    hash,
    name,
    icon: '',
    categoryId: 'weapon-trait',
    inGameDescription: '',
    definitionType: 'DestinyInventoryItemDefinition',
    ...extra,
  });
  const items: Record<string, Item> = {
    1: item(1, 'Voltshot'),
    2: item(2, 'Voltshot'),
    3: item(3, 'Jolted', { definitionType: 'DestinyTraitDefinition', categoryId: 'verbs' }),
    4: item(4, 'Arc'),
    5: item(5, 'Hidden Perk', { hiddenFromEditor: true }),
    6: item(6, 'Catalyst Perk', { itemHash: 60, itemName: 'Ace of Spades' }),
    7: item(7, 'Two Piece', { setHash: 70, setName: 'Techsec Set' }),
    8: item(8, 'No Name Here'),
  };
  const file: NamesFile = {
    v: 1,
    lang: 'de',
    manifestVersion: 'm1',
    names: {
      1: 'Voltschuss',
      2: 'Voltschuss',
      3: 'Aufgeschreckt',
      4: 'Arkus',
      5: 'Versteckt',
      6: 'Katalysator',
      7: 'Zweiteilig',
    },
    itemNames: { 60: 'Pik-Ass' },
    setNames: { 70: 'Techsec-Set' },
  };
  const list = buildTermList(items, file, 'de');
  it('pairs English names with the official names and skips short, hidden, and unnamed items', () => {
    expect(list.terms.map((term) => [term.en, term.kind, term.official])).toEqual([
      ['Ace of Spades', 'name', ['Pik-Ass']],
      ['Catalyst Perk', 'name', ['Katalysator']],
      ['Jolted', 'keyword', ['Aufgeschreckt']],
      ['Techsec Set', 'name', ['Techsec-Set']],
      ['Two Piece', 'name', ['Zweiteilig']],
      ['Voltshot', 'name', ['Voltschuss']],
    ]);
    expect(list.terms.find((term) => term.en === 'Jolted')?.matchCase).toBe(false);
    expect(list.terms.find((term) => term.en === 'Voltshot')?.matchCase).toBe(true);
  });
  it('is built once per names file and catalogue', () => {
    expect(buildTermList(items, file, 'de')).toBe(list);
  });
  it('keeps official-name terms free of optional number commands and metadata', () => {
    expect(
      list.terms.every(
        (term) => !Object.hasOwn(term, 'number') && !Object.hasOwn(term, 'insertOnClick'),
      ),
    ).toBe(true);
    expect(JSON.parse(JSON.stringify(list.terms))).toEqual(list.terms);
  });
});
});

describe("names", () => {
const file = {
  v: 1,
  lang: 'de',
  manifestVersion: 'm1',
  names: { 1: 'Voltschuss' },
  itemNames: {},
  setNames: {},
};

const settle = () =>
  vi.waitFor(() => expect(useNamesStore.getState().byLang.de?.status).not.toBe('loading'));


describe('ensureNames', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    resetNamesForTests();
  });

  it('loads a language once per session', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify(file)));
    vi.stubGlobal('fetch', fetch);
    ensureNames('de');
    ensureNames('de');
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(namesUrl('de'), undefined);
    expect(useNamesStore.getState().byLang.de).toEqual({ status: 'ready', file });
  });

  it('never loads English', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    ensureNames('en');
    expect(fetch).not.toHaveBeenCalled();
    expect(useNamesStore.getState().byLang.en).toBeUndefined();
  });

  it('reports a missing names file', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    );
    ensureNames('de');
    await settle();
    expect(useNamesStore.getState().byLang.de).toEqual({ status: 'missing' });
  });

  it('reports an offline failure and retries after a pause', async () => {
    const fetch = vi.fn(async (): Promise<Response> => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetch);
    ensureNames('de');
    await settle();
    expect(useNamesStore.getState().byLang.de?.status).toBe('error');
    fetch.mockImplementation(async () => new Response(JSON.stringify(file)));
    // Stepping to the next tooltip right away does not request again.
    ensureNames('de');
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + namesRetryMs);
    ensureNames('de');
    await vi.waitFor(() => expect(useNamesStore.getState().byLang.de?.status).toBe('ready'));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('rejects a file for another language', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ...file, lang: 'fr' }))),
    );
    ensureNames('de');
    await settle();
    expect(useNamesStore.getState().byLang.de?.status).toBe('error');
  });
});
});
