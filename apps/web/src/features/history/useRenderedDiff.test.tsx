// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RenderedWordDiff } from './RenderedWordDiff';
import { RawBody, RenderedDiffView } from './DiffView';
import { compareDiffOutput, presentDiff, variantGlobals, renderedDiff } from './renderedDiff';
import { editorData, english } from '../../services/save/fixtures.testSupport';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { analyzeSourceOnly } from './sourceOnlyChanges';
import type { RenderedDiffRequest } from './renderedDiff.worker';
const settleWorker = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(210);
  });

it('leaves a Raw line alone when only a break was added after it', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const rows = () =>
    [...host.querySelectorAll('[data-raw-body] > *')].map((row) => row.hasAttribute('data-same'));
  try {
    await act(async () => root.render(<RawBody before="First" after={'First\nSecond'} />));
    expect(rows()).toEqual([true, false]);
    expect(host.querySelector('ins')?.textContent).toBe('Second');
    // An added empty line still shows as a new line.
    await act(async () => root.render(<RawBody before={'A\nB'} after={'A\n\nB'} />));
    expect(rows().filter((same) => !same)).toHaveLength(1);
    // A real split is a change to the line.
    await act(async () => root.render(<RawBody before="One Two" after={'One\nTwo'} />));
    expect(rows()[0]).toBe(false);
    for (const split of ['One \nTwo', 'One\n Two']) {
      await act(async () => root.render(<RawBody before="One Two" after={split} />));
      expect(rows()[0]).toBe(false);
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('puts a Raw deletion in the visible single side and keeps its mark in compact mode', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<RawBody before="Removed text" after="" />));
    expect(host.querySelector('[data-single] > :first-child')?.hasAttribute('data-empty')).toBe(
      true,
    );
    expect(host.querySelector('[data-single] > :last-child code')?.textContent).toBe(
      'Removed text',
    );
    await act(async () => root.render(<RawBody before="Removed markup" after="" compact />));
    expect(host.querySelector('[data-single]')).toBeNull();
    expect(host.querySelector('del')?.textContent).toBe('Removed markup');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ['new Enhanced-only text', '', 'enhanced (\nOnly Enhanced\n)', '', 'Only Enhanced'],
  ['removed Enhanced-only text', 'enhanced (\nOnly Enhanced\n)', '', '', 'Only Enhanced'],
  ['new paired text', '', '{{Base version}{Enhanced version}}', 'Base version', 'Enhanced version'],
  [
    'removed paired text',
    '{{Base version}{Enhanced version}}',
    '',
    'Base version',
    'Enhanced version',
  ],
])(
  'shows each one-sided variant in its own section for %s',
  async (_case, before, after, base, enhanced) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const globals = { variables: '', titles: '', imports: {} };
    const result = {
      ...presentDiff(renderedDiff(before, after, globals)),
      output: compareDiffOutput(before, after, globals),
      enhanced: presentDiff(renderedDiff(before, after, variantGlobals(globals, true))),
    };
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          <RenderedDiffView
            before={before}
            after={after}
            lang="en"
            hash={3}
            beforeLabel="Before"
            afterLabel="After"
            result={result}
            busy={false}
            sourceAnalysis={undefined}
            sourceUnavailable={false}
          />,
        ),
      );
      expect(host.querySelector('[data-rendered-body]')?.textContent).toBe(
        'Base' + base + 'Enhanced' + enhanced,
      );
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);

it('keeps an Enhanced line even when it repeats the marks on a different Base line', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const before = 'Damage is 10%.\nenhanced (\nBonus is 10%.\n)';
  const after = 'Damage is 20%.\nenhanced (\nBonus is 20%.\n)';
  const globals = { variables: '', titles: '', imports: {} };
  const result = {
    ...presentDiff(renderedDiff(before, after, globals)),
    output: compareDiffOutput(before, after, globals),
    enhanced: presentDiff(renderedDiff(before, after, variantGlobals(globals, true))),
  };
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <RenderedDiffView
          before={before}
          after={after}
          lang="en"
          hash={3}
          beforeLabel="Before"
          afterLabel="After"
          result={result}
          busy={false}
          sourceAnalysis={undefined}
          sourceUnavailable={false}
        />,
      ),
    );
    expect(host.textContent).toContain('Enhanced also changes');
    expect(host.textContent).toContain('Bonus');
    expect(host.textContent?.match(/Damage is/g)).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('keeps both Base notes reachable alongside a wording change', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const before = 'Sticky Bombs attach on impact.\nDrains targets.';
  const after =
    'Sticky Bombs attach on impact.\n// Independent note one\n// Independent note two\nWeakens targets.';
  const globals = { variables: '', titles: '', imports: {} };
  const diff = renderedDiff(before, after, globals);
  const sourceAnalysis = analyzeSourceOnly(before, after, globals, diff);
  const result = { ...presentDiff(diff), output: compareDiffOutput(before, after, globals) };
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <RenderedDiffView
          before={before}
          after={after}
          lang="en"
          hash={3}
          beforeLabel="Before"
          afterLabel="After"
          result={result}
          busy={false}
          sourceAnalysis={sourceAnalysis}
          sourceUnavailable={false}
        />,
      ),
    );
    expect(host.querySelector('[data-rendered-body] del')?.textContent).toBe('Drains');
    expect(host.querySelector('[data-rendered-body] ins')?.textContent).toBe('Weakens');

    const markers = host.querySelectorAll<HTMLButtonElement>('[data-source-change] button');
    expect(markers).toHaveLength(2);
    expect(markers[0].closest('[data-same]')?.textContent).toContain(
      'Sticky Bombs attach on impact.',
    );
    expect(markers[1].closest('p')?.textContent).toContain('1 markup-only change');
    for (const [index, note] of ['// Independent note one', '// Independent note two'].entries()) {
      await act(async () => markers[index].click());
      const popup = document.body.querySelector('[role="dialog"][aria-label="Markup change"]');
      expect(popup?.textContent).toContain(note);
      await act(async () =>
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
      );
    }
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ['Same\nvar unused = 1', 'Same\nvar unused = 2', 'variable'],
  ['Same', 'Same\nvar unused = 1', 'variable'],
  ['Same\n// Old comment', 'Same\n// New comment', 'comment'],
  ['Same heading // Old comment', 'Same heading // New comment', 'comment'],
  ['Same\nenhanced (\nvar d = 1\nExtra\n)', 'Same\nenhanced (\nvar d = 2\nExtra\n)', 'enhanced'],
])(
  'locates a source-only %s change without a generic note on ordinary diffs',
  async (before, after, kind) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const instances: AutoWorker[] = [];
    class AutoWorker {
      onmessage?: (event: { data: unknown }) => void;
      onerror?: () => void;
      constructor() {
        instances.push(this);
      }
      terminate() {}
      postMessage(request: RenderedDiffRequest) {
        if ('cancel' in request) return;
        const { id, before, after, globals } = request;
        // Same order as the worker: the diff, then the complete source check.
        const diff = renderedDiff(before, after, globals);
        const sourceAnalysis = analyzeSourceOnly(before, after, globals, diff);
        queueMicrotask(() => {
          this.onmessage?.({
            data: {
              id,
              result: {
                ...presentDiff(diff),
                output: compareDiffOutput(before, after, globals),
                enhanced: presentDiff(renderedDiff(before, after, variantGlobals(globals, true))),
              },
            },
          });
          this.onmessage?.({ data: { id, sourceAnalysis } });
        });
      }
    }
    vi.useFakeTimers();
    vi.stubGlobal('Worker', AutoWorker);
    const host = document.createElement('div'),
      root = createRoot(host);
    try {
      await act(async () =>
        root.render(<RenderedWordDiff before={before} after={after} lang="en" hash={10} />),
      );
      // One quiet </> marker; its popover shows the raw change of just that markup.
      const marker = host.querySelector<HTMLButtonElement>('[data-source-change] button');
      expect(marker?.textContent).toBe('</>');
      if (before.startsWith('Same heading')) expect(marker?.closest('[data-same]')).not.toBeNull();
      expect(host.textContent).toContain('Markup only');
      await act(async () => marker!.click());
      const popup = document.body.querySelector('[role="dialog"][aria-label="Markup change"]');
      expect(popup?.textContent).toContain('Markup changed, the text reads the same');
      expect(popup?.querySelector('ins, del')).not.toBeNull();
      expect(popup?.textContent).toContain(kind === 'comment' ? '//' : '=');
      expect(popup?.textContent).not.toContain('Same heading');
      await act(async () =>
        root.render(
          <RenderedWordDiff
            before="Old wording // comment before"
            after="New wording // comment after"
            lang="en"
            hash={10}
          />,
        ),
      );
      await settleWorker();
      expect(host.querySelector('[data-rendered-body] ins')?.textContent).toBe('New');
      expect(host.querySelector('[data-source-change]')?.closest('p')?.textContent).toContain(
        '1 markup-only change',
      );
      await act(async () =>
        root.render(<RenderedWordDiff before="Old" after="New" lang="en" hash={10} />),
      );
      await settleWorker();
      expect(host.querySelector('[data-source-change]')).toBeNull();
      await act(async () =>
        root.render(
          <RenderedWordDiff before="" after={'New\n// comment'} lang="en" hash={10} working />,
        ),
      );
      await settleWorker();
      // One-sided: a single label and the text unmarked.
      expect(host.textContent).toContain('New in Your edits, not saved');
      expect(host.querySelector('[data-rendered-body] ins, [data-rendered-body] del')).toBeNull();
      expect(host.querySelector('[data-source-change]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      instances.at(-1)?.onerror?.();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

it('hides provisional long content, ignores obsolete worker replies, and retains content on failure', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const requests: { id: number; before: string; after: string }[] = [];
  const cancels: number[] = [];
  const instances: FakeWorker[] = [];
  class FakeWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    constructor() {
      instances.push(this);
    }
    postMessage(request: RenderedDiffRequest) {
      if ('cancel' in request) cancels.push(request.cancel);
      else requests.push(request);
    }
    terminate() {}
  }
  vi.useFakeTimers();
  vi.stubGlobal('Worker', FakeWorker);
  const host = document.createElement('div'),
    root = createRoot(host);
  const before = 'Old '.repeat(600),
    after = 'New '.repeat(600);
  const show = (left: string, right: string) => (
    <RenderedWordDiff before={left} after={right} lang="en" hash={10} />
  );
  try {
    await act(async () => root.render(show(before, after)));
    expect(requests).toHaveLength(1);
    expect(host.querySelector('del')).toBeNull();
    expect(host.querySelector('ins')).toBeNull();
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    const openingRequests = requests.length;
    await act(async () => root.render(show('Small old', 'Small new1')));
    // A newer diff cancels the open check in the worker.
    expect(cancels).toEqual([requests[0].id]);
    await act(async () => root.render(show('Small old', 'Small new2')));
    await act(async () => root.render(show('Small old', 'Small new')));
    expect(requests).toHaveLength(openingRequests);
    await settleWorker();
    expect(requests).toHaveLength(openingRequests + 1);
    await act(async () =>
      instances[0].onmessage?.({
        data: {
          id: requests[0].id,
          result: renderedDiff(before, after, { variables: '', titles: '' }),
        },
      }),
    );
    expect(host.textContent).not.toContain('Old Old');
    expect(host.querySelector('ins')?.textContent).toBe('new');
    await act(async () => root.render(show(before, after)));
    await settleWorker();
    await act(async () => instances[0].onerror?.());
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.querySelector('ins')?.textContent).toBe(after.trimEnd());
    const requested = requests.length;
    await act(async () => root.render(show('', after)));
    await settleWorker();
    expect(requests).toHaveLength(requested + 1);
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    // One-sided texts read unmarked under a single label.
    expect(host.querySelector('[data-rendered-body] ins')).toBeNull();
    expect(host.textContent).toContain('New in After');
    expect(host.textContent).toContain(after.trimEnd());
    await act(async () => root.render(show(before, '')));
    await settleWorker();
    expect(requests).toHaveLength(requested + 2);
    expect(host.querySelector('[data-rendered-body] del')).toBeNull();
    expect(host.textContent).toContain(before.trimEnd());
  } finally {
    await act(async () => root.unmount());
    instances.at(-1)?.onerror?.();
    vi.unstubAllGlobals();
  }
});

it('uses the preview draft globals without subscribing the comparison to typing', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const originalData = useDataStore.getState(),
    originalDrafts = useDraftStore.getState();
  const data = editorData();
  const base = { hash: 2, associated: [], text: { en: { ...english, text: 'var amount = 10' } } };
  const value = (amount: number) => ({
    ...base,
    text: { en: { ...english, text: `var amount = ${amount}` } },
  });
  data.bundle.tooltips[2] = base;
  useDataStore.setState({ data });
  useDraftStore.setState({ drafts: { 2: { base, next: value(20) } } });
  const host = document.createElement('div'),
    root = createRoot(host);
  const show = (after: string) => (
    <RenderedWordDiff before="#amount damage" after={after} lang="en" hash={123} />
  );
  try {
    await act(async () => root.render(show('#amount damage!')));
    expect(host.textContent).toContain('20 damage');
    expect(host.textContent).not.toContain('10 damage');
    await act(async () => useDraftStore.setState({ drafts: { 2: { base, next: value(40) } } }));
    expect(host.textContent).toContain('20 damage');
    await act(async () => root.render(show('#amount damage!!')));
    expect(host.textContent).toContain('40 damage');
  } finally {
    await act(async () => root.unmount());
    useDataStore.setState(originalData);
    useDraftStore.setState(originalDrafts);
  }
});

it('cancels on close, never caches a partial check, and keeps the diff when the check fails', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const requests: { id: number; before: string; after: string }[] = [];
  const cancels: number[] = [];
  const instances: ReplyWorker[] = [];
  class ReplyWorker {
    onmessage?: (event: { data: unknown }) => void;
    onerror?: () => void;
    constructor() {
      instances.push(this);
    }
    postMessage(request: RenderedDiffRequest) {
      if ('cancel' in request) cancels.push(request.cancel);
      else requests.push(request);
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', ReplyWorker);
  const before = 'Same\n// old note',
    after = 'Same\n// new note';
  const host = document.createElement('div');
  let root = createRoot(host);
  const show = () => <RenderedWordDiff before={before} after={after} lang="en" hash={10} />;
  const reply = (data: object) =>
    act(async () => instances.at(-1)!.onmessage?.({ data: { id: requests.at(-1)!.id, ...data } }));
  try {
    // Closing the view while its check runs cancels it in the worker.
    await act(async () => root.render(show()));
    await reply({ result: renderedDiff(before, after, { variables: '', titles: '' }) });
    expect(host.querySelector('[data-source-change], [data-source-unchecked]')).toBeNull();
    await act(async () => root.unmount());
    expect(cancels).toEqual([requests[0].id]);
    // Reopening after a cancelled check asks again (nothing partial was cached).
    root = createRoot(host);
    await act(async () => root.render(show()));
    expect(requests).toHaveLength(2);
    // A check that fails after its diff keeps the diff and says it was not checked.
    await reply({ result: renderedDiff(before, after, { variables: '', titles: '' }) });
    await reply({ sourceFailed: true });
    expect(host.querySelector('[data-source-unchecked]')?.textContent).toContain(
      'Rendered check unavailable',
    );
    expect(host.querySelector('[data-source-unchecked] del')?.textContent).toBe('old');
    expect(host.textContent).toContain('Same');
    expect(host.querySelector('[data-source-change]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    instances.at(-1)?.onerror?.();
    vi.unstubAllGlobals();
  }
});

it('reveals markup, selects an enhanced-only edit, and opens unchanged context together', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  class WorkerFixture {
    onmessage?: (event: { data: unknown }) => void;
    terminate() {}
    postMessage(request: RenderedDiffRequest) {
      if ('cancel' in request) return;
      const { id, before, after, globals } = request;
      const diff = renderedDiff(before, after, globals);
      const sourceAnalysis = analyzeSourceOnly(before, after, globals, diff);
      queueMicrotask(() => {
        this.onmessage?.({
          data: {
            id,
            result: {
              ...presentDiff(diff),
              output: compareDiffOutput(before, after, globals),
              enhanced: presentDiff(renderedDiff(before, after, variantGlobals(globals, true))),
            },
          },
        });
        this.onmessage?.({ data: { id, sourceAnalysis } });
      });
    }
  }
  vi.useFakeTimers();
  vi.stubGlobal('Worker', WorkerFixture);
  const host = document.createElement('div'),
    root = createRoot(host);
  try {
    const { before, after } = await import('./fixtures/golden-tricorn.json');
    const data = editorData();
    data.bundle.tooltips[2] = {
      hash: 2,
      associated: [],
      text: { en: { ...english, text: 'var e = 🡅' } },
    };
    useDataStore.setState({ data });
    await act(async () =>
      root.render(
        <RenderedWordDiff before={before} after={after} lang="en" hash={2610012052} responsive />,
      ),
    );
    expect(host.textContent).toContain('Markup only');
    expect(host.querySelector('[data-rendered-body] ins, [data-rendered-body] del')).toBeNull();
    expect(host.querySelectorAll('[data-source-change]').length).toBeGreaterThan(0);
    const changed = after.replace('8 seconds', '9 seconds');
    await act(async () =>
      root.render(<RenderedWordDiff before={after} after={changed} lang="en" hash={2610012052} />),
    );
    await settleWorker();
    // Base is unchanged: the body is the Enhanced render, tagged.
    expect(host.textContent).toContain('Enhanced only');
    expect(host.querySelector('[data-rendered-body] ins')?.textContent).toContain('9');
    const context = Array.from({ length: 14 }, (_, i) => `Unchanged paragraph ${i}.`).join('\n');
    await act(async () =>
      root.render(
        <RenderedWordDiff
          key="fold"
          before={context + '\nOld'}
          after={context + '\nNew'}
          lang="en"
          hash={10}
        />,
      ),
    );
    const fold = host.querySelector('details')!;
    // One unchanged line of context stays beside the change.
    expect(fold.querySelector('summary')?.textContent).toBe('13 unchanged lines');
    expect(fold.open).toBe(false);
    expect(fold.textContent).toContain('Unchanged paragraph 0.');
    expect(host.textContent).toContain('Unchanged paragraph 13.');
    expect(host.querySelector('[data-rendered-body] ins')?.textContent).toBe('New');
  } finally {
    await act(async () => root.unmount());
    useDataStore.setState({ data: null });
    vi.unstubAllGlobals();
  }
});
