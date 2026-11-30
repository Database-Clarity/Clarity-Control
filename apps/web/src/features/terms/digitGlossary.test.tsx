// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { expect, it, vi } from 'vitest';
import { ClarityEditor } from '../editor/ClarityEditor';

vi.mock('./useTermList', async () => {
  const { mergeGlossary } = await import('./termList');
  const en = 'Helm of Saint-14';
  const list = mergeGlossary(
    undefined,
    {
      v: 1,
      lang: 'de',
      terms: {
        [en.toLowerCase()]: {
          en,
          term: 'Helm des 14. Heiligen',
          updatedAt: '2026-11-30T00:00:00Z',
          updatedBy: 'translator',
        },
      },
    },
    'review',
  );
  return { useTermList: () => list };
});

const globals = { variables: '', titles: '' };
function Translation() {
  const [value, setValue] = useState('Mit diesem Helm.');
  return (
    <ClarityEditor
      value={value}
      onChange={setValue}
      lang="de"
      sourceText="Use <bold Helm of Saint-14 />."
      terms
      globals={globals}
      tooltipHash={2379536009}
    />
  );
}

it('clears the Missing warning when inserting a digit-bearing glossary translation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const scrollIntoView = HTMLElement.prototype.scrollIntoView;
  const getClientRects = Range.prototype.getClientRects;
  HTMLElement.prototype.scrollIntoView = () => {};
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Translation />));
    const status = () => host.querySelector<HTMLButtonElement>('[data-status-terms]')!;
    await act(async () => status().click());
    const row = host.querySelector('[role="option"]');
    expect(row?.textContent).toContain('Helm of Saint-14');
    expect(row?.getAttribute('data-missing')).toBe('true');
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    await act(async () => view.dispatch({ selection: { anchor: 4, head: 15 } }));
    await act(async () => row!.querySelector('button')!.click());
    expect(view.state.doc.toString()).toBe('Mit Helm des 14. Heiligen.');
    expect(status().dataset.severity).toBeUndefined();
  } finally {
    act(() => root.unmount());
    host.remove();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    Range.prototype.getClientRects = getClientRects;
    vi.unstubAllGlobals();
  }
});
