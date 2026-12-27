/**
 * The first step of the publish job: takes the generator's newest item list into the installed
 * config, so that perks of a game update can be published without a new install. When it may not,
 * the installed list stays, the publish goes on, and the run's summary says why.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import publisherConfig from '../../config/publisher.json';
import {
  aliasGroupsPath,
  historicalCategoryKey,
  sandboxPointersPath,
} from '../../packages/core/src/index.js';
import { catalog } from '../../apps/worker/src/catalog.js';
import type { Env } from '../../apps/worker/src/types.js';
import { maxBuffer } from './childProcess.mjs';
import { appCredits } from './git.js';
import { completeFacts, installedFiles } from './installedConfig.js';
import type { PipelineConfig } from './pipeline.js';
import { Publisher, paths, type Options } from './publisher.js';

type List = Pick<Options, 'facts' | 'aliases' | 'sandboxConflicts'> &
  Required<Pick<Options, 'aliasFacts'>>;
/** A file of templates/v2 at a generator commit. */
type ReadFile = (sha: string, file: string) => string;

const generator = 'https://github.com/Database-Clarity/Description-data-generator.git';
const attempts = 3;
/** Why the installed list stays. */
export class ItemListKept extends Error {}
/** The push was sent, and GitHub cannot be asked what became of it. */
class ItemListUnknown extends Error {}

/** The server's own code turns a list into the publisher's facts; its downloads come from `read`. */
async function listAt(read: ReadFile, sha: string): Promise<List> {
  const part = (name: string) => {
    const bytes = read(sha, `${name}.json`);
    let value: unknown;
    try {
      value = JSON.parse(bytes);
    } catch {
      // Named below.
    }
    if (typeof value !== 'object' || value === null)
      throw new ItemListKept(`${name}.json of item list ${sha} cannot be read`);
    return value as never;
  };
  const list = {
    aliases: part('aliases'),
    sandboxConflicts: part('sandboxConflicts'),
    aliasFacts: { generatorSha: sha, items: part('items'), categories: part('categories') },
  };
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => new Response(read(sha, String(url).split('/').at(-1)!));
  try {
    const { facts } = await catalog(
      { GENERATOR_OWNER: 'x', GENERATOR_REPO: 'x', GENERATOR_BRANCH: sha } as Env,
      undefined,
      sha,
    );
    return { facts, ...list };
  } finally {
    globalThis.fetch = real;
  }
}

/**
 * Two spellings are equal for the publisher: old and new category ids, and an enhanced origin
 * flag that it adds itself.
 */
const plain = (list: List) => ({
  aliases: list.aliases,
  sandboxConflicts: list.sandboxConflicts,
  categories: list.aliasFacts.categories,
  facts: Object.entries(list.facts).map(([hash, fact]) => [
    hash,
    { ...fact, isEnhancedOrigin: undefined },
  ]),
  items: Object.entries(list.aliasFacts.items).map(([hash, item]) => [
    hash,
    { ...item, categoryId: historicalCategoryKey(item.categoryId) },
  ]),
});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The config's facts for item list `sha`. Refuses unless the same method gives exactly what is
 * installed from the installed commit, and the counts are within the limits: at most 5% of the
 * perks and 20% of the pointers are gone, and at most 5% of the perks have another name. Only a
 * person can accept counts above them (`accept`).
 */
export async function nextList(
  config: List & Pick<Options, 'generatorSha'>,
  sha: string,
  read: ReadFile,
  log: (line: string) => void,
  accept = false,
): Promise<List> {
  const old = config.generatorSha;
  const before = await listAt(read, old);
  const mine = plain(before);
  const installed = plain(config);
  for (const key of Object.keys(mine) as (keyof typeof mine)[])
    if (!same(mine[key], installed[key]))
      throw new ItemListKept(`"${key}" of the installed list ${old} does not come out the same`);
  const next = old === sha ? before : await listAt(read, sha);
  const changed = (a: object = {}, b: object = {}) => {
    const [from, to] = [a, b] as Record<string, unknown>[];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
      (key) => !same(from[key], to[key]),
    ).length;
  };
  const [from, to] = [before.aliasFacts.items, next.aliasFacts.items];
  const gone = Object.keys(from).filter((hash) => !to[hash]).length;
  log(
    `item list ${old.slice(0, 9)} -> ${sha.slice(0, 9)}: ${Object.keys(to).length} perks, ` +
      `${Object.keys(to).filter((hash) => !from[hash]).length} new, ${gone} gone, ` +
      `${changed(before.facts, next.facts)} with another name or type, ` +
      `${changed(before.aliases, next.aliases)} other pointers, ` +
      `${changed(before.sandboxConflicts, next.sandboxConflicts)} other conflicts`,
  );
  const both = Object.keys(from).filter((hash) => to[hash]);
  const pointers = Object.keys(before.aliases ?? {});
  const limits: [string, number, number, number][] = [
    ['lacks too many perks', gone, Object.keys(from).length, 0.05],
    [
      'lacks too many pointers',
      pointers.filter((hash) => !next.aliases?.[hash]).length,
      pointers.length,
      0.2,
    ],
    [
      'renames too many perks',
      both.filter((hash) => from[hash]!.name !== to[hash]!.name).length,
      both.length,
      0.05,
    ],
  ];
  const over = limits.filter(([, count, of, limit]) => count > of * limit);
  if (over.length && !accept)
    throw new ItemListKept(
      `the new item list ${over.map(([text, count, of]) => `${text} (${count} of ${of})`).join(', and ')}`,
    );
  return next;
}

const run = (args: string[], input?: Buffer, env = {}) =>
  execFileSync('git', args, {
    input,
    maxBuffer,
    timeout: 60_000,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
  })
    .toString()
    .trim();

/** Names the publish or batch that still needs the installed list, if there is one. */
function unfinished(
  git: (...args: string[]) => string,
  head: string,
  live: string,
  candidates: string[],
): string | undefined {
  const names = (commit: string, ...where: string[]) =>
    git('ls-tree', '-r', '--name-only', commit, '--', ...where)
      .split('\n')
      .filter(Boolean);
  const files = names(head, 'publish', 'schedule/batches');
  const logs = new Set(files.filter((path) => path.startsWith('publish/log/')));
  const open = [
    // Prepared, but not recorded: its receipt names the installed list.
    ...candidates.map((ref) => paths(ref.split('/').at(-1)!).log),
    ...names(live, '.publish/receipts').map((path) =>
      path.replace('.publish/receipts/', 'publish/log/'),
    ),
  ].find((log) => !logs.has(log));
  if (open) return `publish ${open.slice(-31, -5)} is not finished`;
  const impact = files.find((path) => /^publish\/impact-(progress|work)\//.test(path));
  if (impact) return 'the comparison before a publish is not finished';
  const read = (path: string) => JSON.parse(git('show', `${head}:${path}`));
  for (const path of files) {
    if (/^schedule\/batches\/[^/]+\/batch\.json$/.test(path) && read(path).status === 'publishing')
      return `scheduled batch ${path.split('/')[2]} is not finished`;
    // Somebody confirmed exactly what the installed list gives.
    if (
      /^publish\/requests\/[^/]+\.json$/.test(path) &&
      JSON.parse(read(path).payload)?.impact?.scope
    )
      return `publish ${path.slice(-31, -5)} was confirmed with the installed list`;
  }
}

async function take(
  cwd: string,
  config: PipelineConfig,
  temp: string,
  accept: boolean,
): Promise<string> {
  const git = (...args: string[]) => run(['-C', cwd, ...args]);
  const list = join(temp, 'list.git');
  run([
    'clone',
    '--bare',
    '--filter=blob:none',
    '--single-branch',
    '--no-tags',
    '--branch=v2',
    generator,
    list,
  ]);
  const newest = run(['--git-dir', list, 'rev-parse', 'refs/heads/v2']);
  try {
    run(['--git-dir', list, 'merge-base', '--is-ancestor', config.generatorSha, newest]);
  } catch (error) {
    if ((error as { status?: number }).status !== 1) throw error;
    throw new ItemListKept(`the newest list ${newest} does not follow the installed one`);
  }
  let summary = '';
  const next = await nextList(
    config as PipelineConfig & List,
    newest,
    (sha, file) => run(['--git-dir', list, 'show', `${sha}:templates/v2/${file}`]),
    (line) => (summary = line),
    accept,
  );
  const updated = { ...config, generatorSha: newest, ...next };
  if (!completeFacts(updated)) throw new ItemListKept('the new item list is incomplete');
  const files = Object.entries(installedFiles(updated));
  const entries = files.flatMap(([path, bytes]) => [
    '--cacheinfo',
    `100644,${run(['-C', cwd, 'hash-object', '-w', '--stdin'], bytes)},${path}`,
  ]);
  const installed = git('rev-parse', 'HEAD:.publisher');
  const depth = git('rev-parse', '--is-shallow-repository') === 'true' ? ['--depth=1'] : [];
  const { dataBranch, liveBranch } = config;
  const remote = (branch: string) => `refs/remotes/origin/${branch}`;
  let ours: string | undefined;
  for (let attempt = 0; ; attempt++) {
    const branches = [dataBranch, liveBranch].map((name) => `+refs/heads/${name}:${remote(name)}`);
    for (let failures = 0; ;)
      try {
        git('fetch', '--no-tags', ...depth, 'origin', ...branches);
        break;
      } catch (error) {
        // After a push, only GitHub knows which list the publisher has to run with.
        if (!ours) throw error;
        if (++failures === attempts)
          throw new ItemListUnknown('It is not known whether the item list was updated');
        await sleep(failures * 5_000);
      }
    const head = git('rev-parse', remote(dataBranch));
    const publisher = git('rev-parse', `${head}:.publisher`);
    // The answer to an earlier push may have been lost.
    if (publisher === ours) break;
    if (publisher !== installed)
      throw new ItemListKept('the publisher was installed again during this run');
    if (attempt === attempts) throw new ItemListKept('GitHub did not accept the new list');
    const candidates = git('ls-remote', '--refs', 'origin', 'refs/heads/publish-candidate/*');
    const open = unfinished(git, head, remote(liveBranch), candidates.split('\n').filter(Boolean));
    if (open) throw new ItemListKept(open);
    const stored = (path: string) =>
      git('ls-tree', head, '--', path) ? JSON.parse(git('show', `${head}:${path}`)) : undefined;
    // Every publish composes the pointers this way, and would stop on a list that does not fit.
    Publisher.aliasesAt(updated, stored(aliasGroupsPath), stored(sandboxPointersPath));
    const index = { GIT_INDEX_FILE: join(temp, 'index') };
    run(['-C', cwd, 'read-tree', head], undefined, index);
    run(['-C', cwd, 'update-index', '--add', ...entries], undefined, index);
    const tree = run(['-C', cwd, 'write-tree'], undefined, index);
    ours = git('rev-parse', `${tree}:.publisher`);
    const { author, committer } = appCredits;
    const message = `Take item list ${newest.slice(0, 9)}\n\n${summary}`;
    const commit = run(['-C', cwd, 'commit-tree', tree, '-p', head, '-m', message], undefined, {
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: committer.name,
      GIT_COMMITTER_EMAIL: committer.email,
    });
    try {
      git('push', 'origin', `${commit}:refs/heads/${dataBranch}`);
      break;
    } catch {
      // Somebody saved in between, or the answer was lost: look at the new head.
    }
  }
  // The publisher reads its config from this checkout.
  for (const [path, bytes] of files) writeFileSync(join(cwd, path), bytes);
  return summary;
}

export async function takeNewestList(checkout: string, accept = false): Promise<void> {
  const cwd = resolve(checkout);
  const temp = mkdtempSync(join(tmpdir(), 'publisher-item-list-'));
  const say = (line: string) => {
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${line}\n\n`);
  };
  try {
    const config: PipelineConfig = JSON.parse(
      readFileSync(join(cwd, '.publisher/config.json'), 'utf8'),
    );
    if (!publisherConfig.enabled || config.publishWritesEnabled !== true) return;
    const newest = run(['ls-remote', generator, 'refs/heads/v2']).split('\t')[0];
    if (newest === config.generatorSha) {
      console.log(`The item list ${newest.slice(0, 9)} is the newest.`);
      return;
    }
    const summary = await take(cwd, config, temp, accept);
    console.log(summary);
    say(`Took the newest ${summary}.`);
  } catch (error) {
    // A warning, not a failure: the publish goes on with the installed list.
    const reason = String(error instanceof ItemListKept ? error.message : error)
      .replace(/\s+/g, ' ')
      .slice(0, 400);
    const line =
      error instanceof ItemListUnknown
        ? `${error.message}. If a publish is refused in this run, publish again, and retry a scheduled batch that needs attention.`
        : `The item list was not updated, so new perks still wait: ${reason}`;
    console.log(`::warning::${line}`);
    say(line);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
