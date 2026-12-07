// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSyncedSettings, type Tooltip } from '@clarity/core';
import { useDraftStore } from './drafts';
import { useConflictStore, useOpenConflicts, usePausedForOtherTab } from './conflicts';
import { appliedUiScale, applyDeviceSettings, createSettingsStore, deviceKey, editorFontSizes, layoutKey, normalizeEditorFontSize, type SettingsStorage } from './settings';
import { fakeServer, memoryStorage } from './settings.testSupport';

describe("conflicts.selector", () => {
  it('shares conflict evidence across consumers and storage-only notifications', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const originals = { drafts: useDraftStore.getState(), conflicts: useConflictStore.getState() };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const readText = vi.fn(() => ({
      en: {
        text: '<<<<<<< mine\nA\n=======\nB\n>>>>>>> theirs',
        updatedAt: '2026-11-04T00:00:00Z',
        updatedBy: 'test',
      },
    }));
    const tip: Tooltip = {
      hash: 10,
      associated: [],
      get text() {
        return readText();
      },
    };
    function Consumer() {
      return <output>{useOpenConflicts()[0]?.total ?? 0}</output>;
    }
    try {
      useConflictStore.setState({ sessions: {} });
      useDraftStore.setState({ drafts: { 10: { base: tip, next: tip } } });
      await act(async () =>
        root.render(
          <>
            <Consumer />
            <Consumer />
          </>,
        ),
      );
      expect(host.textContent).toBe('11');
      const initialReads = readText.mock.calls.length;
      expect(initialReads).toBeGreaterThan(0);
      await act(async () => useDraftStore.setState({ pending: 1 }));
      await act(async () => useDraftStore.setState({ pending: 0, stored: {} }));
      expect(readText.mock.calls.length).toBe(initialReads);
      await act(async () =>
        root.render(
          <>
            <Consumer />
            <Consumer />
            <Consumer />
          </>,
        ),
      );
      expect(host.textContent).toBe('111');
      expect(readText.mock.calls.length).toBe(initialReads);
      await act(async () => useDraftStore.setState({ drafts: {} }));
      expect(host.textContent).toBe('000');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      useDraftStore.setState(originals.drafts);
      useConflictStore.setState(originals.conflicts);
      vi.unstubAllGlobals();
    }
  });

  it('keeps ordinary typing out of conflict consumers and updates languages and other-tab pause', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const originals = { drafts: useDraftStore.getState(), conflicts: useConflictStore.getState() };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    let renders = 0;
    const tip = (en: string, de?: string): Tooltip => ({
      hash: 10,
      associated: [],
      text: {
        en: { text: en, updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' },
        ...(de === undefined
          ? {}
          : { de: { text: de, updatedAt: '2026-11-04T00:00:00Z', updatedBy: 'test' } }),
      },
    });
    const update = (en: string, de?: string) =>
      act(async () => {
        useDraftStore.setState({ drafts: { 10: { base: tip('saved'), next: tip(en, de) } } });
      });
    function Consumer() {
      const summary = useOpenConflicts();
      const paused = usePausedForOtherTab();
      renders++;
      return <output>{JSON.stringify({ summary, paused })}</output>;
    }
    try {
      useDraftStore.setState({ drafts: {}, external: false });
      useConflictStore.setState({ sessions: {} });
      await act(async () => root.render(<Consumer />));
      const initial = renders;
      await update('ordinary typing');
      await update('ordinary typing continues');
      expect(renders).toBe(initial);
      const marked = '<<<<<<< mine\nA\n=======\nB\n>>>>>>> theirs';
      await update(marked);
      expect(host.textContent).toContain('"byLanguage":{"en":1}');
      await update(marked, marked);
      expect(host.textContent).toContain('"byLanguage":{"en":1,"de":1}');
      await act(async () => useDraftStore.setState({ external: true }));
      expect(host.textContent).toContain('"paused":true');
      await update('resolved');
      expect(host.textContent).toBe('{"summary":[],"paused":false}');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      useDraftStore.setState(originals.drafts);
      useConflictStore.setState(originals.conflicts);
      vi.unstubAllGlobals();
    }
  });
});

describe("settings.dom", () => {
  describe("settings.theme", () => {
    const make = (storage: SettingsStorage) =>
      createSettingsStore({
        storage,
        api: fakeServer().api,
        syncEnabled: true,
        now: () => '2026-11-03T10:00:00Z',
      });
    const stored = (values: Map<string, string>) => JSON.parse(values.get(deviceKey)!);

    afterEach(() => {
      document.documentElement.style.removeProperty('font-size');
      delete document.documentElement.dataset.uiScale;
      delete document.documentElement.dataset.theme;
      document.documentElement.style.colorScheme = '';
    });

    describe('device theme', () => {
      it('defaults to system when storage is missing, corrupt or holds an unknown value', () => {
        expect(make(memoryStorage().storage).getState().device.theme).toBe('system');
        expect(make(memoryStorage({ [deviceKey]: '{not json' }).storage).getState().device.theme).toBe(
          'system',
        );
        for (const theme of ['sepia', 3, null, {}]) {
          const { storage } = memoryStorage({ [deviceKey]: JSON.stringify({ theme }) });
          expect(make(storage).getState().device.theme).toBe('system');
        }
      });

      it('persists a choice on this device only and survives reload', () => {
        const { storage, values } = memoryStorage();
        const store = make(storage);
        store.getState().updateDevice({ theme: 'light' });
        expect(stored(values).theme).toBe('light');
        expect(store.getState().pending).toEqual([]);
        expect(make(storage).getState().device.theme).toBe('light');
        // The synced copy never learns about it.
        expect([...values.keys()].filter((key) => key !== deviceKey)).toEqual([]);
      });

      it('applies the resolved theme to the document, an explicit choice winning over the system', () => {
        const store = make(memoryStorage().storage);
        store.getState().updateDevice({ theme: 'light' });
        expect(document.documentElement.dataset.theme).toBe('light');
        expect(document.documentElement.style.colorScheme).toBe('light');
        store.getState().updateDevice({ theme: 'dark' });
        expect(document.documentElement.dataset.theme).toBe('dark');
        store.getState().updateDevice({ theme: 'system' });
        expect(document.documentElement.dataset.theme).toBe('dark'); // no matchMedia: app default
      });

      it('survives denied storage: the choice applies for this visit and a notice explains', () => {
        const { storage } = memoryStorage();
        const denied: SettingsStorage = {
          ...storage,
          set() {
            throw new Error('QuotaExceededError');
          },
        };
        const store = make(denied);
        store.getState().updateDevice({ theme: 'light' });
        expect(store.getState().device.theme).toBe('light');
        expect(document.documentElement.dataset.theme).toBe('light');
        expect(store.getState().notice).toContain('cannot be saved');
      });

      it('keeps valid old device fields when only the new ones are invalid', () => {
        const { storage } = memoryStorage({
          [deviceKey]: JSON.stringify({
            uiScale: 120,
            editorFont: 'fira-code',
            remembered: { markupToolbar: 'open' },
            theme: 'neon',
            panes: 7,
          }),
        });
        expect(make(storage).getState().device).toEqual({
          uiScale: 120,
          editorFontSize: null,
          theme: 'system',
          panes: {},
          compendiumScale: 100,
          touchSize: 'compact',
          remembered: { markupToolbar: 'open' },
        });
      });
    });

    describe('device panes', () => {
      const pane = { width: 400, collapsed: false };

      it('validates entry by entry: bad keys, widths and flags drop only their own pane', () => {
        const { storage } = memoryStorage({
          [deviceKey]: JSON.stringify({
            panes: {
              'editor:left': { width: 360, collapsed: true, lastExpanded: 336 },
              'review:list': { width: 300 },
              'bad key': pane,
              'editor:right': { width: Number.POSITIVE_INFINITY, collapsed: false },
              'compendium:main': { width: -5, collapsed: false },
              'batch:list': { width: 'wide', collapsed: false },
              'worklist:list': null,
              'editor:odd': { width: 320, collapsed: 'yes', lastExpanded: 'big' },
            },
          }),
        });
        expect(make(storage).getState().device.panes).toEqual({
          'editor:left': { width: 360, collapsed: true, lastExpanded: 336 },
          'review:list': { width: 300, collapsed: false },
          'editor:odd': { width: 320, collapsed: false },
        });
      });

      it('resets every pane key and the legacy split without touching theme, font or synced settings', () => {
        const { storage, values } = memoryStorage({ [layoutKey]: '70' });
        const store = make(storage);
        store.getState().update({ dateFormat: 'iso', editorFont: 'fira-code' });
        store.getState().updateDevice({
          theme: 'light',
          panes: { 'editor:left': pane, 'review:list': pane },
          compendiumScale: 70,
        });
        const before = store.getState().paneResets;
        expect(store.getState().resetPaneWidths()).toBe(true);
        expect(store.getState().device).toMatchObject({
          theme: 'light',
          panes: {},
          compendiumScale: 100,
        });
        expect(stored(values).panes).toEqual({});
        expect(values.has(layoutKey)).toBe(false);
        expect(store.getState().paneResets).toBe(before + 1);
        expect(store.getState().settings).toEqual({
          ...defaultSyncedSettings,
          dateFormat: 'iso',
          editorFont: 'fira-code',
        });
        expect(store.getState().notice).toBe('');
      });

      it('saves and forgets one pane at a time, ignoring bad keys, and keeps it across a reload', () => {
        const { storage, values } = memoryStorage();
        const store = make(storage);
        store.getState().setPane('editor:left', { width: 352, collapsed: false });
        store.getState().setPane('editor:right', { width: 400, collapsed: true, lastExpanded: 384 });
        store.getState().setPane('Not A Key', { width: 1, collapsed: false });
        expect(Object.keys(store.getState().device.panes).sort()).toEqual([
          'editor:left',
          'editor:right',
        ]);
        expect(make(storage).getState().device.panes['editor:left']).toEqual({
          width: 352,
          collapsed: false,
        });
        store.getState().setPane('editor:left', null);
        expect(Object.keys(stored(values).panes)).toEqual(['editor:right']);
        expect(store.getState().device.theme).toBe('system');
      });

      it('reports failure, with a notice, when storage refuses the reset', () => {
        const { storage } = memoryStorage({ [layoutKey]: '70' });
        const denied: SettingsStorage = {
          ...storage,
          remove() {
            throw new Error('SecurityError');
          },
        };
        const store = make(denied);
        store.getState().updateDevice({ panes: { 'editor:left': pane } });
        expect(store.getState().resetPaneWidths()).toBe(false);
        expect(store.getState().notice).toContain('Cannot reset pane widths');
        expect(store.getState().device.panes).toEqual({}); // mounted panes still snap back
      });

      it('never sends pane widths to the account', async () => {
        const { storage } = memoryStorage();
        const server = fakeServer();
        const store = createSettingsStore({ storage, api: server.api, syncEnabled: true });
        await store.getState().activate({ id: 7, role: 'editor' });
        store.getState().updateDevice({ panes: { 'editor:left': pane } });
        await store.getState().leaveSettings();
        expect(server.calls.put).toHaveLength(0);
      });
    });

    describe('interface scale on the page', () => {
      it('limits a large scale where it would squeeze a tablet-width window into the phone layout', () => {
        expect(appliedUiScale(125, 1280)).toBe(125);
        expect(appliedUiScale(125, 768)).toBe(108);
        expect(appliedUiScale(125, 701)).toBe(100);
        expect(appliedUiScale(125, 390)).toBe(125);
        expect(appliedUiScale(125, 320)).toBe(123);
        expect(appliedUiScale(75, 320)).toBe(75);
        expect(appliedUiScale(100, 320)).toBe(100);
      });

      it('sets the root font size and removes it again at 100 %', () => {
        const store = make(memoryStorage().storage);
        store.getState().updateDevice({ uiScale: 85 });
        expect(document.documentElement.style.fontSize).toBe('85%');
        store.getState().updateDevice({ uiScale: 100 });
        expect(document.documentElement.style.fontSize).toBe('');
      });
    });
  });

  describe("settings.editorFontSize", () => {
    const make = (storage: SettingsStorage) =>
      createSettingsStore({
        storage,
        api: fakeServer().api,
        syncEnabled: true,
        now: () => '2026-11-09T10:00:00Z',
      });
    const root = document.documentElement;
    const stored = (values: Map<string, string>) => JSON.parse(values.get(deviceKey)!);

    afterEach(() => {
      root.style.removeProperty('font-size');
      root.style.removeProperty('--editor-font-size');
      delete root.dataset.uiScale;
    });

    describe('editor text size device preference', () => {
      it('defaults to automatic (today’s size) when missing, corrupt or not a number', () => {
        expect(make(memoryStorage().storage).getState().device.editorFontSize).toBeNull();
        for (const editorFontSize of ['big', {}, NaN, null, true]) {
          const { storage } = memoryStorage({ [deviceKey]: JSON.stringify({ editorFontSize }) });
          expect(make(storage).getState().device.editorFontSize).toBeNull();
        }
      });

      it('snaps a stored size to the nearest offered size', () => {
        expect(normalizeEditorFontSize(17)).toBe(16);
        expect(normalizeEditorFontSize(200)).toBe(24);
        expect(normalizeEditorFontSize(1)).toBe(11);
        expect(editorFontSizes).toContain(normalizeEditorFontSize(14));
      });

      it('applies --editor-font-size in pixels, persists per device, and clears on automatic', () => {
        const { storage, values } = memoryStorage();
        const store = make(storage);
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('');
        store.getState().updateDevice({ editorFontSize: 18 });
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('18px');
        expect(stored(values).editorFontSize).toBe(18);
        expect(store.getState().pending).toEqual([]);
        // Reload on the same device keeps it; nothing reaches the synced copy.
        expect(make(storage).getState().device.editorFontSize).toBe(18);
        expect([...values.keys()].filter((key) => key !== deviceKey)).toEqual([]);
        store.getState().updateDevice({ editorFontSize: null });
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('');
      });

      it('is independent of the interface scale', () => {
        const { storage } = memoryStorage();
        const store = make(storage);
        store.getState().updateDevice({ editorFontSize: 16 });
        store.getState().updateDevice({ uiScale: 125 });
        expect(store.getState().device.editorFontSize).toBe(16);
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('16px');
        expect(root.style.fontSize).toBe(`${appliedUiScale(125, window.innerWidth)}%`);
        store.getState().updateDevice({ uiScale: 100 });
        expect(root.style.getPropertyValue('--editor-font-size')).toBe('16px');
        expect(store.getState().device.uiScale).toBe(100);
      });
    });
  });

  describe("settings.touchSize", () => {
    const make = (storage: SettingsStorage, server = fakeServer()) =>
      createSettingsStore({
        storage,
        api: server.api,
        syncEnabled: true,
        now: () => '2026-11-10T10:00:00Z',
      });
    const sizeOf = (raw: unknown) =>
      make(memoryStorage({ [deviceKey]: JSON.stringify({ touchSize: raw }) }).storage).getState().device
        .touchSize;

    describe('device touch control size', () => {
      it('defaults to compact and keeps a stored large; anything else is compact', () => {
        expect(make(memoryStorage().storage).getState().device.touchSize).toBe('compact');
        expect(sizeOf('large')).toBe('large');
        for (const bad of [undefined, null, 'huge', 44, {}, []]) expect(sizeOf(bad)).toBe('compact');
      });

      it('is saved on this device only: never in the synced copy, never sent, never pending', async () => {
        const { storage, values } = memoryStorage();
        const server = fakeServer();
        const store = make(storage, server);
        store.getState().updateDevice({ touchSize: 'large' });
        expect(JSON.parse(values.get(deviceKey)!).touchSize).toBe('large');
        expect('touchSize' in store.getState().settings).toBe(false);
        expect(store.getState().pending).toEqual([]);
        await store.getState().sync();
        expect(JSON.stringify(server.calls.put)).not.toContain('touchSize');
      });

      it('is written to the root as data-touch, which the touch size tokens read', () => {
        const device = make(memoryStorage().storage).getState().device;
        applyDeviceSettings({ ...device, touchSize: 'large' });
        expect(document.documentElement.dataset.touch).toBe('large');
        applyDeviceSettings({ ...device, touchSize: 'compact' });
        expect(document.documentElement.dataset.touch).toBe('compact');
      });
    });
  });
});
