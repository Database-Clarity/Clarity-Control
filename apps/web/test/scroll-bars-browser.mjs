/* global document, window, getComputedStyle */
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startHarnessServer } from './harness-server.mjs';

// A scroll bar that appears never moves what it scrolls (owner 2026-12-28), in the real shell on
// synthetic data. Headless Chromium hides scroll bars, so the test asks for them and checks first
// that they take space. On a touch screen they float, and no empty strip may be kept for them.
// `node apps/web/test/scroll-bars-browser.mjs`; HARNESS_SERVER=dev skips the build.
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = 5297;
const server = await startHarnessServer(web, port);
const browser = await chromium.launch({
  executablePath:
    process.env.PICKER_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  ignoreDefaultArgs: ['--hide-scrollbars'],
});

async function open({ width, height, scale = 100, theme = 'dark', touch = false }) {
  const context = await browser.newContext({
    viewport: { width, height },
    colorScheme: theme,
    hasTouch: touch,
    isMobile: touch,
  });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/test/shell.html`);
  await page.locator('header').first().waitFor();
  await page.evaluate((scale) => {
    window.shellFixture.role('maintainer');
    document.documentElement.style.fontSize = `${scale}%`;
    window.dispatchEvent(new Event('clarity-ui-scale'));
    window.location.hash = '#/t/1000?lang=en';
  }, scale);
  await page.locator('.cm-content').first().waitFor();
  const show = page.getByRole('button', { name: /Show preview column/ });
  if (await show.count()) await show.first().click();
  return { context, page };
}

const barWidth = (page) =>
  page.evaluate(() => {
    const box = document.createElement('div');
    box.style.cssText = 'position: fixed; width: 100px; overflow-y: scroll';
    document.body.append(box);
    const width = box.offsetWidth - box.clientWidth;
    box.remove();
    return width;
  });

const write = async (page, text) => {
  await page.evaluate((text) => {
    const view = window.shellFixture.editor();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  }, text);
  await page.waitForTimeout(600);
};

/** The boxes that must stay: the column, its header, its first line, its rows, and the editor. */
const measure = (page) =>
  page.evaluate(() => {
    const column = document.querySelector('#shell-left');
    const box = (element) => {
      const { left, top, width } = element.getBoundingClientRect();
      return [left, top, width];
    };
    const texts = document.createTreeWalker(column, 4);
    while (!texts.nextNode()?.data.startsWith('The first line'));
    const range = document.createRange();
    range.selectNodeContents(texts.currentNode);
    const rows = [...column.querySelectorAll('div')].find(
      (element) => getComputedStyle(element).position === 'sticky',
    );
    return {
      scrolls: column.scrollHeight > column.clientHeight,
      kept: {
        column: column.clientWidth,
        header: box(column.querySelector('header')),
        firstLine: [...range.getClientRects()].map(({ left, top, width }) => [left, top, width]),
        rows: rows.clientWidth,
        editor: document.querySelector('.cm-content').getBoundingClientRect().width,
      },
    };
  });

/** Whether the open dialog's content changes its width once there is more than fits. */
const movedByBar = async (page, name) => {
  const dialog = page.getByRole('dialog', { name });
  await dialog.waitFor();
  return dialog.evaluate((dialog) => {
    const scroller = [dialog, ...dialog.querySelectorAll('*')].find(
      (element) => getComputedStyle(element).overflowY === 'auto',
    );
    // One part of it stands for the content: first short, then too tall.
    const [part, ...others] = scroller.children;
    for (const other of others) other.style.display = 'none';
    const widthAt = (height) => {
      part.style.cssText = `height: ${height}px; min-height: 0; overflow: hidden; flex: none`;
      return [scroller.scrollHeight > scroller.clientHeight, part.getBoundingClientRect().width];
    };
    const [[early, short], [scrolls, long]] = [widthAt(20), widthAt(5000)];
    if (early || !scrolls) throw new Error('The test did not make it start to scroll');
    return short !== long;
  });
};

const first =
  'The first line is long enough to wrap in the preview column, so a narrower column would break it in other places.' +
  '\nMore text.'.repeat(10); // Two digits of line numbers in both texts.
try {
  for (const theme of ['dark', 'light'])
    for (const [width, height] of [
      [1280, 800],
      [768, 900],
    ])
      for (const scale of [100, 125]) {
        const label = `${theme} ${width} at ${scale}%`;
        const { context, page } = await open({ width, height, scale, theme });
        assert.ok((await barWidth(page)) > 5, `${label}: this browser shows no real scroll bars`);
        await write(page, first);
        const before = await measure(page);
        await write(page, `${first}${'\nMore text.'.repeat(80)}`);
        const after = await measure(page);
        assert.equal(before.scrolls, false, `${label}: the short text fits`);
        assert.equal(after.scrolls, true, `${label}: the long text scrolls`);
        assert.deepEqual(after.kept, before.kept, `${label}: the scroll bar moved something`);
        // A box that hands its scrolling to a part inside it must not keep the space as well.
        await page.getByRole('button', { name: 'Changes since the last save' }).click();
        const twice = await page.evaluate(() =>
          [...document.querySelectorAll('body *')]
            .filter((element) => {
              const { overflowY, scrollbarGutter } = getComputedStyle(element);
              return overflowY === 'hidden' && scrollbarGutter === 'stable';
            })
            .map((element) => element.className),
        );
        assert.deepEqual(twice, [], `${label}: a box that never scrolls keeps space for a bar`);

        // A pop-up and a dialog: their content stays when they start to scroll.
        await page.getByRole('button', { name: 'Worklists', exact: true }).click();
        assert.equal(await movedByBar(page, 'Worklists'), false, `${label}: the pop-up moved`);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: /^Drafts/ }).click();
        await page.getByRole('button', { name: /^Discard draft / }).click();
        assert.equal(await movedByBar(page, 'Discard draft'), false, `${label}: the dialog moved`);
        await context.close();
      }

  // Touch: scroll bars float, so nothing keeps space for them.
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ]) {
    const { context, page } = await open({ width, height, touch: true });
    assert.equal(await barWidth(page), 0, `touch ${width}: scroll bars float`);
    const strips = await page.evaluate(() =>
      [...document.querySelectorAll('body *')]
        .filter((element) => getComputedStyle(element).scrollbarGutter === 'stable')
        .filter((element) => {
          const { borderLeftWidth, borderRightWidth } = getComputedStyle(element);
          const borders = parseFloat(borderLeftWidth) + parseFloat(borderRightWidth);
          return element.offsetWidth - element.clientWidth - borders > 1;
        })
        .map((element) => element.className),
    );
    assert.deepEqual(strips, [], `touch ${width}: an empty strip is kept`);
    await context.close();
  }
  console.log('scroll bars: nothing moves');
} finally {
  await browser.close();
  await server.close();
}
