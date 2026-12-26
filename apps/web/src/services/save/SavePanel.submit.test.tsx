// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { Tooltip } from '@clarity/core';
import { SaveController, SavePanel } from './SavePanel';
import { pendingCell } from '../pendingCopy';
import { useSaveNotice } from './notice';
import { useSaveState, reviewSaveChanges, visitSaveTooltip } from './state';
import { openDraftSaveReview } from './openReview';
import { useAuthStore } from '../../stores/auth';
import { conflictSessionKey, useConflictStore } from '../../stores/conflicts';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import {
  applySavedOverlay,
  clearSavedOverlay,
  overlayServerSkewMs,
} from '../../stores/savedOverlay';
import { editorData, english, tooltip } from './fixtures.testSupport';
import { recordDecisions, startProposal, useAiHunks } from '../../features/ai/hunkStore';
import { AssociationsPanel } from '../../features/associations/AssociationsPanel';

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  post: vi.fn(),
  prepare: vi.fn(),
  token: 'token-a' as string | null,
}));
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  apiUrl: 'https://api.example',
  save: mocks.save,
}));
vi.mock('../../features/ai/archive', () => ({ postArchivedProposal: mocks.post }));
vi.mock('../session', () => ({ sessionToken: () => mocks.token }));
vi.mock('./pipeline', () => ({
  permissionError: () => null,
  validateChanges: () => [],
  prepareChanges: mocks.prepare,
}));
vi.mock('./SaveSummary', () => ({ SaveSummary: () => null }));
vi.mock('../../features/navigation/ShellOverlay', () => ({
  ShellOverlay: ({ children }: { children: ReactNode }) =>
    createElement('div', { role: 'dialog', tabIndex: -1 }, children),
}));
vi.mock('../../ui/Dialog', () => ({
  Dialog: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) =>
    createElement('div', null, children, footer),
}));

const alice = { id: 1, login: 'alice', role: 'editor' as const };
const edited = { ...tooltip, associated: [{ hash: 9, kind: 'related' as const }] };
const originalUpdateDraft = useDraftStore.getState().updateDraft;
let root: Root;
let host: HTMLDivElement;

const message = () =>
  host.querySelector<HTMLInputElement>('input[aria-label="Commit message (optional)"]')!;
const dismiss = () =>
  act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
const typeMessage = (value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      message(),
      value,
    );
    message().dispatchEvent(new Event('input', { bubbles: true }));
  });
const open = (next = edited) =>
  act(async () => reviewSaveChanges([{ hash: 123, base: tooltip, next }]));

async function openAndSave() {
  await act(async () =>
    useSaveState.setState({
      locked: true,
      review: {
        changes: [{ hash: 123, base: tooltip, next: edited }],
        submitted: { 123: { base: tooltip, next: edited } },
      },
    }),
  );
  const save = [...host.querySelectorAll('button')].find((b) =>
    b.hasAttribute('data-save-primary'),
  );
  if (!save) throw new Error('Save button missing');
  await act(async () => save.click());
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  clearSavedOverlay();
  mocks.save.mockReset();
  mocks.prepare.mockReset().mockImplementation(async (changes: unknown) => changes);
  mocks.save.mockResolvedValue({ kind: 'retry', error: 'try later' });
  mocks.token = 'token-a';
  useAuthStore.setState({ user: alice, token: 'token-a', loading: false });
  useDataStore.setState({ data: editorData() });
  useDraftStore.setState({
    drafts: { 123: { base: tooltip, next: edited } },
    hydrated: true,
    error: null,
    generation: 3,
    owner: '1',
    external: false,
    flush: async () => {},
  });
  useSaveState.getState().close();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  useDraftStore.setState({ updateDraft: originalUpdateDraft });
  useSaveState.getState().close();
});

describe('SaveController save submission', () => {
  const render = () => act(async () => root.render(createElement(SaveController)));

  it('says "Saving, safe to close" only while the server has the save and may still land it', async () => {
    let onSafe!: (safe: boolean) => void;
    let answer!: (value: unknown) => void;
    mocks.save.mockImplementation((_changes, _message, _impact, safe) => {
      onSafe = safe;
      return new Promise((resolve) => (answer = resolve));
    });
    await render();
    await openAndSave();
    const primary = () => host.querySelector<HTMLButtonElement>('[data-save-primary]')!;
    const spoken = () => host.querySelector('.sr-only[role="status"]')!.textContent;
    expect([primary().textContent, spoken()]).toEqual(['Saving…', '']);
    await act(async () => onSafe(true));
    expect([primary().textContent, spoken()]).toEqual([
      'Saving, safe to close',
      'Saving, safe to close',
    ]);
    expect(primary().disabled).toBe(true);
    await act(async () => onSafe(false));
    expect([primary().textContent, spoken()]).toEqual(['Saving…', '']);
    await act(async () => onSafe(true));
    await act(async () => answer({ kind: 'retry', error: 'try later' }));
    expect([primary().textContent, spoken()]).toEqual(['Retry', '']);
    // The words of an attempt that is over do not reach the next one.
    await act(async () => primary().click());
    expect(primary().textContent).toBe('Saving…');
  });

  it('reviews association edits before sending the first save and Retry', async () => {
    const next: Tooltip = {
      ...edited,
      text: { en: { ...english, text: 'Edited English' } },
      associated: [...edited.associated, { hash: 10, kind: 'related' }],
    };
    useDraftStore.setState({
      drafts: { 123: { base: tooltip, next } },
      updateDraft: ({ hash }, update) =>
        useDraftStore.setState(({ drafts }) => ({
          drafts: { ...drafts, [hash]: { ...drafts[hash], next: update(drafts[hash].next) } },
        })),
    });
    await act(async () =>
      root.render(
        <MemoryRouter>
          <SaveController />
          <SavePanel />
          <AssociationsPanel hash={123} />
        </MemoryRouter>,
      ),
    );
    const click = (selector: string) =>
      act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
    const review = () => useSaveState.getState().review!;
    const primary = () => host.querySelector<HTMLButtonElement>('[data-save-primary]')!;
    await act(async () => {
      openDraftSaveReview();
      visitSaveTooltip();
    });
    await click('section[aria-label="Associations for 123"] button[aria-expanded]');
    await click('[aria-label="Remove Tooltip 9"]');
    expect(review().changes[0].next.associated).toEqual(next.associated);
    await click('[data-drafts-review]');
    expect(review().changes[0].next.associated).toEqual(next.associated.slice(1));
    expect(primary().disabled, host.textContent ?? '').toBe(false);
    await act(async () => primary().click());
    expect(mocks.save.mock.calls[0]?.[0][0].next.associated, host.textContent ?? '').toEqual(
      next.associated.slice(1),
    );
    expect(primary().textContent).toBe('Retry');

    await act(async () => visitSaveTooltip());
    await click('[aria-label="Remove Tooltip 10"]');
    expect(mocks.save).toHaveBeenCalledTimes(1);
    await click('[data-drafts-review]');
    expect(review().changes[0].next.associated).toEqual([]);
    await act(async () => primary().click());
    expect(mocks.save.mock.calls[1][0][0].next.associated).toEqual([]);
  });

  it('brings the focus back after a failed save, so Escape works in the dialog again', async () => {
    await render();
    await open();
    const save = host.ownerDocument.querySelector<HTMLButtonElement>('[data-save-primary]')!;
    save.focus();
    let fail!: () => void;
    mocks.save.mockImplementation(
      () =>
        new Promise((resolve) => {
          fail = () => resolve({ kind: 'retry', error: 'try later' });
        }),
    );
    await act(async () => save.click());
    // A browser drops the focus of a control that is disabled while the save runs; jsdom keeps it
    // until it goes to another element.
    expect(save.disabled).toBe(true);
    const other = document.body.appendChild(document.createElement('input'));
    other.focus();
    other.remove();
    expect(document.activeElement).toBe(document.body);
    await act(async () => fail());
    expect(save.textContent).toBe('Retry');
    expect(document.activeElement).toBe(save);
  });

  it('submits Enter only outside commit-message text composition', async () => {
    await render();
    await open();
    const enter = (isComposing: boolean) =>
      act(async () => {
        message().dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing }),
        );
      });
    await enter(true);
    expect(mocks.save).not.toHaveBeenCalled();
    await enter(false);
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it('groups a marked draft only while its exact Compendium snapshot is pending', async () => {
    const compendiumReviewAt = '2026-11-29T04:00:00Z';
    const compendium = {
      gid: '1',
      rowKey: 'Sheet row',
      snapshotAt: compendiumReviewAt,
      snapshot: { plain: 'Reviewed', runs: [{ text: 'Reviewed' }] },
    };
    const next = { ...tooltip, compendium };
    const staged = { base: tooltip, next, compendiumReviewAt };
    const review = (next: Tooltip, draft: typeof staged) =>
      act(async () => reviewSaveChanges([{ hash: 123, base: draft.base, next }], { 123: draft }));
    await render();
    await review(next, staged);
    expect(message().value).toBe('Reviewed 1 Compendium change');
    await dismiss();
    await review({ ...next, compendium: { ...compendium, rowKey: 'Relinked row' } }, staged);
    expect(message().value).toBe('1 miscellaneous tooltip change');
    await dismiss();
    await review(next, { ...staged, base: next });
    expect(message().value).toBe('1 miscellaneous tooltip change');
  });

  it('keeps a typed message for the same account and exact changes, including a fresh copy', async () => {
    await render();
    await open();
    await typeMessage('Review note');
    await dismiss();
    await open({ ...edited });
    expect(message().value).toBe('Review note');
    await dismiss();
    await open({ ...edited, associated: [{ hash: 10, kind: 'related' as const }] });
    expect(message().value).not.toBe('Review note');
    await dismiss();
    await open();
    expect(message().value).not.toBe('Review note');
  });

  it('keeps what was typed when the open review is replaced by a copy of itself', async () => {
    await render();
    await open();
    await typeMessage('Review note');
    const { review } = useSaveState.getState();
    await act(async () => useSaveState.setState({ review: structuredClone(review) }));
    expect(message().value).toBe('Review note');
  });

  it.each([null, { id: 2, login: 'bob', role: 'editor' as const }])(
    'clears the previous account message when auth changes before the draft owner (%j)',
    async (user) => {
      await render();
      await open();
      await typeMessage('Account A private note');
      expect(message().value).toBe('Account A private note');
      await dismiss();
      await act(async () => useAuthStore.setState({ user }));
      await open();
      expect(message().value).not.toBe('Account A private note');
      await act(async () => useAuthStore.setState({ user: alice }));
      expect(useSaveState.getState().review).toBeNull();
      await open();
      expect(message().value).not.toBe('Account A private note');
    },
  );

  it('forgets a Save that still waits for the Compendium copies when the account changes', async () => {
    await render();
    const compendium = {
      gid: '1',
      rowKey: 'Row',
      snapshotAt: '2026-11-29T04:00:00Z',
      snapshot: pendingCell('0'.repeat(32)),
    };
    useDataStore.setState({ status: 'ready', copies: 'loading' });
    const change = { hash: 123, base: { ...tooltip, compendium }, next: { ...edited, compendium } };
    await act(async () => reviewSaveChanges([change]));
    expect(useSaveNotice.getState().notice).toContain('Loading the saved Compendium copies');
    await act(async () => useAuthStore.setState({ user: { id: 2, login: 'bob', role: 'editor' } }));
    expect(useSaveNotice.getState().notice).toBeNull();
    change.base.compendium.snapshot = change.next.compendium.snapshot = {
      plain: '',
      runs: [],
    } as never;
    await act(async () => useDataStore.setState({ copies: 'ready' }));
    expect(useSaveState.getState().review).toBeNull();
  });

  it('carries the response server time through reconciliation into the reload overlay', async () => {
    const savedAt = Date.now() - 10 * 60 * 1000;
    mocks.save.mockResolvedValue({
      kind: 'saved',
      commit: 'c'.repeat(40),
      tooltips: [edited],
      savedAt,
    });
    await render();
    await openAndSave();
    const stale = { ...editorData().bundle, generatedAt: new Date(savedAt - 1).toISOString() };
    expect(applySavedOverlay(stale).tooltips[123]).toEqual(edited);
    const newer = {
      ...stale,
      generatedAt: new Date(savedAt + overlayServerSkewMs + 1).toISOString(),
    };
    expect(applySavedOverlay(newer)).toBe(newer);
  });
  it('sends the save when the login is settled and still the loaded one', async () => {
    await render();
    await openAndSave();
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it('saves normally when the archive post is unavailable', async () => {
    useAuthStore.setState({
      user: { ...alice, aiArchive: true },
      token: 'token-a',
      loading: false,
    });
    useAiHunks.setState({ counts: {}, sessions: {} });
    startProposal(123, {
      model: 'claude-sonnet-5-5',
      guideSha: 'a'.repeat(40),
      proposed: 'New text.',
      changes: [{ id: 1, old: 'Old text.', new: 'New text.' }],
    });
    recordDecisions([1], 'kept', 'New text.');
    mocks.post.mockImplementation(() => {
      throw new Error('offline');
    });
    mocks.save.mockResolvedValue({
      kind: 'saved',
      commit: 'c'.repeat(40),
      tooltips: [edited],
    });
    await render();
    await openAndSave();
    expect(useSaveNotice.getState().notice).toContain('Saved 1 tooltip.');
    expect(useSaveState.getState().review).toBeNull();
    expect(mocks.post).toHaveBeenCalledTimes(1);
    useAiHunks.setState({ counts: {}, sessions: {} });
  });

  it('refuses to save while the login status is reloading', async () => {
    await render();
    useAuthStore.setState({ loading: true });
    await openAndSave();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Your login changed');
  });

  it('refuses to save when another tab replaced the session token', async () => {
    await render();
    mocks.token = 'token-b';
    await openAndSave();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Your login changed');
  });

  it('reports a save that finished after the account was switched', async () => {
    mocks.save.mockImplementation(async () => {
      useDraftStore.setState({ generation: 4 });
      return { kind: 'saved', commit: 'c'.repeat(40), tooltips: [edited] };
    });
    await render();
    await openAndSave();
    expect(useSaveNotice.getState().notice).toContain('you switched accounts meanwhile');
    expect(useSaveState.getState().review).toBeNull();
    // The previous account's drafts are not reconciled into the new account.
    expect(useDraftStore.getState().drafts[123]).toBeDefined();
  });

  it.each(['flush', 'prepare'] as const)(
    'stops before sending when the account switches during %s',
    async (step) => {
      const switchAccount = () => useDraftStore.setState({ generation: 4 });
      if (step === 'flush')
        useDraftStore.setState({
          flush: async () => {
            switchAccount();
          },
        });
      else
        mocks.prepare.mockImplementation(async (changes: unknown) => {
          switchAccount();
          return changes;
        });
      await render();
      await openAndSave();
      expect(mocks.save).not.toHaveBeenCalled();
      expect(useDraftStore.getState().drafts[123]).toBeDefined();
      expect(useDataStore.getState().data!.bundle.tooltips[123]).toBeDefined();
    },
  );

  describe('a 409 conflict', () => {
    const line = (text: string) => ({ ...english, text, updatedBy: 'bob' });
    const withText = (text: string, extra = {}) => ({
      ...tooltip,
      text: { en: line(text) },
      ...extra,
    });
    const base = withText('top\nshared\nbottom');
    const head = withText('top\ntheirs\nbottom', {
      associated: [{ hash: 7, kind: 'related' as const }],
    });
    const mine = withText('top\nmine\nbottom');

    beforeEach(() => {
      useDataStore.setState({
        data: {
          ...editorData(),
          bundle: { ...editorData().bundle, tooltips: { 123: base } },
        },
      });
      useDraftStore.setState({
        drafts: { 123: { base, next: mine } },
        retry: () => undefined,
      });
      useConflictStore.setState({ scope: '1', sessions: {} });
    });

    async function review() {
      await act(async () =>
        useSaveState.setState({
          locked: true,
          review: {
            changes: [{ hash: 123, base, next: mine }],
            submitted: { 123: { base, next: mine } },
          },
        }),
      );
      const button = [...host.querySelectorAll('button')].find((b) =>
        b.hasAttribute('data-save-primary'),
      );
      await act(async () => button!.click());
    }

    it('closes the review, leaves marker blocks in the draft and saves nothing', async () => {
      mocks.save.mockResolvedValueOnce({
        kind: 'conflicts',
        conflicts: [{ hash: 123, base, head, next: mine, fields: ['text.en'] }],
      });
      await act(async () => root.render(createElement(SaveController)));
      await review();
      expect(useSaveState.getState().review).toBeNull();
      expect(useSaveNotice.getState().notice).toContain('Nothing was saved');
      expect(useSaveNotice.getState().notice).toContain('Resolve 1 conflict');
      const draft = useDraftStore.getState().drafts[123]!;
      expect(draft.base).toEqual(head);
      expect(draft.next.text.en!.text).toContain(
        '<<<<<<< mine\nmine\n=======\ntheirs\n>>>>>>> theirs',
      );
      expect(draft.next.associated).toEqual([{ hash: 7, kind: 'related' as const }]);
      expect(useDataStore.getState().data!.bundle.tooltips[123]).toEqual(head);
      expect(mocks.save).toHaveBeenCalledTimes(1);
    });

    it('dates the adopted server version by the server time of the rejected save', async () => {
      // The browser clock is ten minutes slow: only server time keeps the stale-bundle guard.
      const serverAt = Date.now() + 10 * 60 * 1000;
      mocks.save.mockResolvedValueOnce({
        kind: 'conflicts',
        conflicts: [{ hash: 123, base, head, next: mine, fields: ['text.en'] }],
        serverAt,
      });
      await act(async () => root.render(createElement(SaveController)));
      await review();
      expect(useConflictStore.getState().sessions[123]?.serverAt).toBe(serverAt);
      const stale = {
        ...useDataStore.getState().data!.bundle,
        generatedAt: new Date(serverAt - 1000).toISOString(),
        tooltips: { 123: base },
      };
      expect(applySavedOverlay(stale).tooltips[123]).toEqual(head);
    });

    it('cannot be reviewed again until resolved, then saves on top of theirs', async () => {
      mocks.save.mockResolvedValueOnce({
        kind: 'conflicts',
        conflicts: [{ hash: 123, base, head, next: mine, fields: ['text.en'] }],
      });
      await act(async () => root.render(createElement(SaveController)));
      await review();
      // Still marked: a second review is blocked at validation (the save button stays disabled).
      expect(useConflictStore.getState().open()).toHaveLength(1);
      // The user resolves the block (in the editor this is an ordinary edit of the draft).
      const resolved = {
        ...useDraftStore.getState().drafts[123]!,
        next: withText('top\nmine and theirs\nbottom', {
          associated: [{ hash: 7, kind: 'related' as const }],
        }),
      };
      await act(async () => useDraftStore.setState({ drafts: { 123: resolved } }));
      expect(useConflictStore.getState().open()).toEqual([]);
      mocks.save.mockResolvedValueOnce({
        kind: 'saved',
        commit: 'c'.repeat(40),
        tooltips: [resolved.next],
      });
      await review2(resolved);
      const sent = mocks.save.mock.calls[1]![0][0];
      expect(sent.base).toEqual(head);
      expect(sent.next.text.en.text).toBe('top\nmine and theirs\nbottom');
      expect(useDraftStore.getState().drafts[123]).toBeUndefined();
    });

    async function review2(resolved: { base: Tooltip; next: Tooltip }) {
      await act(async () =>
        useSaveState.setState({
          locked: true,
          review: {
            changes: [{ hash: 123, base: resolved.base, next: resolved.next }],
            submitted: { 123: resolved },
          },
        }),
      );
      const button = [...host.querySelectorAll('button')].find((b) =>
        b.hasAttribute('data-save-primary'),
      );
      await act(async () => button!.click());
    }

    it('retains a new one-shot tooltip through a 409, resolution and resave', async () => {
      const created = { ...withText('brand new'), hash: 789 };
      useDraftStore.setState({ drafts: {} });
      mocks.save.mockResolvedValueOnce({
        kind: 'conflicts',
        conflicts: [{ hash: 123, base, head, next: mine, fields: ['text.en'] }],
      });
      await render();
      await act(async () =>
        reviewSaveChanges([
          { hash: 123, base, next: mine },
          { hash: 789, base: null, next: created },
        ]),
      );
      const submit = () =>
        [...host.querySelectorAll('button')]
          .find((button) => button.hasAttribute('data-save-primary'))!
          .click();
      await act(async () => submit());
      expect(useDraftStore.getState().drafts[789]?.next).toEqual(created);
      await act(async () =>
        useDraftStore.setState(({ drafts }) => ({
          drafts: { ...drafts, 123: { base: head, next: withText('resolved') } },
        })),
      );
      mocks.save.mockResolvedValueOnce({
        kind: 'saved',
        commit: 'd'.repeat(40),
        tooltips: [useDraftStore.getState().drafts[123]!.next, created],
      });
      await act(async () => openDraftSaveReview());
      await act(async () => submit());
      expect(mocks.save.mock.calls[1]![0]).toEqual(
        expect.arrayContaining([expect.objectContaining({ hash: 789, base: null, next: created })]),
      );
      expect(useDraftStore.getState().drafts).toEqual({});
    });

    it('resolving this save keeps another tabs unresolved rows in storage', async () => {
      const storage = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        get length() {
          return storage.size;
        },
        key: (index: number) => [...storage.keys()][index] ?? null,
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      });
      mocks.save.mockResolvedValueOnce({
        kind: 'conflicts',
        conflicts: [{ hash: 123, base, head: null, next: mine, fields: ['$exists'] }],
      });
      await render();
      // Another tab writes after this tab loaded its sessions, before this save returns 409.
      const other = {
        hash: 789,
        base: null,
        head: { ...head, hash: 789 },
        mine: { ...mine, hash: 789 },
        rows: { $exists: null },
      };
      localStorage.setItem(conflictSessionKey('1', 789), JSON.stringify(other));
      await review();
      await act(async () => useConflictStore.getState().choose(123, '$exists', 'theirs'));
      expect(JSON.parse(localStorage.getItem(conflictSessionKey('1', 789))!)).toEqual(other);
      // Its draft write is external until this tab reloads the other tab's drafts.
      await act(async () => useDraftStore.setState({ external: true }));
      await act(async () => useConflictStore.getState().refresh());
      expect(useConflictStore.getState().open()).toEqual([
        { hash: 789, rows: 1, markers: 0, byLanguage: {}, total: 1 },
      ]);
    });

    it('keeps a deleted-on-server tooltip as a row and blocks saving until answered', async () => {
      mocks.save.mockResolvedValueOnce({
        kind: 'conflicts',
        conflicts: [{ hash: 123, base, head: null, next: mine, fields: ['$exists'] }],
      });
      await act(async () => root.render(createElement(SaveController)));
      await review();
      expect(useDraftStore.getState().drafts[123]!.next).toEqual(mine);
      expect(useConflictStore.getState().open()).toEqual([
        { hash: 123, markers: 0, byLanguage: {}, rows: 1, total: 1 },
      ]);
      // Opening a review for it shows the block and keeps Save disabled.
      await act(async () =>
        useSaveState.setState({
          locked: true,
          review: { changes: [{ hash: 123, base: null, next: mine }], submitted: {} },
        }),
      );
      expect(host.textContent).toContain('Resolve the open conflicts before saving');
      const save = [...host.querySelectorAll('button')].find((b) =>
        b.hasAttribute('data-save-primary'),
      );
      expect(save!.disabled).toBe(true);
    });
  });
});

vi.mock('./validationWorker', () => ({ requestSaveValidation: async () => [] }));
