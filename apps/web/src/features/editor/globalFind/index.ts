import { EditorState } from '@codemirror/state';
import { SearchQuery } from '@codemirror/search';
import { drawnSpans, symbolCharacter, visibleText, type VisibleText } from '../visibleText';

export interface FindEntry {
  hash: number;
  name: string;
  categoryId: string;
  category: string;
  lang: string;
  text: string;
}
export interface FindOptions {
  search: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  raw: boolean;
  categoryId?: string;
}
export interface FindResult extends Omit<FindEntry, 'text'> {
  from: number;
  to: number;
  line: number;
  snippet: string;
  markFrom: number;
  markTo: number;
  matched: string;
  raw: boolean;
}
export const resultLimit = 100;

/** Context is word-bounded, with explicit truncation and offsets into the displayed text. */
export function snippetFor(text: string, from: number, to: number) {
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  const nextLine = text.indexOf('\n', to);
  const lineEnd = nextLine < 0 ? text.length : nextLine;
  let start = Math.max(lineStart, from - 55);
  let end = Math.min(lineEnd, to + 100);
  if (start > lineStart && !/\s/.test(text[start - 1])) {
    const boundary = text.slice(start, from).search(/\s/);
    start = boundary < 0 ? from : start + boundary + 1;
  }
  if (end < lineEnd && !/\s/.test(text[end])) {
    const context = text.slice(to, end);
    const boundary = context.search(/\s+\S*$/);
    end = boundary < 0 ? to : to + boundary;
  }
  // Symbols keep their place only for matching. Leave them out of the displayed context.
  const clean = (part: string) => part.replaceAll(symbolCharacter, '').replace(/\s+/g, ' ');
  const before = (start > lineStart ? '…' : '') + clean(text.slice(start, from));
  const match = clean(text.slice(from, to));
  const after = clean(text.slice(to, end)) + (end < lineEnd ? '…' : '');
  return {
    snippet: before + match + after,
    markFrom: before.length,
    markTo: before.length + match.length,
  };
}

export class FindIndex {
  private entries = new Map<
    number,
    {
      entry: FindEntry;
      raw: EditorState;
      /** The text as the editor draws it, the same reading as "This entry" (visibleFind.ts). */
      visible: VisibleText & { state: EditorState };
    }
  >();

  update(entries: FindEntry[], removed: number[] = []) {
    for (const hash of removed) this.entries.delete(hash);
    for (const entry of entries) {
      // The actual editor normalizes line separators on load. Keep its document offsets,
      // including when an external source still contains CRLF or lone CR characters.
      const raw = EditorState.create({ doc: entry.text });
      const text = raw.doc.toString();
      const visible = visibleText(text, drawnSpans(text, entry.lang !== 'en'));
      this.entries.set(entry.hash, {
        entry: { ...entry, text },
        raw,
        visible: {
          ...visible,
          state: visible.text === text ? raw : EditorState.create({ doc: visible.text }),
        },
      });
    }
  }

  /** A category without a match is searched again as all of them (`widened`). */
  query(options: FindOptions): { results: FindResult[]; capped: boolean; widened?: boolean } {
    const own = this.search(options);
    if (own.results.length || options.categoryId === undefined) return own;
    const all = this.search({ ...options, categoryId: undefined });
    return all.results.length ? { ...all, widened: true } : own;
  }

  private search(options: FindOptions): { results: FindResult[]; capped: boolean } {
    const results: FindResult[] = [];
    if (!options.search) return { results, capped: false };
    // Reuse the widget's literal matcher, normalization, escaping, and word boundaries.
    // These states and cursors live exclusively in the search worker.
    const query = new SearchQuery({
      search: options.search,
      caseSensitive: options.caseSensitive,
      wholeWord: options.wholeWord,
    });
    for (const { entry, raw, visible } of this.entries.values()) {
      if (options.categoryId !== undefined && entry.categoryId !== options.categoryId) continue;
      const text = options.raw ? entry.text : visible.text;
      const cursor = query.getCursor(options.raw ? raw : visible.state);
      for (let next = cursor.next(); !next.done; next = cursor.next()) {
        if (results.length === resultLimit) return { results, capped: true };
        const { from, to } = options.raw ? next.value : visible.toDoc(next.value);
        const { text: _text, ...metadata } = entry;
        void _text;
        results.push({
          ...metadata,
          from,
          to,
          line: raw.doc.lineAt(from).number,
          ...snippetFor(text, next.value.from, next.value.to),
          matched: entry.text.slice(from, to),
          raw: options.raw,
        });
      }
    }
    return { results, capped: false };
  }
}
