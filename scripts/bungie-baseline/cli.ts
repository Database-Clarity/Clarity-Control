// Stores today's game name and description in every saved tooltip with English text that lacks
// either, so Bungie drift can notice the next change. See README.md.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { assertTarget, planBaseline, sha256, type Files } from './plan.js';
import { outputs, type Facts } from './proof.js';

const branch = 'editor-data';
const generator = 'Database-Clarity/Description-data-generator';
const { values } = parseArgs({
  options: {
    data: { type: 'string' },
    out: { type: 'string' },
    write: { type: 'boolean', default: false },
    plan: { type: 'string' },
    'plan-sha': { type: 'string' },
    rehearsal: { type: 'string' },
  },
});
const need = (name: 'data' | 'out' | 'plan' | 'plan-sha') => {
  const value = values[name];
  if (!value) throw new Error(`Missing --${name}`);
  return value;
};
const data = resolve(need('data'));
const git = (...args: string[]) =>
  execFileSync('git', ['-C', data, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
const remoteRef = (remote: string, name: string) =>
  git('ls-remote', remote, `refs/heads/${name}`).split(/\s+/)[0]!;
const generatorHead = () => remoteRef(`https://github.com/${generator}.git`, 'v2');

/** Nobody saved since `head`: checked when planning, right before the commit, and before the push. */
function assertRemote(head: string) {
  const remote = remoteRef('origin', branch);
  if (remote !== head) throw new Error(`${branch} moved to ${remote}: plan again from a new clone`);
}
function assertClone(head: string) {
  const urls = (...args: string[]) =>
    git('remote', 'get-url', '--all', ...args, 'origin').split('\n');
  assertTarget([...urls(), ...urls('--push')], values.rehearsal);
  if (git('config', '--get', 'core.autocrlf') !== 'false')
    throw new Error('The clone must use core.autocrlf=false');
  if (git('rev-parse', '--abbrev-ref', 'HEAD') !== branch || git('rev-parse', 'HEAD') !== head)
    throw new Error(`The clone must be on ${branch} at ${head}`);
  if (git('status', '--porcelain', '--untracked-files=all')) throw new Error('Clone is not clean');
  assertRemote(head);
}

async function facts(sha: string): Promise<Facts> {
  const read = async (name: string) => {
    const url = `https://raw.githubusercontent.com/${generator}/${sha}/templates/v2/${name}.json`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response.json();
  };
  const [items, categories, aliases, sandboxConflicts] = await Promise.all(
    ['items', 'categories', 'aliases', 'sandboxConflicts'].map(read),
  );
  const config = (name: string) => {
    const path = `config/${name}.json`;
    return git('ls-files', path) ? JSON.parse(readFileSync(join(data, path), 'utf8')) : undefined;
  };
  return {
    items,
    categories,
    aliases,
    sandboxConflicts,
    groups: config('alias-groups'),
    pointers: config('sandbox-pointers'),
  };
}

/** The whole plan and its proof, from the clone and pinned game facts. Same inputs, same bytes. */
async function makePlan(head: string, generatorSha: string, at: string) {
  const files: Files = {};
  for (const name of readdirSync(join(data, 'tooltips')))
    files[`tooltips/${name}`] = readFileSync(join(data, 'tooltips', name), 'utf8');
  const game = await facts(generatorSha);
  const { changes, openDrift, skipped } = planBaseline(
    files,
    game.items as Parameters<typeof planBaseline>[1],
    at,
  );
  const after = { ...files };
  for (const change of changes) after[change.path] = change.after;
  const now = Date.parse(at);
  const unchanged = outputs(files, game, now);
  if (!isDeepStrictEqual(unchanged, outputs(after, game, now)))
    throw new Error('The baseline would change Review, translation states, or an output file');
  const record = {
    head,
    generatorSha,
    at,
    counts: {
      files: Object.keys(files).length,
      changed: changes.length,
      added: changes.filter(({ kind }) => kind === 'added').length,
      named: changes.filter(({ kind }) => kind === 'named').length,
    },
    openDrift,
    skipped,
    unchanged,
    changes: changes.map(({ path, kind, after }) => ({
      path,
      kind,
      before: sha256(files[path]!),
      after: sha256(after),
    })),
  };
  return { changes, record, bytes: `${JSON.stringify(record, null, 1)}\n` };
}

if (!values.write) {
  const out = resolve(need('out'));
  const head = git('rev-parse', 'HEAD');
  assertClone(head);
  const { record, bytes } = await makePlan(head, generatorHead(), new Date().toISOString());
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'plan.json'), bytes, { flag: 'wx' });
  console.log(JSON.stringify({ ...record, changes: undefined }, null, 1));
  console.log(`Dry run: nothing was written. Plan SHA-256 ${sha256(bytes)}`);
} else {
  const approved = readFileSync(need('plan'), 'utf8');
  if (sha256(approved) !== need('plan-sha')) throw new Error('This is not the approved plan');
  const { head, generatorSha, at } = JSON.parse(approved) as Record<string, string>;
  assertClone(head!);
  if (generatorHead() !== generatorSha) throw new Error('The game data moved: plan again');
  // A publisher from before names refuses every file that has one.
  if (
    !/bungieSnapshot: \w+\.object\(\{[^}]*\bname:/.test(
      git('show', `${head}:.publisher/publisher.mjs`),
    )
  )
    throw new Error('Install the publisher that reads snapshot names first');
  const { changes, bytes } = await makePlan(head!, generatorSha!, at!);
  if (bytes !== approved) throw new Error('The plan differs from the approved one');
  try {
    for (const { path, after } of changes) writeFileSync(join(data, path), after);
    git('add', '--', 'tooltips');
    const staged = git('diff', '--cached', '--raw', '--no-abbrev').split('\n');
    const blob = (text: string) =>
      createHash('sha1')
        .update(`blob ${Buffer.byteLength(text)}\0${text}`)
        .digest('hex');
    const wanted = changes.map(({ path, after }) => `${blob(after)} M\t${path}`).sort();
    if (!isDeepStrictEqual(staged.map((line) => line.split(' ').slice(3).join(' ')).sort(), wanted))
      throw new Error('The staged files differ from the plan');
    if (git('status', '--porcelain').split('\n').length !== changes.length)
      throw new Error('The clone has other changes');
    assertRemote(head!);
  } catch (error) {
    git('reset', '--hard', head!);
    throw error;
  }
  git(
    'commit',
    '-m',
    "Store today's game names and descriptions",
    '-m',
    `Adds a bungieSnapshot, or its name, to ${changes.length} tooltips with English text, from ` +
      `generator ${generatorSha}. No text, stamp, or output changes. Plan SHA-256 ${sha256(bytes)}.`,
  );
  assertRemote(head!);
  git('push', 'origin', `HEAD:refs/heads/${branch}`);
  console.log(`Pushed ${git('rev-parse', 'HEAD')}: ${changes.length} tooltips`);
}
