import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { enhancedPairPublishCapability } from '@clarity/core';
import { approvedPlan, exclusive, json, paths, planMerge, read, sha256 } from './plan';

const [command, checkout, ...args] = process.argv.slice(2);
if (!checkout) throw new Error('Supply an editor-data snapshot or isolated checkout');
const data = resolve(checkout);
const need = (index: number) => {
  if (!args[index]) throw new Error(`Missing argument ${index + 1} for ${command}`);
  return args[index];
};
const git = (...args: string[]) => execFileSync('git', ['-C', data, ...args], { encoding: 'utf8' });
const status = () => git('status', '--porcelain', '--untracked-files=all').trim();
const remote = () => git('ls-remote', 'origin', 'refs/heads/editor-data').trim().split(/\s+/)[0];
const head = () => git('rev-parse', 'HEAD').trim();
function frozen(expected: string, clean: boolean) {
  if (head() !== expected || remote() !== expected)
    throw new Error('Local or remote editor-data advanced. Re-plan from the new head');
  if (git('config', '--get', 'core.autocrlf').trim() !== 'false')
    throw new Error('The isolated checkout must use core.autocrlf=false');
  if (clean && status()) throw new Error('The isolated checkout has changes');
  const { capabilities } = JSON.parse(git('show', `${expected}:.publisher/PIN`));
  if (!Array.isArray(capabilities) || !capabilities.includes(enhancedPairPublishCapability))
    throw new Error('Install the publisher with enhanced-pair support before changing editor-data');
}

if (command === 'plan') {
  // plan <snapshot> <head> <census.json> <proposals.json> <out.json>
  const plan = planMerge(data, need(0), JSON.parse(read(need(1))), JSON.parse(read(need(2))));
  const bytes = json(plan);
  exclusive(need(3), bytes);
  console.log(`Plan ${plan.head} ${sha256(bytes)} (${plan.changes.length} English cells)`);
} else {
  // backup | apply | verify <checkout> <plan.json> <approved SHA-256> [backup dir]
  const plan = approvedPlan(need(0), need(1));
  const trackedBefore = (path: string) => git('show', `${plan.head}:${path}`);
  if (command === 'backup') {
    frozen(plan.head, true);
    const backup = resolve(need(2));
    for (const { path, before } of plan.changes) {
      if (trackedBefore(path) !== before || read(join(data, path)) !== before)
        throw new Error(`Backup source differs from the planned before-image in ${path}`);
      exclusive(join(backup, path), before);
    }
    exclusive(join(backup, 'HEAD'), `${plan.head}\n`);
  } else if (command === 'apply' || command === 'restore-test') {
    frozen(plan.head, true);
    const backup = resolve(need(2));
    if (read(join(backup, 'HEAD')).trim() !== plan.head) throw new Error('Backup head differs');
    const restore = plan.changes.map(({ path, before }) => {
      const bytes = read(join(backup, path));
      if (trackedBefore(path) !== bytes || read(join(data, path)) !== bytes || bytes !== before)
        throw new Error(`Backup differs from the pristine head in ${path}`);
      return { path, bytes };
    });
    const restoreFiles = (target: string) => {
      for (const { path, bytes } of restore) writeFileSync(join(target, path), bytes);
    };
    if (command === 'restore-test') {
      // Restore separately from the working tree and verify the restored files against Git.
      const target = resolve(need(3));
      for (const { path, after } of plan.changes) exclusive(join(target, path), after);
      restoreFiles(target);
      for (const { path } of restore)
        if (read(join(target, path)) !== trackedBefore(path))
          throw new Error(`Restored bytes differ in ${path}`);
    } else {
      try {
        for (const { path, after } of plan.changes) {
          writeFileSync(join(data, path), after);
          if (read(join(data, path)) !== after) throw new Error(`Write mismatch in ${path}`);
        }
        frozen(plan.head, false);
      } catch (error) {
        restoreFiles(data);
        if (status()) throw new Error('Restore left changes in the checkout', { cause: error });
        throw error;
      }
    }
  } else if (command === 'verify') {
    frozen(plan.head, false);
    const staged = git('diff', '--cached', '--name-only').trim().split(/\r?\n/);
    if (
      staged.sort().join() !== [...paths].sort().join() ||
      git('diff', '--name-only').trim() ||
      git('ls-files', '--others', '--exclude-standard').trim()
    )
      throw new Error('Stage exactly the four planned paths, with no other changes');
    for (const { path, before, after } of plan.changes)
      if (
        trackedBefore(path) !== before ||
        git('show', `:${path}`) !== after ||
        read(join(data, path)) !== after
      )
        throw new Error(`Staged data differs from the exact reviewed plan in ${path}`);
  } else {
    throw new Error('Use plan, backup, restore-test, apply, verify, or proof');
  }
  console.log(`${command} checked ${plan.changes.length} paths at ${plan.head}`);
}
