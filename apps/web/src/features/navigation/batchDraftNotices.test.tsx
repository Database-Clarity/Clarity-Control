// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';

beforeAll(() => {
  vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});
afterAll(() => vi.unstubAllEnvs());

it('shows the question whenever the editor of a batch says to answer it', async () => {
  const { useShellNotices } = await import('./useShellNotices');
  const { useBatchEditing } = await import('../tooltip/batchDestination');
  const { useAuthStore } = await import('../../stores/auth');
  const { batchDraftKey, createBatchDraftStorage, createBatchDraftStore, useBatchDraftStore } =
    await import('../../services/scheduled/batchDrafts');
  const batchId = '01JF00000000000000000000AA';
  const key = batchDraftKey(batchId, 10);
  const tooltip = (text: string): Tooltip => ({
    hash: 10,
    text: { en: { text, updatedAt: '2026-11-03T10:00:00.000Z', updatedBy: 'alice' } },
    associated: [],
  });
  const destination = { kind: 'batch' as const, batchId, batchName: 'December' };
  let reason: string | null | undefined;
  let notices: ReturnType<typeof useShellNotices> = [];
  function Probe() {
    notices = useShellNotices();
    reason = useBatchEditing(
      destination,
      undefined,
      undefined,
      true,
      false,
      false,
      () => {},
    )?.reason;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    useAuthStore.setState({ user: { id: 7, login: 'alice', role: 'editor' }, loading: false });
    await useBatchDraftStore.getState().activate(7);
    await act(async () =>
      root.render(
        <MemoryRouter>
          <Probe />
        </MemoryRouter>,
      ),
    );
    // The batch code loads on its own.
    await vi.waitFor(
      async () => {
        await act(async () => {});
        expect(reason).toContain('loading the batch listing');
      },
      { timeout: 15_000 },
    );
    const batchNotice = () => notices.find(({ id }) => id === 'batch-drafts-other-tab');

    // Another tab stores its version of the same batch draft first.
    const other = createBatchDraftStore(createBatchDraftStorage('other tab'));
    await other.getState().activate(7);
    await act(async () => {
      other.getState().editAt(key, tooltip('Saved'), 'en', 'Theirs', 'bob');
      await other.getState().flush();
      // Typed before the message of that write arrives here.
      useBatchDraftStore.getState().editAt(key, tooltip('Saved'), 'en', 'Mine', 'alice');
      await useBatchDraftStore.getState().flush();
    });
    expect(reason).toContain('Answer the notice above');
    expect(batchNotice()?.text).toContain('the same batch draft here and in another tab: 10.');
    expect(batchNotice()?.dismissible).toBe(false);
    expect(batchNotice()?.actions?.map(({ label }) => label)).toEqual(['Reload', 'Keep mine']);

    await act(async () => {
      batchNotice()!.actions![1]!.onClick();
      await useBatchDraftStore.getState().flush();
    });
    expect(batchNotice()).toBeUndefined();
    expect(reason).not.toContain('Answer the notice above');
    expect(useBatchDraftStore.getState()).toMatchObject({ error: null, external: false });
  } finally {
    await act(async () => root.unmount());
  }
}, 60_000);

it('asks before leaving only while a batch draft of the previous account is not stored', async () => {
  await import('../review/batches/saveDestination');
  const { useBatchDraftStore } = await import('../../services/scheduled/batchDrafts');
  await useBatchDraftStore.getState().flush();
  const asksToStay = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  expect(asksToStay()).toBe(false);
  useBatchDraftStore.setState({ previousAccountError: 'NOT stored' });
  expect(asksToStay()).toBe(true);
  useBatchDraftStore.getState().dismissPreviousAccountError();
  expect(asksToStay()).toBe(false);
});
