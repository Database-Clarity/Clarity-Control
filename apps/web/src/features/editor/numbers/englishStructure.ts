import { markupCommentContext, markupEmpty, numberBlockOpen } from '@clarity/core';
import { isolateHistory } from '@codemirror/commands';
import { Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export const variableDefinition = /^var [a-zA-Z0-9]+ = .+/;

/** Use the ordinary editor transaction and draft pipeline, with a dedicated Undo step. */
export function replaceDraftBody(
  view: EditorView,
  text: string,
  expected = view.state.doc,
): boolean {
  if (view.state.readOnly || view.state.doc !== expected || view.state.sliceDoc() === text)
    return false;
  view.dispatch({
    changes: { from: 0, to: expected.length, insert: text },
    selection: { anchor: 0 },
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
