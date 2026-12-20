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
  await act(async () => vi.advanceTimersByTime(60_000));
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

  failures = [{ ...outage, retry: 'stopped' }];
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(line()!.textContent).toContain('Automatic retries stopped after 3 tries.');
  // An unreadable answer changes nothing.
  apiRequest.mockImplementationOnce(async () => new Response('no', { status: 502 }));
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(line()).not.toBeNull();

  failures = [];
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(host.innerHTML).toBe('');
  // Nothing failing: nothing is asked again.
  const asked = apiRequest.mock.calls.length;
  await act(async () => vi.advanceTimersByTime(600_000));
  expect(apiRequest.mock.calls).toHaveLength(asked);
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
