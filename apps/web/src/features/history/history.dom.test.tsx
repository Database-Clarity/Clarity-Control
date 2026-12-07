// @vitest-environment jsdom
import preview from '../preview/TooltipPreview.module.scss';
import artifact from '../lost-text/lost-text.json';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipDiff } from './TooltipDiff';
import { RawSwitch } from './DiffView';
import { MemoryRouter } from 'react-router-dom';
import type { Tooltip } from '@clarity/core';
import { artifactSchema, recoveryDraft } from '../lost-text/model';
import { RestoreLive } from '../review/ReviewDetail';
import { type EditorData, useDataStore } from '../../stores/data';
import { useAuthStore } from '../../stores/auth';
import { useDraftStore } from '../../stores/drafts';
import { useSaveState } from '../../services/save/state';

describe("TooltipDiff.render", () => {
it('finishes every language without leaving offscreen text hidden', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const frames: FrameRequestCallback[] = [];
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const host = document.createElement('div');
  const root = createRoot(host);
  const stamp = { updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' };
  try {
    await act(async () =>
      root.render(
        <TooltipDiff
          before={null}
          raw={false}
          current={{
            hash: 1,
            associated: [],
            text: {
              en: { text: 'English comparison', ...stamp },
              ko: { text: '한국어 비교', ...stamp },
              'zh-chs': { text: '中文比较', ...stamp },
            },
          }}
        />,
      ),
    );
    expect(host.textContent).not.toContain('한국어 비교');
    expect(host.querySelectorAll('[aria-busy="true"]').length).toBeGreaterThanOrEqual(2);
    // Advance staged language work and any shown skeletons' minimum duration.
    for (let step = 0; step < 8; step++) {
      const batch = frames.splice(0);
      await act(async () => {
        batch.forEach((callback) => callback(0));
        vi.advanceTimersByTime(500);
      });
    }
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.textContent).toContain('한국어 비교');
    expect(host.textContent).toContain('中文比较');
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});


it('joins the rendered insertion through a tagged Prismatic Facet and keeps the raw tag', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const tooltip = (text: string) => ({
    hash: 1,
    associated: [],
    text: { en: { text, updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' } },
  });
  const tag = '<prismatic Facet of Awakening />';
  const before = tooltip('Collecting a pickup grants the buff.\nUnchanged neighbour.');
  const current = tooltip(`Collecting ${tag} grants the buff.\nUnchanged neighbour.`);
  const render = (raw: boolean) =>
    act(async () => root.render(<TooltipDiff before={before} current={current} raw={raw} />));
  try {
    await render(false);
    const body = host.querySelector('[data-rendered-body]')!;
    const marks = [...body.querySelectorAll('ins')];
    expect(marks.map((mark) => mark.textContent)).toEqual(['F', 'acet', ' of Awakening']);
    expect(
      marks.map((mark) => [
        mark.hasAttribute('data-continues-before'),
        mark.hasAttribute('data-continues-after'),
      ]),
    ).toEqual([
      [false, true],
      [true, true],
      [true, false],
    ]);
    expect(
      marks[0].querySelector(`.${preview.prismatic}:not(.${preview.elementText})`),
    ).not.toBeNull();
    expect(
      marks
        .flatMap((mark) =>
          [...mark.querySelectorAll(`.${preview.elementText}.${preview.prismatic}`)].map(
            (part) => part.textContent,
          ),
        )
        .join(''),
    ).toBe('Facet of Awakening');
    expect(body.querySelector('del')?.textContent).toBe('a pickup');
    expect(body.textContent).toContain('Unchanged neighbour.');

    await render(true);
    const raw = host.querySelector('[data-raw-body] ins')!;
    expect(raw.textContent).toBe(tag);
    expect(raw.getAttributeNames()).toEqual([]);
  } finally {
    await act(async () => root.unmount());
  }
});


it('names where each Compendium snapshot came from in the sheet, never by raw gid', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const stamp = { updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' };
  const link = (plain: string, extra: object) => ({
    gid: '1662574278',
    rowKey: 'Rampage',
    section: 'Weapon Traits',
    snapshot: { plain, runs: [{ text: plain }] },
    snapshotAt: '2026-11-01T00:00:00.000Z',
    ...extra,
  });
  const tooltip = { hash: 1, associated: [], text: { en: { text: 'Same', ...stamp } } };
  try {
    await act(async () =>
      root.render(
        <TooltipDiff
          raw={false}
          before={{ ...tooltip, compendium: link('Old', {}) }}
          current={{
            ...tooltip,
            compendium: link('New', {
              sourceAnchor: { row: 174, col: 0 },
              cells: [
                { dRow: 0, dCol: 0 },
                { dRow: 0, dCol: 2 },
              ],
            }),
          }}
        />,
      ),
    );
    const refs = [...host.querySelectorAll('[data-source-ref]')];
    expect(refs.map((a) => a.textContent!.split(String.fromCharCode(160)).join(' '))).toEqual([
      expect.stringContaining('Sheet tab · Weapon Traits · position unknown'),
      expect.stringContaining('Sheet tab · Weapon Traits · A174, C174'),
    ]);
    expect(refs[1].getAttribute('href')).toContain('gid=1662574278&range=A174');
    expect(host.textContent).not.toContain('1662574278');
  } finally {
    await act(async () => root.unmount());
  }
});


it('shows a Compendium link that moved even when its snapshot text is unchanged', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const stamp = { updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' };
  const snapshot = { plain: 'Same', runs: [{ text: 'Same' }] };
  const link = (gid: string) => ({
    gid,
    rowKey: 'Rampage',
    snapshot,
    snapshotAt: '2026-11-01T00:00:00.000Z',
    sourceAnchor: { row: 5, col: 0 },
    cells: [{ dRow: 0, dCol: 2 }],
  });
  const tooltip = { hash: 1, associated: [], text: { en: { text: 'Same', ...stamp } } };
  try {
    await act(async () =>
      root.render(
        <TooltipDiff
          raw={false}
          before={{ ...tooltip, compendium: link('77') }}
          current={{ ...tooltip, compendium: link('88') }}
        />,
      ),
    );
    // Same label without the source loaded ("Sheet tab · C5"), but two different places.
    const refs = [...host.querySelectorAll('[data-source-ref]')];
    expect(refs.map((a) => a.getAttribute('href')!.split('#')[1])).toEqual([
      'gid=77&range=C5',
      'gid=88&range=C5',
    ]);
  } finally {
    await act(async () => root.unmount());
  }
});


it('shows a Compendium link relinked to another row of the same name cell and snapshot', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  const root = createRoot(host);
  const stamp = { updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' };
  const snapshot = { plain: 'Same', runs: [{ text: 'Same' }] };
  const link = (rowKey: string) => ({
    gid: '77',
    rowKey,
    snapshot,
    snapshotAt: '2026-11-01T00:00:00.000Z',
    sourceAnchor: { row: 5, col: 0 },
    cells: [{ dRow: 0, dCol: 2 }],
  });
  const tooltip = { hash: 1, associated: [], text: { en: { text: 'Same', ...stamp } } };
  try {
    await act(async () =>
      root.render(
        <TooltipDiff
          raw={false}
          before={{ ...tooltip, compendium: link('Rampage') }}
          current={{ ...tooltip, compendium: link('Rampage Spec') }}
        />,
      ),
    );
    expect(host.querySelectorAll('[data-source-ref]')).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
  }
});
});

describe("diffPreference", () => {
it('defaults to rendered, synchronizes switches, and remembers Raw across remounts', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    clear: () => storage.clear(),
  });
  localStorage.clear();
  const host = document.createElement('div'),
    root = createRoot(host);
  const tooltip = (text: string) => ({
    hash: 10,
    associated: [],
    text: { en: { text, updatedBy: 'test', updatedAt: '2026-11-11' } },
  });
  const diff = <TooltipDiff before={tooltip('<pve Old />')} current={tooltip('<pvp New />')} />;
  try {
    await act(async () =>
      root.render(
        <>
          {diff}
          {diff}
        </>,
      ),
    );
    const choice = (view: 'Rendered' | 'Raw', index = 0) => {
      const group = host.querySelectorAll('[role="group"][aria-label="Diff view"]').item(index);
      return [...group.querySelectorAll('button')].find((button) => button.textContent === view)!;
    };
    const rawMark = () => host.querySelector('[data-diff-view] > [data-raw-body] del');
    expect(rawMark()).toBeNull();
    expect(host.querySelector('[data-rendered-body] del')?.textContent).toBe('Old');
    expect(choice('Raw').getAttribute('aria-pressed')).toBe('false');
    await act(async () => choice('Raw').click());
    expect(choice('Raw', 1).getAttribute('aria-pressed')).toBe('true');
    // Raw replaces the rendered body; a tag is one token.
    expect(host.querySelector('[data-rendered-body]')).toBeNull();
    expect(rawMark()?.textContent).toBe('<pve Old />');
    await act(async () => root.render(null));
    await act(async () => root.render(diff));
    expect(choice('Raw').getAttribute('aria-pressed')).toBe('true');
    await act(async () => choice('Rendered').click());
    expect(rawMark()).toBeNull();
    expect(host.querySelector('[data-rendered-body] ins')?.textContent).toBe('New');
    vi.stubGlobal('localStorage', {
      getItem: () => 'false',
      setItem: () => {
        throw new Error('quota');
      },
      clear: () => {},
    });
    await act(async () => choice('Raw').click());
    expect(choice('Raw').getAttribute('aria-pressed')).toBe('true');
    expect(rawMark()?.textContent).toBe('<pve Old />');
    await act(async () => choice('Rendered').click());
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});


it('uses one list switch for the shared batch diffs and preserves authored Raw', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  const tooltip = (text: string) => ({
    hash: 10,
    associated: [],
    text: { en: { text, updatedBy: 'test', updatedAt: '2026-11-11' } },
  });
  try {
    await act(async () =>
      root.render(
        <>
          <RawSwitch />
          <TooltipDiff
            before={tooltip('<pve Old /> wording')}
            current={tooltip('<pvp New /> wording')}
            beforeLabel="Current"
            afterLabel="Upcoming · Seasonal batch"
            toggle={false}
          />
        </>,
      ),
    );
    const choices = host.querySelectorAll<HTMLButtonElement>('[aria-label="Diff view"] button');
    expect(choices).toHaveLength(2);
    expect(host.querySelector('[data-diff-view]')?.textContent).toContain(
      'Current → Upcoming · Seasonal batch',
    );
    expect(host.querySelector('[data-rendered-body] del')?.textContent).toBe('Old');
    await act(async () => choices[1].click());
    expect(host.querySelector('[data-diff-view]')?.textContent).toContain(
      'Current → Upcoming · Seasonal batch',
    );
    expect(host.querySelector('[data-rendered-body]')).toBeNull();
    expect(host.querySelector('[data-raw-body] del')?.textContent).toBe('<pve Old />');
    expect(host.querySelector('[data-raw-body] ins')?.textContent).toBe('<pvp New />');
    await act(async () => choices[0].click());
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
});

describe("revertConsumers", () => {
const text = (value: string) => ({
  text: value,
  updatedAt: '2026-01-01T00:00:00Z',
  updatedBy: 'test',
});

const tooltip = (label: string): Tooltip => ({
  hash: 10,
  text: { en: text(`${label} en`), de: text(`${label} de`), fr: text(`${label} fr`) },
  associated: [{ hash: label.length, kind: 'related' as const }],
});

const saved = tooltip('saved');

const pushed = tooltip('pushed');

const base = tooltip('base');

const local = tooltip('local');

const originals = {
  data: useDataStore.getState(),
  auth: useAuthStore.getState(),
  drafts: useDraftStore.getState(),
  save: useSaveState.getState(),
};

let root: Root | undefined;

let host: HTMLDivElement | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = undefined;
  useDataStore.setState(originals.data);
  useAuthStore.setState(originals.auth);
  useDraftStore.setState(originals.drafts);
  useSaveState.setState(originals.save);
});


it.each(['de', 'es'] as const)(
  'recovers actual lost %s text without changing other languages',
  (lang) => {
    const record = artifactSchema.parse(artifact).records.find((entry) => entry.lang === lang)!;
    expect(record).toBeDefined();
    const current = { ...saved, hash: record.hash, text: { ...saved.text, [lang]: text('') } };
    const next = recoveryDraft(current, record, { id: 1, login: 'editor', role: 'editor' });
    expect(next.text[lang]?.text).toBe(record.text);
    expect(next.text.en).toEqual(current.text.en);
    expect(next.associated).toEqual(current.associated);
    expect(current.text[lang]?.text).toBe('');
  },
);


it.each(['maintainer', 'translator'] as const)(
  'restores Review live German and rebases for %s',
  async (role) => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    // jsdom has no modal dialogs: show/hide is enough for the confirmation.
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.setAttribute('open', '');
      },
    });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', {
      configurable: true,
      value(this: HTMLDialogElement) {
        this.removeAttribute('open');
      },
    });
    useAuthStore.setState({ user: { id: 1, login: 'test', role, languages: ['de'] } });
    useDataStore.setState({
      data: {
        bundle: { tooltips: { 10: saved } },
        items: {},
        aliases: {},
        categories: [],
      } as unknown as EditorData,
    });
    useDraftStore.setState({
      drafts: { 10: { base, next: local } },
      hydrated: true,
      retry: vi.fn(),
    });
    useSaveState.setState({ locked: false });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const done = vi.fn();
    await act(async () =>
      root!.render(
        <MemoryRouter>
          <RestoreLive
            published={{ status: 'ready', tooltip: pushed }}
            onDone={done}
            entry={{
              tooltip: saved,
              name: 'Test',
              category: 'Test',
              categoryId: 'test',
              categoryOrder: 0,
              markerOnly: false,
              isNew: false,
            }}
          />
        </MemoryRouter>,
      ),
    );
    const button = (label: string) =>
      [...host!.querySelectorAll('button')].find((entry) => entry.textContent === label)!;
    await act(async () => button('Restore live text as draft').click());
    expect(host.textContent).toContain('This replaces the existing local draft for Test');
    await act(async () => button('Restore as draft').click());
    expect(done).toHaveBeenCalledOnce();
    const draft = useDraftStore.getState().drafts[10];
    // A restored translation keeps the English it translates: its own source, else that
    // version's English revision (the whole-version restore keeps the version as is).
    const restoredDe =
      role === 'maintainer'
        ? pushed.text.de
        : { ...pushed.text.de!, sourceUpdatedAt: pushed.text.en!.updatedAt };
    expect(draft.next.text.de).toEqual(restoredDe);
    expect(draft.base.text.de).toEqual(saved.text.de);
    if (role === 'maintainer') {
      expect(draft.next).toEqual(pushed);
      expect(draft.base).toEqual(saved);
    } else {
      expect(draft.next).toEqual({ ...local, text: { ...local.text, de: restoredDe } });
      expect(draft.base).toEqual({ ...base, text: { ...base.text, de: saved.text.de } });
    }
  },
);
});
