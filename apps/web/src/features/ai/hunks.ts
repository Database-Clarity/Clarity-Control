import { invertedEffects, isolateHistory } from '@codemirror/commands';
import {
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
import { Fragment, createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { Drawn } from '../editor/help/Drawn';
import { rawMode } from '../editor/symbols';
import { lineEdits, oldLines, type LineEdit } from './lineDiff';

/**
 * AI changes ("hunks") in the editor, Copilot-style (spec 9.4): the proposal is already in the
 * text, each run of changed lines is one hunk. Its new lines have a green background; the lines it
 * replaced show directly above them as a read-only red block (the one place where text moves for
 * something other than new text: it comes and goes with the change). Keep drops the red block,
 * Undo puts the old lines back with one undoable edit; both are undone by Ctrl+Z like any edit.
 * Hunks are session state only: the text itself is an ordinary unsaved draft, so a reload keeps
 * the text and the Working diff shows every change against the saved version (owner Q3).
 */
export interface Hunk extends Omit<LineEdit, 'insert'> {
  id: number;
}

export interface HunkHost {
  /** A phone: the widget is one chip that opens the big-button panel. */
  compact: boolean;
  onPanel(index: number): void;
}

const noHost: HunkHost = { compact: false, onPanel: () => undefined };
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
/** Drops hunks by id (Keep, or the Undo that also restores their text). */
const dropHunks = StateEffect.define<readonly number[]>();
/** Drops every hunk without touching the text: another document was loaded. */
export const clearHunks = StateEffect.define<null>();
const setActive = StateEffect.define<number>();

interface HunkState {
  hunks: readonly Hunk[];
  /** The hunk F8 and the phone panel act on: the one holding the caret, else the last visited. */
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

/** The hunks of the document and which one is active, for the pane header and the phone panel. */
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

let nextId = 1;

/**
 * Puts a proposal into the editor as hunks: one transaction (one undo step) that turns the text
 * as it is now into `proposal`, line by line. False when nothing would change or the editor is
 * read-only. The text then goes through the editor's ordinary change path: an unsaved draft.
 */
export function applyProposal(view: EditorView, proposal: string): boolean {
  if (view.state.readOnly) return false;
  const edits = lineEdits(view.state.doc.toString(), proposal);
  if (!edits.length) return false;
  const changes = view.state.changes(edits.map(({ from, to, insert }) => ({ from, to, insert })));
  const hunks = edits.map(({ insert, ...edit }): Hunk => ({
    ...edit,
    id: nextId++,
    from: changes.mapPos(edit.from, -1),
    to: changes.mapPos(edit.from, -1) + insert.length,
  }));
  view.dispatch({
    changes,
    effects: [addHunks.of(hunks), setActive.of(0)],
    // A removal at the end leaves its hunk at the new end: the caret goes no further.
    selection: {
      anchor: Math.min(hunks[0]!.from + (hunks[0]!.lead ? 1 : 0), changes.newLength),
    },
    annotations: [isolateHistory.of('full')],
    userEvent: 'input.ai',
    scrollIntoView: true,
  });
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
  return true;
}

/** Undo: the old lines come back in place of the new ones, as one undoable edit. */
export function undoHunks(view: EditorView, ids?: readonly number[]): boolean {
  const { hunks } = hunksOf(view.state);
  const chosen = ids ? hunks.filter((hunk) => ids.includes(hunk.id)) : hunks;
  if (!chosen.length || view.state.readOnly) return false;
  const first = chosen[0]!;
  view.dispatch({
    changes: chosen.map((hunk) => ({ from: hunk.from, to: hunk.to, insert: hunk.old })),
    effects: dropHunks.of(chosen.map((hunk) => hunk.id)),
    selection: { anchor: first.from + (first.lead && first.old ? 1 : 0) },
    annotations: [isolateHistory.of('full')],
    userEvent: 'input.ai.undo',
    scrollIntoView: true,
  });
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

/** Makes one hunk the active one, with the caret at its start. */
function selectHunk(view: EditorView, index: number) {
  const hunk = hunksOf(view.state).hunks[index];
  if (!hunk) return;
  view.dispatch({
    selection: { anchor: Math.min(hunk.from + (hunk.lead ? 1 : 0), view.state.doc.length) },
    effects: [setActive.of(index), EditorView.scrollIntoView(hunk.from, { y: 'center' })],
  });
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
    readonly compact: boolean,
  ) {
    super();
  }
  eq(other: ActionsWidget) {
    return (
      other.id === this.id &&
      other.index === this.index &&
      other.count === this.count &&
      other.compact === this.compact
    );
  }
  toDOM(view: EditorView) {
    // A row of its own above the change: the buttons never sit on the text.
    const root = document.createElement('div');
    root.className = 'cm-ai-actions';
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', `AI change ${this.index + 1} of ${this.count}`);
    const caption = document.createElement('span');
    caption.className = 'cm-ai-actions-label';
    caption.textContent = `AI change ${this.index + 1} of ${this.count}`;
    root.append(caption);
    const add = (label: string, title: string, run: () => void) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.title = title;
      // The editor keeps focus and its caret: clicking an action is not leaving the text.
      button.addEventListener('mousedown', (event) => event.preventDefault());
      button.addEventListener('click', () => run());
      root.append(button);
    };
    if (this.compact)
      add('Review', 'Keep or undo this AI change', () => {
        // The panel acts on the change whose chip was tapped.
        selectHunk(view, this.index);
        view.state.facet(hunkHost).onPanel(this.index);
      });
    else {
      add('Keep', 'Keep this change (Ctrl+Enter)', () => keepHunks(view, [this.id]));
      add('Undo', 'Put the old lines back (Ctrl+Shift+Enter)', () => undoHunks(view, [this.id]));
    }
    return root;
  }
  ignoreEvent() {
    return true;
  }
}

/** The React roots of the drawn old lines, unmounted with their widget. */
const oldLineRoots = new WeakMap<HTMLElement, { root: Root | null; destroyed: boolean }>();

function oldLine(text: string) {
  const line = document.createElement('div');
  line.className = 'cm-ai-old-line';
  // An empty line keeps its height.
  line.textContent = text || '​';
  return line;
}

/**
 * The action row, then the replaced lines: read-only, above the new ones. Never part of the text.
 * The lines are drawn as the editor shows text (Drawn: tags hidden, symbols and tints), or raw
 * with the editor's raw toggle.
 */
class OldLinesWidget extends WidgetType {
  constructor(
    readonly lines: readonly string[],
    readonly raw: boolean,
    readonly actions: ActionsWidget,
  ) {
    super();
  }
  eq(other: OldLinesWidget) {
    return (
      other.raw === this.raw &&
      other.lines.join('\n') === this.lines.join('\n') &&
      other.actions.eq(this.actions)
    );
  }
  toDOM(view: EditorView) {
    const root = document.createElement('div');
    root.className = 'cm-ai-old';
    root.setAttribute('aria-label', 'Replaced text');
    root.append(this.actions.toDOM(view));
    if (this.raw) {
      for (const text of this.lines) root.append(oldLine(text));
    } else {
      const body = document.createElement('div');
      body.className = 'cm-ai-old-rendered';
      const entry: { root: Root | null; destroyed: boolean } = { root: null, destroyed: false };
      oldLineRoots.set(root, entry);
      // After the dispatch: a flushSync here would flush the hunk count's React update before
      // the AI draft closes its popover, leaving that popover open (AiDraft.tsx).
      queueMicrotask(() => {
        if (entry.destroyed) return;
        const react = createRoot(body);
        entry.root = react;
        flushSync(() =>
          react.render(
            createElement(
              Fragment,
              null,
              this.lines.map((text, index) =>
                createElement(
                  'div',
                  { key: index, className: 'cm-ai-old-line' },
                  createElement(Drawn, { text: text || '​', raw: false, showMarkup: false }),
                ),
              ),
            ),
          ),
        );
      });
      root.append(body);
    }
    return root;
  }
  destroy(dom: HTMLElement) {
    const entry = oldLineRoots.get(dom);
    if (!entry) return;
    entry.destroyed = true;
    entry.root?.unmount();
    oldLineRoots.delete(dom);
  }
  ignoreEvent() {
    return true;
  }
}

const newLine = Decoration.line({ class: 'cm-ai-new' });
const newLineActive = Decoration.line({ class: 'cm-ai-new cm-ai-current' });

function decorate(state: EditorState): DecorationSet {
  const { hunks, active } = hunksOf(state);
  if (!hunks.length) return Decoration.none;
  const host = state.facet(hunkHost);
  const raw = state.field(rawMode, false) ?? false;
  const ranges: Range<Decoration>[] = [];
  hunks.forEach((hunk, index) => {
    const span = newLines(state.doc, hunk);
    const actions = new ActionsWidget(hunk.id, index, hunks.length, host.compact);
    const old = oldLines(hunk);
    if (old.length) {
      // The action row and the replaced lines, above the new lines: at the start of the first
      // one, or after the line the run follows.
      const at = Math.min(hunk.from, state.doc.length);
      const side = hunk.lead ? 1 : -1;
      ranges.push(
        Decoration.widget({
          widget: new OldLinesWidget(old, raw, actions),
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
  // Its own row, one text line tall: the change's buttons never sit on the words.
  '.cm-ai-actions': {
    height: '1lh',
    display: 'flex',
    alignItems: 'center',
    gap: '0.25rem',
    padding: '0 2px 0 6px',
    whiteSpace: 'nowrap',
  },
  // The row's quiet caption; the buttons take the right side.
  '.cm-ai-actions-label': {
    marginRight: 'auto',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    fontFamily: 'system-ui, sans-serif',
    fontSize: '0.6875rem',
    lineHeight: '1',
    color: 'var(--text2)',
  },
  '.cm-ai-actions button': {
    height: '1.125rem',
    padding: '0 0.375rem',
    font: 'inherit',
    fontFamily: 'system-ui, sans-serif',
    fontSize: '0.6875rem',
    lineHeight: '1',
    color: 'var(--text)',
    cursor: 'pointer',
    background: 'var(--ctl)',
    border: '1px solid var(--ctl-edge)',
    borderRadius: '3px',
  },
  '.cm-ai-actions button:hover': { background: 'var(--hover)' },
  // A touch-size hit area without making the line taller (as the conflict actions do).
  '@media (pointer: coarse), (max-width: 700px)': {
    '.cm-ai-actions button': { position: 'relative' },
    '.cm-ai-actions button::after': {
      position: 'absolute',
      top: '50%',
      right: '-0.375rem',
      left: '-0.375rem',
      height: 'var(--tap)',
      content: "''",
      transform: 'translateY(-50%)',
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
    EditorView.decorations.compute([hunkState, hunkHost, rawMode], decorate),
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
