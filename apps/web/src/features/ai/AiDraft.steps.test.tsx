// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useDataStore, type EditorData } from '../../stores/data';
import { AiDraft, resetAiDraftSession } from './AiDraft';
import { useAiHunks } from './hunkStore';
import { setStyleGuideFetcher } from './styleGuide';
import { anthropicStream, proposalJson } from './stubProvider.testSupport';

const apiRequest = vi.hoisted(() =>
  vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
);
vi.mock('../../services/apiAuth', () => ({ apiRequest }));
vi.mock('../manifest/manifestText', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../manifest/manifestText')>()),
  loadSandboxPerkText: async () => undefined,
  useSandboxPerkText: () => undefined,
}));
vi.mock('../manifest/manifestStats', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../manifest/manifestStats')>()),
  loadManifestStats: async () => undefined,
  useManifestStats: () => undefined,
}));
vi.mock('../compendium/store', () => ({
  useCompendiumStore: { getState: () => ({ data: null, load: async () => undefined }) },
}));

let host: HTMLDivElement;
let root: Root;
let view: EditorView;
/** The page finds an entry's editor only while that entry shows. */
let shown: number;
/** Answers the model's call; undefined until it is asked. */
let reply: ((response: Response) => void) | undefined;
let signal: AbortSignal | null | undefined;

const settle = async () => {
  for (let index = 0; index < 8; index++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
};
/** Steps to `hash`, as the page does: the same place in the header, another entry. */
const show = async (hash: number) => {
  shown = hash;
  act(() =>
    root.render(
      <MemoryRouter>
        <AiDraft
          hash={hash}
          draftKey={String(hash)}
          hasDraft={false}
          globals={{ variables: '', titles: '' }}
          associated={[]}
          compendiumLink={undefined}
          savedCompendiumLink={undefined}
          editor={() => (hash === shown ? view : null)}
        />
      </MemoryRouter>,
    ),
  );
  await settle();
};
const trigger = () => host.querySelector('button')!;
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((element) => element.textContent === name);
const click = async (element: HTMLElement) => {
  act(() => element.click());
  await settle();
};
const instruction = () => document.querySelector<HTMLInputElement>('input[maxlength="200"]');

beforeEach(() => {
  // jsdom measures no text.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  resetAiDraftSession();
  reply = undefined;
  apiRequest.mockReset();
  apiRequest.mockImplementation(async (path, init) => {
    if (path === '/ai/keys')
      return Response.json({
        keys: [
          {
            id: 'k1',
            kind: 'anthropic',
            label: 'Mine',
            baseUrl: '',
            last4: 'abcd',
            defaultModel: '',
            createdAt: '2026-12-01',
          },
        ],
      });
    if (path.endsWith('/models'))
      return Response.json({ data: [{ id: 'claude-opus-5-5', display_name: 'Opus' }] });
    if (path === '/ai/timing') return new Response(null, { status: 204 });
    signal = init?.signal;
    return new Promise((resolve) => (reply = resolve));
  });
  setStyleGuideFetcher(async () => new Response('Guide.'));
  useDataStore.setState({
    data: {
      bundle: { tooltips: {} },
      items: {},
      categories: [],
      aliases: {},
    } as unknown as EditorData,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  view = new EditorView({ doc: 'Old.', parent: document.body });
});
afterEach(() => {
  act(() => root.unmount());
  view.destroy();
  host.remove();
  useAiHunks.setState({ counts: {} });
  useDataStore.setState({ data: null });
  vi.unstubAllGlobals();
});

it('keeps one button while stepping, until it is used', async () => {
  await show(11);
  const first = trigger();
  await show(12);
  await show(13);
  expect(trigger()).toBe(first);
  await click(first);
  expect(instruction()).not.toBeNull();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      instruction(),
      'shorter',
    );
    instruction()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(instruction()!.value).toBe('shorter');
  await show(14);
  expect(trigger()).not.toBe(first);
  expect(instruction()).toBeNull();
  await click(trigger());
  expect(instruction()!.value).toBe('');
});

it('a run and its answer stay with their entry', async () => {
  await show(11);
  await click(trigger());
  await click(button('Run')!);
  expect(trigger().textContent).toBe('Drafting…');
  expect(reply).toBeDefined();
  await show(12);
  expect(signal?.aborted).toBe(true);
  expect(trigger().textContent).toBe('Draft with AI');
  reply!(new Response(anthropicStream({ text: proposalJson('Proposed.') })));
  await settle();
  expect(trigger().textContent).toBe('Draft with AI');
  await click(trigger());
  expect(document.querySelector('[role="status"], [role="alert"]')).toBeNull();
  expect(view.state.doc.toString()).toBe('Old.');
});

it('the changes of one entry, and their open list, do not show on the next', async () => {
  act(() => useAiHunks.setState({ counts: { 11: 2, 12: 1 } }));
  await show(11);
  await click(trigger());
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await show(12);
  expect(trigger().textContent).toBe('1 change');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click(trigger());
  await show(13);
  expect(trigger().textContent).toBe('Draft with AI');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
