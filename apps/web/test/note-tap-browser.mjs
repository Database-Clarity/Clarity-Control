/* global document, window */
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright-core';
import { createServer } from 'vite';
import { startHarnessServer } from './harness-server.mjs';

// A tap on a word with a hover note opens the note and leaves it open; the next tap, on the word or
// elsewhere, closes it. Real touch on a phone-sized page, in the preview and in the Reference page's
// renderer, in Chromium and WebKit; then the same words with a mouse and the keyboard.
// `node apps/web/test/note-tap-browser.mjs`; HARNESS_SERVER=dev skips the build, and
// BROWSERS=webkit chooses a browser.
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = 5299;
const long = Array.from({ length: 60 }, (_, line) => `Line ${line}`);

// The Reference page's own files, as it publishes them.
process.env.VITE_API_URL ??= 'https://api.fixture.invalid';
const loader = await createServer({
  root: web,
  configLoader: 'runner',
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  // Leaves the dependency cache that a running dev server uses alone.
  optimizeDeps: { noDiscovery: true, include: [] },
  cacheDir: resolve(tmpdir(), 'clarity-note-tap'),
});
const site = resolve(web, '../../packages/export/src/site/reference');
const { rendererSource } = await loader.ssrLoadModule(`${site}/renderer.ts`);
const { tooltipCss } = await loader.ssrLoadModule(`${site}/styles.ts`);
await loader.close();

async function reference(page) {
  await page.route('**/*', (route) =>
    new URL(route.request().url()).pathname === '/r.js'
      ? route.fulfill({ contentType: 'text/javascript', body: rendererSource })
      : route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><meta name="viewport" content="width=device-width"><style>${tooltipCss}</style><div id="tip" style="margin:320px 20px 60px"></div><p id="plain" style="margin-bottom:900px">Plain text</p>`,
        }),
  );
  await page.goto('http://reference.invalid/');
  await page.evaluate(async () => {
    const { renderDom } = await import('/r.js');
    const note = (text, body) => ({ text, note: [{ parts: [{ text: body }] }] });
    const parts = [note('First', 'First note'), { text: ' and ' }, note('Second', 'Second note')];
    document.querySelector('#tip').append(renderDom([{ parts }], { notes: 'popover' }));
  });
  return { word: '#tip .clarity-note', note: '#tip .clarity-popover', plain: '#plain' };
}

async function preview(page) {
  await page.goto(`http://127.0.0.1:${port}/test/shell.html`);
  await page.locator('header').first().waitFor();
  await page.evaluate(() => {
    window.shellFixture.role('maintainer');
    window.location.hash = '#/t/1000?lang=en';
  });
  await page.locator('.cm-content').first().waitFor();
  await page.evaluate(
    (text) => {
      const view = window.shellFixture.editor();
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
    },
    [
      'title A (\nFirst note with <link a link [https://example.com/] />\n)',
      'title B (\nSecond note\n)',
      `title C (\n${long.join('\n')}\n)`,
      '<title First [A] /> and <title Second [B] /> and <title Long [C] />',
      'Plain text',
    ].join('\n'),
  );
  const tab = page.getByRole('tab', { name: 'Preview' });
  if (await tab.count()) await tab.first().tap();
  else {
    const show = page.getByRole('button', { name: /Show preview column/ });
    if (await show.count()) await show.first().click();
  }
  const text = '[class*=_description_]:visible';
  await page.locator(text).getByText('Plain text').waitFor();
  return {
    word: `${text} [class*=_titleAnchor_]`,
    note: `${text} [role=tooltip]`,
    plain: `${text} > :last-child`,
  };
}

/** Where a word starts, clear of its edges. */
const start = (locator) =>
  locator.evaluate((element) => {
    const rect = element.getClientRects()[0];
    return [rect.left + 6, rect.top + rect.height / 2];
  });

async function check(browser, label, open) {
  const phone = await browser.newContext({
    viewport: { width: 390, height: 700 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await phone.newPage();
  const { word, note, plain } = await open(page);
  const shown = async () => {
    // Longer than every timer that closes a note.
    await page.waitForTimeout(500);
    const notes = page.locator(note).filter({ visible: true });
    return (await notes.allTextContents()).map((text) => text.split(' ')[0]).join();
  };
  const tap = async (selector, index = 0) => {
    await page.touchscreen.tap(...(await start(page.locator(selector).nth(index))));
    return shown();
  };
  assert.equal(await tap(word), 'First', `${label}: a tap opens the note and leaves it open`);
  assert.equal(await tap(word), '', `${label}: a second tap closes it`);
  assert.equal(await tap(word), 'First', `${label}: a third tap opens it again`);
  assert.equal(
    await tap(word, 1),
    'Second',
    `${label}: a tap on another word moves on to its note`,
  );
  assert.equal(await tap(plain), '', `${label}: a tap on plain text closes it`);

  // Playwright can only swipe in Chromium.
  const session =
    browser.browserType().name() === 'chromium' ? await phone.newCDPSession(page) : undefined;
  const swipe = async (x, y) => {
    const touch = (type, dy) =>
      session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: dy === undefined ? [] : [{ x, y: y - dy }],
      });
    await touch('touchStart', 0);
    for (let dy = 10; dy <= 150; dy += 10) await touch('touchMove', dy);
    await touch('touchEnd');
    return shown();
  };
  if (open === reference && session) {
    await tap(word);
    assert.equal(await swipe(300, 600), 'First', `${label}: the note follows a scrolled page`);
    assert.ok((await page.evaluate(() => window.scrollY)) > 50, `${label}: the page scrolls`);
    await tap(plain);
  }

  if (open === preview) {
    await phone.route('https://example.com/**', (route) => route.fulfill({ body: 'opened' }));
    await tap(word);
    const [opened] = await Promise.all([phone.waitForEvent('page'), tap(`${note}:popover-open a`)]);
    assert.equal(opened.url(), 'https://example.com/', `${label}: a link in the note opens`);
    await opened.close();
    await page.bringToFront();
    assert.equal(await tap(word), '', `${label}: one tap closes it after a visit to the link`);
    await tap(word, 1);
    assert.equal(
      await tap(`${note}:popover-open`),
      'Second',
      `${label}: a tap on the note does not press what it covers`,
    );
    await tap(plain);
    if (session) {
      assert.equal(await tap(word, 2), 'Line', `${label}: the long note opens`);
      const box = page.locator(`${note}:popover-open`);
      const { x, y } = await box.boundingBox();
      const swiped = await swipe(x + 30, y + 200);
      assert.equal(swiped, 'Line', `${label}: a swipe in a long note keeps it open`);
      assert.ok((await box.evaluate((element) => element.scrollTop)) > 50, `${label}: it scrolls`);
    }
  }
  await phone.close();

  const desk = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const at = await open(desk);
  const visible = desk.locator(at.note).filter({ visible: true });
  const first = desk.locator(at.word).first();
  await desk.mouse.move(...(await start(first)));
  await visible.waitFor();
  await desk.mouse.move(1270, 790);
  await visible.waitFor({ state: 'hidden' });
  await first.focus();
  await visible.waitFor();
  await desk.keyboard.press('Escape');
  await visible.waitFor({ state: 'hidden' });
  await desk.mouse.click(...(await start(first)));
  await desk.waitForTimeout(500);
  assert.equal(await visible.count(), 1, `${label}: a click keeps the note open under the mouse`);
  await desk.close();
}

const server = await startHarnessServer(web, port);
try {
  for (const name of (process.env.BROWSERS ?? 'chromium,webkit').split(',')) {
    const browser = await { chromium, webkit }[name].launch({
      headless: true,
      ...(name === 'chromium' && {
        executablePath:
          process.env.PICKER_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      }),
    });
    try {
      await check(browser, `${name} Reference`, reference);
      await check(browser, `${name} preview`, preview);
      console.log(`${name}: a tapped note stays open`);
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
