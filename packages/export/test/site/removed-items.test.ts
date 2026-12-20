import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import type { LegacyInput } from '../../src/index.js';
import { withRemovedItems } from '../../src/site/build-site.js';

const path = 'templates/v2/items.json';
const item = (categoryId = 'weapon-trait') => ({ categoryId });
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function temp() {
  const dir = mkdtempSync(join(tmpdir(), 'removed-items-'));
  dirs.push(dir);
  return dir;
}
const git = (dir: string, ...args: string[]) =>
  execFileSync(
    'git',
    ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
/** A generator checkout with one commit per version of its item list. */
function generator(...versions: unknown[]) {
  const dir = temp();
  git(dir, 'init', '-q');
  mkdirSync(join(dir, 'templates/v2'), { recursive: true });
  for (const [index, version] of versions.entries()) {
    writeFileSync(join(dir, path), JSON.stringify(version));
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', `Version ${index}`);
  }
  return dir;
}
const row = (hash: number, main = 'Text') => ({ hash, editor: { en: { main, secondary: main } } });
const perks = (...rows: object[]) =>
  Object.fromEntries(
    rows.map((value) => [(value as { hash: number }).hash, value]),
  ) as unknown as LegacyInput['perks'];
const read = (dir: string, items: object, rows: LegacyInput['perks']) =>
  withRemovedItems(dir, git(dir, 'rev-parse', 'HEAD'), items as never, rows);

it('takes the last known item of a published perk from the history', () => {
  const dir = generator(
    { 100: item('old'), 101: item() },
    { 100: item(), 101: item() },
    { 101: item() },
  );
  const stub = { hash: 700, aliasOf: 100, aliasKind: 'sandbox' };
  const items = { 101: item() };
  expect(read(dir, items, perks(row(100), row(101), stub))).toEqual({ 100: item(), 101: item() });
  expect(read(dir, items, perks(row(101)))).toBe(items);
});

it('needs no history for a row without English text', () => {
  const items = { 101: item() };
  const stub = { hash: 700, aliasOf: 100, aliasKind: 'frame' };
  expect(read(generator(items), items, perks(row(100, ' '), stub, row(101)))).toBe(items);
});

it.each<[string, () => string, string]>([
  [
    'a shallow checkout',
    () => {
      const full = generator({ 100: item() }, { 101: item() });
      const dir = join(temp(), 'shallow');
      execFileSync('git', ['clone', '-q', '--depth=1', pathToFileURL(full).href, dir]);
      return dir;
    },
    'the generator checkout is shallow. Check it out with its full history (fetch-depth: 0).',
  ],
  [
    'a history without the item',
    () => generator({ 101: item() }),
    `no version of ${path} in the generator's history has them.`,
  ],
  [
    'another file layout',
    () => generator({ items: { 100: item() } }, { 101: item() }),
    'is not a list of items with a categoryId.',
  ],
  [
    'an item without a categoryId',
    () => generator({ 100: { category: 'weapon-trait' } }, { 101: item() }),
    'is not a list of items with a categoryId.',
  ],
])('fails the build with a plain message: %s', (_name, checkout, message) => {
  const build = () => read(checkout(), { 101: item() }, perks(row(100), row(101)));
  expect(build).toThrow(
    'Published tooltips are missing from the item list (100), and their last known category cannot be read: ',
  );
  expect(build).toThrow(message);
});
