/* global document, window, getComputedStyle, requestAnimationFrame, innerWidth, innerHeight */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startHarnessServer } from './harness-server.mjs';

// Links and titles shown as their text, and their fields (LINK-TITLE-FIELDS), in a real CodeMirror
// on the synthetic link-fields page: mouse, keyboard, and touch, both themes, read-only, and a
// translation. No task may exceed 100 ms. Usage: node link-fields-browser.mjs [screenshot folder].
// LINK_FIELDS_URL uses a page already served. Synthetic data only.
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.LINK_FIELDS_PORT ?? 5464);
const shots = process.argv[2] && resolve(process.argv[2]);
if (shots) mkdirSync(shots, { recursive: true });
const server = process.env.LINK_FIELDS_URL ? null : await startHarnessServer(web, port);
const url = process.env.LINK_FIELDS_URL ?? `http://127.0.0.1:${port}/test/link-fields.html`;
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});

const failures = [];
let label = '';
const check = async (name, run) => {
  try {
    await run();
    console.log(`ok   ${label}: ${name}`);
  } catch (error) {
    failures.push(`${label}: ${name}`);
    console.log(
      `FAIL ${label}: ${name}\n     ${String(error.message).split('\n').slice(0, 12).join('\n     ')}`,
    );
  }
};

async function open({
  width = 1280,
  height = 800,
  phone = false,
  theme = 'dark',
  scale = 100,
  query = '',
}) {
  const context = await browser.newContext({
    viewport: { width, height },
    ...(phone && { isMobile: true, hasTouch: true, deviceScaleFactor: 2 }),
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on(
    'console',
    (message) =>
      message.type() === 'error' &&
      !message.location().url.endsWith('/favicon.ico') &&
      errors.push(message.text()),
  );
  await page.addInitScript(() => {
    window.longTasks = [];
    window.opened = [];
    window.open = (address) => {
      window.opened.push(address);
      return null;
    };
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        window.longTasks.push([Math.round(entry.startTime), Math.round(entry.duration)]);
    }).observe({ type: 'longtask', buffered: true });
  });
  await page.goto(`${url}?theme=${theme}${query}`);
  await page.locator('.cm-ref').first().waitFor();
  if (scale !== 100)
    await page.evaluate(
      (size) => (document.documentElement.style.fontSize = size),
      `${(scale * 16) / 100}px`,
    );
  await page.evaluate(() => {
    window.cm = document.querySelector('.cm-content').cmTile.root.view;
    window.start = window.cm.state.doc.toString();
    window.longTasks.length = 0;
  });
  return { context, page, errors };
}
const text = (page) => page.evaluate(() => window.cm.state.doc.toString());
const start = (page) => page.evaluate(() => window.start);
const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
const reset = async (page, value, at) => {
  await page.evaluate(
    ([next, pos]) => {
      const view = window.cm;
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next ?? window.start },
        selection: { anchor: pos ?? 0 },
      });
      view.focus();
    },
    [value, at],
  );
  await settle(page);
};
const ref = (page, words) => page.locator('.cm-ref', { hasText: words }).first();
const dialog = (page) => page.getByRole('dialog');
const field = (page, name) =>
  dialog(page)
    .locator('input, textarea')
    .and(page.getByLabel(name, { exact: true }));
const visible = (page) => page.evaluate(() => document.querySelector('.cm-content').innerText);
const focused = (page) =>
  page.evaluate(() => {
    const element = document.activeElement;
    return element?.closest('.cm-content')
      ? 'editor'
      : (element?.labels?.[0]?.textContent ?? element?.textContent ?? element?.tagName);
  });
const shot = async (page, name) =>
  shots && page.screenshot({ path: resolve(shots, `${name}.png`) });
/** On screen, with nothing outside the window. */
const inside = async (page) => {
  const box = await dialog(page).boundingBox();
  const size = await page.evaluate(() => [innerWidth, innerHeight]);
  assert(box, 'the popover shows');
  assert(
    box.x >= 0 && box.y >= 0 && box.x + box.width <= size[0] && box.y + box.height <= size[1],
    JSON.stringify([box, size]),
  );
};
const finish = async ({ context, page, errors }) => {
  await check('no task over 100 ms, no errors', async () => {
    const long = await page.evaluate(() => window.longTasks.filter(([, time]) => time > 100));
    assert.deepEqual(long, []);
    assert.deepEqual(errors, []);
  });
  await context.close();
};

async function desktop() {
  label = 'mouse and keys';
  const run = await open({});
  const { page } = run;
  const doc = await start(page);
  await check(
    'only the text of links and titles shows; what the parser refuses stays code',
    async () => {
      const shown = await visible(page);
      assert(shown.includes('Kills refill the magazine and heal you.'), shown);
      assert(shown.includes('Read the wiki or the guide first.'), shown);
      assert(shown.includes('[https://wiki.fixture.invalid] />'), shown);
      assert(!shown.includes('[#Guide]') && !shown.includes('[Missing]'), shown);
    },
  );
  await check('a click opens the fields and writes nothing; Escape closes them', async () => {
    await ref(page, 'wiki').click();
    await dialog(page).waitFor();
    assert.equal(await focused(page), 'editor');
    assert.equal(await field(page, 'Text').inputValue(), 'wiki');
    assert.equal(await field(page, 'Address').inputValue(), 'https://wiki.fixture.invalid/page');
    await inside(page);
    await page.keyboard.press('Escape');
    await dialog(page).waitFor({ state: 'detached' });
    assert.equal(await text(page), doc);
  });
  await check(
    'Alt+Enter opens on the first field; each field writes; undo takes it back',
    async () => {
      await page.keyboard.press('Alt+Enter');
      assert.equal(await focused(page), 'Text');
      await page.keyboard.type('pages');
      assert((await text(page)).includes('<link pages [https://wiki.fixture.invalid/page] />'));
      await page.keyboard.press('Tab');
      assert.equal(await focused(page), 'Address');
      await page.keyboard.press('Control+a');
      await page.keyboard.type('https://new.fixture.invalid/[a]');
      assert(
        (await text(page)).includes('<link pages [https://new.fixture.invalid/%5Ba%5D] />'),
        await text(page),
      );
      await page.keyboard.press('Enter');
      await dialog(page).waitFor({ state: 'detached' });
      assert.equal(await focused(page), 'editor');
      await page.keyboard.type('!');
      assert((await text(page)).includes('%5D] />! or the'));
      for (let step = 0; step < 40 && (await text(page)) !== doc; step++)
        await page.keyboard.press('Control+z');
      assert.equal(await text(page), doc);
    },
  );
  await check(
    'text the markup cannot hold is refused with the reason; an emptied field restores',
    async () => {
      await reset(page);
      await ref(page, 'wiki').click();
      const input = field(page, 'Text');
      await input.fill('a [b]');
      assert(await dialog(page).getByText('cannot hold').isVisible());
      assert.equal(await text(page), doc);
      await page.keyboard.press('Enter');
      assert(
        await dialog(page).getByText('cannot hold').isVisible(),
        'Enter keeps a refused value',
      );
      await input.fill('');
      assert.equal(await text(page), doc);
      await page.keyboard.press('Tab');
      assert.equal(await input.inputValue(), 'wiki', 'an emptied field shows what the text has');
      await page.keyboard.press('Escape');
      assert.equal(await text(page), doc);
    },
  );
  await check(
    'a variable shows by its name with its address, and another is picked by name',
    async () => {
      await ref(page, 'guide').click();
      const input = field(page, 'Address');
      assert.equal(await input.inputValue(), 'Guide');
      assert(
        await dialog(page)
          .getByText('https://guide.fixture.invalid/how-it-works?part=two')
          .isVisible(),
      );
      await input.focus();
      await page.keyboard.press('ArrowDown');
      await page.getByRole('option', { name: 'ScalingSheet' }).waitFor();
      assert.equal(await page.getByRole('option').count(), 2, 'only variables with a web address');
      await shot(page, 'desktop-variables');
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      assert((await text(page)).includes('<link guide [#{ScalingSheet}] />'), await text(page));
      assert(await dialog(page).getByText('https://sheet.fixture.invalid/scaling').isVisible());
      await dialog(page).getByRole('button', { name: 'Open address' }).click();
      assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [
        'https://sheet.fixture.invalid/scaling',
      ]);
    },
  );
  await check('a title is picked from own and global titles, with its explanation', async () => {
    await reset(page);
    await ref(page, 'refill').click();
    const input = field(page, 'Title');
    assert.equal(await input.inputValue(), 'Refill');
    assert(await dialog(page).getByText('from reserves').isVisible());
    await input.click();
    assert.deepEqual(
      await page
        .getByRole('option')
        .allInnerTexts()
        .then((all) => all.map((item) => item.replace(/\s+/g, ' '))),
      ['Own This tooltip', 'Refill Global', 'Growth Global'],
    );
    await page.getByRole('option', { name: 'Growth' }).hover();
    assert(await dialog(page).getByText('Stacks up to 5 times').isVisible());
    await shot(page, 'desktop-titles');
    await page.getByRole('option', { name: 'Own' }).click();
    assert((await text(page)).includes('<title refill [Own] />'));
    await dialog(page).getByRole('button', { name: 'Go to definition' }).click();
    await dialog(page).waitFor({ state: 'detached' });
    assert.equal(
      await page.evaluate(() =>
        window.cm.state.sliceDoc(
          window.cm.state.selection.main.from,
          window.cm.state.selection.main.to,
        ),
      ),
      'Own',
    );
  });
  await check('Remove keeps the text', async () => {
    await reset(page);
    await ref(page, 'refill').click();
    await dialog(page).getByRole('button', { name: 'Remove title' }).click();
    await ref(page, 'wiki').click();
    await dialog(page).getByRole('button', { name: 'Remove link' }).click();
    const now = await text(page);
    assert(now.startsWith('Kills refill the magazine') && now.includes('Read the wiki or'), now);
    assert.equal(await focused(page), 'editor');
  });
  await check('problems show on the text and say why', async () => {
    await reset(page);
    await page.waitForTimeout(400);
    for (const [words, reason] of [
      ['lost', 'starts with https://'],
      ['gone', 'There is no title named Missing.'],
      ['unset', 'There is no variable named Nowhere.'],
    ]) {
      const line = await ref(page, words).evaluate((element) => {
        const marks = [element, element.parentElement, ...element.children];
        return marks.map((mark) => getComputedStyle(mark).textDecorationStyle);
      });
      assert(line.includes('wavy'), `${words}: ${line}`);
      await ref(page, words).click();
      assert(await dialog(page).getByText(reason).isVisible(), words);
      await page.keyboard.press('Escape');
    }
  });
  await check('an address that works says why it is marked, and opens', async () => {
    await reset(page, 'See <link sheet [https://sheet.fixture.invalid/edit?gid=1#gid=1] />.');
    await ref(page, 'sheet').click();
    assert(await dialog(page).getByText('There is no variable named gid').isVisible());
    await shot(page, 'desktop-sheet');
    await dialog(page).getByRole('button', { name: 'Open address' }).click();
    assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [
      'https://sheet.fixture.invalid/edit?gid=1#gid=1',
    ]);
    await page.keyboard.press('Escape');
    await reset(page);
  });
  await check('Ctrl+Click and F12 open the address or the definition', async () => {
    await ref(page, 'wiki').click({ modifiers: ['Control'] });
    await ref(page, 'guide').click({ modifiers: ['Control'] });
    assert.equal(await dialog(page).count(), 0);
    await ref(page, 'wiki').click();
    await page.keyboard.press('Escape');
    await page.keyboard.press('F12');
    assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [
      'https://wiki.fixture.invalid/page',
      'https://guide.fixture.invalid/how-it-works?part=two',
      'https://wiki.fixture.invalid/page',
    ]);
    await ref(page, 'refill').click({ modifiers: ['Control'] });
    assert((await page.locator('#navigated').innerText()).includes('"hash":3'));
  });
  await check('typing, deleting, copying, and pasting in the text keep the link', async () => {
    await reset(page);
    await ref(page, 'wiki').dblclick();
    await page.keyboard.press('Control+c');
    await page.keyboard.type('manual');
    assert(
      (await text(page)).includes('<link manual [https://wiki.fixture.invalid/page] />'),
      await text(page),
    );
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Control+c');
    assert.equal(
      await page.evaluate(() => navigator.clipboard.readText()),
      '<link al [https://wiki.fixture.invalid/page] />',
    );
    await page.keyboard.press('Control+v');
    assert((await text(page)).includes('<link manual [https://wiki'), await text(page));
    for (let step = 0; step < 6; step++) await page.keyboard.press('Backspace');
    assert((await text(page)).includes('Read the  or the'), await text(page));
  });
  await check('the caret steps past the hidden code in one key', async () => {
    const at = doc.indexOf('<link wiki');
    await reset(page, undefined, at);
    const heads = [];
    for (let step = 0; step < 6; step++) {
      await page.keyboard.press('ArrowRight');
      heads.push(await page.evaluate(() => window.cm.state.selection.main.head));
    }
    const end = doc.indexOf('/>', at) + 2;
    assert(
      heads.every((head) => (head > at + 5 && head <= at + 10) || head >= end),
      `${at}: ${heads}`,
    );
    assert(heads.at(-1) > end - 1, String(heads));
  });
  await check('a link and a title from the bar open on the first empty field', async () => {
    await reset(page, 'See  now', 4);
    await page.keyboard.type('<lin');
    await page.getByRole('option', { name: /link/ }).first().waitFor();
    await page.keyboard.press('Enter');
    await dialog(page).waitFor();
    assert.equal(await focused(page), 'Text');
    assert.equal(await field(page, 'Text').inputValue(), '');
    await shot(page, 'desktop-inserted');
    await page.keyboard.type('site');
    await page.keyboard.press('Tab');
    await page.keyboard.type('https://site.fixture.invalid');
    await page.keyboard.press('Enter');
    await page.keyboard.type('.');
    assert.equal(await text(page), 'See <link site [https://site.fixture.invalid] />. now');
    await reset(page, 'See this now', 4);
    await page.evaluate(() => window.cm.dispatch({ selection: { anchor: 4, head: 8 } }));
    await page.getByRole('button', { name: /title/i }).first().click();
    await dialog(page).waitFor();
    assert.equal(await focused(page), 'Title');
    await page.getByRole('option', { name: 'Refill' }).waitFor();
    await page.getByRole('option', { name: 'Refill' }).click();
    await page.keyboard.press('Enter');
    assert.equal(await text(page), 'See <title this [Refill] /> now');
  });
  await check('bold text has an Untag button in its popover', async () => {
    await reset(page);
    await page
      .locator('.cm-tint-bold')
      .first()
      .click({ modifiers: ['Alt'] });
    const untag = page.getByRole('button', { name: 'Untag' });
    await untag.waitFor();
    await shot(page, 'untag-1280');
    await untag.click();
    assert((await text(page)).includes('the magazine and heal you.'), await text(page));
    await page.keyboard.press('Control+z');
    assert.equal(await text(page), doc);
    await reset(page);
  });
  await check('the markup view shows the code and opens nothing', async () => {
    await reset(page);
    await page.keyboard.press('Control+Shift+.');
    assert((await visible(page)).includes('<link wiki [https://wiki.fixture.invalid/page] />'));
    assert.equal(await page.locator('.cm-ref').count(), 0);
    await page.keyboard.press('Control+Shift+.');
    assert.equal(await text(page), doc);
  });
  await check('find steps into a hidden address by showing its code', async () => {
    await page.keyboard.press('Control+f');
    await page.keyboard.type('wiki.fixture.invalid/page');
    await page.keyboard.press('Enter');
    await settle(page);
    assert((await visible(page)).includes('<link wiki [https://wiki.fixture.invalid/page] />'));
    await page.keyboard.press('Escape');
    await reset(page);
    assert(!(await visible(page)).includes('wiki.fixture.invalid/page'));
  });
  await finish(run);
}

/** Selects words and presses the bar's Title reference. */
const titleOn = async (page, words, press = 'click') => {
  await page.evaluate((selected) => {
    const from = window.cm.state.doc.toString().indexOf(selected);
    window.cm.focus();
    window.cm.dispatch({ selection: { anchor: from, head: from + selected.length } });
  }, words);
  await settle(page);
  await page.getByRole('button', { name: /title/i }).first()[press]();
  await dialog(page).waitFor();
};
const button = (page, name) => dialog(page).getByRole('button', { name, exact: true });
const choice = (page, name) => page.getByRole('option', { name });

async function newTitle() {
  label = 'new title';
  const run = await open({});
  const { page } = run;
  await check('by keyboard alone, from selected words to the note; one undo', async () => {
    const doc = 'Targets are jolted now.';
    await reset(page, doc);
    await titleOn(page, 'jolted');
    assert.equal(await focused(page), 'Title');
    await shot(page, 'new-1-choose');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await focused(page), 'Note');
    assert.equal(await field(page, 'Name').inputValue(), 'jolted');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await focused(page), 'Name');
    await page.keyboard.press('End');
    await page.keyboard.type(' effect');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Chains lightning.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Lasts 10 secondss');
    // The field's own undo, not the text's.
    await page.keyboard.press('Control+z');
    assert(!(await field(page, 'Note').inputValue()).endsWith('secondss'));
    await field(page, 'Note').fill('Chains lightning.\nLasts 10 seconds.');
    assert.equal(await text(page), doc.replace('jolted', '<title jolted [Name] />'));
    await inside(page);
    await shot(page, 'new-2-note');
    await page.keyboard.press('Control+Enter');
    await dialog(page).waitFor({ state: 'detached' });
    assert.equal(await focused(page), 'editor');
    const written = `${doc.replace('jolted', '<title jolted [jolted effect] />')}\n\ntitle jolted effect (\nChains lightning.\nLasts 10 seconds.\n)`;
    assert.equal(await text(page), written);
    await settle(page);
    await shot(page, 'new-3-created');
    await ref(page, 'jolted').hover();
    await page.locator('.clarity-reference-popover', { hasText: 'Chains lightning.' }).waitFor();
    await shot(page, 'new-4-hover');
    await page.mouse.move(2, 2);
    await page.keyboard.press('Control+z');
    assert.equal(await text(page), doc);
    await page.keyboard.press('Control+y');
    assert.equal(await text(page), written);
  });
  await check('by mouse; a used name is refused; the note goes on in the text', async () => {
    await reset(page, 'Refills the magazine.\n\ntitle Own (\nOnly in this tooltip.\n)');
    await titleOn(page, 'magazine');
    await choice(page, 'New title').click();
    await field(page, 'Name').fill('Own');
    assert(await dialog(page).getByText('This tooltip already has a title named Own.').isVisible());
    await button(page, 'Continue in text').click();
    assert(await dialog(page).isVisible());
    await shot(page, 'new-5-refused');
    await field(page, 'Name').fill('Magazine');
    await field(page, 'Note').fill('Holds');
    await button(page, 'Continue in text').click();
    await dialog(page).waitFor({ state: 'detached' });
    await page.keyboard.type(' bullets.');
    const now = await text(page);
    assert(now.includes('<title magazine [Magazine] />'), now);
    assert(
      now.endsWith('title Own (\nOnly in this tooltip.\n)\n\ntitle Magazine (\nHolds bullets.\n)'),
      now,
    );
    await page.getByRole('button', { name: 'Arc' }).first().click();
    assert((await text(page)).endsWith('Holds bullets.<arc/>\n)'), await text(page));
  });
  await check('a press outside keeps the note for the next time', async () => {
    await reset(page, 'Some words here.');
    await titleOn(page, 'words');
    await choice(page, 'New title').click();
    await page.keyboard.type('Half');
    await page.locator('#navigated').evaluate((element) => (element.textContent = 'x'));
    await page.locator('#navigated').click();
    await dialog(page).waitFor({ state: 'detached' });
    assert.equal(await text(page), 'Some <title words [Name] /> here.');
    // Its words are still selected: the first click only takes the selection away.
    await page.evaluate(() => window.cm.dispatch({ selection: { anchor: 0 } }));
    await ref(page, 'words').click();
    await button(page, 'New title').click();
    assert.equal(await field(page, 'Note').inputValue(), 'Half');
    await page.keyboard.press('Escape');
    await dialog(page).waitFor({ state: 'detached' });
    assert.equal(await text(page), 'Some <title words [Name] /> here.');
  });
  await check('a typed name that is no title starts the new one', async () => {
    await reset(page);
    await ref(page, 'refill').click();
    assert.equal(await button(page, 'New title').count(), 0);
    await field(page, 'Title').fill('Zap');
    assert(await dialog(page).getByText('There is no title named Zap.').isVisible());
    await shot(page, 'new-6-unknown');
    await page.keyboard.press('Enter');
    assert.equal(await field(page, 'Name').inputValue(), 'Zap');
    await page.keyboard.press('Escape');
    assert.equal(await text(page), await start(page));
  });
  await check('words with a symbol or a tag are refused as before', async () => {
    const doc = 'An <arc/> arc and <bold bold words /> end.';
    await reset(page, doc);
    for (const words of ['<arc/> arc', '<bold bold words />']) {
      await page.evaluate((selected) => {
        const from = window.cm.state.doc.toString().indexOf(selected);
        window.cm.dispatch({ selection: { anchor: from, head: from + selected.length } });
      }, words);
      await page.getByRole('button', { name: /title/i }).first().click();
      await settle(page);
      assert.equal(await dialog(page).count(), 0, words);
      assert.equal(await text(page), doc);
    }
  });
  await finish(run);
}

async function newTitleTouch() {
  label = 'new title, touch 390';
  const run = await open({ width: 390, height: 844, phone: true });
  const { page } = run;
  const usable = async (name) => {
    await settle(page);
    const area = await dialog(page).boundingBox();
    await button(page, name).scrollIntoViewIfNeeded();
    const box = await button(page, name).boundingBox();
    assert(
      box.y >= area.y && box.y + box.height <= area.y + area.height + 0.5,
      JSON.stringify([area, box]),
    );
  };
  await check('with the keyboard open, from selected words to the note', async () => {
    await reset(page, `${'Line.\n'.repeat(4)}Targets are jolted now.`);
    // The page as the on-screen keyboard leaves it.
    await page.setViewportSize({ width: 390, height: 430 });
    await titleOn(page, 'jolted', 'tap');
    assert.equal(await focused(page), 'Title');
    await settle(page);
    await inside(page);
    await shot(page, 'new-phone-1-choose');
    await choice(page, 'New title').tap();
    assert.equal(await focused(page), 'Note', 'the open keyboard stays');
    await page.keyboard.type('Chains lightning.');
    await inside(page);
    await usable('Create title');
    await shot(page, 'new-phone-2-note');
    await button(page, 'Create title').tap();
    await dialog(page).waitFor({ state: 'detached' });
    assert(
      (await text(page)).endsWith(
        '<title jolted [jolted] /> now.\n\ntitle jolted (\nChains lightning.\n)',
      ),
      await text(page),
    );
    await settle(page);
    await shot(page, 'new-phone-3-created');
  });
  await check('opened by a tap, no field takes the focus', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await reset(page);
    await page.evaluate(() => window.cm.contentDOM.blur());
    await ref(page, 'gone').tap();
    await dialog(page).waitFor();
    const typing = () =>
      page.evaluate(() => ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName));
    assert.equal(await typing(), false);
    await button(page, 'New title').tap();
    await settle(page);
    assert.equal(await typing(), false);
    assert.equal(await field(page, 'Name').inputValue(), 'Missing');
    await inside(page);
    await shot(page, 'new-phone-4-missing');
    await button(page, 'Back').tap();
    assert.equal(await typing(), false);
  });
  await finish(run);

  label = 'new title, touch 390 at 125 %';
  const large = await open({ width: 390, height: 430, phone: true, scale: 125 });
  await check('with the keyboard open, a long note leaves the buttons in sight', async () => {
    await reset(large.page, `Line one.\nLine two.\nTargets are jolted now.`);
    await titleOn(large.page, 'jolted', 'tap');
    await choice(large.page, 'New title').tap();
    await large.page.keyboard.type('A line of the note.\n'.repeat(8));
    await settle(large.page);
    await inside(large.page);
    const area = await dialog(large.page).boundingBox();
    const box = await button(large.page, 'Back').boundingBox();
    await shot(large.page, 'new-phone-5-long');
    assert(box.y + box.height <= area.y + area.height, JSON.stringify([area, box]));
  });
  await check(
    'a note near the bottom of the window takes the popover above its words',
    async () => {
      await large.page.setViewportSize({ width: 390, height: 844 });
      await reset(large.page, `${'Line.\n'.repeat(20)}Targets are jolted now.`);
      await titleOn(large.page, 'jolted', 'tap');
      await choice(large.page, 'New title').tap();
      await field(large.page, 'Name').fill('Own name (');
      await field(large.page, 'Note').fill('A line of the note.\n'.repeat(8));
      await settle(large.page);
      await inside(large.page);
      const area = await dialog(large.page).boundingBox();
      const box = await button(large.page, 'Back').boundingBox();
      assert(box.y + box.height <= area.y + area.height, JSON.stringify([area, box]));
    },
  );
  await finish(large);
}

async function variants() {
  for (const [name, query] of [
    ['read-only', '&readonly'],
    ['translation', '&translate'],
  ]) {
    label = name;
    const run = await open({ query });
    const { page } = run;
    await check('the fields open, and a read-only text offers no edit', async () => {
      await ref(page, 'wiki').click();
      await dialog(page).waitFor();
      const locked = name === 'read-only';
      assert.equal(await field(page, 'Text').getAttribute('readonly'), locked ? '' : null);
      assert.equal(
        await dialog(page).getByRole('button', { name: 'Remove link' }).count(),
        locked ? 0 : 1,
      );
      if (locked) {
        await page.keyboard.press('Escape');
        await ref(page, 'gone').click();
        await dialog(page).getByText('There is no title named Missing.').waitFor();
        assert.equal(await dialog(page).getByText('New title').count(), 0);
      }
      await shot(page, name);
      await page.keyboard.press('Escape');
      assert.equal(await text(page), await start(page));
    });
    await finish(run);
  }
}

async function touch() {
  label = 'touch 390';
  const run = await open({ width: 390, height: 844, phone: true });
  const { page } = run;
  await check('a tap opens the fields and focuses none', async () => {
    await ref(page, 'guide').tap();
    await dialog(page).waitFor();
    await settle(page);
    assert(
      ['editor', 'BODY'].includes((await focused(page)) ?? '') ||
        (await focused(page)) === 'editor',
      await focused(page),
    );
    assert.equal(
      await dialog(page).evaluate((element) => element.contains(document.activeElement)),
      false,
    );
    await inside(page);
    assert.equal(await page.locator('.clarity-reference-popover').count(), 0);
    assert.equal(await text(page), await start(page));
  });
  await check('fields edit by touch, and a tap elsewhere closes them', async () => {
    await field(page, 'Text').fill('manual');
    assert((await text(page)).includes('<link manual [#Guide] />'));
    await dialog(page).getByRole('button', { name: 'Variables with an address' }).tap();
    await page.getByRole('option', { name: 'ScalingSheet' }).tap();
    assert((await text(page)).includes('[#{ScalingSheet}] />'));
    await page
      .locator('.cm-line')
      .first()
      .tap({ position: { x: 5, y: 8 } });
    await dialog(page).waitFor({ state: 'detached' });
  });
  await check('a tap on tagged text offers Untag, and a tap elsewhere closes it', async () => {
    await reset(page);
    const doc = await start(page);
    const untag = page.getByRole('button', { name: 'Untag' });
    await page.locator('.cm-tint-bold').first().tap();
    await untag.waitFor();
    assert.equal(await text(page), doc);
    await page
      .locator('.cm-line')
      .nth(1)
      .tap({ position: { x: 5, y: 8 } });
    await untag.waitFor({ state: 'detached' });
    await page.locator('.cm-tint-bold').first().tap();
    await untag.waitFor();
    await shot(page, 'untag-390');
    await untag.tap();
    assert((await text(page)).includes('the magazine and heal you.'), await text(page));
    await untag.waitFor({ state: 'detached' });
    await page.keyboard.press('Control+z');
    assert.equal(await text(page), doc);
  });
  await check('with the keyboard open, a long list scrolls under its field', async () => {
    const lines = Array.from({ length: 24 }, (_, at) => `title Entry${at} (\nShort words.\n)`);
    await reset(page, `${'Line.\n'.repeat(5)}See <title it [Entry20] /> now.\n${lines.join('\n')}`);
    await ref(page, 'it').tap();
    await page.setViewportSize({ width: 390, height: 430 });
    const input = field(page, 'Title');
    const both = async (step) => {
      await settle(page);
      const area = await dialog(page).boundingBox();
      for (const item of [input, page.getByRole('option', { selected: true })]) {
        const box = await item.boundingBox();
        assert(
          box.y >= area.y && box.y + box.height <= area.y + area.height,
          `${step}: ${JSON.stringify([area, box])}`,
        );
      }
    };
    await input.tap();
    await both('opened');
    await shot(page, 'touch-list');
    await input.fill('Entry1');
    await both('typed');
    for (let step = 0; step < 6; step++) await page.keyboard.press('ArrowDown');
    await both('by key');
  });
  await finish(run);
}

async function screens() {
  for (const theme of process.env.LINK_FIELDS_THEME?.split(',') ?? ['dark', 'light'])
    for (const width of [390, 768, 1280])
      for (const scale of [100, 125]) {
        label = `${theme} ${width} at ${scale} %`;
        const phone = width === 390;
        const run = await open({ width, height: phone ? 844 : 800, phone, theme, scale });
        const { page } = run;
        await page.waitForTimeout(300);
        await check('both popovers fit, with no sideways scroll', async () => {
          for (const words of ['refill', 'guide', 'lost']) {
            await (phone ? ref(page, words).tap() : ref(page, words).click());
            await dialog(page).waitFor();
            await settle(page);
            await inside(page);
            await shot(page, `${theme}-${width}-${scale}-${words}`);
            await page.keyboard.press('Escape');
            // Off the text, so its hover card goes too, or never comes.
            if (phone) await page.touchscreen.tap(2, 2);
            else await page.mouse.move(2, 2);
            await dialog(page).waitFor({ state: 'detached' });
            await page.locator('.cm-tooltip-hover').waitFor({ state: 'detached' });
          }
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        });
        await check('the new title fits, with its reasons', async () => {
          await (phone ? ref(page, 'gone').tap() : ref(page, 'gone').click());
          await button(page, 'New title')[phone ? 'tap' : 'click']();
          await field(page, 'Name').fill('Own');
          await field(page, 'Note').fill('One line of the note that is long enough to wrap.\n)');
          await settle(page);
          await inside(page);
          const cut = await dialog(page).evaluate((element) =>
            [...element.querySelectorAll('button')].some(
              (item) => item.scrollWidth > item.clientWidth + 1,
            ),
          );
          assert.equal(cut, false);
          assert(await dialog(page).evaluate((el) => el.scrollWidth <= el.clientWidth));
          await shot(page, `${theme}-${width}-${scale}-new`);
          await page.keyboard.press('Escape');
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        });
        await finish(run);
      }
}

try {
  const only = process.env.LINK_FIELDS_ONLY?.split(',');
  for (const part of [desktop, newTitle, variants, touch, newTitleTouch, screens])
    if (!only || only.includes(part.name)) await part();
} finally {
  await browser.close();
  await server?.close();
}
assert.deepEqual(failures, []);
console.log('link fields: all checks passed');
