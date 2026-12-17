/* global document, indexedDB, window */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
const executablePath = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext();
const page = await context.newPage();
const evidence = await mkdtemp(join(tmpdir(), 'migrate-qa-'));
console.log('QA evidence:', evidence);
async function capture(page, state) {
  for (const width of [390, 768, 1280])
    for (const theme of ['light', 'dark'])
      for (const scale of width === 390 ? [100, 120, 150] : [100, 150]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(
          ({ theme, scale }) => {
            document.documentElement.dataset.theme = theme;
            document.documentElement.style.fontSize = `${(16 * scale) / 100}px`;
          },
          { theme, scale },
        );
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth,
        );
        assert.equal(overflow, false, `${state} ${width} ${theme} ${scale}: horizontal overflow`);
        const outOfBounds = await page.evaluate(() =>
          [...document.querySelectorAll('section button, section a, section label')]
            .filter((control) => {
              const row = control.parentElement;
              if (!row || window.getComputedStyle(row).display !== 'flex') return false;
              const bounds = control.getBoundingClientRect(),
                parent = row.getBoundingClientRect();
              return (
                bounds.left < parent.left - 1 ||
                bounds.right > parent.right + 1 ||
                bounds.top < parent.top - 1 ||
                bounds.bottom > parent.bottom + 1
              );
            })
            .map((control) => control.textContent),
        );
        assert.deepEqual(
          outOfBounds,
          [],
          `${state} ${width} ${theme} ${scale}: controls outside their row`,
        );
        await page.screenshot({
          path: join(evidence, `${state}-${width}-${theme}-${scale}.png`),
          fullPage: true,
        });
      }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '16px';
  });
}
const old = 'http://127.0.0.1:43171';
// Compendium review progress, under the API address each site was built with.
const progressKey = (api) =>
  `clarity-compendium-review:v1:${encodeURIComponent(
    `https://raw.githubusercontent.com/Database-Clarity/Live-Clarity-Database/editor-data-bundle/bundle.json|https://raw.githubusercontent.com/Database-Clarity/Compendium-data/main/compendium.json|${api}`,
  )}:user-1`;
const globalDraft = JSON.stringify({ body: 'unsaved', revision: 'r' });
const progress = JSON.stringify({
  version: 1,
  query: '',
  category: '',
  filter: 'open',
  decisions: { 11: { kind: 'no-equivalent', fingerprint: 'source' } },
});
async function seed(page, broken = true) {
  await page.evaluate(
    (broken) =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open('clarity-editor-v2', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('drafts');
        request.onsuccess = () => {
          const db = request.result,
            tx = db.transaction('drafts', 'readwrite'),
            store = tx.objectStore('drafts');
          store.clear();
          const tip = {
            hash: 1,
            text: {
              en: { text: 'readable', updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'alice' },
            },
            associated: [],
          };
          const draft = { base: tip, next: tip };
          // With `broken`, one readable and one unreadable draft share a bucket.
          store.put({ 1: draft, ...(broken ? { 2: { broken: true } } : {}) }, 'tooltips');
          if (broken) {
            store.put({ broken: true }, 'tooltips:user:7');
            store.put({ 'batch:01KCM3N4P5Q6R7S8T9V0W1X2Y3:1': draft }, 'batch-drafts:user:1');
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    broken,
  );
}
async function move() {
  const opened = page.waitForEvent('popup');
  await page.getByRole('button', { name: /Move my drafts|Try again/ }).click();
  const popup = await opened;
  await popup.getByRole('button', { name: 'Merge into this browser' }).waitFor();
  return popup;
}
try {
  await page.goto(old + '/seed');
  await seed(page);
  await page.evaluate(
    ([key, value]) => window.localStorage.setItem(key, value),
    [progressKey('https://old-api.fixture.invalid'), progress],
  );
  await page.evaluate(
    (value) => window.localStorage.setItem('clarity:global-draft:1:g-1:en', value),
    globalDraft,
  );
  await page.goto(old);
  await page.getByText('Tooltip draft broken, account 7', { exact: true }).waitFor();
  await page.getByText('Tooltip draft 2, signed out', { exact: true }).waitFor();
  await capture(page, 'partial');
  let popup = await move();
  await popup.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Move cancelled.' }).waitFor();
  await capture(popup, 'cancelled');
  await popup.close();
  await page.waitForTimeout(1200);
  assert.equal(
    await page.getByRole('status').innerText(),
    'Move cancelled. Nothing was changed; your drafts are still here.',
  );
  await capture(page, 'cancelled-old');
  popup = await move();
  await popup.evaluate(
    () =>
      new Promise((resolve) => {
        const r = indexedDB.open('clarity-editor-v2', 1);
        r.onsuccess = () => {
          const db = r.result;
          const t = db.transaction('drafts', 'readwrite');
          t.objectStore('drafts').put({ broken: true }, 'tooltips');
          t.oncomplete = () => {
            db.close();
            resolve();
          };
        };
      }),
  );
  await popup.getByRole('button', { name: 'Merge into this browser' }).click();
  await popup.getByRole('alert').filter({ hasText: 'could not be merged' }).waitFor();
  await capture(popup, 'refused');
  await capture(page, 'refused-old');
  const refusal = await page.getByRole('alert').innerText();
  await seed(popup, false);
  await popup.close();
  await page.waitForTimeout(1200);
  assert.equal(await page.getByRole('alert').innerText(), refusal);
  popup = await move();
  await popup.close();
  await page.getByRole('alert').filter({ hasText: 'closed before the merge finished' }).waitFor();
  popup = await move();
  await popup.getByRole('button', { name: 'Merge into this browser' }).click();
  await page.getByRole('button', { name: 'Remove local copies…' }).waitFor();
  assert.equal(
    await popup.evaluate(
      (key) => window.localStorage.getItem(key),
      progressKey('https://api.fixture.invalid'),
    ),
    progress,
  );
  assert.equal(
    await popup.evaluate(() => window.localStorage.getItem('clarity:global-draft:1:g-1:en')),
    globalDraft,
  );
  await capture(page, 'moved');
  await page.getByRole('button', { name: 'Remove local copies…' }).click();
  await capture(page, 'confirm');
  await page.getByRole('button', { name: 'Keep them', exact: true }).click();
  await page.getByRole('button', { name: 'Remove local copies…' }).click();
  await page.getByRole('button', { name: 'Yes, remove moved drafts', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Removed 2 moved drafts' }).waitFor();
  await capture(page, 'removed');
  const remaining = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const r = indexedDB.open('clarity-editor-v2', 1);
        r.onsuccess = () => {
          const db = r.result;
          const t = db.transaction('drafts');
          const q = t.objectStore('drafts').getAll();
          q.onsuccess = () => {
            db.close();
            resolve(q.result);
          };
        };
      }),
  );
  // In key order: the emptied batch bucket, then the two unreadable drafts as they were.
  assert.deepEqual(remaining, [{}, { 2: { broken: true } }, { broken: true }]);
  // Only review progress left: the move is still offered, then nothing readable is left.
  await page.evaluate(() => window.localStorage.removeItem('clarity:global-draft:1:g-1:en'));
  await page.goto(old + '/seed');
  await page.goto(old);
  await page.getByRole('button', { name: 'Move my saved items' }).waitFor();
  await capture(page, 'progress-only');
  await page.evaluate(() => window.localStorage.clear());
  await page.goto(old + '/seed');
  await page.goto(old);
  await page.getByRole('status').filter({ hasText: 'There are no readable drafts' }).waitFor();
  assert.equal(await page.getByRole('button').count(), 0);
  await capture(page, 'all-unreadable');
  await popup.close();
  console.log(
    'PASS cross-origin open, handshake, cancel/close, premature close, merge, two-step clear, and unreadable preservation',
  );
} finally {
  await browser.close();
}
