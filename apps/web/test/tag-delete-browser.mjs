/* global document, window, InputEvent, TextUpdateEvent, requestAnimationFrame */
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startHarnessServer } from './harness-server.mjs';

// Deleting around hidden tag markup (TAG-DELETE) in a real CodeMirror on a production build of
// the synthetic reference-hover page. Phone pass: an Android Chrome user agent, so CodeMirror
// hands the keyboard its raw text through EditContext exactly as on a phone; a keyboard app's
// swipe from Backspace is replayed as EditContext selection steps over the raw words, then the
// deletion; Backspace arrives as a beforeinput deleteContentBackward. Desktop pass: real keys.
// Both passes then run the paste and drag rows with the real clipboard, Ctrl+V, and native mouse
// drags (trusted events), each undone in one step with its selection back.
// Long tasks over the whole run are reported (no task may exceed 100 ms). Usage: node
// tag-delete-browser.mjs. Synthetic data only.
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.TAG_DELETE_PORT ?? 5463);
const url = `http://127.0.0.1:${port}/test/reference-hover.html`;
const server = await startHarnessServer(web, port);
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const version = browser.version();

const doc = 'x <solar Scorch /> and <yellow ab /> y';
const solar = { from: 2, openTo: 9, closeFrom: 15, to: 18 };

async function open(phone) {
  const context = await browser.newContext(
    phone
      ? {
          viewport: { width: 390, height: 844 },
          isMobile: true,
          hasTouch: true,
          userAgent: `Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Mobile Safari/537.36`,
        }
      : { viewport: { width: 1280, height: 800 } },
  );
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.addInitScript(() => {
    window.longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.longTasks.push(Math.round(entry.duration));
    }).observe({ type: 'longtask', buffered: true });
  });
  await page.goto(url);
  await page.locator('.cm-content').waitFor();
  await page.evaluate(() => {
    window.cm = document.querySelector('.cm-content').cmTile.root.view;
  });
  return { context, page, errors };
}

/** Replaces the text (programmatic, unfiltered) and puts the caret at `at`. */
const reset = (page, at, value = doc) =>
  page.evaluate(
    ([text, pos]) => {
      const view = window.cm;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      view.dispatch({ selection: { anchor: pos ?? text.length } });
      view.focus();
    },
    [value, at],
  );
const text = (page) => page.evaluate(() => window.cm.state.doc.toString());
const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

/**
 * The keyboard app's swipe: one raw word to the left per step, stopping after `steps`; returns the
 * start of its selection after each step. As Gboard does (seen on Android 16, TOUCH-SELECT-0101),
 * it ends the swipe as soon as the editor tells it of another selection than the one it set.
 */
const swipe = (page, steps, right = false) =>
  page.evaluate(
    ([count, right]) => {
      const view = window.cm;
      const context = view.contentDOM.editContext;
      const heads = [];
      const anchor = context.selectionEnd;
      for (let i = 0; i < count; i++) {
        const start = context.selectionStart;
        const before = context.text.slice(0, start);
        const word = right ? /^\s*\S+/.exec(context.text.slice(start)) : /\S+\s*$/.exec(before);
        const head = right ? start + (word ? word[0].length : 0) : word ? word.index : 0;
        context.dispatchEvent(
          new TextUpdateEvent('textupdate', {
            updateRangeStart: head,
            updateRangeEnd: head,
            text: '',
            selectionStart: head,
            selectionEnd: anchor,
          }),
        );
        if (context.selectionStart !== head || context.selectionEnd !== anchor) break;
        heads.push(view.state.selection.main.from);
      }
      return heads;
    },
    [steps, right],
  );
/** The keyboard app deletes what it selected. */
const deleteSelection = (page) =>
  page.evaluate(() => {
    const context = window.cm.contentDOM.editContext;
    const { selectionStart, selectionEnd } = context;
    context.dispatchEvent(
      new TextUpdateEvent('textupdate', {
        updateRangeStart: selectionStart,
        updateRangeEnd: selectionEnd,
        text: '',
        selectionStart,
        selectionEnd: selectionStart,
      }),
    );
  });

/** A real mouse drag of the selection `from…to`, dropped just after `target`'s left edge. */
const drag = async (page, from, to, target) => {
  await page.evaluate(
    ([a, b]) => window.cm.dispatch({ selection: { anchor: a, head: b } }),
    [from, to],
  );
  const [grab, drop] = await page.evaluate(
    ([middle, end]) => {
      const box = window.cm.coordsAtPos(middle);
      const target = window.cm.coordsAtPos(end);
      const y = (box.top + box.bottom) / 2;
      return [
        { x: box.left, y },
        { x: target.left + 1, y: (target.top + target.bottom) / 2 },
      ];
    },
    [Math.floor((from + to) / 2), target],
  );
  await page.mouse.move(grab.x, grab.y);
  await page.mouse.down();
  // A few pixels first, as a hand does: the browser starts its drag before the editor takes
  // a longer move as a new selection.
  for (const step of [2, 4, 6]) await page.mouse.move(grab.x + step, grab.y);
  for (let i = 1; i <= 10; i++)
    await page.mouse.move(grab.x + 6 + ((drop.x - grab.x - 6) * i) / 10, drop.y);
  await page.mouse.up();
  await settle(page);
};

const inYellow = (words) => `x <solar Scorch /> and <yellow a${words}b /> y`;
/** [what it shows, text, selection, clipboard, text after the paste] */
const pastes = [
  [
    'comparison before a tag',
    doc,
    [32, 32],
    'bonus if <50% HP, <yellow Scorch />',
    inYellow('bonus if <50% HP, Scorch'),
  ],
  ['brackets in a tag', doc, [32, 32], '<pve Damage [PvE] />', inYellow('Damage [PvE]')],
  [
    'brackets in a link',
    doc,
    [32, 32],
    '<link Ignition [https://example.com/skills[1]] />',
    inYellow('Ignition'),
  ],
  ['legacy arrow', doc, [32, 32], '#e +5% damage', inYellow(' +5% damage')],
  ['stray closing', doc, [32, 32], 'rch /> and', inYellow('rch  and')],
  ['breaks over all the text', doc, [9, 15], '\n\n', 'x  and <yellow ab /> y'],
  ['a symbol over all the text', doc, [9, 15], '<arc/>', 'x  and <yellow ab /> y'],
  [
    'words over all the text',
    doc,
    [9, 15],
    '<void Breach />\nnow',
    'x <solar Breach now /> and <yellow ab /> y',
  ],
  [
    'words the tag cannot hold',
    doc,
    [12, 12],
    '<pve Damage [PvE] />',
    'x ScoDamage [PvE]rch and <yellow ab /> y',
  ],
  [
    'outside a tag',
    doc,
    [22, 22],
    '<void rch /> so',
    'x <solar Scorch /> and<void rch /> so <yellow ab /> y',
  ],
];
const padded = 'Deals <yellow  damage /> and <pve 20% />.';
/** [what it shows, text, dragged range, drop position, text after the drop] */
const drags = [
  ['across its own padding', padded, [15, 21], 14, 'Deals <yellow damage  /> and <pve 20% />.'],
  [
    'a bracketed label into a tag',
    'x <pve Damage [PvE] /> and <yellow ab /> y',
    [7, 19],
    36,
    'x  and <yellow aDamage [PvE]b /> y',
  ],
  ['part of a tag into another', doc, [12, 15], 32, 'x <solar Sco /> and <yellow archb /> y'],
  ['onto its own edge', doc, [12, 15], 15, doc],
  [
    'a symbol into a tag',
    'x <arc/> and <yellow ab /> y',
    [2, 8],
    22,
    'x <arc/> and <yellow ab /> y',
  ],
  [
    'a symbol and words into a tag',
    'x <arc/> Jolt and <yellow ab /> y',
    [2, 13],
    27,
    'x  and <yellow a Joltb /> y',
  ],
  [
    'into an element tag that cannot hold it',
    'x [PvE] and <solar Scorch /> y',
    [2, 7],
    22,
    'x  and Sco[PvE]rch y',
  ],
];
async function realInput(page, pass) {
  const selection = () =>
    page.evaluate(() => {
      const { from, to } = window.cm.state.selection.main;
      return [from, to];
    });
  await page.evaluate(() => {
    window.trusted = [];
    for (const type of ['paste', 'dragstart', 'drop'])
      document.addEventListener(type, (event) => window.trusted.push(type, event.isTrusted), true);
  });
  const check = async (name, start, range, expected) => {
    await settle(page);
    const after = await text(page);
    const trusted = await page.evaluate(() => window.trusted.splice(0));
    results.push(`${pass} ${name}: ${JSON.stringify(after)} (${trusted.join(' ')})`);
    assert.equal(after, expected, `${pass} ${name}`);
    assert.ok(trusted.length && !trusted.includes(false), `${pass} ${name}: trusted events`);
    if (after !== start) await page.keyboard.press('Control+z');
    assert.equal(await text(page), start, `${pass} ${name}: one undo`);
    assert.deepEqual(await selection(), range, `${pass} ${name}: selection after undo`);
  };
  for (const [name, start, range, clipboard, expected] of pastes) {
    await reset(page, 0, start);
    await page.evaluate(
      ([anchor, head]) => window.cm.dispatch({ selection: { anchor, head } }),
      range,
    );
    await page.evaluate((value) => navigator.clipboard.writeText(value), clipboard);
    await page.keyboard.press('Control+v');
    await check(`paste, ${name}`, start, range, expected);
  }
  for (const [name, start, range, target, expected] of drags) {
    await reset(page, 0, start);
    await drag(page, ...range, target);
    await check(`drag, ${name}`, start, range, expected);
  }
}

const results = [];
try {
  // Phone.
  {
    const { context, page, errors } = await open(true);
    assert.ok(
      await page.evaluate(() => Boolean(window.cm.contentDOM.editContext)),
      'CodeMirror uses EditContext under the Android user agent',
    );
    // Swipe from the end over "y", "/>", "ab", "<yellow", "and", "/>", "Scorch", "<solar".
    await reset(page);
    const heads = await swipe(page, 9);
    results.push(`phone swipe: selection start after each step: ${heads.join(' ')}`);
    assert.deepEqual(heads, [37, 34, 31, 23, 19, 16, 9, 2, 0], 'no step ends the swipe');
    // And back to the right (the keyboard steps over "x", "<solar", "Scorch", "/>", "and").
    const back = await swipe(page, 5, true);
    results.push(`phone swipe back right: ${back.join(' ')}`);
    assert.deepEqual(back, [1, 8, 15, 18, 22], 'no step back ends the swipe');
    // Released after "and" and the yellow tag's "/>": the yellow tag keeps nothing hidden behind.
    await reset(page);
    await swipe(page, 2);
    await deleteSelection(page);
    await settle(page);
    assert.equal(await text(page), 'x <solar Scorch /> and <yellow ab />', 'stops at a tag end');
    await reset(page);
    await swipe(page, 3);
    await deleteSelection(page);
    await settle(page);
    assert.equal(await text(page), 'x <solar Scorch /> and ', 'all of the text takes the tag');
    // Backspace (beforeinput deleteContentBackward) after the hidden " />".
    await reset(page, solar.to);
    await page.evaluate(() =>
      window.cm.contentDOM.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'deleteContentBackward',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await page.waitForFunction((before) => window.cm.state.doc.toString() !== before, doc, {
      timeout: 2000,
    });
    await settle(page);
    const afterFirst = await text(page);
    assert.equal(afterFirst, 'x <solar Scorc /> and <yellow ab /> y', 'Backspace on a phone');
    // CodeMirror's delayAndroidKey ignores a synthetic key within 50 ms of the previous change.
    await page.waitForTimeout(80);
    await page.evaluate(() =>
      window.cm.contentDOM.dispatchEvent(
        new InputEvent('beforeinput', {
          inputType: 'deleteContentBackward',
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await page.waitForFunction((before) => window.cm.state.doc.toString() !== before, afterFirst, {
      timeout: 2000,
    });
    await settle(page);
    assert.equal(await text(page), 'x <solar Scor /> and <yellow ab /> y', 'a second Backspace');
    // A line of real Compendium text (precomputed.v1.json): every swipe length, then release.
    const real =
      'starts generating <pve 6.6 /> <pvp [1.1] /> <void Void Overshield /> HP per second';
    for (let steps = 1; steps <= 12; steps++) {
      await reset(page, undefined, real);
      await swipe(page, steps);
      await deleteSelection(page);
      await settle(page);
      const left = await text(page);
      results.push(`phone real text, ${steps} steps: ${JSON.stringify(left)}`);
      assert.doesNotMatch(
        left.replace(/<\w+ [^<>]*? \/>/g, ''),
        /<|\/>/,
        `no markup fragment after ${steps} steps`,
      );
    }
    await realInput(page, 'phone');
    results.push(
      `phone long tasks: ${JSON.stringify(await page.evaluate(() => window.longTasks))}`,
    );
    assert.deepEqual(errors, []);
    await context.close();
  }
  // Desktop, real keys.
  {
    const { context, page, errors } = await open(false);
    await reset(page, solar.to);
    await page.keyboard.press('Backspace');
    assert.equal(await text(page), 'x <solar Scorc /> and <yellow ab /> y', 'Backspace');
    await page.keyboard.press('Control+z');
    assert.equal(await text(page), doc, 'one undo');
    // "rch and" with Shift+Left from after "and" (one press steps over the hidden " />"), then
    // Backspace.
    await reset(page, solar.to + 4);
    for (let i = 0; i < 8; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Backspace');
    assert.equal(await text(page), 'x <solar Sco /> <yellow ab /> y', 'partial overlap');
    await page.keyboard.press('Control+z');
    assert.equal(await text(page), doc, 'one undo');
    // Cut the same and paste it at the end: the cut part keeps its tag, no stray "/>".
    await reset(page, solar.to + 4);
    for (let i = 0; i < 8; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Control+x');
    assert.equal(await text(page), 'x <solar Sco /> <yellow ab /> y', 'cut');
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+v');
    assert.equal(await text(page), 'x <solar Sco /> <yellow ab /> y<solar rch /> and', 'paste');
    // Double-click a tinted word and Backspace: no empty tag is left.
    await reset(page, 0);
    await page.locator('.cm-tint-yellow').dblclick();
    await page.keyboard.press('Backspace');
    assert.equal(await text(page), 'x <solar Scorch /> and  y', 'whole tag');
    // Typing at both edges of the tag's text stays inside it.
    await reset(page, solar.openTo);
    await page.keyboard.type('Q');
    await page.evaluate(
      (at) => window.cm.dispatch({ selection: { anchor: at } }),
      solar.closeFrom + 1,
    );
    await page.keyboard.type('Z');
    assert.equal(
      await text(page),
      'x <solar QScorchZ /> and <yellow ab /> y',
      'typing at the edges',
    );
    // A real mouse drag of "damage " within one tag's text, dropped before "hits": the moved
    // text stays plain inside the tag (no tag nested in the tag), and one undo restores it.
    const line = 'Deals <solar damage on increased hits />.';
    await reset(page, 0, line);
    await drag(page, 13, 20, 33);
    const moved = await text(page);
    results.push(`desktop drag within a tag: ${JSON.stringify(moved)}`);
    assert.equal(moved, 'Deals <solar on increased damage hits />.', 'drag within a tag');
    await page.keyboard.press('Control+z');
    assert.equal(await text(page), line, 'one undo after the drag');
    // Dropped outside tags, the dragged part keeps its tag.
    await reset(page, 0, line);
    await drag(page, 13, 20, 3);
    const outside = await text(page);
    results.push(`desktop drag out of a tag: ${JSON.stringify(outside)}`);
    assert.equal(outside, 'Dea<solar damage  />ls <solar on increased hits />.', 'drag out');
    // Enter inside a tag's text does nothing; at its end the break goes after the tag.
    await reset(page, solar.openTo + 3);
    await page.keyboard.press('Enter');
    assert.equal(await text(page), doc, 'Enter inside a tag');
    await page.evaluate((p) => window.cm.dispatch({ selection: { anchor: p } }), solar.closeFrom);
    await page.keyboard.press('Enter');
    assert.equal(await text(page), 'x <solar Scorch />\n and <yellow ab /> y', 'Enter at the end');
    // A real paste of two lines inside a tag's text: one line, one space.
    await reset(page, solar.closeFrom);
    await page.evaluate(() => navigator.clipboard.writeText(' long\nburn'));
    await page.keyboard.press('Control+v');
    assert.equal(await text(page), 'x <solar Scorch long burn /> and <yellow ab /> y', 'paste');
    // A symbol pasted inside keeps only its words; line breaks alone at an edge add nothing.
    await reset(page, solar.openTo + 3);
    await page.evaluate(() => navigator.clipboard.writeText('<arc/> Jolt'));
    await page.keyboard.press('Control+v');
    assert.equal(await text(page), 'x <solar Sco Joltrch /> and <yellow ab /> y', 'symbol paste');
    await reset(page, solar.closeFrom);
    await page.evaluate(() => navigator.clipboard.writeText('\n\n'));
    await page.keyboard.press('Control+v');
    assert.equal(await text(page), doc, 'breaks-only paste at the edge');
    // Enter over the word of a space-padded tag: the tag goes, no break comes.
    await reset(page, 0, 'x <solar  Scorch  /> y');
    await page.evaluate(() => window.cm.dispatch({ selection: { anchor: 10, head: 16 } }));
    await page.keyboard.press('Enter');
    assert.equal(await text(page), 'x  y', 'Enter in a padded tag');
    // Text the browser inserts in one piece is typing: never rewritten.
    await reset(page, solar.openTo + 3);
    await page.keyboard.insertText('<yellow Jolt />');
    assert.equal(
      await text(page),
      'x <solar Sco<yellow Jolt />rch /> and <yellow ab /> y',
      'one-piece insertText',
    );
    await realInput(page, 'desktop');
    // A typing burst next to tags.
    await reset(page, solar.to);
    await page.keyboard.type(' quick brown fox jumps over', { delay: 10 });
    for (let i = 0; i < 12; i++) await page.keyboard.press('Backspace');
    const long = await page.evaluate(() => window.longTasks);
    results.push(`desktop long tasks: ${JSON.stringify(long)}`);
    assert.ok(Math.max(0, ...long) <= 100, 'no task over 100 ms');
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log(results.join('\n'));
  console.log('tag-delete-browser: PASS');
} finally {
  await browser.close();
  await server.close();
}
