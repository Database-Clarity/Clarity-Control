// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RightPane, RightPaneHeader, RightPaneTabsContext, usePaneTabsWidth } from './RightPane';

it('measures a cold tab list through its observer without reading geometry during commit', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let resize: (width: number) => void = () => {};
  class Observer {
    constructor(private notify: ResizeObserverCallback) {}
    observe(target: Element) {
      resize = (width) =>
        this.notify(
          [
            {
              target,
              borderBoxSize: [{ inlineSize: width, blockSize: 28 }],
              contentRect: new DOMRect(0, 0, width, 28),
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ],
          this,
        );
    }
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);

  function Pane() {
    const body = useRef<HTMLDivElement>(null);
    const width = usePaneTabsWidth(body);
    return (
      <RightPane label="Compendium" header={<RightPaneHeader title="Compendium" />} bodyRef={body}>
        <output>{width}</output>
      </RightPane>
    );
  }

  try {
    act(() =>
      root.render(
        <RightPaneTabsContext.Provider
          value={{
            label: 'Right pane',
            tabs: [
              { id: 'compendium', label: 'Compendium' },
              { id: 'reports', label: 'Reports' },
            ],
            active: 'compendium',
            onSelect: () => {},
          }}
        >
          <Pane />
        </RightPaneTabsContext.Provider>,
      ),
    );
    expect(geometry).not.toHaveBeenCalled();
    act(() => resize(140));
    expect(host.querySelector('output')?.textContent).toBe('140');
    act(() => resize(155));
    expect(host.querySelector('output')?.textContent).toBe('155');
  } finally {
    act(() => root.unmount());
    host.remove();
    geometry.mockRestore();
    vi.unstubAllGlobals();
  }
});
