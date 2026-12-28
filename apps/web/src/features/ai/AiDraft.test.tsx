// @vitest-environment jsdom
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDataStore, type EditorData } from '../../stores/data';
import { useUnsavedWork } from '../../stores/leaveGuard';
import { ClarityEditor } from '../editor/ClarityEditor';
import type { CompendiumLink } from '@clarity/core';
import { pendingCell } from '../../services/pendingCopy';
import { useCompendiumStore } from '../compendium/store';
import { AiDraft, resetAiDraftSession } from './AiDraft';
import { applyProposal, clearHunks } from './hunks';
import { useAiHunks } from './hunkStore';
import { useAiNotes } from './notes';
import { setStyleGuideFetcher } from './styleGuide';
import { anthropicStream, errorResponse, proposalJson } from './stubProvider.testSupport';

const apiRequest = vi.hoisted(() =>
  vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
);
vi.mock('../../services/apiAuth', () => ({ apiRequest }));
// The popover's own placement is tested elsewhere: here its content is always shown.
vi.mock('../../ui/Popover', () => ({
  Popover: ({
    trigger,
    triggerLabel,
    children,
  }: {
    trigger: ReactNode;
    triggerLabel?: string;
    children: ReactNode | ((close: () => void) => ReactNode);
  }) => (
    <div data-popover>
      <span data-trigger aria-label={triggerLabel}>
        {trigger}
      </span>
      {typeof children === 'function' ? children(() => undefined) : children}
    </div>
  ),
}));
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
vi.mock('../compendium/store', async () => {
  const { create } = await import('zustand');
  return {
    useCompendiumStore: create(() => ({
      data: null,
      loading: false,
      load: async () => undefined,
    })),
  };
});

const HASH = 1399216;
const globals = { variables: '', titles: '' };
let host: HTMLDivElement;
let root: Root;

function Harness({
  initial,
  link,
  saved = link,
}: {
  initial: string;
  link?: CompendiumLink;
  saved?: CompendiumLink;
}) {
  const [value, setValue] = useState(initial);
  return (
    <MemoryRouter initialEntries={[`/t/${HASH}`]}>
      <AiDraft
        hash={HASH}
        draftKey={String(HASH)}
        hasDraft={value !== initial}
        globals={globals}
        associated={[]}
        compendiumLink={link}
        savedCompendiumLink={saved}
        editor={() => {
          const dom = host.querySelector<HTMLElement>('.cm-editor');
          return dom && EditorView.findFromDOM(dom);
        }}
      />
      <ClarityEditor
        value={value}
        lang="en"
        globals={globals}
        tooltipHash={HASH}
        onChange={setValue}
      />
    </MemoryRouter>
  );
}

const settle = async () => {
  for (let index = 0; index < 8; index++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
};
const button = (name: string) =>
  [...host.querySelectorAll('button')].find(
    (element) => element.getAttribute('aria-label') === name || element.textContent === name,
  );
const notesPanel = () => host.querySelector<HTMLElement>('#editor-panel-notes');
const editorText = () =>
  EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!.state.doc.toString();

/** The stub relay: one Anthropic key, one model, and the replies given, in order. */
function relay(...replies: (Parameters<typeof anthropicStream>[0] | Response)[]) {
  apiRequest.mockImplementation(async (path) => {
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
          // A row the Worker cannot decrypt: Settings shows it, Draft skips it.
          { id: 'k9', unreadable: true },
        ],
      });
    if (path.endsWith('/models'))
      return Response.json({
        data: [{ id: 'claude-opus-5-5', display_name: '<img src=x onerror=alert(1)> Opus' }],
      });
    if (path === '/ai/timing') return new Response(null, { status: 204 });
    const reply = replies.shift();
    if (!reply) throw new Error('unexpected call');
    return reply instanceof Response ? reply : new Response(anthropicStream(reply));
  });
}

async function mount(initial = '', link?: CompendiumLink) {
  act(() => root.render(<Harness initial={initial} link={link} />));
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom measures no text: the editor's measuring pass gets empty rectangles.
  const createRange = document.createRange.bind(document);
  vi.spyOn(document, 'createRange').mockImplementation(() => {
    const range = createRange();
    range.getClientRects = () => [] as unknown as DOMRectList;
    range.getBoundingClientRect = () => new DOMRect();
    return range;
  });
  resetAiDraftSession();
  apiRequest.mockReset();
  setStyleGuideFetcher(async () => new Response('# Guide\n- Short.'));
  useDataStore.setState({
    data: {
      items: { [HASH]: { hash: HASH, name: 'Whisper of Chains', categoryId: 'x', icon: '' } },
      aliases: {},
      categories: [],
      bundle: { tooltips: {}, sourceCommit: 'abc' },
    } as unknown as EditorData,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setStyleGuideFetcher();
  useAiHunks.setState({ counts: {}, sessions: {} });
  useAiNotes.setState({ byHash: {} });
  useCompendiumStore.setState({ data: null, loading: false });
  useDataStore.setState({ status: 'idle', copies: 'ready' });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Draft with AI', () => {
  it('stays off with a plain message while the style guide is missing, and calls no model', async () => {
    setStyleGuideFetcher(async () => new Response('', { status: 404 }));
    relay();
    await mount();
    expect(host.textContent).toContain('Style guide not set up yet.');
    expect(button('Run')).toBeUndefined();
    expect(apiRequest).not.toHaveBeenCalled();
  });

  it('drafts an empty tooltip into hunks, waits for a decision, and Keep all keeps the text', async () => {
    relay({
      text: proposalJson('Grants damage resistance.\nLasts 5 seconds.', {
        reasons: [
          { at: 'damage resistance', why: 'From the <b>cell</b>.' },
          { at: 'not in the text', why: 'Fits no change.' },
        ],
        doubts: ['Two durations.'],
        comment: '<b>Check</b> it',
      }),
    });
    await mount();
    // One usable key: no key picker (the unreadable row is skipped).
    expect(host.textContent).not.toContain('Key');
    // Model names from the provider are plain text.
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('<img src=x onerror=alert(1)> Opus');
    act(() => button('Run')!.click());
    await settle();
    expect(editorText()).toBe('Grants damage resistance.\nLasts 5 seconds.');
    expect(host.querySelectorAll('.cm-ai-new')).toHaveLength(2);
    // The header's one control is now the count (the text does not move for it).
    expect(host.querySelector('[data-trigger]')?.textContent).toBe('1 change');
    expect(button('Next change')).toBeDefined();
    // Notes are plain text too.
    expect(host.querySelector('b')).toBeNull();
    expect(notesPanel()).toBeNull();
    act(() => button('⚠ AI notes, 1 doubt')!.click());
    const notes = notesPanel()!.textContent;
    for (const words of ['<b>Check</b> it', 'Two durations.', 'From the <b>cell</b>.'])
      expect(notes).toContain(words);
    expect(notes).toContain('Other reasonsFits no change.');
    expect(host.querySelector('b')).toBeNull();
    // The reason stands at its change.
    expect(host.querySelector('.cm-ai-reason')?.textContent).toBe('From the <b>cell</b>.');
    // Another run, and leaving the entry, wait for the decision.
    expect(button('Run')).toBeUndefined();
    expect(host.textContent).toContain('Decide the AI change first');
    expect(useUnsavedWork.getState().work?.refusal?.title).toBe('Decide the AI changes first');
    act(() => button('Keep all changes')!.click());
    expect(host.querySelector('.cm-ai-new')).toBeNull();
    expect(editorText()).toBe('Grants damage resistance.\nLasts 5 seconds.');
    await settle();
    expect(useUnsavedWork.getState().work).toBeNull();
    expect(host.querySelector('[data-trigger]')?.textContent).toBe('Draft with AI');
    expect(button('Run')!.disabled).toBe(false);
  });

  it('rewrites a line as an edit inside it, and Reject all puts it back', async () => {
    relay({ text: proposalJson('Keep this line.\nNew second line.') });
    await mount('Keep this line.\nOld second line.');
    act(() => button('Run')!.click());
    await settle();
    expect(host.querySelector('.cm-ai-old')).toBeNull();
    expect(host.querySelector('.cm-ai-del')?.textContent).toBe('Old');
    expect(host.querySelector('.cm-ai-ins')?.textContent).toBe('New');
    act(() => button('Reject all changes')!.click());
    expect(editorText()).toBe('Keep this line.\nOld second line.');
  });

  it.each([
    [true, 99, '99 changes', null],
    [true, 100, '99+', '100 changes'],
    [false, 100, '100 changes', null],
  ])('fits its count in the button (phone: %s, %i changes)', async (phone, count, shown, name) => {
    vi.stubGlobal('matchMedia', () => ({
      matches: phone,
      addEventListener() {},
      removeEventListener() {},
    }));
    await mount('A line.');
    act(() => useAiHunks.setState({ counts: { [HASH]: count } }));
    const trigger = host.querySelector('[data-trigger]')!;
    expect(trigger.textContent).toBe(shown);
    expect(trigger.getAttribute('aria-label')).toBe(name);
  });

  it('asks for minimal changes by default and a rewrite only with the toggle', async () => {
    relay({ text: proposalJson('Old.') }, { text: proposalJson('Old.') });
    await mount('Old.');
    const sent = () =>
      apiRequest.mock.calls
        .filter(([path]) => /\/messages(?:\?|$)/.test(path))
        .map(([, init]) => String(init!.body));
    act(() => button('Run')!.click());
    await settle();
    expect(sent()[0]).toContain('change the current text as little as possible');
    act(() => host.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    act(() => button('Run')!.click());
    await settle();
    expect(sent()[1]).toContain('improve the current text so it explains this entry fully');
  });

  it('waits for the Compendium, so that the request has the cell now and as last saved', async () => {
    const cell = (text: string) => ({ plain: text, runs: [{ text }] });
    relay({ text: proposalJson('Old.') });
    act(() => useCompendiumStore.setState({ loading: true }));
    await mount('Old.', {
      gid: '1',
      rowKey: 'Whisper',
      snapshot: cell('Lasts 5 s.'),
      snapshotAt: '2026-12-01T00:00:00Z',
    });
    const sent = () => apiRequest.mock.calls.filter(([path]) => /\/messages(?:\?|$)/.test(path));
    act(() => button('Run')!.click());
    await settle();
    expect(sent()).toHaveLength(0);
    act(() => button('Cancel')!.click());
    await settle();
    act(() => button('Run')!.click());
    await settle();
    const row = { name: 'Whisper', nameNorm: 'whisper', rowIndex: 4, cell: cell('Lasts 12 s.') };
    act(() =>
      useCompendiumStore.setState({
        loading: false,
        data: { fetchedAt: '2026-12-28T00:00:00Z', tabs: [{ gid: '1', name: 'Tab', rows: [row] }] },
      }),
    );
    await settle();
    expect(sent()).toHaveLength(1);
    const { messages } = JSON.parse(String(sent()[0]![1]!.body)) as {
      messages: { content: string }[];
    };
    expect(messages[0]!.content).toContain('- Lasts 5 s.\n+ Lasts 12 s.');
  });

  it('waits for the saved copies, and sends the ones that a reload of the data brought', async () => {
    const link = (snapshot: CompendiumLink['snapshot']): CompendiumLink => ({
      gid: '1',
      rowKey: 'Whisper',
      snapshot,
      snapshotAt: '2026-12-01T00:00:00Z',
    });
    relay({ text: proposalJson('Old.') });
    act(() => useDataStore.setState({ status: 'ready', copies: 'loading' }));
    await mount('Old.', link(pendingCell('x')));
    const sent = () => apiRequest.mock.calls.filter(([path]) => /\/messages(?:\?|$)/.test(path));
    act(() => button('Run')!.click());
    await settle();
    expect(sent()).toHaveLength(0);
    const loaded = link({ plain: 'Lasts 5 s.', runs: [{ text: 'Lasts 5 s.' }] });
    act(() => {
      root.render(<Harness initial="Old." link={loaded} />);
      useDataStore.setState({ copies: 'ready' });
    });
    await settle();
    expect(sent()).toHaveLength(1);
    const { messages } = JSON.parse(String(sent()[0]![1]!.body)) as {
      messages: { content: string }[];
    };
    expect(messages[0]!.content).toContain(
      '<compendium_cell_at_last_save>\nLasts 5 s.\n</compendium_cell_at_last_save>',
    );
  });

  it('asks no model when other AI changes came in during the wait', async () => {
    relay();
    act(() => useCompendiumStore.setState({ loading: true }));
    const cell = { plain: 'Cell.', runs: [{ text: 'Cell.' }] };
    await mount('Old.', {
      gid: '1',
      rowKey: 'Whisper',
      snapshot: cell,
      snapshotAt: '2026-12-01T00:00:00Z',
    });
    act(() => button('Run')!.click());
    await settle();
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    act(() => void applyProposal(view, 'New.', () => undefined));
    act(() => useCompendiumStore.setState({ loading: false }));
    await settle();
    expect(apiRequest.mock.calls.some(([path]) => /\/messages(?:\?|$)/.test(path))).toBe(false);
  });

  it('shows what the model said when it proposed no changes, until the next run', async () => {
    relay(
      {
        text: proposalJson('Old.', {
          reasons: [{ at: 'Old', why: 'Fits the cell.' }],
          doubts: ['Two durations.'],
          comment: 'It is right.',
        }),
      },
      { text: proposalJson('Old.') },
    );
    await mount('Old.');
    act(() => button('Run')!.click());
    await settle();
    expect(host.textContent).toContain('The model proposed no changes.');
    act(() => button('⚠ AI notes, 1 doubt')!.click());
    for (const words of ['It is right.', 'Two durations.', 'Fits the cell.', 'no changes'])
      expect(notesPanel()!.textContent).toContain(words);
    act(() => button('Run')!.click());
    await settle();
    expect(host.textContent).toContain('The model proposed no changes.');
    expect(notesPanel()!.textContent).not.toContain('It is right.');
  });

  it('keeps AI notes open through the decisions, with each reason as a way to its change', async () => {
    const old = 'One 1.\n\nTwo 2.\n\nThree 3.\n\nEnd.';
    relay({
      text: proposalJson('One 10.\n\nTwo 20.\n\nThree 30.\n\nEnd.', {
        reasons: [
          { at: '10.', why: 'Times ten.' },
          { at: '20.', why: 'The cell says 20.' },
          { at: '30.', why: 'Times ten.' },
        ],
        comment: 'Ten times\nas much.',
      }),
    });
    await mount(old);
    expect(host.querySelector('[data-status-notes]')).toBeNull();
    act(() => button('Run')!.click());
    await settle();
    const item = () => host.querySelector<HTMLButtonElement>('[data-status-notes]')!;
    expect(item().getAttribute('aria-label')).toBe('AI notes');
    expect(item().nextElementSibling?.textContent).toBe('Ten times');
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    const press = (target: Element, key: string, ctrlKey = false) =>
      act(
        () =>
          void target.dispatchEvent(
            new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true }),
          ),
      );
    view.focus();
    press(view.contentDOM, 'k', true);
    press(view.contentDOM, 'a');
    expect(document.activeElement).toBe(notesPanel());
    // Esc from inside goes back to the text.
    press(notesPanel()!, 'Escape');
    expect(notesPanel()).toBeNull();
    expect(view.hasFocus).toBe(true);

    act(() => item().click());
    const reasons = () => [...notesPanel()!.querySelectorAll<HTMLButtonElement>('li button')];
    expect(reasons().map((reason) => reason.textContent)).toEqual([
      'Times ten. 2 changes',
      'The cell says 20.',
    ]);
    const line = () => view.state.doc.lineAt(view.state.selection.main.head).text;
    act(() => reasons()[1]!.click());
    expect(line()).toBe('Two 20.');
    const decide = (name: string) => act(() => button(name)!.click());
    decide('Keep this change');
    act(() => reasons()[0]!.click());
    expect(line()).toBe('Three 30.');
    decide('Reject this change');
    expect(reasons().map((reason) => reason.disabled)).toEqual([false, true]);
    decide('Keep this change');
    expect(reasons().map((reason) => reason.disabled)).toEqual([true, true]);
    expect(notesPanel()!.textContent).toContain('Given to the model');
    // Without its notes the panel closes, and the next draft's stay closed.
    act(() => useAiNotes.setState({ byHash: {} }));
    expect(notesPanel()).toBeNull();
  });

  it('says how many doubts there are', async () => {
    relay({ text: proposalJson('New.', { doubts: ['One.', 'Two.'] }) });
    await mount('Old.');
    act(() => button('Run')!.click());
    await settle();
    const item = host.querySelector('[data-status-notes]')!;
    expect(item.getAttribute('aria-label')).toBe('AI notes, 2 doubts');
    expect(item.getAttribute('data-severity')).toBe('warning');
  });

  it('offers no rewrite of an empty entry', async () => {
    relay();
    await mount(' \n');
    expect(button('Run')).toBeDefined();
    expect(host.textContent).not.toContain('Rewrite the text');
  });

  it('a reply that only drops the last line becomes one change, and the run ends', async () => {
    relay({ text: proposalJson('Keep this line.') });
    await mount('Keep this line.\nGone line.');
    act(() => button('Run')!.click());
    await settle();
    expect(editorText()).toBe('Keep this line.');
    expect(host.querySelector('.cm-ai-old')?.textContent).toContain('Gone line.');
    expect(host.textContent).not.toContain('Drafting…');
    act(() => button('Reject all changes')!.click());
    expect(editorText()).toBe('Keep this line.\nGone line.');
  });

  it('repairs invalid markup once and refuses with the issues when it stays invalid', async () => {
    relay(
      { text: proposalJson('import main from 999') },
      { text: proposalJson('import main from 998') },
    );
    await mount('Old.');
    act(() => button('Run')!.click());
    await settle();
    expect(host.textContent).toContain("The model's text failed markup checks.");
    expect(button('Copy text')).toBeDefined();
    expect(editorText()).toBe('Old.');
    expect(apiRequest.mock.calls.filter(([path]) => /\/messages(?:\?|$)/.test(path))).toHaveLength(
      2,
    );
    // The repaired run still posts exactly once, with both calls and the repair flag.
    const timing = apiRequest.mock.calls.filter(([path]) => path === '/ai/timing');
    expect(timing).toHaveLength(1);
    const report = JSON.parse(String(timing[0]![1]!.body)) as {
      outcome: string;
      repaired: boolean;
      calls: unknown[];
    };
    expect(report).toMatchObject({ outcome: 'invalid', repaired: true });
    expect(report.calls).toHaveLength(2);
  });

  it('a rejected key says so and points to Settings, and leaves the text alone', async () => {
    relay(errorResponse(401, { error: { message: 'invalid x-api-key' } }));
    await mount('Old.');
    act(() => button('Run')!.click());
    await settle();
    expect(host.textContent).toContain('Anthropic rejected the key.');
    expect(host.querySelector('a[href="/settings"]')?.textContent).toBe('Open Settings');
    expect(editorText()).toBe('Old.');
    // A failed run's timing stays under its failure.
    expect(host.textContent).toMatch(/Opus, medium: thinking —, writing —, total \d+\.\d s/);
  });

  it('shows the live phase while the provider is silent, then the run timing', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    relay();
    const base = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path, init) => {
      if (!/\/messages(?:\?|$)/.test(path)) return base(path, init);
      await held;
      return new Response(anthropicStream({ text: proposalJson('Proposed.') }));
    });
    await mount('Old.');
    act(() => button('Run')!.click());
    await settle();
    expect(host.textContent).toContain('Waiting for the provider');
    release();
    await settle();
    expect(host.textContent).not.toContain('Waiting for the provider');
    // The successful run's line sits in AI notes.
    act(() => button('AI notes')!.click());
    expect(host.textContent).toMatch(/Opus, medium: first byte \d+\.\d s/);
    expect(host.textContent).toMatch(/total \d+\.\d s/);
  });

  it('sends one timing report to the server after a finished run', async () => {
    relay({ text: proposalJson('Proposed.') });
    await mount('Old.');
    act(() => button('Run')!.click());
    await settle();
    const timing = apiRequest.mock.calls.filter(([path]) => path === '/ai/timing');
    expect(timing).toHaveLength(1);
    const init = timing[0]![1]!;
    expect(init).toMatchObject({ method: 'POST', keepalive: true });
    expect(JSON.parse(String(init.body))).toMatchObject({
      provider: 'anthropic',
      preset: 'Anthropic',
      model: 'claude-opus-5-5',
      effort: 'medium',
      outcome: 'ok',
      repaired: false,
      hash: HASH,
    });
  });

  it('reports a failed run once by its failure kind', async () => {
    relay(errorResponse(401, { error: { message: 'invalid x-api-key' } }));
    await mount('Old.');
    act(() => button('Run')!.click());
    await settle();
    const timing = apiRequest.mock.calls.filter(([path]) => path === '/ai/timing');
    expect(timing).toHaveLength(1);
    expect(JSON.parse(String(timing[0]![1]!.body))).toMatchObject({
      outcome: 'rejected',
      repaired: false,
    });
  });

  it('a cancelled run sends no timing report', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    relay();
    const base = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path, init) => {
      if (!/\/messages(?:\?|$)/.test(path)) return base(path, init);
      await held;
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return new Response(anthropicStream({ text: proposalJson('Proposed.') }));
    });
    await mount('Old.');
    act(() => button('Run')!.click());
    await settle();
    act(() => button('Cancel')!.click());
    release();
    await settle();
    expect(apiRequest.mock.calls.filter(([path]) => path === '/ai/timing')).toHaveLength(0);
  });

  it('drops a reply when another text was loaded while the model worked', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    relay();
    const base = apiRequest.getMockImplementation()!;
    apiRequest.mockImplementation(async (path, init) => {
      if (!/\/messages(?:\?|$)/.test(path)) return base(path, init);
      await held;
      return new Response(anthropicStream({ text: proposalJson('Proposed.') }));
    });
    await mount('Old.');
    act(() => button('Run')!.click());
    await settle();
    const view = EditorView.findFromDOM(host.querySelector<HTMLElement>('.cm-editor')!)!;
    // What a load does (ClarityEditor's document load): new text, hunks cleared.
    act(() =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: 'Reloaded.' },
        effects: clearHunks.of(null),
      }),
    );
    release();
    await settle();
    expect(host.textContent).toContain('The text was replaced while the model worked.');
    expect(host.querySelector('.cm-ai-new')).toBeNull();
  });

  it('without a saved key it says so and links to Settings', async () => {
    apiRequest.mockImplementation(async () => Response.json({ keys: [] }));
    await mount();
    expect(host.textContent).toContain('No AI key saved.');
    expect(host.querySelector('a[href="/settings"]')).not.toBeNull();
  });
});
