import {
  markupCommentContext,
  markupEmpty,
  numberBlockOpen,
  type Association,
} from '@clarity/core';
import { invertedEffects, isolateHistory } from '@codemirror/commands';
import { Annotation, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export const variableDefinition = /^var [a-zA-Z0-9]+ = .+/;

export interface DraftReferences {
  entries: readonly Association[];
  add: boolean;
  owner: symbol;
}

const changeDraftReferences = StateEffect.define<
  | { add: true; entries: readonly Association[]; owner?: symbol }
  | { add: false; entries: readonly Association[]; redo: readonly Association[]; owner: symbol }
>();
const appendedDraftReferences = Annotation.define<DraftReferences>();

/** The associations the latest loaded draft added, for undoing that draft completely. */
const loadedReferences = StateField.define<
  (DraftReferences & { redo: readonly Association[] }) | null
>({
  create: () => null,
  update(value, transaction) {
    const change = draftReferencesEffect(transaction);
    if (!change) return value;
    const appended = change.add && transaction.annotation(appendedDraftReferences);
    return appended ? { ...appended, redo: change.entries } : null;
  },
});

/** Takes the latest loaded draft's associations out again; ones changed since then stay. */
export function removeDraftReferences(state: EditorState): StateEffect<unknown>[] {
  const loaded = state.field(loadedReferences, false);
  return loaded?.entries.length ? [changeDraftReferences.of({ ...loaded, add: false })] : [];
}

export function draftReferenceHistory(
  resolveAdds: (entries: readonly Association[]) => readonly Association[],
) {
  return [
    loadedReferences,
    // Undo and Redo bypass transaction filters. Resolve membership before history inverts the edit.
    EditorState.transactionExtender.of((transaction) => {
      const change = draftReferencesEffect(transaction);
      return change?.add
        ? {
            annotations: appendedDraftReferences.of({
              add: true,
              entries: resolveAdds(change.entries),
              // Brought back by Undo or Redo: still the same draft's, so its own Undo takes them out.
              owner: change.owner ?? Symbol(),
            }),
          }
        : null;
    }),
    invertedEffects.of((transaction) => {
      const change = draftReferencesEffect(transaction);
      if (!change) return [];
      if (!change.add)
        return [
          changeDraftReferences.of({ add: true, entries: change.redo, owner: change.owner }),
        ];
      const appended = transaction.annotation(appendedDraftReferences);
      return appended
        ? [changeDraftReferences.of({ ...appended, add: false, redo: change.entries })]
        : [];
    }),
  ];
}

function draftReferencesEffect(transaction: Transaction) {
  for (const effect of transaction.effects)
    if (effect.is(changeDraftReferences)) return effect.value;
}

export function draftReferencesIn(
  transactions: readonly Transaction[],
): DraftReferences | undefined {
  for (const transaction of transactions) {
    const change = draftReferencesEffect(transaction);
    if (change) return change.add ? transaction.annotation(appendedDraftReferences) : change;
  }
}

/** Adds a draft's associations with the edit that carries this effect (Undo removes them again). */
export const addDraftReferences = (entries: readonly Association[] = []) =>
  changeDraftReferences.of({ entries, add: true });

/** Use the ordinary editor transaction and draft pipeline, with a dedicated Undo step. */
export function replaceDraftBody(
  view: EditorView,
  text: string,
  expected = view.state.doc,
  references: readonly Association[] = [],
): boolean {
  if (view.state.readOnly || view.state.doc !== expected || view.state.sliceDoc() === text)
    return false;
  view.dispatch({
    changes: { from: 0, to: expected.length, insert: text },
    selection: { anchor: 0 },
    effects: references.length ? addDraftReferences(references) : [],
    annotations: [isolateHistory.of('full'), Transaction.userEvent.of('input.paste')],
    scrollIntoView: true,
  });
  return true;
}

/** Keep definitions and block/table scaffolding at their original document scope. */
export function englishStructure(text: string): string {
  const { text: source } = /\/\/|\/\*|\r/.test(text) ? markupCommentContext(text) : { text };
  const lines: string[] = [];
  const blocks: string[] = [];
  let table = false;
  for (const line of source.split('\n')) {
    const trimmed = line.trim();
    if (numberBlockOpen.test(trimmed)) {
      if (trimmed === 'enhanced (') {
        let start = lines.length;
        while (start > 0 && variableDefinition.test(lines[start - 1]!.trim())) start--;
        if (start === 0 || lines[start - 1]?.trim()) lines.splice(start, 0, '');
      }
      blocks.push(trimmed);
      lines.push(line);
    } else if (trimmed === ')' && blocks.length) {
      blocks.pop();
      lines.push(line);
    } else if (/^< table\b[^>]*>$/.test(trimmed)) {
      table = true;
      lines.push(line);
    } else if (table && trimmed === '<$>') {
      table = false;
      lines.push(line);
    } else if (table && trimmed.includes('|')) {
      const rowStyles = markupEmpty
        .map((name) => `<${name}/>`)
        .filter((marker) => line.includes(marker));
      const cells = [...line.matchAll(/\|[bchr\d-]*/g)].map(([marker]) => marker);
      lines.push([...rowStyles, ...cells].join(' '));
    } else if (variableDefinition.test(trimmed) || /^import\s/.test(trimmed)) {
      lines.push(line);
    } else if (blocks.at(-1) === 'enhanced (' && /^(?:<enhanced\s*\/>|#e\b)/.test(trimmed)) {
      lines.push('<enhanced/>');
    } else {
      lines.push('');
    }
  }
  return lines.join('\n').trimEnd();
}
