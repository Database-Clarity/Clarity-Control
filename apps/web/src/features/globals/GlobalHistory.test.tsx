// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { GlobalHistory } from './GlobalHistory';

const commit = (id: string) => ({
  commit: id.repeat(40),
  message: `Save ${id}`,
  author: 'second',
  date: '2026-01-01T00:00:00Z',
});

test('a failed read of the versions, or of one version, says so and can be tried again', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const history = vi
    .fn()
    .mockRejectedValueOnce(new Error('Broken history'))
    .mockResolvedValueOnce({ kind: 'retry', message: 'Offline' })
    .mockResolvedValue({ kind: 'ok', value: { page: 1, commits: [commit('a')] } });
  const historyVersion = vi
    .fn()
    .mockRejectedValueOnce(new Error('Broken version'))
    .mockResolvedValue({
      kind: 'ok',
      value: { commit: 'a'.repeat(40), entry: { definitions: { en: { body: 'Old body' } } } },
    });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const alert = () => document.querySelector('[role="alert"]')?.textContent;
  const retry = () =>
    act(async () => document.querySelector<HTMLButtonElement>('[data-retry]')!.click());
  try {
    await act(async () =>
      root.render(
        <GlobalHistory
          reader={{ history, historyVersion }}
          entry={{ id: 'g', revision: 'r' } as never}
          lang="en"
          saved="New body"
          canRestore
          onRestore={() => {}}
        />,
      ),
    );
    expect(alert()).toContain('Broken history');
    await retry();
    expect(alert()).toContain('Offline');
    await retry();
    expect(alert()).toBeUndefined();
    expect(history.mock.calls.map(([, page]) => page)).toEqual([1, 1, 1]);
    expect(host.textContent).toContain('Save a');
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[aria-label^="Compare version"]')!.click(),
    );
    expect(alert()).toContain('Broken version');
    await retry();
    expect(alert()).toBeUndefined();
    expect(document.body.textContent).toContain('Restore into draft');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
