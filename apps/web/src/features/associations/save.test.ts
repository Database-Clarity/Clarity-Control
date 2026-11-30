import { afterEach, expect, it, vi } from 'vitest';
import { tooltipSchema } from '@clarity/core';
import { Fixture, makePrivateKey, tooltip } from '../../../../worker/test/fixture';
import { createDraftStore, useDraftStore } from '../../stores/drafts';
import { useDataStore } from '../../stores/data';
import { editorData } from '../../services/save/fixtures.testSupport';
import { permissionError, prepareChanges } from '../../services/save/pipeline';
import { acceptSaved } from '../../services/save/drafts';
import type { Drafts } from '../../services/draftStorage';

const initialDrafts = useDraftStore.getState();
const initialData = useDataStore.getState();
afterEach(() => {
  vi.unstubAllGlobals();
  useDraftStore.setState(initialDrafts, true);
  useDataStore.setState(initialData, true);
});

it('saves a kind-only draft against a historical numeric row, then reconciles it', async () => {
  const fixture = new Fixture(await makePrivateKey());
  const historical = { ...tooltip(), associated: [30, 20] };
  fixture.moveData({ 'tooltips/123.json': historical });
  const base = tooltipSchema.parse(historical);
  const classified = [
    { hash: 30, kind: 'key-context' as const },
    { hash: 20, kind: 'related' as const },
  ];
  const data = editorData();
  data.bundle.tooltips[base.hash] = base;
  const user = { id: 2, login: 'bob', role: 'editor' as const };
  let persisted: Drafts = {};
  const store = createDraftStore({
    read: async () => persisted,
    write: async (drafts) => {
      persisted = structuredClone(drafts);
    },
  });
  await store.getState().hydrate();
  store.getState().updateDraft(base, (next) => ({ ...next, associated: classified }));
  await store.getState().flush();
  const submitted = store.getState().drafts;
  const { base: draftBase, next } = submitted[base.hash];
  const changes = [{ hash: base.hash, base: draftBase, next }];
  const prepared = await prepareChanges(changes, user, data);
  expect(prepared[0].next.text).toEqual(base.text);
  expect(prepared[0].next.associated).toEqual(classified);
  expect(
    permissionError(changes, { id: 4, login: 'dan', role: 'translator', languages: ['de'] }),
  ).toContain('Other fields changed');

  const response = await fixture.request(
    '/save',
    'POST',
    { changes: prepared, message: 'Associate verbs' },
    2,
  );
  expect(response.status).toBe(200);
  const result = (await response.json()) as { commit: string; tooltips: unknown[] };
  const saved = result.tooltips.map((entry) => tooltipSchema.parse(entry));
  expect(saved[0].associated).toEqual(classified);
  expect(fixture.current()['tooltips/123.json']).toEqual(saved[0]);
  expect(persisted[123].next.associated).toEqual(classified);

  const retry = vi.fn();
  useDataStore.setState({ data });
  useDraftStore.setState({ drafts: submitted, hydrated: true, retry });
  acceptSaved(submitted, saved, result.commit);
  expect(useDraftStore.getState().drafts).toEqual({});
  expect(useDataStore.getState().data?.bundle.tooltips[123].associated).toEqual(classified);
  expect(retry).toHaveBeenCalledOnce();
});

vi.mock('../../services/save/validationWorker', () => ({
  requestSaveValidation: async (
    changes: import('../../services/api').Change[],
    data: import('../../stores/data').EditorData,
  ) => {
    const { validateChanges } = await import('../../services/save/validation');
    return validateChanges(changes, data);
  },
}));

it('prepares and saves a new Compendium-only record beside a written tooltip', async () => {
  const fixture = new Fixture(await makePrivateKey());
  const data = editorData();
  const linked = {
    hash: 125,
    text: {},
    associated: [],
    compendium: {
      gid: '1662574278',
      rowKey: 'Demo',
      snapshot: { plain: '', runs: [] },
      snapshotAt: '2026-10-02T00:00:00Z',
    },
  };
  const changes = [
    { hash: 125, base: null, next: linked },
    { hash: 123, base: tooltip(), next: tooltip('Updated') },
  ];
  const prepared = await prepareChanges(changes, { id: 2, login: 'bob', role: 'editor' }, data);
  const response = await fixture.request(
    '/save',
    'POST',
    { changes: prepared, message: 'Confirm links' },
    2,
  );
  expect(response.status).toBe(200);
  expect(fixture.current()['tooltips/125.json']).toMatchObject(linked);
  expect(fixture.current()['tooltips/123.json']).toMatchObject({
    text: { en: { text: 'Updated' } },
  });
  for (const role of ['trial', 'translator'] as const)
    expect(permissionError([changes[0]], { id: 3, login: 'test', role })).toBeTruthy();
});

it('blocks translation-only promotion of an empty saved record in the web save pipeline', async () => {
  const base = { ...tooltip(), text: {} };
  const data = editorData();
  data.bundle.tooltips[123] = base;
  const next = { ...base, text: { de: { ...tooltip().text.en!, text: 'Nur Deutsch' } } };
  const changes = [{ hash: 123, base, next }];
  const user = { id: 4, login: 'dan', role: 'translator' as const, languages: ['de' as const] };
  const { validateChanges } = await import('../../services/save/validation');
  expect(permissionError(changes, user)).toBeNull();
  expect(validateChanges(changes, data)).toContainEqual(
    expect.objectContaining({
      hash: 123,
      lang: 'en',
      severity: 'error',
      message: expect.stringContaining('Write English'),
    }),
  );
  await expect(prepareChanges(changes, user, data)).rejects.toThrow('Validation');
});

it.each([1, 2, 3].flatMap((hash) => [3, 4].map((id) => ({ hash, id }))))(
  'allows role $id to clear an assigned reserved library $hash through web preparation and Worker save',
  async ({ hash, id }) => {
    const fixture = new Fixture(await makePrivateKey());
    const language = id === 3 ? 'en' : 'de';
    const base = {
      ...tooltip(),
      hash,
      text: { [language]: { ...tooltip().text.en!, text: 'var unused = 1' } },
    };
    const next = { ...base, text: {} };
    fixture.moveData({ [`tooltips/${hash}.json`]: base });
    const data = editorData();
    data.bundle.tooltips[hash] = base;
    const user = {
      id,
      login: id === 3 ? 'carol' : 'dan',
      role: id === 3 ? ('trial' as const) : ('translator' as const),
      ...(id === 4 ? { languages: ['de' as const] } : {}),
    };
    const changes = [{ hash, base, next }];
    expect(permissionError(changes, user)).toBeNull();
    const prepared = await prepareChanges(changes, user, data);
    const response = await fixture.request(
      '/save',
      'POST',
      { changes: prepared, message: 'Clear unused library' },
      id,
    );
    expect(response.status).toBe(200);
    expect(fixture.current()[`tooltips/${hash}.json`]).toMatchObject({ hash, text: {} });
  },
);
it('still refuses clearing an unassigned reserved-library language', async () => {
  const fixture = new Fixture(await makePrivateKey());
  const base = {
    ...tooltip(),
    hash: 2,
    text: { en: { ...tooltip().text.en!, text: 'var unused = 1' } },
  };
  fixture.moveData({ 'tooltips/2.json': base });
  const changes = [{ hash: 2, base, next: { ...base, text: {} } }];
  expect(
    permissionError(changes, { id: 4, login: 'dan', role: 'translator', languages: ['de'] }),
  ).toBeTruthy();
  expect(
    (await fixture.request('/save', 'POST', { changes, message: 'Clear unassigned library' }, 4))
      .status,
  ).toBe(403);
  expect(fixture.commits).toHaveLength(0);
});
