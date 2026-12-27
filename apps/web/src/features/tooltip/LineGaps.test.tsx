// @vitest-environment jsdom
import { act } from 'react-dom/test-utils';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { EditorData } from '../../stores/data';
import type { LineGap } from '../translations/parity';
import { LineGapsControl } from './LineGaps';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const data = { aliases: {}, bundle: { tooltips: {} } } as unknown as EditorData;
const gap: LineGap = { change: 'removed', name: 'Burn', label: '#Burn', use: 'variables' };
const open = (text: string, behind = false) => {
  act(() =>
    root.render(
      <LineGapsControl
        gaps={[gap]}
        behind={behind}
        inEnglish={false}
        text={text}
        data={data}
        view={() => null}
      />,
    ),
  );
  const buttons = () => [...document.querySelectorAll('button')];
  act(() =>
    buttons()
      .find(({ textContent }) => textContent === 'Show')!
      .click(),
  );
  return buttons()
    .map(({ textContent }) => textContent!)
    .filter((label) => label.startsWith('Line'));
};

it('goes straight to a single use', () => {
  expect(open('Macht #Burn Schaden.')).toEqual([]);
});

it('lists the words around each use, so two on one line differ', () => {
  expect(open('Ein langer Satz mit dem Wert #Burn und danach noch einmal #Burn.\n#Burn')).toEqual([
    'Line 1…mit dem Wert #Burn und danach noch einmal #Burn.',
    'Line 1…noch einmal #Burn.',
    'Line 2#Burn',
  ]);
});

it('says when the English text changed too', () => {
  expect(open('Macht #Burn Schaden.', true)).toHaveLength(1);
  expect(document.body.textContent).toContain('English changed since this translation');
});
