/* global document, window, innerWidth */
// Run after a production web build; all report API traffic is intercepted.
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright-core';
const root = resolve('apps/web/dist-feedback');
// A free port and an evidence folder of the caller's choice (defaults: 5261, .agents).
const port = Number(process.env.REPORT_BROWSER_PORT || 5261);
const out = process.env.REPORT_BROWSER_OUT || '.agents';
mkdirSync(out, { recursive: true });
const server = createServer((req, res) => {
  const path = resolve(root, '.' + new URL(req.url, 'http://a').pathname);
  if (!path.startsWith(root)) return res.end();
  let f = path;
  if (!existsSync(f) || extname(f) === '') f = resolve(root, 'index.html');
  const b = readFileSync(f);
  res.setHeader(
    'Content-Type',
    {
      '.html': 'text/html',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.json': 'application/json',
      '.svg': 'image/svg+xml',
      '.woff2': 'font/woff2',
    }[extname(f)] || 'application/octet-stream',
  );
  res.setHeader('Content-Encoding', 'gzip');
  res.end(gzipSync(b));
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const executablePath = [
  process.env.REPORT_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium',
  '/usr/bin/google-chrome',
].find((p) => p && existsSync(p));
if (!executablePath) throw new Error('Set REPORT_BROWSER to a Chromium executable.');
const browser = await chromium.launch({ executablePath, headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    let options;
    window.turnstile = {
      render(_element, next) {
        options = next;
        return 'test';
      },
      execute() {
        options.callback('test-token');
      },
      reset() {},
      remove() {},
    };
  });
  await page.route(/\/me(?:\?|$)/, (route) =>
    route.fulfill({ status: 401, contentType: 'application/json', body: '{}' }),
  );
  await page.route(/\/reports(?:[/?]|$)/, (route) =>
    route.fulfill({
      status: route.request().method() === 'POST' ? 503 : 200,
      contentType: 'application/json',
      body:
        route.request().method() === 'POST'
          ? JSON.stringify({ error: 'Test service unavailable' })
          : '[]',
    }),
  );
  const requests = [];
  const bodyReads = [];
  page.on('response', (r) => {
    const read = (async () => {
      try {
        const b = await r.body();
        requests.push({
          url: r.url(),
          bytes: b.length,
          gzip: gzipSync(b).length,
          status: r.status(),
        });
      } catch {
        /* Aborted navigation responses need no body. */
      }
    })();
    bodyReads.push(read);
  });
  const full = await (
    await fetch(
      'https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data-bundle/report-items.json',
    )
  ).json();
  const cat = full;
  const assert = (await import('node:assert/strict')).default;
  const hash = '218281600';
  await page.goto(`http://127.0.0.1:${port}/#/feedback/${hash}?lang=en`);
  await page.locator('[data-line]').first().waitFor({ timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  await page
    .locator('img')
    .evaluateAll((imgs) => Promise.all(imgs.map((img) => img.decode().catch(() => {}))));
  await Promise.all(bodyReads);
  const wire = {
    hash,
    errors: [...errors],
    requests: [...requests],
    totalGzip: requests.reduce((n, r) => n + r.gzip, 0),
  };
  console.log(JSON.stringify(wire, null, 2));
  writeFileSync(`${out}/reports-slim-wire.json`, JSON.stringify(wire, null, 2));
  if (process.env.REPORT_BROWSER_WIRE_ONLY !== '1') {
    const matrix = [];
    if (process.env.REPORT_BROWSER_STATES_ONLY !== '1')
      for (const width of [390, 768, 1280])
        for (const theme of ['light', 'dark'])
          for (const scale of width === 390 ? [100, 120, 125] : [100, 125]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(
              ({ theme, scale }) =>
                localStorage.setItem(
                  'clarity-settings:device:v1',
                  JSON.stringify({ theme, uiScale: scale }),
                ),
              { theme, scale },
            );
            await page.reload();
            await page.locator('[data-line]').first().waitFor();
            await page.evaluate(() => document.fonts.ready);
            const overflow = await page.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            );
            const file = `${out}/slim-${width}-${theme}-${scale}.png`;
            await page.screenshot({ path: file, fullPage: true });
            matrix.push({ width, theme, scale, overflow, file });
          }
    // State transitions touched by entry/data loading: deep link, locale, account, picker, history, and unknown hash.
    await page.setViewportSize({ width: 1280, height: 900 });
    // Exercise compat's input, selection, restore, remark, and removal semantics on the compiled entry.
    await page.locator('[data-line]').first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('textbox', { name: 'Note 1', exact: true }).fill('First renderer note.');
    await page.locator('[data-line]').filter({ hasText: /\S/ }).nth(1).click();
    await page.getByRole('textbox', { name: 'Note 2', exact: true }).fill('Second renderer note.');
    await page.reload();
    await page.locator('[data-line]').first().waitFor();
    assert.equal(
      await page.getByRole('textbox', { name: 'Note 1', exact: true }).inputValue(),
      'First renderer note.',
    );
    assert.equal(
      await page.getByRole('textbox', { name: 'Note 2', exact: true }).inputValue(),
      'Second renderer note.',
    );
    await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('de');
    await page.getByRole('button', { name: 'Mark again', exact: true }).first().waitFor();
    await page.getByRole('button', { name: 'Mark again', exact: true }).first().click();
    await page.locator('[data-line]').first().click();
    assert.equal(
      await page.getByRole('textbox', { name: 'Note 1', exact: true }).inputValue(),
      'First renderer note.',
    );
    while (await page.getByRole('button', { name: 'Remove note', exact: true }).count())
      await page.getByRole('button', { name: 'Remove note', exact: true }).first().click();
    await page
      .getByRole('textbox', { name: 'Overall note', exact: true })
      .fill('Overall renderer note.');
    await page
      .getByRole('textbox', { name: /Video link/ })
      .first()
      .fill('https://discord.com/example');
    await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
    await page.getByText(/Discord links expire/).waitFor();
    await page
      .getByRole('textbox', { name: /Video link/ })
      .first()
      .fill('https://youtu.be/example');
    await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
    await page
      .getByText(/unavailable/)
      .first()
      .waitFor();
    assert.equal(
      await page.getByRole('textbox', { name: 'Overall note', exact: true }).inputValue(),
      'Overall renderer note.',
    );
    const pendingBeforeReload = await page.evaluate((hash) => {
      const draft = JSON.parse(sessionStorage.getItem(`clarity-report-draft:${hash}`));
      return draft.pending;
    }, hash);
    assert.ok(pendingBeforeReload);
    await page.reload();
    await page.locator('[data-line]').first().waitFor();
    await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
    await page
      .getByText(/unavailable/)
      .first()
      .waitFor();
    assert.deepEqual(
      await page.evaluate(
        (hash) => JSON.parse(sessionStorage.getItem(`clarity-report-draft:${hash}`)).pending,
        hash,
      ),
      pendingBeforeReload,
    );
    await page.getByRole('textbox', { name: 'Overall note', exact: true }).fill('');
    await page
      .getByRole('textbox', { name: /Video link/ })
      .first()
      .fill('');

    await page.getByRole('button', { name: /Account:/ }).click();
    await page.getByRole('dialog', { name: 'Account' }).waitFor();
    await page.keyboard.press('Escape');
    // The picker stays above the form; the lockup returns to the picker page.
    const search = page.getByRole('combobox', { name: 'Tooltip', exact: true });
    await search.waitFor();
    await page.getByRole('link', { name: 'Feedback home', exact: true }).click();
    await page.locator('[data-line]').first().waitFor({ state: 'detached' });
    await page.goBack();
    await page.locator('[data-line]').first().waitFor();
    await page.goForward();
    await page.locator('[data-line]').first().waitFor({ state: 'detached' });
    await search.waitFor();
    await search.fill(cat.items[hash].name);
    await page.getByRole('listbox', { name: 'Tooltips' }).waitFor();
    await search.press('ArrowDown');
    await search.press('ArrowUp');
    await search.press('Enter');
    await page.locator('[data-line]').first().waitFor();
    await page.goBack();
    await page.getByRole('listbox', { name: 'Tooltips' }).waitFor();
    assert.equal(await search.inputValue(), cat.items[hash].name);
    await page.getByRole('listbox', { name: 'Tooltips' }).getByRole('option').first().click();
    await page.locator('[data-line]').first().waitFor();
    await page.goBack();
    await search.fill('');
    await page.reload();
    assert.equal(await search.inputValue(), '');

    // Choosing a category or group only scopes the list: it opens when the reader asks for it,
    // and the picker (with its scope) stays above every entry and comes back with Back.
    const category = page.getByRole('combobox', { name: 'Category', exact: true });
    const weapon = page.getByRole('combobox', { name: 'Weapon', exact: true });
    const results = page.getByRole('listbox', { name: 'Tooltips', exact: true });
    const pickerChecks = [];
    const closed = async (step) => {
      const open = (await search.getAttribute('aria-expanded')) === 'true';
      pickerChecks.push({ step, open, passed: !open && (await results.count()) === 0 });
    };
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`http://127.0.0.1:${port}/#/feedback`);
      await search.waitFor();
      await page.waitForFunction(() => !document.querySelector('input[disabled]'));
      await category.click();
      const categories = page.getByRole('listbox', { name: 'Category', exact: true });
      await categories.getByRole('option', { name: 'Fragments', exact: true }).click();
      await closed(`${width} pointer category`);
      await category.focus();
      await page.keyboard.press('a');
      await categories.waitFor();
      await page.keyboard.press('Enter');
      await closed(`${width} keyboard category`);

      // A multi-entry exotic weapon group: open one entry, switch to another from the same picker.
      await category.click();
      await page.getByRole('option', { name: 'Exotic Weapons', exact: true }).click();
      await weapon.click();
      await page.getByRole('option', { name: 'Outbreak Perfected', exact: true }).click();
      await closed(`${width} group`);
      await search.click();
      await results.waitFor();
      const names = await results.getByRole('option').allInnerTexts();
      assert.ok(names.length > 1, 'Outbreak Perfected has several entries');
      await results.getByRole('option').nth(0).click();
      await page.locator('[data-line]').first().waitFor();
      const first = new URL(page.url()).hash;
      assert.equal(await weapon.textContent().then((t) => t?.includes('Outbreak Perfected')), true);
      await closed(`${width} entry 1`);
      await search.click();
      await results.waitFor();
      await results.getByRole('option').nth(1).click();
      await page.waitForURL((url) => url.hash !== first);
      await page.locator('[data-line]').first().waitFor();
      assert.equal(await weapon.textContent().then((t) => t?.includes('Outbreak Perfected')), true);
      await closed(`${width} entry 2`);
      await page.goBack();
      await page.waitForURL((url) => url.hash === first);
      await page.locator('[data-line]').first().waitFor();
      await page.goBack();
      await page.locator('[data-line]').first().waitFor({ state: 'detached' });
      const scope = new URLSearchParams(new URL(page.url()).hash.split('?')[1]);
      pickerChecks.push({
        step: `${width} Back to picker keeps scope`,
        passed:
          scope.get('category') === 'exotic-weapons' &&
          !!scope.get('group') &&
          (await weapon.textContent())?.includes('Outbreak Perfected') === true,
      });
      await closed(`${width} Back to picker`);
    }
    writeFileSync(`${out}/reports-picker-state.json`, JSON.stringify(pickerChecks, null, 2));
    assert.deepEqual(
      pickerChecks.filter((check) => !check.passed),
      [],
    );

    // Widening keeps the query and lets the user continue from the Tooltip field.
    const language = page.getByRole('combobox', { name: 'Language', exact: true });
    const wideningChecks = [];
    for (const [section, group, query, label] of [
      ['Fragments', null, 'Echo', 'Search all categories'],
      ['Exotic Weapons', 'Outbreak Perfected', 'Outbreak', 'Search all exotic weapons'],
    ]) {
      const widen = page.getByRole('button', { name: label, exact: true });
      const params = (url = new URL(page.url())) => new URLSearchParams(url.hash.split('?')[1]);
      const prepare = async () => {
        await page.goto(`http://127.0.0.1:${port}/#/feedback`);
        await category.click();
        await page.getByRole('option', { name: section, exact: true }).click();
        if (group) {
          await page.getByRole('combobox', { name: 'Weapon', exact: true }).click();
          await page.getByRole('option', { name: group, exact: true }).click();
        }
        await search.fill(query);
        await widen.waitFor();
      };
      const record = async (action, control, expanded) => {
        const focused = await control.evaluate((element) => element === document.activeElement);
        const open = (await search.getAttribute('aria-expanded')) === 'true';
        wideningChecks.push({ label, action, focused, open, passed: focused && open === expanded });
      };
      const awaitWidened = async () => {
        await page.waitForURL((url) => !params(url).has(group ? 'group' : 'category'));
        assert.equal(params().get('q'), query);
        assert.equal(params().has('category'), !!group);
      };

      await prepare();
      await page.keyboard.press('Tab');
      await record('Tab to widening button', widen, true);
      await page.keyboard.press('Escape');
      await record('Escape from widening button', search, false);
      await search.press('Alt+ArrowDown');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await awaitWidened();
      await record('Enter on widening button', search, true);

      await prepare();
      await widen.click();
      await awaitWidened();
      await record('Pointer widening', search, true);
      await page.locator('header').click({ position: { x: 160, y: 12 } });
      assert.equal(await results.count(), 0);

      await prepare();
      await page.keyboard.press('Tab');
      if (group) await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await record('Tab through widening controls to Language', language, false);
    }
    writeFileSync(`${out}/reports-widening.json`, JSON.stringify(wideningChecks, null, 2));
    assert.deepEqual(
      wideningChecks.filter((check) => !check.passed),
      [],
    );

    // A rendered identity must not be submitted after the live catalog remaps it.
    await page.goto(`http://127.0.0.1:${port}/#/feedback/${hash}?lang=en`);
    await page.locator('[data-line]').first().waitFor();
    const updatedCommit = 'b'.repeat(40);
    const updatedOwner = 50099999;
    const liveCatalog = {
      ...full,
      sourceCommit: updatedCommit,
      items: {
        ...full.items,
        [hash]: {
          ...full.items[hash],
          owner: updatedOwner,
          variant: `override:${updatedOwner}`,
          name: 'Updated owner',
        },
      },
    };
    await page.route('**/report-items.json', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(liveCatalog),
      }),
    );
    await page.route(`**/${updatedCommit}/tooltips/*.json`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          text: {
            en: {
              text: route.request().url().endsWith(`/${updatedOwner}.json`)
                ? 'Updated runtime tooltip.'
                : '',
            },
          },
        }),
      }),
    );
    await page.locator('[data-line]').filter({ hasText: /\S/ }).first().focus();
    await page.keyboard.press('Enter');
    await page
      .getByRole('textbox', { name: 'Note 1', exact: true })
      .fill('Keep this during refresh.');
    await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
    await page.getByText(/The tooltip changed\./).waitFor();
    assert.equal(
      await page.getByRole('textbox', { name: 'Note 1', exact: true }).inputValue(),
      'Keep this during refresh.',
    );
    await page.getByText('Updated runtime tooltip.', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: 'Mark again', exact: true }).waitFor();
    for (const width of [390, 1280])
      for (const theme of ['light', 'dark'])
        for (const scale of width === 390 ? [100, 125] : [100]) {
          await page.setViewportSize({ width, height: 900 });
          await page.evaluate(
            ({ theme, scale }) =>
              localStorage.setItem(
                'clarity-settings:device:v1',
                JSON.stringify({ theme, uiScale: scale }),
              ),
            { theme, scale },
          );
          await page.reload();
          await page.locator('[data-line]').filter({ hasText: /\S/ }).first().waitFor();
          await page.locator('[data-line]').filter({ hasText: /\S/ }).first().focus();
          await page.keyboard.press('Enter');
          await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
          await page.getByText('Updated runtime tooltip.', { exact: true }).first().waitFor();
          assert.equal(
            await page.evaluate(() => Number(document.documentElement.dataset.uiScale)),
            scale,
          );
          assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
            false,
          );
          await page.evaluate(() => window.scrollTo(0, 0));
          await page.screenshot({
            path: `${out}/slim-refreshed-${width}-${theme}-${scale}.png`,
            fullPage: true,
          });
        }
    await page.unroute('**/report-items.json');
    await page.goto(`http://127.0.0.1:${port}/#/feedback/4294967295`);
    await page
      .getByText(/has no Clarity tooltip/i)
      .first()
      .waitFor({ timeout: 10000 });
    writeFileSync(
      matrix.length ? `${out}/reports-slim-matrix.json` : `${out}/reports-slim-states.json`,
      JSON.stringify({ matrix, errors }, null, 2),
    );
    if (matrix.some((x) => x.overflow) || errors.length) throw new Error('Render QA failed');
  }
  await context.close();
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
