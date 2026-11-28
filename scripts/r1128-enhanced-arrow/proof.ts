import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../mult-write/rewrite.js';
import { proveConsumerBytes } from './consumer-proof.js';

const [mirror, data, inputs, planFile, pinsFile, output] = process.argv.slice(2);
if (!mirror || !data || !inputs || !planFile || !pinsFile || !output)
  throw new Error(
    'Usage: proof.ts <bare data mirror> <editor-data archive> <inputs> <plan.json> <pins.json> <new proof.json>',
  );
const pins = JSON.parse(readFileSync(pinsFile, 'utf8')) as {
  dataHead: string;
  testHead: string;
  catalogCommit: string;
  asOf: string;
  inputSha256: Record<string, string>;
};
for (const pin of [pins.dataHead, pins.testHead, pins.catalogCommit])
  if (!/^[a-f0-9]{40}$/.test(pin)) throw new Error('Expected a full commit SHA');
const now = Date.parse(pins.asOf);
if (!Number.isFinite(now) || new Date(now).toISOString() !== pins.asOf)
  throw new Error('Expected an ISO timestamp with milliseconds and UTC offset Z');
const git = (...args: string[]) =>
  execFileSync('git', [`--git-dir=${mirror}`, ...args], { maxBuffer: 32 * 1024 * 1024 });
for (const file of [
  'items.json',
  'categories.json',
  'aliases.json',
  'effective-aliases.json',
  'liveDescriptions.json',
]) {
  const source = readFileSync(join(inputs, file));
  if (sha256(source) !== pins.inputSha256[file]) throw new Error(`${file}: input digest mismatch`);
  if (file === 'liveDescriptions.json' && !source.equals(git('show', `${pins.testHead}:${file}`)))
    throw new Error('liveDescriptions.json: expected the pinned test-target blob');
}
for (const row of git('ls-tree', '-rz', pins.dataHead).toString().split('\0').filter(Boolean)) {
  const tab = row.indexOf('\t');
  const [, type, blob] = row.slice(0, tab).split(' ');
  const path = row.slice(tab + 1);
  if (type !== 'blob') throw new Error(`${path}: unexpected non-blob data entry`);
  const source = readFileSync(join(data, path));
  const actual = createHash('sha1').update(`blob ${source.length}\0`).update(source).digest('hex');
  if (actual !== blob) throw new Error(`${path}: archive differs from the pinned data tree`);
}
const planBytes = readFileSync(planFile);
const plan = JSON.parse(planBytes.toString('utf8')) as {
  changes: { path: string; before: string; after: string }[];
};
for (const change of plan.changes) {
  if (!/^tooltips\/\d+\.json$/.test(change.path))
    throw new Error(`Unexpected change path: ${change.path}`);
  if (readFileSync(join(data, change.path), 'utf8') !== change.before)
    throw new Error(`${change.path}: before-image mismatch`);
}
const outputs = proveConsumerBytes(data, inputs, plan.changes, now);
writeFileSync(
  output,
  JSON.stringify({ ...pins, planSha256: sha256(planBytes), outputs }, null, 2) + '\n',
  { flag: 'wx' },
);
const failed = Object.entries(outputs)
  .filter(([, result]) => !result.identical)
  .map(([name]) => name);
console.log(JSON.stringify({ checks: Object.keys(outputs), failed }));
if (failed.length) process.exitCode = 1;
