// Page state of a project (spec section 8) and every edit the page makes, as pure functions.
// The page edits the config itself (G-ROUNDTRIP: config -> page state -> config is identical), and
// every edit keeps key and list order, so undoing an edit by hand gives back the saved bytes.
import { currentCategoryKey, isHistoryOnlyCategory } from '@clarity/core';
import {
  exportLanguages,
  fileUrls,
  isGlyphSymbol,
  isLegacyFile,
  styles,
  symbolIds,
  type ExportConfig,
  type ExportFile,
  type FileData,
  type FileFormat,
  type LegacyPreset,
  type Shape,
  type StyleFile,
  type SymbolId,
  type SymbolRule,
} from '@clarity/export/config';
import {
  defaultData,
  legacyPresets,
  newStyleFile,
  styleShapes,
  type CategoryAvailability,
  type Style,
} from '@clarity/export';

export type Preset = Style | LegacyPreset;
export const presets: readonly Preset[] = [...styles, ...legacyPresets];

export interface ProjectState {
  /** The config as last loaded or saved, and its revision (CAS). */
  saved: ExportConfig;
  revision: string;
  /** The config being edited. */
  config: ExportConfig;
  /** Replace values a row had before it switched mode, so switching back restores them. */
  memory: Readonly<Record<string, unknown>>;
  /** Current id to saved id for files stored before the Worker assigned uids. */
  savedIds: ReadonlyMap<string, string>;
  /** Drafts moved to a free URL during the last conflict reload. */
  relocatedDrafts?: readonly { from: string; to: string }[];
}

export function fromConfig(
  config: ExportConfig,
  revision: string,
  previous?: ProjectState | null,
): ProjectState {
  let memory = previous?.memory ?? {};
  for (const file of previous?.config.files ?? []) {
    const stored = config.files.find((candidate) =>
      file.uid ? candidate.uid === file.uid : candidate.id === file.id,
    );
    memory = moveMemory(memory, fileKey(file), stored && fileKey(stored));
  }
  return {
    saved: config,
    revision,
    config,
    memory,
    savedIds: new Map(config.files.filter((file) => !file.uid).map(({ id }) => [id, id])),
  };
}
export const toConfig = (state: ProjectState): ExportConfig => state.config;
export const isDirty = (state: ProjectState) =>
  JSON.stringify(state.config) !== JSON.stringify(state.saved);

/** A file's identity across renames: its uid once saved, else its id. */
export const fileKey = (file: Pick<ExportFile, 'id' | 'uid'>) => file.uid ?? `new:${file.id}`;

/** The saved version of a file, for list order, live-file checks, and removal. */
export const savedFile = (state: ProjectState, file: ExportFile) =>
  state.saved.files.find((candidate) =>
    file.uid ? candidate.uid === file.uid : candidate.id === state.savedIds.get(file.id),
  );

/** A style file's languages in the engine's order; none for a legacy file. */
export const fileLanguages = (file: ExportFile): string[] =>
  isLegacyFile(file)
    ? []
    : exportLanguages.filter((language) => file.data.languages.includes(language));

/** The language the preview shows: the one picked while the file has it, else its first. */
export const shownLanguage = (file: ExportFile, picked: string | null): string | null => {
  const languages = fileLanguages(file);
  return picked !== null && languages.includes(picked) ? picked : (languages[0] ?? null);
};

/** The URL of a file that holds `language` (the whole file, or that language's file). */
export const urlFor = (projectId: string, file: ExportFile, language: string | null) => {
  const urls = fileUrls(projectId, file);
  return (
    urls.find((url) => language !== null && (url.languages as string[]).includes(language)) ??
    urls[0]!
  ).path;
};

// Format rows ---------------------------------------------------------------------------------

export type RuleRow = 'titles' | 'links' | 'elementTags' | 'elementSymbols' | 'spacer';
export type FormatRow = SymbolId | RuleRow;
export const ruleRows: readonly RuleRow[] = [
  'titles',
  'links',
  'elementTags',
  'elementSymbols',
  'spacer',
];
export const formatRows: readonly FormatRow[] = [...symbolIds, ...ruleRows];
const isRuleRow = (row: FormatRow): row is RuleRow => (ruleRows as readonly string[]).includes(row);

/** The format a style seeds, for this file's shape (what "changed from preset" compares with). */
export const presetFormat = (file: StyleFile): FileFormat =>
  newStyleFile(file.id, file.preset, file.data, file.shape).format;

export function rowValue(format: FileFormat, row: FormatRow, shape: Shape = 'lines'): unknown {
  // Element symbols are on unless a file turns them off (older configs have no key).
  if (row === 'elementSymbols') return format.elementSymbols ?? true;
  if (isRuleRow(row)) return format[row];
  return (
    format.symbols[row] ??
    (row === 'arrow'
      ? shape === 'text'
        ? { mode: 'replace', before: '→', after: '' }
        : { mode: 'keep' }
      : undefined)
  );
}

export const glyphReplacement = (rule: Extract<SymbolRule, { mode: 'replace' }>) =>
  rule.text ?? (rule.before ?? '') + (rule.after ?? '');

export function rowChanged(file: StyleFile, row: FormatRow) {
  const comparable = (format: FileFormat) => {
    const value = rowValue(format, row, file.shape);
    if (isGlyphSymbol(row)) {
      const rule = value as SymbolRule | undefined;
      if (rule?.mode === 'replace') return glyphReplacement(rule);
    }
    return value;
  };
  return JSON.stringify(comparable(file.format)) !== JSON.stringify(comparable(presetFormat(file)));
}

export const changedRows = (file: StyleFile, rows: readonly FormatRow[] = formatRows) =>
  rows.filter((row) => rowChanged(file, row));

function withRow(format: FileFormat, row: FormatRow, value: unknown): FileFormat {
  if (row === 'elementSymbols') {
    // On is the default: the key is written only to turn the symbols off.
    if (value === false) return { ...format, elementSymbols: false };
    const rest = { ...format };
    delete rest.elementSymbols;
    return rest;
  }
  if (isRuleRow(row)) return { ...format, [row]: value } as FileFormat;
  const symbols = { ...format.symbols };
  if (value === undefined) delete symbols[row];
  else symbols[row] = value as SymbolRule;
  return { ...format, symbols };
}

// Data lists keep the saved order, so toggling an entry off and on again restores the bytes.
function ordered<T>(list: readonly T[], saved: readonly T[] | undefined): T[] {
  if (!saved) return [...list];
  const rank = (value: T) => {
    const index = saved.indexOf(value);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };
  return list
    .map((value, index) => ({ value, index }))
    .sort((a, b) => rank(a.value) - rank(b.value) || a.index - b.index)
    .map(({ value }) => value);
}

// State edits ---------------------------------------------------------------------------------

function editFile(
  state: ProjectState,
  key: string,
  edit: (file: ExportFile) => ExportFile,
  memory = state.memory,
): ProjectState {
  const files = state.config.files.map((file) => (fileKey(file) === key ? edit(file) : file));
  return { ...state, config: { ...state.config, files }, memory };
}

const styleOnly = (file: ExportFile, edit: (file: StyleFile) => StyleFile): ExportFile =>
  isLegacyFile(file) ? file : edit(file);

/** Sets one format row. Leaving Replace (or Inline) remembers its values for the way back. */
export function setArrowFallback(
  state: ProjectState,
  key: string,
  fallback: boolean,
): ProjectState {
  return editFile(state, key, (file) => {
    if (!isLegacyFile(file) || file.preset !== 'clarityV2') return file;
    const next = { ...file };
    if (fallback) next.arrowFallback = true;
    else if (
      state.saved.files.some(
        (saved) => saved.id === file.id && isLegacyFile(saved) && saved.arrowFallback === false,
      )
    )
      next.arrowFallback = false;
    else delete next.arrowFallback;
    return next;
  });
}

export function setRow(state: ProjectState, key: string, row: FormatRow, value: unknown) {
  const file = state.config.files.find((candidate) => fileKey(candidate) === key);
  if (!file || isLegacyFile(file)) return state;
  const memoryKey = `${key}:${row}`;
  const current = rowValue(file.format, row, file.shape) as { mode?: string } | undefined;
  let memory = state.memory;
  if (current?.mode === 'replace' || current?.mode === 'inline')
    memory = { ...memory, [memoryKey]: current };
  return editFile(
    state,
    key,
    (target) =>
      styleOnly(target, (style) => ({ ...style, format: withRow(style.format, row, value) })),
    memory,
  );
}

/** The rule a mode button sets: Replace/Inline come back with their remembered values. */
export function ruleForMode(
  state: ProjectState,
  file: StyleFile,
  row: FormatRow,
  mode: string,
): unknown {
  const remembered = state.memory[`${fileKey(file)}:${row}`] as { mode?: string } | undefined;
  if (remembered?.mode === mode) return remembered;
  const preset = rowValue(presetFormat(file), row, file.shape) as { mode?: string } | undefined;
  if (preset?.mode === mode) return preset;
  if (mode === 'replace' && isGlyphSymbol(row)) return { mode, text: row === 'arrow' ? '→' : '' };
  if (mode === 'replace')
    return row === 'links' ? { mode, pattern: ['', '', '', ''] } : { mode, before: '', after: '' };
  if (mode === 'inline') return { mode, pattern: ['', '', '', ''] };
  return { mode };
}

export const resetRow = (state: ProjectState, key: string, row: FormatRow) => {
  const file = state.config.files.find((candidate) => fileKey(candidate) === key);
  if (!file || isLegacyFile(file)) return state;
  return setRow(state, key, row, structuredClone(rowValue(presetFormat(file), row, file.shape)));
};

export const resetRows = (state: ProjectState, key: string, rows: readonly FormatRow[]) =>
  rows.reduce((next, row) => resetRow(next, key, row), state);

export const bracketDefaults = { open: '[', close: ']', before: '', after: '' };

export const pvpBracketsChanged = (file: StyleFile) =>
  (Object.keys(bracketDefaults) as (keyof typeof bracketDefaults)[]).some((field) => {
    const value = file.format.pvpBrackets?.[field];
    return value !== undefined && value !== bracketDefaults[field];
  });

export const resetPvpBrackets = (state: ProjectState, key: string) =>
  editFile(state, key, (file) =>
    styleOnly(file, (style) => {
      const format = { ...style.format };
      delete format.pvpBrackets;
      return { ...style, format };
    }),
  );

export function setPvpBracket(
  state: ProjectState,
  key: string,
  field: keyof typeof bracketDefaults,
  value: string,
): ProjectState {
  return editFile(state, key, (file) =>
    styleOnly(file, (style) => {
      const brackets = { ...style.format.pvpBrackets };
      if (value === bracketDefaults[field]) delete brackets[field];
      else brackets[field] = value;
      const format = { ...style.format };
      if (Object.keys(brackets).length) format.pvpBrackets = brackets;
      else delete format.pvpBrackets;
      return { ...style, format };
    }),
  );
}

/** Switches a file's style. A style keeps the data; a legacy preset takes none (frozen). */
export function setPreset(state: ProjectState, key: string, preset: Preset): ProjectState {
  return editFile(state, key, (file) => {
    if (file.preset === preset) return file;
    const uid = file.uid ? { uid: file.uid } : {};
    if ((legacyPresets as readonly string[]).includes(preset))
      return { id: file.id, ...uid, formatVersion: 1, preset: preset as LegacyPreset };
    const style = preset as Style;
    const data = isLegacyFile(file) ? undefined : file.data;
    const seeded = newStyleFile(file.id, style, data, styleShapes[style]);
    return { ...seeded, ...uid };
  });
}

/** Lines keep spans; text has no `keep`, so kept symbols, titles, and links drop. */
export const setShape = (state: ProjectState, key: string, shape: Shape) =>
  editFile(state, key, (file) =>
    styleOnly(file, (style) => {
      if (style.shape === shape) return style;
      const reshaped = newStyleFile(style.id, style.preset, style.data, shape);
      const format = structuredClone(style.format);
      if (shape === 'text') {
        for (const symbol of symbolIds)
          if (format.symbols[symbol]?.mode === 'keep')
            format.symbols[symbol] =
              symbol === 'arrow' ? { mode: 'replace', before: '→', after: '' } : { mode: 'drop' };
        if (format.titles.mode === 'keep') format.titles = { mode: 'drop' };
        if (format.links.mode === 'keep') format.links = { mode: 'drop' };
      }
      return { ...style, shape: reshaped.shape, format };
    }),
  );

export function setData<K extends keyof FileData>(
  state: ProjectState,
  key: string,
  field: K,
  value: FileData[K],
): ProjectState {
  return editFile(state, key, (file) =>
    styleOnly(file, (style) => {
      const saved = savedFile(state, style);
      const savedValue = saved && !isLegacyFile(saved) ? saved.data[field] : undefined;
      const next = Array.isArray(value)
        ? (ordered(value as unknown[], savedValue as unknown[] | undefined) as FileData[K])
        : value;
      return { ...style, data: { ...style.data, [field]: next } };
    }),
  );
}

/** Adds or removes entries of a data list (categories, sandbox perks, languages, keys). */
export function toggleData(
  state: ProjectState,
  key: string,
  field: 'categories' | 'sandboxPerks' | 'languages' | 'keys',
  values: readonly string[],
  on: boolean,
): ProjectState {
  const file = state.config.files.find((candidate) => fileKey(candidate) === key);
  if (!file || isLegacyFile(file)) return state;
  const current = file.data[field] as readonly string[];
  const compare =
    field === 'categories' || field === 'sandboxPerks'
      ? currentCategoryKey
      : (value: string) => value;
  const oldKeys = new Set(current.map(compare));
  const changedKeys = new Set(values.map(compare));
  const next = on
    ? [...current, ...[...changedKeys].filter((value) => !oldKeys.has(value))]
    : current.filter((value) => !changedKeys.has(compare(value)));
  return setData(state, key, field, next as FileData[typeof field]);
}

export function renameFile(state: ProjectState, key: string, id: string): ProjectState {
  const file = state.config.files.find((candidate) => fileKey(candidate) === key);
  if (!file || file.id === id) return state;
  const savedIds = new Map(state.savedIds);
  const original = savedIds.get(file.id);
  if (!file.uid && original !== undefined) {
    savedIds.delete(file.id);
    savedIds.set(id, original);
  }
  const renamed = { ...file, id };
  return editFile(
    { ...state, savedIds },
    key,
    () => renamed,
    moveMemory(state.memory, key, fileKey(renamed)),
  );
}

/** Move a file's format values when its local key changes, or clear them on removal. */
function moveMemory(
  memory: ProjectState['memory'],
  from: string,
  to?: string,
): ProjectState['memory'] {
  if (from === to) return memory;
  const prefix = `${from}:`;
  const next = { ...memory };
  for (const [key, value] of Object.entries(memory)) {
    if (!key.startsWith(prefix)) continue;
    delete next[key];
    if (to) next[`${to}:${key.slice(prefix.length)}`] = value;
  }
  return next;
}

/** A free file id: `descriptions`, then `file-2`, `file-3`. */
export function newFileId(config: ExportConfig): string {
  const taken = new Set([
    ...config.files.map((file) => file.id),
    ...(config.retained ?? []).map((entry) => entry.snapshot.id),
  ]);
  if (!taken.has('descriptions')) return 'descriptions';
  for (let n = 2; ; n++) if (!taken.has(`file-${n}`)) return `file-${n}`;
}

type CategoryLists = Pick<FileData, 'categories' | 'sandboxPerks'>;

/**
 * Every category a file can hold, per list: what a new file starts with. `options` is the published
 * engine's list; without one (it is older, or failed to load), `catalog` counts for both lists, as
 * in the category table.
 */
export function everyCategory(
  options: readonly CategoryAvailability[] | null,
  catalog: readonly { id: string }[] = [],
): CategoryLists {
  if (options)
    return {
      categories: options.filter((row) => row.inventoryItems).map(({ id }) => id),
      sandboxPerks: options.filter((row) => row.sandboxPerks).map(({ id }) => id),
    };
  const ids = catalog
    .map(({ id }) => currentCategoryKey(id))
    .filter((id) => !isHistoryOnlyCategory(id));
  return { categories: ids, sandboxPerks: ids };
}

export function addFile(
  state: ProjectState,
  preset: Style = 'structured',
  lists?: CategoryLists,
): ProjectState {
  const id = newFileId({
    ...state.config,
    files: [...state.config.files, ...state.saved.files.filter((file) => !file.uid)],
  });
  const file = newStyleFile(id, preset, { ...defaultData(), ...lists });
  return { ...state, config: { ...state.config, files: [...state.config.files, file] } };
}

export function removeFile(state: ProjectState, key: string): ProjectState {
  const savedIds = new Map(state.savedIds);
  const file = state.config.files.find((candidate) => fileKey(candidate) === key);
  if (file && !file.uid) savedIds.delete(file.id);
  return {
    ...state,
    savedIds,
    memory: moveMemory(state.memory, key),
    config: {
      ...state.config,
      files: state.config.files.filter((file) => fileKey(file) !== key),
    },
  };
}

/** Maintainers delete a retained URL once its window has ended (spec section 5). */
export function removeRetained(state: ProjectState, path: string): ProjectState {
  const retained = (state.config.retained ?? []).filter((entry) => entry.path !== path);
  const config = { ...state.config };
  if (retained.length || state.saved.retained) config.retained = retained;
  else delete config.retained;
  return { ...state, config };
}

/**
 * After a 409: the newest stored config becomes the base, and the edits stay on top. Files the
 * page did not change take the stored version; changed files keep the page's version.
 */
export function rebase(state: ProjectState, stored: ExportConfig, revision: string): ProjectState {
  const changed = (file: ExportFile) => {
    const before = savedFile(state, file);
    return !before || JSON.stringify(before) !== JSON.stringify(file);
  };
  const files: ExportFile[] = [];
  let memory = state.memory;
  const relocatedDrafts: { from: string; to: string }[] = [];
  const preUidIds = new Set(state.saved.files.filter((file) => !file.uid).map(({ id }) => id));
  // Files the store has that the page's saved copy does not: created since (by this page's own
  // save, or someone else's). A page file without a uid and the same id is that file.
  const created = stored.files.filter(
    (fresh) =>
      fresh.uid &&
      !preUidIds.has(fresh.id) &&
      !state.saved.files.some((file) => file.uid === fresh.uid),
  );
  for (const file of state.config.files) {
    const savedId = state.savedIds.get(file.id);
    if (
      !file.uid &&
      savedId === undefined &&
      preUidIds.has(file.id) &&
      (stored.files.some((fresh) => fresh.id === file.id) ||
        stored.retained?.some((entry) => entry.snapshot.id === file.id))
    ) {
      // The old URL still belongs to the saved file. Keep the draft at a free URL.
      const id = newFileId({
        ...stored,
        files: [...stored.files, ...state.config.files, ...files],
      });
      const relocated = { ...file, id };
      relocatedDrafts.push({ from: file.id, to: id });
      memory = moveMemory(memory, fileKey(file), fileKey(relocated));
      files.push(relocated);
      continue;
    }
    const twin =
      !file.uid &&
      (savedId === undefined
        ? created.find((fresh) => fresh.id === file.id)
        : stored.files.find((fresh) => fresh.uid && fresh.id === savedId));
    if (twin) {
      const bare = JSON.stringify(twin, (name, value: unknown) =>
        name === 'uid' ? undefined : value,
      );
      const rebased =
        (savedId !== undefined && !changed(file)) || bare === JSON.stringify(file)
          ? twin
          : { ...file, uid: twin.uid };
      memory = moveMemory(memory, fileKey(file), fileKey(rebased));
      files.push(rebased);
    } else if (changed(file)) files.push(file);
    else {
      const fresh = stored.files.find((candidate) =>
        file.uid ? candidate.uid === file.uid : candidate.id === savedId,
      );
      if (fresh) files.push(fresh);
    }
  }
  // Files someone else added stay, unless the page removed them before.
  for (const fresh of created) if (!files.some((file) => file.uid === fresh.uid)) files.push(fresh);
  const config: ExportConfig = { ...stored, files };
  if (JSON.stringify(state.config.retained) !== JSON.stringify(state.saved.retained))
    config.retained = state.config.retained;
  const savedIds = new Map<string, string>();
  for (const file of files) {
    const original = state.savedIds.get(file.id);
    if (!file.uid && original !== undefined && stored.files.some((fresh) => fresh.id === original))
      savedIds.set(file.id, original);
  }
  return { saved: stored, revision, config, memory, savedIds, relocatedDrafts };
}

/** The style files' presets without the legacy ones, for the style select. */
export const isStyle = (preset: string): preset is Style =>
  (styles as readonly string[]).includes(preset);

export const legacyLabel = (preset: LegacyPreset) =>
  preset === 'clarityV2' ? 'Legacy: clarityV2' : `Legacy: ${preset}.json`;
