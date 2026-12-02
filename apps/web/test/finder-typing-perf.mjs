// Run from the repository root with both production builds built for https://api.fixture.invalid.
// node apps/web/test/finder-typing-perf.mjs <perf-shared dir> <baseline dist> <out> [rounds] [CPUs]
/* global document, window */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [shared, baseline, output, rounds = '3', rates = '1,4'] = process.argv.slice(2);
assert(shared && baseline && output, 'Pass the shared harness, baseline dist, and output paths');
const out = resolve(output);
const sharedDir = resolve(shared);
const sharedModule = (file) => import(pathToFileURL(resolve(sharedDir, file)).href);
process.env.PERF_OUT = out;
process.env.MOCK_WORKTREE = process.cwd();
process.env.MOCK_DATA = resolve(sharedDir, 'typing/fixtures');
process.env.MOCK_HELP_DIST = resolve(baseline); // The shared fixture server's second dist directory.
await mkdir(out, { recursive: true });
const { base, helpBase, done, phone } = await sharedModule('../phone-compact-2-shots/lib.mjs');
const { attribute, endTrace, settlePaint, summary } = await sharedModule('uniform-walk.mjs');
const { traceEvents } = await sharedModule('trace-events.mjs');
const { prepare, matchKey } = await sharedModule('typing/key-match.mjs');

const cases = [
  { surface: 'header', route: '/t/4620383?g=all', field: 'Tooltip', query: 'navigator' },
  {
    surface: 'add',
    route: '/t/935202422',
    field: 'Search associated tooltips',
    query: 'incandescent',
  },
];

async function capture(url, arm, rate, round, { surface, route, field, query }) {
  const context = await phone({
    role: 'maintainer',
    theme: 'dark',
    scale: 100,
    width: 1280,
    desktop: 800,
  });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.goto(`${url}/#${route}`);
    await page.locator('.cm-content').waitFor({ timeout: 30000 });
    await page.waitForTimeout(1000);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    if (surface === 'add')
      await page.getByRole('button', { name: 'Add associated tooltip' }).click();
    const input = page.getByRole('combobox', { name: field, exact: true });
    const list = page.getByRole('listbox', { name: 'Tooltips' });
    await input.click();
    await list.getByRole('option').first().waitFor();
    const classes = await input.evaluate((element) => {
      const listbox = document.getElementById(element.getAttribute('aria-controls'));
      return [
        element,
        element.parentElement,
        listbox,
        listbox.parentElement,
        listbox.querySelector('[role="option"]'),
      ].flatMap((node) => [...node.classList]);
    });
    await settlePaint(page);
    await cdp.send('Tracing.start', {
      categories: 'devtools.timeline,blink.user_timing,toplevel',
      transferMode: 'ReturnAsStream',
    });
    const startTime = await input.evaluate((element) => {
      window.finderInputs = [];
      element.addEventListener(
        'input',
        (event) => {
          window.finderInputs.push({
            at: event.timeStamp,
            value: element.value,
            trusted: event.isTrusted,
          });
        },
        { capture: true },
      );
      return performance.mark('finder-typing-start').startTime;
    });
    await input.pressSequentially(query, { delay: 100 });
    await settlePaint(page);
    const inputs = await page.evaluate(() => {
      performance.mark('finder-typing-end');
      return window.finderInputs;
    });
    const results = await list.getByRole('option').allTextContents();
    assert(results.length, `No ${surface} results for ${query}`);
    assert.deepEqual(
      inputs.map(({ value, trusted }) => [value, trusted]),
      [...query].map((_, index) => [query.slice(0, index + 1), true]),
    );

    const trace = `${surface}-${arm}-${rate}x-${round}.json`;
    await endTrace(cdp, trace);
    // Recent Chromium builds give the thread's top-level task a qualified name.
    const events = Array.from(traceEvents(resolve(out, trace)), (event) =>
      event.name === 'ThreadControllerImpl::RunTask' ? { ...event, name: 'RunTask' } : event,
    );
    const start = events.find((event) => event.name === 'finder-typing-start');
    assert(start, 'Missing typing start marker');
    const main = (event) => event.pid === start.pid && event.tid === start.tid;
    const end = events.find((event) => main(event) && event.name === 'finder-typing-end');
    assert(end, 'Missing typing end marker');
    const offset = start.ts - startTime * 1000;
    const toTrace = (time) => offset + time * 1000;
    const keys = events
      .filter(
        (event) =>
          main(event) &&
          event.name === 'EventTiming' &&
          event.ph === 'b' &&
          event.args?.data?.type === 'keydown' &&
          toTrace(event.args.data.timeStamp) >= start.ts &&
          toTrace(event.args.data.timeStamp) <= end.ts,
      )
      .map((event) => event.args.data)
      .sort((a, b) => a.timeStamp - b.timeStamp);
    assert.equal(keys.length, query.length, 'EventTiming key count');
    // The shared matcher treats editor Paint nodes as its fallback. Admit only Finder nodes here.
    const scopedPaints = events.map((event) => {
      if (event.name !== 'Paint' || !event.args?.data) return event;
      const data = event.args.data;
      const nodeName = classes.some((name) => data.nodeName?.includes(name)) ? 'cm-finder' : '';
      return { ...event, args: { ...event.args, data: { ...data, nodeName } } };
    });
    const prepared = prepare(scopedPaints, start);
    const keyTimings = keys.map((key, index) =>
      matchKey(prepared, offset, key, keys[index + 1]?.timeStamp ?? Infinity, inputs, (from, to) =>
        attribute(events, toTrace(from), toTrace(to), start.pid, start.tid),
      ),
    );
    const longTasks = prepared.longTasks
      .filter(({ s, e }) => e > start.ts && s < end.ts)
      .map(({ s, e }) => (e - s) / 1000);
    return { arm, rate, round, surface, route, results, trace, keyTimings, longTasks };
  } finally {
    await context.close();
  }
}

const captures = [];
try {
  for (const rate of rates.split(',').map(Number)) {
    for (let round = 0; round < Number(rounds); round++) {
      const arms = [
        ['v2', helpBase],
        ['candidate', base],
      ];
      if (round % 2) arms.reverse();
      for (const scenario of cases) {
        const pair = [];
        for (const [arm, url] of arms) pair.push(await capture(url, arm, rate, round, scenario));
        assert.deepEqual(pair[0].results, pair[1].results, `Different ${scenario.surface} results`);
        captures.push(...pair);
      }
    }
  }
  await writeFile(resolve(out, 'captures.json'), JSON.stringify(captures, null, 2));
  for (const rate of rates.split(',').map(Number))
    for (const { surface } of cases) {
      // Compare the same physical key index in each paired round.
      const baseRows = captures.filter(
        (run) => run.rate === rate && run.surface === surface && run.arm === 'v2',
      );
      const candRows = captures.filter(
        (run) => run.rate === rate && run.surface === surface && run.arm === 'candidate',
      );
      const pairs = baseRows.flatMap((run, i) =>
        run.keyTimings.map((row, j) => [row, candRows[i].keyTimings[j]]),
      );
      const matched = pairs.filter((pair) => pair.every((row) => row.matched));
      assert(
        matched.length / pairs.length >= 0.99,
        `Too few matched ${rate}x ${surface} key pairs`,
      );
      for (const [arm, rows, at] of [
        ['v2', baseRows, 0],
        ['candidate', candRows, 1],
      ]) {
        const presented = matched.map((pair) => pair[at].presentedMs);
        const main = matched.map((pair) => pair[at].matchedWindow.ownAppMainWallMs);
        console.log(
          JSON.stringify({
            rate,
            surface,
            arm,
            matched: matched.length,
            keys: pairs.length,
            presented: summary(presented),
            main: summary(main),
            over16: presented.filter((ms) => ms > 16).length,
            maxTask: Math.max(0, ...rows.flatMap((row) => row.longTasks)),
          }),
        );
      }
    }
} finally {
  await done();
}
