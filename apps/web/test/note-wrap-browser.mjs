/* global document, window, getComputedStyle, NodeFilter */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';
import { createServer } from 'vite';
import { startHarnessServer } from './harness-server.mjs';

// Text with a hover note wraps like the words around it (owner 2026-12-28), in the preview and in
// the Reference page's renderer, in Chromium, Firefox, and WebKit. At every width the words of a
// sentence with a note break exactly where the same plain words do, a symbol stays with the note's
// first word, and the note still opens at the pointer on either line, or at the first line.
// `node apps/web/test/note-wrap-browser.mjs [directory for pictures]`; HARNESS_SERVER=dev skips the
// build, and BROWSERS=chromium,webkit chooses browsers.
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pictures = process.argv[2];
if (pictures) await mkdir(pictures, { recursive: true });
const port = 5298;

const words = 'prevents PvE Combatants from directly targeting you';
const symbolWords = 'Volatile Rounds to all of your equipped weapons';
const body = 'They instead shoot at your last visible location or stop firing.';
// Without spaces, the text that touches the note and its symbol is the whole sentence. It has to fit.
const japanese = [
  '敵を倒すと',
  'ボイドの過充電',
  'が発動し、武器のダメージが10秒間25%増加します。この効果は最大3回まで重複します。',
];
const markup = [
  'title Hidden (',
  body,
  ')',
  'title Rounds (',
  'Your <void/>Void weapons cause <pve more damage />.',
  ')',
  `Cloaks you and <title ${words} [Hidden] /> for 5 seconds.`,
  `Cloaks you and ${words} for 5 seconds.`,
  `Grants you and your allies <void/>🡅<title ${symbolWords} [Rounds] /> for 5 seconds.`,
  `${japanese[0]}<void/><title ${japanese[1]} [Rounds] />${japanese[2]}`,
].join('\n');
const lines = [
  {
    parts: [
      { text: 'Cloaks you and ' },
      { text: words, note: [{ parts: [{ text: body }] }] },
      { text: ' for 5 seconds.' },
    ],
  },
  { parts: [{ text: `Cloaks you and ${words} for 5 seconds.` }] },
  {
    parts: [
      { text: 'Grants you and your allies ' },
      { symbol: 'void' },
      { symbol: 'enhancedArrow' },
      {
        text: symbolWords,
        note: [
          {
            parts: [
              { text: 'Your ' },
              { symbol: 'void' },
              { text: 'Void', element: 'void' },
              { text: ' weapons cause ' },
              { text: 'more damage', style: 'pve' },
              { text: '.' },
            ],
          },
        ],
      },
      { text: ' for 5 seconds.' },
    ],
  },
  {
    parts: [
      { text: japanese[0] },
      { symbol: 'void' },
      { text: japanese[1], note: [{ parts: [{ text: body }] }] },
      { text: japanese[2] },
    ],
  },
];

// The Reference page's own files, as it publishes them.
process.env.VITE_API_URL ??= 'https://api.fixture.invalid';
const loader = await createServer({
  root: web,
  configLoader: 'runner',
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  // Leaves the dependency cache that a running dev server uses alone.
  optimizeDeps: { noDiscovery: true, include: [] },
  cacheDir: resolve(tmpdir(), 'clarity-note-wrap'),
});
const site = resolve(web, '../../packages/export/src/site/reference');
const { rendererSource } = await loader.ssrLoadModule(`${site}/renderer.ts`);
const { behaviorSource } = await loader.ssrLoadModule(`${site}/behaviors.ts`);
const { referenceSite } = await loader.ssrLoadModule(`${site}/site.ts`);
const files = referenceSite(() => undefined);
const css = ['reference/clarity-tooltip.css', 'reference/reference.css']
  .map((path) => files.get(path))
  .filter(Boolean)
  .map((bytes) => Buffer.from(bytes).toString('utf8'))
  .join('\n');
await loader.close();

/** For each width, where every word of the three sentences lies, as line numbers. */
const wrap = (page, selector) =>
  page.evaluate((selector) => {
    const box = document.querySelector(selector);
    const rows = [...box.children].filter((row) => /Cloaks|Grants/.test(row.textContent));
    const before = box.style.cssText;
    const wordsOf = (row) => {
      const found = [];
      const texts = document.createTreeWalker(row, NodeFilter.SHOW_TEXT, (node) =>
        node.parentElement.closest('[role=tooltip]')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
      );
      while (texts.nextNode())
        for (const match of texts.currentNode.data.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(texts.currentNode, match.index);
          range.setEnd(texts.currentNode, match.index + match[0].length);
          found.push({ word: match[0], bottom: range.getClientRects()[0].bottom });
        }
      const bottoms = [];
      for (const { bottom } of found)
        if (!bottoms.some((other) => Math.abs(other - bottom) < 5)) bottoms.push(bottom);
      return found.map(({ word, bottom }) => [
        word,
        bottoms.findIndex((other) => Math.abs(other - bottom) < 5),
      ]);
    };
    const result = [];
    for (let width = 130; width <= 420; width += 5) {
      box.style.cssText = `${before}; width: ${width}px; max-width: none; flex: none;`;
      const [note, plain, symbol] = rows.map(wordsOf);
      const icon = [...rows[2].querySelectorAll('[class*=void]')]
        .find((element) => !element.closest('[role=tooltip]') && !element.textContent)
        .getBoundingClientRect();
      const first = document.createRange();
      const anchor = rows[2].querySelector('[tabindex]').firstChild;
      const text = anchor.nodeType === 3 ? anchor : anchor.firstChild;
      first.setStart(text, 0);
      first.setEnd(text, 8);
      const start = first.getClientRects()[0];
      result.push({
        width,
        note,
        plain,
        symbol,
        // Two symbols stand before the note: the arrow has its place between this one and the words.
        gap: start.left - icon.right,
        sameLine: icon.top < start.bottom && start.top < icon.bottom,
        overflow: box.scrollWidth > box.clientWidth + 1,
      });
    }
    box.style.cssText = before;
    return result;
  }, selector);

/** Checks one renderer: `anchor` is a note's words, `note` the open box. */
async function check(page, label, { box, anchor, note, picture, copies, search }) {
  for (const at of await wrap(page, box)) {
    const where = `${label} at ${at.width}px`;
    assert.deepEqual(at.note, at.plain, `${where}: the note's words wrap like plain words`);
    assert.ok(at.sameLine && Math.abs(at.gap) < 24, `${where}: the symbol left its first word`);
    assert.ok(!at.overflow, `${where}: the text is wider than its box`);
    // One word more on a line would not fit, so the note never moves down as one block.
    const lineOf = (word) => at.symbol.find(([other]) => other === word)[1];
    if (at.width <= 300)
      assert.ok(lineOf('weapons') > lineOf('Volatile'), `${where}: the note with a symbol wraps`);
  }

  // The word joiner that keeps symbols beside a note is for display only.
  const joiners = await page.evaluate(
    ([box, search]) => {
      const element = document.querySelector(box);
      const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let count = 0;
      let readOut = 0;
      while (texts.nextNode())
        if (texts.currentNode.data.includes('\u2060')) {
          count++;
          if (!texts.currentNode.parentElement.closest('[aria-hidden=true]')) readOut++;
        }
      window.getSelection().selectAllChildren(element);
      const copied = window.getSelection().toString();
      window.getSelection().removeAllRanges();
      return { count, readOut, copied, found: window.find(search) };
    },
    [box, search],
  );
  await page.evaluate(() => window.getSelection().removeAllRanges());
  assert.ok(joiners.count > 0, `${label}: the test found no joiner`);
  assert.equal(joiners.readOut, 0, `${label}: a screen reader gets the joiner`);
  assert.ok(joiners.found, `${label}: the page search does not find "${search}"`);
  assert.ok(!joiners.copied.includes('\u2060'), `${label}: the joiner is copied`);
  assert.ok(
    joiners.copied.split(/\r?\n/).includes(copies),
    `${label}: the sentence is not copied as one line: ${JSON.stringify(joiners.copied)}`,
  );

  await page.evaluate((box) => {
    document.querySelector(box).style.cssText += '; width: 330px; flex: none;';
  }, box);
  const term = page.locator(anchor).first();
  const rects = await term.evaluate((element) =>
    [...element.getClientRects()].map(({ left, top, right, bottom }) => ({
      left,
      top,
      right,
      bottom,
    })),
  );
  assert.equal(rects.length, 2, `${label}: the sentence breaks inside the note at 330px`);
  assert.match(
    await term.evaluate((element) => getComputedStyle(element.closest('span')).display),
    /^inline$/,
  );
  const open = page.locator(note).filter({ visible: true });
  for (const [n, rect] of rects.entries()) {
    const point = { x: rect.left + 20, y: (rect.top + rect.bottom) / 2 };
    await page.mouse.move(point.x, point.y);
    await open.waitFor();
    const shown = await open.boundingBox();
    assert.ok(
      Math.abs(shown.x - point.x) < 6 && shown.y > point.y && shown.y - point.y < 30,
      `${label}: opens at the pointer on line ${n + 1}: ${JSON.stringify({ point, shown })}`,
    );
    if (pictures) await page.screenshot({ path: `${pictures}/${picture}-line-${n + 1}.png` });
    await page.mouse.move(900, 700);
    await open.waitFor({ state: 'hidden' });
  }
  await page.keyboard.press('Tab');
  await term.focus();
  await open.waitFor();
  const shown = await open.boundingBox();
  assert.ok(
    shown.y >= rects[0].bottom && shown.y - rects[0].bottom < 30,
    `${label}: the keyboard opens it at the first line: ${JSON.stringify({ rects, shown })}`,
  );
  if (pictures) await page.screenshot({ path: `${pictures}/${picture}-keyboard.png` });
  await page.keyboard.press('Escape');
  await open.waitFor({ state: 'hidden' });
}

/** The renderer's own page: one tooltip per way to show notes. */
const referencePage = `<!doctype html><html lang="en" data-theme="dark"><head><style>${css}</style></head>
<body><div class="tip" id="popover"></div><div class="tip" id="expand"></div>
<div class="tip" id="trigger"></div><div class="tip" id="numbered"></div><div class="tip" id="inline"></div></body></html>`;

async function reference(browser, name) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: referencePage });
    const source = { '/r.js': rendererSource, '/b.js': behaviorSource }[path];
    return source
      ? route.fulfill({ contentType: 'text/javascript', body: source })
      : route.fulfill({ status: 404 });
  });
  await page.goto('http://reference.invalid/');
  await page.evaluate(async (lines) => {
    const { renderDom, renderDetails } = await import('/r.js');
    const { anchoredDetails } = await import('/b.js');
    for (const tip of document.querySelectorAll('.tip')) {
      tip.style.width = '352px';
      tip.append(renderDom(lines, { notes: tip.id }));
    }
    const trigger = document.querySelector('#trigger');
    anchoredDetails(trigger, renderDetails(lines, { interactive: false }));
  }, lines);
  for (const mode of ['expand', 'trigger'])
    for (const at of await wrap(page, `#${mode} .clarity-tooltip`))
      assert.deepEqual(at.note, at.plain, `${name} Reference ${mode} at ${at.width}px`);
  for (const mode of ['numbered', 'inline']) {
    const wide = await page.evaluate((mode) => {
      const tip = document.querySelector(`#${mode}`);
      tip.style.width = '180px';
      const over = tip.scrollWidth > tip.clientWidth + 1;
      tip.style.width = '352px';
      return over;
    }, mode);
    assert.equal(wide, false, `${name} Reference ${mode}: the text stays in its box`);
  }
  await check(page, `${name} Reference`, {
    box: '#popover .clarity-tooltip',
    anchor: '#popover .clarity-note',
    note: '#popover .clarity-popover',
    picture: `${name}-reference`,
    copies: `Grants you and your allies ${symbolWords} for 5 seconds.`,
    // Chrome ends a match at the icons here, which hold artwork, and at a note's hidden body.
    search: symbolWords,
  });

  // The words act as a button for the keyboard and a screen reader.
  const term = page.locator('#expand').getByRole('button', { name: words });
  assert.equal(await term.getAttribute('aria-expanded'), 'false');
  await term.focus();
  for (const [key, expanded] of [
    ['Enter', 'true'],
    ['Space', 'false'],
  ]) {
    await page.keyboard.press(key);
    assert.equal(await term.getAttribute('aria-expanded'), expanded, `${name}: ${key}`);
  }
  const trigger = page.locator('#trigger').getByRole('button', { name: words });
  const panel = page.locator('#trigger .reference-detail');
  for (const key of ['Enter', 'Space']) {
    await trigger.focus();
    await page.keyboard.press(key);
    await panel.waitFor();
    // The close button takes the focus, and the same key press must not close the panel again.
    await page.waitForTimeout(100);
    assert.equal(await panel.isVisible(), true, `${name}: ${key} opens the panel`);
    await page.keyboard.press(key);
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await trigger.evaluate((node) => node === document.activeElement), true);
  }
  await page.close();
}

async function preview(browser, name) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`http://127.0.0.1:${port}/test/shell.html`);
  await page.locator('header').first().waitFor();
  await page.evaluate(() => {
    window.shellFixture.role('maintainer');
    window.location.hash = '#/t/1000?lang=en';
  });
  await page.locator('.cm-content').first().waitFor();
  const show = page.getByRole('button', { name: /Show preview column/ });
  if (await show.count()) await show.first().click();
  await page.evaluate((text) => {
    const view = window.shellFixture.editor();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
  }, markup);
  await page.locator('#shell-left').getByText(words).first().waitFor();
  const text = '#shell-left [class*=description]';
  await check(page, `${name} preview`, {
    box: text,
    anchor: `${text} [class*=titleAnchor]`,
    note: `${text} [role=tooltip]`,
    picture: `${name}-preview`,
    copies: `Grants you and your allies 🡅${symbolWords} for 5 seconds.`,
    search: `allies 🡅${symbolWords}`,
  });
  await page.close();
}

const server = await startHarnessServer(web, port);
try {
  for (const name of (process.env.BROWSERS ?? 'chromium,firefox,webkit').split(',')) {
    const browser = await { chromium, firefox, webkit }[name].launch({
      headless: true,
      ...(name === 'chromium' && {
        executablePath:
          process.env.PICKER_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
      }),
    });
    try {
      await reference(browser, name);
      await preview(browser, name);
      console.log(`${name}: notes wrap like plain text`);
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
