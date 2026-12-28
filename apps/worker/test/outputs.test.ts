import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.js';
import { maxTries, outputsMinute, type OutputFailure } from '../src/outputs.js';
import { Fixture, makePrivateKey, sha } from './fixture.js';

// A small model of the data repository, its Actions history, and the data site.
const hour = 3_600_000;
const T0 = Date.parse('2026-12-20T14:00:05Z');
const iso = (time: number) => new Date(time).toISOString().replace('.000Z', 'Z');
const steps = {
  bungie: "Stop because Bungie's data could not be loaded",
  build: 'Build the legacy files, deploy them to live, and write the publish pin',
  deploy: 'Deploy (one atomic Pages deployment)',
  verify: 'Verify immutable legacy input',
  handoff: 'Validate handoff refs',
  checkout: 'Check out live (output CAS base; the deploy pushes to it)',
};
type Job = {
  name: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string }[];
};
type Run = ReturnType<typeof run>;
let key: string;
let fixture: Fixture;
/** Publishes on `converter`, newest first: [sha, time]. */
let publishes: [string, number][];
let configSaved: number;
let pin: {
  pinId: string;
  converterSha: string;
  liveCommit: string;
  files: { name: string; outcome: string; sourceConverterSha: string }[];
};
let status: { pinId: string; builtAt: string } | null;
let notices: unknown[];
let runs: Record<string, Run[]>;
let jobs: Map<number, Job[]>;
let trigger: boolean;
/** `maintenance`: HTTP 200 without a manifest, as Bungie answers during its own maintenance. */
let bungieUp: boolean | 'maintenance';
let dispatches: unknown[];
let dispatchStatus: number;
let requests: string[];
let actionsToken: unknown[];
let breakGitHub: boolean;
let nextRun: number;
/** Publishes whose text equals another commit's. */
let texts: Record<string, string>;
/** GitHub paths that never answer. */
let hangs: string | undefined;

function run(id: number, created: number, conclusion: string | null, event = 'push') {
  return {
    id,
    event,
    status: conclusion === null ? 'in_progress' : 'completed',
    conclusion,
    created_at: iso(created),
    updated_at: iso(created + 5 * 60_000),
    html_url: `https://github.com/test-org/scratch/actions/runs/${id}`,
  };
}
/** Adds a run with one build job to a workflow's history. */
function ran(file: string, at: number, job: Job | null, event = 'push', conclusion = 'failure') {
  const id = ++nextRun;
  runs[file]!.unshift(run(id, at, conclusion, event));
  jobs.set(id, job ? [job] : []);
  return id;
}
/**
 * A build job that did not succeed, in its failed step (none: stopped). `verified`: how its check
 * of the publish ended: a retry or a push by hand has no publication, so there it is skipped.
 */
const failedJob = (
  name: string,
  step?: string,
  verified = step === steps.checkout || !step ? 'skipped' : 'success',
  conclusion = step ? 'failure' : 'cancelled',
): Job => ({
  name: `outputs / ${name}`,
  conclusion,
  steps: [
    { name: 'Set up job', conclusion: 'success' },
    ...(name === 'legacy' && step !== steps.verify
      ? [{ name: steps.verify, conclusion: verified }]
      : []),
    ...(step ? [{ name: step, conclusion: 'failure' }] : []),
  ],
});
/** The build of the newest publish succeeds. */
function built(at = Date.now()) {
  const [commit] = publishes[0]!;
  pin = {
    pinId: `${commit}-${nextRun}-1`,
    converterSha: commit,
    liveCommit: sha(700),
    files: files(commit),
  };
  status = { pinId: pin.pinId, builtAt: iso(at) };
}
const files = (commit: string) =>
  ['clarity', 'crayon', 'd2f', 'dim', 'lightgg', 'old', 'vaultZero'].map((name) => ({
    name: `${name}.json`,
    outcome: 'built',
    sourceConverterSha: commit,
  }));

beforeAll(async () => {
  key = await makePrivateKey();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  fixture = new Fixture(key);
  nextRun = 40;
  publishes = [[sha(601), T0 - 48 * hour]];
  configSaved = T0 - 72 * hour;
  built(T0 - 47 * hour);
  notices = [];
  runs = { 'main.yml': [], 'pipeline.yml': [], 'exports.yml': [] };
  jobs = new Map();
  trigger = true;
  bungieUp = true;
  dispatches = [];
  dispatchStatus = 204;
  requests = [];
  actionsToken = [];
  breakGitHub = false;
  texts = {};
  hangs = undefined;
  const original = fixture.fetch.bind(fixture);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(request instanceof Request ? request.url : String(request));
      requests.push(url.href);
      const path = url.pathname.replace('/repos/test-org/scratch', '');
      const query = url.searchParams;
      if (url.hostname === 'www.bungie.net')
        return bungieUp === true
          ? Response.json({ Response: { version: '1' }, ErrorCode: 1 })
          : Response.json(
              { ErrorCode: 5, Message: 'SystemDisabled' },
              { status: bungieUp ? 200 : 503 },
            );
      if (url.href === 'https://data.d2clarity.com/_build/status.json')
        return status ? Response.json(status) : new Response('', { status: 503 });
      if (url.href === 'https://data.d2clarity.com/_build/notices.json')
        return Response.json(notices);
      if (path.endsWith('/access_tokens') && String(init?.body).includes('actions')) {
        actionsToken.push(JSON.parse(String(init?.body)).permissions);
        return Response.json({ token: 'app', expires_at: iso(Date.now() + hour) });
      }
      if (hangs && path.startsWith(hangs)) return new Promise<Response>(() => {});
      const isOurs = path === '/commits' ? query.has('path') : path.startsWith('/actions/');
      if (breakGitHub && isOurs) return Response.json({}, { status: 500 });
      if (path === '/commits' && query.has('path')) {
        const entry = ([id, time]: [string, number]) => ({
          sha: id,
          commit: { committer: { date: iso(time) } },
        });
        const count = Number(query.get('per_page'));
        if (query.get('path') === 'exports') return Response.json([entry([sha(800), configSaved])]);
        if (query.get('path') === 'versions.json')
          return Response.json([entry([pin.liveCommit, T0 - 47 * hour])]);
        const from = publishes.findIndex(([id]) => id === query.get('sha'));
        return Response.json(publishes.slice(Math.max(from, 0)).slice(0, count).map(entry));
      }
      if (path === '/contents') {
        const text = texts[query.get('ref')!] ?? query.get('ref')!;
        return Response.json([{ name: 'liveDescriptions.json', sha: text }]);
      }
      if (path === '/contents/pins/latest.json')
        return Response.json({
          sha: sha(1),
          encoding: 'base64',
          content: btoa(JSON.stringify(pin)),
        });
      if (path === '/contents/.github/workflows/main.yml')
        return Response.json({ content: btoa(`on:\n${trigger ? '  workflow_dispatch:\n' : ''}`) });
      const listed = /^\/actions\/workflows\/([a-z]+\.yml)\/runs$/.exec(path)?.[1];
      if (listed || path === '/actions/runs') {
        // GitHub's filters: one status or conclusion, the event, and the creation time.
        const wanted = query.get('status');
        const event = query.get('event');
        const after = Date.parse(query.get('created')?.replace('>=', '') ?? '1970-01-01');
        const found = Object.entries(runs)
          .filter(([file]) => !listed || file === listed)
          .flatMap(([file, list]) =>
            list.map((item) => ({ ...item, path: `.github/workflows/${file}` })),
          )
          .filter(
            (item) =>
              (!wanted || item.status === wanted || item.conclusion === wanted) &&
              (!event || item.event === event) &&
              Date.parse(item.created_at) >= after,
          )
          .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
        return Response.json({
          total_count: found.length,
          workflow_runs: found.slice(0, Number(query.get('per_page'))),
        });
      }
      const id = /^\/actions\/runs\/(\d+)\/jobs$/.exec(path)?.[1];
      if (id) return Response.json({ jobs: jobs.get(Number(id)) ?? [] });
      if (path === '/actions/workflows/main.yml/dispatches') {
        dispatches.push(JSON.parse(String(init?.body)));
        if (dispatchStatus === 204)
          runs['main.yml']!.unshift(run(++nextRun, Date.now(), null, 'workflow_dispatch'));
        return new Response(null, { status: dispatchStatus });
      }
      return original(request, init);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** One run of the minute trigger that has the check, at `at`. */
async function tick(at = Date.now(), minute = outputsMinute) {
  vi.setSystemTime(at);
  requests = [];
  const pending: Promise<unknown>[] = [];
  worker.scheduled({ cron: '* * * * *', scheduledTime: minute * 60_000 }, fixture.env, {
    waitUntil: (p) => pending.push(p),
  });
  expect(pending).toHaveLength(minute === outputsMinute ? 2 : 1);
  const results = await Promise.allSettled(pending);
  expect(results.at(-1)!.status).toBe('fulfilled');
}
/** Ends the retry that is running. */
function finish(conclusion: string, job?: Job) {
  const current = runs['main.yml']![0]!;
  Object.assign(current, {
    status: 'completed',
    conclusion,
    updated_at: iso(Date.now() + 5 * 60_000),
  });
  if (job) jobs.set(current.id, [job]);
}
const failures = async () =>
  ((await (await fixture.request('/outputs/status')).json()) as { failures: OutputFailure[] })
    .failures;
/** A publish whose build fails at once. */
function outage(at = T0 - 30 * 60_000) {
  publishes.unshift([sha(602), at]);
  ran('pipeline.yml', at - 60_000, failedJob('legacy', steps.bungie));
}

describe('while every file is built', () => {
  it('starts nothing, shows nothing, and makes six small requests', async () => {
    await tick();
    expect(dispatches).toEqual([]);
    // The minute's own token and read, then: token, 2 commit reads, pin, and 2 data-site reads.
    expect(requests).toHaveLength(2 + 6);
    expect(await failures()).toEqual([]);
  });
  it('an engine installed without a new publish is not a failure', async () => {
    pin = { ...pin, converterSha: sha(650) };
    // The install commit has the newest publish as its latest input commit.
    await tick();
    expect(dispatches).toEqual([]);
    expect(await failures()).toEqual([]);
  });
  it('a data site that does not answer is not a failed build', async () => {
    status = null;
    await tick();
    expect(dispatches).toEqual([]);
    expect(await failures()).toEqual([]);
  });
});

describe('a Bungie outage', () => {
  it('waits while Bungie is down, starts one build when it is back, and clears itself', async () => {
    outage();
    expect(await failures()).toEqual([
      {
        scope: 'all',
        files: [],
        since: iso(T0 - 30 * 60_000),
        reason: "Bungie's data could not be loaded.",
        runUrl: 'https://github.com/test-org/scratch/actions/runs/41',
        retry: 'hourly',
      },
    ]);
    bungieUp = false;
    for (let i = 0; i < 6; i++) await tick(T0 + i * hour);
    // A long outage uses up none of the tries.
    expect(dispatches).toEqual([]);
    expect((await failures())[0]!.retry).toBe('hourly');

    bungieUp = true;
    await tick(T0 + 6 * hour);
    expect(dispatches).toEqual([{ ref: 'converter' }]);
    expect(requests.length).toBeLessThanOrEqual(2 + 21);
    expect((await failures())[0]).toMatchObject({ scope: 'all', retry: 'running' });
    finish('success');
    built();
    expect(await failures()).toEqual([]);
    await tick(T0 + 7 * hour);
    expect(dispatches).toHaveLength(1);
  });

  it('keeps the first time through a newer publish, whose own build then settles it', async () => {
    outage(T0 - 3 * hour);
    publishes.unshift([sha(603), T0 - 60_000]);
    runs['pipeline.yml']!.unshift(run(++nextRun, T0 - 2 * 60_000, null));
    expect(await failures()).toMatchObject([{ since: iso(T0 - 3 * hour), retry: 'running' }]);
    await tick();
    // The newer publish is building: no run on top of it.
    expect(dispatches).toEqual([]);
    Object.assign(runs['pipeline.yml']![0]!, { status: 'completed', conclusion: 'success' });
    built();
    await tick(T0 + hour);
    expect(dispatches).toEqual([]);
    expect(await failures()).toEqual([]);
  });
});

describe('a failure that stays', () => {
  it('is tried three times per publish, an hour apart, then says it stopped and why', async () => {
    publishes.unshift([sha(602), T0 - hour]);
    ran('pipeline.yml', T0 - hour, failedJob('legacy', steps.build));
    for (let i = 0; i < 8; i++) {
      await tick(T0 + i * hour);
      // A second trigger in the same hour starts nothing.
      await tick(T0 + i * hour + 60_000);
      if (runs['main.yml']![0]?.status === 'in_progress')
        finish('failure', failedJob('legacy', steps.build, 'skipped'));
      await tick(T0 + i * hour + 20 * 60_000);
    }
    expect(dispatches).toHaveLength(maxTries);
    expect(await failures()).toMatchObject([
      { scope: 'all', reason: 'The build stopped with an error.', retry: 'stopped' },
    ]);
    // A new publish gets its own tries.
    publishes.unshift([sha(603), T0 + 9 * hour]);
    vi.setSystemTime(T0 + 9 * hour);
    ran('pipeline.yml', T0 + 9 * hour, failedJob('legacy', steps.build));
    await tick(T0 + 10 * hour);
    expect(dispatches).toHaveLength(maxTries + 1);
  });

  it.each([
    ['queued', 'main.yml'],
    ['in_progress', 'pipeline.yml'],
    ['waiting', 'exports.yml'],
  ])('starts nothing while a run is %s (%s)', async (state, file) => {
    outage(T0 - 30 * hour);
    runs[file]!.unshift({ ...run(++nextRun, T0 - 20 * hour, null), status: state });
    await tick();
    expect(dispatches).toEqual([]);
    expect(await failures()).toHaveLength(1);
  });

  it('old files that stopped with an error or froze are shown and never retried', async () => {
    publishes.unshift([sha(602), T0 - hour]);
    nextRun = 90;
    built();
    Object.assign(pin.files[1]!, { outcome: 'carried', sourceConverterSha: sha(601) });
    Object.assign(pin.files[3]!, { outcome: 'frozen', sourceConverterSha: sha(601) });
    await tick();
    expect(dispatches).toEqual([]);
    const shared = {
      scope: 'files',
      since: iso(T0 - hour),
      runUrl: 'https://github.com/test-org/scratch/actions/runs/90',
      retry: 'never',
    };
    expect(await failures()).toEqual([
      {
        ...shared,
        files: ['crayon.json'],
        reason: 'The build of these files stopped with an error.',
      },
      {
        ...shared,
        files: ['dim.json'],
        reason: 'The new data would change fields that apps rely on.',
      },
    ]);
  });
});

/** Ordinary saves: each starts a pipeline run that builds nothing. */
function saves(count: number, from: number, conclusion: 'success' | 'cancelled' = 'success') {
  for (let i = 0; i < count; i++)
    ran(
      'pipeline.yml',
      from + i * 60_000,
      { name: 'pipeline / pipeline', conclusion },
      'push',
      conclusion,
    );
}

describe('a publish whose check refused it', () => {
  it.each([
    ['legacy', steps.verify],
    ['handoff', steps.handoff],
  ])('is never built by a retry (%s), however many saves follow', async (name, step) => {
    publishes.unshift([sha(602), T0 - 3 * hour]);
    ran('pipeline.yml', T0 - 3 * hour - 60_000, failedJob(name, step));
    for (let i = 0; i < 4; i++) {
      await tick(T0 + i * hour);
      saves(6, T0 + i * hour);
    }
    expect(dispatches).toEqual([]);
    expect(await failures()).toMatchObject([
      { scope: 'all', reason: 'The published data did not pass its check.', retry: 'never' },
    ]);
  });
  it('and with more failed runs than it reads, it starts nothing', async () => {
    publishes.unshift([sha(602), T0 - 3 * hour]);
    ran('pipeline.yml', T0 - 3 * hour, failedJob('legacy', steps.verify));
    for (let i = 0; i < 12; i++)
      ran('pipeline.yml', T0 - 2 * hour + i * 60_000, {
        name: 'pipeline / pipeline',
        conclusion: 'failure',
      });
    await tick();
    expect(dispatches).toEqual([]);
    expect((await failures())[0]!.retry).toBe('stopped');
  });
});

describe('what ordinary work cannot hide', () => {
  it('a build under way stays known through many saves', async () => {
    publishes.unshift([sha(602), T0 - 20 * 60_000]);
    runs['pipeline.yml']!.unshift(run(++nextRun, T0 - 25 * 60_000, null));
    saves(8, T0 - 15 * 60_000);
    await tick();
    expect(dispatches).toEqual([]);
    expect(await failures()).toEqual([]);
  });
  it('an outage stays the reason through saves and a failed config save', async () => {
    outage(T0 - 2 * hour);
    saves(8, T0 - hour);
    configSaved = T0 - 30 * 60_000;
    ran('exports.yml', configSaved, {
      name: 'site / legacy',
      conclusion: 'skipped',
    });
    ran('exports.yml', configSaved + 60_000, failedJob('handoff', steps.handoff));
    bungieUp = false;
    await tick();
    expect(dispatches).toEqual([]);
    expect(await failures()).toMatchObject([
      {
        reason: "Bungie's data could not be loaded.",
        runUrl: 'https://github.com/test-org/scratch/actions/runs/41',
        retry: 'hourly',
      },
    ]);
  });
  it("Bungie's maintenance page is not its data", async () => {
    outage();
    bungieUp = 'maintenance';
    for (let i = 0; i < 5; i++) await tick(T0 + i * hour);
    expect(dispatches).toEqual([]);
    bungieUp = true;
    await tick(T0 + 5 * hour);
    expect(dispatches).toHaveLength(1);
  });
});

describe('tries count from the change that is not built yet', () => {
  it('a config save after used-up tries is quiet while it builds, and gets its own', async () => {
    publishes.unshift([sha(602), T0 - 10 * hour]);
    for (let i = 0; i < 3; i++) ran('main.yml', T0 - (9 - i) * hour, null, 'workflow_dispatch');
    built(T0 - 6 * hour);
    configSaved = T0 - 60_000;
    runs['exports.yml']!.unshift(run(++nextRun, T0 - 50_000, null));
    await tick();
    expect(await failures()).toEqual([]);
    Object.assign(runs['exports.yml']![0]!, { status: 'completed', conclusion: 'failure' });
    jobs.set(nextRun, [failedJob('site', steps.deploy)]);
    expect(await failures()).toMatchObject([{ scope: 'v2', retry: 'hourly' }]);
    await tick(T0 + hour);
    expect(dispatches).toHaveLength(1);
  });
});

describe('a publish that was taken back during an outage', () => {
  it('leaves no notice and starts nothing: the files are right', async () => {
    outage(T0 - 2 * hour);
    publishes.unshift([sha(603), T0 - hour]);
    texts[sha(603)] = sha(601);
    ran('pipeline.yml', T0 - hour, failedJob('legacy', steps.bungie));
    await tick();
    expect(dispatches).toEqual([]);
    expect(await failures()).toEqual([]);
  });
});

describe('v2 files', () => {
  const notice = (path: string, message: string, retry: boolean) => ({
    project: path.split('/')[0],
    path,
    kind: 'build-failed',
    message,
    failed: { since: iso(T0 - 2 * hour), run: '77', retry },
  });

  it('a site that is behind its pin, or behind a config save, is built again', async () => {
    status!.pinId = 'older';
    ran('pipeline.yml', T0 - 2 * hour, failedJob('site', steps.deploy));
    await tick();
    expect(dispatches).toHaveLength(1);
    finish('success');
    built();
    configSaved = Date.now() + 60_000;
    vi.setSystemTime(T0 + hour);
    ran('exports.yml', configSaved, null, 'push', 'startup_failure');
    expect(await failures()).toMatchObject([
      { scope: 'v2', since: iso(configSaved), reason: 'The build ended without a result.' },
    ]);
    await tick(T0 + 2 * hour);
    expect(dispatches).toHaveLength(2);
  });

  it('retries files that ran out of time, and only shows files a retry cannot help', async () => {
    notices = [
      notice(
        'dim/v2/a.json',
        'The project config is invalid; the last published file stays',
        false,
      ),
      notice(
        'dim/v2/b.json',
        'The project config is invalid; the last published file stays',
        false,
      ),
      { project: 'dim', path: 'dim/v2/c.json', kind: 'compile', message: 'only information' },
    ];
    await tick();
    expect(dispatches).toEqual([]);
    expect(await failures()).toEqual([
      {
        scope: 'files',
        files: ['dim/v2/a.json', 'dim/v2/b.json'],
        since: iso(T0 - 2 * hour),
        reason: 'The project config is invalid; the last published file stays.',
        runUrl: 'https://github.com/test-org/scratch/actions/runs/77',
        retry: 'never',
      },
    ]);
    notices = [
      notice('dim/v2/a.json', 'Timed out: Over 60000 ms; the last published file stays', true),
    ];
    await tick(T0 + hour);
    expect(dispatches).toHaveLength(1);
    expect(await failures()).toMatchObject([{ files: ['dim/v2/a.json'], retry: 'running' }]);
  });
});

describe('runs that left no word', () => {
  it('a run that died shows once it is over, and a first build under way does not', async () => {
    publishes.unshift([sha(602), T0 - 2 * 60_000]);
    runs['pipeline.yml']!.unshift(run(++nextRun, T0 - 3 * 60_000, null));
    expect(await failures()).toEqual([]);
    Object.assign(runs['pipeline.yml']![0]!, { status: 'completed', conclusion: 'cancelled' });
    jobs.set(nextRun, [failedJob('legacy')]);
    expect(await failures()).toMatchObject([
      { scope: 'all', reason: 'The build was stopped before it finished.', retry: 'stopped' },
    ]);
    // Not even a run in the history.
    runs['pipeline.yml'] = [];
    vi.setSystemTime(T0 + hour);
    expect(await failures()).toMatchObject([
      {
        reason: 'The build ended without a result.',
        runUrl: 'https://github.com/test-org/scratch/actions/workflows/main.yml',
      },
    ]);
    // Nothing says that its check passed: the next save offers the publish again, with its check.
    await tick(T0 + hour);
    expect(dispatches).toEqual([]);
    expect((await failures())[0]!.retry).toBe('stopped');
  });
});

describe('old files are built again only after their publish passed its check', () => {
  // The tests below need this name in outputs.ts. Renamed in the workflow only, retries would end.
  it('which is a step of the legacy job in the workflow to install', () => {
    const workflow = readFileSync(
      new URL(
        '../../../scripts/publisher/template/.github/workflows/build-outputs.yml',
        import.meta.url,
      ),
      'utf8',
    );
    const legacy = /^ {2}legacy:$.*?(?=^ {2}\w+:$)/ms.exec(workflow.replaceAll('\r', ''))![0];
    expect(legacy).toContain(`- name: ${steps.verify}\n`);
  });

  const noStart = async (reason: string) => {
    for (let i = 0; i < 3; i++) await tick(T0 + i * hour);
    expect(dispatches).toEqual([]);
    expect(await failures()).toMatchObject([{ scope: 'all', reason, retry: 'stopped' }]);
  };
  beforeEach(() => publishes.unshift([sha(602), T0 - 2 * hour]));

  it("not when the publisher's own job failed after its push", async () => {
    ran('pipeline.yml', T0 - 2 * hour, { name: 'pipeline / pipeline', conclusion: 'failure' });
    await noStart('The build ended without a result.');
  });
  it('not when a checkout failed before the check', async () => {
    ran('pipeline.yml', T0 - 2 * hour, failedJob('legacy', steps.checkout));
    await noStart('The build could not load its files from GitHub.');
  });
  it('not when the refusal is in a re-run that GitHub dates before the publish', async () => {
    const id = ran('pipeline.yml', T0 - 9 * hour, failedJob('legacy', steps.verify));
    runs['pipeline.yml']!.find((item) => item.id === id)!.updated_at = iso(T0 - hour);
    await noStart('The build ended without a result.');
  });
  it('not after a push by hand, which has no check', async () => {
    ran('main.yml', T0 - 2 * hour, failedJob('legacy', steps.bungie, 'skipped'));
    await noStart("Bungie's data could not be loaded.");
  });
  it('not after a person stopped the build or its retry', async () => {
    ran(
      'pipeline.yml',
      T0 - 2 * hour,
      failedJob('legacy', undefined, 'success'),
      'push',
      'cancelled',
    );
    await noStart('The build was stopped before it finished.');

    ran('pipeline.yml', T0 - hour, failedJob('legacy', steps.build));
    await tick(T0 + 4 * hour);
    expect(dispatches).toHaveLength(1);
    finish('cancelled', failedJob('legacy', undefined, 'skipped'));
    const { id } = runs['main.yml']![0]!;
    for (let i = 5; i < 8; i++) await tick(T0 + i * hour);
    expect(dispatches).toHaveLength(1);
    expect(await failures()).toMatchObject([
      {
        reason: 'The build was stopped before it finished.',
        runUrl: `https://github.com/test-org/scratch/actions/runs/${id}`,
        retry: 'stopped',
      },
    ]);
  });
  it.each([
    ['failure', 'failure'],
    ['timed_out', 'timed_out'],
  ])('a build that ended as %s after its check starts once', async (run, job) => {
    ran(
      'pipeline.yml',
      T0 - 2 * hour,
      failedJob('legacy', job === 'failure' ? steps.build : undefined, 'success', job),
      'push',
      run,
    );
    await tick();
    expect(dispatches).toHaveLength(1);
  });
  it('a failed retry, which has no check, still gets its second try', async () => {
    ran('pipeline.yml', T0 - 2 * hour, failedJob('legacy', steps.build));
    await tick();
    finish('failure', failedJob('legacy', steps.bungie, 'skipped'));
    expect(await failures()).toMatchObject([
      { reason: "Bungie's data could not be loaded.", retry: 'hourly' },
    ]);
    await tick(T0 + hour);
    expect(dispatches).toHaveLength(2);
  });
  it('an older publish does not vouch for the newest', async () => {
    ran('pipeline.yml', T0 - 2 * hour, failedJob('legacy', steps.build));
    publishes.unshift([sha(603), T0 - hour]);
    ran('pipeline.yml', T0 - hour, { name: 'pipeline / pipeline', conclusion: 'failure' });
    await noStart('The build stopped with an error.');
  });
});

describe('limits and access', () => {
  it('without the installed trigger nothing is started, and the notice says so', async () => {
    outage();
    trigger = false;
    await tick();
    expect(dispatches).toEqual([]);
    expect((await failures())[0]!.retry).toBe('missing');
    expect(console.error).not.toHaveBeenCalled();
  });
  it('a refused start and an unreadable GitHub are logged and stop nothing', async () => {
    outage();
    dispatchStatus = 422;
    await tick();
    expect(dispatches).toHaveLength(1);
    expect(console.error).toHaveBeenCalledWith(
      'App files check failed',
      'GitHub did not start the build (422)',
    );
    breakGitHub = true;
    await tick(T0 + hour);
    expect(console.error).toHaveBeenCalledWith(
      'App files check failed',
      'GitHub request failed (500)',
    );
  });
  it('runs in one minute of the hour, after that minute has settled, and not with the purges', async () => {
    outage();
    for (const minute of [0, 30, outputsMinute - 1, outputsMinute + 1]) {
      await tick(T0, minute);
      expect(requests.filter((url) => url.includes('d2clarity.com'))).toEqual([]);
    }
    const pending: Promise<unknown>[] = [];
    worker.scheduled({ cron: '0 * * * *', scheduledTime: outputsMinute * 60_000 }, fixture.env, {
      waitUntil: (p) => pending.push(p),
    });
    expect(pending).toHaveLength(4); // the three purges, then the item list and the Compendium
    await Promise.allSettled(pending);
    expect(dispatches).toEqual([]);
    await tick();
    const own = requests.findIndex((url) => url.includes('d2clarity.com'));
    expect(requests.slice(0, own).some((url) => url.endsWith('/graphql'))).toBe(true);
    expect(requests.slice(own).some((url) => url.endsWith('/graphql'))).toBe(false);
    expect(dispatches).toHaveLength(1);
  });
  it('stays under 50 requests when the proof is in the last run it reads', async () => {
    publishes.unshift([sha(602), T0 - 20 * hour]);
    ran(
      'pipeline.yml',
      T0 - 19 * hour,
      failedJob('legacy', undefined, 'success', 'timed_out'),
      'push',
      'timed_out',
    );
    for (let i = 0; i < 2; i++) ran('pipeline.yml', T0 - 18 * hour, null, 'push', 'timed_out');
    for (let i = 0; i < 12; i++) ran('pipeline.yml', T0 - 17 * hour, null);
    ran(
      'main.yml',
      T0 - 2 * hour,
      failedJob('legacy', steps.bungie, 'skipped'),
      'workflow_dispatch',
    );
    bungieUp = false;
    await tick();
    const started = requests.length;
    expect(requests.filter((url) => url.includes('bungie.net'))).toHaveLength(3);
    requests.length = 0;
    await failures();
    expect(Math.max(started, requests.length)).toBeLessThan(50);
  });
  it('gives up on a GitHub that hangs, and a server error is not a missing trigger', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(5));
    outage();
    hangs = '/actions/runs';
    await tick();
    expect(console.error).toHaveBeenCalledWith(
      'App files check failed',
      'GitHub did not answer in time',
    );
    expect(dispatches).toEqual([]);
    hangs = undefined;
    breakGitHub = true;
    expect((await fixture.request('/outputs/status')).status).toBe(502);
  });
  it('one damaged line of the data site costs that line its detail only', async () => {
    const damaged = { project: 'dim', kind: 'build-failed' };
    notices = [
      {
        ...damaged,
        path: 'dim/v2/a.json',
        message: 'first',
        failed: { since: 'yesterday', run: '../../../evil', retry: false },
      },
      {
        ...damaged,
        path: 'dim/v2/b.json',
        message: 'second',
        failed: { since: iso(T0), run: '77', retry: false },
      },
    ];
    expect(await failures()).toMatchObject([
      { files: ['dim/v2/a.json'], since: null, runUrl: null },
      { files: ['dim/v2/b.json'], since: iso(T0), runUrl: expect.stringMatching(/runs\/77$/) },
    ]);
  });
  it('only maintainers may read it, with a read-only token', async () => {
    outage();
    for (const id of [2, 3, 4]) {
      const refused = await fixture.request('/outputs/status', 'GET', undefined, id);
      expect(refused.status).toBe(403);
    }
    expect((await fixture.request('/outputs/status', 'POST', {})).status).toBe(404);
    expect(actionsToken).toEqual([]);
    await failures();
    expect(actionsToken).toEqual([{ actions: 'read' }]);
    expect(dispatches).toEqual([]);
  });
});
