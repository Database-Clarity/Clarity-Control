import { invertedEffects, isolateHistory } from '@codemirror/commands';
import {
  EditorSelection,
  EditorState,
  Facet,
  Prec,
  StateEffect,
  StateField,
  type ChangeDesc,
  type Extension,
  type Range,
  type Text,
  type Transaction,
} from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { Fragment, createElement, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { diffWords, type WordChange } from '../../ui/diff/diffWords';
import { isCoarsePointer } from '../../ui/focus';
import { INLINE_MAX_SHARE } from '../compendium/compendiumDiffProjection';
import { Drawn } from '../editor/help/Drawn';
import { linkTargetsDiffer } from '../editor/links';
import { rawMode, showCode } from '../editor/symbols';
import { changedInkShare } from '../manifest/manifestText';
import { aiIcon } from './aiIcons';
import { HunkNote } from './HunkNote';
import { changeId, lineEdits, oldLines, type LineEdit } from './lineDiff';
import { joinReasons, matchReasons, type Reason } from './result';

/**
 * AI changes ("hunks") in the editor, Copilot-style (spec 9.4): the proposal is already in the
 * text, each run of changed lines is one hunk. Its new lines have a green background. A small edit
 * is drawn inside its line instead: added words marked green, removed words shown read-only in
 * place; only a rewrite shows the replaced lines as a red block above (the one place where text
 * moves for something other than new text: it comes and goes with the change). Keep drops the
 * block, Reject puts the old lines back with one undoable edit; both are undone by Ctrl+Z like any
 * edit.
 * Hunks are session state only: the text itself is an ordinary unsaved draft, so a reload keeps
 * the text and the Working diff shows every change against the saved version (owner Q3).
 */
export interface Hunk extends Omit<LineEdit, 'insert'> {
  id: number;
  /** The model's new text for this change, as proposed (the archive keeps it). */
  next: string;
  /** Why the model made this change, '' without a reason. It stands in the change's row. */
  reason: string;
}

export interface HunkHost {
  /** A Keep/Reject was applied to these hunks: the draft run records their fate. */
  onDecided?(ids: readonly number[], decision: 'kept' | 'undone', english: string): void;
  /** What else goes when these hunks are undone, in the same undo step. */
  undoEffects?(state: EditorState, ids: readonly number[]): readonly StateEffect<unknown>[];
  /** Opens AI notes over the text. */
  openNotes?(): void;
}

const noHost: HunkHost = {};
export const hunkHost = Facet.define<HunkHost, HunkHost>({
  combine: (values) => values[values.length - 1] ?? noHost,
});

const mapHunk = (hunk: Hunk, changes: ChangeDesc): Hunk => {
  // Typing at the edge of the new lines stays inside; the unchanged lines around them stay out.
  const from = changes.mapPos(hunk.from, hunk.lead ? 1 : -1);
  const to = Math.max(from, changes.mapPos(hunk.to, hunk.trail ? -1 : 1));
  return from === hunk.from && to === hunk.to ? hunk : { ...hunk, from, to };
};

/** Adds hunks (positions in the document after the transaction's changes). */
const addHunks = StateEffect.define<readonly Hunk[]>({
  map: (hunks, changes) => hunks.map((hunk) => mapHunk(hunk, changes)),
});
/** Drops hunks by id (Keep, or the Reject that also restores their text). */
const dropHunks = StateEffect.define<readonly number[]>();
/** Drops every hunk without touching the text: another document was loaded. */
export const clearHunks = StateEffect.define<null>();
const setActive = StateEffect.define<number>();

interface HunkState {
  hunks: readonly Hunk[];
  /** The hunk F8 acts on: the one holding the caret, else the last visited. */
  active: number;
}

const empty: HunkState = { hunks: [], active: 0 };

function containing(hunks: readonly Hunk[], head: number): number {
  return hunks.findIndex((hunk) => head >= hunk.from && head <= hunk.to);
}

const hunkState = StateField.define<HunkState>({
  create: () => empty,
  update(value, transaction) {
    let hunks = value.hunks;
    if (transaction.docChanged && hunks.length)
      hunks = hunks.map((hunk) => mapHunk(hunk, transaction.changes));
    let active = value.active;
    for (const effect of transaction.effects) {
      if (effect.is(clearHunks)) hunks = [];
      else if (effect.is(dropHunks)) {
        const ids = new Set(effect.value);
        hunks = hunks.filter((hunk) => !ids.has(hunk.id));
      } else if (effect.is(addHunks))
        hunks = [...hunks, ...effect.value].sort((a, b) => a.from - b.from || a.id - b.id);
      else if (effect.is(setActive)) active = effect.value;
    }
    if (hunks === value.hunks && active === value.active && !transaction.selection) return value;
    if (!transaction.effects.some((effect) => effect.is(setActive))) {
      const inside = containing(hunks, transaction.state.selection.main.head);
      if (inside >= 0) active = inside;
    }
    active = Math.max(0, Math.min(active, hunks.length - 1));
    if (!hunks.length) return hunks === value.hunks ? value : empty;
    return hunks === value.hunks && active === value.active ? value : { hunks, active };
  },
});

/** Undo and Redo bring hunks back and take them away again, with the text they belong to. */
const hunkHistory = invertedEffects.of((transaction: Transaction) => {
  const inverted: StateEffect<unknown>[] = [];
  const before = transaction.startState.field(hunkState, false)?.hunks ?? [];
  for (const effect of transaction.effects) {
    if (effect.is(addHunks)) inverted.push(dropHunks.of(effect.value.map((hunk) => hunk.id)));
    else if (effect.is(dropHunks)) {
      const ids = new Set(effect.value);
      const dropped = before.filter((hunk) => ids.has(hunk.id));
      if (dropped.length) inverted.push(addHunks.of(dropped));
    } else if (effect.is(clearHunks) && before.length) inverted.push(addHunks.of(before));
  }
  return inverted;
});

/** The hunks of the document and which one is active, for F8 and the pane header. */
export function hunksOf(state: EditorState): HunkState {
  return state.field(hunkState, false) ?? empty;
}

/** Where a hunk's new lines are, if it has any: [first line number, last line number]. */
function newLines(doc: Text, hunk: Hunk): [number, number] | null {
  if (hunk.to <= hunk.from) return null;
  const start = hunk.from + (hunk.lead ? 1 : 0);
  const end = hunk.to - (hunk.trail ? 1 : 0);
  if (end < start) return null;
  return [
    doc.lineAt(Math.min(start, doc.length)).number,
    doc.lineAt(Math.min(end, doc.length)).number,
  ];
}

/**
 * Puts a proposal into the editor as hunks: one transaction (one undo step) that turns the text
 * as it is now into `proposal`, line by line. False when nothing would change or the editor is
 * read-only. The text then goes through the editor's ordinary change path: an unsaved draft.
 * `onApplied` sees the hunks (their proposed new text) for the archive, and which reasons belong to
 * each of them and to none.
 */
export function applyProposal(
  view: EditorView,
  proposal: string,
  onApplied?: (hunks: readonly Hunk[], matched: ReturnType<typeof matchReasons>) => void,
  /** What else the same undo step does (a stored draft's associations). */
  effects: readonly StateEffect<unknown>[] = [],
  reasons: readonly Reason[] = [],
): boolean {
  if (view.state.readOnly) return false;
  const edits = lineEdits(view.state.doc.toString(), proposal);
  if (!edits.length) return false;
  const changes = view.state.changes(edits.map(({ from, to, insert }) => ({ from, to, insert })));
  const matched = matchReasons(
    edits.map(({ old, insert }) => ({ old, next: insert })),
    reasons,
  );
  const hunks = edits.map(({ insert, ...edit }, index): Hunk => ({
    ...edit,
    id: changeId(),
    next: insert,
    reason: joinReasons(matched.whys[index]!),
    from: changes.mapPos(edit.from, -1),
    to: changes.mapPos(edit.from, -1) + insert.length,
  }));
  view.dispatch({
    changes,
    effects: [addHunks.of(hunks), setActive.of(0), ...effects],
    // A removal at the end leaves its hunk at the new end: the caret goes no further.
    selection: {
      anchor: Math.min(hunks[0]!.from + (hunks[0]!.lead ? 1 : 0), changes.newLength),
    },
    annotations: [isolateHistory.of('full')],
    userEvent: 'input.ai',
    scrollIntoView: true,
  });
  onApplied?.(hunks, matched);
  return true;
}

/** Keep: the change stays, its red block goes. */
export function keepHunks(view: EditorView, ids?: readonly number[]): boolean {
  const { hunks } = hunksOf(view.state);
  const chosen = ids ? hunks.filter((hunk) => ids.includes(hunk.id)) : hunks;
  if (!chosen.length || view.state.readOnly) return false;
  view.dispatch({
    effects: dropHunks.of(chosen.map((hunk) => hunk.id)),
    annotations: [isolateHistory.of('full')],
    userEvent: 'input.ai.keep',
  });
  view.state.facet(hunkHost).onDecided?.(
    chosen.map((hunk) => hunk.id),
    'kept',
    view.state.doc.toString(),
  );
  return true;
}

/** Reject: the old lines come back in place of the new ones, as one undoable edit. */
export function undoHunks(view: EditorView, ids?: readonly number[]): boolean {
  const { hunks } = hunksOf(view.state);
  const chosen = ids ? hunks.filter((hunk) => ids.includes(hunk.id)) : hunks;
  if (!chosen.length || view.state.readOnly) return false;
  const first = chosen[0]!;
  const undone = chosen.map((hunk) => hunk.id);
  view.dispatch({
    changes: chosen.map((hunk) => ({ from: hunk.from, to: hunk.to, insert: hunk.old })),
    effects: [
      dropHunks.of(undone),
      ...(view.state.facet(hunkHost).undoEffects?.(view.state, undone) ?? []),
    ],
    selection: { anchor: first.from + (first.lead && first.old ? 1 : 0) },
    annotations: [isolateHistory.of('full')],
    userEvent: 'input.ai.undo',
    scrollIntoView: true,
  });
  view.state.facet(hunkHost).onDecided?.(undone, 'undone', view.state.doc.toString());
  view.focus();
  return true;
}

/** Moves to the next (or previous) hunk, wrapping round. False when there are none. */
export function jumpToHunk(view: EditorView, direction: 1 | -1): boolean {
  const { hunks } = hunksOf(view.state);
  if (!hunks.length) return false;
  const head = view.state.selection.main.head;
  const inside = containing(hunks, head);
  let target: number;
  if (direction === 1) {
    target = hunks.findIndex((hunk, index) => hunk.from > head && index !== inside);
    if (target < 0) target = 0;
  } else {
    target = -1;
    hunks.forEach((hunk, index) => {
      if (hunk.to < head && index !== inside) target = index;
    });
    if (target < 0) target = hunks.length - 1;
  }
  selectHunk(view, target);
  view.focus();
  return true;
}

/** Goes to the first of these hunks that still waits; false when all of them are decided. */
export function goToHunk(view: EditorView, ids: readonly number[]): boolean {
  const index = hunksOf(view.state).hunks.findIndex((hunk) => ids.includes(hunk.id));
  if (index < 0) return false;
  selectHunk(view, index);
  // On a touch screen the focus would raise the keyboard over the change.
  if (!isCoarsePointer()) view.focus();
  return true;
}

/** Opens AI notes over the text of this editor. */
export function openNotes(view: EditorView): boolean {
  view.state.facet(hunkHost).openNotes?.();
  return true;
}

/**
 * Makes one hunk the active one, with the caret at its start, and shows all of it: its row, its old
 * lines, and its new text. Where that is taller than the free part of the screen, its top wins.
 */
function selectHunk(view: EditorView, index: number) {
  const hunk = hunksOf(view.state).hunks[index];
  if (!hunk) return;
  const start = Math.min(hunk.from + (hunk.lead ? 1 : 0), view.state.doc.length);
  view.dispatch({
    selection: { anchor: start },
    effects: [setActive.of(index), EditorView.scrollIntoView(hunk.from, { y: 'center' })],
  });
  // Reading a place draws and scrolls first, so each step sees the one before it: the end of the
  // change into view, then its start with the row above it. A range that runs backwards keeps its
  // top in view where not all of it fits.
  const show = (to: number, yMargin?: number) =>
    view.dispatch({
      effects: EditorView.scrollIntoView(
        EditorSelection.range(Math.min(Math.max(to, start), view.state.doc.length), start),
        { yMargin },
      ),
    });
  if (!view.coordsAtPos(start, 1)) return;
  show(hunk.to);
  const line = view.coordsAtPos(start, 1);
  if (line) show(start + 1, Math.max(0, line.top - view.documentTop - view.lineBlockAt(start).top));
}

function atCaret(view: EditorView): Hunk | undefined {
  const { hunks } = hunksOf(view.state);
  const inside = containing(hunks, view.state.selection.main.head);
  return inside >= 0 ? hunks[inside] : undefined;
}

class ActionsWidget extends WidgetType {
  constructor(
    readonly id: number,
    readonly index: number,
    readonly count: number,
    readonly reason: string,
  ) {
    super();
  }
  eq(other: ActionsWidget) {
    return (
      other.id === this.id &&
      other.index === this.index &&
      other.count === this.count &&
      other.reason === this.reason
    );
  }
  toDOM(view: EditorView) {
    // A row of its own above the change: the buttons never sit on the text.
    const root = document.createElement('div');
    root.className = 'cm-ai-actions';
    root.setAttribute('role', 'group');
    const place = `${this.index + 1} of ${this.count}`;
    const { reason } = this;
    root.setAttribute('aria-label', `AI change ${place}${reason ? `: ${reason}` : ''}`);
    const caption = document.createElement('span');
    caption.className = 'cm-ai-actions-label';
    caption.textContent = reason ? place : `AI change ${place}`;
    root.append(caption);
    if (reason) {
      const why = document.createElement('span');
      why.className = 'cm-ai-reason';
      why.textContent = reason;
      // Two lines hold the 15 words a reason should have; a longer text is whole in the title.
      why.addEventListener('mouseenter', () => {
        why.title = why.scrollHeight > why.clientHeight ? reason : '';
      });
      root.append(why);
    }
    // The note control comes first so Keep and Reject keep their places at the right edge.
    const note = document.createElement('span');
    note.className = 'cm-ai-note';
    root.append(note);
    drawLater(note, createElement(HunkNote, { hunkId: this.id, view }));
    const add = (icon: 'keep' | 'undo', label: string, title: string, run: () => void) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', label);
      button.title = title;
      button.append(aiIcon(icon));
      // The editor keeps focus and its caret: clicking an action is not leaving the text.
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => run());
      root.append(button);
    };
    add('keep', 'Keep this change', 'Keep this change (Ctrl+Enter)', () =>
      keepHunks(view, [this.id]),
    );
    add('undo', 'Reject this change', 'Reject this change (Ctrl+Shift+Enter)', () =>
      undoHunks(view, [this.id]),
    );
    return root;
  }
  destroy(dom: HTMLElement) {
    const note = dom.querySelector<HTMLElement>('.cm-ai-note');
    if (note) undraw(note);
  }
  ignoreEvent() {
    return true;
  }
}

/** The React roots of Drawn text in widgets, unmounted with their widget. */
const drawnRoots = new WeakMap<HTMLElement, { root: Root | null; destroyed: boolean }>();

/**
 * Draws Drawn text into a widget once the current update is over: a flushSync during the dispatch
 * would flush the hunk count's React update before the AI draft closes its popover (AiDraft.tsx).
 */
function drawLater(host: HTMLElement, content: ReactElement, target = host) {
  const entry: { root: Root | null; destroyed: boolean } = { root: null, destroyed: false };
  drawnRoots.set(host, entry);
  queueMicrotask(() => {
    if (entry.destroyed) return;
    const root = createRoot(target);
    entry.root = root;
    flushSync(() => root.render(content));
  });
}

function undraw(host: HTMLElement) {
  const entry = drawnRoots.get(host);
  if (!entry) return;
  entry.destroyed = true;
  drawnRoots.delete(host);
  // After the current task, as the reference popover does: a widget also goes when the editor is
  // destroyed during a React commit, where a synchronous unmount warns.
  const { root } = entry;
  if (root) queueMicrotask(() => root.unmount());
}

function oldLine(text: string) {
  const line = document.createElement('div');
  line.className = 'cm-ai-old-line';
  // An empty line keeps its height.
  line.textContent = text || '​';
  return line;
}

/**
 * How the replaced text is written: as the editor draws it, with the code of its links and titles
 * (when an address or a title's name changed), or all as stored (the raw toggle).
 */
type Code = 'none' | 'links' | 'all';

/** Whether a hunk changes what a link or title points to, so its code shows. */
const changesLinks = (doc: Text, hunk: Hunk) =>
  linkTargetsDiffer(hunk.old, doc.sliceString(hunk.from, Math.min(hunk.to, doc.length)));

/** Removed words inside a new line: read-only, drawn as the editor draws text (never text). */
class RemovedWordsWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly code: Code,
    /** The added words follow with no space between them. */
    readonly apart: boolean,
  ) {
    super();
  }
  eq(other: RemovedWordsWidget) {
    return other.text === this.text && other.code === this.code && other.apart === this.apart;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = this.apart ? 'cm-ai-del cm-ai-apart' : 'cm-ai-del';
    span.setAttribute('aria-label', 'Removed text');
    drawLater(
      span,
      createElement(Drawn, {
        text: this.text,
        raw: this.code === 'all',
        showMarkup: false,
        showLinks: this.code === 'links',
      }),
    );
    return span;
  }
  destroy(dom: HTMLElement) {
    undraw(dom);
  }
  ignoreEvent() {
    return true;
  }
}

/**
 * The replaced lines, with the hunk's action row when they head the change: read-only, above the
 * new ones. Never part of the text. The lines are drawn as the editor shows text (Drawn: tags
 * hidden, symbols and tints), or raw with the editor's raw toggle.
 */
class OldLinesWidget extends WidgetType {
  constructor(
    readonly lines: readonly string[],
    readonly code: Code,
    /** The hunk's action row; null on a block below an inline part of the same hunk. */
    readonly actions: ActionsWidget | null,
  ) {
    super();
  }
  eq(other: OldLinesWidget) {
    const actions =
      this.actions === null
        ? other.actions === null
        : other.actions !== null && other.actions.eq(this.actions);
    return other.code === this.code && other.lines.join('\n') === this.lines.join('\n') && actions;
  }
  toDOM(view: EditorView) {
    const root = document.createElement('div');
    root.className = 'cm-ai-old';
    root.setAttribute('aria-label', 'Replaced text');
    if (this.actions) root.append(this.actions.toDOM(view));
    if (this.code === 'all') {
      for (const text of this.lines) root.append(oldLine(text));
    } else {
      const body = document.createElement('div');
      body.className = 'cm-ai-old-rendered';
      drawLater(
        root,
        createElement(
          Fragment,
          null,
          this.lines.map((text, index) =>
            createElement(
              'div',
              { key: index, className: 'cm-ai-old-line' },
              createElement(Drawn, {
                text: text || '​',
                raw: false,
                showMarkup: false,
                showLinks: this.code === 'links',
              }),
            ),
          ),
        ),
        body,
      );
      root.append(body);
    }
    return root;
  }
  destroy(dom: HTMLElement) {
    // The action row (and its note root) is nested here, so CodeMirror never destroys it itself.
    const note = dom.querySelector<HTMLElement>('.cm-ai-note');
    if (note) undraw(note);
    undraw(dom);
  }
  ignoreEvent() {
    return true;
  }
}

const newLine = Decoration.line({ class: 'cm-ai-new' });
const newLineActive = Decoration.line({ class: 'cm-ai-new cm-ai-current' });
const insMark = Decoration.mark({ class: 'cm-ai-ins' });

interface LineWords {
  at: number;
  parts: WordChange[];
}

/**
 * The word changes of each of the hunk's lines when they read as edits inside their lines: the
 * same number of lines, and a line at most INLINE_MAX_SHARE changed (the Compendium Changes
 * threshold) is an entry, a rewrite is null. Null for the whole hunk means the line counts differ.
 */
function inlineChanges(
  doc: Text,
  hunk: Hunk,
  span: [number, number] | null,
): (LineWords | null)[] | null {
  if (!span || !hunk.old) return null;
  const old = oldLines(hunk);
  if (old.length !== span[1] - span[0] + 1) return null;
  const lines: (LineWords | null)[] = [];
  for (let index = 0; index < old.length; index++) {
    const line = doc.line(span[0] + index);
    // A blank old line is not a rewrite: an unchanged one stays plain and a gained line is all
    // added words. Only losing all of a line's text, or a heavy rewrite, keeps the red block.
    if (!old[index]) {
      lines.push({ at: line.from, parts: diffWords('', line.text) });
      continue;
    }
    if (!line.text) {
      lines.push(null);
      continue;
    }
    const parts = diffWords(old[index]!, line.text);
    lines.push(changedInkShare(parts) > INLINE_MAX_SHARE ? null : { at: line.from, parts });
  }
  return lines;
}

/** The added words marked green, the removed words as read-only widgets at their place. */
function wordMarks(start: number, parts: readonly WordChange[], code: Code): Range<Decoration>[] {
  const ranges: Range<Decoration>[] = [];
  let at = start;
  parts.forEach((part, index) => {
    if (part.kind === 'insert') ranges.push(insMark.range(at, at + part.text.length));
    else if (part.kind === 'delete') {
      const next = parts[index + 1];
      const apart = next?.kind === 'insert' && !/\s$/.test(part.text) && !/^\s/.test(next.text);
      ranges.push(
        Decoration.widget({ widget: new RemovedWordsWidget(part.text, code, apart) }).range(at),
      );
    }
    if (part.kind !== 'delete') at += part.text.length;
  });
  return ranges;
}

function decorate(state: EditorState): DecorationSet {
  const { hunks, active } = hunksOf(state);
  if (!hunks.length) return Decoration.none;
  const raw = state.field(rawMode, false) ?? false;
  const ranges: Range<Decoration>[] = [];
  hunks.forEach((hunk, index) => {
    const span = newLines(state.doc, hunk);
    const actions = new ActionsWidget(hunk.id, index, hunks.length, hunk.reason);
    const old = oldLines(hunk);
    const code: Code = raw ? 'all' : changesLinks(state.doc, hunk) ? 'links' : 'none';
    const words = inlineChanges(state.doc, hunk, span);
    if (span && words) {
      const small = words.filter((line): line is LineWords => line !== null);
      if (small.length === words.length) {
        // Every changed line is a small edit: the action row above them, the words marked inside.
        ranges.push(
          Decoration.widget({ widget: actions, block: true, side: -1 }).range(small[0]!.at),
        );
        for (const line of small) ranges.push(...wordMarks(line.at, line.parts, code));
        return;
      }
      if (small.length) {
        // Mixed: small lines marked inside, rewritten lines still shown as the old line above.
        if (words[0]) {
          ranges.push(
            Decoration.widget({ widget: actions, block: true, side: -1 }).range(small[0]!.at),
          );
        }
        for (const line of small) ranges.push(...wordMarks(line.at, line.parts, code));
        for (let start = 0; start < words.length;) {
          if (words[start]) {
            start++;
            continue;
          }
          let end = start;
          while (end < words.length && !words[end]) end++;
          ranges.push(
            Decoration.widget({
              widget: new OldLinesWidget(old.slice(start, end), code, start === 0 ? actions : null),
              block: true,
              side: -1,
            }).range(state.doc.line(span[0] + start).from),
          );
          for (let number = span[0] + start; number < span[0] + end; number++)
            ranges.push(
              (index === active ? newLineActive : newLine).range(state.doc.line(number).from),
            );
          start = end;
        }
        return;
      }
    }
    if (old.length) {
      // The action row and the replaced lines, above the new lines: at the start of the first
      // one, or after the line the run follows.
      const at = Math.min(hunk.from, state.doc.length);
      const side = hunk.lead ? 1 : -1;
      ranges.push(
        Decoration.widget({
          widget: new OldLinesWidget(old, code, actions),
          block: true,
          side,
        }).range(hunk.lead ? state.doc.lineAt(at).to : state.doc.lineAt(at).from),
      );
    } else if (span) {
      // Nothing replaced: the action row alone, above the first new line.
      ranges.push(
        Decoration.widget({ widget: actions, block: true, side: -1 }).range(
          state.doc.line(span[0]).from,
        ),
      );
    }
    if (!span) return;
    for (let number = span[0]; number <= span[1]; number++)
      ranges.push((index === active ? newLineActive : newLine).range(state.doc.line(number).from));
  });
  return Decoration.set(ranges, true);
}

const theme = EditorView.baseTheme({
  // Three classes: the wash stays on the line holding the caret (over the active-line colour).
  '.cm-line.cm-ai-new': { background: 'var(--ins-wash)', position: 'relative' },
  '.cm-ai-old': {
    color: 'var(--del-ink)',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    userSelect: 'none',
  },
  // The wash stays on the replaced lines, so the action row above them is chrome, not text.
  '.cm-ai-old-line': {
    position: 'relative',
    padding: '0 2px 0 6px',
    background: 'var(--del-wash)',
  },
  // A small edit's marks (the app's one diff look): added words green with a thin underline,
  // removed words red with a dotted one, never a strikethrough.
  '.cm-ai-ins': {
    color: 'inherit',
    background: 'var(--ins-wash)',
    textDecoration: 'underline solid var(--ins-line)',
    textDecorationThickness: '1px',
    textUnderlineOffset: '3px',
    borderRadius: '2px',
    padding: '0 1px',
    boxDecorationBreak: 'clone',
    WebkitBoxDecorationBreak: 'clone',
  },
  '.cm-ai-del': {
    color: 'var(--del-ink)',
    background: 'var(--del-wash)',
    textDecoration: 'underline dotted var(--del-line)',
    textDecorationThickness: '1px',
    textUnderlineOffset: '3px',
    borderRadius: '2px',
    padding: '0 1px',
    boxDecorationBreak: 'clone',
    WebkitBoxDecorationBreak: 'clone',
    whiteSpace: 'pre-wrap',
  },
  '.cm-ai-apart': { marginRight: '0.5ch' },
  // Its own row above the change: the small caption left, the reason, the icon buttons at the right
  // edge. The texts' first lines stand level with the buttons.
  '.cm-ai-actions': {
    '--ai-row': '1.75rem',
    minHeight: 'var(--ai-row)',
    display: 'flex',
    alignItems: 'flex-start',
    gap: '0.25rem',
    padding: '0 2px 0 6px',
    whiteSpace: 'nowrap',
  },
  '.cm-ai-actions-label, .cm-ai-reason': {
    paddingTop: 'calc((var(--ai-row) - 1.35em) / 2)',
    marginBottom: '0.125rem',
    fontFamily: 'Arial, Helvetica, sans-serif',
    lineHeight: '1.35',
  },
  // The note control's React root takes no box of its own: its button is one of the row's.
  '.cm-ai-note': { display: 'contents' },
  // The row's quiet caption; the buttons take the right side.
  '.cm-ai-actions-label': {
    marginRight: 'auto',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontSize: '0.6875rem',
    color: 'var(--text2)',
  },
  // Why the change was made: ordinary text, at most two lines where a mouse can show the rest.
  '.cm-ai-reason': {
    flex: '1',
    minWidth: '0',
    marginInline: '0.25rem',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: '2',
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    whiteSpace: 'normal',
    fontSize: '0.75rem',
    color: 'var(--editor-text)',
  },
  // One square icon button, the app's control height: 28px, 36px on phones and coarse pointers.
  '.cm-ai-actions button': {
    position: 'relative',
    boxSizing: 'border-box',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '1.75rem',
    height: '1.75rem',
    padding: 0,
    color: 'var(--text)',
    cursor: 'pointer',
    background: 'var(--ctl)',
    border: '1px solid var(--ctl-edge)',
    borderRadius: '3px',
  },
  '.cm-ai-actions button svg': { display: 'block', width: '1rem', height: '1rem' },
  '.cm-ai-actions button:hover': { background: 'var(--hover)' },
  '@media (pointer: coarse), (max-width: 700px)': {
    '.cm-ai-actions': { '--ai-row': 'var(--tap)' },
    '.cm-ai-actions button': { width: 'var(--tap)', height: 'var(--tap)' },
    '.cm-ai-reason': { display: 'block', overflow: 'visible' },
  },
  // A phone gives the reason the full width below the caption and the buttons.
  '@media (max-width: 700px)': {
    '.cm-ai-actions': { flexWrap: 'wrap' },
    '.cm-ai-reason': {
      order: '1',
      flex: '0 0 100%',
      boxSizing: 'border-box',
      marginInline: '0',
      padding: '0 2px 0.25rem 0',
    },
  },
});

/** Counts the texts loaded into the editor (each load clears the hunks). */
const loads = StateField.define<number>({
  create: () => 0,
  update: (count, transaction) =>
    transaction.effects.some((effect) => effect.is(clearHunks)) ? count + 1 : count,
});

/**
 * Which loaded text the editor holds: a reply is applied only to the text it was asked about
 * (typing in the meantime is fine; another text loaded in the meantime is not).
 */
export function loadedText(state: EditorState): number {
  return state.field(loads, false) ?? 0;
}

export function hunkExtensions(): Extension {
  return [
    hunkState,
    loads,
    hunkHistory,
    EditorView.decorations.compute([hunkState, rawMode], decorate),
    showCode.compute([hunkState, 'doc'], (state) =>
      hunksOf(state).hunks.filter((hunk) => changesLinks(state.doc, hunk)),
    ),
    theme,
    // Ahead of the conflict keys: F8 means AI changes while there are any (they come first,
    // a save cannot leave conflicts in text that still has undecided AI changes).
    Prec.high(
      keymap.of([
        { key: 'F8', run: (view) => jumpToHunk(view, 1) },
        { key: 'Shift-F8', run: (view) => jumpToHunk(view, -1) },
        {
          key: 'Mod-Enter',
          run: (view) => {
            const hunk = atCaret(view);
            return hunk ? keepHunks(view, [hunk.id]) : false;
          },
        },
        {
          key: 'Mod-Shift-Enter',
          run: (view) => {
            const hunk = atCaret(view);
            return hunk ? undoHunks(view, [hunk.id]) : false;
          },
        },
      ]),
    ),
  ];
}
