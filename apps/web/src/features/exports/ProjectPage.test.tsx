// @vitest-environment jsdom
// The project page's state across requests, accounts, and file tabs (EXPORT-P4 code review
// F1–F5, F7): the real ProjectPage and ConfigPanel with the Worker calls held by the test.
import { newStyleFile, type CategoryAvailability } from '@clarity/export';
import {
  immutableChanges,
  migrateConfig,
  type ExportConfig,
  type ExportSaveConfirmation,
} from '@clarity/export/config';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../services/api';
import { useAuthStore } from '../../stores/auth';
import { ExportsError, type LoadedProject, type SaveOutcome } from './api';
import { ProjectPage } from './ProjectPage';

const calls = vi.hoisted(() => ({
  options: null as readonly CategoryAvailability[] | null | undefined,
  load: [] as { id: string; resolve(value: unknown): void; reject(error: unknown): void }[],
  save: [] as {
    revision: string;
    config: unknown;
    confirmation?: ExportSaveConfirmation;
    resolve(value: unknown): void;
  }[],
}));
vi.mock('./api', async (original) => ({
  ...(await original<typeof import('./api')>()),
  loadProject: (id: string) =>
    new Promise((resolve, reject) => calls.load.push({ id, resolve, reject })),
  saveProject: (
    _id: string,
    revision: string,
    config: unknown,
    confirmation?: ExportSaveConfirmation,
  ) => new Promise((resolve) => calls.save.push({ revision, config, confirmation, resolve })),
}));
vi.mock('./useSite', () => {
  const site = { manifest: null, notices: [], refresh: async () => undefined };
  return {
    usePreview: () => ({
      state:
        calls.options === undefined
          ? { kind: 'loading' }
          : { kind: 'ready', options: calls.options },
    }),
    useSiteRefresh: () => undefined,
    useSiteStore: (pick: (value: typeof site) => unknown) => pick(site),
  };
});
vi.mock('./PreviewPanel', () => ({ PreviewPanel: () => null }));
vi.mock('../../ui/useMedia', () => ({ useMedia: () => false }));

const uid = (n: number) => `u${String(n).padStart(15, '0')}`;
const project = (id: string, name: string, files = 2): LoadedProject => ({
  id,
  revision: 'r'.repeat(40),
  config: {
    schema: 1,
    id,
    name,
    files: [
      { id: 'a1', uid: uid(1), formatVersion: 1, preset: 'dim' },
      { id: 'b1', uid: uid(2), formatVersion: 1, preset: 'clarity' },
    ].slice(0, files),
  } as ExportConfig,
});
const maintainer = { id: 1, login: 'maint', role: 'maintainer' } as unknown as User;
const partner = { id: 2, login: 'acme', role: null, projects: ['other'] } as unknown as User;

let root: Root;
let host: HTMLDivElement;
let location = '';
let navigate: (to: string) => void = () => undefined;
function Probe() {
  const where = useLocation();
  location = `${where.pathname}${where.search}`;
  navigate = useNavigate();
  return null;
}

async function open(path: string) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Probe />
        <Routes>
          <Route path="/exports/:project" element={<ProjectPage />} />
        </Routes>
      </MemoryRouter>,
    ),
  );
}
const settle = async () => act(async () => undefined);
const resolveLoad = async (index: number, value: LoadedProject) => {
  await act(async () => calls.load[index]!.resolve(value));
};
const q = <T extends Element = HTMLElement>(selector: string) =>
  host.querySelector(selector) as T | null;
const tab = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    (el) => el.textContent === name,
  );
const idField = () => q<HTMLInputElement>('input[id^="file-id-"]')!;
async function typeInput(field: HTMLInputElement, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const typeId = (value: string) => typeInput(idField(), value);
const key = async (field: HTMLElement, name: string) =>
  act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  });
const click = async (el: Element) =>
  act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
const saveButton = () =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((el) =>
    /^Sav/.test(el.textContent ?? ''),
  );

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  calls.load.length = 0;
  calls.save.length = 0;
  calls.options = null;
  useAuthStore.setState({ user: maintainer });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it.each([false, true])(
  'preserves the marker split unless the glyph text is edited (%s)',
  async (edit) => {
    calls.options = [];
    const id = edit ? 'glyph-change' : 'glyph-preserve';
    const loaded = project(id, id);
    const file = { ...newStyleFile('a1', 'markdown'), uid: uid(1) };
    file.format.symbols.arc = { mode: 'replace', text: 'AB', legacySplit: 1 };
    loaded.config.files = [file];
    await open(`/exports/${id}`);
    await resolveLoad(0, loaded);
    const glyph = q<HTMLInputElement>('input[aria-label="Arc: Replace with"]')!;
    expect(glyph.value).toBe('AB');
    expect(glyph.maxLength).toBe(128);
    expect(q('input[aria-label="Arc: Before"]')).toBeNull();
    if (edit) await typeInput(glyph, 'Changed');
    else {
      await typeId('renamed');
      await key(idField(), 'Enter');
    }
    await click(saveButton()!);
    const config = migrateConfig(JSON.parse(JSON.stringify(calls.save[0]!.config)));
    expect(config.files[0]).toMatchObject({
      format: {
        symbols: { arc: edit ? { mode: 'replace', text: 'Changed' } : file.format.symbols.arc },
      },
    });
    if (edit)
      expect((config.files[0] as typeof file).format.symbols.arc).not.toHaveProperty('legacySplit');
    await act(async () =>
      calls.save[0]!.resolve({
        kind: 'saved',
        config,
        revision: 'n'.repeat(40),
        commit: 'c'.repeat(40),
      }),
    );
  },
);

it('gates advanced controls and applies a sandbox-only category after the new pin is ready', async () => {
  const id = 'pinned-options';
  const loaded = project(id, id);
  const file = { ...newStyleFile('a1', 'markdown'), uid: uid(1) };
  file.data.categories = ['armor-set-bonus'];
  loaded.config.files = [file];
  await open(`/exports/${id}`);
  await resolveLoad(0, loaded);
  expect(q('input[aria-label="Arc: Replace with"]')).toBeNull();
  expect(host.textContent).not.toContain('PvP brackets');
  calls.options = [
    { id: 'armor-set-bonus', inventoryItems: false, sandboxPerks: true, empty: true },
  ];
  await typeId('renamed');
  await key(idField(), 'Enter');
  expect(q('input[aria-label="Arc: Replace with"]')).not.toBeNull();
  const armorDisclosure = () =>
    [...host.querySelectorAll('button[aria-expanded="false"]')].find((button) =>
      /^▸\s*Armor/.test(button.textContent ?? ''),
    );
  // The categories skeleton can finish after the advanced controls appear.
  await vi.waitFor(async () => {
    await settle();
    expect(armorDisclosure()).toBeDefined();
  });
  await click(armorDisclosure()!);
  expect(q('input[aria-label="Item hashes: Armor Set Bonuses"]')).toBeNull();
  const sandbox = q<HTMLInputElement>(
    'input[aria-label="Sandbox perk hashes: Armor Set Bonuses"]',
  )!;
  expect(sandbox.checked).toBe(true);
  expect(host.textContent).toContain('No tooltips');
  await act(async () => sandbox.click());
  const openBracket = [...host.querySelectorAll('input')].find(
    (el) => el.labels?.[0]?.textContent === 'Opening bracket',
  )!;
  expect(openBracket.value).toBe('[');
  await typeInput(openBracket, '');
  await click(saveButton()!);
  const config = migrateConfig(calls.save[0]!.config);
  expect(config.files[0]).toMatchObject({
    data: { categories: [], sandboxPerks: [] },
    format: { pvpBrackets: { open: '' } },
  });
  await act(async () =>
    calls.save[0]!.resolve({
      kind: 'saved',
      config,
      revision: 'n'.repeat(40),
      commit: 'c'.repeat(40),
    }),
  );
});

it.each([false, true])(
  'clears a saved unavailable sandbox category (%s clears the group)',
  async (group) => {
    const id = group ? 'unavailable-group' : 'unavailable-category';
    const loaded = project(id, id);
    const file = { ...newStyleFile('a1', 'structured'), uid: uid(1) };
    file.data.sandboxPerks = ['weapon-trait'];
    loaded.config.files = [file];
    calls.options = [
      { id: 'weapon-trait', inventoryItems: true, sandboxPerks: false, empty: false },
    ];
    await open(`/exports/${id}`);
    await resolveLoad(0, loaded);
    await click(
      [...host.querySelectorAll('button')].find((button) =>
        /^▸\s*Weapons/.test(button.textContent ?? ''),
      )!,
    );
    const checkbox = q<HTMLInputElement>(
      `[aria-label="Sandbox perk hashes: ${group ? 'all of Weapons' : 'Weapon Traits'}"]`,
    )!;
    expect(checkbox.checked).toBe(true);
    await act(async () => checkbox.click());
    expect(q('[aria-label^="Sandbox perk hashes:"]')).toBeNull();
    await click(saveButton()!);
    expect(migrateConfig(calls.save[0]!.config).files[0]).toMatchObject({
      data: { sandboxPerks: [] },
    });
  },
);

it('keeps the removal warning after repeated renames of a saved pre-uid file', async () => {
  const id = 'saved-before-uids';
  const loaded = project(id, id, 1);
  delete loaded.config.files[0]!.uid;
  await open(`/exports/${id}`);
  await resolveLoad(0, loaded);
  for (const name of ['renamed', 'renamed-again']) {
    await typeId(name);
    await key(idField(), 'Enter');
    expect(tab(name)).toBeDefined();
    expect(host.textContent).toContain('Remove file');
    expect(host.textContent).toContain('After you save a rename or removal');
  }
  await click(
    [...host.querySelectorAll('button')].find((button) => button.textContent === 'Remove file')!,
  );
  await click(
    [...host.querySelectorAll('button')].find((button) => button.textContent === '+ File')!,
  );
  await typeId('a1');
  await key(idField(), 'Enter');
  expect(tab('a1')).toBeUndefined();
  expect(host.textContent).toContain('The old URL belongs to a saved file');
  expect(host.textContent).toContain('Discard new file');
});

it('restores a remembered glyph after a pre-uid rename on an older pin', async () => {
  const id = 'restore-old-glyph';
  const loaded = project(id, id);
  const file = newStyleFile('a1', 'markdown');
  file.format.symbols.arc = { mode: 'replace', text: 'AB', legacySplit: 1 };
  loaded.config.files = [file];
  await open(`/exports/${id}`);
  await resolveLoad(0, loaded);
  const mode = (label: string) =>
    [...q('[aria-label="Arc mode"]')!.querySelectorAll('button')].find(
      (button) => button.textContent === label,
    )!;
  await click(mode('Drop'));
  await typeId('renamed');
  await key(idField(), 'Enter');
  expect(mode('Replace').disabled).toBe(false);
  await click(mode('Replace'));
  expect(mode('Replace').getAttribute('aria-pressed')).toBe('true');
  expect(q('input[aria-label="Arc: Replace with"]')).toBeNull();
  await click(saveButton()!);
  expect(migrateConfig(calls.save[0]!.config).files[0]).toMatchObject({
    format: { symbols: { arc: { mode: 'replace', text: 'AB', legacySplit: 1 } } },
  });
});

it.each(['conflict', 'saved'] as const)(
  'keeps remembered glyphs after UID assignment (%s)',
  async (outcome) => {
    const id = `pre-uid-${outcome}`;
    const loaded = project(id, id);
    const file = newStyleFile('a1', 'markdown');
    file.format.symbols.arc = { mode: 'replace', text: 'AB', legacySplit: 1 };
    loaded.config.files = [file];
    await open(`/exports/${id}`);
    await resolveLoad(0, loaded);
    const arcMode = (label: string) =>
      [...q('[aria-label="Arc mode"]')!.querySelectorAll('button')].find(
        (button) => button.textContent === label,
      )!;
    await click(arcMode('Drop'));
    await typeId('renamed');
    await key(idField(), 'Enter');
    await click(saveButton()!);
    const migrated = structuredClone(loaded);
    migrated.config.files[0]!.uid = uid(1);
    migrated.revision = 'n'.repeat(40);
    if (outcome === 'conflict') {
      await act(async () => calls.save[0]!.resolve({ kind: 'conflict', message: 'Conflict' }));
      await resolveLoad(1, migrated);
    } else {
      migrated.config = migrateConfig(calls.save[0]!.config);
      migrated.config.files[0]!.uid = uid(1);
      await act(async () =>
        calls.save[0]!.resolve({
          kind: 'saved',
          config: migrated.config,
          revision: migrated.revision,
          commit: null,
        } satisfies SaveOutcome),
      );
      expect(tab('renamed')!.id).toBe(`file-tab-${uid(1)}`);
      expect(arcMode('Replace').disabled).toBe(false);
      await act(async () => navigate('/exports/other'));
      await act(async () => navigate(`/exports/${id}?file=renamed`));
      await resolveLoad(calls.load.map((call) => call.id).lastIndexOf(id), migrated);
    }
    expect(tab('a1')).toBeUndefined();
    expect(location).toBe(`/exports/${id}?file=renamed`);
    expect(arcMode('Replace').disabled).toBe(false);
    await click(arcMode('Replace'));
    await click(saveButton()!);
    expect(calls.save[1]!.revision).toBe(migrated.revision);
    const rebased = migrateConfig(calls.save[1]!.config);
    expect(rebased.files).toMatchObject([
      {
        id: 'renamed',
        uid: uid(1),
        format: { symbols: { arc: { mode: 'replace', text: 'AB', legacySplit: 1 } } },
      },
    ]);
    expect(immutableChanges(migrated.config, rebased)).toEqual([]);
  },
);

it('shows bracket overrides in the Format summary and resets them to their defaults', async () => {
  const id = 'pvp-bracket-reset';
  const loaded = project(id, id);
  const file = { ...newStyleFile('a1', 'structured'), uid: uid(1) };
  file.format.pvpBrackets = { open: '', after: '!' };
  loaded.config.files = [file];
  calls.options = [];
  await open(`/exports/${id}`);
  await resolveLoad(0, loaded);
  expect(host.textContent).toContain('1 changed from Structured');
  await click(
    [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Reset PvP brackets',
    )!,
  );
  expect(host.textContent).toContain('As Structured');
  await click(saveButton()!);
  expect(migrateConfig(calls.save[0]!.config).files[0]).not.toHaveProperty('format.pvpBrackets');
});

describe('ProjectPage state', () => {
  const deletions = [
    {
      path: 'old',
      until: '2027-01-01T00:00:00Z',
      urls: ['p1/v1/old-en.json', 'p1/v1/old-fr.json'],
    },
    { path: 'older', until: '2027-01-02T00:00:00Z', urls: ['p1/v1/older.json'] },
  ];
  async function requestConfirmation(id: string) {
    await open(`/exports/${id}`);
    await resolveLoad(0, project(id, 'Confirmation'));
    await typeId('renamed');
    await key(idField(), 'Enter');
    await click(saveButton()!);
    await act(async () =>
      calls.save[0]!.resolve({
        kind: 'confirmation',
        details: { kind: 'confirm-retained-deletion', deletions },
      }),
    );
  }
  it('lists every kept URL, cancels without retrying, and returns focus to Save', async () => {
    await requestConfirmation('confirm-cancel');
    const dialog = document.querySelector('[role="dialog"]')!;
    for (const entry of deletions)
      for (const url of entry.urls) expect(dialog.textContent).toContain(url);
    expect(calls.save).toHaveLength(1);
    expect(q('#export-file-panel')!.hasAttribute('inert')).toBe(true);
    expect(document.activeElement?.textContent).toBe('Cancel');
    await click(dialog.querySelector('button')!);
    expect(calls.save).toHaveLength(1);
    expect(document.activeElement).toBe(saveButton());
    expect(q('#export-file-panel')!.hasAttribute('inert')).toBe(false);
    expect(tab('renamed')).toBeDefined();
  });
  it('Escape cancels, while confirmation retries the exact revision, config, and deletion list', async () => {
    await requestConfirmation('confirm-keyboard');
    await key(document.activeElement as HTMLElement, 'Escape');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(saveButton());
    await click(saveButton()!);
    await act(async () =>
      calls.save[1]!.resolve({
        kind: 'confirmation',
        details: { kind: 'confirm-retained-deletion', deletions },
      }),
    );
    const confirm = document.querySelector('[role="dialog"] button:last-child')!;
    await click(confirm);
    expect(calls.save).toHaveLength(3);
    expect(calls.save[2]!.revision).toBe(calls.save[1]!.revision);
    expect(calls.save[2]!.config).toBe(calls.save[1]!.config);
    expect(calls.save[2]!.confirmation).toEqual({ confirmDelete: deletions });
    await act(async () =>
      calls.save[2]!.resolve({
        kind: 'saved',
        config: calls.save[2]!.config,
        revision: 's'.repeat(40),
        commit: null,
      }),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(saveButton()!.getAttribute('aria-disabled')).toBe('true');
  });
  it('F3: a renamed second file stays selected and the URL follows', async () => {
    await open('/exports/p1?file=b1');
    await resolveLoad(0, project('p1', 'One'));
    expect(tab('b1')!.getAttribute('aria-selected')).toBe('true');
    await typeId('renamed');
    await key(idField(), 'Enter');
    await settle();
    expect(tab('renamed')!.getAttribute('aria-selected')).toBe('true');
    expect(location).toBe('/exports/p1?file=renamed');
  });

  it('a URL without a file shows the first file (Back from a file tab)', async () => {
    await open('/exports/p8?file=b1');
    await resolveLoad(0, project('p8', 'Eight'));
    expect(tab('b1')!.getAttribute('aria-selected')).toBe('true');
    await act(async () => navigate('/exports/p8'));
    expect(tab('a1')!.getAttribute('aria-selected')).toBe('true');
    expect(location).toBe('/exports/p8');
  });

  it('F4: a pending invalid id does not follow to another file tab', async () => {
    await open('/exports/p2?file=b1');
    await resolveLoad(0, project('p2', 'Two'));
    await typeId('9bad');
    await key(idField(), 'Enter');
    expect(idField().value).toBe('9bad');
    expect(idField().getAttribute('aria-invalid')).toBe('true');
    await click(tab('a1')!);
    expect(idField().value).toBe('a1');
    expect(idField().getAttribute('aria-invalid')).toBeNull();
  });

  it('F4: leaving the field drops an invalid id', async () => {
    await open('/exports/p3');
    await resolveLoad(0, project('p3', 'Three'));
    await typeId('9bad');
    await act(async () => idField().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    expect(idField().value).toBe('a1');
  });

  it('F1: the config is read-only while a save is on its way', async () => {
    await open('/exports/p4');
    await resolveLoad(0, project('p4', 'Four'));
    await typeId('a2');
    await key(idField(), 'Enter');
    await click(saveButton()!);
    expect(calls.save).toHaveLength(1);
    expect(q('#export-file-panel')!.hasAttribute('inert')).toBe(true);
    expect(tab('+ File')).toBeUndefined();
    const add = [...host.querySelectorAll('button')].find((el) => el.textContent === '+ File');
    expect((add as HTMLButtonElement).disabled).toBe(true);
    const saved = structuredClone(calls.save[0]!.config) as ExportConfig;
    await act(async () =>
      calls.save[0]!.resolve({
        kind: 'saved',
        revision: 's'.repeat(40),
        config: saved,
        commit: null,
      } satisfies SaveOutcome),
    );
    expect(q('#export-file-panel')!.hasAttribute('inert')).toBe(false);
    expect(saveButton()!.getAttribute('aria-disabled')).toBe('true');
    expect(tab('a2')).toBeDefined();
  });

  it('F2: a slow load of the previous project never lands on the next one', async () => {
    await open('/exports/pa');
    await act(async () => navigate('/exports/pb'));
    const b = calls.load.findIndex((call) => call.id === 'pb');
    await resolveLoad(b, project('pb', 'Project B'));
    await resolveLoad(
      calls.load.findIndex((call) => call.id === 'pa'),
      project('pa', 'Project A'),
    );
    expect(q('h1')!.textContent).toBe('Project B');
    expect(location).toBe('/exports/pb');
  });

  it('F2: a save reply after leaving does not reach the next project', async () => {
    await open('/exports/pc');
    await resolveLoad(0, project('pc', 'Project C'));
    await typeId('c2');
    await key(idField(), 'Enter');
    await click(saveButton()!);
    await act(async () => navigate('/exports/pd'));
    await resolveLoad(
      calls.load.findIndex((call) => call.id === 'pd'),
      project('pd', 'Project D'),
    );
    await act(async () =>
      calls.save[0]!.resolve({
        kind: 'saved',
        revision: 's'.repeat(40),
        config: { ...project('pc', 'Project C').config },
        commit: null,
      } satisfies SaveOutcome),
    );
    expect(q('h1')!.textContent).toBe('Project D');
    expect(tab('a1')).toBeDefined();
  });

  const addButton = () =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (el) => el.textContent === '+ File',
    )!;
  /** The submitted config as the Worker stores it: new files get a uid. */
  const stored = (index: number) => {
    const config = structuredClone(calls.save[index]!.config) as ExportConfig;
    config.files = config.files.map((file, n) => ({ ...file, uid: file.uid ?? uid(70 + n) }));
    return config;
  };

  it('re-check F1: a save that lands after leaving reaches the project when it comes back', async () => {
    await open('/exports/pe');
    await resolveLoad(0, project('pe', 'Project E', 1));
    await click(addButton());
    expect(tab('descriptions')).toBeDefined();
    await click(saveButton()!);
    await act(async () => navigate('/exports/pf'));
    await resolveLoad(
      calls.load.findIndex((call) => call.id === 'pf'),
      project('pf', 'Project F'),
    );
    const config = stored(0);
    await act(async () =>
      calls.save[0]!.resolve({
        kind: 'saved',
        revision: 's'.repeat(40),
        config,
        commit: null,
      } satisfies SaveOutcome),
    );
    await act(async () => navigate('/exports/pe'));
    const back = calls.load.map((call) => call.id).lastIndexOf('pe');
    await resolveLoad(back, { ...project('pe', 'Project E'), revision: 's'.repeat(40), config });
    const ids = [...host.querySelectorAll('[role="tab"]')].map((el) => el.textContent);
    expect(ids).toEqual(['a1', 'descriptions']);
    expect(saveButton()!.getAttribute('aria-disabled')).toBe('true');
    expect(q('[role="alert"]')).toBeNull();
  });

  it('re-check F1: coming back while the save is on its way waits for its reply', async () => {
    await open('/exports/pg');
    await resolveLoad(0, project('pg', 'Project G', 1));
    await click(addButton());
    await click(saveButton()!);
    await act(async () => navigate('/exports/ph'));
    await act(async () => navigate('/exports/pg'));
    expect(calls.load.filter((call) => call.id === 'pg')).toHaveLength(1);
    expect(saveButton()!.textContent).toBe('Saving…');
    expect(q('#export-file-panel')!.hasAttribute('inert')).toBe(true);
    const config = stored(0);
    await act(async () =>
      calls.save[0]!.resolve({
        kind: 'saved',
        revision: 's'.repeat(40),
        config,
        commit: null,
      } satisfies SaveOutcome),
    );
    expect([...host.querySelectorAll('[role="tab"]')].map((el) => el.textContent)).toEqual([
      'a1',
      'descriptions',
    ]);
    expect(saveButton()!.getAttribute('aria-disabled')).toBe('true');
    expect(q('#export-file-panel')!.hasAttribute('inert')).toBe(false);
  });

  it('re-check 2 F1: a read sent before a save cannot replace its result', async () => {
    await open('/exports/pj');
    const before = project('pj', 'Project J', 1);
    await resolveLoad(0, before);
    await typeId('renamed');
    await key(idField(), 'Enter');
    await act(async () => navigate('/exports/pk'));
    await resolveLoad(1, project('pk', 'Project K'));
    await act(async () => navigate('/exports/pj'));
    // The background read of the cached draft is held across the whole save.
    expect(calls.load).toHaveLength(3);
    await click(saveButton()!);
    const config = structuredClone(calls.save[0]!.config) as ExportConfig;
    await act(async () =>
      calls.save[0]!.resolve({
        kind: 'saved',
        revision: 's'.repeat(40),
        config,
        commit: null,
      } satisfies SaveOutcome),
    );
    await resolveLoad(2, before);
    expect(tab('renamed')).toBeDefined();
    expect(tab('a1')).toBeUndefined();
    expect(saveButton()!.getAttribute('aria-disabled')).toBe('true');
    // Read it again: the cache holds the saved config and revision, not the older read.
    await act(async () => navigate('/exports/pk'));
    await act(async () => navigate('/exports/pj'));
    expect(tab('renamed')).toBeDefined();
  });

  it('re-check F2: renaming an unsaved file keeps its tab and the URL follows', async () => {
    await open('/exports/pi');
    await resolveLoad(0, project('pi', 'Project I', 1));
    await click(addButton());
    expect(tab('descriptions')!.getAttribute('aria-selected')).toBe('true');
    const field = idField();
    await typeId('fresh');
    await key(field, 'Enter');
    expect(tab('fresh')!.getAttribute('aria-selected')).toBe('true');
    expect(location).toBe('/exports/pi?file=fresh');
    expect(idField()).toBe(field);
  });

  it('a new file has element tags on, and the toggle lists On (the default) before Off', async () => {
    await open('/exports/pt');
    await resolveLoad(0, project('pt', 'Project T', 1));
    await click(addButton());
    const toggle = q('[role="group"][aria-label="Element tags mode"]')!;
    const buttons = [...toggle.querySelectorAll('button')];
    expect(buttons.map((el) => el.textContent)).toEqual(['On', 'Off']);
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[0]!.tabIndex).toBe(0);
  });

  it('tag symbols default to On and grey out while element tags is off', async () => {
    await open('/exports/ps');
    await resolveLoad(0, project('ps', 'Project S', 1));
    await click(addButton());
    const buttons = (label: string) => [
      ...q(`[role="group"][aria-label="${label} mode"]`)!.querySelectorAll('button'),
    ];
    expect(buttons('Tag symbols').map((el) => el.textContent)).toEqual(['On', 'Off']);
    expect(buttons('Tag symbols')[0]!.getAttribute('aria-pressed')).toBe('true');
    expect(buttons('Tag symbols').every((el) => !el.disabled)).toBe(true);
    await click(buttons('Element tags')[1]!);
    expect(buttons('Tag symbols').every((el) => el.disabled)).toBe(true);
    expect(host.textContent).toContain('Applies while Element tags is on.');
  });

  const text = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find((el) => el.textContent === label)!;
  const row = (id: string): CategoryAvailability => ({
    id,
    inventoryItems: true,
    sandboxPerks: true,
    empty: false,
  });

  it('a first file waits for the category list, starts filled, and says when it is empty', async () => {
    calls.options = undefined;
    await open('/exports/pu');
    await resolveLoad(0, project('pu', 'Project U', 0));
    expect(host.textContent).toContain('Each file gets its own address for your app to download.');
    expect(text('Add a file').disabled).toBe(true);
    calls.options = [row('weapon-trait')];
    await act(async () => useAuthStore.setState({ user: { ...maintainer } }));
    await click(text('Add a file'));
    expect(host.textContent).toContain('1 category, 1 with sandbox perks');
    const warning = 'No categories ticked: this file will be empty.';
    expect(host.textContent).not.toContain(warning);
    for (const label of ['Item hashes', 'Sandbox perk hashes']) {
      const selector = `input[aria-label="${label}: all of Weapons"]`;
      await vi.waitFor(async () => {
        await settle();
        expect(q(selector)).not.toBeNull();
      });
      await act(async () => q<HTMLInputElement>(selector)!.click());
    }
    expect(host.textContent).toContain(warning);
    expect(saveButton()!.getAttribute('aria-disabled')).toBe('false');
  });

  describe('a save within 30 s of the last one', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
    const saved = (index: number) => calls.save[index]!.config as ExportConfig;
    async function refused(id: string, confirmation = false) {
      await open(`/exports/${id}`);
      await resolveLoad(0, project(id, 'Cooldown'));
      await pass(1000);
      await typeId('first');
      await key(idField(), 'Enter');
      await click(saveButton()!);
      if (confirmation) {
        await act(async () =>
          calls.save[0]!.resolve({
            kind: 'confirmation',
            details: { kind: 'confirm-retained-deletion', deletions },
          }),
        );
        await click(document.querySelector('[role="dialog"] button:last-child')!);
      }
      await act(async () =>
        calls.save
          .at(-1)!
          .resolve({ kind: 'cooldown', message: 'Saved moments ago', retryAfter: 5 }),
      );
    }

    it('counts down, takes further edits, and saves the newest state once', async () => {
      await refused('cool-newest');
      expect(host.textContent).toContain('Your changes save by themselves in 5 s.');
      expect(q('#export-file-panel')!.hasAttribute('inert')).toBe(false);
      await pass(2000);
      expect(host.textContent).toContain('in 3 s.');
      const leaving = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(leaving);
      expect(leaving.defaultPrevented).toBe(true);
      await typeId('second');
      await key(idField(), 'Enter');
      expect(calls.save).toHaveLength(1);
      await pass(4000);
      expect(calls.save).toHaveLength(2);
      expect(saved(1).files[0]!.id).toBe('second');
      await act(async () =>
        calls.save[1]!.resolve({
          kind: 'saved',
          config: saved(1),
          revision: 's'.repeat(40),
          commit: null,
        }),
      );
      await pass(10_000);
      expect(calls.save).toHaveLength(2);
      expect(host.textContent).toContain('Saved. The data site rebuilds within minutes.');
    });

    it('waits for a text field being typed in, then saves what it holds', async () => {
      await refused('cool-typing');
      idField().focus();
      await typeId('sec');
      await pass(8000);
      expect(calls.save).toHaveLength(1);
      expect(host.textContent).toContain('Your changes save when you leave the text field.');
      await typeId('second');
      await act(async () => idField().blur());
      await pass(1000);
      expect(calls.save).toHaveLength(2);
      expect(saved(1).files[0]!.id).toBe('second');
    });

    it('does not save when the edits were undone meanwhile', async () => {
      await refused('cool-undone');
      await typeId('a1');
      await key(idField(), 'Enter');
      expect(host.textContent).not.toContain('save by themselves');
      await pass(10_000);
      expect(calls.save).toHaveLength(1);
    });

    it('waits again when the server refuses the automatic save too', async () => {
      await refused('cool-twice');
      await pass(6000);
      expect(calls.save).toHaveLength(2);
      await act(async () =>
        calls.save[1]!.resolve({ kind: 'cooldown', message: 'Saved moments ago', retryAfter: 4 }),
      );
      expect(host.textContent).toContain('in 4 s.');
      await pass(5000);
      expect(calls.save).toHaveLength(3);
      expect(saved(2).files[0]!.id).toBe('first');
    });

    it('does not send an edit that needs fixing; the person saves after the fix', async () => {
      calls.options = [];
      const id = 'cool-invalid';
      const loaded = project(id, id);
      const file = { ...newStyleFile('a1', 'markdown'), uid: uid(1) };
      file.format.symbols.arc = { mode: 'replace', text: 'A' };
      loaded.config.files = [file];
      await open(`/exports/${id}`);
      await resolveLoad(0, loaded);
      await pass(1000);
      const glyph = () => q<HTMLInputElement>('input[aria-label="Arc: Replace with"]')!;
      await typeInput(glyph(), 'B');
      await click(saveButton()!);
      await act(async () =>
        calls.save[0]!.resolve({ kind: 'cooldown', message: 'Saved moments ago', retryAfter: 5 }),
      );
      await typeInput(glyph(), 'x'.repeat(200));
      expect(host.textContent).toContain('One field needs fixing');
      await pass(8000);
      expect(calls.save).toHaveLength(1);
      await typeInput(glyph(), 'C');
      expect(saveButton()!.getAttribute('aria-disabled')).toBe('false');
      await click(saveButton()!);
      expect(calls.save).toHaveLength(2);
    });

    it('keeps the confirmation the refused save carried', async () => {
      await refused('cool-confirmed', true);
      await pass(6000);
      expect(calls.save).toHaveLength(3);
      expect(calls.save[2]!.confirmation).toEqual({ confirmDelete: deletions });
    });
  });

  it('F5: Old URLs stay manageable with no active file', async () => {
    await open('/exports/p5');
    const loaded = project('p5', 'Five', 0);
    loaded.config.retained = [
      {
        path: 'p5/v1/old.json',
        uid: uid(9),
        formatVersion: 1,
        snapshot: { id: 'old', uid: uid(9), formatVersion: 1, preset: 'dim' },
        until: '2026-01-01T00:00:00.000Z',
      },
    ];
    await resolveLoad(0, loaded);
    expect(host.textContent).toContain('This project has no files yet');
    expect([...host.querySelectorAll('h2')].map((el) => el.textContent)).toContain('Old URLs');
    expect(host.textContent).toContain('p5/v1/old.json');
  });

  it('F7: another account never sees a cached draft it cannot read', async () => {
    await open('/exports/p7');
    await resolveLoad(0, project('p7', 'Seven'));
    await typeId('draft');
    await key(idField(), 'Enter');
    await act(async () => useAuthStore.setState({ user: partner }));
    // The new account's own read is refused: nothing of the old draft stays on screen.
    expect(host.textContent).not.toContain('draft');
    await act(async () =>
      calls.load.at(-1)!.reject(new ExportsError(403, 'This project is not yours')),
    );
    expect(q('[role="alert"]')!.textContent).toContain('cannot open this export project');
    expect(saveButton()).toBeUndefined();
    expect(host.querySelector('input')).toBeNull();
  });
});
