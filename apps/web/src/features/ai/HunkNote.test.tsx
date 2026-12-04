// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../stores/auth';
import { HunkNote } from './HunkNote';
import { startProposal, useAiHunks } from './hunkStore';

vi.mock('../../ui/Popover', () => ({
  Popover: ({
    trigger,
    children,
  }: {
    trigger: ReactNode;
    children: ReactNode | ((close: () => void) => ReactNode);
  }) => (
    <div data-popover>
      <span data-trigger>{trigger}</span>
      {typeof children === 'function' ? children(() => undefined) : children}
    </div>
  ),
}));

let host: HTMLDivElement;
let root: Root;
const originalAuth = useAuthStore.getState();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useAuthStore.setState({
    ...originalAuth,
    user: { id: 1, login: 'StardustD2', role: 'maintainer', ai: 'own-key', aiArchive: true },
  });
  useAiHunks.setState({ counts: {}, sessions: {} });
  startProposal(123, {
    model: 'claude-sonnet-5-5',
    guideSha: 'a'.repeat(40),
    proposed: 'New.',
    changes: [{ id: 7, old: 'Old.', new: 'New.' }],
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useAuthStore.setState(originalAuth);
});

describe('AI change note control', () => {
  it('takes a note and shows the quiet marker', async () => {
    act(() => root.render(<HunkNote hunkId={7} />));
    const field = () => host.querySelector<HTMLTextAreaElement>('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        field(),
        'Wrong tone.',
      );
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(useAiHunks.getState().sessions[123]![0]!.changes[7]!.note).toBe('Wrong tone.');
    expect(host.querySelector('[data-trigger] svg')).not.toBeNull();
    expect(host.querySelector('[data-trigger] span[aria-hidden="true"]')).not.toBeNull();
    expect(field().maxLength).toBe(500);
  });

  it('is not offered to anyone but the owner', () => {
    useAuthStore.setState({
      ...originalAuth,
      user: { id: 2, login: 'bob', role: 'editor', ai: 'own-key' },
    });
    act(() => root.render(<HunkNote hunkId={7} />));
    expect(host.querySelector('textarea')).toBeNull();
    expect(host.textContent).toBe('');
  });
});
