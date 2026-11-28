import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { proveConsumerBytes } from './consumer-proof.js';

const [data, inputs, planFile, asOf, output] = process.argv.slice(2);
if (!data || !inputs || !planFile || !asOf || !output)
  throw new Error(
    'Usage: proof.ts <editor-data archive> <pinned inputs> <plan.json> <ISO time> <new proof.json>',
  );
const plan = JSON.parse(readFileSync(planFile, 'utf8')) as {
  changes: { path: string; before: string; after: string }[];
};
for (const change of plan.changes) {
  if (!/^tooltips\/\d+\.json$/.test(change.path))
    throw new Error(`Unexpected change path: ${change.path}`);
  if (readFileSync(join(data, change.path), 'utf8') !== change.before)
    throw new Error(`${change.path}: before-image mismatch`);
}
const results = proveConsumerBytes(data, inputs, plan.changes, Date.parse(asOf));
writeFileSync(output, JSON.stringify(results, null, 2) + '\n', { flag: 'wx' });
const failed = Object.entries(results)
  .filter(([, result]) => !result.identical)
  .map(([name]) => name);
console.log(JSON.stringify({ checks: Object.keys(results), failed }));
if (failed.length) process.exitCode = 1;
