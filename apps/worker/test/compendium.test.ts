import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Fixture, makePrivateKey } from './fixture.js';
let key: string;
let fixture: Fixture;
const calls: { url: string; method: string; body: unknown }[] = [];
let runs: unknown[];
let successes: unknown[];
let jobs: unknown[];
const jobsByRun = new Map<number, unknown[]>();
/** Artifacts by run ID, and the repository's under 'actions'. */
let artifacts: Record<string, unknown[]>;
/** Artifact lists that GitHub does not answer. */
let unreadable: string[];
/** By job ID, which is also the ID of its check run. */
let annotations: Record<string, unknown[]>;
let annotationReads: number;
let status: number;
const previous = {
  id: 1,
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-10-27T00:00:00Z',
  html_url: 'https://github.com/test-org/Compendium-data/actions/runs/1',
};
const completion = '2026-10-27T00:05:00Z';
const refreshJob = (completed_at: string) => ({
  name: 'refresh',
  conclusion: 'success',
  completed_at,
});
beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  fixture = new Fixture(key);
  calls.length = 0;
  runs = [];
  successes = [];
  jobs = [];
  jobsByRun.clear();
  artifacts = {};
  unreadable = [];
  annotations = {};
  annotationReads = 0;
  status = 200;
  const original = fixture.fetch.bind(fixture);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const checkRun = /\/check-runs\/(\d+)\/annotations$/.exec(url.pathname);
      if (checkRun) {
        annotationReads++;
        const answer = annotations[checkRun[1]!];
        return Response.json(answer ?? {}, { status: answer ? 200 : 403 });
      }
      if (url.pathname.includes('/actions/')) {
        calls.push({
          url: url.href,
          method: init?.method ?? 'GET',
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        if (url.pathname.endsWith('/dispatches')) return new Response(null, { status: 204 });
        if (url.pathname.endsWith('/artifacts')) {
          const owner = url.pathname.split('/').at(-2)!;
          return Response.json(
            { artifacts: artifacts[owner] ?? [] },
            { status: unreadable.includes(owner) ? 503 : 200 },
          );
        }
        const jobRun = /\/actions\/runs\/(\d+)\//.exec(url.pathname);
        if (jobRun) return Response.json({ jobs: jobsByRun.get(Number(jobRun[1])) ?? jobs });
        const workflow_runs = url.searchParams.get('status') === 'success' ? successes : runs;
        return Response.json(
          {
            workflow_runs: workflow_runs.slice(0, Number(url.searchParams.get('per_page'))),
          },
          { status },
        );
      }
      return original(input, init);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});
it('dispatches only the configured workflow repository/ref, and never fetches Google HTML', async () => {
  fixture.env.COMPENDIUM_REPO = 'Compendium-data';
  const response = await fixture.request('/compendium/refresh', 'POST');
  expect(response.status).toBe(202);
  expect(await response.json()).toMatchObject({ runId: null });
  expect(calls[0].url).toBe(
    'https://api.github.com/repos/test-org/Compendium-data/actions/workflows/compendium.yml/runs?branch=main&per_page=1',
  );
  expect(calls[1]).toMatchObject({ method: 'POST', body: { ref: 'main' } });
  expect(fixture.googleCalls).toBe(0);
});
it.each([3, 4, 99])('denies refresh/status for role user %s without dispatching', async (id) => {
  expect((await fixture.request('/compendium/refresh', 'POST', undefined, id)).status).toBe(403);
  expect((await fixture.request('/compendium/refresh/status', 'GET', undefined, id)).status).toBe(
    403,
  );
  expect(
    (await fixture.request('/compendium/refresh/status?includeHistory=1', 'GET', undefined, id))
      .status,
  ).toBe(403);
  expect(calls).toHaveLength(0);
});
it('returns progress and reuses an already queued/running refresh', async () => {
  const run = {
    id: 123,
    status: 'in_progress',
    conclusion: null,
    created_at: '2026-10-27T00:00:00Z',
    html_url: 'https://github.com/test-org/Compendium-data/actions/runs/123',
  };
  runs = [{ ...run, run_attempt: 1 }];
  const response = await fixture.request('/compendium/refresh/status');
  expect(await response.json()).toEqual({ run, successfulCheckAt: null });
  expect((await fixture.request('/compendium/refresh', 'POST')).status).toBe(202);
  expect(calls.every((call) => call.method === 'GET')).toBe(true);
});
it('reports completed, unchanged and failed runs without success-shaped fetch fallbacks', async () => {
  runs = [
    {
      id: 1,
      run_attempt: 1,
      status: 'completed',
      conclusion: 'failure',
      created_at: '2026-10-27T00:00:00Z',
      html_url: 'https://github.com/test-org/Compendium-data/actions/runs/1',
    },
  ];
  expect(await (await fixture.request('/compendium/refresh/status')).json()).toMatchObject({
    run: { status: 'completed', conclusion: 'failure' },
  });
  status = 404;
  expect((await fixture.request('/compendium/refresh', 'POST')).status).toBe(502);
  expect(calls.every((call) => call.method === 'GET')).toBe(true);
});

it.each(['pending', 'failed'])('loads the last success behind a newer %s run', async (state) => {
  const pending = state === 'pending';
  const run = {
    ...previous,
    id: 2,
    status: pending ? 'queued' : 'completed',
    conclusion: pending ? null : 'failure',
  };
  runs = [{ ...run, run_attempt: 1 }];
  successes = [{ ...previous, run_attempt: 2 }];
  jobs = [
    { name: 'refresh', conclusion: 'success', completed_at: completion, logs_url: 'private' },
  ];
  fixture.env.COMPENDIUM_REF = 'configured/ref';

  const response = await fixture.request('/compendium/refresh/status?includeHistory=1');
  expect(await response.json()).toMatchObject({ run, successfulCheckAt: completion });
  expect(calls.map(({ url }) => url.split('/Compendium-data')[1]).sort()).toEqual(
    [
      '/actions/workflows/compendium.yml/runs?branch=configured%2Fref&per_page=5',
      '/actions/workflows/compendium.yml/runs?branch=configured%2Fref&per_page=1&status=success',
      // A failed run is asked why, and the last good import comes from the importer's evidence first.
      ...(pending
        ? []
        : [
            '/actions/runs/2/artifacts?per_page=10',
            '/actions/runs/2/jobs?filter=latest&per_page=1',
            '/actions/artifacts?name=compendium-refresh-good&per_page=1',
          ]),
      '/actions/runs/1/jobs?filter=all&per_page=100',
    ].sort(),
  );
});

it.each(['queued', 'completed'])(
  'recovers the prior successful attempt when a rerun is %s',
  async (state) => {
    const run = {
      ...previous,
      id: 2,
      status: state,
      conclusion: state === 'queued' ? null : 'failure',
    };
    runs = [
      { ...run, run_attempt: 2 },
      { ...previous, run_attempt: 1 },
    ];
    jobsByRun.set(2, [
      { name: 'refresh', conclusion: run.conclusion, completed_at: '2026-10-27T00:08:00Z' },
      refreshJob(completion),
    ]);
    jobsByRun.set(1, [refreshJob('2026-10-27T00:03:00Z')]);

    const response = await fixture.request('/compendium/refresh/status?includeHistory=1');
    expect(await response.json()).toMatchObject({ run, successfulCheckAt: completion });
    expect(calls.some(({ url }) => url.includes('/runs/2/jobs?filter=all'))).toBe(true);
  },
);

it('uses the latest job completion even when it comes from an older workflow run', async () => {
  const newer = { ...previous, id: 2, created_at: '2026-10-27T00:04:00Z' };
  runs = [
    { ...newer, run_attempt: 1 },
    { ...previous, run_attempt: 2 },
  ];
  const rerunCompleted = '2026-10-27T00:07:00Z';
  jobsByRun.set(2, [refreshJob(completion)]);
  jobsByRun.set(1, [refreshJob('2026-10-27T00:01:00Z'), refreshJob(rerunCompleted)]);

  const response = await fixture.request('/compendium/refresh/status?includeHistory=1');
  expect(await response.json()).toEqual({ run: newer, successfulCheckAt: rerunCompleted });
  expect(calls).toHaveLength(3);
});

it.each([undefined, 'invalid'])(
  'preserves status and dispatch with attempt metadata %s',
  async (attempt) => {
    runs = [{ ...previous, run_attempt: attempt }];
    jobs = [refreshJob(completion)];
    const response = await fixture.request('/compendium/refresh/status');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ run: previous, successfulCheckAt: completion });
    expect(calls.at(-1)?.url).toContain('/runs/1/jobs?filter=latest&per_page=1');
    expect((await fixture.request('/compendium/refresh', 'POST')).status).toBe(202);
    expect(calls.at(-1)?.method).toBe('POST');
  },
);

it('bounds recent attempts to five run lookups before the older success fallback', async () => {
  runs = [7, 6, 5, 4, 3, 2].map((id) => ({
    ...previous,
    id,
    conclusion: 'failure',
    run_attempt: 2,
  }));
  successes = [{ ...previous, run_attempt: 1 }];
  jobsByRun.set(1, [refreshJob(completion)]);
  const response = await fixture.request('/compendium/refresh/status?includeHistory=1');
  expect(await response.json()).toMatchObject({ successfulCheckAt: completion });
  const jobsCalls = calls.filter(({ url }) => url.includes('/jobs?filter=all'));
  expect(jobsCalls.map(({ url }) => url.split('/actions/runs/')[1])).toEqual(
    [7, 6, 5, 4, 3, 1].map((id) => `${id}/jobs?filter=all&per_page=100`),
  );
  // Two lists, six runs, and three questions about the failed run.
  expect(calls).toHaveLength(11);
});

it('skips a secondary run with a null status and still checks valid older runs', async () => {
  const latest = { ...previous, id: 3 };
  runs = [
    { ...latest, run_attempt: 1 },
    { ...previous, id: 2, status: null, conclusion: null },
    { ...previous, run_attempt: 2 },
  ];
  const rerunCompleted = '2026-10-27T00:07:00Z';
  jobsByRun.set(3, [refreshJob(completion)]);
  jobsByRun.set(1, [refreshJob(rerunCompleted)]);

  const response = await fixture.request('/compendium/refresh/status?includeHistory=1');
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ run: latest, successfulCheckAt: rerunCompleted });
  expect(calls).toHaveLength(3);
  expect(calls.some(({ url }) => url.includes('/runs/2/jobs'))).toBe(false);
});

it('keeps the latest run status required for history, polling, and dispatch', async () => {
  runs = [{ ...previous, id: 2, status: null, conclusion: null }, previous];
  expect((await fixture.request('/compendium/refresh/status?includeHistory=1')).status).toBe(502);
  expect((await fixture.request('/compendium/refresh/status')).status).toBe(502);
  expect((await fixture.request('/compendium/refresh', 'POST')).status).toBe(502);
  expect(calls).toHaveLength(3);
  expect(calls.every(({ method, url }) => method === 'GET' && url.includes('/workflows/'))).toBe(
    true,
  );
});

it('reads only the latest successful job during refresh polling', async () => {
  runs = [{ ...previous, run_attempt: 1 }];
  jobs = [{ name: 'refresh', conclusion: 'success', completed_at: completion }];
  const response = await fixture.request('/compendium/refresh/status');
  expect(await response.json()).toMatchObject({ successfulCheckAt: completion });
  expect(calls).toHaveLength(2);
});

it('preserves completed progress when completion metadata cannot be read', async () => {
  runs = [{ ...previous, run_attempt: 1 }];
  jobs = [{ name: 'refresh', conclusion: 'success', completed_at: 'invalid' }];
  const response = await fixture.request('/compendium/refresh/status');
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    run: { conclusion: 'success' },
    successfulCheckAt: null,
  });
});

const failed = {
  ...previous,
  id: 9,
  event: 'workflow_dispatch',
  run_attempt: 1,
  conclusion: 'failure',
  created_at: '2026-10-27T05:00:05Z',
  updated_at: '2026-10-27T05:01:30Z',
  html_url: 'https://github.com/test-org/Compendium-data/actions/runs/9',
};
/** A run as the route returns it. */
const previousRun = (id: number) => ({ ...previous, id });
const artifact = (name: string, created_at = completion) => ({ name, created_at });
const history = async () =>
  (await fixture.request('/compendium/refresh/status?includeHistory=1')).json();

it('says where a failed import stopped, when, and when the last good one was', async () => {
  runs = [failed, { ...previous, run_attempt: 1 }];
  jobsByRun.set(9, [
    {
      name: 'refresh',
      conclusion: 'failure',
      completed_at: failed.updated_at,
      steps: [
        { name: 'Set up job', conclusion: 'success' },
        { name: 'Fetch and parse all Compendium tabs', conclusion: 'failure' },
      ],
    },
  ]);
  artifacts.actions = [artifact('compendium-refresh-good')];
  expect(await history()).toMatchObject({
    successfulCheckAt: completion,
    failure: {
      refused: false,
      reason: 'stopped at "Fetch and parse all Compendium tabs"',
      failedAt: failed.updated_at,
      runUrl: failed.html_url,
    },
  });
});

it.each(['failure', 'success'])(
  'names a sheet the importer refused, also when the scheduled run ended as %s',
  async (conclusion) => {
    runs = [{ ...failed, conclusion, event: 'schedule' }];
    successes = runs;
    jobsByRun.set(9, [refreshJob(failed.updated_at)]);
    artifacts['9'] = [artifact('compendium-refresh-rejected', failed.updated_at)];
    artifacts.actions = [artifact('compendium-refresh-good')];
    // The refusing run is no good check, however it ended.
    expect(await history()).toMatchObject({
      successfulCheckAt: completion,
      failure: { refused: true, failedAt: failed.updated_at, runUrl: failed.html_url },
    });
  },
);

it('still reports a failed import when its details cannot be read', async () => {
  runs = [{ ...failed, conclusion: 'timed_out' }];
  artifacts['9'] = [{ unexpected: true }];
  jobsByRun.set(9, [{ unexpected: true }]);
  expect(await history()).toMatchObject({
    failure: { refused: false, reason: 'ended as "timed_out"' },
  });
});

it('reports no failure after a later success, for a cancelled run, or before any run', async () => {
  const good = { ...previous, run_attempt: 1 };
  runs = [];
  expect(await history()).not.toHaveProperty('failure');
  runs = [{ ...failed, conclusion: 'cancelled' }, good];
  expect(await history()).not.toHaveProperty('failure');
  // An older run that was started again, and ended well after the failure.
  runs = [failed, { ...good, run_attempt: 2, updated_at: '2026-10-27T05:30:00Z' }];
  expect(await history()).not.toHaveProperty('failure');
  // A failure stays while the next try runs.
  runs = [{ ...failed, id: 10, status: 'in_progress', conclusion: null }, failed];
  expect(await history()).toHaveProperty('failure');
});

it('goes by the evidence of the latest attempt when a refusing run was started again', async () => {
  const again = {
    ...failed,
    event: 'schedule',
    run_attempt: 2,
    run_started_at: '2026-10-27T06:00:00Z',
    updated_at: '2026-10-27T06:01:30Z',
  };
  const refusal = artifact('compendium-refresh-rejected', failed.updated_at);
  artifacts['9'] = [artifact('compendium-refresh-good', again.updated_at), refusal];
  runs = [{ ...again, conclusion: 'success' }];
  jobsByRun.set(9, [refreshJob(again.updated_at)]);
  const good = await history();
  expect(good).not.toHaveProperty('failure');
  expect(good).toMatchObject({ successfulCheckAt: again.updated_at });
  // The second attempt failed for another reason, and left no evidence.
  artifacts['9'] = [refusal];
  runs = [again];
  jobsByRun.clear();
  expect(await history()).toMatchObject({ failure: { refused: false } });
});

it('never gives the time of a refusing run as a good import', async () => {
  runs = [{ ...failed, event: 'schedule', conclusion: 'success' }];
  successes = runs;
  jobsByRun.set(9, [refreshJob(failed.updated_at)]);
  artifacts['9'] = [artifact('compendium-refresh-rejected', failed.updated_at)];
  // The last good import's evidence is gone or cannot be read.
  expect(await history()).toMatchObject({ successfulCheckAt: null, failure: { refused: true } });
  // The same run, as the Refresh button's progress sees it.
  const progress = await fixture.request('/compendium/refresh/status');
  expect(await progress.json()).toMatchObject({ successfulCheckAt: null });
});

it('gives no time when the imports cannot be read, as a green scheduled run may have refused', async () => {
  const green = { ...previous, id: 8, event: 'schedule', run_attempt: 1 };
  runs = [failed, green];
  successes = [green];
  jobsByRun.set(8, [refreshJob(completion)]);
  unreadable = ['actions'];
  expect(await history()).toMatchObject({ successfulCheckAt: null, failure: { refused: false } });
  // Whether the green run itself refused is not known either.
  runs = [green];
  unreadable = ['8', 'actions'];
  expect(await history()).toEqual({ run: previousRun(8), successfulCheckAt: null });
  const progress = await fixture.request('/compendium/refresh/status');
  expect(await progress.json()).toEqual({ run: previousRun(8), successfulCheckAt: null });
  unreadable = ['8'];
  artifacts.actions = [artifact('compendium-refresh-good', '2026-10-26T00:00:00Z')];
  expect(await history()).toMatchObject({ successfulCheckAt: '2026-10-26T00:00:00Z' });
});

it.each(['failure', 'success'])(
  "names the refused tabs from the importer's own message on a %s run",
  async (conclusion) => {
    runs = [{ ...failed, conclusion, event: 'schedule' }];
    artifacts['9'] = [artifact('compendium-refresh-rejected', failed.updated_at)];
    jobsByRun.set(9, [{ ...refreshJob(failed.updated_at), id: 77, conclusion }]);
    const tabs = 'Arc (59 rows before, gone now), Weapon Perks (407 rows before, 195 now)';
    annotations['77'] = [
      { annotation_level: 'warning', title: '', message: 'Node.js 20 is deprecated.' },
      { annotation_level: 'failure', title: '', message: 'Process completed with exit code 1.' },
      {
        annotation_level: 'failure',
        title: 'Compendium sheet refused',
        message: `The sheet was refused after 3 reads, because these tabs lost more than a fifth of their rows or are gone: ${tabs}. The last good data stays online. If this was on purpose, start this workflow by hand with allow_shrink on.`,
      },
    ];
    expect(await history()).toMatchObject({ failure: { refused: true, tabs } });
    // The progress of a refresh does not show the message, so it does not ask for it.
    annotationReads = 0;
    await fixture.request('/compendium/refresh/status');
    expect(annotationReads).toBe(0);
    // Without the message, or without access to it, the refusal itself still shows.
    for (const answer of [annotations['77'].slice(0, 2), [], [{ unexpected: true }], undefined]) {
      annotations = answer ? { '77': answer } : {};
      const { failure } = await history();
      expect(failure).toMatchObject({ refused: true });
      expect(failure).not.toHaveProperty('tabs');
    }
    expect(annotationReads).toBe(4);
  },
);

it('reads no annotations for a good run or for another failure', async () => {
  runs = [{ ...previous, run_attempt: 1 }];
  jobs = [{ ...refreshJob(completion), id: 77 }];
  await history();
  runs = [failed];
  await history();
  expect(annotationReads).toBe(0);
});
