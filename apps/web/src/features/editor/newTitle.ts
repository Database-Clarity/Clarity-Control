import { isolateHistory, undo } from '@codemirror/commands';
import { ChangeSet, Transaction, type EditorState, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { extractBlocks, markupBlocks, markupCommentContext, validGlobalName } from '@clarity/core';
import { closeLinkEffect, linkEdit, openLinkOf } from './linkFields';
import { findLinks } from './links';
import { fillIn } from './markupInsertion';
import { resolveIn, type ReferenceHost } from './referenceActions';
import { blockBehindStops, clearStops, leaveStop, stopsField } from './suggest/stops';

/**
 * A new title for this tooltip, made in the title's popover (NewTitleFields.tsx): its name, its
 * note, and the block `title Name (…)` that holds the note.
 */

const blockOpen = /^(?:title [A-z0-9 ]+|export .+|enhanced|catalyst|exotic perk) \(/gm;
const sectionOpen = /^(?:enhanced|catalyst|exotic perk) \(/gm;

/** Where a block opens that finds no `)`, and so takes in all that follows; -1 without one. */
function neverClosed(text: string, opener: RegExp): number {
  const end = [...markupBlocks(text, opener)].at(-1)?.to ?? 0;
  const open = text.slice(end).search(opener);
  return open < 0 ? -1 : end + open;
}

/**
 * Where a new title block goes: after the last title block, else at the end of the text, never in
 * another block or a comment. Null when a block that is never closed would take it in.
 */
export function titleBlockPlace(text: string): { at: number; before: string } | null {
  const { text: clean, offsets, comments } = markupCommentContext(text);
  const blocks = [...markupBlocks(clean, blockOpen)];
  // One that holds the next one's opening line has taken that one's `)`.
  if (blocks.some(({ from, to }) => clean.slice(from + 1, to).search(blockOpen) >= 0)) return null;
  // The renderer reads the sections before it takes the comments out.
  const section = neverClosed(text, sectionOpen);
  const last = blocks.filter(({ from }) => clean.startsWith('title ', from)).pop();
  if (!last) {
    if (section >= 0 || neverClosed(clean, blockOpen) >= 0) return null;
    const newlines = /\n*$/.exec(text)![0].length;
    return { at: text.length, before: text.trim() ? '\n'.repeat(Math.max(0, 2 - newlines)) : '' };
  }
  const close = offsets[last.to - 1]! + 1;
  const lineEnd = text.indexOf('\n', close);
  let at = lineEnd < 0 ? text.length : lineEnd;
  // A comment that starts behind the `)` and runs on over the line's end.
  for (const { from, to } of comments) {
    const end = text[to - 1] === '\n' ? to - 1 : to;
    if (from < at && at < end) at = end;
  }
  if (section >= 0 && section < at) return null;
  // Text right under the last block stays right under this one: no blank line comes into it.
  return { at, before: /^\n[^\n]/.test(text.slice(at)) ? '\n' : '\n\n' };
}

/** The words as far as a title's name can hold them. */
export function titleNameFrom(words: string): string {
  return words
    .replace(/<[^>]*>|\$\{[^}]*\}?|#\{?\w+\}?/g, ' ')
    .normalize('NFKD')
    .replace(/[\p{M}'’]/gu, '')
    .replace(/[^A-Za-z0-9_]+/g, ' ')
    .replace(/\w*title\w*/gi, '')
    .replace(/ +/g, ' ')
    .trim();
}

/** The name as it is written: spaces around it and double ones are no part of it. */
export const writtenName = (name: string) => name.trim().replace(/\s+/g, ' ');

/** Why a new title cannot have this name, or null. */
export function titleNameProblem(name: string, doc: string, host: ReferenceHost): string | null {
  if (!name) return 'Give the title a name.';
  if (/title/i.test(name)) return 'A name cannot hold the word “title”.';
  if (!validGlobalName('titles', name))
    return 'A name can hold the letters A to Z, digits, _, and spaces.';
  // What a reference holds until its title is chosen (linkFields.ts).
  if (name === 'Name') return 'This name is reserved. Use another one.';
  const known = resolveIn({ kind: 'title', name }, doc, host);
  if (known.status !== 'missing' && known.scope !== 'local')
    return `There is already a global title named ${name}.`;
  // An imported text can bring titles along.
  const read = markupCommentContext(fillIn(doc, host.globals).text).text;
  return known.status !== 'missing' || Object.hasOwn(extractBlocks(read, 'title'), name)
    ? `This tooltip already has a title named ${name}.`
    : null;
}

/** The note as it is written: empty lines around it are no part of it. */
export const writtenNote = (note: string) => note.replace(/^(?:[^\S\n]*\n)+|\s+$/g, '');

/** Why a title's block cannot hold this note, or null. */
export function titleNoteProblem(note: string): string | null {
  if (/^\) *$/m.test(note)) return 'A line that is only ) would end the note there.';
  if (/^(?:(?:enhanced|catalyst|exotic perk) \(|export .*\(|title .+\( *$)/m.test(note))
    return 'A note cannot hold another block.';
  if (/^ *\/\/| \/\/|\/\*|\*\//m.test(note)) return 'A note cannot hold a comment (// or /*).';
  return null;
}

/**
 * The undo steps back to the text before the insertion that opened the fields, and the change that
 * does all of them again; null when they do not lead there.
 */
function backTo(state: EditorState, before: Text) {
  const steps: Transaction[] = [];
  let back = ChangeSet.empty(state.doc.length);
  let at = state;
  const dispatch = (step: Transaction) => {
    steps.push(step);
    back = back.compose(step.changes);
    at = step.state;
  };
  while (!at.doc.eq(before)) {
    if (steps.length > 50 || !undo({ state: at, dispatch })) return null;
  }
  return { steps, state: at, again: back.invert(state.doc) };
}

/**
 * Writes the title's block and points the open reference at it, as one step to undo: with a
 * reference that was just inserted, that step holds the insertion too. The caret goes after the
 * reference, or with `inNote` to the end of the note in the block.
 */
export function createTitle(view: EditorView, name: string, note: string, inNote = false): boolean {
  const { state } = view;
  const open = openLinkOf(state);
  const place = titleBlockPlace(state.doc.toString());
  if (!open || !place || state.readOnly) return false;
  const inserted = open.before && backTo(state, open.before);
  const titles = [open.link];
  // Words across lines were given one reference a line. The others hold what they came with
  // (`Name`) when this one's title was changed since.
  inserted?.again.iterChangedRanges((_from, _to, from, to) => {
    for (const link of findLinks(state.sliceDoc(from, to), from))
      if (
        link.name === 'title' &&
        link.from !== open.link.from &&
        ['Name', state.sliceDoc(open.link.target.from, open.link.target.to)].includes(
          state.sliceDoc(link.target.from, link.target.to),
        )
      )
        titles.push(link);
  });
  const written = `${place.before}title ${name} (\n${note}`;
  const changes = state.changes([
    ...titles.map(({ target }) => ({ ...target, insert: name })),
    { from: place.at, insert: `${written}\n)` },
  ]);
  const caret = inNote
    ? changes.mapPos(place.at, -1) + written.length
    : changes.mapPos(open.link.to, -1);
  // The other fields of a snippet come next.
  const stepping = !inNote && !!state.field(stopsField, false);
  const from = inserted?.state ?? state;
  view.dispatch([
    ...(inserted?.steps ?? []),
    from.update({
      changes: inserted ? inserted.again.compose(changes) : changes,
      effects: stepping
        ? blockBehindStops.of(changes.mapPos(place.at, -1))
        : [closeLinkEffect, clearStops.of(null)],
      ...(!stepping && { selection: { anchor: caret }, scrollIntoView: true }),
      annotations: [Transaction.userEvent.of(linkEdit), isolateHistory.of('full')],
    }),
  ]);
  if (!stepping || !leaveStop(view)) view.focus();
  return true;
}
