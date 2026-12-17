// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from './auth';
import { useDataStore, type EditorData } from './data';
import { useGlobalIdentities } from './globalIdentities';
import { loadGlobalIdentities } from './globalEntries';
import { useDraftStore } from './drafts';
import { clearSavedOverlay } from './savedOverlay';
import { globalFixtureSnapshot } from '../../test/globals-entries-fixture';
import type { GlobalEntry } from '../services/globals';
import { globalDocument } from '@clarity/core';
import { newGlobalBase } from '../services/draftKeys';

const user = { id: 1, login: 'alice', role: 'editor' as const };
const head = 'a'.repeat(40);
const sync = { status: 'current' as const, causeIds: [], lastFailure: null, causeEntries: {} };
const [damage, title] = globalFixtureSnapshot.entries;

/** The editor data the tooltips load, carrying the publisher's globals catalogue. */
function editorData(
  entries: GlobalEntry[] | null,
  sourceCommit = head,
  generatedAt = new Date().toISOString(),
) {
  return {
    bundle: {
      sourceCommit,
      generatedAt,
      tooltips: {},
      permissions: { users: {} },
      pushed: {},
      ...(entries ? { globals: { entries, sync } } : { globals: null }),
    },
  } as unknown as EditorData;
}
const load = vi.fn();
function ready(entries: GlobalEntry[] | null, sourceCommit?: string, generatedAt?: string) {
  useDataStore.setState({ status: 'ready', data: editorData(entries, sourceCommit, generatedAt) });
}
function loading() {
  useDataStore.setState({ status: 'loading', data: null, error: null });
}
beforeEach(() => {
  useDataStore.setState({ status: 'idle', data: null, error: null, load });
});
afterEach(() => {
  useAuthStore.setState({ user: null, token: null, loading: false });
  useGlobalIdentities.setState({ identities: {}, status: 'idle', error: '' });
  load.mockReset();
  useDraftStore.setState({ drafts: {} });
  clearSavedOverlay();
});
const ids = () => Object.keys(useGlobalIdentities.getState().identities);

it('does not read the catalogue without an editing role', async () => {
  useAuthStore.setState({ user: null, token: null, loading: false });
  await loadGlobalIdentities();
  useAuthStore.setState({ user: { ...user, role: null }, token: 'reader' });
  await loadGlobalIdentities();
  expect(load).not.toHaveBeenCalled();
  expect(useGlobalIdentities.getState().status).toBe('idle');
});

it.each(['maintainer', 'editor', 'translator', 'trial'] as const)(
  'lists the whole bundle catalogue for %s without another load',
  async (role) => {
    useAuthStore.setState({ user: { ...user, role }, token: `bundle-${role}`, loading: false });
    ready([damage, title]);
    await loadGlobalIdentities();
    expect(useGlobalIdentities.getState().status).toBe('ready');
    expect(ids()).toEqual([damage.id, title.id]);
    expect(load).not.toHaveBeenCalled();
  },
);

it('starts the editor data load on a cold tab and lists globals once it lands', async () => {
  useAuthStore.setState({ user, token: 'cold', loading: false });
  load.mockImplementation(() => loading());
  const pending = loadGlobalIdentities();
  expect(load).toHaveBeenCalledTimes(1);
  expect(useGlobalIdentities.getState().status).toBe('loading');
  ready([damage]);
  await pending;
  expect(useGlobalIdentities.getState().status).toBe('ready');
  expect(ids()).toEqual([damage.id]);
});

it('clears saved bodies on sign-out and rejects a catalogue reply from that session', async () => {
  useAuthStore.setState({ user, token: 'alice', loading: false });
  loading();
  const old = loadGlobalIdentities();
  useGlobalIdentities.setState({
    identities: { g_damage0001: { kind: 'variables', name: 'Damage', definitions: { en: '15%' } } },
  });
  useAuthStore.setState({ user: null, token: null });
  expect(useGlobalIdentities.getState()).toMatchObject({ identities: {}, status: 'idle' });
  ready([damage, title]);
  await old;
  expect(useGlobalIdentities.getState()).toMatchObject({ identities: {}, status: 'idle' });
});

it('finishes the existing catalogue read when account languages refresh with the same token and role', async () => {
  useAuthStore.setState({ user, token: 'alice', loading: false });
  loading();
  const pending = loadGlobalIdentities();
  useAuthStore.setState({ user: { ...user, languages: ['fr'] } });
  await loadGlobalIdentities();
  expect(load).not.toHaveBeenCalled();
  ready([damage, title]);
  await pending;
  expect(useGlobalIdentities.getState().status).toBe('ready');
});

it('clears a pending catalogue when a role is removed without changing the token', async () => {
  useAuthStore.setState({ user, token: 'alice', loading: false });
  loading();
  const pending = loadGlobalIdentities();
  useAuthStore.setState({ user: { ...user, role: null } });
  ready([damage, title]);
  await pending;
  await loadGlobalIdentities();
  expect(useGlobalIdentities.getState()).toMatchObject({ status: 'idle', identities: {} });
});

it('lists the globals again after sign-out and sign-in with the same token', async () => {
  useAuthStore.setState({ user, token: 'returning', loading: false });
  ready([damage]);
  await loadGlobalIdentities();
  useAuthStore.setState({ user: null, token: null });
  ready([title]);
  useAuthStore.setState({ user, token: 'returning' });
  expect(ids()).toEqual([title.id]);
});

it('says the catalogue is unavailable when the bundle has none, keeps the last list, and recovers on Retry', async () => {
  useAuthStore.setState({ user, token: 'unavailable', loading: false });
  ready([damage, title]);
  await loadGlobalIdentities();
  const previous = useGlobalIdentities.getState().identities;
  ready(null);
  expect(useGlobalIdentities.getState()).toMatchObject({
    status: 'failed',
    error: 'The globals catalogue is unavailable. Refresh to try again.',
    identities: previous,
  });
  // Retry: the same bundle is never reread; the data loader's background refresh fetches anew.
  load.mockImplementation(async () => ready([title]));
  await loadGlobalIdentities(true);
  expect(load).toHaveBeenCalledWith({ background: true });
  expect(useGlobalIdentities.getState().status).toBe('ready');
  expect(ids()).toEqual([title.id]);
});

it('reloads again on Retry after a failed background reload instead of waiting', async () => {
  useAuthStore.setState({ user, token: 'reload-failed', loading: false });
  ready(null);
  await loadGlobalIdentities();
  // The data loader's reload fails: it keeps its data and reports an error.
  load.mockImplementationOnce(async () =>
    useDataStore.setState({ status: 'error', error: 'Bundle request failed' }),
  );
  await loadGlobalIdentities(true);
  expect(useGlobalIdentities.getState().status).toBe('failed');
  load.mockImplementationOnce(async () => ready([title]));
  await loadGlobalIdentities(true);
  expect(load).toHaveBeenCalledTimes(2);
  expect(useGlobalIdentities.getState().status).toBe('ready');
  expect(ids()).toEqual([title.id]);
});

it('keeps saying unavailable when the reloaded bundle still has no catalogue', async () => {
  useAuthStore.setState({ user, token: 'still-unavailable', loading: false });
  ready(null);
  await loadGlobalIdentities();
  expect(useGlobalIdentities.getState().status).toBe('failed');
  load.mockImplementation(async () => ready(null));
  await loadGlobalIdentities(true);
  await loadGlobalIdentities(true);
  expect(load).toHaveBeenCalledTimes(2);
  expect(useGlobalIdentities.getState()).toMatchObject({
    status: 'failed',
    error: 'The globals catalogue is unavailable. Refresh to try again.',
  });
});

it('turns a failed editor data load into an explicit failed state', async () => {
  useAuthStore.setState({ user, token: 'data-failure', loading: false });
  load.mockImplementation(() => loading());
  const pending = loadGlobalIdentities();
  useDataStore.setState({ status: 'error', error: 'Bundle request failed' });
  await pending;
  expect(useGlobalIdentities.getState()).toMatchObject({
    status: 'failed',
    error: 'Bundle request failed',
  });
});

it('lists drafts under their names, adds new globals, and stays as it is while a person types', async () => {
  useAuthStore.setState({ user, token: 'drafts', loading: false });
  ready([damage, title]);
  await loadGlobalIdentities();
  const base = globalDocument(damage);
  const renamed = { ...base, custom: { ...base.custom!, name: 'Harm' } };
  const created = { ...newGlobalBase(1), custom: { name: 'Perk', categoryId: 'globals' } };
  useDraftStore.setState({
    drafts: {
      [damage.id]: { base, next: renamed },
      g_created0001: { base: newGlobalBase(1), next: created },
    },
  });
  const names = () =>
    Object.values(useGlobalIdentities.getState().identities).map(({ name }) => name);
  expect(names()).toEqual([title.name, 'Harm', 'Perk']);
  const before = useGlobalIdentities.getState().identities;
  const typed = { ...renamed, text: { en: { ...renamed.text.en!, text: '20%' } } };
  useDraftStore.setState({ drafts: { ...useDraftStore.getState().drafts, [damage.id]: { base, next: typed } } });
  expect(useGlobalIdentities.getState().identities).toBe(before);
  useDraftStore.setState({ drafts: {} });
  expect(names()).toEqual([damage.name, title.name]);
});
