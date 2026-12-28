import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  globalAggregateHash,
  globalDocument,
  removedGlobalDocument,
  type GlobalRecord,
  type Tooltip,
} from '@clarity/core';
import { fixtureHead, globalFixtureSnapshot } from '../../../test/globals-entries-fixture';
import { useAuthStore } from '../../stores/auth';
import { applyGlobalToData, createConflictStore, useConflictStore } from '../../stores/conflicts';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { clearSavedOverlay } from '../../stores/savedOverlay';
import type { Change, Me } from '../api';
import { newGlobalBase } from '../draftKeys';
import type { SaveReceipt } from '../draftStorage';
import { libraryDrafts, savedGlobals } from '../globalDrafts';
import { setTranslationAge } from '../translationAge';
import { startGlobalDraftCarryOver } from './carryGlobalDrafts';
import { saveCurrent } from './currentSave';
import { useLateSaves } from './lateSaves';
import { editorData } from './fixtures.testSupport';
import { useSaveNotice } from './notice';
import { openDraftSaveReview } from './openReview';
import { permissionError } from './pipeline';
import { startSaveRecovery } from './recovery';
import { autoMessage, needsNewMark, refusalText, saveGroups, tooltipName } from './saveGroups';
import { useSaveState } from './state';
import { validateChanges } from './validation';

const read = vi.hoisted(() => vi.fn());
const write = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../draftStorage', async (actual) => ({
  ...(await actual<typeof import('../draftStorage')>()),
  readSaveReceipts: read,
  writeSaveReceipt: write,
}));
vi.mock('../apiAuth', async (original) => ({
  ...(await original<typeof import('../apiAuth')>()),
  endpoint: (path: string) => `https://worker.test${path}`,
  authorization: () => ({}),
  apiRequest: (path: string, init?: RequestInit) => fetch(`https://worker.test${path}`, init),
}));

const stamp = '2026-01-01T00:00:00Z';
const cell = (text: string) => ({ text, updatedAt: stamp, updatedBy: 'alice' });
const tooltip = (hash: number, text: string): Tooltip => ({
  hash,
  associated: [],
  text: { en: cell(text) },
});
const [damage, title] = globalFixtureSnapshot.entries as [GlobalRecord, GlobalRecord];
const document = globalDocument(damage);
const worded = (text: string, base: Tooltip = document): Tooltip => ({
  ...base,
  text: { ...base.text, en: cell(text) },
});
const named = (name: string, base: Tooltip = document): Tooltip => ({
  ...base,
  custom: { ...base.custom!, name },
});
const created = (kind: 'variables' | 'titles' | 'exports', name: string, text: string): Tooltip =>
  worded(text, named(name, { ...document, hash: globalAggregateHash(kind), text: {} }));
/** The record the server stores for a document. */
const stored = (id: string, next: Tooltip, revision = 'r2'): GlobalRecord => ({
  ...damage,
  id,
  kind: next.hash === 2 ? 'variables' : next.hash === 3 ? 'titles' : 'exports',
  name: next.custom!.name,
  revision,
  definitions: Object.fromEntries(
    Object.entries(next.text).map(([lang, { text }]) => [
      lang,
      { body: text, revision, updatedAt: stamp, updatedBy: 'alice' },
    ]),
  ),
});
const commit = 'c'.repeat(40);
const newId = 'g_created0001';

function loaded() {
  const fixture = editorData();
  return {
    ...fixture,
    bundle: {
      ...fixture.bundle,
      sourceCommit: fixtureHead(1),
      generatedAt: new Date().toISOString(),
      globals: { entries: globalFixtureSnapshot.entries } as never,
      tooltips: {
        2: { ...tooltip(2, 'var Damage = 15%'), text: { en: cell('var Damage = 15%'), fr: cell('var Damage = 15 %') } },
        3: tooltip(3, 'title Reload (\nReloads the weapon.\n)'),
        123: tooltip(123, 'Deals #Damage more.'),
        124: tooltip(124, 'Plain text.'),
      } as Record<string, Tooltip>,
    },
  };
}
let data = loaded();
const user = (role: NonNullable<Me['role']>, languages?: Me['languages']): Me => ({
  id: 1,
  login: 'alice',
  role,
  ...(languages && { languages }),
});

beforeEach(() => {
  data = loaded();
  useDataStore.setState({ status: 'ready', data });
  useAuthStore.setState({ user: user('maintainer'), token: 'alice', loading: false });
  useDraftStore.setState({
    drafts: {},
    hydrated: true,
    owner: '1',
    generation: 1,
    external: false,
    error: null,
    pending: 0,
    retry: () => undefined,
    flush: async () => undefined,
  });
  useConflictStore.setState({ scope: '1', sessions: {} });
});
afterEach(() => {
  setTranslationAge(false);
  useSaveState.getState().close();
  useSaveNotice.getState().dismiss();
  useAuthStore.setState({ user: null, token: null });
  clearSavedOverlay();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  read.mockReset();
  write.mockClear();
});

const errors = (changes: Change[]) =>
  validateChanges(changes, data).filter(({ severity }) => severity === 'error');
const globalChange = (id: string, base: Tooltip | null, next: Tooltip): Change => ({
  hash: next.hash,
  global: id,
  base,
  next,
});
const textChange = (hash: number, text: string): Change => ({
  hash,
  base: data.bundle.tooltips[hash]!,
  next: tooltip(hash, text),
});

describe('validation sees the whole save', () => {
  it('lets a tooltip use a global created in the same save, and refuses it without', () => {
    const use = textChange(124, 'import Perk from global\nAdds #Burst. <title Focus [Focus] />');
    const create = [
      globalChange(newId, null, created('variables', 'Burst', '30%')),
      globalChange('g_created0002', null, created('titles', 'Focus', 'Calms down.')),
      globalChange('g_created0003', null, created('exports', 'Perk', 'Perk text.')),
    ];
    const messages = (changes: Change[]) =>
      validateChanges(changes, data).map(({ severity, message }) => [severity, message]);
    expect(messages([use])).toEqual([
      ['error', 'Unresolved import "Perk" from global.'],
      ['warning', 'Unknown variable #Burst.'],
      ['warning', 'Unknown title "Focus".'],
    ]);
    expect(messages([use, ...create])).toEqual([]);
    // A draft that misses something it uses itself says so, and can still be saved.
    expect(
      messages([globalChange('g_created0003', null, created('exports', 'Perk', 'Uses #Nope.'))]),
    ).toEqual([['warning', 'Unknown variable #Nope.']]);
  });

  it('names what still uses a removed global, and accepts the removal once nothing does', () => {
    const removed = globalChange(damage.id, document, removedGlobalDocument(document, stamp));
    expect(errors([removed])).toEqual([
      expect.objectContaining({
        global: damage.id,
        message:
          'Damage is still used by "Perk" (123). Change them in this save, or keep the global.',
      }),
    ]);
    expect(errors([removed, textChange(123, 'Deals 15% more.')])).toEqual([]);
    const titled = globalChange(title.id, globalDocument(title), {
      ...worded('Uses #Damage', globalDocument(title)),
    });
    expect(errors([removed, titled, textChange(123, 'Plain.')])[0]!.message).toContain(
      'the global title "Reload"',
    );
  });

  it('asks the same before the English text of a global goes', () => {
    const rest = { ...document.text };
    delete rest.en;
    expect(errors([globalChange(damage.id, document, { ...document, text: rest })])[0]!.message)
      .toContain('still used by "Perk" (123)');
  });

  it('counts only English uses with the translation age rule, and never lets one translation go', () => {
    const only = (text: string, de: string) => ({
      ...tooltip(123, text),
      text: { en: cell(text), de: { ...cell(de), sourceUpdatedAt: cell('').updatedAt } },
    });
    const removed = globalChange(damage.id, document, removedGlobalDocument(document, stamp));
    const both = { ...document, text: { ...document.text, de: cell('15 %') } };
    const german = globalChange(damage.id, both, document);
    const messages = (change: Change) => errors([change]).map(({ message }) => message);

    data.bundle.tooltips[123] = only('Plain.', 'Mit #Damage.');
    const kept = ['Damage: only English can remove a global. Keep a text for de.'];
    // The older rule: any language holds the removal back.
    expect(messages(removed)).toHaveLength(1);
    expect(messages(german)).toEqual(kept);
    setTranslationAge(true);
    expect(messages(removed)).toEqual([]);
    expect(messages(german)).toEqual(kept);
    data.bundle.tooltips[123] = only('Deals #Damage more.', 'Text.');
    expect(messages(removed)).toHaveLength(1);
  });

  it('says that English removed an import, with the translation age rule', () => {
    const line = { kind: 'tooltip' as const, hash: 124, name: 'Info', removedAt: stamp, kept: {} };
    data.bundle.savedGlobals = [
      { ...damage, id: newId, kind: 'exports', name: 'Barrier', tombstone: { at: stamp, by: 'a' } },
    ];
    data.bundle.translationAge = { removedLines: [line], readers: {}, english: {}, usableUntil: {} };
    const text = 'import Barrier from global\nimport Info from 124\nimport Other from 124';
    const messages = () => errors([textChange(123, text)]).map(({ message }) => message);
    expect(messages()[0]).toBe('Unresolved import "Barrier" from global.');
    setTranslationAge(true);
    expect(messages()).toEqual([
      'This text uses Barrier, which was removed in English. Remove it from the text.',
      'This text uses Info, which was removed in English. Remove it from the text.',
      'Unresolved import "Other" from 124.',
    ]);
  });

  it('lets a translation follow a removal in English while another one still uses the line', () => {
    const line = 'export hidden Info (\nText\n)';
    const german = (hash: number, en: string, de: string): Tooltip => ({
      hash,
      associated: [],
      text: { en: cell(en), de: { ...cell(de), sourceUpdatedAt: stamp } },
    });
    const change = (next: Tooltip): Change => ({
      hash: next.hash,
      base: data.bundle.tooltips[next.hash]!,
      next,
    });
    const reader = 'Leser\nimport Info from 124';
    // English of 124 dropped the line. The removal need not be published yet.
    data.bundle.tooltips[124] = german(124, 'Source', `Quelle\n${line}`);
    data.bundle.tooltips[123] = german(123, 'Reader', reader);
    data.bundle.tooltips[125] = german(125, 'Other', 'Anderer');
    data.bundle.translationAge = { removedLines: [], readers: {}, english: {}, usableUntil: {} };
    const follows = change(german(124, 'Source', 'Quelle'));
    expect(errors([follows])[0]!.message).toContain('Unresolved import "Info" from 124.');
    setTranslationAge(true);
    expect(errors([follows])).toEqual([]);
    // Afterwards the reader can be edited, but nobody else can start to use the line.
    data.bundle.tooltips[124] = follows.next;
    data.bundle.globalsReviewImports = { 124: german(124, `Source\n${line}`, `Quelle\n${line}`) };
    expect(errors([change(german(123, 'Reader', `Neuer ${reader}`))])).toEqual([]);
    const removed = 'This text uses Info, which was removed in English. Remove it from the text.';
    const messages = (next: Tooltip) => errors([change(next)]).map(({ message }) => message);
    expect(messages(german(125, 'Other', 'Anderer\nimport Info from 124'))).toEqual([removed]);
    expect(messages(german(123, 'Reader\nimport Info from 124', reader))).toContain(removed);
    // A line that never existed is an error as before.
    data.bundle.tooltips[123] = german(123, 'Reader', 'Leser\nimport Nothing from 124');
    expect(messages(german(123, 'Reader', 'Neu\nimport Nothing from 124'))).toEqual([
      'Unresolved import "Nothing" from 124.',
    ]);
  });

  it('follows a rename through the texts of this save and the saved ones', () => {
    const rename = globalChange(damage.id, document, named('Harm'));
    expect(errors([rename])).toEqual([]);
    expect(errors([rename, textChange(124, 'New #Harm and old #Damage.')])).toEqual([]);
  });

  it('refuses a taken name, a name twice in one save, and an empty text', () => {
    const second = globalChange('g_created0002', null, created('variables', 'Burst', '2'));
    expect(
      errors([globalChange(newId, null, created('variables', 'Damage', '1'))])[0]!.message,
    ).toBe('Another global is already named Damage.');
    expect(
      errors([globalChange(newId, null, created('variables', 'Burst', '1')), second]).map(
        (issue) => issue.global,
      ),
    ).toEqual([newId, 'g_created0002']);
    expect(
      errors([globalChange(newId, null, created('titles', 'Blank', ''))])[0]!.message,
    ).toContain('write a text first');
  });

  it('refuses what a tooltip could not hold, and a variable that uses itself', () => {
    const issue = (text: string) =>
      errors([globalChange(newId, null, created('variables', 'Burst', text))])[0]?.message;
    expect(issue('5 #Burst')).toBe('Burst: a variable cannot use itself.');
    expect(issue('1.#{Damage}')).toMatch(/^Burst \(en\): /);
    expect(issue('import main from global')).toContain('Use a shared export by name');
    expect(issue('5 #Damage')).toBeUndefined();
  });

  it('keeps a removed or renamed name until that is published, and says so first', () => {
    const removedAt = { at: stamp, by: 'alice' };
    data.bundle.savedGlobals = [{ ...damage, tombstone: removedAt }, title];
    const create = globalChange(newId, null, created('variables', 'Damage', '1'));
    expect(errors([create])[0]!.message).toBe(
      'Damage was removed, but the removal is not published yet. Publish it in Review, or use another name.',
    );
    // Never published: free at once.
    data.bundle.globalsPending = [
      { id: damage.id, name: 'Damage', kind: 'variables', change: 'new' },
    ] as never;
    expect(errors([create])).toEqual([]);
  });

  it('keeps at most 200 new globals waiting for their first publication', () => {
    const waiting = Array.from({ length: 199 }, (_, n) =>
      stored(`g_waiting${String(n).padStart(4, '0')}`, created('variables', `W${n}`, '1')),
    );
    data.bundle.savedGlobals = [...globalFixtureSnapshot.entries, ...waiting];
    const create = (n: number) =>
      globalChange(`g_created${n}000`, null, created('variables', `New${n}`, '1'));
    expect(errors([create(1)])).toEqual([]);
    expect(errors([create(1), create(2)])).toEqual([
      expect.objectContaining({
        global: 'g_created2000',
        message:
          'New2: 200 new globals already wait to be published. Publish some in Review or remove some first.',
      }),
    ]);
  });

  it('does not let an old error elsewhere block an unrelated global', () => {
    data.bundle.tooltips[125] = tooltip(125, 'Uses #Missing and #Damage.');
    expect(errors([globalChange(damage.id, document, worded('20%'))])).toEqual([]);
  });

  it('keeps conflict markers out of a save', () => {
    const marked = worded('<<<<<<< mine\n20%\n=======\n25%\n>>>>>>> theirs');
    expect(errors([globalChange(damage.id, document, marked)])[0]).toMatchObject({
      global: damage.id,
      message: expect.stringContaining('unresolved conflict'),
    });
  });
});

describe('roles', () => {
  const create = globalChange(newId, null, created('variables', 'Burst', '1'));
  const edit = globalChange(damage.id, document, worded('20%'));
  const french = globalChange(damage.id, document, {
    ...document,
    text: { ...document.text, fr: cell('20 %') },
  });
  const rename = globalChange(damage.id, document, named('Harm'));
  const remove = globalChange(damage.id, document, removedGlobalDocument(document, stamp));
  it.each([
    ['maintainer', undefined, [true, true, true, true, true]],
    ['editor', undefined, [true, true, false, true, false]],
    ['editor', ['fr'], [true, true, true, true, false]],
    ['trial', undefined, [true, true, false, false, false]],
    ['translator', ['fr'], [false, false, true, false, false]],
    ['translator', ['de'], [false, false, false, false, false]],
  ] as const)('%s %s', (role, languages, allowed) => {
    const me = user(role, languages && [...languages]);
    expect(
      [create, edit, french, rename, remove].map((change) => !permissionError([change], me)),
    ).toEqual(allowed);
  });
});

it('lists globals in the Save popover as one group with the same kind of rows', () => {
  const changes = [
    globalChange(damage.id, document, worded('20%', named('Harm'))),
    globalChange(newId, null, created('titles', 'Focus', 'Calms.')),
    globalChange(title.id, globalDocument(title), removedGlobalDocument(globalDocument(title), stamp)),
  ];
  const groups = saveGroups(changes);
  expect(groups.map(({ title, rows }) => [title, rows.map(({ word }) => word)])).toEqual([
    ['Globals', ['Renamed from Damage', 'Text changed', 'New global', 'Removed']],
  ]);
  const nameOf = (key: number | string) =>
    tooltipName(key, data, changes.find((change) => change.global === key));
  expect(refusalText('Damage', 'Damage (de): English changed.')).toBe(
    'Damage (German): English changed.',
  );
  expect(refusalText('Damage', 'Damaged: not now.')).toBe('Damage: Damaged: not now.');
  expect(needsNewMark('English changed after you opened it. Compare, then mark it again')).toBe(true);
  expect(needsNewMark('The server had a problem.')).toBe(false);
  expect(autoMessage(groups, nameOf)).toBe('Updated 3 globals');
  expect(autoMessage(saveGroups(changes.slice(1, 2)), nameOf)).toBe('Updated global Focus');
});

it('shows a drafted global in previews, and a renamed one under both names', () => {
  const drafts = {
    [damage.id]: { base: document, next: worded('20%', named('Harm')) },
    [newId]: { base: newGlobalBase(3), next: created('titles', 'Focus', 'Calms.') },
  };
  const shown = libraryDrafts(data.bundle.tooltips, drafts);
  expect(Object.keys(shown).sort()).toEqual(['2', '3']);
  expect(shown[2]!.next.text.en!.text).toContain('var Harm = 20%');
  expect(shown[2]!.next.text.en!.text).toContain('var Damage = 20%');
  expect(shown[3]!.next.text.en!.text).toContain('Calms.');
  // Typing in a tooltip keeps the same documents.
  const typed = libraryDrafts(data.bundle.tooltips, {
    ...drafts,
    124: { base: tooltip(124, 'a'), next: tooltip(124, 'b') },
  });
  expect(typed[2]!.next).toBe(shown[2]!.next);
});

describe('one Save', () => {
  type Call = { path: string; body?: Record<string, never> };
  const calls: Call[] = [];
  /** Answers each request from `reply`, by path and body. */
  function serve(reply: (call: Call) => unknown) {
    calls.length = 0;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const call = {
        path: url.replace('https://worker.test', '').replace(/\?note=.*$/, ''),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      };
      calls.push(call);
      const answer = reply(call);
      return answer instanceof Response ? answer : Response.json(answer);
    });
  }
  const draft = (drafts: ReturnType<typeof useDraftStore.getState>['drafts']) =>
    useDraftStore.setState({ drafts });
  function save() {
    openDraftSaveReview();
    const review = useSaveState.getState().review!;
    return saveCurrent({
      prepared: review.changes,
      review,
      data: useDataStore.getState().data!,
      message: 'Save',
      noTranslationImpact: false,
      sameSession: () => true,
      accountChanged: () => false,
    });
  }
  const tooltipDraft = { base: tooltip(124, 'Plain text.'), next: tooltip(124, 'New text.') };

  it('sends tooltips and edited globals in one request and clears both drafts', async () => {
    draft({ 124: tooltipDraft, [damage.id]: { base: document, next: worded('20%') } });
    const entry = stored(damage.id, worded('20%'));
    serve(() => ({ commit, tooltips: [tooltipDraft.next], globals: [entry], savedAt: Date.now() }));
    // Earlier saves of these failed after their page had closed: they are answered now.
    const late = { at: 1, more: 0, browser: null, ended: 'changed' as const, reason: null };
    useLateSaves.setState({
      saves: [
        { ...late, id: 'both', keys: ['124', damage.id] },
        { ...late, id: 'other', keys: ['124', '9'] },
      ],
    });
    expect(await save()).toMatchObject({ kind: 'saved', commit });
    expect(useLateSaves.getState().saves).toMatchObject([{ id: 'other', keys: ['9'] }]);
    useLateSaves.setState({ saves: [] });
    expect(calls.pop()).toEqual({ path: '/save/seen', body: { ids: ['both'] } });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      path: '/save',
      body: { changes: [{ hash: 124 }], globals: [{ id: damage.id }] },
    });
    expect(useDraftStore.getState().drafts).toEqual({});
    const { bundle } = useDataStore.getState().data!;
    expect(bundle.tooltips[2]!.text.en!.text).toBe('var Damage = 20%');
    expect(savedGlobals(bundle).find(({ id }) => id === damage.id)).toEqual(entry);
  });

  it('sends a heavy tooltip with a global directly, and two of them through the staged route', async () => {
    // One text beyond the size of a part still goes in one request, as it does alone.
    const heavy = (hash: number) => {
      const base = tooltip(hash, 'A long text. '.repeat(400));
      return { base, next: { ...base, text: { en: cell(`${base.text.en!.text}!`) } } };
    };
    const global = { base: document, next: worded('20%') };
    const reply = { commit, savedAt: Date.now(), globals: [stored(damage.id, global.next)] };
    draft({ 124: heavy(124), [damage.id]: global });
    serve(() => ({ ...reply, tooltips: [heavy(124).next] }));
    expect(await save()).toMatchObject({ kind: 'saved' });
    expect(calls.map(({ path }) => path)).toEqual(['/save']);

    useSaveState.getState().close();
    draft({ 123: heavy(123), 124: heavy(124), [damage.id]: global });
    stage({ status: 'failed', error: 'Stop here.' });
    await save();
    // The last request says that the person has seen the failure.
    expect(calls.pop()!.path).toBe('/save/seen');
    expect(calls.every(({ path }) => path.startsWith('/save/stage'))).toBe(true);
  });

  it('keeps every draft when the server refuses one global, and names it', async () => {
    const drafts = { 124: tooltipDraft, [damage.id]: { base: document, next: worded('20%') } };
    draft(drafts);
    serve(() =>
      Response.json(
        { error: 'Damage: not now.', details: { global: damage.id } },
        { status: 422 },
      ),
    );
    expect(await save()).toMatchObject({
      kind: 'failed',
      error: 'Damage: not now',
      refused: damage.id,
    });
    expect(useDraftStore.getState().drafts).toEqual(drafts);
  });

  it('sends a translation marked as still correct with its global', async () => {
    const translationRevisions = { fr: { commit: fixtureHead(1), sourceUpdatedAt: stamp } };
    const drafts = { [damage.id]: { base: document, next: document, translationRevisions } };
    draft(drafts);
    const load = vi.fn();
    const original = useDataStore.getState().load;
    useDataStore.setState({ load });
    try {
      openDraftSaveReview();
      const [change] = useSaveState.getState().review!.changes;
      expect(saveGroups([change!])[0]!.rows).toMatchObject([
        { lang: 'fr', word: 'Marked as still correct' },
      ]);
      expect(permissionError([change!], user('translator', ['fr']))).toBeNull();
      expect(permissionError([change!], user('translator', ['de']))).toContain('cannot edit French');
      expect(permissionError([change!], user('editor'))).toContain('cannot edit French');

      // English changed meanwhile: refused, the draft stays, and the new English is loaded.
      serve(() =>
        Response.json(
          { error: 'Damage (fr): English changed.', details: { global: damage.id } },
          { status: 422 },
        ),
      );
      expect(await save()).toMatchObject({ kind: 'failed', refused: damage.id });
      expect(calls[0]!.body).toMatchObject({ globals: [{ id: damage.id, translationRevisions }] });
      expect(useDraftStore.getState().drafts).toEqual(drafts);
      expect(load).toHaveBeenCalledExactlyOnceWith({ background: true, fresh: true });

      useSaveState.getState().close();
      serve(() => ({ commit, tooltips: [], globals: [damage], savedAt: Date.now() }));
      expect(await save()).toMatchObject({ kind: 'saved' });
      expect(useDraftStore.getState().drafts).toEqual({});
    } finally {
      useDataStore.setState({ load: original });
    }
  });

  /** The staged route: parts, then the queue, then this outcome. */
  const stage = (outcome: unknown, files: Record<string, unknown> = {}) =>
    serve(({ path, body }) => {
      if (path.startsWith('https://raw')) return files[path.split(`/${commit}/`)[1]!];
      if (!body) return outcome;
      return 'digest' in body ? { queued: true } : { accepted: body.part };
    });

  it('sends names, new globals, and removals through the large-save route as one save', async () => {
    const next = created('variables', 'Burst', '30%');
    draft({
      124: tooltipDraft,
      [damage.id]: { base: document, next: named('Harm') },
      [newId]: { base: newGlobalBase(2), next },
    });
    stage(
      { status: 'saved', commit, savedAt: Date.now() },
      {
        'tooltips/124.json': tooltipDraft.next,
        [`globals/entries/${damage.id}.json`]: stored(damage.id, named('Harm')),
        [`globals/entries/${newId}.json`]: stored(newId, next),
      },
    );
    expect(await save()).toMatchObject({ kind: 'saved', commit });
    expect(calls.some(({ path }) => path === '/save')).toBe(false);
    const sent = JSON.parse(atob(calls[0]!.body!.content)) as { globals: unknown[] };
    expect(sent).toMatchObject({
      changes: [{ hash: 124 }],
      globals: expect.arrayContaining([
        expect.objectContaining({ id: damage.id }),
        // Nothing saved yet: no base.
        expect.objectContaining({ id: newId, base: null }),
      ]),
    });
    expect(useDraftStore.getState().drafts).toEqual({});
    const { tooltips } = useDataStore.getState().data!.bundle;
    expect(tooltips[123]!.text.en!.text).toBe('Deals #Harm more.');
    expect(tooltips[2]!.text.en!.text).toContain('var Burst = 30%');
  });

  it('follows the server when it asks for the large-save route', async () => {
    draft({ [damage.id]: { base: document, next: worded('20%') } });
    const entry = stored(damage.id, worded('20%'));
    serve(({ path, body }) => {
      if (path === '/save')
        return Response.json({ error: 'Stage it', details: { stage: true } }, { status: 409 });
      if (path.startsWith('https://raw')) return entry;
      if (!body) return { status: 'saved', commit, savedAt: Date.now() };
      return 'digest' in body ? { queued: true } : { accepted: body.part };
    });
    expect(await save()).toMatchObject({ kind: 'saved' });
    expect(useDraftStore.getState().drafts).toEqual({});
  });

  it('waits out the hourly limit and goes on by itself', async () => {
    vi.useFakeTimers();
    draft({ [damage.id]: { base: document, next: named('Harm') } });
    const retryAt = Date.now() + 90_000;
    let refused = 0;
    serve(({ path, body }) => {
      if (path.startsWith('https://raw')) return stored(damage.id, named('Harm'));
      if (!body) return { status: 'saved', commit, savedAt: Date.now() };
      if (Date.now() <= retryAt) {
        refused++;
        return Response.json({ error: 'Wait', details: { retryAt } }, { status: 429 });
      }
      return 'digest' in body ? { queued: true } : { accepted: body.part };
    });
    const saving = save();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(useSaveState.getState().progress).toMatchObject({ phase: 'waiting', retryAt });
    await vi.advanceTimersByTimeAsync(70_000);
    expect(await saving).toMatchObject({ kind: 'saved' });
    expect(refused).toBe(1);
  });

  it('tells which new global a second browser named first, and keeps the draft', async () => {
    const next = created('variables', 'Burst', '30%');
    draft({ [newId]: { base: newGlobalBase(2), next } });
    stage({
      status: 'failed',
      error: 'Another global is already named Burst.',
      details: { global: newId },
    });
    expect(await save()).toMatchObject({
      kind: 'failed',
      refused: newId,
      error: 'Another global is already named Burst',
    });
    expect(useDraftStore.getState().drafts[newId]!.next).toEqual(next);
  });

  it('forgets a large save once its refusal was shown, so the next visit does not repeat it', async () => {
    vi.stubGlobal('indexedDB', {});
    draft({ [newId]: { base: newGlobalBase(2), next: created('variables', 'Burst', '30%') } });
    stage({ status: 'failed', error: 'Not now.', details: { global: newId } });
    expect(await save()).toMatchObject({ kind: 'failed', refused: newId });
    const [owner, id, receipt] = write.mock.calls.at(-1) as unknown as [string, string, unknown];
    expect([owner, receipt]).toEqual(['1', undefined]);
    expect(write.mock.calls.filter((call) => (call as unknown[])[1] === id)).toHaveLength(2);
  });

  it('asks what became of an unanswered large save before it sends it again', async () => {
    draft({ [damage.id]: { base: document, next: named('Harm') } });
    openDraftSaveReview();
    const review = useSaveState.getState().review!;
    const again = () =>
      saveCurrent({
        prepared: review.changes,
        review,
        data: useDataStore.getState().data!,
        message: 'Save',
        noTranslationImpact: false,
        sameSession: () => true,
        accountChanged: () => false,
      });
    let landed = false;
    serve(({ path, body }) => {
      if (path.startsWith('https://raw')) return stored(damage.id, named('Harm'));
      if (body) return 'digest' in body ? { queued: true } : { accepted: body.part };
      if (!landed) throw new TypeError('Failed to fetch');
      return { status: 'saved', commit, savedAt: Date.now() };
    });
    expect(await again()).toMatchObject({ kind: 'failed' });
    const sent = calls.filter(({ body }) => body).length;
    landed = true;
    expect(await again()).toMatchObject({ kind: 'saved', commit });
    // Nothing sent again: the rename landed, and its base is no longer the saved name.
    expect(calls.filter(({ body }) => body)).toHaveLength(sent);
    expect(useDraftStore.getState().drafts).toEqual({});
  });

  it('clears the one stored receipt when Retry learns the unanswered save was refused', async () => {
    vi.stubGlobal('indexedDB', {});
    const receipts = new Map<string, unknown>();
    write.mockImplementation(async (...args: unknown[]) => {
      const [, id, receipt] = args as [string, string, unknown?];
      if (receipt) receipts.set(id, receipt);
      else receipts.delete(id);
    });
    draft({ [damage.id]: { base: document, next: named('Harm') } });
    openDraftSaveReview();
    const review = useSaveState.getState().review!;
    const again = () =>
      saveCurrent({
        prepared: review.changes,
        review,
        data: useDataStore.getState().data!,
        message: 'Save',
        noTranslationImpact: false,
        sameSession: () => true,
        accountChanged: () => false,
      });
    let answered = false;
    serve(({ path, body }) => {
      if (path.startsWith('https://raw')) return stored(damage.id, named('Harm'));
      if (body) return 'digest' in body ? { queued: true } : { accepted: body.part };
      if (!answered) throw new TypeError('Failed to fetch');
      return { status: 'failed', error: 'Not now.', details: { global: damage.id } };
    });
    expect(await again()).toMatchObject({ kind: 'failed' });
    expect(receipts.size).toBe(1);
    answered = true;
    expect(await again()).toMatchObject({ kind: 'failed', refused: damage.id });
    expect(receipts.size).toBe(0);
    write.mockImplementation(async () => {});
  });

  it('renames a draft edited during the save first, so only that edit is left', async () => {
    const before = tooltip(123, 'Deals #Damage more.');
    draft({
      123: { base: before, next: tooltip(123, 'Deals #Damage more!') },
      [damage.id]: { base: document, next: named('Harm') },
    });
    stage(
      { status: 'saved', commit, savedAt: Date.now() },
      {
        'tooltips/123.json': tooltip(123, 'Deals #Harm more!'),
        [`globals/entries/${damage.id}.json`]: stored(damage.id, named('Harm')),
      },
    );
    const saving = save();
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    useDraftStore.setState(({ drafts }) => ({
      drafts: { ...drafts, 123: { base: before, next: tooltip(123, 'Deals #Damage more!!') } },
    }));
    expect(await saving).toMatchObject({ kind: 'saved' });
    expect(useDraftStore.getState().drafts[123]).toMatchObject({
      base: tooltip(123, 'Deals #Harm more!'),
      next: tooltip(123, 'Deals #Harm more!!'),
    });
  });

  it('stops before the save lands when another tab discarded one of its drafts meanwhile', async () => {
    draft({
      123: { base: tooltip(123, 'Before'), next: tooltip(123, 'Given up') },
      [damage.id]: { base: document, next: named('Harm') },
    });
    stage({ status: 'saved', commit, savedAt: Date.now() }, {});
    const saving = save();
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(0));
    useDraftStore.setState(({ drafts: { [damage.id]: kept } }) => ({
      drafts: { [damage.id]: kept! },
    }));
    expect(await saving).toMatchObject({
      kind: 'failed',
      error: expect.stringContaining('changed or discarded in another tab'),
    });
    expect(calls.some(({ body }) => body && 'digest' in body)).toBe(false);
  });

  it('opens the conflicts the publisher recorded', async () => {
    draft({ [damage.id]: { base: document, next: named('Harm') } });
    const theirs = named('Pain');
    const conflict = {
      hash: 2,
      id: damage.id,
      entry: stored(damage.id, theirs),
      base: document,
      head: theirs,
      next: named('Harm'),
      fields: ['custom'],
    };
    serve(({ path, body }) => {
      if (path.startsWith('https://raw')) return { conflicts: [], globalConflicts: [conflict] };
      if (!body) return { status: 'conflicts', head: commit };
      return 'digest' in body ? { queued: true } : { accepted: body.part };
    });
    expect(await save()).toMatchObject({
      kind: 'conflicts',
      result: { conflicts: [{ global: damage.id, head: theirs, entry: conflict.entry }] },
    });
  });
});

describe('conflicts of a global', () => {
  const memory = new Map<string, string>();
  const storage = {
    get length() {
      return memory.size;
    },
    key: (index: number) => [...memory.keys()][index] ?? null,
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  };
  let store = useConflictStore;
  beforeEach(() => {
    memory.clear();
    store = createConflictStore({
      drafts: useDraftStore,
      storage: () => storage,
      applyHead: () => {},
      applyGlobal: applyGlobalToData,
    });
    store.setState({ scope: '1', sessions: {} });
  });
  const begin = (mine: Tooltip, entry: GlobalRecord | null, head: Tooltip | null, fields: string[]) => {
    useDraftStore.setState({ drafts: { [damage.id]: { base: document, next: mine } } });
    return store.getState().begin([
      { hash: 2, global: damage.id, entry, base: document, head, next: mine, fields },
    ]);
  };
  const draft = () => useDraftStore.getState().drafts[damage.id];

  it('writes both texts into the draft, shows theirs as saved, and keeps it across a reload', () => {
    const theirs = worded('25%');
    expect(begin(worded('20%'), stored(damage.id, theirs), theirs, ['text.en'])).toMatchObject({
      tooltips: 1,
      globals: 1,
      markers: 1,
    });
    expect(draft()!.next.text.en!.text).toMatch(/<<<<<<<[\s\S]*20%[\s\S]*25%[\s\S]*>>>>>>>/);
    expect(useDataStore.getState().data!.bundle.tooltips[2]!.text.en!.text).toBe(
      'var Damage = 25%',
    );
    expect([...memory.keys()]).toEqual([`clarity-conflicts:v2:1:${damage.id}`]);
  });

  it('asks which name to keep', () => {
    const theirs = named('Pain');
    begin(named('Harm'), stored(damage.id, theirs), theirs, ['custom']);
    expect(store.getState().sessions[damage.id]!.rows).toEqual({ custom: null });
    store.getState().choose(damage.id, 'custom', 'mine');
    expect(draft()!.next.custom!.name).toBe('Harm');
    expect(draft()!.base.custom!.name).toBe('Pain');
  });

  const gone = (): GlobalRecord => ({
    ...damage,
    definitions: {},
    tombstone: { by: 'bob', at: stamp } as GlobalRecord['tombstone'],
  });
  it('keeps mine as a new global when it was removed meanwhile', () => {
    begin(worded('20%'), gone(), null, ['$exists']);
    const moved = store.getState().choose(damage.id, '$exists', 'mine')!;
    expect(moved).toMatch(/^g_/);
    expect(moved).not.toBe(damage.id);
    expect(draft()).toBeUndefined();
    const { base, next } = useDraftStore.getState().drafts[moved]!;
    expect(base).toEqual(newGlobalBase(2));
    expect(next).toMatchObject({ custom: { name: 'Damage' }, text: { en: { text: '20%' } } });
    expect(store.getState().sessions).toEqual({});
  });
  it('lets the draft go when the removal is accepted', () => {
    begin(worded('20%'), gone(), null, ['$exists']);
    expect(store.getState().choose(damage.id, '$exists', 'theirs')).toBeUndefined();
    expect(useDraftStore.getState().drafts).toEqual({});
  });
});

describe('a large save whose page closed', () => {
  let stop = () => {};
  afterEach(() => stop());
  const sent = { base: document, next: named('Harm') };
  async function reopen(outcome: unknown, files: Record<string, unknown> = {}, drafts = { [damage.id]: sent }) {
    vi.stubGlobal('indexedDB', {});
    const receipt: SaveReceipt = {
      id: 'one',
      at: Date.now(),
      stageId: 'stage',
      confirmed: false,
      tooltips: [],
      submitted: { [damage.id]: sent },
    };
    read.mockResolvedValue([receipt]);
    vi.stubGlobal('fetch', async (url: string) =>
      Response.json(
        url.startsWith('https://worker.test')
          ? outcome
          : files[url.split(`/${commit}/`)[1]!.replace(/.*conflicts.*/, 'conflicts')],
      ),
    );
    useDraftStore.setState({ drafts });
    stop = startSaveRecovery();
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    await Promise.resolve();
  }

  it('says on the next visit why it did not land, and keeps the draft', async () => {
    await reopen({
      status: 'failed',
      error: 'Another global is already named Harm.',
      details: { global: damage.id },
    });
    expect(useSaveNotice.getState().notice).toBe(
      'Your last large save did not land. Harm: Another global is already named Harm. The drafts were kept: review and save again.',
    );
    expect(useDraftStore.getState().drafts[damage.id]).toEqual(sent);
  });

  it('opens its conflicts, but never over a draft changed since', async () => {
    const theirs = named('Pain');
    const conflicts = {
      conflicts: [],
      globalConflicts: [
        {
          hash: 2,
          id: damage.id,
          entry: stored(damage.id, theirs),
          base: document,
          head: theirs,
          next: sent.next,
          fields: ['custom'],
        },
      ],
    };
    const outcome = { status: 'conflicts', head: commit };
    await reopen(outcome, { conflicts }, { [damage.id]: { base: document, next: named('Newer') } });
    expect(useConflictStore.getState().sessions).toEqual({});
    stop();
    write.mockClear();
    useDraftStore.setState({ generation: 2 });
    await reopen(outcome, { conflicts });
    await vi.waitFor(() =>
      expect(useSaveNotice.getState().notice).toContain('1 global changed on the server meanwhile'),
    );
    expect(useConflictStore.getState().sessions[damage.id]!.rows).toEqual({ custom: null });
  });

  it('keeps a mark as still correct until the saved translation has it', async () => {
    const mark = {
      base: document,
      next: document,
      translationRevisions: { fr: { commit, sourceUpdatedAt: stamp } },
    };
    const receipt = {
      id: 'one',
      at: Date.now(),
      confirmed: false,
      tooltips: [],
      submitted: { [damage.id]: mark },
    } as SaveReceipt;
    vi.stubGlobal('indexedDB', {});
    read.mockResolvedValue([receipt]);
    useDraftStore.setState({ drafts: { [damage.id]: mark } });
    stop = startSaveRecovery();
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done));
    expect(useDraftStore.getState().drafts[damage.id]).toEqual(mark);
    const landed = structuredClone(damage);
    landed.definitions.fr!.sourceUpdatedAt = stamp;
    useDataStore.setState({
      data: { ...data, bundle: { ...data.bundle, globals: { entries: [landed, title] } as never } },
    });
    await vi.waitFor(() => expect(useDraftStore.getState().drafts).toEqual({}));
  });

  it('clears the draft once the save landed', async () => {
    await reopen(
      { status: 'saved', commit, savedAt: Date.now() },
      { [`globals/entries/${damage.id}.json`]: stored(damage.id, named('Harm')) },
    );
    await vi.waitFor(() => expect(useDraftStore.getState().drafts).toEqual({}));
    expect(useDataStore.getState().data!.bundle.tooltips[123]!.text.en!.text).toBe(
      'Deals #Harm more.',
    );
  });
});

describe('drafts from before globals shared the Save', () => {
  const old = new Map<string, string>();
  let stop = () => {};
  beforeEach(() => {
    old.clear();
    vi.stubGlobal('localStorage', {
      get length() {
        return old.size;
      },
      key: (index: number) => [...old.keys()][index] ?? null,
      getItem: (key: string) => old.get(key) ?? null,
      setItem: (key: string, value: string) => void old.set(key, value),
      removeItem: (key: string) => void old.delete(key),
    });
  });
  afterEach(() => stop());
  const put = (id: string, lang: string, body: string, revision: string, login = 'alice') =>
    old.set(`clarity:global-draft:${login}:${id}:${lang}`, JSON.stringify({ body, revision }));
  const keys = () => [...old.keys()].filter((key) => key.startsWith('clarity:global-draft'));
  const carry = async () => {
    stop = startGlobalDraftCarryOver();
    await vi.waitFor(() => {});
    await new Promise((resolve) => setTimeout(resolve));
  };

  it('moves each account its own drafts once, in every language', async () => {
    put(damage.id, 'en', '20%', 'r1');
    put(damage.id, 'de', '20 %', 'r1');
    put(title.id, 'en', 'Mine', 'r1', 'bob');
    await carry();
    const { drafts } = useDraftStore.getState();
    expect(Object.keys(drafts)).toEqual([damage.id]);
    expect(drafts[damage.id]!.next.text).toMatchObject({
      en: { text: '20%', updatedBy: 'alice' },
      de: { text: '20 %' },
    });
    expect(drafts[damage.id]!.base).toEqual(document);
    expect(keys()).toEqual([`clarity:global-draft:bob:${title.id}:en`]);
  });

  it('opens a draft of text saved again since as a conflict', async () => {
    put(damage.id, 'en', '20%', 'r0');
    await carry();
    expect(useDraftStore.getState().drafts[damage.id]!.next.text.en!.text).toMatch(
      /<<<<<<<[\s\S]*20%[\s\S]*15%[\s\S]*>>>>>>>/,
    );
    expect(keys()).toEqual([]);
  });

  it('keeps the old copy until the new one is stored, and when its global is unknown', async () => {
    put(damage.id, 'en', '20%', 'r1');
    put('g_unknown001', 'en', 'Kept', 'r1');
    useDraftStore.setState({
      flush: async () => void useDraftStore.setState({ error: 'Storage failed' }),
    });
    await carry();
    expect(useDraftStore.getState().drafts[damage.id]!.next.text.en!.text).toBe('20%');
    expect(keys()).toHaveLength(2);
  });

  it('keeps the draft of a global removed since: saving asks what to do', async () => {
    useDataStore.setState({
      data: {
        ...data,
        bundle: {
          ...data.bundle,
          globals: {
            entries: [{ ...damage, tombstone: { by: 'bob', at: stamp } }, title],
          } as never,
        },
      },
    });
    put(damage.id, 'en', '20%', 'r1');
    await carry();
    expect(useDraftStore.getState().drafts[damage.id]).toMatchObject({
      base: { custom: { name: 'Damage' } },
      next: { text: { en: { text: '20%' } } },
    });
  });
});
