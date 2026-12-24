// @vitest-environment jsdom
import { act, useEffect, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { guidedFixture } from '../../../test/guided-fixture';
import type { ReviewProposal } from './rapidReview';
import { useProposals } from './useProposals';

type Proposals = Map<number, ReviewProposal>;
const session = vi.hoisted(() => ({
  proposals: undefined as Promise<unknown> | undefined,
  currentProposals: undefined as unknown,
}));
vi.mock('./matchingSession', () => ({
  matchingSession: () => session,
  peekMatchingSession: () => session,
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: ReturnType<typeof createRoot> | undefined;
afterEach(() => act(async () => root?.unmount()));

/** The Compendium tab's part that waits for the matcher; `arrive` is the moment it has answered. */
function waiting() {
  const proposals: Proposals = new Map();
  let resolve!: (value: Proposals) => void;
  session.currentProposals = undefined;
  session.proposals = new Promise((done) => (resolve = done));
  const { editor, source } = guidedFixture();
  const shown: { now?: ReturnType<typeof useProposals>; resize?: (width: number) => void } = {};
  const heard = vi.fn();
  function Tab({ onLayout }: { onLayout?: () => void }) {
    const [, setWidth] = useState(384);
    shown.resize = setWidth;
    shown.now = useProposals(editor, source);
    const { loading } = shown.now;
    useEffect(() => {
      if (!loading) heard();
    }, [loading]);
    useLayoutEffect(() => onLayout?.(), [onLayout]);
    return null;
  }
  root = createRoot(document.createElement('div'));
  const arrive = () => {
    session.currentProposals = proposals;
    resolve(proposals);
  };
  return { Tab, shown, heard, proposals, arrive };
}

it('shows proposals that arrive between the render and its effect', async () => {
  const { Tab, shown, proposals, arrive } = waiting();
  await act(async () => root!.render(<Tab onLayout={arrive} />));
  expect(shown.now).toMatchObject({ loading: false, proposals });
});

it('tells what waits for the proposals, also after a render that changes nothing', async () => {
  const { Tab, shown, heard, arrive } = waiting();
  await act(async () => root!.render(<Tab />));
  expect(shown.now!.loading).toBe(true);
  await act(async () => {
    arrive();
    flushSync(() => {
      shown.resize!(400);
      shown.resize!(384);
    });
  });
  expect(shown.now!.loading).toBe(false);
  expect(heard).toHaveBeenCalledOnce();
});
