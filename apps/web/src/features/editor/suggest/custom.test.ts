// @vitest-environment jsdom
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { Lang, MarkupGlobals } from '@clarity/core';
import { migratedRows } from './snippetTestSupport';
import { requestItems, suggestContext, suggestItems, unavailableReasons } from './source';
import {
  invalidateSnippetCatalogue,
  loadSnippetCatalogue,
  snippetCatalogue,
  snippetLang,
  closeSaveSnippet,
  useSaveSnippet,
} from './custom';
import {
  acceptSuggestion,
  openSuggest,
  suggestConfiguration,
  suggestExtension,
  suggestState,
} from './state';

const services = vi.hoisted(() => ({
  loadEditorSnippets: vi.fn(),
  getLocalizedSnippets: vi.fn(),
}));
vi.mock('../../../services/snippets', () => services);

const mine = [
  { id: 'me:a', label: 'Refill note', template: '<title {{1:reloads}} [G_refill] />' },
  { id: 'me:b', label: 'Bonus line', template: '<enhanced/> {{1:bonus}}' },
  { id: 'me:c', label: 'Ammo var', template: 'var ammo = {{1:3}}' },
];
const team = [
  { id: 'team:r', label: 'Refills (magazine)', template: '<title {{1:refills}} [G_refill] />' },
];

const enhanced: MarkupGlobals & { allowBaseEnhanced: boolean } = {
  allowBaseEnhanced: true,
  variables: '',
  titles: 'title G_refill (\nRefills the magazine.\n)',
};
const plain: MarkupGlobals = { variables: '', titles: enhanced.titles };

function state(doc: string, lang: Lang = 'en', anchor = doc.length, head = anchor) {
  return EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [snippetLang.of(lang)],
  });
}
function typed(doc: string, lang: Lang = 'en', globals: MarkupGlobals = enhanced) {
  const at = state(doc, lang);
  return suggestItems(suggestContext(at, false)!, at, globals);
}
function requested(doc: string, lang: Lang = 'en', anchor?: number, head?: number) {
  const at = state(doc, lang, anchor, head);
  return requestItems(suggestContext(at, true)!, at, enhanced);
}

describe('custom snippets in the menus', () => {
  beforeEach(async () => {
    services.loadEditorSnippets.mockResolvedValue({ mine, team: [...team, ...migratedRows] });
    services.getLocalizedSnippets.mockResolvedValue({
      snippets: [
        {
          id: 'team:pair',
          label: 'PvE- und PvP-Werte',
          keywords: 'werte',
          template: '<pve {{1:?}} /> <pvp [{{2:?}}] />',
          enHash: 'x',
          language: 'de',
          hint: null,
          outdated: false,
        },
        {
          id: 'team:r',
          label: 'Refills (magazine)',
          keywords: '',
          template: team[0]!.template,
          enHash: 'y',
          language: 'en',
          hint: 'EN',
          outdated: true,
        },
      ],
      outdated: ['team:r'],
      canManage: false,
    });
    await loadSnippetCatalogue(null, 'en');
    await loadSnippetCatalogue('1:editor', 'en');
    await loadSnippetCatalogue('1:editor', 'de');
  });

  test('the typed menu lists them only on a match, hinted Mine and Team', () => {
    expect(typed('<').some((item) => /^snippet:(?:me|team):/.test(item.id))).toBe(false);
    const found = typed('<refill');
    const custom = found.filter((item) => item.source);
    expect(custom.map((item) => [item.label, item.hint])).toEqual([
      ['Refill note', 'Mine'],
      ['Refills (magazine)', 'Team'],
    ]);
    expect(custom[0]!.insert).toBe('<title reloads [G_refill] />');
  });

  test('empty queries keep the established slots first after recent picks', async () => {
    const at = state('x ');
    const context = suggestContext(at, true)!;
    const snippets = (recent: string[] = []) =>
      requestItems(context, at, enhanced, recent).filter(
        (item) => item.category === 'Snippets' && item.pinned,
      );
    const withCustom = snippets();
    const ordinary = (item: { id: string }) => /^snippet:(?:me|team):/.test(item.id);
    expect(withCustom.filter(ordinary).map((item) => item.id)).toEqual([
      'snippet:me:a',
      'snippet:me:b',
      'snippet:team:r',
    ]);
    const firstCustom = withCustom.findIndex(ordinary);
    expect(withCustom.slice(0, firstCustom).every((item) => !ordinary(item))).toBe(true);
    expect(withCustom.slice(firstCustom).every(ordinary)).toBe(true);
    const recent = ['snippet:team:r', withCustom[0]!.id, 'snippet:me:a'];
    expect(
      snippets(recent)
        .slice(0, 3)
        .map((item) => item.id),
    ).toEqual(recent);
    services.loadEditorSnippets.mockResolvedValue({ mine: [], team: migratedRows });
    await loadSnippetCatalogue('empty-order:editor', 'en');
    expect(withCustom.filter((item) => !ordinary(item)).map((item) => item.id)).toEqual(
      snippets().map((item) => item.id),
    );
  });

  test('typed score ties put Mine before Team, including migrated rows', async () => {
    const label = 'PvE and PvP values';
    services.loadEditorSnippets.mockResolvedValue({
      mine: [{ id: 'me:tie', label, template: 'x' }],
      team: [{ id: 'team:tie', label, template: 'x' }, ...migratedRows],
    });
    await loadSnippetCatalogue('typed-order:editor', 'en');
    const at = state('PvE');
    const context = suggestContext(at, true)!;
    const recent = ['snippet:pair', 'snippet:team:tie', 'snippet:me:tie'];
    for (const items of [
      requestItems(context, at, enhanced, recent),
      suggestItems(context, at, enhanced, recent),
    ]) {
      expect(items.filter((item) => item.label === label).map((item) => item.id)).toEqual([
        'snippet:me:tie',
        'snippet:team:tie',
        'snippet:pair',
      ]);
    }
    // Clearing the query restores recency rather than retaining the typed source order.
    const unfilteredRecent = ['snippet:icon-word', 'snippet:team:tie', 'snippet:me:tie'];
    expect(
      requestItems({ ...context, query: '' }, at, enhanced, unfilteredRecent)
        .filter((item) => item.category === 'Snippets')
        .slice(0, 3)
        .map((item) => item.id),
    ).toEqual(unfilteredRecent);
  });

  test('invalid selections explain how to fix markup, while corrected selections open the form', () => {
    closeSaveSnippet();
    const text = '<unknown text />';
    const view = new EditorView({
      state: EditorState.create({
        doc: text,
        selection: { anchor: 0, head: text.length },
        extensions: [suggestExtension(), suggestConfiguration({ globals: enhanced }, 'en')],
      }),
    });
    try {
      openSuggest(view);
      const index = suggestState(view.state)!.items.findIndex((item) => item.saveSnippet);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(acceptSuggestion(view, index)).toBe('unavailable');
      expect(suggestState(view.state)?.message).toBe(
        'Fix the markup in the editor before saving it as a snippet.',
      );
      expect(view.state.doc.toString()).toBe(text);
      expect(useSaveSnippet.getState().text).toBeNull();
      view.dispatch({
        changes: { from: 0, to: text.length, insert: 'Corrected text' },
        selection: { anchor: 0, head: 14 },
      });
      openSuggest(view);
      const corrected = suggestState(view.state)!.items.findIndex((item) => item.saveSnippet);
      expect(acceptSuggestion(view, corrected)).toBe('inserted');
      expect(useSaveSnippet.getState().text).toBe('Corrected text');
      expect(suggestState(view.state)).toBeNull();
    } finally {
      closeSaveSnippet();
      view.destroy();
    }
  });

  test('line-start and enhanced rules apply as for built-ins', () => {
    // A declaration mid-line is listed, unavailable, as built-in declarations are.
    const ammo = requested('Text ').find((item) => item.id === 'snippet:me:c');
    expect(ammo?.unavailable).toBe('Needs an empty line.');
    // No base/enhanced in this category: the enhanced snippet is not offered.
    expect(typed('<bonus', 'en', plain).some((item) => item.id === 'snippet:me:b')).toBe(false);
    expect(typed('<bonus').some((item) => item.id === 'snippet:me:b')).toBe(true);
  });

  test('the full menu lists enhanced Mine and Team snippets outside their scope without inserting', async () => {
    services.loadEditorSnippets.mockResolvedValue({
      mine,
      team: [
        { id: 'team:bonus', label: 'Bonus pair', template: '{{10}{20}}' },
        { id: 'team:enhanced-formula', label: 'Bonus formula', template: '{{1:base}}' },
      ],
    });
    await loadSnippetCatalogue('scoped:editor', 'en');

    const ids = ['snippet:me:b', 'snippet:team:bonus', 'snippet:enhanced-formula'];
    for (const id of ids.slice(0, 2)) {
      expect(typed('<Bonus', 'en', plain).some((item) => item.id === id)).toBe(false);
      expect(typed('<Bonus').some((item) => item.id === id)).toBe(true);
    }
    const text = 'Bonus';
    const view = new EditorView({
      state: EditorState.create({
        doc: text,
        selection: { anchor: text.length },
        extensions: [suggestExtension(), suggestConfiguration({ globals: plain }, 'en')],
      }),
    });
    try {
      openSuggest(view);
      const { items } = suggestState(view.state)!;
      const available = requested(text);
      for (const id of ids) {
        const index = items.findIndex((item) => item.id === id);
        expect(items[index]).toMatchObject({ unavailable: unavailableReasons.enhanced });
        expect(items[index]?.pinned).toBeUndefined();
        expect(acceptSuggestion(view, index)).toBe('unavailable');
        expect(view.state.doc.toString()).toBe(text);
        const enabled = available.find((item) => item.id === id);
        expect(enabled).toBeDefined();
        expect(enabled?.unavailable).toBeUndefined();
      }
    } finally {
      view.destroy();
    }
  });

  test('preserves the default note and formula slots and the single-value per-line wrap', async () => {
    expect(requested('Text ').find((item) => item.id === 'snippet:editor-note')?.unavailable).toBe(
      'Needs an empty line.',
    );
    expect(
      typed('#e').find((item) => item.id === 'snippet:enhanced-formula')?.usage,
    ).toBeInstanceOf(RegExp);
    expect(typed('#e', 'en', plain).some((item) => item.id === 'snippet:enhanced-formula')).toBe(
      false,
    );
    expect(requested('').some((item) => item.id === 'snippet:pve')).toBe(false);
    expect(requested('').some((item) => item.id === 'tag:pve')).toBe(true);

    const { establishedSnippets, markupEntries } = await import('../markupRow/entries');
    const live = establishedSnippets(snippetCatalogue('en'), enhanced);
    const pve = markupEntries(enhanced, '', live).find(({ id }) => id === 'pve')!;
    const view = new EditorView({ state: state('One\nTwo', 'en', 0, 7) });
    try {
      expect(pve.run(view, enhanced)).toBe('inserted');
      expect(view.state.doc.toString()).toBe('<pve One />\n<pve Two />');
    } finally {
      view.destroy();
    }
  });

  test('edited team words feed established slots and deleting the record removes the slot', async () => {
    const patch = {
      id: 'team:pair',
      label: 'Edited values',
      template: '<pve {{1:10}} /> <pvp [{{2:20}}] />',
    };
    services.loadEditorSnippets.mockResolvedValue({ mine: [], team: [patch] });
    await loadSnippetCatalogue('edited:maintainer', 'en');
    expect(requested('').find(({ id }) => id === 'snippet:pair')).toMatchObject({
      label: patch.label,
      insert: '<pve 10 /> <pvp [20] />',
      stops: [
        { from: 5, to: 7 },
        { from: 17, to: 19 },
      ],
    });
    services.loadEditorSnippets.mockResolvedValue({ mine: [], team: [] });
    await loadSnippetCatalogue('deleted:maintainer', 'en');
    expect(requested('').some(({ id }) => id === 'snippet:pair')).toBe(false);
    expect(requested('').some(({ id }) => id === 'tag:pve')).toBe(true);
  });

  test('a declaration edited into a migrated slot still requires a new line', async () => {
    services.loadEditorSnippets.mockResolvedValue({
      mine: [],
      team: [{ id: 'team:pair', label: 'Declaration', template: 'var {{1:name}} = {{2:10}}' }],
    });
    await loadSnippetCatalogue('line:maintainer', 'en');
    const prose = 'Existing tooltip text.';
    expect(requested(prose).find(({ id }) => id === 'snippet:pair')?.unavailable).toBe(
      'Needs an empty line.',
    );
    const { establishedSnippets, markupEntries } = await import('../markupRow/entries');
    const live = establishedSnippets(snippetCatalogue('en'), enhanced);
    const pair = markupEntries(enhanced, '', live).find(({ id }) => id === 'pair')!;
    const view = new EditorView({ state: state(prose) });
    try {
      expect(pair.run(view, enhanced)).toBe('inserted');
      expect(view.state.doc.toString()).toBe(`${prose}\nvar name = 10`);
    } finally {
      view.destroy();
    }
  });

  test('translate mode: the language words, English marked EN', () => {
    const items = requested('x ', 'de');
    expect(items.find((item) => item.id === 'snippet:pair')).toMatchObject({
      label: 'PvE- und PvP-Werte',
    });
    expect(items.find((item) => item.id === 'snippet:pair')?.hint).toBeUndefined();
    expect(items.find((item) => item.id === 'snippet:team:r')?.hint).toBe('Team · EN');
    expect(items.find((item) => item.id === 'snippet:icon-word')?.hint).toBe('EN');
    // English editing always shows English.
    expect(requested('x ').find((item) => item.id === 'snippet:pair')?.label).toBe(
      'PvE and PvP values',
    );
  });

  test('a selection offers Save as snippet first among the Snippets, without a hint', () => {
    const items = requested('Grants Bonus damage', 'en', 7, 19);
    const snippets = items.filter((item) => item.category === 'Snippets');
    expect(snippets[0]).toMatchObject({ id: 'save-snippet', saveSnippet: true });
    expect(snippets[0]!.hint).toBeUndefined();
  });

  test('an empty team list leaves the fixed tools available', async () => {
    services.loadEditorSnippets.mockResolvedValue({ mine: [], team: [] });
    await loadSnippetCatalogue('2:trial', 'en');
    expect(snippetCatalogue('en').mine).toEqual([]);
    expect(typed('<refill').some((item) => item.source)).toBe(false);
    expect(requested('').some((item) => item.id === 'tag:pve')).toBe(true);
    expect(requested('').some((item) => item.id === 'snippet:pair')).toBe(false);
  });
});

describe('markup bar and All buttons while translating', () => {
  test('a template button inserts the language words, as Ctrl+Space does', async () => {
    const { EditorView } = await import('@codemirror/view');
    const { establishedSnippets, markupEntries } = await import('../markupRow/entries');
    services.loadEditorSnippets.mockResolvedValue({ mine: [], team: migratedRows });
    services.getLocalizedSnippets.mockResolvedValue({
      snippets: [
        {
          id: 'team:icon-word',
          label: 'Elementsymbol und Wort',
          keywords: '',
          template: '<{{1:solar}} {{2:Solar}} />',
          enHash: 'x',
          language: 'de',
          hint: null,
          outdated: false,
        },
        {
          id: 'team:editor-note',
          label: 'Notiz',
          keywords: '',
          template: '// {{1:Notiz}}',
          enHash: 'x',
          language: 'de',
          hint: null,
          outdated: false,
        },
      ],
      outdated: [],
      canManage: false,
    });
    await loadSnippetCatalogue('3:translator', 'de');
    const view = new EditorView({ state: state('', 'de'), parent: document.body });
    const live = establishedSnippets(snippetCatalogue('de'), enhanced);
    const note = markupEntries(enhanced, '', live).find((entry) => entry.id === 'editor-note')!;
    expect(note.run(view, enhanced)).toBe('inserted');
    expect(view.state.doc.toString()).toBe('// Notiz');
    view.destroy();
  });
});

describe('catalogue reads after changes', () => {
  beforeEach(() => services.loadEditorSnippets.mockReset());
  const deferred = () => {
    let resolve!: (value: unknown) => void;
    const promise = new Promise((done) => (resolve = done));
    return { promise, resolve };
  };
  const answer = (label: string) => ({
    mine: [{ id: 'me:x', label, template: 'x' }],
    team: [],
  });

  test('the typed menu updates when a snippet changes scope on reload', async () => {
    const snippet = mine[1]!;
    services.loadEditorSnippets
      .mockResolvedValueOnce({ mine: [snippet], team: [] })
      .mockResolvedValueOnce({ mine: [{ ...snippet, template: 'Bonus' }], team: [] });
    const account = 'reload-scope:editor';
    const offered = () =>
      typed('<Bonus', 'en', plain).some((item) => item.id === `snippet:${snippet.id}`);

    await loadSnippetCatalogue(account, 'en');
    expect(offered()).toBe(false);
    invalidateSnippetCatalogue();
    await loadSnippetCatalogue(account, 'en');
    expect(offered()).toBe(true);
  });

  test('a failed team read preserves Mine and retries when another editor mounts', async () => {
    const recovered = [migratedRows[0]!];
    services.loadEditorSnippets
      .mockResolvedValueOnce({ mine, team: null })
      .mockResolvedValueOnce({ mine: null, team: recovered });
    const account = 'retry:editor';
    await loadSnippetCatalogue(account, 'en');
    expect(snippetCatalogue('en').mine.map(({ snippet }) => snippet.id)).toEqual(
      mine.map(({ id }) => id),
    );
    expect(snippetCatalogue('en').team).toEqual([]);
    await loadSnippetCatalogue(account, 'en');
    expect(snippetCatalogue('en').mine.map(({ snippet }) => snippet.id)).toEqual(
      mine.map(({ id }) => id),
    );
    expect(snippetCatalogue('en').team[0]?.snippet.id).toBe('editor-note');
  });

  test('an older read that answers last never replaces a newer one', async () => {
    const first = deferred();
    const second = deferred();
    const third = deferred();
    services.loadEditorSnippets
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);
    const initial = loadSnippetCatalogue('4:editor', 'en');
    invalidateSnippetCatalogue(); // save A: read A
    invalidateSnippetCatalogue(); // save B: read B
    third.resolve(answer('After B'));
    await Promise.resolve();
    second.resolve(answer('After A'));
    first.resolve(answer('Before'));
    await initial;
    await new Promise((done) => setTimeout(done));
    expect(snippetCatalogue('en').mine.map((found) => found.snippet.label)).toEqual(['After B']);
  });

  test('a save while the first read is pending reads again', async () => {
    const first = deferred();
    services.loadEditorSnippets
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(answer('Saved'));
    void loadSnippetCatalogue('5:editor', 'en');
    invalidateSnippetCatalogue();
    first.resolve(answer('Stale'));
    await new Promise((done) => setTimeout(done));
    expect(snippetCatalogue('en').mine.map((found) => found.snippet.label)).toEqual(['Saved']);
  });
});
