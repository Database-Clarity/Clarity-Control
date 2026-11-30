// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@codemirror/view';
import { expect, it, vi } from 'vitest';
import { ClarityEditor } from '../editor/ClarityEditor';

vi.mock('./useTermList', () => {
  const list = {
    id: 'fr:digit-names',
    lang: 'fr',
    terms: [
      { en: 'BXR-55 Battler', kind: 'name', official: ['Combattant BXR-55'], matchCase: true },
      { en: 'Jolt', kind: 'keyword', official: ['Secousse'] },
      { en: '55', kind: 'glossary', official: ['cinquante-cinq'] },
    ],
  };
  return { useTermList: () => list };
});

it('offers a digit-bearing name from English markup and inserts it at the translation selection', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const scrollIntoView = HTMLElement.prototype.scrollIntoView;
  const getClientRects = Range.prototype.getClientRects;
  HTMLElement.prototype.scrollIntoView = () => {};
  Range.prototype.getClientRects = () => Array<DOMRect>() as unknown as DOMRectList;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <ClarityEditor
          value="Avec cette arme."
          lang="fr"
          sourceText="Use <bold BXR-55 Battler /> for 55 seconds. Jolt2 is a longer word."
          terms
          globals={{ variables: '', titles: '' }}
          tooltipHash={10}
          onChange={() => {}}
        />,
      ),
    );
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    act(() => view.dispatch({ selection: { anchor: 5, head: 15 } }));
    act(() => host.querySelector<HTMLButtonElement>('[data-status-terms]')!.click());

    const options = host.querySelectorAll('[role="option"]');
    expect([...options].map((option) => option.querySelector('[lang="en"]')?.textContent)).toEqual([
      'BXR-55 Battler',
    ]);
    act(() => options[0]!.querySelector('button')!.click());
    expect(view.state.doc.toString()).toBe('Avec Combattant BXR-55.');
  } finally {
    act(() => root.unmount());
    host.remove();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    Range.prototype.getClientRects = getClientRects;
    vi.unstubAllGlobals();
  }
});
