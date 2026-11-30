import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { permissionsSchema, visibleWorklists, type Permissions } from '@clarity/core';
import { config, Fixture, makePrivateKey } from './fixture.js';

vi.mock('../../../config/publisher.json', () => ({ default: { enabled: false } }));

/**
 * Built-in worklist visibility (PRODUCT "Team page design"): stored in the permissions file,
 * saved with the team's permissions, and reported per account by `/me`.
 */
let key: string;
let fixture: Fixture;
beforeAll(async () => {
  key = await makePrivateKey();
});
const logins: Record<number, string> = { 1: 'alice', 2: 'bob', 3: 'carol', 4: 'dan' };
const as = (id: number, path: string, method = 'GET', value?: unknown) =>
  fixture.request(path, method, value, id, logins[id]);
const me = async (id: number) => (await (await as(id, '/me')).json()).worklists;

beforeEach(() => {
  fixture = new Fixture(key);
});

describe('built-in worklist visibility', () => {
  it('uses the default for a file without the block: maintainers all, editors all three', async () => {
    expect(await me(1)).toEqual(['drafts', 'parity', 'trial-changes']);
    expect(await me(2)).toEqual(['drafts', 'parity', 'trial-changes']);
    expect(await me(3)).toEqual([]);
    expect(await me(4)).toEqual([]);
  });

  it('follows the stored roles; maintainers always see every list', async () => {
    const stored: Permissions = {
      ...config,
      worklists: { drafts: ['translator'], parity: ['trial'] },
    };
    fixture.moveData({ 'config/permissions.json': stored });
    expect(await me(1)).toEqual(['drafts', 'parity', 'trial-changes']);
    expect(await me(2)).toEqual(['trial-changes']);
    expect(await me(3)).toEqual(['parity']);
    expect(await me(4)).toEqual(['drafts']);
  });

  it('rejects granting Compendium parity to translators without changing permissions', async () => {
    const loaded = await (await as(1, '/permissions')).json();
    const refused = await as(1, '/permissions', 'PUT', {
      revision: loaded.revision,
      permissions: { ...loaded.permissions, worklists: { parity: ['translator'] } },
    });
    expect(refused.status).toBe(400);
    expect(fixture.current()['config/permissions.json']).toEqual(config);
    expect(await me(4)).toEqual([]);
  });

  it('saves the block with the permissions in one PUT, and refuses unknown roles', async () => {
    const loaded = await (await as(1, '/permissions')).json();
    const next = { ...loaded.permissions, worklists: { drafts: ['editor', 'trial'] } };
    const saved = await as(1, '/permissions', 'PUT', {
      revision: loaded.revision,
      permissions: next,
    });
    expect(saved.status).toBe(200);
    expect(permissionsSchema.parse(fixture.current()['config/permissions.json']).worklists).toEqual(
      { drafts: ['editor', 'trial'] },
    );
    expect(await me(3)).toEqual(['drafts']);

    const again = await (await as(1, '/permissions')).json();
    const refused = await as(1, '/permissions', 'PUT', {
      revision: again.revision,
      permissions: { ...again.permissions, worklists: { drafts: ['maintainer'] } },
    });
    expect(refused.status).toBe(400);
  });

  it('keeps stored visibility when an older client saves without the block', async () => {
    const stored: Permissions = { ...config, worklists: { drafts: ['trial'] } };
    fixture.moveData({ 'config/permissions.json': stored });
    const loaded = await (await as(1, '/permissions')).json();
    // An older web build: users edited, no `worklists` key at all.
    const old = {
      users: { ...loaded.permissions.users, 2: { login: 'bob', role: 'trial' } },
    };
    const saved = await as(1, '/permissions', 'PUT', {
      revision: loaded.revision,
      permissions: old,
    });
    expect(saved.status).toBe(200);
    const body = await saved.json();
    expect(body.permissions.worklists).toEqual({ drafts: ['trial'] });
    const file = permissionsSchema.parse(fixture.current()['config/permissions.json']);
    expect(file.worklists).toEqual({ drafts: ['trial'] });
    expect(file.users['2']).toEqual({ login: 'bob', role: 'trial' });
    // An explicit new value replaces it.
    const next = await as(1, '/permissions', 'PUT', {
      revision: body.revision,
      permissions: { ...body.permissions, worklists: { parity: ['editor'] } },
    });
    expect(next.status).toBe(200);
    expect(permissionsSchema.parse(fixture.current()['config/permissions.json']).worklists).toEqual(
      { parity: ['editor'] },
    );
  });

  it('refuses a stale revision and non-maintainers whatever the block says', async () => {
    const loaded = await (await as(1, '/permissions')).json();
    const withBlock = { ...loaded.permissions, worklists: { drafts: ['translator'] } };
    fixture.moveData({ 'config/permissions.json': { ...config, worklists: { drafts: [] } } });
    const stale = await as(1, '/permissions', 'PUT', {
      revision: loaded.revision,
      permissions: withBlock,
    });
    expect(stale.status).toBe(409);
    for (const id of [2, 3, 4]) {
      const refused = await as(id, '/permissions', 'PUT', {
        revision: loaded.revision,
        permissions: withBlock,
      });
      expect(refused.status).toBe(403);
    }
    expect(permissionsSchema.parse(fixture.current()['config/permissions.json']).worklists).toEqual(
      { drafts: [] },
    );
  });

  it('is never granted to an account outside the team', () => {
    expect(visibleWorklists(config, null)).toEqual([]);
    expect(visibleWorklists(config, 'partner')).toEqual([]);
  });
});
