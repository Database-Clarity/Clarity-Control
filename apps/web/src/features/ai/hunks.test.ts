// @vitest-environment jsdom
import { history, redo, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { act, createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rawMode, toggleRaw } from '../editor/symbols';
import {
  applyProposal,
  clearHunks,
  hunkExtensions,
  hunkHost,
  hunksOf,
  jumpToHunk,
  keepHunks,
  loadedText,
  undoHunks,
} from './hunks';
import { hunkReporter } from './hunkReporter';
import { recordDecisions, startProposal, useAiHunks } from './hunkStore';

let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  view?.dom.remove();
  view = undefined;
});

function editor(
  doc: string,
  options: { readOnly?: boolean; raw?: boolean; reporter?: boolean } = {},
) {
  view = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        ...(options.reporter ? [hunkReporter] : []),
        hunkExtensions(),
        hunkHost.of({
          ...(options.reporter ? { onDecided: recordDecisions } : {}),
        }),
        rawMode.init(() => options.raw ?? false),
        EditorState.readOnly.of(options.readOnly ?? false),
      ],
    }),
  });
  document.body.append(view.dom);
  return { view };
}

const text = (v: EditorView) => v.state.doc.toString();
const hunks = (v: EditorView) => hunksOf(v.state).hunks;
const key = (v: EditorView, init: KeyboardEventInit) =>
  runScopeHandlers(v, new KeyboardEvent('keydown', init), 'editor');
const buttons = (v: EditorView, label: string) =>
  [...v.dom.querySelectorAll<HTMLButtonElement>('.cm-ai-actions button')].filter(
    (button) => button.getAttribute('aria-label') === label,
  );

const before = 'keep 1\nold a\nkeep 2\nold b\nkeep 3';
const after = 'keep 1\nnew a\nkeep 2\nnew b\nkeep 3';

describe('AI hunks', () => {
  it('puts a proposal for an empty tooltip in place as one hunk with no old lines', () => {
    const { view: v } = editor('');
    expect(applyProposal(v, 'line one\nline two')).toBe(true);
    expect(text(v)).toBe('line one\nline two');
    expect(hunks(v)).toHaveLength(1);
    expect(v.dom.querySelector('.cm-ai-old')).toBeNull();
    expect(v.dom.querySelectorAll('.cm-ai-new')).toHaveLength(2);
  });

  it('shows each replaced line above its new line, outside the text', async () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    await Promise.resolve();
    expect(text(v)).toBe(after);
    expect(hunks(v)).toHaveLength(2);
    const old = [...v.dom.querySelectorAll('.cm-ai-old-line')].map((line) => line.textContent);
    expect(old).toEqual(['old a', 'old b']);
    expect(buttons(v, 'Keep this change')).toHaveLength(2);
    expect(buttons(v, 'Undo this change')).toHaveLength(2);
  });

  it('draws the old lines as the editor does, and raw mode shows the markup', async () => {
    const { view: v } = editor('Hits with <solar Scorch /> and <arc/>.\nkeep');
    applyProposal(v, 'Hits with fire.\nkeep');
    await Promise.resolve();
    const old = () => v.dom.querySelector('.cm-ai-old')!;
    expect(old().textContent).not.toContain('<solar');
    expect(old().textContent).not.toContain('<arc/>');
    expect(old().textContent).toContain('Scorch');
    expect(old().querySelector('[data-symbol="solar"]')).not.toBeNull();
    expect(old().querySelector('[data-symbol="arc"]')).not.toBeNull();
    v.dispatch({ effects: toggleRaw.of(true) });
    expect(old().textContent).toContain('<solar Scorch />');
    expect(old().querySelector('[data-symbol]')).toBeNull();
    v.dispatch({ effects: toggleRaw.of(false) });
    await Promise.resolve();
    expect(old().querySelector('[data-symbol="solar"]')).not.toBeNull();
  });

  it('puts every action row above the change, never inside a text line', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    expect(v.dom.querySelectorAll('.cm-ai-actions')).toHaveLength(2);
    expect(v.dom.querySelectorAll('.cm-line .cm-ai-actions')).toHaveLength(0);
  });

  it('a hunk with no old lines still gets its action row above the new lines', () => {
    const { view: v } = editor('');
    applyProposal(v, 'line one\nline two');
    const row = v.dom.querySelector('.cm-ai-actions');
    expect(row).not.toBeNull();
    expect(row!.closest('.cm-line')).toBeNull();
    expect(row!.textContent).toContain('AI change 1 of 1');
    expect(buttons(v, 'Keep this change')).toHaveLength(1);
    expect(buttons(v, 'Undo this change')).toHaveLength(1);
    expect(row!.querySelectorAll('button svg')).toHaveLength(2);
    expect(buttons(v, 'Keep this change')[0]!.title).toBe('Keep this change (Ctrl+Enter)');
    expect(buttons(v, 'Undo this change')[0]!.title).toBe('Undo this change (Ctrl+Shift+Enter)');
  });

  it('washes every line of a multi-paragraph draft, blank lines included', async () => {
    const { view: v } = editor('');
    applyProposal(v, 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.');
    await Promise.resolve();
    expect(hunks(v)).toHaveLength(1);
    expect(v.dom.querySelectorAll('.cm-line.cm-ai-new')).toHaveLength(5);
    expect(v.dom.querySelectorAll('.cm-ai-actions')).toHaveLength(1);
  });

  it('washes every line of a multi-paragraph rewrite, blank lines included', async () => {
    const { view: v } = editor('Old paragraph.\n\nOld second paragraph.');
    applyProposal(v, 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.');
    await Promise.resolve();
    expect(hunks(v)).toHaveLength(1);
    expect(v.dom.querySelectorAll('.cm-line.cm-ai-new')).toHaveLength(5);
    expect(v.dom.querySelectorAll('.cm-ai-actions')).toHaveLength(1);
  });

  it('washes every line of a multi-paragraph append, blank lines included', async () => {
    const { view: v } = editor('Old line.');
    applyProposal(v, 'Old line.\n\nFirst paragraph.\n\nSecond paragraph.');
    await Promise.resolve();
    expect(hunks(v)).toHaveLength(1);
    expect(v.dom.querySelectorAll('.cm-line.cm-ai-new')).toHaveLength(4);
  });

  it('draws a small edit inside its line: added words in the text, removed words read-only', async () => {
    const { view: v } = editor('Hits with a long line of old text.');
    applyProposal(v, 'Hits with a long line of new text.');
    await Promise.resolve();
    expect(v.dom.querySelector('.cm-ai-old')).toBeNull();
    expect(v.dom.querySelectorAll('.cm-line.cm-ai-new')).toHaveLength(0);
    expect(v.dom.querySelector('.cm-ai-del')?.textContent).toBe('old');
    expect(v.dom.querySelector('.cm-ai-ins')?.textContent).toBe('new');
    expect(text(v)).toBe('Hits with a long line of new text.');
    expect(v.dom.querySelectorAll('.cm-ai-actions')).toHaveLength(1);
    buttons(v, 'Undo this change')[0]!.click();
    expect(text(v)).toBe('Hits with a long line of old text.');
  });

  it('marks small edits on each changed line inside the line', () => {
    const { view: v } = editor('One long line here.\nAnother long line here.');
    applyProposal(v, 'One long line changed here.\nAnother long line changed here.');
    expect(v.dom.querySelector('.cm-ai-old')).toBeNull();
    expect(v.dom.querySelectorAll('.cm-ai-ins')).toHaveLength(2);
  });

  it('draws the removed words as the editor does, and raw mode shows the markup', async () => {
    const { view: v } = editor('Hits with <solar Scorch /> and <arc/>.');
    applyProposal(v, 'Hits with <solar Scorch /> and <void/>.');
    await Promise.resolve();
    const removed = () => v.dom.querySelector('.cm-ai-del')!;
    expect(removed().textContent).not.toContain('<arc');
    expect(removed().querySelector('[data-symbol="arc"]')).not.toBeNull();
    v.dispatch({ effects: toggleRaw.of(true) });
    await Promise.resolve();
    expect(removed().textContent).toContain('<arc/>');
    expect(removed().querySelector('[data-symbol]')).toBeNull();
    v.dispatch({ effects: toggleRaw.of(false) });
    await Promise.resolve();
    expect(removed().querySelector('[data-symbol="arc"]')).not.toBeNull();
  });

  it('shows a heavy rewrite as the old line above the new line', async () => {
    const { view: v } = editor('Old second line.');
    applyProposal(v, 'Completely different wording now.');
    await Promise.resolve();
    expect(v.dom.querySelector('.cm-ai-old')?.textContent).toContain('Old second line.');
    expect(v.dom.querySelectorAll('.cm-line.cm-ai-new')).toHaveLength(1);
  });

  it('keeps an unchanged blank line between small edits plain, with no red block', async () => {
    const { view: v } = editor('Hits with old text.\n\nHits with old text.');
    applyProposal(v, 'Hits with new text.\n\nHits with new text.');
    await Promise.resolve();
    expect(hunks(v)).toHaveLength(1);
    expect(v.dom.querySelector('.cm-ai-old')).toBeNull();
    expect(v.dom.querySelectorAll('.cm-ai-del')).toHaveLength(2);
    expect(v.dom.querySelectorAll('.cm-ai-ins')).toHaveLength(2);
    expect(v.dom.querySelectorAll('.cm-line.cm-ai-new')).toHaveLength(0);
  });

  it('marks a blank line that gains text as added words, not a replaced line', async () => {
    const { view: v } = editor('Old text.\n\nOld text.');
    applyProposal(v, 'New text.\nMiddle line here.\nOld text.');
    await Promise.resolve();
    expect(hunks(v)).toHaveLength(1);
    expect(v.dom.querySelector('.cm-ai-old')).toBeNull();
    expect(v.dom.querySelector('.cm-ai-del')?.textContent).toBe('Old');
    expect(v.dom.querySelectorAll('.cm-ai-ins')).toHaveLength(2);
  });

  it('marks a small line inside and blocks a rewritten line in the same hunk', async () => {
    const { view: v } = editor('A long line with one small edit here.\nTotally old wording now.');
    applyProposal(v, 'A long line with one tiny edit here.\nCompletely different wording now.');
    await Promise.resolve();
    expect(hunks(v)).toHaveLength(1);
    expect(v.dom.querySelector('.cm-ai-del')?.textContent).toBe('small');
    expect(v.dom.querySelector('.cm-ai-ins')?.textContent).toBe('tiny');
    expect(v.dom.querySelectorAll('.cm-line.cm-ai-new')).toHaveLength(1);
    const block = v.dom.querySelector('.cm-ai-old');
    expect(block?.textContent).toContain('Totally old wording now.');
    expect(block?.textContent).not.toContain('A long line');
    expect(v.dom.querySelectorAll('.cm-ai-actions')).toHaveLength(1);
  });

  it('Keep leaves the text and drops the hunk; Ctrl+Z brings the hunk back', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    buttons(v, 'Keep this change')[0]!.click();
    expect(text(v)).toBe(after);
    expect(hunks(v)).toHaveLength(1);
    undo(v);
    expect(text(v)).toBe(after);
    expect(hunks(v)).toHaveLength(2);
    redo(v);
    expect(hunks(v)).toHaveLength(1);
  });

  it('Undo puts the old line back; Ctrl+Z restores the new line and its hunk', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    buttons(v, 'Undo this change')[1]!.click();
    expect(text(v)).toBe('keep 1\nnew a\nkeep 2\nold b\nkeep 3');
    expect(hunks(v)).toHaveLength(1);
    undo(v);
    expect(text(v)).toBe(after);
    expect(hunks(v)).toHaveLength(2);
  });

  it('Keep all and Undo all act on every hunk at once', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    undoHunks(v);
    expect(text(v)).toBe(before);
    expect(hunks(v)).toHaveLength(0);
    undo(v);
    keepHunks(v);
    expect(text(v)).toBe(after);
    expect(hunks(v)).toHaveLength(0);
  });

  it('undoing the proposal itself removes its text and its hunks in one step', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    undo(v);
    expect(text(v)).toBe(before);
    expect(hunks(v)).toHaveLength(0);
  });

  it('F8 and Shift+F8 move between hunks, wrapping round', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    const second = hunks(v)[1]!;
    expect(key(v, { key: 'F8' })).toBe(true);
    expect(v.state.selection.main.head).toBe(second.from);
    expect(hunksOf(v.state).active).toBe(1);
    key(v, { key: 'F8' });
    expect(hunksOf(v.state).active).toBe(0);
    key(v, { key: 'F8', shiftKey: true });
    expect(hunksOf(v.state).active).toBe(1);
  });

  it('Ctrl+Enter keeps and Ctrl+Shift+Enter undoes the hunk at the caret, and nothing outside one', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    v.dispatch({ selection: { anchor: 2 } });
    expect(key(v, { key: 'Enter', ctrlKey: true })).toBe(false);
    v.dispatch({ selection: { anchor: hunks(v)[0]!.from + 1 } });
    expect(key(v, { key: 'Enter', ctrlKey: true })).toBe(true);
    expect(hunks(v)).toHaveLength(1);
    v.dispatch({ selection: { anchor: hunks(v)[0]!.from + 1 } });
    expect(key(v, { key: 'Enter', ctrlKey: true, shiftKey: true })).toBe(true);
    expect(text(v)).toBe('keep 1\nnew a\nkeep 2\nold b\nkeep 3');
  });

  it('typing inside a hunk stays part of it, and Undo still restores the old line', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    const first = hunks(v)[0]!;
    v.dispatch({ changes: { from: first.from + 3, insert: 'XYZ' } });
    expect(hunks(v)[0]!.to).toBe(first.to + 3);
    undoHunks(v, [first.id]);
    expect(text(v)).toBe('keep 1\nold a\nkeep 2\nnew b\nkeep 3');
  });

  it('a hunk at the end of the text keeps its old lines above the new ones', async () => {
    const { view: v } = editor('a\nb');
    applyProposal(v, 'a\nc\nd');
    await Promise.resolve();
    expect([...v.dom.querySelectorAll('.cm-ai-old-line')].map((l) => l.textContent)).toEqual(['b']);
    undoHunks(v);
    expect(text(v)).toBe('a\nb');
  });

  it('dropping the last line, or the last lines, makes a hunk at the end that Undo restores', () => {
    for (const [doc, proposal] of [
      ['k1\ngone', 'k1'],
      ['k1\ngone\nalso gone', 'k1'],
    ] as const) {
      const { view: v } = editor(doc);
      expect(applyProposal(v, proposal)).toBe(true);
      expect(text(v)).toBe(proposal);
      expect(hunks(v)).toHaveLength(1);
      expect(v.state.selection.main.head).toBeLessThanOrEqual(v.state.doc.length);
      undoHunks(v);
      expect(text(v)).toBe(doc);
      v.destroy();
      v.dom.remove();
    }
    view = undefined;
  });

  it('a removed line shows Keep and Undo on its red block', () => {
    const { view: v } = editor('a\nb\nc');
    applyProposal(v, 'a\nc');
    expect(v.dom.querySelector('.cm-ai-old .cm-ai-actions')).not.toBeNull();
    buttons(v, 'Undo this change')[0]!.click();
    expect(text(v)).toBe('a\nb\nc');
  });

  it('loading another text clears the hunks and keeps the text as it is', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    const loadsBefore = loadedText(v.state);
    v.dispatch({ effects: clearHunks.of(null) });
    expect(loadedText(v.state)).toBe(loadsBefore + 1);
    expect(hunks(v)).toHaveLength(0);
    expect(text(v)).toBe(after);
    expect(v.dom.querySelector('.cm-ai-old, .cm-ai-new')).toBeNull();
  });

  it('every change gets the same action row, with the note control ahead of keep and undo', () => {
    const { view: v } = editor(before);
    applyProposal(v, after);
    const rows = [...v.dom.querySelectorAll('.cm-ai-actions')];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.querySelector('.cm-ai-note')).not.toBeNull();
      expect([...row.querySelectorAll('button')].map((button) => button.textContent)).toEqual([
        '',
        '',
      ]);
      expect(
        [...row.querySelectorAll('button')].map((button) => button.getAttribute('aria-label')),
      ).toEqual(['Keep this change', 'Undo this change']);
    }
  });

  it('does nothing in a read-only editor or when the proposal is the same text', () => {
    expect(applyProposal(editor(before, { readOnly: true }).view, after)).toBe(false);
    view!.destroy();
    view!.dom.remove();
    const { view: v } = editor(before);
    expect(applyProposal(v, before)).toBe(false);
  });

  it('jumping with no hunks is not handled, so the key falls through', () => {
    const { view: v } = editor(before);
    expect(jumpToHunk(v, 1)).toBe(false);
  });

  it('keeps a kept fate through undo and redo, so Save can still archive it', () => {
    useAiHunks.setState({ counts: {}, sessions: {} });
    const { view: v } = editor(before, { reporter: true });
    applyProposal(v, after, (applied) =>
      startProposal(123, {
        model: 'claude-sonnet-5-5',
        guideSha: 'a'.repeat(40),
        proposed: after,
        changes: applied.map((hunk) => ({ id: hunk.id, old: hunk.old, new: hunk.next })),
      }),
    );
    keepHunks(v);
    const decisions = () =>
      Object.values(useAiHunks.getState().sessions[123]![0]!.changes).map(
        (change) => change.decision,
      );
    expect(decisions()).toEqual(['kept', 'kept']);
    undo(v);
    expect(decisions()).toEqual([undefined, undefined]);
    redo(v);
    expect(decisions()).toEqual(['kept', 'kept']);
  });

  it('closing the editor during a React commit unmounts its drawn widgets without a warning', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    function Editor() {
      useEffect(() => {
        const { view: v } = editor('Hits with <arc/> here.\nold line here');
        applyProposal(v, 'Hits with <void/> here.\ncompletely different words');
        view = undefined;
        return () => v.destroy();
      }, []);
      return null;
    }
    await act(async () => root.render(createElement(Editor)));
    await act(async () => root.unmount());
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
    vi.unstubAllGlobals();
    host.remove();
  });
});
