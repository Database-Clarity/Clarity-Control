import { describe, expect, it } from 'vitest';
import type { Permissions } from '@clarity/core';
import { changeAccess, changeWorklistRoles, keepEdits, translatorAccess } from './permissions';

const initial: Permissions = { users: { 1: { login: 'owner', role: 'maintainer' } } };

it('cannot delete or demote the last maintainer', () => {
  expect(() => changeAccess(initial, '1', undefined)).toThrow('maintainer');
  expect(() => changeAccess(initial, '1', { login: 'owner', role: 'editor' })).toThrow(
    'maintainer',
  );
  expect(initial.users[1].role).toBe('maintainer');
});

it('allows edits/removal once another maintainer remains without mutating the input', () => {
  const next = changeAccess(initial, '2', { login: 'second', role: 'maintainer' });
  expect(changeAccess(next, '1', undefined).users).toEqual({
    2: { login: 'second', role: 'maintainer' },
  });
  expect(initial.users[2]).toBeUndefined();
  expect(
    changeAccess(next, '1', {
      login: 'owner',
      role: 'translator',
      languages: ['de', 'fr'],
    }).users[1].languages,
  ).toEqual(['de', 'fr']);
});

it('keeps the export partners map on every change (spec section 4)', () => {
  const partners = { 42: { login: 'partner', projects: ['dim'] } };
  const withPartners: Permissions = { ...initial, partners };
  const added = changeAccess(withPartners, '2', { login: 'second', role: 'editor' });
  expect(added.partners).toEqual(partners);
  expect(changeAccess(added, '2', undefined)).toEqual(withPartners);
  expect(changeAccess(initial, '2', { login: 'second', role: 'editor' })).not.toHaveProperty(
    'partners',
  );
});

it('keeps managed languages within the assigned ones (translation managers)', () => {
  const access = {
    login: 'erin',
    role: 'translator' as const,
    languages: ['de' as const, 'fr' as const],
    manages: ['de' as const],
  };
  expect(translatorAccess(access, ['de', 'fr'], ['de', 'fr'])).toEqual({
    ...access,
    manages: ['de', 'fr'],
  });
  // Unassigning a managed language drops it; an empty list is left out (the schema needs one).
  const plain = { login: access.login, role: access.role, languages: access.languages };
  expect(translatorAccess(access, ['fr'])).toEqual({ ...plain, languages: ['fr'] });
  const config = changeAccess(initial, '5', translatorAccess(access, ['fr']));
  expect(config.users[5]).toEqual({ ...plain, languages: ['fr'] });
});

it('counts unsaved people and built-in worklist changes, and stages worklist roles', async () => {
  const { changeCount, changeWorklistRoles, worklistRoles } = await import('./permissions');
  const team: Permissions = {
    users: {
      1: { login: 'owner', role: 'maintainer' },
      2: { login: 'ed', role: 'editor' },
    },
  };
  // A file without the block: editors (and maintainers) see both shared lists.
  expect(worklistRoles(team, 'drafts')).toEqual(['editor']);
  const edited = changeWorklistRoles(
    changeAccess(team, '2', { login: 'ed', role: 'trial' }),
    'parity',
    ['trial', 'editor'],
  );
  // Stored in role order, both lists written so the file says what the page showed.
  expect(edited.worklists).toEqual({ drafts: ['editor'], parity: ['editor', 'trial'] });
  expect(changeCount(team, edited)).toBe(2);
  // Ticking back to the default is no change.
  expect(changeCount(team, changeWorklistRoles(team, 'drafts', ['editor']))).toBe(0);
  // A removed and an added person both count.
  const swapped = changeAccess(changeAccess(team, '2', undefined), '3', {
    login: 'new',
    role: 'translator',
    languages: ['de'],
  });
  expect(changeCount(team, swapped)).toBe(2);
});

it('cannot stage Compendium parity for translators (shared schema)', async () => {
  const { changeWorklistRoles } = await import('./permissions');
  const team: Permissions = { users: { 1: { login: 'owner', role: 'maintainer' } } };
  expect(() => changeWorklistRoles(team, 'parity', ['translator'])).toThrow(
    'Translators cannot see Compendium parity',
  );
  expect(changeWorklistRoles(team, 'drafts', ['translator']).worklists?.drafts).toEqual([
    'translator',
  ]);
});

describe('keepEdits', () => {
  const base = {
    permissions: {
      users: {
        1: { login: 'boss', role: 'maintainer' as const },
        2: { login: 'ed', role: 'editor' as const },
        3: { login: 'co', role: 'maintainer' as const },
      },
    },
    grants: {},
  };
  const withUsers = (users: object, grants = {}) => ({
    permissions: { users: { ...base.permissions.users, ...users } } as Permissions,
    grants,
  });

  it('puts back added, changed, and granted people, and keeps what others added', () => {
    const mine = withUsers({ 4: { login: 'new', role: 'trial' } }, { 2: 'own-key', 4: 'own-key' });
    const theirs = withUsers({ 5: { login: 'other', role: 'trial' } }, { 5: 'own-key' });
    const { edited, dropped } = keepEdits(base, mine, theirs);
    expect(dropped).toEqual([]);
    expect(Object.keys(edited.permissions.users)).toEqual(['1', '2', '3', '4', '5']);
    expect(edited.grants).toEqual({ 2: 'own-key', 4: 'own-key', 5: 'own-key' });
  });
  it('never brings back a person someone else removed', () => {
    const mine = withUsers({ 2: { login: 'ed', role: 'trial' } });
    const theirs = withUsers({ 2: undefined });
    delete theirs.permissions.users[2];
    const { edited, dropped } = keepEdits(base, mine, theirs);
    expect(edited.permissions.users[2]).toBeUndefined();
    expect(dropped).toEqual(['ed']);
  });
  it('drops my edits when together they would leave no maintainer', () => {
    const mine = withUsers({ 1: { login: 'boss', role: 'trial' } });
    const theirs = withUsers({ 3: { login: 'co', role: 'trial' } });
    expect(keepEdits(base, mine, theirs)).toEqual({ edited: theirs, dropped: ['boss'] });
  });
  it('keeps a worklist change beside a change to the other worklist', () => {
    const mine = {
      ...base,
      permissions: changeWorklistRoles(base.permissions, 'parity', ['editor', 'trial']),
    };
    const theirs = { ...base, permissions: changeWorklistRoles(base.permissions, 'drafts', []) };
    const { edited, dropped } = keepEdits(base, mine, theirs);
    expect(dropped).toEqual([]);
    expect(edited.permissions.worklists).toEqual({ drafts: [], parity: ['editor', 'trial'] });
  });
});
