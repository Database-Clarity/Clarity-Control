import {
  getSearchQuery,
  replaceAll,
  replaceNext,
  SearchQuery,
  setSearchQuery,
  findNext,
} from '@codemirror/search';
import { EditorState, StateEffect, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { drawnAt, replaceDrawn } from './tagDelete';
import { rawMode, toggleRaw } from './symbols';
import { symbolCharacter as symbol, visibleText, type VisibleText } from './visibleText';

/**
 * Find and replace in the normal view work on what the author sees (owner 2026-12-22): the search
 * runs over the text as drawn, without the code the editor hides, and its matches are placed back
 * in the document. A symbol counts as one character of its own, so words on both sides of it are not
 * one phrase. In the markup view the document itself is searched, as CodeMirror does it.
 */

interface Match {
  from: number;
  to: number;
  precise: boolean;
}
/** What CodeMirror's commands and highlighter ask of a query (its `create()` is not in the types). */
interface Finder {
  spec: SearchQuery;
  nextMatch(state: EditorState, from: number, to: number): Match | null;
  prevMatch(state: EditorState, from: number, to: number): Match | null;
  getReplacement(match: Match): string;
  matchAll(state: EditorState, limit: number): Match[] | null;
  highlight(
    state: EditorState,
    from: number,
    to: number,
    add: (from: number, to: number) => void,
  ): void;
}

interface Visible extends Omit<VisibleText, 'text'> {
  /** The state with no code shown at the caret: what replacing is decided on. */
  drawn: EditorState;
  /** The visible text as a document of its own. */
  text: EditorState;
}

const known = new WeakMap<EditorState, Visible>();

/** The visible text of the normal view, or null in the markup view. */
function visible(state: EditorState): Visible | null {
  if (state.field(rawMode, false) !== false) return null;
  const cached = known.get(state);
  if (cached) return cached;
  const drawn = state.update({
    selection: { anchor: 0 },
    filter: false,
  }).state;
  const { doc } = drawn;
  const found = visibleText(doc.toString(), drawnAt(drawn, 0, doc.length));
  const result: Visible = { ...found, drawn, text: EditorState.create({ doc: found.text }) };
  known.set(state, result);
  return result;
}

class VisibleQuery extends SearchQuery {
  /** Overrides CodeMirror's own (untyped) hook, so its commands, keys, and highlights all follow. */
  create(): Finder {
    const find = (SearchQuery.prototype as unknown as { create(): Finder }).create.call(this);
    const placed = (seen: Visible, match: Match | null) => match && seen.toDoc(match);
    return {
      spec: this,
      nextMatch(state, from, to) {
        const seen = visible(state);
        if (!seen) return find.nextMatch(state, from, to);
        return placed(seen, find.nextMatch(seen.text, seen.toText(from), seen.toText(to)));
      },
      prevMatch(state, from, to) {
        const seen = visible(state);
        if (!seen) return find.prevMatch(state, from, to);
        return placed(seen, find.prevMatch(seen.text, seen.toText(from), seen.toText(to)));
      },
      getReplacement: (match) => find.getReplacement(match),
      matchAll(state, limit) {
        const seen = visible(state);
        if (!seen) return find.matchAll(state, limit);
        return find.matchAll(seen.text, limit)?.map((match) => seen.toDoc(match)) ?? null;
      },
      highlight(state, from, to, add) {
        const seen = visible(state);
        if (!seen) return find.highlight(state, from, to, add);
        find.highlight(seen.text, seen.toText(from), seen.toText(to), (start, end) => {
          const match = seen.toDoc({ from: start, to: end });
          add(match.from, match.to);
        });
      },
    };
  }

  override getCursor(...[source, from, to]: Parameters<SearchQuery['getCursor']>) {
    const seen = source instanceof EditorState ? visible(source) : null;
    if (!seen) return super.getCursor(source, from, to);
    const cursor = super.getCursor(seen.text);
    return {
      next() {
        const { value, done } = cursor.next();
        return done ? { value, done } : { value: seen.toDoc(value), done };
      },
      [Symbol.iterator]() {
        return this;
      },
    } as ReturnType<SearchQuery['getCursor']>;
  }
}

/** The search a selection opens: its visible words, where CodeMirror takes its code along. */
function searched(state: EditorState, query: SearchQuery): string {
  const { from, to } = state.selection.main;
  const seen = visible(state);
  if (!seen || from === to) return query.search;
  const asRead = (text: string) => (query.literal ? text : text.replace(/\n/g, '\\n'));
  if (query.search !== asRead(state.sliceDoc(from, to))) return query.search;
  const words = seen.text.sliceDoc(seen.toText(from), seen.toText(to)).split(symbol);
  const longest = words.reduce((best, part) => (part.length > best.length ? part : best));
  return asRead(longest) || getSearchQuery(state).search;
}

/** Every query set in the editor becomes one over the visible text; changing the view searches again. */
export const visibleFind: Extension = EditorState.transactionExtender.of((tr) => {
  let query: SearchQuery | undefined;
  for (const effect of tr.effects) {
    if (effect.is(setSearchQuery)) query = effect.value;
    else if (effect.is(toggleRaw)) query ??= getSearchQuery(tr.startState);
  }
  if (!query) return null;
  const { caseSensitive, literal, regexp, replace, wholeWord, test } = query;
  return {
    effects: setSearchQuery.of(
      new VisibleQuery({
        search: searched(tr.startState, query),
        caseSensitive,
        literal,
        regexp,
        replace,
        wholeWord,
        test,
      }),
    ),
  };
});

/** The query as the commands below use it; null leaves the job to CodeMirror's own command. */
function finder(state: EditorState) {
  const query = getSearchQuery(state);
  const seen = visible(state);
  if (!seen || !(query instanceof VisibleQuery) || !query.valid || state.readOnly) return null;
  const find = query.create();
  const reuses = query.regexp && /\$[&\d]/.test(query.replace);
  return {
    seen,
    find,
    /**
     * The new text of a match; null where it stays as it is. A group (`$1`, `$&`) holds the text as
     * drawn, so putting one back would lose the symbols and the hidden code the match runs over.
     */
    replacement(match: Match): string | null {
      const drawn = reuses ? ((match as Match & { match?: RegExpExecArray }).match?.[0] ?? '') : '';
      if (reuses && (drawn.length !== match.to - match.from || drawn.includes(symbol))) return null;
      const insert = find.getReplacement(match);
      // A group can also reach past the match (a look-ahead) and hold a symbol from there.
      return reuses && insert.includes(symbol) && !query.replace.includes(symbol) ? null : insert;
    },
  };
}

/** Replace or Replace all left matches as they are: what the widget says about it. */
export const leftAlone = StateEffect.define<string>();
const leftMessage = (count: number) =>
  count === 1
    ? '1 match not replaced: it touches a symbol or hidden code. Change it in Raw.'
    : `${count} matches not replaced: they touch symbols or hidden code. Change them in Raw.`;

/** Replace: the selected match, by the rules of typing over it; then on to the next one. */
export function replaceMatch(view: EditorView): boolean {
  const { state } = view;
  const { from, to } = state.selection.main;
  const found = finder(state);
  if (!found) return replaceNext(view);
  const match = found.find.nextMatch(state, from, from);
  if (!match) return false;
  if (match.from !== from || match.to !== to) {
    // Not on a match yet: go to the first one from the start of the selection.
    view.dispatch({ selection: { anchor: from } });
    return findNext(view);
  }
  if (!match.precise) return findNext(view);
  const insert = found.replacement(match);
  if (insert === null) {
    findNext(view);
    const note = leftMessage(1);
    view.dispatch({ effects: [leftAlone.of(note), EditorView.announce.of(note)] });
    return true;
  }
  const changes = replaceDrawn(found.seen.drawn, [{ from, to, insert }]);
  view.dispatch({
    changes,
    selection: { anchor: changes.mapPos(to, 1) },
    effects: EditorView.announce.of(
      `${state.phrase('replaced match on line $', state.doc.lineAt(from).number)}.`,
    ),
    userEvent: 'input.replace',
  });
  findNext(view);
  return true;
}

/** Replace all: every visible match at once, by the rules of typing over each of them. */
export function replaceMatches(view: EditorView): boolean {
  const { state } = view;
  const found = finder(state);
  if (!found) return replaceAll(view);
  const matches = (found.find.matchAll(state, 1e9) ?? []).filter((match) => match.precise);
  const edits = matches.flatMap((match) => {
    const insert = found.replacement(match);
    return insert === null ? [] : [{ from: match.from, to: match.to, insert }];
  });
  const left = matches.length - edits.length;
  const note = left ? leftMessage(left) : '';
  const effects = note ? [leftAlone.of(note)] : [];
  if (!edits.length) {
    if (note) view.dispatch({ effects: [...effects, EditorView.announce.of(note)] });
    return !!note;
  }
  const replaced = `${state.phrase('replaced $ matches', edits.length)}.`;
  view.dispatch({
    changes: replaceDrawn(found.seen.drawn, edits),
    effects: [...effects, EditorView.announce.of(note ? `${replaced} ${note}` : replaced)],
    userEvent: 'input.replace.all',
  });
  return true;
}
