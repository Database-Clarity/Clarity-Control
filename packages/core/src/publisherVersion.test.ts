import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { pinVersion, publisherVersion1Capabilities } from './publisherVersion.js';

// A names-only PIN from before the version (git show 756288840 template PIN); the live install
// (a7b4f31bb, runtime 2cf26961) lists the same 34 names.
const live = {
  sourceSha: '0de792f27cdbfbba018c31fc2840087575e5d9c2',
  sha256: '63974166934855b364347bc0964c52ca4127e7255a7f08eea4a68e7b9ba485b7',
  capabilities: [...publisherVersion1Capabilities],
};

it('reads the live names-only PIN as version 1, and the new PIN as version 4', () => {
  expect(publisherVersion1Capabilities).toHaveLength(34);
  expect(pinVersion(live)).toBe(1);
  expect(pinVersion({ ...live, capabilities: [...live.capabilities].reverse() })).toBe(1);
  expect(pinVersion({ ...live, capabilities: [...live.capabilities, 'futureName'] })).toBe(1);
  const pinUrl = new URL('../../../scripts/publisher/template/.publisher/PIN', import.meta.url);
  const template = JSON.parse(readFileSync(pinUrl, 'utf8'));
  expect(template.publisherVersion).toBe(4);
  expect(template.capabilities).toEqual(publisherVersion1Capabilities);
  expect(pinVersion(template)).toBe(4);
  expect(pinVersion({ publisherVersion: 1 })).toBe(1);
  expect(pinVersion({ publisherVersion: 2, capabilities: [] })).toBe(2);
});

it('reads an older names-only PIN as version 0, so every version 1 check still refuses it', () => {
  for (const name of publisherVersion1Capabilities)
    expect(pinVersion({ capabilities: live.capabilities.filter((other) => other !== name) })).toBe(
      0,
    );
  expect(pinVersion({ capabilities: ['elementTags', 'scheduledBatches'] })).toBe(0);
  expect(pinVersion({ capabilities: [] })).toBe(0);
  expect(pinVersion({})).toBe(0);
  expect(pinVersion(null)).toBe(0);
  expect(pinVersion(undefined)).toBe(0);
  expect(pinVersion('{"publisherVersion":1}')).toBe(0);
});

it('never falls back to the names when the version is present but invalid', () => {
  const invalid = [0, -1, 1.5, NaN, Infinity, -Infinity, '1', null, Number.MAX_SAFE_INTEGER + 1];
  for (const publisherVersion of invalid) expect(pinVersion({ ...live, publisherVersion })).toBe(0);
});
