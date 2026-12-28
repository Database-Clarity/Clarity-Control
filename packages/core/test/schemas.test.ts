import { expect, test } from 'vitest';
import { langTextSchema, permissionsSchema, pushedSchema, tooltipSchema } from '../src/schemas.js';
import { tooltip } from './helpers.js';

test('minimal Tooltip has no manifest facts or silent unknown fields', () => {
  expect(tooltipSchema.parse(tooltip())).toEqual(tooltip());
  for (const extra of [{ name: 'manifest' }, { itemHash: 3 }, { text: { xx: {} } }]) {
    expect(tooltipSchema.safeParse({ ...tooltip(), ...extra }).success).toBe(false);
  }
});
test('historical numeric and unkinded entries remain Related and duplicate hashes are rejected', () => {
  expect(tooltipSchema.parse({
    ...tooltip(),
    associated: [9, { hash: 7 }, { hash: 8, kind: 'key-context' }],
  }).associated).toEqual([
    { hash: 9, kind: 'related' },
    { hash: 7, kind: 'related' },
    { hash: 8, kind: 'key-context' },
  ]);
  for (const associated of [[9, { hash: 9, kind: 'key-context' }], [{ hash: 9, kind: 'other' }]]) {
    expect(tooltipSchema.safeParse({ ...tooltip(), associated }).success).toBe(false);
  }
});
test('only English holds the record of its replaced revisions', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const cell = { text: 'Text', updatedAt: at, updatedBy: 'x', replaced: { [at]: at } };
  const plain = { text: 'Text', updatedAt: at, updatedBy: 'x' };
  expect(tooltipSchema.safeParse({ ...tooltip(), text: { en: cell, de: plain } }).success).toBe(true);
  expect(tooltipSchema.safeParse({ ...tooltip(), text: { en: plain, de: cell } }).success).toBe(false);
});
test('validates hashes, associations, timestamps, custom names and snapshots', () => {
  for (const patch of [{ hash: -1 }, { hash: 2 ** 32 }, { associated: [3, 3] }]) {
    expect(tooltipSchema.safeParse({ ...tooltip(), ...patch }).success).toBe(false);
  }
  expect(langTextSchema.safeParse({ text: '', updatedAt: 'yesterday', updatedBy: '' }).success).toBe(false);
  expect(tooltipSchema.parse({
    ...tooltip(),
    custom: { name: 'Verb', categoryId: 'verbs' },
    compendium: { gid: '123', rowKey: 'Perk', snapshot: { plain: '', runs: [] }, snapshotAt: '2026-01-01T00:00:00Z' },
    bungieSnapshot: { description: '', snapshotAt: '2026-01-01T00:00:00Z' },
  }).custom?.name).toBe('Verb');
  const named = { name: 'Perk', description: '', snapshotAt: '2026-01-01T00:00:00Z' };
  expect(tooltipSchema.parse({ ...tooltip(), bungieSnapshot: named }).bungieSnapshot).toEqual(named);
  expect(tooltipSchema.safeParse({
    ...tooltip(),
    compendium: { tab: 'Perks', key: 'Perk', column: 'Description', snapshot: '', snapshotAt: '2026-01-01T00:00:00Z' },
  }).success).toBe(false);
});
test('v2 rejects removed stat fields, including nested legacy stat trackers', () => {
  for (const extra of [
    { stats: {} }, { importStatsFrom: 1 }, { duration: [2] }, { activationCondition: 'On hit' },
    { legacy: { updateTracker: { descriptions: {}, stats: { lastUpdate: 0 } } } },
  ]) {
    expect(tooltipSchema.safeParse({ ...tooltip(), ...extra }).success).toBe(false);
  }
});
test('validates permissions and language restrictions', () => {
  expect(permissionsSchema.parse({
    users: { '123': { login: 'alice', role: 'translator', languages: ['de'] } },
  }).users['123'].languages).toEqual(['de']);
  for (const user of [
    { login: 'alice', role: 'admin' },
    { login: 'alice', role: 'translator', languages: ['xx'] },
    { login: '', role: 'editor' },
  ]) expect(permissionsSchema.safeParse({ users: { '123': user } }).success).toBe(false);
  expect(permissionsSchema.safeParse({ users: { alice: { login: 'alice', role: 'editor' } } }).success).toBe(false);
});
test('permissions accept files with and without the optional partners map', () => {
  const users = { '1': { login: 'alice', role: 'maintainer' as const } };
  expect(permissionsSchema.parse({ users })).toEqual({ users });
  const partners = { '42': { login: 'Partner', projects: ['dim', 'light-gg'] } };
  expect(permissionsSchema.parse({ users, partners })).toEqual({ users, partners });
  expect(permissionsSchema.parse({ users, partners: {} })).toEqual({ users, partners: {} });
  for (const bad of [
    { alice: { login: 'alice', projects: ['dim'] } },
    { '42': { login: 'p', projects: [] } },
    { '42': { login: 'p', projects: ['dim', 'dim'] } },
    { '42': { login: 'p', projects: ['../dim'] } },
    { '42': { login: 'p', projects: ['Dim'] } },
    { '42': { login: 'p', projects: ['dim'], role: 'maintainer' } },
    { '42': { login: '', projects: ['dim'] } },
  ])
    expect(permissionsSchema.safeParse({ users, partners: bad }).success).toBe(false);
  expect(permissionsSchema.safeParse({ users, extra: {} }).success).toBe(false);
});
test('pushed requires canonical hash keys and SHA-256 values', () => {
  expect(pushedSchema.parse({ '0': 'a'.repeat(64) })).toEqual({ '0': 'a'.repeat(64) });
  for (const value of [{ '01': 'a'.repeat(64) }, { '4294967296': 'a'.repeat(64) }, { '42': 'abc' }]) {
    expect(pushedSchema.safeParse(value).success).toBe(false);
  }
});
