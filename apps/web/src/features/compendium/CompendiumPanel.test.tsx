// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { CompendiumPanel as RoutedCompendiumPanel } from './CompendiumPanel';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { stagedCompendiumReview, useDraftStore } from '../../stores/drafts';
import { useSaveState, visitSaveTooltip } from '../../services/save/state';
import { openDraftSaveReview } from '../../services/save/openReview';
import { editorData, tooltip } from '../../services/save/fixtures.testSupport';
import { useCompendiumStore } from './store';
vi.mock('../../services/api', async (original) => ({
  ...(await original<typeof import('../../services/api')>()),
  apiUrl: 'https://api.example',
}));
vi.mock('./CompendiumDiff', async (original) => ({
  ...(await original<typeof import('./CompendiumDiff')>()),
  CompendiumDiff: () => null,
}));

function CompendiumPanel(props: Parameters<typeof RoutedCompendiumPanel>[0]) {
  return createElement(
    MemoryRouter,
    null,
    createElement(RoutedCompendiumPanel, props),
    createElement(Path),
  );
}

function Path() {
  const location = useLocation();
  return createElement('output', { 'data-test-path': '' }, location.pathname + location.search);
}

it('resumes the open review with the edited link and pauses the pane actions while saving', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const base = tooltip;
  const next = { ...base, text: { en: { ...base.text.en!, text: 'Edited wording' } } };
  const link: NonNullable<Tooltip['compendium']> = {
    gid: '1',
    rowKey: 'Row',
    snapshotAt: '2026-10-31T00:00:00Z',
    snapshot: { plain: 'Source text', runs: [{ text: 'Source text' }] },
  };
  useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'editor' } });
  useDataStore.setState({ data: editorData() });
  useDraftStore.setState({ drafts: { 123: { base, next } }, hydrated: true });
  useSaveState.getState().close();
  useCompendiumStore.setState({
    loading: false,
    error: null,
    load: async () => {},
    data: { fetchedAt: link.snapshotAt, tabs: [] },
  });
  openDraftSaveReview();
  visitSaveTooltip();
  useDraftStore.setState({ drafts: { 123: { base, next: { ...next, compendium: link } } } });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((entry) => entry.textContent === text);
  try {
    await act(async () => root.render(createElement(CompendiumPanel, { base })));
    const resume = button('Resume save review')!;
    expect(resume).toBeDefined();
    expect(button('Unlink (local draft)')?.disabled).toBe(false);
    await act(async () => useSaveState.setState({ inFlight: true }));
    expect(resume.disabled).toBe(true);
    expect(button('Unlink (local draft)')?.disabled).toBe(true);
    await act(async () => useSaveState.setState({ inFlight: false }));
    await act(async () => resume.click());
    expect(useSaveState.getState().visitingTooltip).toBe(false);
    expect(useSaveState.getState().review?.changes[0].next.compendium).toEqual(link);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    useSaveState.getState().close();
  }
});

it('preselects a renamed suggestion without drafting or reviewing until Confirm is clicked', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const text = 'Grants increased damage for ten seconds.';
  const base: Tooltip = {
    hash: 123,
    associated: [],
    text: {},
    compendium: {
      gid: '1',
      rowKey: 'Old',
      snapshotAt: '2026-10-01T00:00:00Z',
      snapshot: { plain: text, runs: [{ text }] },
    },
  };
  useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'editor' } });
  useDataStore.setState({ data: null });
  useDraftStore.setState({ drafts: {}, hydrated: true });
  useSaveState.setState({ locked: false, review: null });
  useCompendiumStore.setState({
    loading: false,
    error: null,
    load: async () => {},
    data: {
      fetchedAt: '2026-10-31T00:00:00Z',
      tabs: [
        {
          gid: '2',
          name: 'Arc',
          rows: [
            {
              name: 'Renamed',
              nameNorm: 'renamed',
              rowIndex: 20,
              cell: { plain: text + '!', runs: [{ text: text + '!' }] },
            },
          ],
        },
      ],
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(CompendiumPanel, { base })));
    expect(useDraftStore.getState().drafts).toEqual({});
    expect(useSaveState.getState().review).toBeNull();
    expect(host.textContent).not.toContain('Mark as reviewed');
    const button = (label: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent === label)!;
    await act(async () => button('Choose another').click());
    expect(host.querySelector('[data-test-path]')?.textContent).toBe(
      '/compendium?hash=123&relink=1',
    );
    expect(useDraftStore.getState().drafts).toEqual({});
    await act(async () => button('Confirm suggested relink').click());
    expect(useDraftStore.getState().drafts[123].next.compendium).toMatchObject({
      gid: '2',
      rowKey: 'Renamed',
    });
    expect(base.compendium?.rowKey).toBe('Old');
    expect(useSaveState.getState().review).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('stages and undoes a per-entry review through the normal draft store without opening Save', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const base: Tooltip = {
    hash: 124,
    associated: [],
    text: {},
    compendium: {
      gid: '1',
      rowKey: 'Existing',
      snapshotAt: '2026-10-01T00:00:00Z',
      snapshot: { plain: 'Before', runs: [{ text: 'Before' }] },
    },
  };
  const store = useDraftStore.getState();
  await store.activate('124');
  useAuthStore.setState({ user: { id: 124, login: 'alice', role: 'translator' } });
  useSaveState.setState({ locked: false, review: null });
  useCompendiumStore.setState({
    loading: false,
    error: null,
    load: async () => {},
    data: {
      fetchedAt: '2026-10-31T00:00:00Z',
      tabs: [
        {
          gid: '1',
          name: 'Arc',
          rows: [
            {
              name: 'Existing',
              nameNorm: 'existing',
              rowIndex: 20,
              cell: { plain: 'After', runs: [{ text: 'After' }] },
            },
          ],
        },
      ],
    },
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const button = (label: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === label);
  try {
    await act(async () => root.render(createElement(CompendiumPanel, { base })));
    expect(button('Mark as reviewed')).toBeUndefined();
    await act(async () => {
      useAuthStore.setState({ user: { id: 124, login: 'alice', role: 'trial' } });
    });
    await act(async () => button('Mark as reviewed')!.click());
    const staged = useDraftStore.getState().drafts[124];
    expect(Object.keys(useDraftStore.getState().drafts)).toEqual(['124']);
    expect(stagedCompendiumReview(staged)).toBe(true);
    expect(staged.next.compendium?.snapshot.plain).toBe('After');
    expect(base.compendium?.snapshot.plain).toBe('Before');
    expect(useSaveState.getState().review).toBeNull();
    expect(host.textContent).toContain('Review staged');
    await act(async () => store.flush());
    expect(stagedCompendiumReview(useDraftStore.getState().stored[124])).toBe(true);
    expect(useDraftStore.getState().error).toBeNull();

    await act(async () => button('Undo')!.click());
    expect(useDraftStore.getState().drafts).toEqual({});
    await act(async () => button('Mark as reviewed')!.click());
    await act(async () => store.edit(base, 'en', 'New wording', 'alice'));
    expect(stagedCompendiumReview(useDraftStore.getState().drafts[124])).toBe(true);
    await act(async () => button('Undo')!.click());
    expect(useDraftStore.getState().drafts[124].next).toMatchObject({
      compendium: base.compendium,
      text: { en: { text: 'New wording' } },
    });
    expect(stagedCompendiumReview(useDraftStore.getState().drafts[124])).toBe(false);
    expect(button('Mark as reviewed')?.disabled).toBe(true);
    await act(async () => store.discard(124));
    await act(async () => button('Mark as reviewed')!.click());
    await act(async () => store.discard(124));
    expect(button('Mark as reviewed')?.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await store.flush();
  }
});
