/* global document, getComputedStyle, innerWidth */
// Serve a production web build and exercise its public report route with the shared showcase.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { showcaseText } from '../../../packages/core/src/markup/showcase.ts';

const [dist = 'apps/web/dist', output = '.agents/render-parity-browser'] = process.argv.slice(2);
const baseline = process.env.RENDER_PARITY_BASELINE === '1';
await mkdir(output, { recursive: true });
const root = resolve(dist);
const contentTypes = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  const file = resolve(root, pathname === '/' ? 'index.html' : '.' + pathname);
  try {
    if (!file.startsWith(root + sep)) throw new Error('Outside dist');
    const bytes = await readFile(file);
    response.setHeader('Content-Type', contentTypes[extname(file)] ?? 'application/octet-stream');
    response.end(bytes);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
const executablePath = [
  process.env.REPORT_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium',
].find((path) => path && existsSync(path));
const hash = 218281600;
const commit = 'a'.repeat(40);
const item = {
  owner: hash,
  langs: ['en'],
  variant: 'enhanced',
  name: 'Feature showcase',
  icon: '',
  category: 'weapon-trait-enhanced',
  type: 'Weapon Trait Enhanced',
};
const source = showcaseText + '\n< table wide >\n|b2 Heading\n|c Center |r Right\n<$>';
const failures = [];
const runs = [];

let browser;
try {
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage();
  const symbolRequests = new Map();
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('response', (response) => {
    if (response.url().startsWith('https://www.bungie.net/common/destiny2_content/icons/'))
      symbolRequests.set(response.url(), response.status());
  });
  page.on('requestfailed', (request) => {
    if (request.url().startsWith('https://www.bungie.net/common/destiny2_content/icons/'))
      symbolRequests.set(request.url(), request.failure()?.errorText);
  });
  await page.route('**/editor-data-bundle/report-items.json', (route) =>
    route.fulfill({ json: { v: 1, sourceCommit: commit, items: { [hash]: item } } }),
  );
  await page.route(`**/${commit}/tooltips/*.json`, (route) =>
    route.fulfill({
      json: {
        text: { en: { text: route.request().url().endsWith(`/${hash}.json`) ? source : '' } },
      },
    }),
  );
  await page.route('**/api/**', (route) =>
    route.request().url().includes('/me')
      ? route.fulfill({ status: 401, json: {} })
      : route.fulfill({ json: [] }),
  );
  const cases = [390, 768, 1280].flatMap((width) =>
    ['light', 'dark'].flatMap((theme) =>
      (width === 390 ? [100, 120, 125] : [100, 125]).map((scale) => ({ width, theme, scale })),
    ),
  );
  for (const { width, theme, scale } of cases) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${origin}/#/report/${hash}?lang=en`);
    await page.evaluate(
      ({ theme, scale }) =>
        localStorage.setItem(
          'clarity-settings:device:v1',
          JSON.stringify({ theme, uiScale: scale }),
        ),
      { theme, scale },
    );
    await page.reload();
    const lines = page.locator('[data-line]');
    await lines.first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState('networkidle');
    const markup = await lines.evaluateAll((rows) => {
      const group = (name) =>
        rows.flatMap((row) => [...row.querySelectorAll(`[class*="_${name}_"]`)]);
      const style = (node) => node && getComputedStyle(node).color;
      const bold = group('bold').find((node) => node.textContent === 'Bold');
      const symbol = (name) => {
        const node = group(name).find((node) => name === 'enhancedArrow' || !node.textContent);
        if (!node) return null;
        const pseudo = getComputedStyle(node, '::before');
        return {
          width: parseFloat(pseudo.width),
          height: parseFloat(pseudo.height),
          content: pseudo.content,
        };
      };
      const c = group('elementText').filter((node) => node.className.includes('_solar_'));
      return {
        tint: c.map((node) => node.textContent).join(''),
        tintColor: style(c.at(0)),
        bold: bold && getComputedStyle(bold).fontWeight,
        exotic: style(group('yellow').find((node) => node.textContent === 'Exotic')),
        pve: style(group('pve').at(0)),
        pvp: style(group('pvp').at(0)),
        arrow: symbol('arrow'),
        enhancedArrow: symbol('enhancedArrow'),
        solar: symbol('solar'),
        wide: document.querySelector('td[colspan="2"]')?.colSpan,
        right: [...document.querySelectorAll('td')].find((td) => td.textContent.trim() === 'Right')
          ?.className,
        linkNavigable: rows.some((row) => !!row.querySelector('a[href]')),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    assert.equal(markup.overflow, false);
    assert.equal(markup.linkNavigable, false);
    assert.equal(markup.tint, 'Scorch');
    assert.notEqual(markup.pve, markup.pvp);
    assert.equal(markup.bold, '700');
    assert(markup.exotic && markup.tintColor);
    for (const symbol of [markup.arrow, markup.enhancedArrow, markup.solar]) {
      assert(symbol?.height > 0 && symbol.width > 0, JSON.stringify(markup));
    }
    const note = page.locator('[role="tooltip"]').filter({ hasText: 'This text is the note' });
    const state = { ...markup, note: await note.count() };
    const prefix = `${output}/${theme}-${width}-${scale}`;
    await page.screenshot({ path: `${prefix}.png`, fullPage: true });
    if (baseline) {
      assert.equal(state.note, 0);
      assert.equal(state.wide, undefined);
    } else {
      assert.equal(state.note, 1);
      assert.equal(state.wide, 2);
      assert.match(state.right, /_right_/);
      const term = page.locator('[aria-describedby][tabindex="0"]').filter({ hasText: 'Notes' });
      await term.focus();
      await note.waitFor({ state: 'visible' });
      await page.screenshot({ path: `${prefix}-note.png` });
      await term.press('Escape');
      await note.waitFor({ state: 'hidden' });
      const row = lines.filter({ hasText: 'Variables and math' });
      await row.focus();
      await row.press('Enter');
      await page.getByRole('textbox', { name: 'Note 1', exact: true }).waitFor();
      assert.match(await row.locator('mark').first().textContent(), /Variables/);
    }
    runs.push({ width, theme, scale, ...state });
  }
  assert.deepEqual(failures, []);
  assert.notEqual(runs[0].tintColor, runs[3].tintColor);
  await writeFile(`${output}/symbol-requests.json`, JSON.stringify([...symbolRequests], null, 2));
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
  await writeFile(`${output}/report-parity.json`, JSON.stringify({ runs, failures }, null, 2));
}
