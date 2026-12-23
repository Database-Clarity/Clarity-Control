// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../../stores/auth';
import type { OutputFailure } from '../../services/outputFailures';
import { PublishActivity } from './PublishActivity';

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock('../../services/api', async (original) => ({
  ...(await original<typeof import('../../services/api')>()),
  apiUrl: 'https://synthetic.invalid',
  apiRequest,
}));

const outage: OutputFailure = {
  scope: 'all',
  files: [],
  since: '2026-12-20T14:02:00Z',
  reason: "Bungie's data could not be loaded.",
  runUrl: 'https://github.com/test-org/scratch/actions/runs/41',
  retry: 'hourly',
};
let failures: OutputFailure[];
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  failures = [outage];
  apiRequest.mockReset();
  apiRequest.mockImplementation(async () => Response.json({ failures }));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  // The store outlives a visit: leave it without a failure.
  failures = [];
  await act(async () => vi.advanceTimersByTime(300_000));
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function show(role: 'maintainer' | 'editor' | 'translator') {
  useAuthStore.setState({ user: { id: 1, login: 'fixture', role } });
  await act(async () => root.render(createElement(PublishActivity, { queue: undefined })));
}
const line = () => host.querySelector('[data-status="outputs"]');

it('tells a maintainer what failed, since when, why, and where, until it is built', async () => {
  await show('maintainer');
  expect(apiRequest.mock.calls).toEqual([['/outputs/status']]);
  const text = line()!.textContent!;
  expect(text).toContain('App files are not up to date');
  expect(text).toMatch(/All 7 old files and the v2 files, since .*2026/);
  expect(text).toContain("Bungie's data could not be loaded. It is tried again every hour.");
  const link = line()!.querySelector('a')!;
  expect(link.href).toBe(outage.runUrl);
  expect(link.getAttribute('aria-label')).toBe('See the run: App files are not up to date');
  const reason = line()!.querySelector<HTMLElement>('[role="button"]')!;
  act(() => reason.click());
  expect(reason.getAttribute('aria-expanded')).toBe('true');

  // Every five minutes, and every minute while a retry runs.
  failures = [{ ...outage, retry: 'running' }];
  await act(async () => vi.advanceTimersByTime(299_000));
  expect(apiRequest).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTime(1_000));
  expect(line()!.textContent).toContain('It is being tried again now.');
  failures = [{ ...outage, retry: 'stopped' }];
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(line()!.textContent).toContain('Automatic retries stopped. It needs a fix.');
  // An unreadable answer changes nothing.
  apiRequest.mockImplementationOnce(async () => new Response('no', { status: 502 }));
  await act(async () => vi.advanceTimersByTime(300_000));
  expect(line()).not.toBeNull();

  failures = [];
  await act(async () => vi.advanceTimersByTime(300_000));
  expect(host.innerHTML).toBe('');
  // Nothing failing: nothing is asked again.
  const asked = apiRequest.mock.calls.length;
  await act(async () => vi.advanceTimersByTime(600_000));
  expect(apiRequest.mock.calls).toHaveLength(asked);
});

it('drops a late answer, and starts empty after a sign-out or a change of account or role', async () => {
  const answers: ((value: Response) => void)[] = [];
  apiRequest.mockImplementation(() => new Promise<Response>((resolve) => answers.push(resolve)));
  const answer = (i: number, list: OutputFailure[]) =>
    act(async () => answers[i]!(Response.json({ failures: list })));
  await show('maintainer');
  await answer(0, [{ ...outage, retry: 'running' }]);
  // Two questions are open: the newer one says built, the older one comes later.
  await act(async () => vi.advanceTimersByTime(120_000));
  expect(answers).toHaveLength(3);
  await answer(2, []);
  await answer(1, [outage]);
  expect(line()).toBeNull();

  for (const user of [null, { id: 2, login: 'other', role: 'maintainer' as const }]) {
    await act(async () => root.render(null));
    await show('maintainer');
    await answer(answers.length - 1, [outage]);
    expect(line()).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(300_000));
    await act(async () => useAuthStore.setState({ user }));
    expect(line()).toBeNull();
    // The answer asked for before the change comes after it.
    await answer(user ? answers.length - 2 : answers.length - 1, [outage]);
    expect(line()).toBeNull();
  }
});

it('names the files that did not build', async () => {
  failures = [
    { ...outage, scope: 'files', files: ['dim.json'], retry: 'never', runUrl: null },
    { ...outage, scope: 'v2', reason: 'The data site could not be updated.', retry: 'missing' },
  ];
  await show('maintainer');
  const lines = [...host.querySelectorAll('[data-status="outputs"]')].map((li) => li.textContent);
  expect(lines[0]).toMatch(/1 app file did not build · .*needs a fix\. dim\.json, since /);
  expect(lines[1]).toMatch(/The v2 app files are not up to date · .*not installed.* Since /);
  expect(host.querySelectorAll('a')).toHaveLength(1);
});

it.each(['editor', 'translator'] as const)(
  'asks nothing and shows nothing to a %s',
  async (role) => {
    await show(role);
    expect(apiRequest).not.toHaveBeenCalled();
    expect(host.innerHTML).toBe('');
  },
);
