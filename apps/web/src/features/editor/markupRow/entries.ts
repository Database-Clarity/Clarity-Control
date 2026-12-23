import { offeredHere, offersBaseEnhanced, type ScopedMarkupGlobals } from '../markupScope';
import {
  localSnippet,
  snippetCatalogue,
  snippetLang,
  type SnippetCatalogue,
} from '../suggest/custom';
import { type EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import {
  elementTagNames,
  enhancedArrowMarkup,
  expandSnippet,
  expandTemplate,
  extractVariables,
  writeVariable,
  markupSnippetExamples,
  markupSymbols,
  markupTags,
  type MarkupGlobals,
  type MarkupHelpExample,
  type Snippet,
} from '@clarity/core';
import {
  insertMarkup,
  insertionMessages,
  markupOptions,
  type MarkupOption,
  type Rejection,
} from '../markupInsertion';
import { isElementName } from '../elementTags';
import { rememberMadeTag, switchedOnTag, switchOffTag } from '../symbols';
import { endComposition } from '../selectedText';
import { insertItem } from '../suggest/state';
import { enhancedArrowSnippet as arrowSnippet, type SuggestItem } from '../suggest/source';
import { rowOrder, rowSeparator } from './order';

export { rowOrder, rowSeparator } from './order';

/**
 * How an entry looks on its button. The row and the "All" popover draw the same glyphs, so what
 * you see on the button is what lands in the preview.
 */
export type EntryGlyph =
  | { kind: 'text'; text: string }
  | { kind: 'mono'; text: string }
  | { kind: 'icon'; name: string }
  | { kind: 'pair' }
  | { kind: 'base-enhanced-pair' }
  | { kind: 'pve' }
  | { kind: 'pvp' }
  | { kind: 'arrow'; text: string }
  | { kind: 'bold' }
  | { kind: 'colour'; colour: 'yellow' };

export type EntryResult = 'inserted' | 'removed' | 'read-only' | 'composing' | Rejection;

export interface MarkupEntry {
  id: string;
  /** Popover group, in display order. */
  group: string;
  /** Names the button (accessible name, tooltip title) and feeds the popover filter. */
  label: string;
  /** The markup it writes, shown on hover. */
  markup: string;
  /** Extra words the filter matches. */
  keys: string;
  glyph: EntryGlyph;
  /** Counts uses across the corpus, for the popover footer. */
  usage?: RegExp;
  about: string;
  /** Its row in the markup help (help/reference.ts places it); entries without one have none. */
  help?: MarkupHelpExample;
  /** This slot's insertion is backed by the current team record. */
  team?: true;
  run(view: EditorView, globals: MarkupGlobals): EntryResult;
}

/** Messages the row shows when an insertion is refused. */
export function entryMessage(result: EntryResult): string {
  switch (result) {
    case 'inserted':
    case 'removed':
      return '';
    case 'read-only':
      return 'The markup editor is read-only.';
    case 'composing':
      return 'Finish composing text before inserting markup.';
    default:
      return insertionMessages[result];
  }
}

function guard(view: EditorView): 'read-only' | 'composing' | null {
  if (view.state.readOnly) return 'read-only';
  endComposition(view);
  if (view.compositionStarted || view.composing) return 'composing';
  return null;
}

/** The button of a tag: Bold, Exotic, PvE, PvP, or an element. */
export const tagEntryId = (tag: string) =>
  isElementName(tag) ? `icon:${tag}` : tag === 'pve' || tag === 'pvp' ? tag : `inline:${tag}`;

/** A press in the markup bar or in All: a tag button that is switched on removes its tag. */
export function pressEntry(
  entry: MarkupEntry,
  view: EditorView,
  globals: MarkupGlobals,
): EntryResult {
  endComposition(view);
  const before = view.state;
  const tag = switchedOnTag(before);
  if (!tag || tagEntryId(tag.name) !== entry.id) {
    const result = entry.run(view, globals);
    const name = entry.id.replace(/^(?:icon|inline):/, '');
    if (result === 'inserted' && tagEntryId(name) === entry.id) rememberMadeTag(view, before, name);
    return result;
  }
  const blocked = guard(view);
  if (blocked) return blocked;
  switchOffTag(view, tag);
  return 'removed';
}

const optionFor = (id: string): MarkupOption | undefined =>
  markupOptions.find((option) => option.id === id);

/** An entry the existing insertion rules already handle (icons, line styles, wraps, link, title). */
function viaOption(id: string, rest: Omit<MarkupEntry, 'id' | 'run'>): MarkupEntry {
  return {
    id,
    ...rest,
    run(view, globals) {
      const option = optionFor(id);
      if (!option) return 'read-only';
      const lang = view.state.facet(snippetLang);
      const tag = markupTags.find((entry) => entry.id === `tag:${option.name}`);
      const words =
        tag && lang && lang !== 'en' ? snippetCatalogue(lang).local.get(tag.id) : undefined;
      if (words && !words.english) {
        const expanded = expandTemplate(words.template);
        const first = expanded.stops[0];
        if (first)
          return insertMarkup(
            view,
            {
              ...option,
              placeholderText: expanded.text.slice(first.from, first.to),
            },
            globals,
          );
      }
      return insertMarkup(view, option, globals);
    },
  };
}

/**
 * Builds the option a template would insert at the selection. A block (a multi-line declaration)
 * goes on a line of its own: after the current line when this one has text on it.
 */
export function templateItem(
  state: EditorState,
  entry: { id: string; label: string; about: string; snippet: Snippet; plain?: boolean },
): SuggestItem | null {
  const main = state.selection.main;
  const snippet = entry.snippet;
  const selection = main.empty ? '' : state.sliceDoc(main.from, main.to);
  const base = {
    id: entry.id,
    category: 'Snippets' as const,
    label: entry.label,
    about: entry.about,
    preview: null,
    link: snippet.id === 'link-ref' || snippet.id === 'tag:link',
    keys: '',
  };
  if (entry.plain) {
    // Plain text that never replaces the selection (the arrow): it goes in at the caret.
    const expanded = expandSnippet(snippet, '');
    return {
      ...base,
      from: main.head,
      to: main.head,
      insert: expanded.text,
      stops: expanded.stops,
    };
  }
  if (snippet.block) {
    if (selection) return null;
    const line = state.doc.lineAt(main.head);
    const free = line.text.trim() === '';
    const expanded = expandSnippet(snippet, '');
    if (free) {
      return {
        ...base,
        from: line.from,
        to: line.to,
        insert: expanded.text,
        stops: expanded.stops,
      };
    }
    return {
      ...base,
      from: line.to,
      to: line.to,
      insert: `\n${expanded.text}`,
      stops: expanded.stops.map((stop) => ({ from: stop.from + 1, to: stop.to + 1 })),
    };
  }
  const expanded = expandSnippet(snippet, selection);
  return { ...base, from: main.from, to: main.to, insert: expanded.text, stops: expanded.stops };
}

function viaTemplate(
  snippet: Snippet,
  rest: Omit<MarkupEntry, 'run'> & { plain?: boolean },
): MarkupEntry {
  const { plain, ...entry } = rest;
  return {
    help: snippet.help,
    ...entry,
    run(view, globals) {
      if (!offeredHere(entry.id, globals)) return 'context';
      const blocked = guard(view);
      if (blocked) return blocked;
      // Translating: the same words Ctrl+Space offers (the language being written decides).
      const lang = view.state.facet(snippetLang);
      const catalogue = snippetCatalogue(lang);
      const found = entry.team
        ? catalogue.team.find((row) => row.snippet.id === entry.id)
        : undefined;
      if (entry.team && (!found || (found.enhanced && !offersBaseEnhanced(globals))))
        return 'context';
      const local = found?.snippet ?? localSnippet(snippet, catalogue, lang).snippet;
      const item = templateItem(view.state, {
        id: entry.id,
        label: entry.label,
        about: entry.about,
        snippet: local,
        plain,
      });
      if (!item) return 'context';
      // The selected text is the base already: the caret goes on to the enhanced text.
      if (entry.id === 'base-enhanced-pair' && item.from < item.to)
        item.stops = item.stops.slice(1);
      const rejection = insertItem(view, found ? { ...item, link: found.link } : item, {
        typed: item.from === item.to,
      });
      return rejection ?? 'inserted';
    },
  };
}

const iconNames = markupSymbols.filter((symbol) => symbol.id.startsWith('icon:'));
const styleSymbols = markupSymbols.filter((symbol) => symbol.id.startsWith('style:'));
const tagById = (id: string) => {
  const found = markupTags.find((tag) => tag.id === id);
  if (!found) throw new Error(`Missing tag ${id}`);
  return found;
};

const sentence = (text: string) => text[0]!.toUpperCase() + text.slice(1);
const colours = ['exotic'] as const;

/** Every markup option the editor offers, grouped as the "All" popover shows them. */
export function markupEntries(
  globals: ScopedMarkupGlobals,
  documentText = '',
  team: readonly Snippet[] = [],
): MarkupEntry[] {
  const teamSlot = (
    id: string,
    group: string,
    glyph?: EntryGlyph,
    alias?: { stored: string; display: string },
  ) => {
    const snippet = team.find((row) => row.id === id);
    if (!snippet) return [];
    const label = alias && snippet.label === alias.stored ? alias.display : snippet.label;
    return [
      viaTemplate(snippet, {
        id,
        group,
        label,
        markup: expandTemplate(snippet.template).text,
        keys: snippet.keywords,
        glyph: glyph ?? { kind: 'mono', text: label },
        usage: snippet.usage,
        about: snippet.about,
        team: true,
      }),
    ];
  };
  const entries: MarkupEntry[] = [
    ...teamSlot('pair', 'Values', { kind: 'pair' }),
    ...teamSlot('pve', 'Values', { kind: 'pve' }, { stored: '<pve value />', display: 'PvE only' }),
    ...teamSlot(
      'pvp',
      'Values',
      { kind: 'pvp' },
      { stored: '<pvp [value] />', display: 'PvP only' },
    ),
    ...iconNames.map((symbol) =>
      viaOption(symbol.id, {
        group: 'Symbols',
        label: symbol.name,
        markup: `<${symbol.name}/>`,
        keys: symbol.keywords,
        glyph: { kind: 'icon', name: symbol.name },
        usage: symbol.usage,
        about: symbol.about,
        help: { example: symbol.name === 'arrow' ? '30%<arrow/>33%' : `<${symbol.name}/>` },
      }),
    ),
    ...teamSlot('icon-word', 'Symbols', { kind: 'mono', text: '<arc/>Word' }),
    viaTemplate(arrowSnippet, {
      id: 'enhanced-arrow',
      group: 'Enhanced',
      label: 'Enhanced arrow',
      markup: enhancedArrowMarkup,
      keys: 'enhanced arrow e gold up',
      glyph: { kind: 'arrow', text: '' },
      about: arrowSnippet.about,
      usage: arrowSnippet.usage,
      help: { block: 'enhanced' },
      plain: true,
    }),
    ...teamSlot('base-enhanced-pair', 'Enhanced', { kind: 'base-enhanced-pair' }),
    ...teamSlot('enhanced-formula', 'Enhanced', { kind: 'arrow', text: '${X+#{d}}' }),
    ...teamSlot('enhanced-block', 'Enhanced', { kind: 'mono', text: 'enhanced ( … )' }),
    viaOption('link', {
      group: 'References',
      label: 'Link',
      markup: '<link text [https://…] />',
      keys: tagById('tag:link').keywords,
      glyph: { kind: 'mono', text: '[link]' },
      usage: tagById('tag:link').usage,
      about: tagById('tag:link').about,
      help: { example: '<link wiki [https://…] />' },
    }),
    viaOption('title', {
      group: 'References',
      label: 'Title reference',
      markup: '<title text [Name] />',
      keys: tagById('tag:title').keywords,
      glyph: { kind: 'mono', text: '[title]' },
      usage: tagById('tag:title').usage,
      about: tagById('tag:title').about,
      help: { block: 'title' },
    }),
    viaOption('inline:bold', {
      group: 'Format',
      label: 'Bold',
      markup: '<bold text />',
      keys: tagById('tag:bold').keywords,
      glyph: { kind: 'bold' },
      usage: tagById('tag:bold').usage,
      about: tagById('tag:bold').about,
      help: { example: '<bold Special Note: />' },
    }),
    ...colours.map((colour) =>
      viaOption(`inline:${colour}`, {
        group: 'Format',
        label: 'Exotic',
        markup: `<${colour} text />`,
        keys: tagById(`tag:${colour}`).keywords,
        glyph: { kind: 'colour', colour: 'yellow' },
        usage: tagById(`tag:${colour}`).usage,
        about: 'Exotic text for exotic names.',
        help: { example: `<${colour} Gjallarhorn />` },
      }),
    ),
    ...styleSymbols.map((symbol) =>
      viaOption(`line:${symbol.name}`, {
        group: 'Line styles',
        label: `${sentence(symbol.name.replace(/([A-Z])/g, ' $1').toLowerCase())} line`,
        markup: `<${symbol.name}/>`,
        keys: symbol.keywords,
        glyph: { kind: 'mono', text: `<${symbol.name}/>` },
        usage: symbol.usage,
        about: symbol.about,
        help: { example: `<${symbol.name}/>In PvP only:` },
      }),
    ),
    ...['decl-var', 'decl-title', 'decl-export', 'decl-import', 'editor-note'].flatMap((id) =>
      teamSlot(id, 'Declarations'),
    ),
  ];
  const documentVariables = extractVariables(documentText);
  const variables = { ...documentVariables, ...extractVariables(globals.variables) };
  for (const [name, value] of Object.entries(variables)) {
    const own = name in documentVariables;
    // The global `e` is the enhanced arrow, offered as `<enhanced/>` behind the gate above.
    if (name === 'e' && !own) continue;
    entries.push({
      id: `var:${name}`,
      group: own ? 'Variables' : 'Global variables',
      label: `#${name}`,
      markup: writeVariable(name),
      keys: value,
      glyph: { kind: 'mono', text: `#${name}` },
      usage: new RegExp(`#${name}(?![a-zA-Z0-9])|#\\{${name}\\}`),
      about: value
        ? `A variable: ${value.length > 60 ? `${value.slice(0, 59)}…` : value}`
        : 'A variable.',
      run(view) {
        const blocked = guard(view);
        if (blocked) return blocked;
        const main = view.state.selection.main;
        const item: SuggestItem = {
          id: `var:${name}`,
          category: own ? 'Variables' : 'Globals',
          label: `#${name}`,
          about: '',
          from: main.from,
          to: main.to,
          insert: writeVariable(name),
          stops: [],
          preview: null,
          reference: true,
          keys: '',
        };
        const rejection = insertItem(view, item, { typed: false });
        return rejection ?? 'inserted';
      },
    });
  }
  return entries.filter((entry) => offeredHere(entry.id, globals));
}

/** The help's fixed examples keep documenting the markup even when a team row is removed. */
export function referenceMarkupEntries(globals: ScopedMarkupGlobals): MarkupEntry[] {
  return markupEntries(globals, '', markupSnippetExamples);
}

export function establishedSnippets(catalogue: SnippetCatalogue, globals: MarkupGlobals) {
  return catalogue.team.flatMap((entry) =>
    entry.established && (!entry.enhanced || offersBaseEnhanced(globals)) ? [entry.snippet] : [],
  );
}

/**
 * Team and personal snippets for the "All" popover, in its last two groups. They insert like the
 * built-in templates, under the same rules; the enhanced ones only where base/enhanced is offered.
 */
export function customEntries(
  catalogue: SnippetCatalogue,
  globals: ScopedMarkupGlobals,
): MarkupEntry[] {
  return [...catalogue.team, ...catalogue.mine].flatMap((found) => {
    if (found.established) return [];
    if (found.enhanced && !offersBaseEnhanced(globals)) return [];
    const snippet = found.snippet;
    const entry: MarkupEntry = {
      id: snippet.id,
      group: found.source === 'mine' ? 'Mine' : 'Team',
      label: found.english ? `${snippet.label} · EN` : snippet.label,
      markup: snippet.template.replace(/\{\{\d+:([^}]*)\}\}/g, '$1').replace(/\{\{0\}\}/g, ''),
      keys: snippet.keywords,
      glyph: { kind: 'text', text: found.english ? `${snippet.label} · EN` : snippet.label },
      about: snippet.about,
      run(view) {
        const blocked = guard(view);
        if (blocked) return blocked;
        const item = templateItem(view.state, {
          id: `snippet:${snippet.id}`,
          label: snippet.label,
          about: snippet.about,
          snippet,
        });
        if (!item) return 'context';
        const rejection = insertItem(
          view,
          { ...item, link: found.link },
          { typed: item.from === item.to },
        );
        return rejection ?? 'inserted';
      },
    };
    return [entry];
  });
}

/** The popover's group order. */
export const entryGroups = [
  'Text',
  'Values',
  'Symbols',
  'Enhanced',
  'References',
  'Format',
  'Line styles',
  'Declarations',
  'Variables',
  'Global variables',
  'Team',
  'Mine',
] as const;

export function rowEntries(entries: readonly MarkupEntry[]): (MarkupEntry | typeof rowSeparator)[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const items: (MarkupEntry | typeof rowSeparator)[] = [];
  for (const id of rowOrder) {
    if (id === rowSeparator) {
      items.push(rowSeparator);
      continue;
    }
    const found = byId.get(id);
    if (found) items.push(found);
  }
  return items;
}

type RowItem = MarkupEntry | typeof rowSeparator;

const elementIds = new Set(elementTagNames.map((name) => `icon:${name}`));

/**
 * The docked bar's order while translating (a phone): the entries the English text uses come
 * first, by where each is first used (ties keep the row's order), then one separator and the rest
 * in the row's order. An element icon counts as used in its tagged form too (`<solar Scorch />`),
 * and the seven element icons lead together, from the first one used, so tag mode finds them side
 * by side. Without a source text the row's order is returned as it is.
 */
export function leadEntries(items: readonly RowItem[], sourceText?: string): readonly RowItem[] {
  if (!sourceText) return items;
  const used: { entry: MarkupEntry; at: number; order: number }[] = [];
  items.forEach((item, order) => {
    if (item === rowSeparator || !item.usage) return;
    let at = sourceText.search(new RegExp(item.usage.source, item.usage.flags.replace('g', '')));
    if (elementIds.has(item.id)) {
      const tagged = sourceText.indexOf(`<${item.id.slice('icon:'.length)} `);
      if (tagged >= 0 && (at < 0 || tagged < at)) at = tagged;
    }
    if (at >= 0) used.push({ entry: item, at, order });
  });
  if (!used.length) return items;
  used.sort((a, b) => a.at - b.at || a.order - b.order);
  const firstElement = used.find((use) => elementIds.has(use.entry.id));
  if (firstElement) {
    // All seven right where the first element used sits, in the row's order.
    const elements = items.flatMap((item, order) =>
      item !== rowSeparator && elementIds.has(item.id)
        ? [{ entry: item, at: firstElement.at, order }]
        : [],
    );
    const others = used.filter((use) => !elementIds.has(use.entry.id));
    const index = others.findIndex(
      (use) =>
        use.at > firstElement.at || (use.at === firstElement.at && use.order > firstElement.order),
    );
    used.splice(0, used.length, ...others);
    used.splice(index < 0 ? used.length : index, 0, ...elements);
  }
  const leading = new Set(used.map((use) => use.entry));
  const rest: RowItem[] = [];
  for (const item of items) {
    if (item === rowSeparator) {
      // Never two separators in a row, and none at either end.
      if (rest.length && rest[rest.length - 1] !== rowSeparator) rest.push(item);
    } else if (!leading.has(item)) rest.push(item);
  }
  if (rest[rest.length - 1] === rowSeparator) rest.pop();
  const lead: RowItem[] = used.map((use) => use.entry);
  return rest.length ? [...lead, rowSeparator, ...rest] : lead;
}
