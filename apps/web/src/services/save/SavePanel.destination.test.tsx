// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { act, createElement, useEffect, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tooltip } from '@clarity/core';
import { createBatchFixture, type BatchFixture } from '../scheduled/fixtureWorker.testSupport';
import { editorData, tooltip } from './fixtures.testSupport';

const mocks = vi.hoisted(() => ({
  archived: vi.fn(),
  save: vi.fn(),
  token: 'token-a',
  prepare: vi.fn<(...args: unknown[]) => Promise<unknown>>(async (changes) => changes),
  validate: vi.fn<(...args: unknown[]) => Promise<never[]>>(async () => []),
}));
vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api')>()),
  apiUrl: 'https://worker.example',
  save: mocks.save,
}));
vi.mock('../session', () => ({ sessionToken: () => mocks.token }));
vi.mock('./pipeline', () => ({
  permissionError: () => null,
  validateChanges: () => [],
  prepareChanges: mocks.prepare,
}));
vi.mock('../../features/ai/archive', () => ({ postArchivedProposal: mocks.archived }));
vi.mock('./validationWorker', () => ({ requestSaveValidation: mocks.validate }));
vi.mock('./SaveSummary', () => ({ SaveSummary: () => null }));
vi.mock('../../features/navigation/ShellOverlay', () => ({
  ShellOverlay: ({ children }: { children: ReactNode }) => createElement('div', null, children),
}));
vi.mock('../../ui/Dialog', () => ({
  Dialog: ({ children, footer }: { children: ReactNode; footer?: ReactNode }) =>
    createElement('div', null, children, footer),
}));

const edited: Tooltip = {
  ...tooltip,
  text: { en: { ...tooltip.text.en!, text: 'Batch English' } },
};
const extra = (hash: number): Tooltip => ({
  ...tooltip,
  hash,
  text: { en: { ...tooltip.text.en!, text: `T${hash}` } },
});

let fixture: BatchFixture;
let root: Root;
let host: HTMLDivElement;
let onSave: (() => void) | undefined;
/** Wraps each POST /batches/:id/save (count from 1); default: forward it. */
let saveHook: ((count: number, forward: () => Promise<Response>) => Promise<Response>) | undefined;
let saves = 0;

let loadedEnabled: string | undefined;
beforeAll(() => {
  vi.stubEnv('VITE_API_URL', 'https://worker.example/');
  vi.stubEnv('VITE_SCHEDULED_ENABLED', '1');
});
afterAll(() => {
  vi.unstubAllEnvs();
});

async function setup(role: 'editor' | 'translator', enabled = '1') {
  vi.stubEnv('VITE_SCHEDULED_ENABLED', enabled);
  if (loadedEnabled !== undefined && loadedEnabled !== enabled) vi.resetModules();
  loadedEnabled = enabled;
  const { SaveController } = await import('./SavePanel');
  const { useSaveState } = await import('./state');
  const { useSaveNotice } = await import('./notice');
  const { useAuthStore } = await import('../../stores/auth');
  const { useDataStore } = await import('../../stores/data');
  const { useDraftStore } = await import('../../stores/drafts');
  const { setRawFetch } = await import('../scheduled/api');
  const { resetBatches } = await import('../../features/review/batches/store');
  const { resetQueued } = await import('../../features/review/batches/saveDestination');
  setRawFetch(undefined);
  resetBatches();
  resetQueued();
  useSaveState.getState().close();
  useSaveNotice.setState({ notice: null });
  const user = { id: 1, login: 'alice', role, languages: ['de' as const] };
  useAuthStore.setState({ user, token: 'token-a', loading: false });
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
  const { useBatchDraftStore } = await import('../scheduled/batchDrafts');
  useBatchDraftStore.setState({ drafts: {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(SaveController)));
  await act(async () =>
    useSaveState.setState({
      locked: true,
      review: {
        changes: [{ hash: 123, base: tooltip, next: edited }],
        submitted: { 123: { base: tooltip, next: edited } },
      },
    }),
  );
  const settle = async (done: () => boolean = () => true) => {
    for (let i = 0; i < 300 && !done(); i++)
      await act(async () => {
        if (i < 8) await new Promise<void>((resolve) => setImmediate(resolve));
        else await new Promise((resolve) => setTimeout(resolve, 5));
      });
    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
    });
  };
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((node) => node.textContent === text);
  const click = async (text: string) => {
    const target = button(text);
    if (!target) throw new Error(`No button "${text}" in: ${host.textContent}`);
    await act(async () => target.click());
  };
  /** Opens a new review of these Current drafts (and keeps them as the drafts store's). */
  const review = async (drafts: Record<number, { base: Tooltip; next: Tooltip }>) => {
    useDraftStore.setState({ drafts });
    await act(async () =>
      useSaveState.setState({
        locked: true,
        review: {
          changes: Object.values(drafts).map(({ base, next }) => ({ hash: next.hash, base, next })),
          submitted: drafts,
        },
      }),
    );
  };
  return {
    settle,
    button,
    click,
    review,
    useDraftStore,
    useSaveNotice,
    useSaveState,
    useBatchDraftStore,
    useDataStore,
  };
}

async function type(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = input instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(input, value);
  await act(async () => {
    input.dispatchEvent(
      new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
  });
}

async function call(path: string, body: unknown) {
  const response = await fixture.handle(
    new Request(`https://worker.example${path}`, { method: 'POST', body: JSON.stringify(body) }),
  );
  if (!response!.ok) throw new Error(`${path}: ${response!.status}`);
  return (await response!.json()) as { batch: { id: string; revision: number } };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  for (const name of ['localStorage', 'sessionStorage'])
    vi.stubGlobal(name, { getItem: () => null, setItem() {}, removeItem() {} });
  mocks.save.mockReset();
  mocks.archived.mockReset();
  mocks.prepare.mockClear();
  mocks.validate.mockClear();
  mocks.token = 'token-a';
  onSave = undefined;
  saveHook = undefined;
  saves = 0;
  fixture = createBatchFixture({
    current: { 123: tooltip, ...Object.fromEntries([200, 201].map((hash) => [hash, extra(hash)])) },
    user: { id: 1, login: 'alice', role: 'editor' },
  });
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/save')) {
      onSave?.();
      const forward = () => fixture.fetch(request);
      return saveHook ? saveHook(++saves, forward) : (saves++, forward());
    }
    return fixture.fetch(request);
  });
});
afterEach(async () => {
  if (root) await act(async () => root.unmount());
  host?.remove();
  vi.unstubAllGlobals();
});

describe('Review save destination (scheduled changes)', () => {
  it('sends no draft that another tab discarded, before the save or while it runs', async () => {
    for (const running of [false, true]) {
      const view = await setup('editor');
      await view.settle(() => Boolean(view.button('New batch…')));
      await view.click('New batch…');
      await type(
        host.querySelector<HTMLInputElement>('input[aria-label="New batch name"]')!,
        'January',
      );
      const discard = () => view.useDraftStore.setState({ drafts: {} });
      const forward = fixture.fetch;
      if (running)
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          if (request.method === 'POST') {
            if (new URL(request.url).pathname.endsWith('/save')) saves++;
            discard();
          }
          return forward(request);
        });
      else discard();
      await view.click('Save to batch');
      await view.settle(() => Boolean(host.textContent?.includes('open it again')));
      expect(host.textContent).toContain('changed or discarded in another tab');
      expect(saves).toBe(0);
      // Only the save that was already running had made its batch.
      expect(fixture.batches.size).toBe(running ? 1 : 0);
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('saves into a new batch, leaves current saved alone, and moves the draft into the batch', async () => {
    const view = await setup('editor');
    await view.settle(() => Boolean(view.button('New batch…')));
    expect(view.button('Current')?.getAttribute('aria-pressed')).toBe('true');
    expect(view.button('Batch')?.disabled).toBe(true); // no open batch yet
    await view.click('New batch…');
    expect(view.button('Save to batch')?.disabled).toBe(true); // a name first
    await type(
      host.querySelector<HTMLInputElement>('input[aria-label="New batch name"]')!,
      'January',
    );
    await view.click('Save to batch');
    await view.settle(() => view.useSaveState.getState().review === null);
    expect(mocks.save).not.toHaveBeenCalled();
    const [batch] = [...fixture.batches.values()];
    expect(batch.name).toBe('January');
    expect(fixture.members.get(batch.id)?.get(123)?.proposed.text.en?.text).toBe('Batch English');
    expect(view.useDraftStore.getState().drafts).toEqual({});
    // Current saved is untouched by a batch save.
    expect(view.useDataStore.getState().data?.bundle.tooltips[123]).toEqual(tooltip);
    expect(view.useSaveNotice.getState().notice).toBe(
      'Saved 1 tooltip to January; not published before a time is set (Review → Batches → Schedule…).',
    );
  });

  it.each([
    [123, [123]],
    [200, []],
  ])('checks a save to a batch that has tooltip %i with these held: %j', async (hash, held) => {
    const base = hash === 123 ? tooltip : extra(hash);
    const { batch } = await call('/batches', { name: 'December patch' });
    await call(`/batches/${batch.id}/save`, {
      revision: batch.revision,
      changes: [{ hash, base, next: { ...base, associated: [{ hash: 5, kind: 'related' as const }] } }],
    });
    const view = await setup('editor');
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    expect(mocks.validate.mock.lastCall?.[4]).toEqual([]);
    await view.click('Batch');
    await view.settle(() => String(mocks.validate.mock.lastCall?.[4]) === String(held));
    expect(mocks.validate.mock.lastCall?.[4]).toEqual(held);
    await view.click('Save to batch');
    await view.settle(() => view.useSaveState.getState().review === null);
    expect(mocks.prepare).toHaveBeenCalled();
    for (const prepared of mocks.prepare.mock.calls)
      expect((prepared[4] as { inBatch?: number[] }).inBatch ?? []).toEqual(held);
  });

  it('counts a tooltip as held while the chosen batch is not in the list', async () => {
    await setup('editor');
    const { DestinationRow } = await import('../../features/review/batches/Destination');
    const onHeld = vi.fn();
    await act(async () =>
      root.render(
        createElement(DestinationRow, {
          value: { kind: 'batch', id: 'gone' },
          changes: [{ hash: 123, base: tooltip, next: edited }],
          disabled: false,
          onChange: vi.fn(),
          onBlocked: vi.fn(),
          onHeld,
        }),
      ),
    );
    expect(onHeld).toHaveBeenLastCalledWith([123]);
  });

  it('names the zoned not-before time of a scheduled batch, and keeps a draft edited during the save', async () => {
    const { batch } = await call('/batches', { name: 'December patch' });
    await call(`/batches/${batch.id}/save`, {
      revision: batch.revision,
      changes: [
        {
          hash: 200,
          base: extra(200),
          next: { ...extra(200), associated: [{ hash: 5, kind: 'related' as const }] },
        },
      ],
    });
    await call(`/batches/${batch.id}/schedule`, {
      revision: 2,
      notBefore: '2026-12-03T16:00:00.000Z',
      zone: 'UTC',
    });
    const view = await setup('editor');
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    await view.click('Batch');
    expect(host.querySelector('[data-destination-note]')?.textContent).toContain(
      'Not published before Thu 3 Dec',
    );
    expect(host.querySelector('[data-scheduled-refusal]')?.textContent).toContain(
      'A scheduled batch takes translation edits of its own tooltips only.',
    );
    // A translation edit goes into the scheduled batch; the draft is edited while it saves.
    const german: Tooltip = {
      ...tooltip,
      text: {
        ...tooltip.text,
        de: { text: 'Deutsch', updatedAt: tooltip.text.en!.updatedAt, updatedBy: 'alice' },
      },
    };
    await act(async () =>
      view.useSaveState.setState({
        locked: true,
        review: {
          changes: [{ hash: 123, base: tooltip, next: german }],
          submitted: { 123: { base: tooltip, next: german } },
        },
      }),
    );
    // 123 is not a member: a scheduled batch refuses adds, so the row names it and Save is off.
    expect(view.button('Save to batch')).toBeUndefined();
    await view.click('Batch');
    await view.settle(() => Boolean(host.querySelector('[data-scheduled-refusal]')));
    expect(host.querySelector('[data-scheduled-refusal]')?.textContent).toContain(
      'Perk (123): not in the batch',
    );
    expect(view.button('Save to batch')!.disabled).toBe(true);
    expect(saves).toBe(0);
    expect(view.useDraftStore.getState().drafts[123]).toBeTruthy();
    // An English edit of a member is content too: named by field, Save stays off.
    const english: Tooltip = {
      ...extra(200),
      associated: [{ hash: 5, kind: 'related' as const }],
      text: { ...extra(200).text, en: { ...extra(200).text.en!, text: 'New English' } },
    };
    await act(async () =>
      view.useSaveState.setState({
        locked: true,
        review: {
          changes: [
            {
              hash: 200,
              base: { ...extra(200), associated: [{ hash: 5, kind: 'related' as const }] },
              next: english,
            },
          ],
          submitted: {
            200: {
              base: { ...extra(200), associated: [{ hash: 5, kind: 'related' as const }] },
              next: english,
            },
          },
        },
      }),
    );
    await view.click('Batch');
    await view.settle(() =>
      Boolean(host.querySelector('[data-scheduled-refusal]')?.textContent?.includes('English')),
    );
    expect(view.button('Save to batch')!.disabled).toBe(true);
    // A member's translation: saved, and a draft edited meanwhile stays in Current.
    const member: Tooltip = {
      ...extra(200),
      associated: [{ hash: 5, kind: 'related' as const }],
      text: { ...extra(200).text, de: german.text.de },
    };
    const after = { ...member, text: { ...member.text, fr: german.text.de } };
    await act(async () =>
      view.useSaveState.setState({
        locked: true,
        review: {
          changes: [
            {
              hash: 200,
              base: { ...extra(200), associated: [{ hash: 5, kind: 'related' as const }] },
              next: member,
            },
          ],
          submitted: {
            200: {
              base: { ...extra(200), associated: [{ hash: 5, kind: 'related' as const }] },
              next: member,
            },
          },
        },
      }),
    );
    view.useDraftStore.setState({
      drafts: {
        200: {
          base: { ...extra(200), associated: [{ hash: 5, kind: 'related' as const }] },
          next: member,
        },
      },
    });
    onSave = () =>
      view.useDraftStore.setState({
        drafts: {
          200: {
            base: { ...extra(200), associated: [{ hash: 5, kind: 'related' as const }] },
            next: after,
          },
        },
      });
    await view.click('Batch');
    await view.click('Save to batch');
    await view.settle(() => view.useSaveState.getState().review === null);
    const notice = view.useSaveNotice.getState().notice!;
    expect(notice).toMatch(/^Saved 1 tooltip to December patch; not published before .*UTC\./);
    expect(notice).toContain('1 draft changed during the save and stayed in Current.');
    expect(view.useDraftStore.getState().drafts[200]?.next).toEqual(after);
    expect(fixture.members.get(batch.id)?.get(200)?.proposed.text.de?.text).toBe('Deutsch');
  });

  it('keeps Save to batch off while the chosen batch refuses, whichever way it was chosen', async () => {
    const scheduled = async (name: string, hash: number) => {
      const { batch } = await call('/batches', { name });
      const next = { ...extra(hash), associated: [{ hash: 5, kind: 'related' as const }] };
      await call(`/batches/${batch.id}/save`, {
        revision: batch.revision,
        changes: [{ hash, base: extra(hash), next }],
      });
      const notBefore = '2026-12-03T16:00:00.000Z';
      await call(`/batches/${batch.id}/schedule`, { revision: 2, notBefore, zone: 'UTC' });
      return batch.id;
    };
    const ids = [await scheduled('December patch', 200), await scheduled('January patch', 201)];
    const view = await setup('editor');
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    const off = () => {
      expect(host.querySelector('[data-scheduled-refusal]')).toBeTruthy();
      expect(view.button('Save to batch')!.disabled).toBe(true);
    };
    await view.click('Batch');
    off();
    await view.click('Batch');
    off();
    const batches = () => host.querySelector<HTMLSelectElement>('select[aria-label="Batch"]')!;
    await type(
      batches(),
      ids.find((id) => id !== batches().value)!,
    );
    off();
    await view.click('Current');
    expect(host.querySelector('[data-scheduled-refusal]')).toBeNull();
    expect(view.button('Save to batch')).toBeUndefined();
    await view.click('New batch…');
    await type(host.querySelector<HTMLInputElement>('input[aria-label="New batch name"]')!, 'New');
    expect(view.button('Save to batch')!.disabled).toBe(false);
  });

  it('goes on naming the chosen batch when it takes no saves for a while', async () => {
    const { batch } = await call('/batches', { name: 'Chosen' });
    await call('/batches', { name: 'Another' });
    const view = await setup('editor');
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    await view.click('Batch');
    const batches = () => host.querySelector<HTMLSelectElement>('select[aria-label="Batch"]')!;
    await type(batches(), batch.id);
    const { useBatches } = await import('../../features/review/batches/store');
    const status = (next: 'preparing' | 'draft') =>
      act(async () =>
        useBatches.setState(({ entries }) => ({
          entries: entries!.map((entry) =>
            entry.id === batch.id ? { ...entry, status: next } : entry,
          ),
        })),
      );
    await status('preparing');
    expect(batches().selectedOptions[0]?.textContent).toBe('Chosen · Preparing');
    await status('draft');
    expect(batches().selectedOptions[0]?.textContent).toBe('Chosen · Draft');
    expect(batches().options).toHaveLength(2);
  });

  it('adds a tooltip to a batch that already holds fifteen members', async () => {
    const { batch } = await call('/batches', { name: 'Full' });
    const hashes = Array.from({ length: 15 }, (_, i) => 300 + i);
    for (const hash of hashes) fixture.setCurrent(hash, extra(hash));
    await call(`/batches/${batch.id}/save`, {
      revision: batch.revision,
      changes: hashes.map((hash) => ({
        hash,
        base: extra(hash),
        next: { ...extra(hash), associated: [{ hash: 1, kind: 'related' as const }] },
      })),
    });
    const view = await setup('editor');
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    await view.click('Batch');
    await view.click('Save to batch');
    await view.settle(() => view.useSaveState.getState().review === null);
    expect(fixture.members.get(batch.id)?.size).toBe(16);
    expect(view.useDraftStore.getState().drafts[123]).toBeUndefined();
  });

  it('keeps every unconfirmed draft after a partial chunk failure and names them', async () => {
    // A batch of 12, scheduled: translation saves go 10 per request.
    const hashes = Array.from({ length: 12 }, (_, i) => 400 + i);
    for (const hash of hashes) fixture.setCurrent(hash, extra(hash));
    const staged = (hash: number): Tooltip => ({
      ...extra(hash),
      associated: [{ hash: 1, kind: 'related' as const }],
    });
    const { batch } = await call('/batches', { name: 'Twelve' });
    await call(`/batches/${batch.id}/save`, {
      revision: batch.revision,
      changes: hashes.map((hash) => ({ hash, base: extra(hash), next: staged(hash) })),
    });
    await call(`/batches/${batch.id}/schedule`, {
      revision: 2,
      notBefore: '2026-12-03T16:00:00.000Z',
      zone: 'UTC',
    });
    const view = await setup('editor');
    const lang = (hash: number, code: 'de' | 'fr', text: string): Tooltip => ({
      ...staged(hash),
      text: {
        ...staged(hash).text,
        [code]: { text, updatedAt: tooltip.text.en!.updatedAt, updatedBy: 'alice' },
      },
    });
    await view.review(
      Object.fromEntries(
        hashes.map((hash) => [hash, { base: staged(hash), next: lang(hash, 'de', `D${hash}`) }]),
      ),
    );
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    await view.click('Batch');
    // Another tab writes to the batch between the two chunks: the second is refused (CAS).
    const message = () =>
      host.querySelector<HTMLInputElement>('[aria-label="Commit message (optional)"]')!;
    await type(message(), 'Audit these translations');
    saveHook = async (count, forward) => {
      if (count === 2)
        await call(`/batches/${batch.id}/save`, {
          revision: fixture.batches.get(batch.id)!.revision,
          changes: [{ hash: 400, base: lang(400, 'de', 'D400'), next: lang(400, 'fr', 'F') }],
        });
      return forward();
    };
    await view.click('Save to batch');
    await view.settle(() => host.textContent!.includes('Not saved, drafts kept'));
    expect(host.textContent).toContain('Saved 10 of 12 to Twelve.');
    expect(host.textContent).toContain('Tooltip 410 (410), Tooltip 411 (411)');
    expect(host.textContent).toContain('The batch changed; reload it and retry');
    // Confirmed drafts left; the unconfirmed ones stay exactly as they were.
    expect(Object.keys(view.useDraftStore.getState().drafts).sort()).toEqual(['410', '411']);
    expect(view.useSaveState.getState().progress.confirmed).toEqual(hashes.slice(0, 10));
    expect(view.useSaveState.getState().review?.changes.map(({ hash }) => hash)).toEqual([
      410, 411,
    ]);
    const remaining = view.useDraftStore.getState().drafts;
    expect(message().value).toBe('Audit these translations');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());
    await view.review(remaining);
    expect(message().value).toBe('Audit these translations');
    await view.review({
      ...remaining,
      410: { ...remaining[410]!, next: lang(410, 'de', 'Edited again') },
    });
    expect(message().value).not.toBe('Audit these translations');
    expect(saves).toBe(2);
  });

  it('stops sending chunks when the signed-in account changes mid-save (code review round 1)', async () => {
    const hashes = Array.from({ length: 12 }, (_, i) => 500 + i);
    for (const hash of hashes) fixture.setCurrent(hash, extra(hash));
    const staged = (hash: number): Tooltip => ({
      ...extra(hash),
      associated: [{ hash: 1, kind: 'related' as const }],
    });
    const { batch } = await call('/batches', { name: 'Switch' });
    await call(`/batches/${batch.id}/save`, {
      revision: batch.revision,
      changes: hashes.map((hash) => ({ hash, base: extra(hash), next: staged(hash) })),
    });
    await call(`/batches/${batch.id}/schedule`, {
      revision: 2,
      notBefore: '2026-12-03T16:00:00.000Z',
      zone: 'UTC',
    });
    const view = await setup('editor');
    const german = (hash: number): Tooltip => ({
      ...staged(hash),
      text: {
        ...staged(hash).text,
        de: { text: `D${hash}`, updatedAt: tooltip.text.en!.updatedAt, updatedBy: 'alice' },
      },
    });
    await view.review(
      Object.fromEntries(hashes.map((hash) => [hash, { base: staged(hash), next: german(hash) }])),
    );
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    await view.click('Batch');
    // The first chunk (10) commits; the account switches before the second is sent.
    saveHook = async (count, forward) => {
      const response = await forward();
      if (count === 1) view.useDraftStore.setState({ generation: 4 });
      return response;
    };
    await view.click('Save to batch');
    await view.settle(() => fixture.batches.get(batch.id)!.revision === 4);
    await view.settle();
    expect(saves).toBe(1);
    expect(fixture.members.get(batch.id)?.get(509)?.proposed.text.de?.text).toBe('D509');
    expect(fixture.members.get(batch.id)?.get(510)?.proposed.text.de).toBeUndefined();
    expect(fixture.members.get(batch.id)?.get(511)?.proposed.text.de).toBeUndefined();
  });

  it('stops sending chunks when the session token changes while /me reloads (code review round 2)', async () => {
    const hashes = Array.from({ length: 12 }, (_, i) => 600 + i);
    for (const hash of hashes) fixture.setCurrent(hash, extra(hash));
    const staged = (hash: number): Tooltip => ({
      ...extra(hash),
      associated: [{ hash: 1, kind: 'related' as const }],
    });
    const { batch } = await call('/batches', { name: 'Token' });
    await call(`/batches/${batch.id}/save`, {
      revision: batch.revision,
      changes: hashes.map((hash) => ({ hash, base: extra(hash), next: staged(hash) })),
    });
    await call(`/batches/${batch.id}/schedule`, {
      revision: 2,
      notBefore: '2026-12-03T16:00:00.000Z',
      zone: 'UTC',
    });
    const view = await setup('editor');
    const { useAuthStore } = await import('../../stores/auth');
    const german = (hash: number): Tooltip => ({
      ...staged(hash),
      text: {
        ...staged(hash).text,
        de: { text: `D${hash}`, updatedAt: tooltip.text.en!.updatedAt, updatedBy: 'alice' },
      },
    });
    await view.review(
      Object.fromEntries(hashes.map((hash) => [hash, { base: staged(hash), next: german(hash) }])),
    );
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    await view.click('Batch');
    // After chunk 1 another tab signs in as someone else: new token, /me pending, and the draft
    // generation has not moved yet.
    saveHook = async (count, forward) => {
      const response = await forward();
      if (count === 1) {
        mocks.token = 'token-b';
        useAuthStore.setState({ token: 'token-b', loading: true });
      }
      return response;
    };
    await view.click('Save to batch');
    await view.settle(() => fixture.batches.get(batch.id)!.revision === 4);
    await view.settle();
    expect(view.useDraftStore.getState().generation).toBe(3);
    expect(saves).toBe(1);
    expect(fixture.members.get(batch.id)?.get(610)?.proposed.text.de).toBeUndefined();
    expect(fixture.members.get(batch.id)?.get(611)?.proposed.text.de).toBeUndefined();
  });

  it('keeps drafts when the response is lost, then confirms them on the next save', async () => {
    const view = await setup('editor');
    await view.settle(() => Boolean(view.button('New batch…')));
    await view.click('New batch…');
    await type(host.querySelector<HTMLInputElement>('input[aria-label="New batch name"]')!, 'Lost');
    // The Worker commits, but the page never sees the answer (reload, network).
    saveHook = async (_, forward) => {
      await forward();
      throw new TypeError('Failed to fetch');
    };
    await view.click('Save to batch');
    await view.settle(() => host.textContent!.includes('Failed to fetch'));
    expect(host.textContent).toContain('Created Lost, but nothing was saved to it.');
    expect(view.useDraftStore.getState().drafts[123]).toBeTruthy();
    // Saving again: the batch already holds it (no write), confirmed from the member file.
    saveHook = undefined;
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    await view.click('Batch');
    await view.click('Save to batch');
    await view.settle(() => view.useSaveState.getState().review === null);
    expect(view.useDraftStore.getState().drafts).toEqual({});
    expect(view.useSaveNotice.getState().notice).toMatch(/^Saved 1 tooltip to Lost;/);
  });

  it('shows a conflict with another tab saving the same tooltip verbatim and keeps the draft', async () => {
    const { batch } = await call('/batches', { name: 'Shared' });
    // Another tab already staged different English for 123.
    await call(`/batches/${batch.id}/save`, {
      revision: batch.revision,
      changes: [
        {
          hash: 123,
          base: tooltip,
          next: { ...tooltip, text: { en: { ...tooltip.text.en!, text: 'Theirs' } } },
        },
      ],
    });
    const view = await setup('editor');
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    await view.click('Batch');
    await view.click('Save to batch');
    await view.settle(() => host.textContent!.includes('Nothing was saved to Shared'));
    expect(host.textContent).toContain(
      'These tooltips changed in the batch or in current meanwhile',
    );
    expect(host.textContent).toContain('Perk (123): English');
    expect(view.useDraftStore.getState().drafts[123]?.next).toEqual(edited);
    expect(fixture.members.get(batch.id)?.get(123)?.proposed.text.en?.text).toBe('Theirs');
    expect(saves).toBe(1);
  });

  it('saves the staged drafts of the batch in the same request and reconciles them', async () => {
    const { batch } = await call('/batches', { name: 'Staged' });
    const proposal = { ...extra(200), associated: [{ hash: 2, kind: 'related' as const }] };
    await call(`/batches/${batch.id}/save`, {
      revision: batch.revision,
      changes: [{ hash: 200, base: extra(200), next: proposal }],
    });
    const view = await setup('editor');
    const more = {
      ...proposal,
      associated: [
        { hash: 2, kind: 'related' as const },
        { hash: 3, kind: 'related' as const },
      ],
    };
    view.useBatchDraftStore.setState({
      drafts: { [`batch:${batch.id}:200`]: { base: proposal, next: more } },
      hydrated: true,
      owner: '1',
      error: null,
    });
    await view.settle(() => Boolean(view.button('Batch') && !view.button('Batch')!.disabled));
    await view.click('Batch');
    expect(host.querySelector('[data-destination-note]')?.textContent).toContain(
      'Also saves 1 draft already staged for this batch.',
    );
    await view.click('Save to batch');
    await view.settle(() => view.useSaveState.getState().review === null);
    expect(saves).toBe(1);
    expect(fixture.members.get(batch.id)?.get(200)?.proposed.associated).toEqual([
      { hash: 2, kind: 'related' as const },
      { hash: 3, kind: 'related' as const },
    ]);
    expect(fixture.members.get(batch.id)?.get(123)?.proposed.text.en?.text).toBe('Batch English');
    expect(view.useBatchDraftStore.getState().drafts).toEqual({});
    expect(view.useDraftStore.getState().drafts).toEqual({});
    expect(view.useSaveNotice.getState().notice).toMatch(/^Saved 2 tooltips to Staged;/);
  });

  it('keeps a refused tooltip as a draft while saving the explicitly selected remainder', async () => {
    const view = await setup('editor', '0');
    const storage = await import('../draftStorage');
    const writeReceipt = vi.spyOn(storage, 'writeSaveReceipt').mockResolvedValue();
    vi.stubGlobal('crypto', webcrypto);
    const base = extra(200);
    const expand = (row: Tooltip, word: string): Tooltip => ({
      ...row,
      text: { en: { ...row.text.en!, text: word.repeat(900) } },
    });
    const accepted = expand(tooltip, 'Edited');
    const refused = expand(base, 'Denied');
    await view.review({
      123: { base: tooltip, next: accepted },
      200: { base, next: refused },
    });
    const requests: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const phase = new URL(request.url).searchParams.get('phase');
      if (phase !== 'plan') throw new Error(`Unexpected request: ${request.url}`);
      requests.push(phase);
      const { changes } = await request.json();
      if (changes[0].hash === 200)
        return Response.json(
          { error: 'Refused by save validation', details: { hash: 200 } },
          { status: 422 },
        );
      return Response.json({ proof: 'test-proof', payload: '{}' });
    });
    try {
      await view.settle(() => view.button('Save 2 changes')?.disabled === false);
      await view.click('Save 2 changes');
      await view.settle(() => Boolean(view.button('Review remaining changes')));
      expect(host.textContent).toContain('Refused by save validation');
      expect(requests).toEqual(['plan', 'plan']);
      expect(mocks.save).not.toHaveBeenCalled();
      expect(Object.keys(view.useDraftStore.getState().drafts)).toEqual(['123', '200']);
      await view.click('Review remaining changes');
      expect(view.useSaveState.getState().review?.changes.map(({ hash }) => hash)).toEqual([123]);
      mocks.save.mockResolvedValue({
        kind: 'saved',
        commit: 'saved',
        tooltips: [accepted],
        savedAt: Date.now(),
      });
      await view.settle(() => view.button('Retry')?.disabled === false);
      await view.click('Retry');
      await view.settle(() => view.useSaveState.getState().review === null);
      expect(mocks.save.mock.calls[0]?.[0]).toEqual([{ hash: 123, base: tooltip, next: accepted }]);
      expect(view.useDraftStore.getState().drafts).toEqual({ 200: { base, next: refused } });
    } finally {
      writeReceipt.mockRestore();
    }
  });

  it.each([
    ['direct', false],
    ['queued', true],
  ])('retries a failed %s save into the batch it just created', async (_, prepared) => {
    const view = await setup('editor');
    const { useAuthStore } = await import('../../stores/auth');
    await act(async () =>
      useAuthStore.setState({
        user: { ...useAuthStore.getState().user!, schedulePreparation: prepared },
      }),
    );
    await view.settle(() => Boolean(view.button('New batch…')));
    await view.click('New batch…');
    await type(
      host.querySelector<HTMLInputElement>('input[aria-label="New batch name"]')!,
      'January',
    );
    saveHook = async (count, forward) =>
      count === 1 ? Response.json({ error: 'Try later' }, { status: 503 }) : forward();
    await view.click('Save to batch');
    await view.settle(() => host.textContent!.includes('Created January, but nothing was'));
    const [created] = [...fixture.batches.values()];
    expect(view.button('Batch')?.getAttribute('aria-pressed')).toBe('true');
    await view.settle(() => Boolean(host.querySelector('select[aria-label="Batch"] option')));
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Batch"]')!.value).toBe(
      created.id,
    );
    await view.click('Save to batch');
    await view.settle(() => view.useSaveState.getState().review === null);
    expect(saves).toBe(2);
    expect([...fixture.batches.values()].map(({ name }) => name)).toEqual(['January']);
    if (!prepared) {
      expect(fixture.members.get(created.id)?.has(123)).toBe(true);
      return;
    }
    expect([...fixture.requests.keys()]).toHaveLength(1);
  });

  it('keeps a new batch as the destination while its queued save has not landed', async () => {
    const view = await setup('editor');
    const { useAuthStore } = await import('../../stores/auth');
    await act(async () =>
      useAuthStore.setState({
        user: { ...useAuthStore.getState().user!, schedulePreparation: true },
      }),
    );
    await view.settle(() => Boolean(view.button('New batch…')));
    await view.click('New batch…');
    await type(
      host.querySelector<HTMLInputElement>('input[aria-label="New batch name"]')!,
      'January',
    );
    await view.click('Save to batch');
    await view.settle(() => view.useSaveState.getState().review === null);
    await view.review(view.useDraftStore.getState().drafts as never);
    await view.settle();
    expect(host.querySelector('[data-destination]')?.getAttribute('data-destination')).toBe(
      'batch',
    );
  });

  it.each([
    ['direct', '', [['Batch English', 'Batch English']]],
    ['queued', '', [['Batch English', 'Batch English']]],
    ['queued', 'Discard', [['Batch English', 'Batch English']]],
    ['queued', 'a newer AI draft', [['Batch English', 'Batch English']]],
    // The queue and the runs are gone with the page: no record, never a wrong one.
    ['queued', 'a reload', []],
  ])('archives the AI draft a %s batch save sent, after %s', async (kind, between, records) => {
    let view = await setup('editor');
    const { useAuthStore } = await import('../../stores/auth');
    const ai = await import('../../features/ai/hunkStore');
    const keep = (id: number, text: string) => {
      const changes = [{ id, old: 'x', new: text }];
      ai.startProposal(123, { model: 'm', guideSha: 'a'.repeat(40), proposed: text, changes });
      ai.recordDecisions([id], 'kept', text);
    };
    ai.useAiHunks.setState({ counts: {}, sessions: {} });
    keep(1, 'Batch English');
    await act(async () =>
      useAuthStore.setState({
        user: { ...useAuthStore.getState().user!, schedulePreparation: kind === 'queued' },
      }),
    );
    await view.settle(() => Boolean(view.button('New batch…')));
    await view.click('New batch…');
    await type(
      host.querySelector<HTMLInputElement>('input[aria-label="New batch name"]')!,
      'January',
    );
    await view.click('Save to batch');
    await view.settle(() => view.useSaveState.getState().review === null);
    if (kind === 'queued') {
      expect(mocks.archived).not.toHaveBeenCalled();
      if (between === 'Discard') await act(async () => view.useDraftStore.getState().discard(123));
      if (between === 'a newer AI draft') {
        keep(2, 'Second');
        view.useDraftStore.getState().edit(tooltip, 'en', 'Second', 'alice');
      }
      if (between === 'a reload') {
        await act(async () => root.unmount());
        host.remove();
        vi.resetModules();
        view = await setup('editor');
      }
      fixture.completeRequest([...fixture.requests.keys()][0]!);
      const { refreshBatches } = await import('../../features/review/batches/store');
      const { settleQueued } = await import('../../features/review/batches/saveDestination');
      await act(async () => {
        await refreshBatches();
        await settleQueued();
      });
      await view.settle();
    }
    expect(mocks.archived.mock.calls.map(([row]) => [row.proposed, row.saved])).toEqual(records);
    const left = between === 'a newer AI draft' ? ['Second'] : [];
    const { useAiHunks } = await import('../../features/ai/hunkStore');
    expect((useAiHunks.getState().sessions[123] ?? []).map((run) => run.proposed)).toEqual(left);
  });

  it('offers no destination to translators, nor with the switch OFF', async () => {
    let view = await setup('translator');
    await view.settle(() => Boolean(view.button('Save changes')));
    expect(host.querySelector('[data-destination]')).toBeNull();
    expect(view.button('Batch')).toBeUndefined();
    expect(fixture.log).toEqual([]);
    await act(async () => root.unmount());
    host.remove();
    fixture.log.length = 0;
    view = await setup('editor', '0');
    await view.settle();
    expect(view.button('New batch…')).toBeUndefined();
    expect(fixture.log).toEqual([]);
  });
});

describe('a batch choice whose file does not load', () => {
  const choice = '../../features/review/batches/Destination';
  let gone = false;
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.resetModules();
    loadedEnabled = undefined;
    vi.doMock(choice, () => ({
      DestinationRow: ({
        onChange,
        onBlocked,
      }: {
        onChange(value: unknown): void;
        onBlocked(reason: string | null): void;
      }) => {
        // As the real row does when it goes.
        useEffect(() => () => onBlocked(null), [onBlocked]);
        if (gone) throw new TypeError('Importing a module script failed.');
        return createElement(
          'button',
          { onClick: () => onChange({ kind: 'new', name: 'Later' }) },
          'New batch',
        );
      },
    }));
  });
  afterEach(() => {
    vi.doUnmock(choice);
    vi.resetModules();
    loadedEnabled = undefined;
    vi.restoreAllMocks();
  });
  const message = 'The choice of a batch could not be loaded.';
  const primary = () => host.querySelector<HTMLButtonElement>('[data-save-primary]')!;

  it('says so in its place, and the save to Current still works', async () => {
    gone = true;
    mocks.save.mockResolvedValue({ kind: 'retry', error: 'try later' });
    const { settle } = await setup('editor');
    await settle(() => host.textContent!.includes(message) && !primary().disabled);
    expect(host.textContent).toContain(message);
    await act(async () => primary().click());
    await settle(() => mocks.save.mock.calls.length > 0);
    expect(mocks.save).toHaveBeenCalledOnce();
  });

  it('keeps Save off when a batch was chosen: it never goes to Current by surprise', async () => {
    gone = false;
    const { settle, click, button } = await setup('editor');
    await settle(() => !!button('New batch') && !primary().disabled);
    gone = true;
    await click('New batch');
    await settle(() => host.textContent!.includes(message));
    expect(host.textContent).toContain(message);
    expect(primary().disabled).toBe(true);
    await act(async () => primary().click());
    expect(mocks.save).not.toHaveBeenCalled();
    expect(saves).toBe(0);
  });
});
