// Makes the two pages that replace the old editors on GitHub Pages, and checks them. It publishes
// nothing. Run it on the frozen commit:
//
//   node scripts/cutover/old-pages.mjs <new output directory>
//
//   website/index.html   the notice at https://database-clarity.github.io/Clarity-Control/
//   website/v2/          the "moved" build at .../Clarity-Control/v2/
//   manifest.json        the source commit, and the SHA-256 of every file
/* global window */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { compileString } from 'sass';
import { checkProduction } from '../dev-roles/check-production.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const web = join(root, 'apps/web');
const oldSite = 'https://database-clarity.github.io/Clarity-Control/';
const newSite = 'https://control.d2clarity.com';
const addresses = {
  VITE_API_URL: 'https://api.d2clarity.com',
  VITE_SIGN_IN_URL: 'https://auth.control.d2clarity.com',
};

const run = (args, env = {}, cwd = root) =>
  execFileSync(process.execPath, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
    windowsHide: true,
  });

/** The notice takes its look from the moved page's own stylesheet. */
function oldestPage() {
  const styles = compileString("@use 'ui/tokens'; @use 'features/migrate/Migrate.module';", {
    loadPaths: [join(web, 'src')],
  }).css;
  const template = readFileSync(new URL('./oldest-page.html', import.meta.url), 'utf8');
  assert.ok(template.includes('/* build:styles */'));
  return template.replace('/* build:styles */', () => styles);
}

const files = (directory) =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));

function checkAddresses(moved) {
  const text = files(moved)
    .filter((path) => /\.(js|html)$/.test(path))
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
  for (const needed of ['The editor has moved', newSite, ...Object.values(addresses)])
    assert.ok(text.includes(needed), `The moved build does not contain ${needed}`);
  for (const wrong of ['workers.dev', 'fixture.invalid', '127.0.0.1:43171', 'localhost:43172'])
    assert.ok(!text.includes(wrong), `The moved build contains ${wrong}`);
}

/** Opens the finished files at their real addresses. No request leaves this computer. */
async function checkPages(website) {
  const executablePath =
    process.env.CUTOVER_BROWSER ??
    [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    ].find(existsSync);
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const open = async (path, storage) => {
      const context = await browser.newContext({ acceptDownloads: true });
      await context.route('**/*', (route) => {
        const url = new URL(route.request().url());
        // Stands in for the new site: announces itself, and keeps what it receives.
        if (url.origin === newSite)
          return route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><title>New site</title><script>
              addEventListener('message', (event) => { window.received = { origin: event.origin, data: event.data }; });
              opener?.postMessage({ channel: 'clarity-migrate', version: 1, type: 'ready' }, '${new URL(oldSite).origin}');
            </script>`,
          });
        if (!url.href.startsWith(oldSite)) return route.abort();
        const name = url.pathname.slice(new URL(oldSite).pathname.length);
        const file = join(website, name === '' || name.endsWith('/') ? `${name}index.html` : name);
        return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
      });
      if (storage) await context.addInitScript(storage);
      const page = await context.newPage();
      await page.goto(oldSite + path);
      return page;
    };
    const status = (page, text) =>
      page.getByRole('status').filter({ hasText: text }).waitFor({ timeout: 15_000 });

    const empty = await open('');
    await status(empty, 'there is nothing to download');
    assert.equal(await empty.getByRole('button').count(), 0);
    assert.equal(
      await empty.getByRole('link', { name: 'Open new editor' }).getAttribute('href'),
      newSite,
    );

    const full = await open('', () =>
      localStorage.setItem('backup', '{"1":{"editor":{"en":{"main":"Ünsaved → text"}}}}'),
    );
    await status(full, 'the last copy that the old editor saved');
    const download = full.waitForEvent('download');
    await full.getByRole('button', { name: 'Download my work' }).click();
    assert.equal(
      readFileSync(await (await download).path(), 'utf8'),
      await full.evaluate(() => localStorage.getItem('backup')),
    );

    const blocked = await open('', () =>
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new Error('Blocked');
        },
      }),
    );
    await status(blocked, 'cannot check for unsaved work');

    // Nothing to move: the old address leads straight on, to the same place in the new editor.
    const redirected = await open('v2/#/review');
    await redirected.waitForURL(`${newSite}/#/review`);

    // A saved setting is enough to offer the move. It reaches the new site's real address.
    const moved = await open('v2/', () =>
      localStorage.setItem('clarity-settings:device:v1', '{"theme":"light"}'),
    );
    const popup = moved.waitForEvent('popup');
    await moved.getByRole('button', { name: /^Move my/ }).click();
    const received = await (await popup).waitForFunction(() => window.received);
    const { origin, data } = await received.jsonValue();
    assert.equal(origin, new URL(oldSite).origin);
    assert.equal(data.type, 'snapshot');
  } finally {
    await browser.close();
  }
}

const [target, ...rest] = process.argv.slice(2);
if (!target || rest.length)
  throw new Error('Usage: node scripts/cutover/old-pages.mjs <new output directory>');
const output = resolve(target);
const website = join(output, 'website');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const changes = git('status', '--porcelain', '--untracked-files=no');
if (changes) throw new Error(`Commit or undo these changes first:\n${changes}`);
mkdirSync(output); // Refuses a directory that exists.

// The draft transfer between two local addresses, on a build with those addresses.
run(['apps/web/test/migrate-build.mjs']);
run(['--test', 'scripts/cutover/rehearse.test.mjs'], { CUTOVER_MOVED_LOCAL: '1' });

run(
  [
    join(web, 'node_modules/vite/bin/vite.js'),
    ...['build', '--configLoader', 'runner', '--outDir', join(website, 'v2')],
  ],
  { ...addresses, VITE_MOVED_MODE: '1', VITE_GLOBALS_ENABLED: '1' },
  web,
);
writeFileSync(join(website, 'index.html'), oldestPage());

await checkProduction(join(website, 'v2'));
checkAddresses(join(website, 'v2'));
await checkPages(website);

const manifest = {
  sourceCommit: git('rev-parse', 'HEAD'),
  files: Object.fromEntries(
    files(website)
      .map((path) => [
        path.slice(website.length + 1).replaceAll('\\', '/'),
        createHash('sha256').update(readFileSync(path)).digest('hex'),
      ])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  ),
};
writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`PASS ${Object.keys(manifest.files).length} files from ${manifest.sourceCommit}`);
