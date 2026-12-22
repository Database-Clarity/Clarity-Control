/* global document, window, getComputedStyle, localStorage, PerformanceObserver */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startHarnessServer } from './harness-server.mjs';

// Draft updates (stored drafts for tooltips that have text) in the real shell on the
// draft-loader fixture: a number fix, a rewrite, a base and enhanced pair, a new association, a
// text changed since, and a rejected draft. 390, 768, and 1280, both themes.
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.argv[2] ?? resolve(web, '../../.agents/work/DRAFT-UPDATES/shots');
await mkdir(shots, { recursive: true });
const port = Number(process.env.PORT ?? 5431);
const server = await startHarnessServer(web, port);
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});

const trigger = (page) => page.getByRole('button', { name: 'Load draft…' });
const changes = (page) => page.getByRole('button', { name: /^\d+ changes?$/ });
const go = async (page, hash, query = '') => {
  await page.evaluate((to) => (window.location.hash = to), `#/t/${hash}?lang=en${query}`);
  await page.waitForTimeout(700);
};
async function open(theme, width, { role = 'maintainer', hash = 4000, scale = 100 } = {}) {
  const phone = width === 390;
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    colorScheme: theme,
    hasTouch: phone,
    isMobile: phone,
  });
  await context.addInitScript((value) => {
    localStorage.setItem('clarity-settings:device:v1', JSON.stringify({ uiScale: value }));
    window.longTasks = [];
    new PerformanceObserver((list) =>
      window.longTasks.push(...list.getEntries().map((entry) => Math.round(entry.duration))),
    ).observe({ type: 'longtask' });
  }, scale);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${port}/test/draft-loader.html`, {
    timeout: 120_000, // The first page builds every module.
  });
  await page.locator('header').first().waitFor();
  await page.evaluate((who) => window.shellFixture.role(who), role);
  await page.evaluate((to) => (window.location.hash = to), `#/t/${hash}?lang=en`);
  await page.locator('.cm-content').first().waitFor();
  return { context, page, errors };
}
const fits = async (page, label) => {
  const wide = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - window.innerWidth,
    clipped: [
      ...document.querySelectorAll('[role="dialog"] button, [aria-label="Editor tools"] button'),
    ]
      .filter((el) => el.clientWidth && getComputedStyle(el).overflow !== 'visible')
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.textContent),
  }));
  assert.ok(wide.page <= 0, `${label}: page overflows by ${wide.page}`);
  assert.deepEqual(wide.clipped, [], `${label}: clipped controls`);
};
const headerBoxes = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="group"][aria-label="Editor tools"] button')].map((el) => {
      const box = el.getBoundingClientRect();
      return `${el.textContent.trim() || el.getAttribute('aria-label')}@${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.width)}`;
    }),
  );
async function load(page) {
  await trigger(page).waitFor({ timeout: 5000 });
  await trigger(page).click();
  await page.getByRole('button', { name: 'Load draft', exact: true }).click();
  await changes(page).waitFor();
}

async function matrix(theme, width, alone = false) {
  const { context, page, errors } = await open(theme, width);
  const label = `${theme}-${width}`;
  const before = await headerBoxes(page);
  await trigger(page).waitFor({ timeout: 5000 });
  assert.deepEqual(await headerBoxes(page), before, `${label}: the offer moves nothing`);
  await page.screenshot({ path: `${shots}/${label}-1-offer.png` });
  await trigger(page).click();
  await page.getByText('Why the text changed').waitFor();
  await fits(page, `${label} popover`);
  await page.screenshot({ path: `${shots}/${label}-2-popover.png` });
  await page.evaluate(() => (window.longTasks.length = 0));
  await page.getByRole('button', { name: 'Load draft', exact: true }).click();
  await changes(page).waitFor();
  await page.waitForTimeout(200);
  const slow = await page.evaluate(() => window.longTasks);
  if (alone)
    assert.deepEqual(
      slow.filter((ms) => ms > 100),
      [],
      `${label}: no visible freeze`,
    );
  await fits(page, `${label} number fix`);
  await page.screenshot({ path: `${shots}/${label}-3-number-fix.png` });
  await changes(page).click();
  await page.getByRole('button', { name: 'Keep all changes' }).waitFor();
  await fits(page, `${label} changes popover`);
  await page.screenshot({ path: `${shots}/${label}-4-changes.png` });
  await page.getByRole('button', { name: 'Keep all changes' }).click();
  await go(page, 4001);
  await load(page);
  await fits(page, `${label} rewrite`);
  await page.screenshot({ path: `${shots}/${label}-5-rewrite.png` });
  assert.deepEqual(errors, [], `${label}: page errors`);
  await context.close();
}

async function flows() {
  const { context, page, errors } = await open('dark', 1280);
  // The pair: the base and its enhanced version have their own drafts.
  await go(page, 4002);
  await load(page);
  assert.match(await page.locator('.cm-content').first().textContent(), /15%.*handling/);
  await changes(page).click();
  await page.getByRole('button', { name: 'Keep all changes' }).click();
  await go(page, 4002, '&variant=4102');
  await load(page);
  assert.match(await page.locator('.cm-editor[data-tooltip-hash="4102"]').textContent(), /16.5%/);
  await page.screenshot({ path: `${shots}/flow-enhanced.png` });
  // Leaving waits for the decisions.
  await page.getByRole('link', { name: 'Review changes' }).first().click();
  const refusal = page.getByRole('dialog', { name: 'Decide the AI changes first' });
  await refusal.waitFor();
  await page.screenshot({ path: `${shots}/flow-leave.png` });
  await refusal.getByRole('button', { name: /Stay/ }).click();
  await changes(page).click();
  await page.getByRole('button', { name: 'Keep all changes' }).click();
  // A new association comes with the text and goes with it.
  await go(page, 4003);
  await load(page);
  await page.getByText('Associated tooltips (1)').waitFor();
  await page.screenshot({ path: `${shots}/flow-association.png` });
  await changes(page).click();
  await page.getByRole('button', { name: 'Undo all changes' }).click();
  await page.waitForTimeout(300);
  await page.getByText('Associated tooltips (0)').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Discard this draft' }).count(), 0);
  // Saved with other text since.
  await go(page, 4004);
  assert.equal(await trigger(page).count(), 0, 'a changed text offers nothing');
  await page.screenshot({ path: `${shots}/flow-changed-since.png` });
  // The worklist: Chain Reaction was rejected and Outlaw changed, so neither is counted.
  await page
    .getByRole('button', { name: /worklists/i })
    .first()
    .click();
  const row = page.getByRole('button', { name: /^Draft updates · / });
  await row.first().waitFor({ timeout: 5000 });
  console.log(`worklists: ${JSON.stringify(await row.allTextContents())}`);
  await page.screenshot({ path: `${shots}/flow-worklists.png` });
  assert.equal(
    (await row.allTextContents()).reduce((sum, text) => sum + Number(/\d+$/.exec(text)[0]), 0),
    4,
  );
  assert.deepEqual(errors, [], 'flow: page errors');
  await context.close();
}

async function editor() {
  const { context, page, errors } = await open('dark', 1280, { role: 'editor' });
  await page.screenshot({ path: `${shots}/editor-1-first-frame.png` });
  await load(page);
  assert.equal(await page.getByRole('button', { name: 'Draft with AI' }).count(), 0);
  await page.screenshot({ path: `${shots}/editor-2-loaded.png` });
  assert.deepEqual(errors, [], 'editor: page errors');
  await context.close();
  const large = await open('light', 390, { scale: 125 });
  await load(large.page);
  await fits(large.page, 'phone 125%');
  await large.page.screenshot({ path: `${shots}/light-390-s125.png` });
  await large.context.close();
}

try {
  // One page first, so the server has built every module before the pages run side by side.
  // These two also check for a visible freeze (no task over 100 ms on Load draft).
  await matrix('dark', 1280, true);
  await matrix('dark', 390, true);
  await Promise.all([
    matrix('light', 1280),
    matrix('light', 390),
    matrix('dark', 768),
    flows(),
    editor(),
  ]);
  console.log('draft updates browser: PASS');
} finally {
  await browser.close();
  await server.close();
}
