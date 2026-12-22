/* global document, window, getSelection, ClipboardEvent, DataTransfer, requestAnimationFrame */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium, devices } from 'playwright-core';
import { startHarnessServer } from './harness-server.mjs';

const port = Number(process.env.TOUCH_SELECTION_BROWSER_PORT ?? 53571);
const server = await startHarnessServer(resolve(import.meta.dirname, '..'), port);
const browser = await chromium.launch({
  executablePath:
    process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const source = [
  'Start text',
  '<arc/> icon first',
  'Word <solar/> in the middle',
  'Last icon <void/>',
  'Adjacent <stasis/><strand/> icons',
  'Tagged <bold Bravo /> and <solar Scorch /> text',
  'Words before a wrapped line with <enhanced/> more words and plenty of text after the symbol.',
  'End text',
].join('\n');

async function open(options, reveal = 'popover') {
  const page = await browser.newPage(options);
  page.on('pageerror', (error) => console.error(error));
  await page.addInitScript((symbolReveal) => {
    localStorage.setItem('clarity-settings:device:v1', JSON.stringify({ symbolReveal }));
  }, reveal);
  await page.goto(`http://127.0.0.1:${port}/test/shell.html`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.shellFixture?.editor(), null, { timeout: 90000 });
  await page.evaluate((doc) => {
    const view = window.shellFixture.editor();
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: doc },
      selection: { anchor: 0 },
    });
    view.focus();
  }, source);
  return page;
}

function checkPhone(phone) {
  return phone.evaluate(async () => {
    const view = window.shellFixture.editor();
    const content = view.contentDOM;
    const line = (index) => content.querySelectorAll('.cm-line')[index];
    const markers = (index) =>
      line(index).querySelectorAll('.cm-symbol, span[contenteditable=false]:empty');
    const symbolCount = content.querySelectorAll('.cm-symbol').length;
    const selection = getSelection();
    const tick = () =>
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const endpoints = () => [
      selection.anchorNode,
      selection.anchorOffset,
      selection.focusNode,
      selection.focusOffset,
    ];
    const copy = () => {
      const clipboardData = new DataTransfer();
      content.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true }));
      return clipboardData.getData('text/plain');
    };
    const failures = [];
    const step = async (label, anchor, focus, expected, slow = true) => {
      selection.setBaseAndExtent(...anchor, ...focus);
      const before = endpoints();
      const mapped = [view.posAtDOM(...anchor), view.posAtDOM(...focus)];
      // Real selectionchange events get processed between steps of a slow drag. For a fast move,
      // dispatch one synchronous notification and compare before the next animation frame.
      if (slow) await tick();
      else document.dispatchEvent(new Event('selectionchange'));
      const { anchor: actualAnchor, head: actualHead } = view.state.selection.main;
      if (mapped[0] !== actualAnchor || mapped[1] !== actualHead)
        failures.push(`${label}: editor range ${actualAnchor},${actualHead}, expected ${mapped}`);
      if (endpoints().some((part, i) => part !== before[i]))
        failures.push(`${label}: CodeMirror moved a native endpoint at ${mapped}`);
      if (expected !== undefined && copy() !== expected)
        failures.push(`${label}: clipboard returned ${JSON.stringify(copy())}`);
      const icons = content.querySelectorAll('.cm-symbol');
      if (icons.length !== symbolCount) failures.push(`${label}: symbols changed during selection`);
      for (const icon of icons) {
        const from = view.posAtDOM(icon);
        const to = view.posAtDOM(
          icon.parentNode,
          [...icon.parentNode.childNodes].indexOf(icon) + 1,
        );
        const selected = Math.min(...mapped) < to && Math.max(...mapped) > from;
        if (icon.classList.contains('cm-symbol-selected') !== selected)
          failures.push(`${label}: incorrect symbol highlight at ${from}`);
      }
    };
    await tick();
    for (let row = 0; row < view.state.doc.lines; row++) {
      for (let markerIndex = 0; markerIndex < markers(row).length; markerIndex++) {
        for (const [moveAnchor, fixedAtStart] of [
          [false, false],
          [true, false],
          [false, true],
          [true, true],
        ]) {
          for (const stops of [
            [-1, 0, 'inside', 1, 2],
            [2, 1, 'inside', 0, -1],
          ]) {
            for (const offset of stops) {
              const marker = markers(row)[markerIndex];
              const parent = marker.parentNode;
              const index = [...parent.childNodes].indexOf(marker);
              // The browser lands on both sides of the caret buffer as it crosses the widget.
              // A zero-width hidden tag itself has no interior point to hit.
              if (offset === 'inside' && !marker.classList.contains('cm-symbol')) continue;
              if (
                offset !== 'inside' &&
                (index + offset < 0 || index + offset > parent.childNodes.length)
              )
                continue;
              const stop = offset === 'inside' ? [marker, 0] : [parent, index + offset];
              const fixed = fixedAtStart
                ? [line(0).firstChild, 1]
                : [line(view.state.doc.lines - 1).firstChild, 2];
              await step(
                `line ${row + 1}, marker ${markerIndex + 1}, anchor ${moveAnchor}, start ${fixedAtStart}, offset ${offset}`,
                ...(moveAnchor ? [stop, fixed] : [fixed, stop]),
              );
            }
          }
        }
      }
    }

    const at = (pos) => {
      const { node, offset } = view.domAtPos(pos);
      return [node, offset];
    };
    const doc = view.state.doc.toString();
    const bold = doc.indexOf('Bravo');
    await step('partial bold', at(bold + 1), at(bold + 4), '<bold rav />');
    const tinted = doc.indexOf('Scorch');
    await step('partial element tag, reversed', at(tinted + 4), at(tinted + 1), '<solar cor />');
    await step(
      'whole element tag',
      at(tinted - '<solar '.length),
      at(tinted + 'Scorch />'.length),
      '<solar Scorch />',
    );
    const adjacent = line(4);
    const [first, second] = adjacent.querySelectorAll('.cm-symbol');
    const boundary = (icon, side) => [
      icon.parentNode,
      [...icon.parentNode.childNodes].indexOf(icon) + side,
    ];
    await step(
      'adjacent icons, fast move',
      boundary(first, 0),
      boundary(second, 1),
      '<stasis/><strand/>',
      false,
    );
    await step(
      'adjacent icons, fast move reversed',
      boundary(second, 1),
      boundary(first, 0),
      '<stasis/><strand/>',
      false,
    );
    const wrapped = view.state.doc.line(7);
    const firstRow = view.coordsAtPos(wrapped.from).top;
    let wrap = wrapped.from;
    while (wrap < wrapped.to && view.coordsAtPos(wrap, 1).top <= firstRow) wrap++;
    const wraps = wrap < wrapped.to;
    if (wraps)
      for (const pos of [wrap - 1, wrap, wrap + 1, wrap, wrap - 1])
        await step(`slow step across the wrap at ${pos}`, at(wrapped.from), at(pos));
    await step('before a newline edit', at(1), at(7), 'tart t');
    let repaired = false;
    const collapse = selection.collapse;
    const lineEnd = view.state.doc.line(1).to;
    selection.collapse = function (...args) {
      repaired = true;
      return collapse.apply(this, args);
    };
    try {
      view.dispatch({ changes: { from: lineEnd, insert: '\n' } });
    } finally {
      selection.collapse = collapse;
    }
    if (!repaired) failures.push('CodeMirror skipped its native selection repair after an edit');
    view.dispatch({ changes: { from: lineEnd, to: lineEnd + 1 } });
    await step('across wrapped line', at(wrapped.from), at(wrapped.to), wrapped.text);
    return { failures, wraps };
  });
}

try {
  for (const reveal of ['popover', 'caret']) {
    const phone = await open(devices['Pixel 7'], reveal);
    const result = await checkPhone(phone);
    assert.deepEqual(result.failures, [], reveal);
    assert.ok(result.wraps, 'phone fixture wraps the logical line');
    if (reveal === 'popover' && process.env.TOUCH_SELECTION_SCREENSHOT)
      await phone.screenshot({ path: process.env.TOUCH_SELECTION_SCREENSHOT });
    if (reveal === 'caret') {
      await phone.locator('.cm-symbol[data-symbol="arc"]').tap();
      await phone.waitForFunction(() =>
        window.shellFixture.editor().contentDOM.textContent.includes('<arc/>'),
      );
      await phone.evaluate(() => {
        const view = window.shellFixture.editor();
        const anchor = view.domAtPos(1);
        const head = view.domAtPos(view.state.doc.line(3).to);
        getSelection().setBaseAndExtent(anchor.node, anchor.offset, head.node, head.offset);
      });
      await phone.waitForFunction(() => {
        const view = window.shellFixture.editor();
        return view.state.selection.main.head === view.state.doc.line(3).to;
      });
      assert.equal(await phone.locator('.cm-symbol[data-symbol="arc"]').count(), 0);
      assert.equal(await phone.locator('.cm-symbol[data-symbol="solar"]').count(), 2);
      await phone.evaluate(() => {
        const view = window.shellFixture.editor();
        const caret = view.domAtPos(1);
        getSelection().collapse(caret.node, caret.offset);
      });
      await phone.locator('.cm-symbol[data-symbol="arc"]').waitFor();
    }
    await phone.close();
    console.log(`Touch selection and markup copy passed in ${reveal} mode.`);
  }

  const desktop = await open({ viewport: { width: 1280, height: 900 } });
  const drag = await desktop.evaluate(() => {
    const view = window.shellFixture.editor();
    const line = view.state.doc.line(3);
    return [line.from + 1, line.from + 16].map((pos) => {
      const { left, top, bottom } = view.coordsAtPos(pos);
      return { x: left, y: (top + bottom) / 2 };
    });
  });
  await desktop.mouse.move(drag[0].x, drag[0].y);
  await desktop.mouse.down();
  await desktop.mouse.move(drag[1].x, drag[1].y, { steps: 8 });
  await desktop.mouse.up();
  const picked = () =>
    desktop.evaluate(() => {
      const view = window.shellFixture.editor();
      return view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to);
    });
  assert.equal(await picked(), 'ord <solar/> in');
  await desktop.keyboard.press('Shift+ArrowRight');
  assert.equal(await picked(), 'ord <solar/> in ');
  assert.ok(await desktop.locator('.cm-selectionBackground').count());
  await desktop.close();
  console.log('Desktop mouse and keyboard selection passed.');
} finally {
  await browser.close();
  await server.close();
}
