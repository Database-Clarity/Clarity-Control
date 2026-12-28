// @vitest-environment jsdom
import { act, createElement, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import type { CompendiumCell } from '@clarity/core';
import { projectCompendiumDiff } from './compendiumDiffProjection';
import { usePreparedPaneDiff } from './usePreparedPaneDiff';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cell = (plain: string): CompendiumCell => ({ plain, runs: [{ text: plain }] });
let answer: () => void;
class DiffWorker {
  onmessage?: (event: { data: unknown }) => void;
  postMessage({
    id,
    before,
    after,
  }: {
    id: number;
    before: CompendiumCell;
    after: CompendiumCell;
  }) {
    answer = () => this.onmessage?.({ data: { id, lines: projectCompendiumDiff(before, after) } });
  }
  terminate() {}
}

let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => {
  act(() => root?.unmount());
  vi.unstubAllGlobals();
});

it('tells the pane that a diff is ready, also after a render that changes nothing', async () => {
  vi.stubGlobal('Worker', DiffWorker);
  const before = cell('Saved');
  const after = cell('Current');
  const shown = vi.fn();
  let resize!: (width: number) => void;
  function Pane() {
    const [, setWidth] = useState(384);
    resize = setWidth;
    const { pending } = usePreparedPaneDiff(before, after, 'changes');
    useEffect(() => {
      if (!pending) shown();
    }, [pending]);
    return createElement('output', { 'aria-busy': pending });
  }
  const host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root!.render(createElement(Pane)));
  expect(shown).not.toHaveBeenCalled();
  await act(async () => {
    // The diff arrives, and before the pane hears of it the pane is measured at the same width:
    // React renders and, unless it hears of the diff, finds no change and drops that render.
    answer();
    flushSync(() => {
      resize(400);
      resize(384);
    });
  });
  expect(host.firstElementChild?.getAttribute('aria-busy')).toBe('false');
  expect(shown).toHaveBeenCalledOnce();
});
