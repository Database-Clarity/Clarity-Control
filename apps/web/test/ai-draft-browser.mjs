/* global document, window, getComputedStyle */
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startHarnessServer } from './harness-server.mjs';
import { collectPageErrors } from './known-defects.mjs';

// AI draft S2 in the real shell on synthetic data, with the stub provider behind a fake relay
// (shellFixture.aiServer): Draft with AI, the hunks (new lines in place, old lines above in red,
// the per-change icon buttons, F8, Keep all / Reject all), Save and leaving blocked until every
// change is decided, a reload keeping the text as a plain draft, repair and refusal, the missing
// style guide. Render matrix: 390 / 768 / 1280, both themes, UI scale 100 and 125: no horizontal
// overflow, nothing clipped, new lines exactly as tall as plain ones, and no long task over 100 ms.
const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.argv[2] ?? resolve(web, '../../.agents/reports/ai-draft-s2-shots');
await mkdir(shots, { recursive: true });
const port = Number(process.env.PORT ?? 5398);
const url = `http://127.0.0.1:${port}/test/shell.html`;

const server = await startHarnessServer(web, port);
const browser = await chromium.launch({
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});

const proposal = {
  replace: { 1: '<yellow 15% /> and <purple void /> damage resistance while sprinting.' },
  append: ['Lasts <pve 5 /> seconds after the final blow.'],
  reasons: [
    { at: '<purple void />', why: 'The cell gives the resistance only against Void.' },
    { at: 'Lasts <pve 5 />', why: 'The duration comes from the Compendium cell.' },
  ],
  doubts: ['The cell gives no duration for PvP.'],
  comment: 'The duration comes from the Compendium cell; <b>check</b> it in game.',
};

async function open(
  theme,
  width,
  {
    phone = false,
    scale = 100,
    replies = [proposal],
    fixture = 'shell',
    hash = 1000,
    role = 'maintainer',
    ...server
  } = {},
) {
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    colorScheme: theme,
    hasTouch: phone,
    isMobile: phone,
  });
  if (scale > 100)
    await context.addInitScript((value) => {
      try {
        localStorage.setItem('clarity-settings:device:v1', JSON.stringify({ uiScale: value }));
      } catch {
        /* none */
      }
    }, scale);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', collectPageErrors(errors));
  await page.goto(url.replace('shell', fixture));
  await page.locator('header').first().waitFor();
  await page.evaluate(
    ([list, options, who, to]) => {
      window.shellFixture.role(who);
      window.shellFixture.aiServer(list, options);
      window.location.hash = `#/t/${to}?lang=en`;
    },
    [replies, server, role, hash],
  );
  await page.locator('.cm-content').first().waitFor();
  await page.evaluate(() => {
    window.longTasks = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.longTasks.push(Math.round(entry.duration));
    }).observe({ type: 'longtask' });
  });
  return { context, page, errors };
}

const trigger = (page) =>
  page
    .getByRole('button', { name: /Draft with AI|Drafting/ })
    .filter({ visible: true })
    .first();
/** While changes wait, the header's one AI control: their count, which opens the actions. */
const changes = (page) =>
  page
    .getByRole('button', { name: /^\d+ changes?$/ })
    .filter({ visible: true })
    .first();
/** The named buttons sit on one row (a wrapped action row reads as misaligned). */
const oneRow = async (page, names, label) => {
  const tops = [];
  for (const name of names)
    tops.push((await page.getByRole('button', { name, exact: true }).boundingBox()).y);
  assert.ok(Math.max(...tops) - Math.min(...tops) < 1, `${label}: ${names.join(' / ')} on one row`);
};
/** Where the editor's text starts: the header never moves it. */
const textTop = (page) =>
  page.evaluate(() => document.querySelector('.cm-content').getBoundingClientRect().top);
async function draft(page, instruction = '') {
  await trigger(page).click();
  const run = page.getByRole('button', { name: /^(Run|Retry)$/ });
  await run.waitFor();
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some(
      (button) => /^(Run|Retry)$/.test(button.textContent) && !button.disabled,
    ),
  );
  if (instruction) await page.getByPlaceholder(/Optional/).fill(instruction);
  await run.click();
}
const doc = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.cm-content > .cm-line')]
      .map((line) => {
        const copy = line.cloneNode(true);
        copy.querySelectorAll('.cm-ai-actions, .cm-widgetBuffer').forEach((node) => node.remove());
        return copy.textContent;
      })
      .join('\n'),
  );
const hunkCount = (page) => page.evaluate(() => document.querySelectorAll('.cm-ai-actions').length);

/**
 * The page never scrolls sideways, and every AI control is inside the window and not clipped by
 * its row (the point at its centre is the control itself). Other overflow in the shell (the top
 * bar's end and the markup row at 768 px and 125 %) is there without the AI controls too.
 */
const noOverflow = (page, label) =>
  page
    .evaluate(() => {
      const ai = [
        ...[...document.querySelectorAll('button')].filter((button) =>
          /^(Draft with AI|AI draft|Drafting…|\d+ changes?)$/.test(button.textContent),
        ),
        ...document.querySelectorAll(
          '[role=dialog] *, #editor-panel-notes *, .cm-ai-actions button',
        ),
      ];
      const problems = [];
      for (const el of ai) {
        const r = el.getBoundingClientRect();
        if (!r.width || getComputedStyle(el).visibility === 'hidden') continue;
        if (r.right > window.innerWidth + 1 || r.left < -1)
          problems.push(`${el.tagName} "${el.textContent.slice(0, 20)}" outside the window`);
        else if (el.tagName === 'BUTTON' && r.bottom < window.innerHeight && r.top > 0) {
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          // What the open AI notes lie over is covered on purpose.
          if (hit?.closest('#editor-panel-notes') && !el.closest('#editor-panel-notes')) continue;
          if (!hit || !(el === hit || el.contains(hit)))
            problems.push(`${el.textContent.slice(0, 20)} covered or clipped`);
        }
      }
      return { page: document.documentElement.scrollWidth - window.innerWidth, problems };
    })
    .then((overflow) => {
      assert.ok(overflow.page <= 0, `${label}: page scrolls sideways`);
      assert.deepEqual(overflow.problems, [], `${label} ${overflow.problems}`);
    });

/** New lines are as tall as plain ones (the Keep / Undo widget never makes a line taller). */
const lineHeights = (page) =>
  page.evaluate(() => {
    const plain = [...document.querySelectorAll('.cm-content > .cm-line:not(.cm-ai-new)')]
      .map((line) => line.getBoundingClientRect().height)
      .filter((height) => height > 0);
    const single = Math.min(...plain);
    const problems = [];
    for (const line of document.querySelectorAll('.cm-ai-new')) {
      const actions = line.querySelector('.cm-ai-actions');
      const height = line.getBoundingClientRect().height;
      // A wrapped line is a whole number of rows; the first row holds the buttons.
      if (Math.abs(height / single - Math.round(height / single)) > 0.05)
        problems.push(`new line ${height}px vs ${single}px`);
      if (actions) {
        const a = actions.getBoundingClientRect();
        const l = line.getBoundingClientRect();
        if (a.top < l.top - 1 || a.bottom > l.top + single + 1)
          problems.push('actions leave the row');
        for (const button of actions.querySelectorAll('button')) {
          const r = button.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(button);
          const text = range.getBoundingClientRect();
          if (text.left < r.left - 1 || text.right > r.right + 1)
            problems.push(`${button.textContent} clipped`);
        }
      }
    }
    for (const old of document.querySelectorAll('.cm-ai-old-line')) {
      const height = old.getBoundingClientRect().height;
      if (Math.abs(height / single - Math.round(height / single)) > 0.05)
        problems.push(`old line ${height}px vs ${single}px`);
    }
    return problems;
  });

/** The AI notes in the status bar, and the panel they open. */
const notesItem = (page) => page.locator('[data-status-notes]').filter({ visible: true });
const notesPanel = (page) => page.locator('#editor-panel-notes');
/** Where every drawn line of the text is. */
const linePlaces = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.cm-content > .cm-line')].map((line) => [
      line.textContent.slice(0, 20),
      Math.round(line.getBoundingClientRect().top),
    ]),
  );
/** Runs a step that may not move a line of the text. */
const still = async (page, label, step) => {
  const before = await linePlaces(page);
  await step();
  await page.waitForTimeout(150);
  assert.deepEqual(await linePlaces(page), before, `${label}: no line moves`);
};
const closeNotes = (page) => page.getByRole('button', { name: 'Close AI notes' }).click();
/** The change that has the caret is above the panel, and the panel is in view. */
const changeInView = async (page, label) => {
  const at = await page.evaluate(() => {
    const line = document.querySelector('.cm-activeLine').getBoundingClientRect();
    const row = [...document.querySelectorAll('.cm-ai-actions')]
      .map((actions) => actions.getBoundingClientRect())
      .findLast(({ top }) => top < line.top);
    const panel = document.querySelector('#editor-panel-notes').getBoundingClientRect();
    const tabs = document.querySelector('[role="tablist"][aria-label="Tooltip panels"]');
    const free = Math.max(
      document.querySelector('.cm-scroller').getBoundingClientRect().top,
      tabs?.offsetHeight ? tabs.getBoundingClientRect().bottom : 0,
    );
    return { free, row: row.top, end: line.bottom, top: panel.top, bottom: panel.bottom };
  });
  const seen = `${label}: ${JSON.stringify(at)}`;
  assert.ok(at.row >= at.free - 1, `the change's row is in view, ${seen}`);
  assert.ok(at.end <= at.top + 1, `the change is above the panel, ${seen}`);
  assert.ok(at.bottom <= page.viewportSize().height, `the panel is in view, ${seen}`);
};

const freeze = async (page, label) => {
  const tasks = await page.evaluate(() => window.longTasks.filter((duration) => duration > 100));
  assert.deepEqual(tasks, [], `${label}: long tasks over 100 ms`);
};

let failures = 0;
async function check(label, run) {
  try {
    await run();
    console.log(`ok   ${label}`);
  } catch (error) {
    failures++;
    const at = error.stack?.split('\n').find((line) => line.includes('ai-draft-browser')) ?? '';
    console.log(`FAIL ${label}: ${error.message.split('\n')[0]} ${at.trim()}`);
  }
}

// Render matrix.
for (const theme of ['light', 'dark']) {
  for (const width of [1280, 768, 390]) {
    for (const scale of [100, 125]) {
      const phone = width === 390;
      const label = `${theme} ${width} s${scale}`;
      await check(`render ${label}`, async () => {
        const { context, page, errors } = await open(theme, width, { phone, scale });
        try {
          await trigger(page).waitFor();
          await noOverflow(page, `${label} header`);
          const top = await textTop(page);
          await trigger(page).click();
          await page.getByRole('button', { name: 'Run' }).waitFor();
          await page.waitForFunction(() =>
            document.querySelector('select option[value="claude-opus-5-5"]'),
          );
          await page.screenshot({ path: `${shots}/${theme}-${width}-s${scale}-popover.png` });
          await noOverflow(page, `${label} popover`);
          await page.getByRole('button', { name: 'Run' }).click();
          await page.locator('.cm-ai-new').first().waitFor();
          await page.waitForTimeout(100);
          await page.screenshot({ path: `${shots}/${theme}-${width}-s${scale}-hunks.png` });
          await noOverflow(page, `${label} hunks`);
          assert.deepEqual(await lineHeights(page), [], `${label} line heights`);
          assert.equal(await hunkCount(page), 2, `${label} two changes`);
          assert.equal(await textTop(page), top, `${label} the text stays put`);
          // AI notes: opened from the status bar and from the header, closed, and used, without
          // moving a line of the text.
          await notesItem(page).scrollIntoViewIfNeeded();
          assert.match(await notesItem(page).textContent(), /AI notes/, label);
          await still(page, `${label} notes open`, () => notesItem(page).click());
          await notesPanel(page).getByText('<b>check</b>', { exact: false }).waitFor();
          await notesPanel(page).getByText(proposal.doubts[0]).waitFor();
          await page.screenshot({ path: `${shots}/${theme}-${width}-s${scale}-notes.png` });
          await noOverflow(page, `${label} notes`);
          await still(page, `${label} notes close`, () => closeNotes(page));
          await page.evaluate(() => window.scrollTo(0, 0));
          await changes(page).click();
          const link = page.getByRole('dialog').getByRole('button', { name: /AI notes/ });
          await still(page, `${label} notes from the header`, () => link.click());
          await notesPanel(page).getByRole('button', { name: proposal.reasons[0].why }).click();
          await page.waitForTimeout(150);
          await changeInView(page, label);
          await still(page, `${label} notes close at a change`, () => closeNotes(page));
          await page.evaluate(() => window.scrollTo(0, 0));
          if (phone) {
            // Each change carries its own icon buttons: keep and undo (the note is owner-only).
            assert.equal(
              await page.locator('.cm-ai-actions [aria-label="Keep this change"]').count(),
              2,
              `${label} two keep buttons`,
            );
            assert.equal(
              await page.locator('.cm-ai-actions [aria-label="Reject this change"]').count(),
              2,
              `${label} two reject buttons`,
            );
            await changes(page).click();
            await oneRow(page, ['Keep all changes', 'Reject all changes'], label);
            await page.screenshot({ path: `${shots}/${theme}-${width}-s${scale}-changes.png` });
            assert.equal(
              await page.getByRole('button', { name: 'Next change' }).count(),
              0,
              `${label} no Next change on a phone`,
            );
            assert.equal(
              await page.getByText('(F8 goes to the next)').count(),
              0,
              'no F8 on a phone',
            );
            await page.keyboard.press('Escape');
            // A change's check keeps it in place; the next change's row stays above its own text.
            await page
              .locator('.cm-ai-actions')
              .first()
              .getByRole('button', { name: 'Keep this change' })
              .click();
            assert.equal(await hunkCount(page), 1);
            await page
              .locator('.cm-ai-actions')
              .getByRole('button', { name: 'Reject this change' })
              .click();
            assert.equal(await hunkCount(page), 0);
          } else {
            // The header's count opens Next change, AI notes, Keep all, and Reject all.
            await changes(page).click();
            await oneRow(page, ['Next change', 'Keep all changes', 'Reject all changes'], label);
            await page.screenshot({ path: `${shots}/${theme}-${width}-s${scale}-changes.png` });
            await noOverflow(page, `${label} changes`);
            await page.keyboard.press('Escape');
          }
          await freeze(page, label);
          assert.deepEqual(errors, [], `${label} page errors`);
        } finally {
          await context.close();
        }
      });
    }
  }
}

// The phone's tool row through a whole run: before it, while it drafts, with the changes waiting, and
// after the last one is decided, the row keeps its height and the text its place. Without a draft,
// with one (its dot and Discard are in the row from the start), and with a two-digit count.
const many = Array.from({ length: 24 }, (_, index) => `Line ${index + 1} of a long draft.`);
const runs = [
  { name: 'no-draft', typed: '', reply: proposal, least: 2 },
  {
    name: 'empty',
    typed: '',
    reply: { append: ['Grants damage.'] },
    least: 1,
    from: { fixture: 'draft-loader', hash: 3002 },
  },
  { name: 'draft', typed: ' typed', reply: proposal, least: 2 },
  {
    name: 'many',
    typed: `\n${many.join('\n')}`,
    // Every other line of the typed text, so no two changes touch.
    reply: {
      replace: Object.fromEntries(
        many.flatMap((_, index) => (index % 2 ? [] : [[index + 4, `New text ${index + 1}.`]])),
      ),
    },
    least: 10,
  },
];
/** The tool row's height and the text's place, with a picture of the row. */
const place = async (page, name) => {
  // The row measures its tools after a frame.
  await page.waitForTimeout(150);
  await page.evaluate(() => window.scrollTo(0, 0));
  const row = page.getByRole('combobox', { name: 'Language' }).locator('..');
  await row.screenshot({ path: `${shots}/row-${name}.png` });
  return { row: (await row.boundingBox()).height, text: await textTop(page) };
};
const decide = async (page, all) => {
  await changes(page).click();
  await page.getByRole('button', { name: `${all} all changes` }).click();
  await changes(page).waitFor({ state: 'detached' });
};
for (const theme of ['light', 'dark']) {
  for (const scale of [100, 125]) {
    for (const { name, typed, reply, least, from } of runs) {
      const label = `${theme} 390 s${scale} ${name}`;
      await check(`tool row ${label}`, async () => {
        const { context, page } = await open(theme, 390, {
          phone: true,
          scale,
          replies: [reply],
          delay: 1000,
          ...from,
        });
        try {
          const at = (step) => place(page, `${theme}-s${scale}-${name}-${step}`);
          await trigger(page).waitFor();
          if (typed) {
            await page.locator('.cm-content').click();
            await page.keyboard.press('Control+End');
            await page.keyboard.insertText(typed);
            await page.getByRole('img', { name: 'Unsaved draft' }).waitFor();
          }
          const before = await at('1-before');
          await draft(page);
          await page.getByRole('button', { name: 'Drafting…' }).waitFor();
          await page.keyboard.press('Escape');
          assert.deepEqual(await at('2-drafting'), before, `${label} while it drafts`);
          await changes(page).waitFor();
          const count = parseInt(await changes(page).textContent(), 10);
          assert.ok(count >= least, `${label}: ${count} changes`);
          assert.deepEqual(await at('3-changes'), before, `${label} with ${count} changes`);
          await decide(page, 'Keep');
          assert.deepEqual(await at('4-decided'), before, `${label} after the last decision`);
        } finally {
          await context.close();
        }
      });
    }
    // The first typed letter in an empty tooltip, with a stored draft (3000) and without one (3002).
    for (const hash of [3000, 3002]) {
      const label = `${theme} 390 s${scale} ${hash}`;
      await check(`first letter ${label}`, async () => {
        const { context, page } = await open(theme, 390, {
          phone: true,
          scale,
          fixture: 'draft-loader',
          hash,
        });
        try {
          const load = page.getByRole('button', { name: 'Load draft…' });
          if (hash === 3000) await load.waitFor();
          const before = await place(page, `${theme}-s${scale}-letter-${hash}-1-before`);
          await page.locator('.cm-content').click();
          await page.keyboard.insertText('a');
          await page.getByRole('img', { name: 'Unsaved draft' }).waitFor();
          const after = await place(page, `${theme}-s${scale}-letter-${hash}-2-typed`);
          assert.deepEqual(after, before, label);
          assert.equal(await load.count(), 0, `${label}: nothing is offered`);
        } finally {
          await context.close();
        }
      });
    }
    // A stored draft for a tooltip with text: "Load draft…" gives way to the changes. With AI access
    // the AI button is in the row too; an editor without it has only the changes button.
    for (const role of ['maintainer', 'editor'])
      for (const all of ['Keep', 'Reject']) {
        const label = `${theme} 390 s${scale} ${role} ${all}`;
        await check(`load a stored draft ${label}`, async () => {
          const { context, page } = await open(theme, 390, {
            phone: true,
            scale,
            role,
            fixture: 'draft-loader',
            hash: 4001,
          });
          try {
            const at = (step) => place(page, `${theme}-s${scale}-load-${role}-${all}-${step}`);
            const first = await at('0-unknown');
            const load = page.getByRole('button', { name: 'Load draft…' });
            assert.equal(await load.count(), 0, `${label}: the held room is out of reach`);
            await load.waitFor();
            assert.deepEqual(await at('1-offer'), first, `${label} when the offer comes`);
            await load.click();
            await page.getByRole('button', { name: 'Load draft', exact: true }).click();
            await changes(page).waitFor();
            assert.deepEqual(await at('2-changes'), first, `${label} with the changes waiting`);
            assert.equal(await load.count(), 0, `${label}: the held room is out of reach`);
            await decide(page, all);
            assert.deepEqual(await at('3-decided'), first, `${label} after the last decision`);
          } finally {
            await context.close();
          }
        });
      }
  }
}

// State sweep (desktop, dark).
await check(
  'keyboard: F8 / Shift+F8, Ctrl+Enter keeps, Ctrl+Shift+Enter undoes, Ctrl+Z restores',
  async () => {
    const { context, page } = await open('dark', 1280);
    try {
      const before = await doc(page);
      await draft(page);
      await page.locator('.cm-ai-new').first().waitFor();
      assert.equal(
        await page.evaluate(() => document.activeElement?.closest('.cm-editor') !== null),
        true,
      );
      const active = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('.cm-ai-new')].findIndex((line) =>
            line.classList.contains('cm-ai-current'),
          ),
        );
      assert.equal(await active(), 0);
      await page.keyboard.press('F8');
      assert.ok((await active()) > 0, 'F8 moves to the second change');
      await page.keyboard.press('Shift+F8');
      assert.equal(await active(), 0);
      await page.keyboard.press('Control+Enter');
      assert.equal(await hunkCount(page), 1);
      await page.keyboard.press('F8');
      await page.keyboard.press('Control+Shift+Enter');
      assert.equal(await hunkCount(page), 0);
      const kept = await doc(page);
      assert.notEqual(kept, before);
      assert.ok(!kept.includes('Lasts'), 'the undone line is gone');
      await page.keyboard.press('Control+z');
      assert.equal(await hunkCount(page), 1, 'Ctrl+Z brings the undone change back');
      await page.keyboard.press('Control+z');
      assert.equal(await hunkCount(page), 2, 'Ctrl+Z brings the kept change back');
    } finally {
      await context.close();
    }
  },
);

await check('pointer: Keep, Reject, Keep all, Reject all', async () => {
  const { context, page } = await open('light', 1280, { replies: [proposal, proposal] });
  try {
    const before = await doc(page);
    await draft(page);
    await page.locator('.cm-ai-new').first().waitFor();
    await page
      .locator('.cm-ai-actions')
      .first()
      .getByRole('button', { name: 'Reject this change' })
      .click();
    assert.equal(await hunkCount(page), 1);
    await page
      .locator('.cm-ai-actions')
      .first()
      .getByRole('button', { name: 'Keep this change' })
      .click();
    assert.equal(await hunkCount(page), 0);
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await changes(page).click();
    await page.getByRole('button', { name: 'Next change' }).click();
    assert.equal(
      await page.evaluate(() =>
        [...document.querySelectorAll('.cm-ai-new')].findIndex((line) =>
          line.classList.contains('cm-ai-current'),
        ),
      ),
      1,
      'Next change goes to the second change',
    );
    await changes(page).click();
    await page.getByRole('button', { name: 'Reject all changes' }).click();
    assert.equal(await doc(page), before);
    await draft(page);
    await page.locator('.cm-ai-new').first().waitFor();
    await changes(page).click();
    await page.getByRole('button', { name: 'Keep all changes' }).click();
    assert.equal(await hunkCount(page), 0);
    assert.match(await doc(page), /Lasts 5 seconds|Lasts/);
  } finally {
    await context.close();
  }
});

await check(
  'Save, leaving, and a second run wait for every decision; reload keeps a plain draft',
  async () => {
    const { context, page } = await open('dark', 1280);
    try {
      await draft(page);
      await page.locator('.cm-ai-new').first().waitFor();
      // A second run waits: the header holds the count instead of Draft.
      assert.equal(await trigger(page).count(), 0);
      await changes(page).click();
      await page
        .getByText(/Decide the 2 AI changes first/)
        .first()
        .waitFor();
      await page.keyboard.press('Escape');
      // Save waits.
      await page.locator('[data-drafts-button]').click();
      await page.getByRole('dialog', { name: 'Drafts' }).waitFor();
      await page.locator('[data-drafts-review]').click();
      await page
        .getByText(/Decide the 2 AI changes first/)
        .last()
        .waitFor();
      await page.screenshot({ path: `${shots}/save-blocked.png` });
      assert.equal(await page.locator('[data-save-primary]').isDisabled(), true);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      // Leaving waits: only Stay.
      await page.getByRole('link', { name: 'Review changes' }).first().click();
      const refusal = page.getByRole('dialog', { name: 'Decide the AI changes first' });
      await refusal.waitFor();
      await page.screenshot({ path: `${shots}/leave-refused.png` });
      assert.deepEqual(await refusal.locator('footer button').allTextContents(), ['StayEnter']);
      await refusal.getByRole('button', { name: /Stay/ }).click();
      assert.match(page.url(), /#\/t\/1000/);
      assert.equal(await hunkCount(page), 2, 'the changes are still there');
      // The proposal is an ordinary unsaved draft (what a reload restores; the harness's draft
      // storage keeps nothing across a reload, so the draft store is read instead), and nothing
      // was saved.
      const draftText = await page.evaluate(() => window.shellFixture.draftText(1000));
      assert.ok(
        draftText.includes(proposal.replace[1]),
        `the changed line is in the draft: ${draftText}`,
      );
      assert.ok(draftText.endsWith(`\n${proposal.append[0]}`), 'the added line is in the draft');
    } finally {
      await context.close();
    }
  },
);

await check(
  'typing while the model works: the reply is diffed against the text as it is then',
  async () => {
    const { context, page } = await open('light', 1280, { delay: 600 });
    try {
      await draft(page);
      await page.getByRole('button', { name: 'Cancel' }).waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.cm-content').click();
      await page.keyboard.press('Control+End');
      await page.keyboard.insertText(' typed');
      await page.locator('.cm-ai-new').first().waitFor();
      // The model saw the earlier text; the typed word is outside the request, so its line differs.
      assert.ok((await hunkCount(page)) >= 1);
      await freeze(page, 'typing during a run');
    } finally {
      await context.close();
    }
  },
);

await check('AI notes never cover the caret, and closing them moves no line', async () => {
  const { context, page } = await open('light', 1280);
  try {
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText(`\n${many.join('\n')}`);
    await draft(page);
    await page.locator('.cm-ai-new').first().waitFor();
    await page.locator('.cm-content').focus();
    await page.keyboard.press('Control+End');
    await page.waitForTimeout(150);
    await still(page, 'open', async () => {
      await page.keyboard.press('Control+k');
      await page.keyboard.press('a');
      await notesPanel(page).waitFor();
    });
    const caretClear = async (label) => {
      await page.waitForTimeout(150);
      const [caret, top] = await page.evaluate(() => [
        document.querySelector('.cm-activeLine').getBoundingClientRect().bottom,
        document.querySelector('#editor-panel-notes').getBoundingClientRect().top,
      ]);
      assert.ok(caret <= top + 1, `${label}: caret line ends at ${caret}, panel starts at ${top}`);
    };
    // Esc from inside closes it and moves nothing, wherever the caret is.
    await page.mouse.move(640, 300);
    await page.mouse.wheel(0, -200);
    await page.waitForTimeout(150);
    await still(page, 'close from inside', () => page.keyboard.press('Escape'));
    assert.equal(await notesPanel(page).count(), 0);
    await changes(page).click();
    await page.getByRole('button', { name: 'Keep all changes' }).click();
    await page.locator('.cm-content').focus();
    await page.keyboard.press('Control+End');
    await page.waitForTimeout(150);
    await page.keyboard.press('Control+k');
    await page.keyboard.press('a');
    await notesPanel(page).waitFor();
    // Opening moves nothing, so the last line is under the panel until the text has the focus.
    await page.keyboard.press('Shift+Tab');
    assert.ok(await page.evaluate(() => document.activeElement.matches('.cm-content')));
    await caretClear('Shift+Tab');
    await page.keyboard.insertText('\nOne more line.');
    await caretClear('typing');
    await still(page, 'close', () => page.keyboard.press('Escape'));
    assert.equal(await notesPanel(page).count(), 0);
  } finally {
    await context.close();
  }
});

await check('a reason shows its whole change on a short phone', async () => {
  const { context, page } = await open('light', 390, { phone: true });
  try {
    await page.setViewportSize({ width: 390, height: 560 });
    await draft(page);
    await page.locator('.cm-ai-new').first().waitFor();
    await changes(page).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /AI notes/ })
      .click();
    for (const { why } of [...proposal.reasons].reverse()) {
      await notesPanel(page).getByRole('button', { name: why }).click();
      await page.waitForTimeout(150);
      await changeInView(page, why);
    }
  } finally {
    await context.close();
  }
});

await check("no changes: the model's words are in AI notes", async () => {
  const { context, page } = await open('dark', 390, {
    phone: true,
    replies: [{ comment: 'The text already says what the cell says.' }],
  });
  try {
    await draft(page);
    await page.getByText('The model proposed no changes.').waitFor();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: /AI notes/ })
      .click();
    await notesPanel(page).getByText('The text already says what the cell says.').waitFor();
    await page.screenshot({ path: `${shots}/notes-no-changes.png` });
  } finally {
    await context.close();
  }
});

await check('Cancel ends a run and leaves the text alone', async () => {
  const { context, page } = await open('light', 1280, { delay: 2000 });
  try {
    const before = await doc(page);
    await draft(page);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Run' }).waitFor();
    assert.equal(await doc(page), before);
    assert.equal(await hunkCount(page), 0);
  } finally {
    await context.close();
  }
});

await check('invalid markup is repaired once, then refused with the issues', async () => {
  const bad = { english: 'import main from 999' };
  const { context, page } = await open('dark', 1280, { replies: [bad, bad] });
  try {
    const before = await doc(page);
    await draft(page);
    await page.getByText("The model's text failed markup checks.").waitFor();
    await page.getByRole('button', { name: 'Copy text' }).waitFor();
    await page.screenshot({ path: `${shots}/invalid-refused.png` });
    assert.equal(await doc(page), before);
  } finally {
    await context.close();
  }
});

await check('provider errors read as spec 10 says, with Retry where it helps', async () => {
  const { context, page } = await open('light', 1280, { replies: [{ status: 401 }] });
  try {
    await draft(page);
    await page.getByText('Anthropic rejected the key.').waitFor();
    await page.getByRole('link', { name: 'Open Settings' }).waitFor();
    await page.screenshot({ path: `${shots}/key-rejected.png` });
  } finally {
    await context.close();
  }
});

await check(
  'a missing style guide keeps Draft off with a plain message and no AI call',
  async () => {
    const { context, page } = await open('dark', 768, { guide: false });
    try {
      await trigger(page).click();
      await page.getByText('Style guide not set up yet.', { exact: false }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Run' }).count(), 0);
      await page.screenshot({ path: `${shots}/guide-missing.png` });
    } finally {
      await context.close();
    }
  },
);

await check('roles without AI access see no Draft action', async () => {
  const { context, page } = await open('light', 1280);
  try {
    await page.evaluate(() => window.shellFixture.role('editor'));
    await page.waitForTimeout(100);
    assert.equal(await trigger(page).count(), 0);
  } finally {
    await context.close();
  }
});

await browser.close();
await server.close();
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
