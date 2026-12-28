// @vitest-environment jsdom
import { act, createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftStatus, type DraftTimingInfo, timingLine } from './DraftTiming';
import type { Usage } from './adapters';
import type { DraftProgress } from './run';
import { history, redo, undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { rawMode, toggleRaw } from '../editor/symbols';
import { applyProposal, clearHunks, hunkExtensions, hunkHost, hunksOf, jumpToHunk, keepHunks, loadedText, undoHunks } from './hunks';
import { hunkReporter } from './hunkReporter';
import { recordDecisions, startProposal, useAiHunks } from './hunkStore';

describe("DraftTiming", () => {
const usage = (value: Partial<Usage> = {}): Usage => ({
  input: 900,
  output: 3100,
  cacheRead: 0,
  cacheWrite: 0,
  ...value,
});


const run = (value: Partial<DraftTimingInfo> = {}): DraftTimingInfo => ({
  model: 'DeepSeek V4.1 Flash',
  effort: 'Low',
  calls: [{ requestStart: 0, headers: 2800, firstReasoning: 3000, firstAnswer: 34000, end: 43000 }],
  usage: [usage({ reasoning: 2400 })],
  ...value,
});


describe('timingLine', () => {
  it('reports first byte, thinking with reasoning tokens, writing, and the total', () => {
    expect(timingLine(run())).toBe(
      'DeepSeek V4.1 Flash, low: first byte 2.8 s, thinking 31.0 s (2,400 tokens), writing 9.0 s (700 tokens), total 43.0 s',
    );
  });

  it('shows thinking — when the provider sent no reasoning, and no effort for a default', () => {
    expect(
      timingLine(
        run({
          effort: '',
          calls: [{ requestStart: 0, headers: 500, firstAnswer: 800, end: 3100 }],
          usage: [usage({ output: 60, reasoning: undefined })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash: first byte 0.5 s, thinking —, writing 2.3 s (60 tokens), total 3.1 s',
    );
  });

  it('marks unsplit output tokens on writing as including thinking when reasoning ran', () => {
    expect(
      timingLine(
        run({
          calls: [
            { requestStart: 0, headers: 500, firstReasoning: 700, firstAnswer: 2700, end: 3100 },
          ],
          usage: [usage({ output: 60, reasoning: undefined })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash, low: first byte 0.5 s, thinking 2.0 s, writing 0.4 s (60 tokens, includes thinking), total 3.1 s',
    );
  });

  it('reads a long silent wait as hidden thinking when no reasoning delta arrives', () => {
    expect(
      timingLine(
        run({
          calls: [{ requestStart: 0, headers: 1600, firstAnswer: 14100, end: 15500 }],
          usage: [usage({ output: 3538, reasoning: undefined })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash, low: first byte 1.6 s, thinking 12.5 s, writing 1.4 s (3,538 tokens, includes thinking), total 15.5 s',
    );
  });

  it('keeps split reasoning tokens on thinking during a silent wait when reported', () => {
    expect(
      timingLine(
        run({
          calls: [{ requestStart: 0, headers: 1600, firstAnswer: 14100, end: 15500 }],
          usage: [usage({ output: 3538, reasoning: 2900 })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash, low: first byte 1.6 s, thinking 12.5 s (2,900 tokens), writing 1.4 s (638 tokens), total 15.5 s',
    );
  });

  it('adds the repair call as its own duration', () => {
    expect(
      timingLine(
        run({
          calls: [
            { requestStart: 0, headers: 1000, firstAnswer: 2000, end: 4000 },
            { requestStart: 4100, headers: 5000, firstAnswer: 6000, end: 16000 },
          ],
          usage: [usage({ output: 100 }), usage({ output: 120 })],
        }),
      ),
    ).toBe(
      'DeepSeek V4.1 Flash, low: first byte 1.0 s, thinking —, writing 2.0 s (100 tokens), total 4.0 s, + markup fix 11.9 s',
    );
  });

  it('reports a failure before the stream as a total, with both phases missing', () => {
    expect(
      timingLine(
        run({
          calls: [{ requestStart: 0, end: 3200 }],
          usage: [usage({ output: 0 })],
        }),
      ),
    ).toBe('DeepSeek V4.1 Flash, low: thinking —, writing —, total 3.2 s');
  });

  it('has nothing to say for a cancelled run', () => {
    expect(timingLine(run({ calls: [] }))).toBeNull();
  });
});


describe('DraftStatus', () => {
  it('ticks the seconds and names each phase, with only the phase in the live region', () => {
    vi.useFakeTimers();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let now = 0;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const progress: DraftProgress = { repair: false, phase: 'waiting', words: 0 };
    const text = () => host.textContent;
    const tick = (delta: number) => {
      now += delta;
      act(() => vi.advanceTimersByTime(delta));
    };
    act(() => root.render(<DraftStatus progress={progress} startedAt={0} />));
    expect(text()).toBe('Waiting for the provider · 0 s');
    progress.phase = 'thinking';
    tick(1500);
    expect(text()).toBe('Thinking · 1 s');
    expect(host.querySelector('[role=status]')?.textContent).toBe('Thinking');
    progress.phase = 'writing';
    progress.words = 1;
    tick(500);
    expect(text()).toBe('Writing (1 word) · 2 s');
    progress.words = 42;
    tick(500);
    expect(text()).toBe('Writing (42 words) · 2 s');
    expect(host.querySelector('[role=status]')?.textContent).toBe('Writing');
    progress.repair = true;
    tick(500);
    expect(text()).toBe('Fixing markup (second call) · 3 s');
    act(() => root.unmount());
    host.remove();
    clock.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
});

describe("hunks", () => {
let view: EditorView | undefined;

beforeEach(() => {
  // jsdom has no text layout; CodeMirror measures it in the first frame a slow test reaches.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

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
    expect(buttons(v, 'Reject this change')).toHaveLength(2);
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
    expect(buttons(v, 'Reject this change')).toHaveLength(1);
    expect(row!.querySelectorAll('button svg')).toHaveLength(2);
    expect(buttons(v, 'Keep this change')[0]!.title).toBe('Keep this change (Ctrl+Enter)');
    expect(buttons(v, 'Reject this change')[0]!.title).toBe('Reject this change (Ctrl+Shift+Enter)');
  });

  it.each([1, 5, 40])('shows the reason of each of %i changes in its row', (count) => {
    const lines = (word: string) =>
      Array.from({ length: count }, (_, index) => `same ${index}\n${word} ${index}.`).join('\n');
    const { view: v } = editor(lines('old'));
    applyProposal(
      v,
      lines('new'),
      undefined,
      [],
      Array.from({ length: count }, (_, index) => ({ at: `new ${index}.`, why: `Why ${index}` })),
    );
    // Rows below the drawn part of a long text are not in the DOM, so the state is asked too.
    expect(hunks(v).map(({ reason }) => reason)).toEqual(
      Array.from({ length: count }, (_, index) => `Why ${index}`),
    );
    const row = v.dom.querySelector('.cm-ai-actions')!;
    expect(row.getAttribute('aria-label')).toBe(`AI change 1 of ${count}: Why 0`);
    expect(row.querySelector('.cm-ai-actions-label')!.textContent).toBe(`1 of ${count}`);
    expect(row.querySelector('.cm-ai-reason')!.textContent).toBe('Why 0');
  });

  it('keeps a reason with its change through Keep, Reject, and undo', () => {
    const { view: v } = editor(before);
    let other: readonly { why: string }[] = [];
    applyProposal(v, after, (_, matched) => (other = matched.other), [], [
      { at: 'new b', why: 'For b' },
      { at: 'nowhere', why: 'Lost' },
    ]);
    expect(other.map(({ why }) => why)).toEqual(['Lost']);
    const rows = () =>
      [...v.dom.querySelectorAll('.cm-ai-actions')].map((row) => row.getAttribute('aria-label'));
    // A change without a reason has the caption alone.
    expect(rows()).toEqual(['AI change 1 of 2', 'AI change 2 of 2: For b']);
    expect(v.dom.querySelectorAll('.cm-ai-reason')).toHaveLength(1);
    buttons(v, 'Keep this change')[0]!.click();
    expect(rows()).toEqual(['AI change 1 of 1: For b']);
    buttons(v, 'Reject this change')[0]!.click();
    expect(rows()).toEqual([]);
    undo(v);
    undo(v);
    expect(rows()).toEqual(['AI change 1 of 2', 'AI change 2 of 2: For b']);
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
    buttons(v, 'Reject this change')[0]!.click();
    expect(text(v)).toBe('Hits with a long line of old text.');
  });

  it('keeps a removed word apart from the word that replaces it', async () => {
    const { view: v } = editor('Lasts for a long time of 5 second and more.');
    applyProposal(v, 'Lasts for a long time of 5 seconds and more.');
    await Promise.resolve();
    const removed = v.dom.querySelector('.cm-ai-del')!;
    expect(removed.textContent).toBe('second');
    expect(removed.classList.contains('cm-ai-apart')).toBe(true);
    expect(text(v)).toBe('Lasts for a long time of 5 seconds and more.');
  });

  it('adds no gap where the removed words bring their own space', async () => {
    const { view: v } = editor('Hits with a very long line of text here.');
    applyProposal(v, 'Hits with a long line of text here.');
    await Promise.resolve();
    expect(v.dom.querySelector('.cm-ai-del')).not.toBeNull();
    expect(v.dom.querySelector('.cm-ai-apart')).toBeNull();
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
    buttons(v, 'Reject this change')[1]!.click();
    expect(text(v)).toBe('keep 1\nnew a\nkeep 2\nold b\nkeep 3');
    expect(hunks(v)).toHaveLength(1);
    undo(v);
    expect(text(v)).toBe(after);
    expect(hunks(v)).toHaveLength(2);
  });

  it('Keep all and Reject all act on every hunk at once', () => {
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

  it('a removed line shows Keep and Reject on its red block', () => {
    const { view: v } = editor('a\nb\nc');
    applyProposal(v, 'a\nc');
    expect(v.dom.querySelector('.cm-ai-old .cm-ai-actions')).not.toBeNull();
    buttons(v, 'Reject this change')[0]!.click();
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
      ).toEqual(['Keep this change', 'Reject this change']);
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
});
