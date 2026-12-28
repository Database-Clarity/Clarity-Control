// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { redo, undo } from '@codemirror/commands';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type MarkupGlobals, markupIcons, markupSnippetExamples, markupSymbols, markupTags, parseMarkup } from '@clarity/core';
import { ClarityEditor } from '../ClarityEditor';
import { useSettingsStore } from '../../../stores/settings';
import { type Chip, chipState } from './chips';
import { placeChip } from './SuggestChip';
import { type EditorData, useDataStore } from '../../../stores/data';
import { loadManifestFacts } from '../../compendium/manifestFacts';
import { acceptSuggestion, openSuggest, suggestState } from '../suggest/state';
import { EditorState } from '@codemirror/state';
import { keepParagraphInView, paragraphAt } from '../scrollMargins';
import { leadEntries, type MarkupEntry, rowEntries, rowOrder, rowSeparator } from './entries';
import { markupEntries, seedMigratedSnippets } from '../suggest/snippetTestSupport';
import { followKeyboard, useKeyboardFollow, useKeyboardInset } from '../../../ui/useKeyboardInset';
import { useMarkupRow } from './useMarkupRow';
import { useSteppingActivity } from '../../navigation/steppingActivity';
import { useSnippetCatalogue } from '../suggest/custom';

describe("chips", () => {
const globals: MarkupGlobals = { variables: 'var damage = 25', titles: '' };


let host: HTMLDivElement;

let root: Root;

const line = { left: 40, right: 41, top: 100, bottom: 116 };


beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue(line);
  // The editor spans a 800 x 600 window; the chip itself is a 280 x 26 box.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const chip = this.hasAttribute('data-suggest-chip');
    return {
      left: 0,
      right: chip ? 280 : 800,
      top: 0,
      bottom: chip ? 26 : 600,
      width: chip ? 280 : 800,
      height: chip ? 26 : 600,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  });
  useSettingsStore.getState().update({ suggestAccept: 'enter' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useDataStore.setState({ data: null });
});


function mount(doc: string, extra: Partial<Parameters<typeof ClarityEditor>[0]> = {}) {
  act(() =>
    root.render(
      <ClarityEditor value={doc} lang="en" globals={globals} onChange={() => {}} {...extra} />,
    ),
  );
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
  act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
  return view;
}

const chipNode = () => document.body.querySelector<HTMLElement>('[data-suggest-chip]');

const type = (view: EditorView, text: string) =>
  act(() => {
    for (const character of text) {
      const at = view.state.selection.main.head;
      view.dispatch({
        changes: { from: at, insert: character },
        selection: { anchor: at + 1 },
        userEvent: 'input.type',
      });
    }
  });

function press(view: EditorView, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  let handled = false;
  act(() => {
    handled = runScopeHandlers(view, event, 'editor');
  });
  return handled;
}


describe('chips while an on-screen keyboard composes', () => {
  const pointer = (coarse: boolean) =>
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      addEventListener() {},
      removeEventListener() {},
    }));
  const compose = (view: EditorView, from: number, to: number, insert: string) =>
    act(() =>
      view.dispatch({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        userEvent: 'input.type.compose',
      }),
    );

  it('offers the icon on a touch screen, letter by letter or for a whole word', () => {
    pointer(true);
    const view = mount('Gain ');
    compose(view, 5, 5, 'a');
    compose(view, 6, 6, 'r');
    expect(chipState(view.state)).toBeNull();
    compose(view, 7, 7, 'c');
    expect(chipState(view.state)?.markup).toBe('<arc/>');
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Gain <arc/>');
    expect(chipState(view.state)).toBeNull();
    compose(view, 11, 11, ' ');
    compose(view, 12, 12, 'void');
    expect(chipState(view.state)?.markup).toBe('<void/>');
  });

  it('does not offer for letters the keyboard takes away, as with Backspace', () => {
    pointer(true);
    const view = mount('Gain arcs');
    compose(view, 8, 9, '');
    expect(chipState(view.state)).toBeNull();
  });

  it('stays quiet on a computer', () => {
    pointer(false);
    const view = mount('Gain ');
    compose(view, 5, 5, 'arc');
    expect(chipState(view.state)).toBeNull();
  });
});


describe('suggestion chips for a typed tag word', () => {
  it('finds the longest icon after a long paragraph and preserves word boundaries', () => {
    const icon = [...markupIcons]
      .filter((name) => /^[A-Za-z]{3,}$/.test(name))
      .sort((a, b) => b.length - a.length)[0]!;
    const view = mount(`${'ordinary prose '.repeat(200)}${icon.slice(0, -1)}`);
    type(view, icon.at(-1)!);
    expect(chipState(view.state)?.markup).toBe(`<${icon}/>`);
    for (const prefix of ['x'.repeat(1000), '_', '9', '<', '#', '$', '/', '{', '|']) {
      act(() =>
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: `${prefix}${icon.slice(0, -1)}` },
          selection: { anchor: prefix.length + icon.length - 1 },
        }),
      );
      type(view, icon.at(-1)!);
      expect(chipState(view.state)).toBeNull();
    }
  });

  it('replaces “Kinetic” with its icon on Enter, keeping the caret after it', () => {
    const view = mount('Deals ');
    type(view, 'Kinetic');
    expect(chipNode()).not.toBeNull();
    expect(chipNode()!.textContent).toContain('<kinetic/>');
    expect(chipNode()!.parentElement).toBe(document.body); // outside the text, never in its flow
    // So the page cannot hide it: it hides itself from the first frame that names another entry.
    expect(chipNode()!.style.visibility).toBe('visible');
    act(() => useSteppingActivity.setState({ active: true }));
    expect(chipNode()!.style.visibility).toBe('hidden');
    act(() => useSteppingActivity.setState({ active: false }));
    // Offering it changed nothing.
    expect(view.state.doc.toString()).toBe('Deals Kinetic');
    expect(press(view, 'Enter')).toBe(true);
    expect(view.state.doc.toString()).toBe('Deals <kinetic/>');
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    expect(chipNode()).toBeNull();
  });

  it('Enter only accepts while the chip is showing; otherwise it is a line break', () => {
    const view = mount('Deals ');
    type(view, 'Kinetic');
    type(view, ' ');
    expect(chipNode()).toBeNull();
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Deals Kinetic \n');
  });

  it('Esc dismisses it and the same offer does not come back until the text changes', () => {
    const view = mount('Deals ');
    type(view, 'Solar');
    expect(chipNode()).not.toBeNull();
    expect(press(view, 'Escape')).toBe(true);
    expect(chipNode()).toBeNull();
    expect(view.state.doc.toString()).toBe('Deals Solar');
    // A selection-only transaction at the same place does not resurrect it.
    act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
    expect(chipNode()).toBeNull();
    // Esc with no chip is left to whoever else wants it.
    expect(press(view, 'Escape')).toBe(false);
  });

  it('Shift+Enter makes a line break and keeps the chip decision with the author', () => {
    const view = mount('Deals ');
    type(view, 'Arc');
    expect(chipNode()).not.toBeNull();
    expect(press(view, 'Enter', { shiftKey: true })).toBe(true);
    expect(view.state.doc.toString()).toMatch(/^Deals Arc\n/);
    expect(chipNode()).toBeNull();
  });

  it('other keys carry on typing and re-evaluate the chip', () => {
    const view = mount('Deals ');
    type(view, 'Arc');
    expect(chipNode()).not.toBeNull();
    type(view, 'h');
    expect(chipNode()).toBeNull();
  });

  it('device setting Tab: Tab accepts and Enter is always a line break', () => {
    act(() => useSettingsStore.getState().update({ suggestAccept: 'tab' }));
    const view = mount('Deals ');
    type(view, 'Void');
    expect(chipNode()!.textContent).toContain('Tab');
    expect(press(view, 'Tab')).toBe(true);
    expect(view.state.doc.toString()).toBe('Deals <void/>');
  });

  it('with the Tab setting, Enter never takes the chip', () => {
    act(() => useSettingsStore.getState().update({ suggestAccept: 'tab' }));
    const view = mount('Deals ');
    type(view, 'Void');
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Deals Void\n');
  });

  it('offers the lower-case tags pve and pvp, not prose such as “PvE”', () => {
    const view = mount('Deals ');
    type(view, 'PvE');
    expect(chipNode()).toBeNull();
    type(view, ' pve');
    expect(chipNode()).not.toBeNull();
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Deals PvE <pve value />');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      'value',
    );
  });

  it('is not offered mid-word, inside markup, when read-only, or while the menu is open', () => {
    const inWord = mount('Deals Kineticx');
    act(() => inWord.dispatch({ selection: { anchor: 13 } }));
    type(inWord, 'z');
    expect(chipNode()).toBeNull();
    const inTag = mount('<bold ');
    type(inTag, 'Solar');
    expect(chipNode()).toBeNull();
    const readOnly = mount('Deals ', { readOnly: true });
    type(readOnly, 'Solar');
    expect(chipNode()).toBeNull();
    const menu = mount('Deals ');
    type(menu, '<');
    expect(chipNode()).toBeNull();
  });
});


describe('a chip that cannot be seen', () => {
  it('does not take Enter: the key makes a line break instead', () => {
    const view = mount('Deals ');
    type(view, 'Void');
    expect(chipNode()).not.toBeNull();
    // The text scrolls out of the editor, so the chip hides itself.
    vi.mocked(EditorView.prototype.coordsAtPos).mockReturnValue({
      left: 40,
      right: 41,
      top: 900,
      bottom: 916,
    });
    act(() => view.scrollDOM.dispatchEvent(new Event('scroll')));
    expect(chipNode()!.style.visibility).toBe('hidden');
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Deals Void\n');
  });
});


describe('suggestion chips for a selection', () => {
  it('offers the PvE/PvP pair for “6.5 [5]” and Enter applies it to the selection', () => {
    const view = mount('Gains 6.5 [5] speed');
    act(() => view.dispatch({ selection: { anchor: 6, head: 13 } }));
    expect(chipNode()).not.toBeNull();
    expect(chipNode()!.textContent).toContain('<pve 6.5 /> <pvp [5] />');
    expect(view.state.doc.toString()).toBe('Gains 6.5 [5] speed'); // only offered
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe('Gains <pve 6.5 /> <pvp [5] /> speed');
  });

  it('is not offered for a selection no transform understands, or one that already holds markup', () => {
    const view = mount('Hello <pve 5 /> there');
    act(() => view.dispatch({ selection: { anchor: 0, head: 5 } }));
    expect(chipNode()).toBeNull();
    act(() => view.dispatch({ selection: { anchor: 6, head: 14 } }));
    expect(chipNode()).toBeNull();
  });

  it('goes away when the selection becomes a caret, and Esc dismisses it', () => {
    const view = mount('Gains 6.5 [5] speed');
    act(() => view.dispatch({ selection: { anchor: 6, head: 13 } }));
    expect(chipNode()).not.toBeNull();
    press(view, 'Escape');
    expect(chipNode()).toBeNull();
    act(() => view.dispatch({ selection: { anchor: 6, head: 13 } }));
    expect(chipNode()).toBeNull();
    act(() => view.dispatch({ selection: { anchor: 3 } }));
    expect(chipState(view.state)).toBeNull();
  });
});


describe('where the chip floats', () => {
  const chip = (from: number, to: number): Chip =>
    ({
      covers: { from, to },
      key: 'k',
      markup: '',
      text: '',
      typed: false,
      item: {},
    }) as unknown as Chip;

  it('sits under the last line of the text it is about, never on a selected character', () => {
    const view = mount('Gains 6.5 [5] speed');
    const spot = placeChip(view, chip(6, 13), { width: 280, height: 26 });
    // Every selected character is on a line that ends at 116; the chip starts below it.
    expect(spot!.top).toBeGreaterThanOrEqual(line.bottom);
  });

  it('flips above the first line when there is no room below, and still clears the text', () => {
    const view = mount('Gains 6.5 [5] speed');
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(130);
    const spot = placeChip(view, chip(6, 13), { width: 280, height: 26 });
    expect(spot).not.toBeNull();
    expect(spot!.top + 26).toBeLessThanOrEqual(line.top);
  });

  it('hides when the text is scrolled out of the editor', () => {
    const view = mount('Gains 6.5 [5] speed');
    vi.mocked(EditorView.prototype.coordsAtPos).mockReturnValue({
      left: 40,
      right: 41,
      top: 700,
      bottom: 716,
    });
    expect(placeChip(view, chip(6, 13), { width: 280, height: 26 })).toBeNull();
  });
});


describe('typed symbol placement', () => {
  function catalogue() {
    const items: EditorData['items'] = {};
    const tooltips: EditorData['bundle']['tooltips'] = {};
    for (const [hash, { inventory }] of Object.entries(loadManifestFacts().items)) {
      const plug = inventory?.plug?.plugCategoryIdentifier ?? '';
      const group = plug.split('.').at(-1);
      const categoryId = (
        {
          aspects: 'subclass-aspect',
          fragments: 'subclass-fragment',
          totems: 'subclass-aspect',
          trinkets: 'subclass-fragment',
          supers: 'subclass-super',
          grenades: 'subclass-grenade',
          melee: 'subclass-melee',
          class_abilities: 'subclass-class',
        } as Record<string, string>
      )[group ?? ''];
      if (categoryId && inventory?.displayName)
        items[hash] = {
          hash: Number(hash),
          name: inventory.displayName,
          categoryId,
          icon: '',
          inGameDescription: '',
        };
    }
    // Real keyword names and in-game descriptions from DestinyTraitDefinition.
    items[106947924] = {
      hash: 106947924,
      name: 'Frost Armor',
      categoryId: 'verbs',
      icon: '',
      inGameDescription: 'You are fortified by layers of durable [Stasis] Stasis matter.',
    };
    items[3221118171] = {
      hash: 3221118171,
      name: 'Jolted',
      categoryId: 'verbs',
      icon: '',
      inGameDescription: 'The target is energized with destructive [Arc] Arc Light.',
    };
    items[500183315] = {
      hash: 500183315,
      name: 'Blind',
      categoryId: 'verbs',
      icon: '',
      inGameDescription: '',
    };
    tooltips[500183315] = {
      hash: 500183315,
      associated: [],
      text: {
        en: {
          text: '<arc/>Blind',
          updatedAt: '2026-11-10T00:00:00Z',
          updatedBy: 'fixture',
        },
      },
    };
    items[345967499] = {
      hash: 345967499,
      name: 'Transcendence',
      categoryId: 'verbs',
      icon: '',
      inGameDescription: '',
    };
    useDataStore.setState({ data: { items, bundle: { tooltips } } as EditorData });
  }

  it.each(markupIcons)('replaces %s, restores it in one undo, and redoes the symbol', (icon) => {
    const view = mount('Deals ');
    type(view, icon);
    expect(chipState(view.state)?.text).toBe(`${icon} symbol`);
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe(`Deals <${icon}/>`);
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    act(() => {
      expect(undo(view)).toBe(true);
    });
    expect(view.state.doc.toString()).toBe(`Deals ${icon}`);
    expect(chipState(view.state)).toBeNull();
    act(() => {
      expect(redo(view)).toBe(true);
    });
    expect(view.state.doc.toString()).toBe(`Deals <${icon}/>`);
  });

  it.each([
    ['Blind', 'arc'],
    ['Jolt', 'arc'],
    ['Jolted', 'arc'],
    ['jolting', 'arc', 'Jolting'],
    ['Jolts', 'arc'],
    ['Frost Armor', 'stasis'],
    ['fRoSt ArMoR', 'stasis', 'Frost Armor'],
    ['ember of torches', 'solar', 'Ember of Torches'],
    ['touch of flame', 'solar', 'Touch of Flame'],
    ['thundercrash', 'arc', 'Thundercrash'],
    ['Pulse Grenade', 'arc'],
  ])(
    'tags the whole catalogue name %s and restores the typed text in one undo',
    (name, icon, canonical = name) => {
      catalogue();
      const view = mount('Grants ');
      type(view, name);
      const tag = `<${icon} ${canonical} />`;
      expect(chipState(view.state)?.markup).toBe(tag);
      expect(chipState(view.state)?.text).toContain(`“${canonical}”`);
      press(view, 'Enter');
      expect(view.state.doc.toString()).toBe(`Grants ${tag}`);
      expect(view.state.selection.main.head).toBe(view.state.doc.length);
      act(() => {
        undo(view);
      });
      expect(view.state.doc.toString()).toBe(`Grants ${name}`);
      expect(chipState(view.state)).toBeNull();
      act(() => void redo(view));
      expect(view.state.doc.toString()).toBe(`Grants ${tag}`);
    },
  );

  it('does not offer inside longer words, across newlines, or for non-English subclass names', () => {
    catalogue();
    const view = mount('');
    type(view, 'arcing xFrost Armor');
    expect(chipState(view.state)).toBeNull();
    type(view, '\nFrost\nArmor');
    expect(chipState(view.state)).toBeNull();
    const translated = mount('', { lang: 'de' });
    type(translated, 'Frost Armor');
    expect(chipState(translated.state)).toBeNull();
    type(translated, ' Arc');
    press(translated, 'Enter');
    expect(translated.state.doc.toString()).toBe('Frost Armor <arc/>Arc');
  });

  it('uses the same whole-name rule on request, and permits symbols when the element is unknown', () => {
    catalogue();
    const view = mount('frost armor');
    act(() => openSuggest(view));
    let snapshot = suggestState(view.state)!;
    expect(snapshot.context.query).toBe('frost armor');
    const index = snapshot.items.findIndex((item) => item.id === 'icon:stasis');
    expect(snapshot.items[index]!.label).toBe('<stasis Frost Armor />');
    act(() => {
      acceptSuggestion(view, index);
    });
    expect(view.state.doc.toString()).toBe('<stasis Frost Armor />');
    act(() => void undo(view));
    expect(view.state.doc.toString()).toBe('frost armor');
    const unknown = mount('Transcendence');
    act(() => openSuggest(unknown));
    snapshot = suggestState(unknown.state)!;
    expect(snapshot.items.filter((item) => item.id.startsWith('icon:'))).toHaveLength(
      markupIcons.length,
    );
    act(() => {
      acceptSuggestion(
        unknown,
        snapshot.items.findIndex((item) => item.id === 'icon:arc'),
      );
    });
    expect(unknown.state.doc.toString()).toBe('<arc/>Transcendence');
  });

  it('does not offer a canonical replacement on request inside a longer word', () => {
    catalogue();
    const view = mount('ember of torchesly');
    act(() => view.dispatch({ selection: { anchor: 'ember of torches'.length } }));
    act(() => openSuggest(view));
    expect(suggestState(view.state)?.items.some((item) => item.nameTag)).toBeFalsy();
  });

  it('keeps the inflection of a generated keyword form on request, cased like the catalogue', () => {
    catalogue();
    const view = mount('You are blinded');
    act(() => openSuggest(view));
    const snapshot = suggestState(view.state)!;
    const index = snapshot.items.findIndex((item) => item.id === 'icon:arc');
    expect(snapshot.items[index]!.label).toBe('<arc Blinded />');
    act(() => {
      acceptSuggestion(view, index);
    });
    expect(view.state.doc.toString()).toBe('You are <arc Blinded />');
  });

  it('keeps a refused name chip on screen with its reason, and the next Enter dismisses it', () => {
    catalogue();
    const doc = 'Gain ${2+\n';
    const view = mount(doc);
    type(view, 'ember of torches');
    expect(chipState(view.state)?.markup).toBe('<solar Ember of Torches />');
    press(view, 'Enter');
    expect(view.state.doc.toString()).toBe(`${doc}ember of torches`);
    expect(chipState(view.state)?.text).toMatch(/unclosed maths block or comment/);
    expect(chipNode()?.textContent).toMatch(/unclosed maths block or comment/);
    expect(chipNode()?.querySelector('button')?.getAttribute('aria-label')).toMatch(/^Dismiss: /);
    press(view, 'Enter');
    expect(chipState(view.state)).toBeNull();
  });

  it('treats a supplementary-plane letter after the name as part of the word', () => {
    catalogue();
    const view = mount('\u{10400}');
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    type(view, 'ember of torches');
    expect(chipState(view.state)).toBeNull();
    act(() => openSuggest(view));
    expect(suggestState(view.state)?.items.some((item) => item.nameTag)).toBeFalsy();
  });

  it('rebuilds the name index when the catalogue changes', () => {
    catalogue();
    const view = mount('');
    type(view, 'Frost Armor');
    expect(chipState(view.state)).not.toBeNull();
    useDataStore.setState({ data: null });
    type(view, ' Frost Armor');
    expect(chipState(view.state)).toBeNull();
  });

  it('leaves elementless keywords and abilities shared across elements to Ctrl+Space', () => {
    catalogue();
    const view = mount('');
    type(view, 'Transcendence');
    expect(chipState(view.state)).toBeNull();
    type(view, ' Healing Rift');
    expect(chipState(view.state)).toBeNull();
  });

  it('accepts a later chip with its button, and clears it on blur', () => {
    catalogue();
    const view = mount('');
    type(view, 'arc');
    act(() => {
      chipNode()!.querySelector<HTMLButtonElement>('button')!.click();
    });
    type(view, ' Frost Armor');
    act(() => {
      chipNode()!.querySelector<HTMLButtonElement>('button')!.click();
    });
    expect(view.state.doc.toString()).toBe('<arc/> <stasis Frost Armor />');
    type(view, ' solar');
    act(() => {
      view.contentDOM.dispatchEvent(new FocusEvent('blur'));
    });
    expect(chipState(view.state)).toBeNull();
    act(() => view.focus());
    expect(chipState(view.state)).toBeNull();
  });
});
});

describe("keyboardBar", () => {
// A category with base/enhanced markup: the enhanced arrow leads the row (markupScope.ts).
const globals: MarkupGlobals & { allowBaseEnhanced: boolean } = {
  variables: 'var damage = 25',
  titles: '',
  allowBaseEnhanced: true,
};


/** Glacial Guard's saved English text (live data). */
const glacialGuard = [
  'Requires a <stasis/>Stasis Super Ability to be equipped. Overwrites Barricade Cooldown to a unique, faster, 70 second Base Cooldown class ability (~30 seconds at 100 Class Stat).',
  '',
  'Scoring 2 <stasis/>Stasis Kills within 3 seconds of each grants a Stack of <stasis/>Frost Armor.',
  '',
  'Restores 10 HP for each Stack of <stasis/>Frost Armor you gain from any source.',
  '',
  "Replaces Barricade with Glacial Guard which has a cooldown matching Towering Barricade's. Does not work with <arc/>Thruster.",
  '',
  'On Glacial Guard Cast:',
  '• Grants you maximum <stasis/>Frost Armor Stacks (restoring HP for each Stack gained)',
  '• Applies <pve 100 /> <pvp [40] /> <stasis/>Slow to enemies within ? meters',
].join('\n');


const ids = (items: readonly (MarkupEntry | typeof rowSeparator)[]) =>
  items.map((item) => (item === rowSeparator ? '|' : item.id));


describe('leadEntries', () => {
  const row = rowEntries(markupEntries(globals));

  it("leads with the entries Glacial Guard's English text uses, by first use", () => {
    const led = ids(leadEntries(row, glacialGuard));
    // The seven element icons lead together from the first one used (Stasis), in the row's order.
    const elements = ids(row).filter((id) =>
      ['kinetic', 'arc', 'solar', 'void', 'stasis', 'strand', 'prismatic'].some(
        (name) => id === `icon:${name}`,
      ),
    );
    expect(elements).toHaveLength(7);
    expect(led.slice(0, 11)).toEqual([...elements, 'pair', 'pve', 'pvp', '|']);
    // The rest keeps the row's order, without doubled or trailing separators, and loses nothing.
    expect(led.filter((id) => id !== '|').sort()).toEqual(
      ids(row)
        .filter((id) => id !== '|')
        .sort(),
    );
    expect(led.join(',')).not.toMatch(/\|,\|/);
    expect(led.at(-1)).not.toBe('|');
  });

  it('counts an element used only in its tagged form', () => {
    const led = ids(leadEntries(row, 'Gain <pve 10 /> then <strand Tangle /> now.'));
    expect(led.indexOf('pve')).toBe(0);
    expect(led.slice(1, 7).every((id) => id.startsWith('icon:'))).toBe(true);
    expect(led.slice(1, 7)).toContain('icon:strand');
  });

  it('keeps the row order without a source (English) or when the source uses nothing', () => {
    expect(leadEntries(row, undefined)).toBe(row);
    expect(leadEntries(row, '')).toBe(row);
    expect(leadEntries(row, 'Plain words only.')).toBe(row);
  });
});


describe('paragraphAt', () => {
  const state = EditorState.create({ doc: 'one\ntwo\n\nthree\nfour\nfive\n\nsix' });
  it('spans the lines between blank lines around the caret', () => {
    expect(paragraphAt(state, state.doc.line(5).from + 1)).toEqual({
      from: state.doc.line(4).from,
      to: state.doc.line(6).to,
    });
    expect(paragraphAt(state, 0)).toEqual({ from: 0, to: state.doc.line(2).to });
    // A blank line is a paragraph of its own.
    const blank = state.doc.line(3);
    expect(paragraphAt(state, blank.from)).toEqual({ from: blank.from, to: blank.to });
  });
});


let host: HTMLDivElement;

let root: Root;

let phone = true;

let frames: FrameRequestCallback[] = [];

const flushFrames = () =>
  act(() => {
    const now = frames;
    frames = [];
    for (const frame of now) frame(0);
  });


class FakeViewport extends EventTarget {
  height = 772;
  width = 390;
  offsetTop = 0;
}

let viewport: FakeViewport;


beforeEach(() => {
  seedMigratedSnippets();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: phone && /max-width: 700px|pointer: coarse/.test(query),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  viewport = new FakeViewport();
  vi.stubGlobal('visualViewport', viewport);
  vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue({
    left: 40,
    right: 41,
    top: 100,
    bottom: 116,
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    right: 390,
    top: 0,
    bottom: 600,
    width: 390,
    height: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  phone = true;
  frames = [];
  document.documentElement.style.removeProperty('--kb-inset');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


function mount(props: Partial<Parameters<typeof ClarityEditor>[0]> = {}) {
  act(() =>
    root.render(
      <ClarityEditor
        value={'• first <pve 10 />\nsecond'}
        lang="en"
        globals={globals}
        markupRow
        onChange={() => {}}
        {...props}
      />,
    ),
  );
  return EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
}

const bar = () => host.querySelector<HTMLElement>('[data-markup-row]');

/** The status bar's own buttons: everything outside the markup row. */
const statusButton = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => !button.closest('[data-markup-row]') && button.textContent?.trim() === label,
  );


describe('the docked keyboard bar', () => {
  it('docks on a phone with Suggest beside All; Raw moves to the status bar', () => {
    mount();
    expect(bar()?.hasAttribute('data-docked')).toBe(true);
    expect(host.querySelector('[data-editor-root]')?.hasAttribute('data-docked')).toBe(true);
    expect(bar()?.querySelector('[data-suggest-button]')).not.toBeNull();
    expect(bar()?.querySelector('[data-raw-toggle]')).toBeNull();
    expect(statusButton('Suggest')).toBeUndefined();
    expect(statusButton('Raw')).toBeDefined();
  });

  it('is the plain top row on a wider screen (Raw in the row, Suggest in the status bar)', () => {
    phone = false;
    mount();
    expect(bar()?.hasAttribute('data-docked')).toBe(false);
    expect(bar()?.querySelector('[data-suggest-button]')).toBeNull();
    expect(bar()?.querySelector('[data-raw-toggle]')).not.toBeNull();
    expect(statusButton('Suggest')).toBeDefined();
  });

  it('shows no bar while read-only or closed; closed, Raw and Suggest return to the status bar', () => {
    mount({ readOnly: true });
    expect(bar()).toBeNull();
    expect(statusButton('Suggest')).toBeUndefined();
    mount({ markupRow: false });
    expect(bar()).toBeNull();
    expect(host.querySelector('[data-editor-root]')?.hasAttribute('data-docked')).toBe(false);
    expect(statusButton('Suggest')).toBeDefined();
    expect(statusButton('Raw')).toBeDefined();
  });

  it('opens All flush above the docked bar, by its trigger', () => {
    mount();
    const all = bar()!.querySelector<HTMLButtonElement>('button[aria-haspopup]')!;
    const bottom = window.innerHeight;
    all.getBoundingClientRect = () =>
      ({ top: bottom - 44, bottom, left: 300, right: 360, width: 60, height: 44 }) as DOMRect;
    act(() => all.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const sheet = document.body.querySelector<HTMLElement>(
      '[role=dialog][aria-label="All markup"]',
    );
    expect(sheet).not.toBeNull();
    // Held by its bottom edge on the trigger's top (gap 0), never hanging below the screen.
    expect(sheet!.style.top).toBe('auto');
    expect(sheet!.style.bottom).toBe('44px');
    act(() => all.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  });

  it('hands the caret back to the text on Escape in the docked All sheet', () => {
    const view = mount();
    const all = bar()!.querySelector<HTMLButtonElement>('button[aria-haspopup]')!;
    act(() => all.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    const filter = document.body.querySelector<HTMLInputElement>('[aria-label="Filter markup"]')!;
    act(() => {
      filter.focus();
      filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[role=dialog][aria-label="All markup"]')).toBeNull();
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it('reads no status-bar layout for the caret margin on the last line (cached by the dock)', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(44);
    const rects = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    // The status bar reaches 30px below the end of the text (measured once, when the bar docks).
    rects.mockImplementation(function (this: HTMLElement) {
      const bottom = this.hasAttribute('data-editor-status') ? 630 : 600;
      return {
        left: 0,
        right: 390,
        top: 0,
        bottom,
        width: 390,
        height: bottom,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });
    // A browser's ResizeObserver reports after layout, once the text has mounted too.
    const observed: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: ResizeObserverCallback) {
          observed.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const view = mount();
    act(() => observed.forEach((callback) => callback([], {} as ResizeObserver)));
    const status = host.querySelector<HTMLElement>('[data-editor-status]')!;
    expect(status).not.toBeNull();
    const margins = () =>
      view.state.facet(EditorView.scrollMargins).map((margin) => margin(view)?.bottom ?? 0);
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    rects.mockClear();
    expect(Math.max(...margins())).toBe(44 + 8);
    // What CodeMirror asks on every keystroke at the end: the cached reach, no layout read.
    act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
    // 30px past the text box, plus the text's own bottom padding.
    const padding = parseFloat(getComputedStyle(view.contentDOM).paddingBottom) || 0;
    expect(Math.max(...margins())).toBe(44 + 30 + padding);
    expect(rects.mock.contexts).not.toContain(status);
  });

  // AC6 (owner 2026-11-10, Android): stepping to another entry scrolled the page down, cutting the
  // editor's tools and first lines off under the sticky header.
  function stepEntry() {
    // The page was scrolled 300px past the editor's top on the previous entry.
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
      this: HTMLElement,
    ) {
      const top = this.hasAttribute('data-editor-root') ? -300 : 0;
      return {
        left: 0,
        right: 390,
        top,
        bottom: top + 600,
        width: 390,
        height: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      };
    });
    const follow = vi.fn();
    const view = mount({ tooltipHash: 1, value: 'first entry\nsecond line' });
    const release = followKeyboard(view.dom, follow);
    const scrolls = vi.spyOn(EditorView, 'scrollIntoView');
    mount({ tooltipHash: 2, value: 'another entry\nits second line' });
    release();
    const margins = () =>
      Math.max(
        ...view.state.facet(EditorView.scrollMargins).map((margin) => margin(view)?.top ?? 0),
      );
    return { view, scrolls, follow, margins };
  }

  it('shows another entry from its top on a phone, with its tools under the sticky header', () => {
    const { view, scrolls, follow, margins } = stepEntry();
    expect(view.state.doc.toString()).toBe('another entry\nits second line');
    // Not "start", which put the first line at the very top of the screen, under the header.
    expect(scrolls.mock.calls).toEqual([[0, { y: 'nearest' }]]);
    // That one scroll keeps the editor's top (its tools) in view: the page comes back to it.
    const offset = view.documentTop + 300;
    expect(margins()).toBe(offset);
    // Later caret scrolls are ordinary again.
    expect(margins()).toBeLessThan(offset);
    // The keyboard follow answers the visible area changing, never an entry change.
    expect(follow).not.toHaveBeenCalled();
  });

  it('keeps the scroll to the first line on an entry change on a wider screen', () => {
    phone = false;
    const { scrolls } = stepEntry();
    expect(scrolls.mock.calls).toEqual([[0, { y: 'start' }]]);
  });

  it.each([true, false])(
    'keeps the entry top visible when a stepping burst lands (phone=%s)',
    (isPhone) => {
      phone = isPhone;
      const view = mount({ tooltipHash: 1, value: 'entry text' });
      mount({ tooltipHash: 2, value: 'next text', stepping: true });
      act(() => view.dispatch({ selection: { anchor: 5 } }));
      const scrolls = vi.spyOn(EditorView, 'scrollIntoView');
      mount({ tooltipHash: 2, value: 'next text', stepping: false });
      expect(scrolls.mock.calls).toEqual([[0, { y: isPhone ? 'nearest' : 'start' }]]);
      expect(view.state.selection.main.head).toBe(0);
    },
  );

  it('shows the bar on an empty text', () => {
    mount({ value: '' });
    expect(bar()?.hasAttribute('data-docked')).toBe(true);
  });

  it('leads with the English text only while translating, and only docked', () => {
    mount({ lang: 'de', sourceText: glacialGuard });
    const first = () => bar()!.querySelector<HTMLElement>('[data-row-button]')!.dataset.entry;
    // The seven element icons lead together (Stasis is the first used).
    expect(first()).toBe('icon:kinetic');
    mount({ lang: 'en', sourceText: glacialGuard });
    expect(first()).toBe('enhanced-arrow');
    phone = false;
    act(() => root.unmount());
    root = createRoot(host);
    mount({ lang: 'de', sourceText: glacialGuard });
    expect(first()).toBe('enhanced-arrow');
  });

  it('keeps focus in the text on a bar tap and inserts at the selection', () => {
    const view = mount({ value: 'abc' });
    act(() => {
      view.focus();
      view.dispatch({ selection: { anchor: 3 } });
    });
    const button = bar()!.querySelector<HTMLButtonElement>('[data-entry="enhanced-arrow"]')!;
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => button.dispatchEvent(press));
    expect(press.defaultPrevented).toBe(true);
    act(() => button.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(view.state.doc.toString()).toBe('abc<enhanced/>');
    expect(document.activeElement).toBe(view.contentDOM);
    const suggest = bar()!.querySelector<HTMLButtonElement>('[data-suggest-button]')!;
    const suggestPress = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => suggest.dispatchEvent(suggestPress));
    expect(suggestPress.defaultPrevented).toBe(true);
  });
});


describe('useKeyboardInset', () => {
  it('writes --kb-inset once per frame, without rendering again', () => {
    let renders = 0;
    function Probe() {
      renders++;
      useKeyboardInset(true);
      return null;
    }
    vi.stubGlobal('innerHeight', 772);
    act(() => root.render(<Probe />));
    flushFrames();
    const style = document.documentElement.style;
    expect(style.getPropertyValue('--kb-inset')).toBe('0px');
    const before = renders;
    // iOS: the keyboard shrinks the visual viewport only.
    viewport.height = 472;
    act(() => {
      viewport.dispatchEvent(new Event('resize'));
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(frames).toHaveLength(1);
    flushFrames();
    expect(style.getPropertyValue('--kb-inset')).toBe('300px');
    expect(style.getPropertyValue('--kb-room')).toBe('300px');
    // Panning the visual viewport moves the bar with it; the room below the text stays.
    viewport.offsetTop = 100;
    act(() => viewport.dispatchEvent(new Event('scroll')));
    flushFrames();
    expect(style.getPropertyValue('--kb-inset')).toBe('200px');
    expect(style.getPropertyValue('--kb-room')).toBe('300px');
    expect(renders).toBe(before);
    act(() => root.render(null));
    expect(style.getPropertyValue('--kb-inset')).toBe('');
  });
});


describe('keyboard follow', () => {
  it('runs the focused element’s follower once when the visible area shrinks, never on growth', () => {
    function Shell() {
      useKeyboardFollow(true);
      return null;
    }
    act(() => root.render(<Shell />));
    const field = document.createElement('div');
    field.tabIndex = 0;
    document.body.append(field);
    field.focus();
    const follow = vi.fn();
    const stop = followKeyboard(field, follow);
    viewport.height = 400;
    act(() => {
      viewport.dispatchEvent(new Event('resize'));
      viewport.dispatchEvent(new Event('resize'));
    });
    flushFrames();
    expect(follow).toHaveBeenCalledTimes(1);
    viewport.height = 772;
    act(() => viewport.dispatchEvent(new Event('resize')));
    flushFrames();
    expect(follow).toHaveBeenCalledTimes(1);
    stop();
    field.remove();
  });

  it('keeps a paragraph that fits whole in view, else the caret with context', () => {
    const view = new EditorView({
      parent: host,
      state: EditorState.create({ doc: 'a\nb\nc\n\nd', selection: { anchor: 2 } }),
    });
    const dispatch = vi.spyOn(view, 'dispatch');
    vi.spyOn(view, 'lineBlockAt').mockImplementation(
      (pos) =>
        ({
          top: view.state.doc.lineAt(pos).number * 20 - 20,
          bottom: view.state.doc.lineAt(pos).number * 20,
        }) as never,
    );
    keepParagraphInView(view, { top: 0, bottom: 400 });
    const fits = dispatch.mock.calls[0]![0] as {
      effects: { value: { range: { from: number; to: number } } };
    };
    expect(fits.effects.value.range).toMatchObject({ from: 0, to: 5 });
    keepParagraphInView(view, { top: 0, bottom: 40 });
    const tall = dispatch.mock.calls[1]![0] as {
      effects: { value: { range: { from: number; to: number }; yMargin: number } };
    };
    expect(tall.effects.value.range).toMatchObject({ from: 2, to: 2 });
    expect(tall.effects.value.yMargin).toBeGreaterThan(0);
    view.destroy();
  });
});
});

describe("markupRow", () => {
const globals: MarkupGlobals & { allowBaseEnhanced: boolean } = {
  allowBaseEnhanced: true,
  variables: 'var e = 🡅\nvar damage = 25',
  titles: 'title G_refill (\nRefills the magazine.\n)',
};


const NL = String.fromCharCode(10);

let host: HTMLDivElement;

let root: Root;


beforeEach(() => {
  seedMigratedSnippets();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom has no layout: the caret is "at" a fixed spot inside a window-sized editor.
  vi.spyOn(EditorView.prototype, 'coordsAtPos').mockReturnValue({
    left: 40,
    right: 41,
    top: 100,
    bottom: 116,
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    right: 800,
    top: 0,
    bottom: 600,
    width: 800,
    height: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.querySelectorAll('[role=dialog]').forEach((node) => node.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


function mount(doc: string, open = true) {
  act(() =>
    root.render(
      <ClarityEditor
        value={doc}
        lang="en"
        globals={globals}
        markupRow={open}
        onChange={() => {}}
      />,
    ),
  );
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
  act(() => view.dispatch({ selection: { anchor: view.state.doc.length } }));
  return view;
}

const row = () => host.querySelector<HTMLElement>('[data-markup-row]');

const rowButtons = () => [...host.querySelectorAll<HTMLButtonElement>('[data-row-button]')];

const entryButton = (id: string) => host.querySelector<HTMLButtonElement>(`[data-entry="${id}"]`)!;

const click = (node: HTMLElement) =>
  act(() => node.dispatchEvent(new MouseEvent('click', { bubbles: true })));


it('keeps caret and undo in authoring form and callbacks preserve native markup', () => {
  const changed = vi.fn();
  const render = (value: string) =>
    act(() =>
      root.render(<ClarityEditor value={value} lang="en" globals={globals} onChange={changed} />),
    );
  const stored = 'Gives {{10}{20}} damage.';
  render(stored);
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
  expect(view.state.doc.toString()).toBe('Gives {{10}{20}} damage.');
  const caret = view.state.doc.length;
  act(() =>
    view.dispatch({ changes: { from: caret, insert: '!' }, selection: { anchor: caret + 1 } }),
  );
  const emitted = changed.mock.calls.at(-1)![0] as string;
  expect(emitted).toBe('Gives {{10}{20}} damage.!');
  render(emitted);
  expect(view.state.selection.main.head).toBe(caret + 1);
  act(() => {
    undo(view);
  });
  expect(view.state.doc.toString()).toBe('Gives {{10}{20}} damage.');
  expect(changed.mock.calls.at(-1)![0]).toBe(stored);
  const incomplete = 'Gives {{10}{';
  render(incomplete);
  expect(view.state.doc.toString()).toBe(incomplete);
  act(() => view.dispatch({ changes: { from: incomplete.length, insert: '2' } }));
  expect(changed.mock.calls.at(-1)![0]).toBe(incomplete + '2');
});


it('keeps the row, disabled, while the text is paused read-only (the text never moves)', () => {
  const render = (props: { readOnly?: boolean; paused?: boolean }) =>
    act(() =>
      root.render(
        <ClarityEditor
          value="x"
          lang="en"
          globals={globals}
          markupRow
          onChange={() => {}}
          {...props}
        />,
      ),
    );
  render({});
  expect(row()?.hasAttribute('inert')).toBe(false);
  expect(row()?.hasAttribute('data-disabled')).toBe(false);
  // Another tab's write pauses editing: the row stays where it was, inert and dimmed.
  render({ readOnly: true, paused: true });
  expect(row()).not.toBeNull();
  expect(row()?.hasAttribute('inert')).toBe(true);
  expect(row()?.getAttribute('aria-disabled')).toBe('true');
  // Answering the notice gives the row back.
  render({});
  expect(row()?.hasAttribute('inert')).toBe(false);
  // A text that is read-only for good (archive, no access) has no markup row.
  render({ readOnly: true });
  expect(row()).toBeNull();
});


it('inserts with the newest imports, and lists a changed definition, while the row stays open', () => {
  const doc = 'import main from 42\nplain\n*/';
  const render = (next: MarkupGlobals) =>
    act(() =>
      root.render(
        <ClarityEditor value={doc} lang="en" globals={next} markupRow onChange={() => {}} />,
      ),
    );
  render({ ...globals, imports: { 42: '/*' } });
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
  act(() => view.dispatch({ selection: { anchor: doc.indexOf('\n*/') } }));
  // The imported text opens a comment that ends below, so nothing may be inserted between.
  click(entryButton('icon:arc'));
  expect(view.state.doc.toString()).toBe(doc);
  // Another draft's text changes: the same definitions, so the row does not render for it.
  render({ ...globals, imports: { 42: 'Imported text' } });
  click(entryButton('icon:arc'));
  expect(view.state.doc.toString()).toBe('import main from 42\nplain<arc/>\n*/');
  click(host.querySelector<HTMLButtonElement>('[title^="Every markup option"]')!);
  const listed = (name: string) =>
    [...document.querySelectorAll('[data-all-button]')].some(
      (button) => button.getAttribute('aria-label') === name,
    );
  expect([listed('#damage'), listed('#fresh')]).toEqual([true, false]);
  render({ ...globals, variables: 'var fresh = 1', imports: { 42: 'Imported text' } });
  expect([listed('#damage'), listed('#fresh')]).toEqual([false, true]);
});


describe('the retired markup options', () => {
  const retired = [
    'inline:center',
    'inline:background',
    'inline:blue',
    'inline:green',
    'inline:purple',
    'line:center',
    'line:background',
    'line:breakSpaces',
    'stack-list',
    'decl-catalyst',
    'decl-exotic-perk',
  ];

  it('are gone from the catalogue, the row and the All popover (the parser still reads them)', () => {
    const ids = markupEntries(globals).map((entry) => entry.id);
    for (const id of retired) expect(ids, id).not.toContain(id);
    expect(ids).toEqual(expect.arrayContaining(['inline:bold', 'inline:exotic', 'line:bold']));
    for (const id of retired) expect(rowOrder, id).not.toContain(id);
    mount('x');
    for (const id of retired) expect(host.querySelector(`[data-entry="${id}"]`), id).toBeNull();
  });

  it('keep parsing: existing content with them still renders', () => {
    const parsed = parseMarkup('<center/>Hello <blue world />' + NL + '<breakSpaces/>x  ', globals);
    expect(parsed.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });
});


describe('the markup row catalogue', () => {
  it('uses the owner order, Exotic label, and symbol-only arrow', () => {
    const entries = markupEntries(globals);
    expect(
      rowEntries(entries)
        .filter((item) => item !== rowSeparator)
        .map((item) => item.id),
    ).toEqual([
      'enhanced-arrow',
      'icon:arrow',
      'base-enhanced-pair',
      'pair',
      ...['kinetic', 'arc', 'solar', 'void', 'stasis', 'strand', 'prismatic'].map(
        (name) => `icon:${name}`,
      ),
      'link',
      'title',
      'inline:bold',
      'inline:exotic',
      'pve',
      'pvp',
      ...[
        'primary',
        'special',
        'heavy',
        'barrier',
        'overload',
        'unstoppable',
        'warlock',
        'hunter',
        'titan',
      ].map((name) => `icon:${name}`),
    ]);
    expect(entries.some((entry) => entry.id === 'bullet')).toBe(false);
    expect(entries.find((entry) => entry.id === 'inline:exotic')?.label).toBe('Exotic');
    expect(entries.find((entry) => entry.id === 'enhanced-arrow')?.glyph).toEqual({
      kind: 'arrow',
      text: '',
    });
    expect(markupIcons).toHaveLength(17);
    expect(rowOrder.filter((id) => id.startsWith('icon:'))).toHaveLength(17);
  });

  it('offers standalone PvE and PvP tags and the pair preset, with no tables', () => {
    const entries = markupEntries(globals);
    const markup = (id: string) => entries.find((entry) => entry.id === id)?.markup;
    expect(markup('pair')).toBe('<pve ? /> <pvp [?] />');
    expect(markup('pve')).toBe('<pve value />');
    expect(markup('pvp')).toBe('<pvp [value] />');
    for (const entry of entries) {
      expect(`${entry.id} ${entry.label} ${entry.markup} ${entry.group}`.toLowerCase()).not.toMatch(
        /table/,
      );
    }
  });

  it('reuses the suggestion catalogue: every symbol, format tag and value snippet is in the list', () => {
    const entries = markupEntries(globals);
    const ids = new Set(entries.map((entry) => entry.id));
    for (const symbol of markupSymbols) {
      expect(ids.has(symbol.id.startsWith('style:') ? `line:${symbol.name}` : symbol.id)).toBe(
        true,
      );
    }
    for (const id of ['pair', 'pve', 'pvp', 'enhanced-block', 'enhanced-formula', 'icon-word'])
      expect(ids.has(id)).toBe(true);
    // Every tag the menu lists as Tags is reachable (pve/pvp as their own entries).
    for (const tag of markupTags) {
      const name = tag.id.replace('tag:', '');
      expect(ids.has(name) || ids.has(`inline:${name}`) || ids.has(name)).toBe(true);
    }
    expect(markupSnippetExamples.some((snippet) => snippet.id === 'enhanced-block')).toBe(true);
  });
});


describe('the markup row', () => {
  it('is hidden when closed and 30px tall (one line) when open', () => {
    mount('Gains ', false);
    expect(row()).toBeNull();
    mount('Gains ', true);
    expect(row()).not.toBeNull();
    expect(rowButtons()).toHaveLength(
      rowEntries(markupEntries(globals)).filter((item) => item !== rowSeparator).length,
    );
    // One line: no wrapping flex container.
    expect(row()!.querySelector('[role=toolbar]')).not.toBeNull();
  });

  it('inserts at the caret, keeps the text focus and puts the caret after the markup', () => {
    const view = mount('Deals ');
    click(entryButton('icon:kinetic'));
    expect(view.state.doc.toString()).toBe('Deals <kinetic/>');
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  });

  it('wraps the selection and leaves the selected value to type over', () => {
    const view = mount('Deals 90 damage');
    act(() => view.dispatch({ selection: { anchor: 6, head: 8 } }));
    click(entryButton('pve'));
    expect(view.state.doc.toString()).toBe('Deals <pve 90 /> damage');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(
      '90',
    );
  });

  it('writes the pair preset and the separate PvE and PvP tags', () => {
    const view = mount('x ');
    click(entryButton('pair'));
    expect(view.state.doc.toString()).toBe('x <pve ? /> <pvp [?] />');
    const second = mount('y ');
    click(entryButton('pvp'));
    expect(second.state.doc.toString()).toBe('y <pvp [value] />');
  });

  it('Base and enhanced on a selection keeps it as the base and goes on to the enhanced text', () => {
    const view = mount('Deals 15 damage');
    act(() => view.dispatch({ selection: { anchor: 6, head: 8 } }));
    click(entryButton('base-enhanced-pair'));
    const { from, to } = view.state.selection.main;
    expect(view.state.sliceDoc(from, to)).toBe('enhanced');
    act(() => view.dispatch(view.state.replaceSelection('17')));
    expect(view.state.doc.toString()).toBe('Deals {{15}{17}} damage');
    // Without a selection it starts on the base, as before.
    const second = mount('Deals ');
    click(entryButton('base-enhanced-pair'));
    const main = second.state.selection.main;
    expect(second.state.sliceDoc(main.from, main.to)).toBe('base');
  });

  it('keeps the places of the team buttons until the team list has loaded', () => {
    act(() => useSnippetCatalogue.setState({ byLang: {}, account: 'x' }));
    const view = mount('x ');
    const ids = () => rowButtons().map((button) => button.dataset.entry);
    const first = ids();
    expect(first).toEqual(expect.arrayContaining(['pair', 'pve', 'pvp']));
    expect(entryButton('pve').getAttribute('aria-disabled')).toBe('true');
    click(entryButton('pve'));
    expect(view.state.doc.toString()).toBe('x ');
    expect(host.querySelector('[data-row-note]')).toBeNull();
    act(() => seedMigratedSnippets());
    expect(ids()).toEqual(first);
    expect(entryButton('pve').hasAttribute('aria-disabled')).toBe(false);
  });

  it('the enhanced arrow symbol goes in at the caret and never replaces the selection', () => {
    const view = mount('Amount 5');
    act(() => view.dispatch({ selection: { anchor: 7, head: 8 } }));
    click(entryButton('enhanced-arrow'));
    expect(view.state.doc.toString()).toBe('Amount 5<enhanced/>');
  });

  it('says why when the document refuses an insertion, and changes nothing', () => {
    const view = mount('<bold word />');
    act(() => view.dispatch({ selection: { anchor: 3 } }));
    click(entryButton('icon:solar'));
    expect(view.state.doc.toString()).toBe('<bold word />');
    const note = host.querySelector<HTMLElement>('[data-row-note]')!;
    expect(note.textContent).toMatch(/is in the way/);
    // Read out in the editor's own live region, once.
    expect(view.dom.querySelector('.cm-announced')!.textContent).toBe(note.textContent);
    expect(note.hasAttribute('role')).toBe(false);
    // It stands on the buttons, inside the bar, and a click clears it.
    expect(note.parentElement!.contains(host.querySelector('[role=toolbar]'))).toBe(true);
    click(note);
    expect(host.querySelector('[data-row-note]')).toBeNull();
  });

  it('never writes a tag between the braces of a base and enhanced pair', () => {
    const doc = 'Deals {{15}{17}} damage';
    const view = mount(doc);
    const at = (id: string, from: number, to = from) => {
      act(() =>
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: doc },
          selection: { anchor: from, head: to },
        }),
      );
      click(entryButton(id));
      return view.state.doc.toString();
    };
    for (const id of ['inline:bold', 'inline:exotic', 'pve', 'pvp', 'icon:solar', 'icon:primary'])
      for (const caret of [7, 11, 15]) {
        expect(at(id, caret), `${id} at ${caret}`).toBe(doc);
        expect(host.querySelector('[data-row-note]')!.textContent).toMatch(/is in the way|cannot go into/);
      }
    for (const [from, to] of [
      [6, 10],
      [8, 12],
      [12, 16],
      [10, 12],
    ] as const)
      expect(at('inline:bold', from, to)).toBe(doc);
    // In one half, and around the whole pair.
    expect(at('inline:bold', 8, 10)).toBe('Deals {{<bold 15 />}{17}} damage');
    expect(at('inline:bold', 12, 14)).toBe('Deals {{15}{<bold 17 />}} damage');
    expect(at('inline:bold', 6, 16)).toBe('Deals <bold {{15}{17}} /> damage');
    for (const id of ['inline:bold', 'pve', 'pvp'])
      for (const [from, to] of [
        [6, 16],
        [0, doc.length],
      ] as const) {
        const text = at(id, from, to);
        expect(text, `${id} around ${from}-${to}`).toMatch(/<\w+ .*\{\{15\}\{17\}\}.* \/>/);
        expect(text.split('{{')).toHaveLength(2);
      }
    expect(at('icon:primary', 6)).toBe('Deals <primary/>{{15}{17}} damage');
    // A pair never goes into, or around, another pair; beside it is fine.
    for (const [from, to] of [
      [8, 10],
      [9, 9],
      [12, 14],
      [6, 16],
    ] as const) {
      expect(at('base-enhanced-pair', from, to), `pair at ${from}-${to}`).toBe(doc);
        expect(host.querySelector('[data-row-note]')!.textContent).toMatch(
          /is in the way|cannot go into/,
        );
    }
    expect(at('base-enhanced-pair', 6)).toBe('Deals {{base}{enhanced}}{{15}{17}} damage');
  });

  it.each([
    ['inline:bold', 'bold', 'Scorch'],
    ['inline:exotic', 'exotic', 'Scorch'],
    ['pve', 'pve', 'Scorch'],
    ['pvp', 'pvp', '[Scorch]'],
    ['icon:solar', 'solar', 'Scorch', '<solar/>'],
    ['icon:prismatic', 'prismatic', 'Scorch', '<prismatic/>'],
  ])('a press on %s inside its tag removes the tag; one undo brings it back', (id, name, words, icon = '') => {
    const tagged = `Gain <${name} ${words} /> now`;
    const view = mount(tagged);
    const open = `Gain <${name} `.length;
    const close = open + words.length;
    const selections = [
      [open, close],
      [open + 2, open + 4],
      [open + 1, open + 1],
      [5, tagged.length - ' now'.length],
    ];
    for (const [anchor, head] of selections) {
      act(() => view.dispatch({ selection: { anchor, head } }));
      expect(entryButton(id).getAttribute('aria-pressed')).toBe('true');
      expect(rowButtons().filter((button) => button.hasAttribute('aria-pressed'))).toHaveLength(1);
      click(entryButton(id));
      expect(view.state.doc.toString()).toBe(`Gain ${icon}${words} now`);
      const { from, to } = view.state.selection.main;
      expect(view.state.sliceDoc(from, to)).toBe(words);
      expect(entryButton(id).hasAttribute('aria-pressed')).toBe(false);
      expect(host.querySelector('[data-row-note]')).toBeNull();
      act(() => void undo(view));
      expect(view.state.doc.toString()).toBe(tagged);
      expect(view.state.selection.main).toMatchObject({ anchor, head });
    }
  });

  it.each([
    ['inline:bold', '<bold Scorch />'],
    ['inline:exotic', '<exotic Scorch />'],
    ['pve', '<pve Scorch />'],
    ['pvp', '<pvp [Scorch] />'],
    ['icon:solar', '<solar Scorch />'],
  ])('a second press on %s right after it made a tag takes it back', (id, tag) => {
    const view = mount('Gain Scorch now');
    const pressed = () => entryButton(id).getAttribute('aria-pressed');
    act(() => view.dispatch({ selection: { anchor: 11, head: 5 } }));
    for (let round = 0; round < 2; round++) {
      click(entryButton(id));
      expect(view.state.doc.toString()).toBe(`Gain ${tag} now`);
      expect(pressed()).toBe('true');
      click(entryButton(id));
      expect(view.state.doc.toString()).toBe('Gain Scorch now');
      expect(view.state.selection.main).toMatchObject({ anchor: 11, head: 5 });
      expect(pressed()).toBeNull();
    }
    act(() => void undo(view));
    expect(view.state.doc.toString()).toBe(`Gain ${tag} now`);
    expect(pressed()).toBe(id === 'icon:solar' ? null : 'true');
    act(() => void redo(view));
    expect(view.state.doc.toString()).toBe('Gain Scorch now');
    const { from, to } = view.state.selection.main;
    // Undo left the caret after an element's tag, so Redo leaves a caret there too.
    expect(view.state.sliceDoc(from, to)).toBe(id === 'icon:solar' ? '' : 'Scorch');
    expect(to).toBe(11);
    if (id === 'icon:solar') return;
    click(entryButton(id));
    expect(view.state.doc.toString()).toBe(`Gain ${tag} now`);
  });

  it.each(['[', ']', '[['])('Undo and Redo after PvP twice keep a lone selected %s selected', (words) => {
    const view = mount(`Gain ${words} now`);
    const to = 5 + words.length;
    act(() => view.dispatch({ selection: { anchor: 5, head: to } }));
    click(entryButton('pvp'));
    expect(view.state.doc.toString()).toBe(`Gain <pvp [${words}] /> now`);
    click(entryButton('pvp'));
    act(() => void undo(view));
    act(() => void redo(view));
    expect(view.state.doc.toString()).toBe(`Gain ${words} now`);
    expect(view.state.selection.main).toMatchObject({ from: 5, to });
  });

  it('a press while a phone keyboard composes a word ends the word and inserts', () => {
    const view = mount('Gain ');
    let composing = true;
    vi.spyOn(view, 'compositionStarted', 'get').mockImplementation(() => composing);
    vi.spyOn(view, 'composing', 'get').mockImplementation(() => composing);
    const start = () => {
      composing = true;
      act(() =>
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: 'Gain Scor' },
          selection: { anchor: 9 },
          userEvent: 'input.type.compose',
        }),
      );
    };
    // Without an EditContext the word cannot be ended here, so the text stays as it is.
    start();
    click(entryButton('icon:solar'));
    expect(view.state.doc.toString()).toBe('Gain Scor');
    expect(host.querySelector('[data-row-note]')!.textContent).toMatch(/Finish composing/);
    let context: unknown = {};
    Object.defineProperty(view.contentDOM, 'editContext', {
      configurable: true,
      get: () => context,
      set: (value) => {
        context = value;
        if (!value) composing = false; // Chrome sends compositionend when it is detached.
      },
    });
    for (const [id, text] of [
      ['icon:solar', 'Gain Scor<solar/>'],
      ['inline:bold', 'Gain Scor<bold Text />'],
      ['pve', 'Gain Scor<pve value />'],
    ] as const) {
      start();
      click(entryButton(id));
      expect(view.state.doc.toString()).toBe(text);
      expect(context).not.toBeNull();
      // Pressed again in a new word: the tag goes, and the word stays.
      if (id === 'icon:solar') continue;
      composing = true;
      click(entryButton(id));
      expect(view.state.doc.toString()).toBe('Gain Scor');
    }
  });

  it('takes back a tag that took in the icon before it, and one made without a selection', () => {
    const view = mount('Gain <solar/>Scorch');
    act(() => view.dispatch({ selection: { anchor: 13, head: 19 } }));
    click(entryButton('icon:solar'));
    expect(view.state.doc.toString()).toBe('Gain <solar Scorch />');
    click(entryButton('icon:solar'));
    expect(view.state.doc.toString()).toBe('Gain <solar/>Scorch');
    act(() => view.dispatch({ selection: { anchor: 5 } }));
    for (const id of ['inline:bold', 'pve', 'pvp']) {
      click(entryButton(id));
      expect(view.state.doc.toString()).not.toBe('Gain <solar/>Scorch');
      click(entryButton(id));
      expect(view.state.doc.toString()).toBe('Gain <solar/>Scorch');
      expect(view.state.selection.main).toMatchObject({ anchor: 5, head: 5 });
    }
  });

  it('Enter in the filter of All removes the tag and types nothing', () => {
    const view = mount('Gain <bold Scorch />');
    act(() => view.dispatch({ selection: { anchor: 13 } }));
    click([...host.querySelectorAll<HTMLButtonElement>('button')].find((node) => node.textContent?.trim() === 'All')!);
    const filter = document.body.querySelector<HTMLInputElement>('[data-all-popover] input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'bold text');
      filter.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    act(() => void filter.dispatchEvent(enter));
    expect(enter.defaultPrevented).toBe(true);
    expect(view.state.doc.toString()).toBe('Gain Scorch');
  });

  it('leaves the tags of a press on several lines alone', () => {
    const view = mount('one\ntwo');
    act(() => view.dispatch({ selection: { anchor: 0, head: 7 } }));
    click(entryButton('inline:bold'));
    expect(view.state.doc.toString()).toBe('<bold one />\n<bold two />');
    expect(entryButton('inline:bold').hasAttribute('aria-pressed')).toBe(false);
    click(entryButton('inline:bold'));
    expect(view.state.doc.toString()).toBe('<bold one />\n<bold two />');
  });

  it('after typing on or moving the caret, an element button beside its new tag adds an icon again', () => {
    for (const move of [
      (view: EditorView) => view.dispatch(view.state.replaceSelection('!')),
      (view: EditorView) => {
        const { head } = view.state.selection.main;
        view.dispatch({ selection: { anchor: 0 } });
        view.dispatch({ selection: { anchor: head } });
      },
    ]) {
      const view = mount('Gain Scorch');
      act(() => view.dispatch({ selection: { anchor: 5, head: 11 } }));
      click(entryButton('icon:solar'));
      act(() => move(view));
      expect(entryButton('icon:solar').hasAttribute('aria-pressed')).toBe(false);
      click(entryButton('icon:solar'));
      expect(view.state.doc.toString()).toMatch(/^Gain <solar Scorch \/>!?<solar\/>$/);
      expect(entryButton('icon:solar').hasAttribute('aria-pressed')).toBe(false);
      act(() => root.render(null));
    }
  });

  it('stays as it was for part of a tag, several tags, another tag, and a caret beside the tag', () => {
    const doc = 'Gain <bold Scorch /> and <bold Jolt /> now';
    const view = mount(doc);
    const refused = [
      [2, 14],
      [13, doc.length],
      [5, doc.indexOf(' now')],
      [11, doc.indexOf('Jolt') + 4],
      [7, 14],
    ];
    for (const [anchor, head] of refused) {
      act(() => view.dispatch({ selection: { anchor, head } }));
      expect(entryButton('inline:bold').hasAttribute('aria-pressed')).toBe(false);
      click(entryButton('inline:bold'));
      expect(view.state.doc.toString()).toBe(doc);
        expect(host.querySelector('[data-row-note]')!.textContent).toMatch(
          /is in the way|cannot go into/,
        );
    }
    for (const caret of [5, 20]) {
      act(() => view.dispatch({ selection: { anchor: caret } }));
      expect(entryButton('inline:bold').hasAttribute('aria-pressed')).toBe(false);
    }
    act(() => view.dispatch({ selection: { anchor: 13 } }));
    expect(entryButton('pve').hasAttribute('aria-pressed')).toBe(false);
    click(entryButton('pve'));
    expect(view.state.doc.toString()).toBe(doc);
  });

  it.each([
    ['enhanced (\nGain <bold Scorch /> now\n)', 'enhanced (\nGain Scorch now\n)'],
    ['Gain {{<bold Scorch />}{17}} now', 'Gain {{Scorch}{17}} now'],
    ['Gain {{15}{<bold Scorch />}} now', 'Gain {{15}{Scorch}} now'],
    ['Gain <bold {{Scorch}{17}} /> now', 'Gain {{Scorch}{17}} now'],
    ['<link wiki [https://a.test] /> <bold Scorch />', '<link wiki [https://a.test] /> Scorch'],
  ])('removes the tag in %j', (doc, expected) => {
    const view = mount(doc);
    act(() => view.dispatch({ selection: { anchor: doc.indexOf('Scorch') + 2 } }));
    click(entryButton('inline:bold'));
    expect(view.state.doc.toString()).toBe(expected);
  });

  it.each(['Gain <bold a <pve b /> c />', 'Gain #damage<bold s />', '<link <bold wiki [https://a.test] />'])(
    'is not switched on where %s cannot lose the tag',
    (doc) => {
      const view = mount(doc);
      act(() => view.dispatch({ selection: { anchor: doc.indexOf('<bold ') + 6 } }));
      expect(entryButton('inline:bold').hasAttribute('aria-pressed')).toBe(false);
      click(entryButton('inline:bold'));
      expect(view.state.doc.toString()).toBe(doc);
    },
  );

  it('a number key and the All popover remove it too', () => {
    const doc = 'Gain <bold Scorch /> and <solar Jolt />';
    const view = mount(doc);
    act(() => view.dispatch({ selection: { anchor: 12 } }));
    click([...host.querySelectorAll<HTMLButtonElement>('button')].find((node) => node.textContent?.trim() === 'All')!);
    const on = document.body.querySelectorAll<HTMLElement>('[data-all-button][aria-pressed]');
    expect([...on].map((node) => node.getAttribute('aria-label'))).toEqual(['Bold']);
    click(on[0]!);
    expect(view.state.doc.toString()).toBe('Gain Scorch and <solar Jolt />');
    act(() => view.dispatch({ selection: { anchor: view.state.doc.length - 3 } }));
    const solar = entryButton('icon:solar');
    const key = solar.getAttribute('aria-keyshortcuts')!;
    act(() => {
      solar.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    expect(view.state.doc.toString()).toBe('Gain Scorch and <solar/>Jolt');
  });

  it('arrow keys move along the row, a number key inserts, and Esc returns to the text', () => {
    const view = mount('Deals ');
    const buttons = rowButtons();
    buttons[0]!.focus();
    const key = (target: HTMLElement, name: string) =>
      act(() => {
        target.dispatchEvent(
          new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }),
        );
      });
    key(buttons[0]!, 'ArrowRight');
    expect(document.activeElement).toBe(buttons[1]);
    key(buttons[1]!, 'ArrowLeft');
    expect(document.activeElement).toBe(buttons[0]);
    // 1 = enhanced arrow
    key(buttons[0]!, '1');
    expect(view.state.doc.toString()).toBe('Deals <enhanced/>');
    key(buttons[0]!, 'End');
    expect(document.activeElement).toBe(buttons.at(-1));
  });

  it('shows the markup on hover and the number key for the first nine', () => {
    mount('x');
    expect(entryButton('enhanced-arrow').title).toContain('key 1');
    expect(entryButton('pair').title).toContain('<pve ? /> <pvp [?] />');
    expect(entryButton('inline:bold').title).not.toContain('key');
    expect(entryButton('inline:exotic').title).toContain('Exotic');
  });

  it('never takes focus from the text when pressed', () => {
    mount('x');
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => {
      entryButton('enhanced-arrow').dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
  });

  it('names a button cut to less than half at either edge, for the tag-mode fades', () => {
    mount('x');
    const scroller = row()!.querySelector<HTMLElement>('[role=toolbar]')!;
    const wrap = scroller.parentElement!;
    // Buttons 40px wide every 44px from 6px, in a 200px strip.
    const buttons = rowButtons();
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      const at = buttons.indexOf(this as HTMLButtonElement);
      return at < 0 ? 0 : 6 + at * 44;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(40);
    let scrollLeft = 0;
    Object.defineProperties(scroller, {
      clientWidth: { configurable: true, get: () => 200 },
      scrollWidth: { configurable: true, get: () => 6 + buttons.length * 44 + 6 },
      scrollLeft: {
        configurable: true,
        get: () => scrollLeft,
        set: (v: number) => (scrollLeft = v),
      },
    });
    const at = (left: number) => {
      scrollLeft = left;
      act(() => scroller.dispatchEvent(new Event('scroll')));
      return [wrap.style.getPropertyValue('--cut-start'), wrap.style.getPropertyValue('--cut-end')];
    };
    // The fifth button (182-222) shows 18px of 40 at the end: cut.
    expect(at(0)).toEqual(['', '18px']);
    // 28px of it shows: a cut button that reads as one, no widening.
    expect(at(10)).toEqual(['', '']);
    // The first shows 16px at the start, the sixth (226-266) 4px at the end.
    expect(at(30)).toEqual(['16px', '4px']);
    expect(wrap.hasAttribute('data-more-start')).toBe(true);
  });
});


describe('the All popover', () => {
  const openAll = () => {
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent?.trim() === 'All',
    )!;
    click(button);
    return document.body.querySelector<HTMLElement>('[data-all-popover]')!;
  };

  it('lists every option grouped, with no tables, and filters', () => {
    mount('x');
    const popover = openAll();
    const titles = [...popover.querySelectorAll('[role=group]')].map((node) =>
      node.getAttribute('aria-label'),
    );
    expect(titles).toEqual(
      expect.arrayContaining(['Markup tools', 'Symbols', 'Enhanced', 'Line styles']),
    );
    expect(popover.textContent?.toLowerCase()).not.toContain('table');
    const all = popover.querySelectorAll('[data-all-button]');
    expect(all.length).toBeGreaterThan(rowButtons().length);
    expect(
      [...all].slice(0, rowButtons().length).map((node) => node.getAttribute('aria-label')),
    ).toEqual(rowButtons().map((node) => node.getAttribute('aria-label')));
    const filter = popover.querySelector<HTMLInputElement>('input')!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(filter, 'stasis');
      filter.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const left = [...popover.querySelectorAll('[data-all-button]')].map((node) =>
      node.getAttribute('aria-label'),
    );
    expect(left).toContain('stasis');
    expect(left.length).toBeLessThan(all.length);
    // A search keeps each match in its own group, ranked by score, so Enter takes the best match.
    const filtered = [...popover.querySelectorAll('[role=group]')].map((node) =>
      node.getAttribute('aria-label'),
    );
    expect(filtered).not.toContain('Markup tools');
    expect(filtered).toContain('Symbols');
  });

  it('stays open on a step and lists the variables of the entry that is showing', () => {
    mount('var pulse = 1\nDeals {#{pulse}} <bold damage/>', true);
    const popover = openAll();
    const option = (name: string) =>
      popover.querySelector<HTMLElement>(`[data-all-button][aria-label="${name}"]`);
    act(() => option('#pulse')!.focus());
    expect(popover.querySelector('code')?.textContent).toContain('pulse');
    act(() =>
      root.render(
        <ClarityEditor
          value={'var surge = 2\nDeals {#{surge}} damage'}
          lang="en"
          tooltipHash={2}
          globals={globals}
          markupRow
          onChange={() => {}}
        />,
      ),
    );
    expect(document.body.querySelector('[data-all-popover]')).toBe(popover);
    expect(option('#surge')).not.toBeNull();
    expect(option('#pulse')).toBeNull();
    // The footer does not go on describing an option that is gone.
    expect(popover.querySelector('code')).toBeNull();
  });

  it('Enter takes the option named as typed before one that only contains the word', () => {
    const view = mount('x ');
    const names = () => {
      const popover = openAll();
      const filter = popover.querySelector<HTMLInputElement>('input')!;
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
        setter.call(filter, 'bold');
        filter.dispatchEvent(new Event('input', { bubbles: true }));
      });
      const groups = [...popover.querySelectorAll('[role=group]')].map((node) =>
        node.getAttribute('aria-label'),
      );
      act(
        () =>
          void filter.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
          ),
      );
      return groups;
    };
    const groups = names();
    expect(groups[0]).toBe('Format');
    expect(groups).toContain('Symbols');
    expect(view.state.doc.toString()).toBe('x <bold Text />');
    // Of two options with that name, the author's own leads.
    const catalogue = useSnippetCatalogue.getState().byLang.en!;
    act(() =>
      useSnippetCatalogue.setState({
        byLang: {
          en: {
            ...catalogue,
            mine: [
              {
                ...catalogue.team[0]!,
                snippet: { ...catalogue.team[0]!.snippet, id: 'mine:b', label: 'Bold' },
                source: 'mine',
                established: undefined,
                enhanced: false,
              },
            ],
          },
        },
      }),
    );
    expect(names().slice(0, 2)).toEqual(['Mine', 'Format']);
  });

  it('is compact: icon chips carry no label text, the name sits in the tooltip', () => {
    mount('x');
    const popover = openAll();
    const chips = [...popover.querySelectorAll<HTMLButtonElement>('[data-all-button]')];
    const stasis = chips.find((chip) => chip.getAttribute('aria-label') === 'stasis')!;
    expect(stasis.textContent).toBe('');
    expect(stasis.title).toContain('stasis');
    const pvp = chips.find((chip) => chip.getAttribute('aria-label') === 'PvP only')!;
    expect(pvp.textContent).toBe('PvP');
    expect(pvp.title).toBe('PvP only: <pvp [value] />');
    // No chip repeats its own name beside its face.
    expect(popover.querySelector('[class*=chipLabel]')).toBeNull();
    for (const group of ['Line styles'])
      expect(
        popover.querySelector(`[role=group][aria-label="${group}"]`)!.textContent!.length,
      ).toBeLessThan(60);
    // The footer is one short line until something is hovered.
    expect(popover.querySelector('p')!.textContent!.length).toBeLessThan(60);
  });

  it.each([
    [true, 'Tap to insert · Enter inserts the first match'],
    [false, 'Hover for details · Enter inserts the first match'],
  ])('its hint names what the pointer in hand does (touch: %s)', (coarse, hint) => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: coarse && query === '(pointer: coarse)',
      addEventListener() {},
      removeEventListener() {},
    }));
    mount('x');
    expect(openAll().querySelector('p')!.textContent).toBe(hint);
  });

  it('keeps global variables in their own group, apart from the tooltip variables', () => {
    mount('var local = 3' + NL + 'Hit for ');
    const popover = openAll();
    const group = (title: string) =>
      [...popover.querySelectorAll(`[role=group][aria-label="${title}"] [data-all-button]`)].map(
        (chip) => chip.getAttribute('aria-label'),
      );
    expect(group('Variables')).toEqual(['#local']);
    expect(group('Global variables')).toEqual(expect.arrayContaining(['#damage']));
    // The global e is the enhanced arrow, offered as <enhanced/> where the arrow is offered.
    expect(group('Global variables')).not.toContain('#e');
    expect(group('Global variables')).not.toContain('#local');
  });

  it('lists the document and global variables, and inserts a choice then closes', () => {
    const view = mount('Hit for ');
    const popover = openAll();
    const damage = [...popover.querySelectorAll<HTMLButtonElement>('[data-all-button]')].find(
      (node) => node.getAttribute('aria-label') === '#damage',
    )!;
    expect(damage).toBeTruthy();
    click(damage);
    expect(view.state.doc.toString()).toBe('Hit for #{damage}');
    expect(document.body.querySelector('[data-all-popover]')).toBeNull();
  });
});


describe('inserting an enhanced section from the popover', () => {
  it.each([
    ['Reload speed up.', 'Reload speed up.\n\nenhanced (\n'],
    ['Reload speed up.\nvar d = 5\n', 'Reload speed up.\n\nvar d = 5\nenhanced (\n'],
    ['Reload speed up.\n\nvar d = 5\n', 'Reload speed up.\n\nvar d = 5\nenhanced (\n'],
  ])('inserts a blank before the enhanced section or its declarations (%s)', (source, expected) => {
    const view = mount(source);
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (node) => node.textContent?.trim() === 'All',
    )!;
    click(button);
    const section = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[data-all-button]'),
    ].find((node) => node.getAttribute('aria-label') === 'Enhanced section')!;
    click(section);
    const text = view.state.doc.toString();
    expect(text.startsWith(expected)).toBe(true);
    // The <enhanced/> line is the enhanced arrow line, and it ships with text to replace.
    expect(text.endsWith(NL + ')')).toBe(true);
    expect(
      text.split(NL).some((line) => line.startsWith('<enhanced/> ') && line === '<enhanced/> '),
    ).toBe(true);
    act(() => {
      undo(view);
    });
    expect(view.state.doc.toString()).toBe(source);
  });

  it.each([
    ['Reload speed up.\n', 'Reload speed up.\n\nenhanced (\n'],
    ['Reload speed up.\nvar d = 5\n', 'Reload speed up.\n\nvar d = 5\nenhanced (\n'],
    ['Reload speed up.\n\nvar d = 5\n', 'Reload speed up.\n\nvar d = 5\nenhanced (\n'],
  ])('uses the same separator and Undo through Ctrl+Space (%s)', (source, expected) => {
    const view = mount(source);
    act(() => {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true }),
      );
    });
    const index = suggestState(view.state)?.items.findIndex(
      (item) => item.id === 'snippet:enhanced-block',
    );
    expect(index).toBeGreaterThanOrEqual(0);
    act(() => {
      expect(acceptSuggestion(view, index)).toBe('inserted');
    });
    expect(view.state.doc.toString().startsWith(expected)).toBe(true);
    act(() => {
      undo(view);
    });
    expect(view.state.doc.toString()).toBe(source);
  });
});


describe('Ctrl+. and the remembered row state', () => {
  function Probe() {
    const row = useMarkupRow();
    return <output>{row.open ? 'open' : 'closed'}</output>;
  }
  const press = (init: KeyboardEventInit) =>
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true, ...init }),
      );
    });
  const read = () => host.querySelector('output')!.textContent;

  it('is open by default for someone who never chose', () => {
    useSettingsStore.getState().updateDevice({ remembered: {} });
    act(() => root.render(<Probe />));
    expect(read()).toBe('open');
    expect(useSettingsStore.getState().device.remembered.markupToolbar).toBeUndefined();
  });

  it('ignores a stored synced "closed": it cannot tell "never chose" from "chose closed"', () => {
    useSettingsStore.getState().updateDevice({ remembered: {} });
    useSettingsStore.getState().update({ markupToolbar: 'closed' });
    act(() => root.render(<Probe />));
    expect(read()).toBe('open');
  });

  it('toggles on Ctrl+. (not Ctrl+Shift+.) and remembers an explicit hide on this device', () => {
    useSettingsStore.getState().updateDevice({ remembered: {} });
    act(() => root.render(<Probe />));
    expect(read()).toBe('open');
    press({ ctrlKey: true, shiftKey: true });
    expect(read()).toBe('open');
    press({ ctrlKey: true });
    expect(read()).toBe('closed');
    expect(useSettingsStore.getState().device.remembered.markupToolbar).toBe('closed');
    // A later mount (another page) still honours the explicit choice.
    act(() => root.render(null));
    act(() => root.render(<Probe />));
    expect(read()).toBe('closed');
    press({ ctrlKey: true });
    expect(read()).toBe('open');
    expect(useSettingsStore.getState().device.remembered.markupToolbar).toBe('open');
  });
});


describe('the raw markup toggle in the row', () => {
  const toggle = () => host.querySelector<HTMLButtonElement>('[data-raw-toggle]');
  const statusToggle = () =>
    host.querySelector<HTMLButtonElement>('[data-editor-status] button[aria-pressed]');
  const shortcut = (view: EditorView) =>
    act(() => {
      view.contentDOM.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: '.',
          code: 'Period',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  const render = (open: boolean, symbols = true) =>
    act(() =>
      root.render(
        <ClarityEditor
          value="<exotic ab /> <arc/>"
          lang="en"
          globals={globals}
          markupRow={open}
          symbols={symbols}
          onChange={() => {}}
        />,
      ),
    );

  it('is a pressed-state button with a tooltip that names the shortcut', () => {
    const view = mount('<exotic ab /> <arc/>');
    expect(toggle()?.getAttribute('aria-pressed')).toBe('false');
    expect(toggle()?.title).toContain('Ctrl+Shift+.');
    expect(host.querySelectorAll('.cm-symbol')).toHaveLength(1);
    click(toggle()!);
    expect(toggle()?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelectorAll('.cm-symbol')).toHaveLength(0);
    expect(view.state.doc.toString()).toBe('<exotic ab /> <arc/>');
    click(toggle()!);
    expect(toggle()?.getAttribute('aria-pressed')).toBe('false');
    expect(host.querySelectorAll('.cm-symbol')).toHaveLength(1);
  });

  it('stays in sync with the keyboard shortcut', () => {
    const view = mount('<exotic ab /> <arc/>');
    shortcut(view);
    expect(toggle()?.getAttribute('aria-pressed')).toBe('true');
    shortcut(view);
    expect(toggle()?.getAttribute('aria-pressed')).toBe('false');
  });

  it('is the only toggle while the row is shown, and the status bar takes over when it is hidden', () => {
    mount('<exotic ab /> <arc/>');
    expect(statusToggle()).toBeNull();
    expect(host.querySelector('[data-raw-hint]')).toBeNull();
    click(toggle()!);
    render(false);
    expect(toggle()).toBeNull();
    expect(statusToggle()?.getAttribute('aria-pressed')).toBe('true');
    // It is a plain bar item, not the touch-only Suggest style, so it shows on desktop too.
    expect(statusToggle()?.className).not.toContain('suggest');
    expect(statusToggle()?.textContent).toBe('Raw');
    render(true);
    expect(toggle()?.getAttribute('aria-pressed')).toBe('true');
    expect(statusToggle()).toBeNull();
  });

  it('is absent for stored forms that draw no symbols', () => {
    render(true, false);
    expect(toggle()).toBeNull();
    expect(statusToggle()).toBeNull();
  });
});
});
