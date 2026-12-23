import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveController } from './SavePanel';
import { reviewSaveChanges, useSaveState, visitSaveTooltip } from './state';
import { useAuthStore } from '../../stores/auth';
import { tooltip } from './fixtures.testSupport';
import { useAiHunks } from '../../features/ai/hunkStore';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return { ...actual, apiUrl: 'https://api.example' };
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
vi.mock('./SaveSummary', () => ({ SaveSummary: () => createElement('div', null, 'SUMMARY') }));
vi.mock('../../features/navigation/ShellOverlay', () => ({
  ShellOverlay: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));
// Mirror the slot structure without <dialog>: body children first, footer after.
vi.mock('../../ui/Dialog', () => ({
  Dialog: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) =>
    createElement(
      'div',
      null,
      createElement('div', { 'data-body': '' }, children),
      createElement('div', { 'data-footer': '' }, footer),
    ),
}));
vi.mock('../../features/ai/hunkStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../features/ai/hunkStore')>();
  return {
    ...actual,
    useAiHunks: Object.assign(
      (selector: (state: ReturnType<typeof actual.useAiHunks.getState>) => unknown) =>
        selector(actual.useAiHunks.getState()),
      actual.useAiHunks,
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

describe('SaveController review dialog', () => {
  const originalAuth = useAuthStore.getState();
  beforeEach(() => {
    useAuthStore.setState({ user: { id: 1, login: 'alice', role: 'editor' } });
    useSaveState.setState({ locked: true, review: { changes: [], submitted: {} } });
  });
  afterEach(() => {
    useAuthStore.setState(originalAuth);
    useSaveState.getState().close();
  });
  const render = () => renderToStaticMarkup(createElement(SaveController));

  it('keeps the first save selection while its tooltip is open in the editor', () => {
    const selection = {
      changes: [{ hash: tooltip.hash, base: null, next: tooltip }],
      submitted: {},
    };
    useSaveState.setState({ review: selection });
    visitSaveTooltip();
    expect(render()).toBe('');
    expect(() =>
      reviewSaveChanges([{ hash: 456, base: null, next: { ...tooltip, hash: 456 } }]),
    ).toThrow('Finish the open save review first.');
    expect(useSaveState.getState().review).toBe(selection);
  });

  it('closes with ✕ (no Cancel button) and keeps the message beside Save in the foot', () => {
    useSaveState.setState({
      review: { changes: [{ hash: tooltip.hash, base: null, next: tooltip }], submitted: {} },
    });
    const html = render();
    expect(html).toContain('aria-label="Close"');
    expect(html).not.toContain('Cancel; keep local drafts');
    const foot = html.slice(html.indexOf('<footer'));
    expect(foot).toContain('aria-label="Commit message (optional)"');
    expect(foot).toContain('data-save-primary');
    // The message is written from the changes until the user types one.
    expect(foot).toContain('>Auto</span>');
    expect(foot).not.toContain('<textarea');
  });

  it('waits for every AI change in a saved tooltip to be kept or undone', () => {
    useSaveState.setState({
      review: { changes: [{ hash: tooltip.hash, base: null, next: tooltip }], submitted: {} },
    });
    useAiHunks.setState({ counts: { [tooltip.hash]: 2, 999: 5 } });
    try {
      const html = render();
      expect(html).toContain('Decide the 2 AI changes first: Keep or Reject each one');
      expect(html).toMatch(
        /<button[^>]*disabled[^>]*data-save-primary|data-save-primary[^>]*disabled/,
      );
    } finally {
      useAiHunks.setState({ counts: {} });
    }
    expect(render()).not.toContain('AI change');
  });

  it('draws no separate progress bar: progress lives in the Save button', () => {
    useSaveState.setState({ progress: { phase: 'saving', done: 2, total: 5, failed: null } });
    expect(render()).not.toContain('<progress');
  });
});
