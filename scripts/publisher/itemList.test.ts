import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import publisherConfig from '../../config/publisher.json';
import { installedFiles } from './installedConfig.js';
import { takeNewestList } from './itemList.js';
import { LocalRepository, type Tree } from './git.js';
import { json } from './batch.js';
import { paths } from './publisher.js';

vi.setConfig({ testTimeout: 120_000 });
// The pauses between two questions to GitHub.
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));
const generatorUrl = 'https://github.com/Database-Clarity/Description-data-generator.git';
const live = 'converter-v2-test';
const opId = '01K95H00000000000000000001';
const roots: string[] = [];
let root: string;
let data: LocalRepository;
let generator: LocalRepository;
let checkout: string;
let installed: Record<string, unknown>;
let log: string[];

/** Perks 1 to `count`, as the generator writes them, and the facts that they must give. */
function list(count: number, aliases: Record<string, unknown> = {}) {
  const hashes = Array.from({ length: count }, (_, index) => index + 1);
  const items = Object.fromEntries(
    hashes.map((hash) => [
      hash,
      {
        hash,
        name: `Perk ${hash}`,
        categoryId: 'weapon-trait',
        icon: `/${hash}.png`,
        inGameDescription: '',
        plugCategoryHash: 1,
      },
    ]),
  );
  const categories = [{ id: 'weapon-trait', legacyType: 'Weapon Trait' }];
  return {
    files: { items, categories, aliases, sandboxConflicts: {} },
    facts: Object.fromEntries(
      hashes.map((hash) => [hash, { name: `Perk ${hash}`, type: 'Weapon Trait' }]),
    ),
  };
}
const config = (sha: string, { files, facts }: ReturnType<typeof list>) => ({
  liveBranch: live,
  dataBranch: 'editor-data',
  publishWritesEnabled: true,
  generatorSha: sha,
  aliases: files.aliases,
  sandboxConflicts: files.sandboxConflicts,
  facts,
  aliasFacts: { generatorSha: sha, items: files.items, categories: files.categories },
});
function repository(name: string) {
  const path = join(root, name);
  execFileSync('git', ['init', '-q', '--bare', path]);
  execFileSync('git', ['--git-dir', path, 'config', 'publisher.simulator', 'true']);
  return new LocalRepository(path);
}
function commit(repo: LocalRepository, branch: string, change: Record<string, string | null>) {
  const ref = `refs/heads/${branch}`;
  const parent = repo.head(ref);
  const tree: Tree = parent ? repo.tree(parent) : {};
  for (const [path, bytes] of Object.entries(change))
    if (bytes === null) delete tree[path];
    else tree[path] = repo.writeBlob(bytes);
  const next = repo.commit(parent, tree, 'Fixture');
  repo.cas(ref, parent, next);
  return next;
}
const publishList = (value: ReturnType<typeof list>) =>
  commit(
    generator,
    'v2',
    Object.fromEntries(
      Object.entries(value.files).map(([name, part]) => [
        `templates/v2/${name}.json`,
        JSON.stringify(part),
      ]),
    ),
  );
const head = () => data.head('refs/heads/editor-data')!;
const stored = (path: string, at = head()) => data.git(['show', `${at}:${path}`]);
const take = (accept?: boolean) => takeNewestList(checkout, accept);
/** The list stays, nothing is pushed, and the run says why without failing. */
async function kept(reason: string, accept?: boolean) {
  const before = head();
  await take(accept);
  expect(head()).toBe(before);
  expect(readFileSync(join(checkout, '.publisher/config.json'), 'utf8')).toBe(json(installed));
  expect(log.at(-1)).toContain('::warning::The item list was not updated');
  expect(log.at(-1)).toContain(reason);
  expect(readFileSync(join(root, 'summary.md'), 'utf8')).toContain(reason);
}
/** Both places have exactly what the installer writes for the newest list. */
function taken(sha: string, value: ReturnType<typeof list>) {
  for (const [path, bytes] of Object.entries(installedFiles(config(sha, value)))) {
    expect(stored(path)).toBe(bytes.toString());
    expect(readFileSync(join(checkout, path))).toEqual(bytes);
  }
}

/** Every run of the job starts with its own checkout of the newest commit. */
function newRun() {
  checkout = mkdtempSync(join(root, 'checkout-'));
  const from = pathToFileURL(data.path).href;
  // prettier-ignore
  execFileSync('git', ['-c', 'core.autocrlf=false', 'clone', '-q', '--depth=1', '--branch=editor-data', from, checkout], { stdio: 'pipe' });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'item-list-'));
  roots.push(root);
  [data, generator] = [repository('data.git'), repository('generator.git')];
  installed = config(publishList(list(40)), list(40));
  commit(data, live, { 'liveDescriptions.json': '{}' });
  commit(data, 'editor-data', {
    'tooltips/1.json': '{}',
    '.publisher/publisher.mjs': '// runtime\n',
    ...Object.fromEntries(
      Object.entries(installedFiles(installed as ReturnType<typeof config>)).map(
        ([path, bytes]) => [path, bytes.toString()],
      ),
    ),
  });
  newRun();
  vi.stubEnv('GIT_CONFIG_COUNT', '1');
  vi.stubEnv('GIT_CONFIG_KEY_0', `url.${pathToFileURL(generator.path).href}.insteadOf`);
  vi.stubEnv('GIT_CONFIG_VALUE_0', generatorUrl);
  vi.stubEnv('GITHUB_STEP_SUMMARY', join(root, 'summary.md'));
  log = [];
  vi.spyOn(console, 'log').mockImplementation((line) => void log.push(String(line)));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

it('takes a newer list in one commit that changes only the config and its binding', async () => {
  const next = list(41, { 2: { to: 1, kind: 'name' } });
  const sha = publishList(next);
  const before = head();
  await take();
  taken(sha, next);
  expect(data.commitParents(head())).toEqual([before]);
  expect(data.git(['diff', '--name-only', before, head()]).trim().split('\n')).toEqual([
    '.publisher/config.json',
    '.publisher/installed.json',
  ]);
  expect(readFileSync(join(root, 'summary.md'), 'utf8')).toContain('41 perks, 1 new, 0 gone');
  const after = head();
  await take();
  expect(head()).toBe(after);
  expect(log.at(-1)).toContain('is the newest');
});

it('does nothing for an unchanged list or a publisher that only simulates', async () => {
  const before = head();
  await take();
  expect(log).toEqual([expect.stringContaining('is the newest')]);
  publishList(list(41));
  writeFileSync(
    join(checkout, '.publisher/config.json'),
    json({ ...installed, publishWritesEnabled: false }),
  );
  await take();
  writeFileSync(join(checkout, '.publisher/config.json'), json(installed));
  vi.spyOn(publisherConfig, 'enabled', 'get').mockReturnValue(false);
  await take();
  expect(log).toHaveLength(1);
  expect(head()).toBe(before);
});

it('keeps the list when the newest commit does not follow the installed one', async () => {
  const other = generator.commit(undefined, generator.tree(generator.head('refs/heads/v2')!), 'x');
  generator.cas('refs/heads/v2', generator.head('refs/heads/v2'), other);
  await kept('does not follow the installed one');
});

it('keeps the list when its method does not give back what is installed', async () => {
  publishList(list(41));
  installed = { ...installed, facts: { ...(installed.facts as object), 1: { name: 'Edited' } } };
  const files = installedFiles(installed as ReturnType<typeof config>);
  commit(data, 'editor-data', {
    '.publisher/config.json': files['.publisher/config.json'].toString(),
  });
  writeFileSync(join(checkout, '.publisher/config.json'), files['.publisher/config.json']);
  await kept('"facts" of the installed list');
});

it('keeps the list when more than 5% of the perks are gone, or a file is broken', async () => {
  publishList(list(37));
  await kept('lacks too many perks (3 of 40)');
  publishList({ ...list(41), files: { ...list(41).files, categories: [] } });
  await kept('Generator category is missing');
  publishList({ ...list(41), files: { ...list(41).files, sandboxConflicts: null as never } });
  await kept('sandboxConflicts.json of item list');
  // Git's own message: the file cannot be fetched at all.
  commit(generator, 'v2', { 'templates/v2/sandboxConflicts.json': null });
  await kept("sandboxConflicts.json' does not exist in");
  const noIcon = list(41);
  delete (noIcon.files.items[41] as { icon?: string }).icon;
  publishList(noIcon);
  await kept('the new item list is incomplete');
  const next = list(38);
  const sha = publishList(next);
  await take();
  taken(sha, next);
});

/** `count` perks, of which `pointers` (from perk 11 on) are copies and `names` have a new name. */
function changed(count: number, pointers: number, names: number) {
  const value = list(
    count,
    Object.fromEntries(
      Array.from({ length: pointers }, (_, index) => [index + 11, { to: 1, kind: 'name' }]),
    ),
  );
  for (let hash = 1; hash <= names; hash++) {
    (value.files.items[hash] as { name: string }).name = `New ${hash}`;
    value.facts[hash]!.name = `New ${hash}`;
  }
  // Another type is not another name.
  if (names) {
    value.files.categories.push({ id: 'origin-trait', legacyType: 'Origin Trait' });
    for (let hash = 21; hash <= 30; hash++) {
      (value.files.items[hash] as { categoryId: string }).categoryId = 'origin-trait';
      value.facts[hash]!.type = 'Origin Trait';
    }
  }
  return value;
}
/** Installs a list with 40 perks and 10 pointers. */
async function installPointers() {
  const first = changed(40, 10, 0);
  installed = config(publishList(first), first);
  await take();
  newRun();
}
it.each<[string, Parameters<typeof changed>, Parameters<typeof changed>, string]>([
  [
    'pointers are gone',
    [40, 8, 0],
    [40, 7, 0],
    'the new item list lacks too many pointers (3 of 10)',
  ],
  [
    'perks are renamed',
    [40, 10, 2],
    [40, 10, 3],
    'the new item list renames too many perks (3 of 40)',
  ],
])('keeps the list when too many %s', async (_, below, above, reason) => {
  await installPointers();
  const base = head();
  publishList(changed(...above));
  await kept(reason);
  const next = changed(...below);
  const sha = publishList(next);
  await take();
  expect(data.commitParents(head())).toEqual([base]);
  taken(sha, next);
});

it('takes a list above the limits only when a person accepts it, and only past the limits', async () => {
  await installPointers();
  const next = changed(37, 0, 37);
  const sha = publishList(next);
  await kept(
    'lacks too many perks (3 of 40), and lacks too many pointers (10 of 10), and renames too many perks (37 of 37)',
  );
  commit(data, `publish-candidate/${opId}`, { [paths(opId).receipt]: '{}' });
  await kept('is not finished', true);
  commit(data, 'editor-data', recorded);
  await take(true);
  taken(sha, next);
});

const batch = (status: string) => ({
  'schedule/batches/01K95H00000000000000000002/batch.json': json({ status }),
});
const recorded = { [paths(opId).log]: json({ result: { status: 'done' } }) };
it.each<[string, () => void, () => void, string]>([
  [
    'a prepared publish',
    () => commit(data, `publish-candidate/${opId}`, { [paths(opId).receipt]: '{}' }),
    () => commit(data, 'editor-data', recorded),
    `publish ${opId} is not finished`,
  ],
  [
    'a publish that reached the apps without its record',
    () => commit(data, live, { [paths(opId).receipt]: '{}' }),
    () => commit(data, 'editor-data', recorded),
    `publish ${opId} is not finished`,
  ],
  [
    'a claimed batch',
    () => commit(data, 'editor-data', batch('publishing')),
    () => commit(data, 'editor-data', batch('scheduled')),
    'scheduled batch 01K95H00000000000000000002 is not finished',
  ],
  [
    'a half-finished comparison',
    () => commit(data, 'editor-data', { [`publish/impact-progress/2025-11/${opId}.json`]: '{}' }),
    () => commit(data, 'editor-data', { [`publish/impact-progress/2025-11/${opId}.json`]: null }),
    'comparison before a publish',
  ],
  [
    'a publish that was confirmed with the installed list',
    () =>
      commit(data, 'editor-data', {
        [paths(opId).request]: json({ payload: JSON.stringify({ impact: { opId, scope: 'a' } }) }),
      }),
    () =>
      commit(data, 'editor-data', {
        [paths(opId).request]: json({ payload: JSON.stringify({ impact: 'inspect' }) }),
      }),
    'was confirmed with the installed list',
  ],
])('waits for %s', async (_, begin, finish, reason) => {
  const next = list(41);
  const sha = publishList(next);
  begin();
  await kept(reason);
  finish();
  await take();
  taken(sha, next);
});

it('takes the list that arrives during a publish in the next run', async () => {
  const first = list(41);
  const sha = publishList(first);
  await take();
  taken(sha, first);
  // The publish of this run is prepared when the generator writes again.
  commit(data, `publish-candidate/${opId}`, { [paths(opId).receipt]: '{}' });
  const second = list(42);
  const newer = publishList(second);
  taken(sha, first);
  installed = config(sha, first);
  newRun();
  await kept('is not finished');
  commit(data, 'editor-data', recorded);
  newRun();
  await take();
  taken(newer, second);
});

/** Runs `act` once, when the first push reaches the data repository. */
function onFirstPush(act: string) {
  const hook = join(data.path, 'hooks/pre-receive');
  writeFileSync(
    hook,
    `#!/bin/sh\nunset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\nrm -f hooks/pre-receive\n${act}\n`,
    { mode: 0o755 },
  );
}
it('starts over on the new head when somebody saves in between', async () => {
  const next = list(41);
  const sha = publishList(next);
  const before = head();
  const save = data.commit(
    before,
    { ...data.tree(before), 'tooltips/1.json': data.writeBlob('{"saved":true}') },
    'Save',
  );
  onFirstPush(`git update-ref refs/heads/editor-data ${save}`);
  await take();
  taken(sha, next);
  expect(data.commitParents(head())).toEqual([save]);
  expect(stored('tooltips/1.json')).toBe('{"saved":true}');
});

/** Git runs `script` in place of its own command for the remote side; $1 is the repository. */
function remoteCommand(kind: 'receivepack' | 'uploadpack', script: string) {
  const file = join(root, `${kind}.sh`).replaceAll('\\', '/');
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  execFileSync('git', ['-C', checkout, 'config', `remote.origin.${kind}`, `sh '${file}'`]);
}
it('uses the new list when the push arrives, but its answer is lost', async () => {
  const next = list(41);
  const sha = publishList(next);
  const before = head();
  remoteCommand('receivepack', 'git-receive-pack "$1"; exit 1');
  // The first question after the push fails, too.
  const [pushed, failed] = ['pushed', 'failed'].map((name) =>
    join(root, name).replaceAll('\\', '/'),
  );
  writeFileSync(join(data.path, 'hooks/post-receive'), `#!/bin/sh\ntouch '${pushed}'\n`, {
    mode: 0o755,
  });
  remoteCommand(
    'uploadpack',
    `if [ -e '${pushed}' ] && [ ! -e '${failed}' ]; then touch '${failed}'; exit 1; fi\ngit-upload-pack "$1"`,
  );
  await take();
  expect(existsSync(failed!)).toBe(true);
  taken(sha, next);
  expect(data.commitParents(head())).toEqual([before]);
  expect(log.at(-1)).toContain('41 perks, 1 new');
});

it('says so when nobody can tell whether the push arrived', async () => {
  publishList(list(41));
  const pushed = join(root, 'pushed').replaceAll('\\', '/');
  remoteCommand('receivepack', `touch '${pushed}'; git-receive-pack "$1"; exit 1`);
  remoteCommand('uploadpack', `[ -e '${pushed}' ] && exit 1; git-upload-pack "$1"`);
  await take();
  expect(log.at(-1)).toContain('It is not known whether the item list was updated');
  expect(log.at(-1)).toContain('retry a scheduled batch that needs attention');
  expect(readFileSync(join(root, 'summary.md'), 'utf8')).toContain('It is not known');
  expect(readFileSync(join(checkout, '.publisher/config.json'), 'utf8')).toBe(json(installed));
});

it('keeps the list when too many grouped perks lost their facts', async () => {
  const group = {
    members: [1, 2],
    kind: 'S',
    basis: { name: 'Perk 1', categoryId: 'weapon-trait' },
    by: { id: '1', login: 'alice' },
    at: '2030-01-01T00:00:00.000Z',
  };
  commit(data, 'editor-data', {
    'config/alias-groups.json': json({ version: 1, groups: { 1: group }, rejected: {} }),
  });
  const next = list(41);
  delete (next.files.items[2] as { plugCategoryHash?: number }).plugCategoryHash;
  publishList(next);
  await kept('lacks 1 of 2 grouped perks');
});

it('stops when the publisher is installed again, or GitHub never accepts the push', async () => {
  publishList(list(41));
  const hook = join(data.path, 'hooks/pre-receive');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await kept('GitHub did not accept the new list');
  rmSync(hook);
  commit(data, 'editor-data', { '.publisher/publisher.mjs': '// another runtime\n' });
  await kept('the publisher was installed again');
});
