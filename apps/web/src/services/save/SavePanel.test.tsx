import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { SaveController, SavePanel } from './SavePanel';
import { useSaveNotice } from './notice';
import { useSaveState } from './state';
import { useDraftStore } from '../../stores/drafts';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { openDraftSaveReview, saveableDraftCount } from './openReview';

const mockApi = vi.hoisted(() => ({ apiUrl: 'https://api.example' as string | undefined }));
vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    get apiUrl() {
      return mockApi.apiUrl;
    },
  };
});
vi.mock('./state', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./state')>();
  return {
    ...actual,
    useSaveState: Object.assign(
      (selector: (state: ReturnType<typeof actual.useSaveState.getState>) => unknown) =>
        selector(actual.useSaveState.getState()),
      actual.useSaveState,
    ),
  };
});
vi.mock('./notice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./notice')>();
  return {
    ...actual,
    useSaveNotice: Object.assign(
      (selector: (state: ReturnType<typeof actual.useSaveNotice.getState>) => unknown) =>
        selector(actual.useSaveNotice.getState()),
      actual.useSaveNotice,
    ),
  };
});
vi.mock('../../features/navigation/ShellOverlay', () => ({
  ShellOverlay: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));
vi.mock('../../ui/Dialog', () => ({
  Dialog: ({ title }: { title: string }) => createElement('div', { 'data-dialog': title }),
}));
vi.mock('../../stores/drafts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stores/drafts')>();
  return {
    ...actual,
    useDraftStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useDraftStore.getState>) => unknown) =>
        selector(actual.useDraftStore.getState()),
      actual.useDraftStore,
    ),
  };
});
vi.mock('../../stores/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stores/auth')>();
  return {
    ...actual,
    useAuthStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useAuthStore.getState>) => unknown) =>
        selector(actual.useAuthStore.getState()),
      actual.useAuthStore,
    ),
  };
});
vi.mock('../../stores/data', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../stores/data')>();
  return {
    ...actual,
    useDataStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useDataStore.getState>) => unknown) =>
        selector(actual.useDataStore.getState()),
      actual.useDataStore,
    ),
  };
});

function tooltip(hash: number, text: string): Tooltip {
  return {
    hash,
    text: { en: { text, updatedAt: '2026-10-27T00:00:00Z', updatedBy: 'owner' } },
    associated: [],
  };
}
const draft = { base: tooltip(1, 'a'), next: tooltip(1, 'b') };

function render() {
  return renderToStaticMarkup(createElement(SavePanel, { className: 'dock' }));
}
function buttonDisabled(html: string) {
  return /<button[^>]*disabled/.test(html);
}

describe('SavePanel drafts summary', () => {
  const originalDrafts = useDraftStore.getState();
  const originalAuth = useAuthStore.getState();
  const originalData = useDataStore.getState();
  beforeEach(() => {
    mockApi.apiUrl = 'https://api.example';
    useSaveState.setState({ locked: false, review: null });
    useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'editor' } });
    useDraftStore.setState({ drafts: { 1: draft } });
    useSaveNotice.setState({ notice: null });
  });
  afterEach(() => {
    useDraftStore.setState(originalDrafts);
    useAuthStore.setState(originalAuth);
    useDataStore.setState(originalData);
    useSaveState.setState({ locked: false, review: null });
  });

  it('shows the count and the review action', () => {
    useDraftStore.setState({ drafts: {} });
    const empty = render();
    expect(empty).toContain('No local drafts');
    expect(empty).toContain('class="dock"');
    expect(empty).not.toContain('data-dialog');
    useDraftStore.setState({ drafts: { 1: draft } });
    const html = render();
    expect(html).toContain('>1 local draft<');
    expect(html).toContain('Review and save draft');
    expect(buttonDisabled(html)).toBe(false);
  });

  it('keeps the last save result in the shell store, not in the popover', () => {
    useSaveNotice.setState({ notice: 'Saved 1 tooltip(s) in abc12345.' });
    expect(render()).toContain('Saved 1 tooltip(s) in abc12345.');
  });

  it('disables the review button while a review is open; the controller owns the dialog', () => {
    useDraftStore.setState({ drafts: {} });
    useSaveState.setState({ locked: true, review: { changes: [], submitted: {} } });
    expect(buttonDisabled(render())).toBe(true);
    // The dialog is the always-mounted controller's, so closing the popover can never drop it.
    expect(render()).not.toContain('data-dialog');
    expect(renderToStaticMarkup(createElement(SaveController))).toContain('data-save-primary');
  });

  it('disables the button without an API URL', () => {
    mockApi.apiUrl = undefined;
    expect(buttonDisabled(render())).toBe(true);
  });

  it('disables the button for a user without a role', () => {
    useAuthStore.setState({ user: { id: 2, login: 'bob', role: null } });
    expect(buttonDisabled(render())).toBe(true);
  });

  it('disables the button with zero drafts', () => {
    useDraftStore.setState({ drafts: {} });
    expect(buttonDisabled(render())).toBe(true);
  });

  it('keeps recovered enhanced drafts out of the submitted snapshot and saves the rest', () => {
    const base = tooltip(10, 'Source.\n\nenhanced (\n<enhanced/> Bonus.\n)');
    const enhanced = tooltip(11, 'import main from 10');
    const separate = tooltip(12, 'Separately authored enhanced text.');
    const before = {
      items: Object.fromEntries(
        [10, 11, 12].map((hash) => [
          hash,
          {
            hash,
            categoryId: hash === 10 ? 'weapon-perk' : 'weapon-perk-enhanced',
            name: 'Perk',
            icon: '',
            inGameDescription: '',
            ...(hash !== 10 && { baseHash: 10 }),
          },
        ]),
      ),
      aliases: {},
      categories: [],
      bundle: {
        sourceCommit: 'saved',
        generatedAt: '2026-11-28T00:00:00Z',
        permissions: { users: {} },
        pushed: {},
        tooltips: { 10: base, 11: enhanced, 12: separate },
      },
    } satisfies EditorData;
    useDataStore.setState({ data: before });
    const recovered = {
      base: enhanced,
      next: tooltip(11, '<<<<<<< mine\nOld text\n=======\nOriginal source\n>>>>>>> theirs'),
    };
    useDraftStore.setState({ drafts: { 11: recovered } });
    expect(saveableDraftCount({ 11: recovered }, before)).toBe(0);
    expect(buttonDisabled(render())).toBe(true);
    openDraftSaveReview();
    expect(useSaveState.getState().review).toBeNull();

    const authored = { base: separate, next: tooltip(12, 'Edited enhanced wording.') };
    const mixed = { 1: draft, 11: recovered, 12: authored };
    useDraftStore.setState({ drafts: mixed });
    expect(saveableDraftCount(mixed, before)).toBe(2);
    expect(render()).toContain('Review and save 2 drafts');
    expect(buttonDisabled(render())).toBe(false);
    openDraftSaveReview();
    expect(useSaveState.getState().review?.changes.map(({ hash }) => hash)).toEqual([1, 12]);
    expect(useSaveState.getState().review?.submitted).toEqual({ 1: draft, 12: authored });
    expect(useDraftStore.getState().drafts).toBe(mixed);
  });

  it('says "Resolve n conflicts" instead of offering the review while blocks remain', () => {
    const marked =
      '<<<<<<< mine\nm\n=======\nt\n>>>>>>> theirs\n<<<<<<< mine\nm2\n=======\nt2\n>>>>>>> theirs';
    useDraftStore.setState({ drafts: { 1: { base: tooltip(1, 'a'), next: tooltip(1, marked) } } });
    const html = render();
    expect(html).toContain('Resolve 2 conflicts');
    expect(html).not.toContain('Review and save');
    expect(html).toContain('data-drafts-resolve');
    useDraftStore.setState({
      drafts: {
        1: {
          base: tooltip(1, 'a'),
          next: tooltip(1, '<<<<<<< mine\nm\n=======\nt\n>>>>>>> theirs'),
        },
      },
    });
    expect(render()).toContain('Resolve 1 conflict<');
  });

  it('another tab writing stops nothing until a conflict is open', () => {
    useDraftStore.setState({ external: true });
    // No open conflict: another tab writing does not stop an ordinary review.
    expect(buttonDisabled(render())).toBe(false);
    const marked = '<<<<<<< mine\nm\n=======\nt\n>>>>>>> theirs';
    useDraftStore.setState({ drafts: { 1: { base: tooltip(1, 'a'), next: tooltip(1, marked) } } });
    expect(render()).toContain('Resolve 1 conflict');
  });
});
