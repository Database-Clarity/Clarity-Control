import {
  getSearchQuery,
  replaceAll,
  replaceNext,
  SearchQuery,
  setSearchQuery,
  findNext,
} from '@codemirror/search';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { drawnAt, replaceDrawn } from './tagDelete';
import { rawMode, setReveal, toggleRaw } from './symbols';

/**
 * Find and replace in the normal view work on what the author sees (owner 2026-12-22): the search
 * runs over the text as drawn, without the code the editor hides, and its matches are placed back
 * in the document. A symbol counts as one character of its own, so words on both sides of it are not
 * one phrase. In the markup view the document itself is searched, as CodeMirror does it.
 */
const symbol = '\uFFFC';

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

interface Visible {
  /** The state with no code shown at the caret: what replacing is decided on. */
  drawn: EditorState;
  /** The visible text as a document of its own. */
  text: EditorState;
  toDoc<T extends { from: number; to: number }>(match: T): T;
  /** How much of the visible text is before a document position. */
  toText(pos: number): number;
}

const known = new WeakMap<EditorState, Visible>();

/** The visible text of the normal view, or null in the markup view. */
function visible(state: EditorState): Visible | null {
  if (state.field(rawMode, false) !== false) return null;
  const cached = known.get(state);
  if (cached) return cached;
  const drawn = state.update({
    selection: { anchor: 0 },
    effects: setReveal.of('popover'),
    filter: false,
  }).state;
  const { doc } = drawn;
  // Runs of visible text: where each starts in the visible text and in the document.
  const runs: { at: number; from: number; to: number; length: number }[] = [];
  let text = '';
  const add = (from: number, to: number, shown: string) => {
    if (!shown) return;
    runs.push({ at: text.length, from, to, length: shown.length });
    text += shown;
  };
  let pos = 0;
  for (const span of drawnAt(drawn, 0, doc.length).sort((a, b) => a.from - b.from || b.to - a.to)) {
    if (span.from < pos) continue;
    add(pos, span.from, doc.sliceString(pos, span.from));
    if (span.widget) add(span.from, span.to, symbol);
    pos = span.to;
  }
  add(pos, doc.length, doc.sliceString(pos));
  /** The last run that starts at or before `value`. */
  const runAt = (key: 'at' | 'from', value: number) => {
    let low = 0;
    let high = runs.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (runs[mid]![key] <= value) low = mid;
      else high = mid - 1;
    }
    return runs[low];
  };
  const start = (at: number) => {
    const run = runAt('at', at);
    return !run || at >= text.length ? doc.length : run.from + at - run.at;
  };
  const end = (at: number) => {
    const run = runAt('at', at - 1)!;
    return at === run.at + run.length ? run.to : run.from + at - run.at;
  };
  const result: Visible = {
    drawn,
    text: EditorState.create({ doc: text }),
    toDoc(match) {
      if (match.to > match.from) return { ...match, from: start(match.from), to: end(match.to) };
      // A line's start (`^`) is before a tag that opens there.
      const opens = !match.from || text[match.from - 1] === '\n';
      const at = !opens ? start(match.from) : match.from && end(match.from);
      return { ...match, from: at, to: at };
    },
    toText(at) {
      const run = runAt('from', at);
      if (!run || at < run.from) return 0;
      return run.at + (at >= run.to ? run.length : Math.min(at - run.from, run.length - 1));
    },
  };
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
      return find.getReplacement(match);
    },
  };
}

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
  const insert = match.precise ? found.replacement(match) : null;
  if (insert === null) return findNext(view);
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
  const edits = (found.find.matchAll(state, 1e9) ?? [])
    .filter((match) => match.precise)
    .flatMap((match) => {
      const insert = found.replacement(match);
      return insert === null ? [] : [{ from: match.from, to: match.to, insert }];
    });
  if (!edits.length) return false;
  view.dispatch({
    changes: replaceDrawn(found.seen.drawn, edits),
    effects: EditorView.announce.of(`${state.phrase('replaced $ matches', edits.length)}.`),
    userEvent: 'input.replace.all',
  });
  return true;
}
