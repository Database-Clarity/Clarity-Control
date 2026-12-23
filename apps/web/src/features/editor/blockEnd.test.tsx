// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { editorData } from '../../services/save/fixtures.testSupport';
import { validateChanges } from '../../services/save/validation';
import { blockEndIssues, blockEndMessage } from './blockEnd';
import { ClarityEditor } from './ClarityEditor';

/** The text after every issue's own fix, last first. */
const fixed = (text: string) =>
  blockEndIssues(text).reduceRight(
    (all, { from, to, fix }) => all.slice(0, from) + fix + all.slice(to),
    text,
  );

describe('text after the ) of an enhanced block', () => {
  it.each([
    ['enhanced (\nTen\n) more', 'enhanced (\nTen\n)\nmore'],
    ['enhanced (\nTen\n)more\nAfter', 'enhanced (\nTen\n)\nmore\nAfter'],
    ['enhanced (\nTen\n)  ', 'enhanced (\nTen\n)'],
    ['enhanced (\nA\n) x\nenhanced (\nB\n) y', 'enhanced (\nA\n)\nx\nenhanced (\nB\n)\ny'],
  ])('%j is moved to its own line', (text, result) => {
    expect(fixed(text)).toBe(result);
    expect(blockEndIssues(result)).toEqual([]);
  });

  it.each([
    'enhanced (\nTen\n)\nmore',
    // The block still ends, at the next ) of its own line.
    'enhanced (\n) x\nTen\n)',
    '// enhanced (\nTen\n) more',
    'Plain\n) more',
  ])('%j is no issue', (text) => expect(blockEndIssues(text)).toEqual([]));

  it('is a warning in the save review, so it never blocks', () => {
    const data = editorData();
    const base = data.bundle.tooltips[123]!;
    const next = {
      ...base,
      text: { ...base.text, en: { ...base.text.en!, text: 'Base\nenhanced (\nTen\n) more' } },
    };
    expect(validateChanges([{ hash: 123, base, next }], data)).toContainEqual(
      expect.objectContaining({
        hash: 123,
        lang: 'en',
        severity: 'warning',
        message: blockEndMessage,
      }),
    );
  });
});

describe('the editor', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('lists it as an issue and fixes it in one undo step', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const broken = 'Base\nenhanced (\nTen\n) more';
    const Page = () => {
      const [value, setValue] = useState(broken);
      return (
        <ClarityEditor
          value={value}
          lang="en"
          tooltipHash={10}
          globals={{ variables: '', titles: '' }}
          onChange={setValue}
        />
      );
    };
    await act(async () => root.render(<Page />));
    await vi.waitFor(() =>
      act(async () => expect(host.querySelector('[data-status-issues]')).not.toBeNull()),
    );
    await act(async () => host.querySelector<HTMLElement>('[data-status-issues]')!.click());
    const fix = [...host.querySelectorAll<HTMLButtonElement>('#editor-panel-issues button')].find(
      (button) => button.textContent === 'Move it to its own line',
    )!;
    await act(async () => fix.click());
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    expect(view.state.doc.toString()).toBe('Base\nenhanced (\nTen\n)\nmore');
    await act(async () => void undo(view));
    expect(view.state.doc.toString()).toBe(broken);
    await act(async () => root.unmount());
  });
});
