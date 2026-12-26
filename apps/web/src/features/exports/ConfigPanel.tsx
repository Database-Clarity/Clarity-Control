import { SkeletonBoundary } from '../../ui/Skeleton';
import { currentCategoryKey, hasTooltipText, isHistoryOnlyCategory } from '@clarity/core';
// The config column (spec section 8): the file (id, style, shape), Data (category tree with
// Item hashes and Sandbox perk hashes columns, languages, files, keys, include flags), and Format
// (one 28px row per symbol and rule; changed-from-preset markers and Reset per row and section).
import {
  deployedLegacyPresets,
  legacyPresets,
  styleShapes,
  type CategoryAvailability,
  type Style,
} from '@clarity/export';
import {
  configLimits,
  exportLanguages,
  fileUrls,
  isGlyphSymbol,
  isLegacyFile,
  isValidId,
  styles as styleNames,
  symbolIds,
  type ExportFile,
  type FileData,
  type ItemKey,
  type StyleFile,
  type SymbolRule,
} from '@clarity/export/config';
import {
  memo,
  useCallback,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { categoryDisplay, categoryGroups, presentCategories } from '../../services/categoryLabels';
import { useDataStore } from '../../stores/data';
import { EnhancedArrow } from '../../ui/EnhancedArrow';
import { When } from '../../ui/When';
import { classNames } from '../preview/TooltipPreview';
import { itemFor } from '../navigation/catalog';
import { languageLabel } from '../../languageLabels';
import {
  changedRows,
  bracketDefaults,
  glyphReplacement,
  legacyLabel,
  pvpBracketsChanged,
  removeFile,
  removeRetained,
  renameFile,
  resetPvpBrackets,
  resetRow,
  resetRows,
  ruleForMode,
  rowChanged,
  rowValue,
  savedFile,
  ruleRows,
  setData,
  setArrowFallback,
  setPreset,
  setPvpBracket,
  setRow,
  setShape,
  toggleData,
  type FormatRow,
  type Preset,
  type ProjectState,
  type RuleRow,
} from './configModel';
import styles from './Exports.module.scss';

type Update = (next: (state: ProjectState) => ProjectState) => void;

export function ConfigPanel({
  options,
  state,
  file,
  fileKey: key,
  maintainer,
  projectId,
  onChange,
  onRemoved,
  onRenamed,
}: {
  options?: readonly CategoryAvailability[] | null;
  state: ProjectState;
  file: ExportFile;
  fileKey: string;
  maintainer: boolean;
  projectId: string;
  onChange(next: (state: ProjectState) => ProjectState): void;
  onRemoved(): void;
  /** The file's new id, in the same update as the rename (the tab and URL follow it). */
  onRenamed(id: string): void;
}) {
  const update: Update = onChange;
  return (
    <div className={styles.config}>
      {/* Keyed by the tab: a pending id never carries over to another file, and a rename (which
          changes an unsaved file's key) keeps the field mounted and focused. */}
      <FileSection
        key={state.config.files.indexOf(file)}
        state={state}
        file={file}
        projectId={projectId}
        fileKey={key}
        update={update}
        onRemoved={onRemoved}
        onRenamed={onRenamed}
      />
      {isLegacyFile(file) ? (
        <>
          <LegacyNote preset={file.preset} />
          {file.preset === 'clarityV2' && (
            <Section title="Format">
              <Flag
                label="Use → instead of the arrow symbol"
                title="Exports the portable → character instead of the arrow drawing"
                checked={file.arrowFallback ?? false}
                onChange={(fallback) =>
                  update((current) => setArrowFallback(current, key, fallback))
                }
              />
            </Section>
          )}
        </>
      ) : (
        <>
          <DataSection
            options={options}
            file={file}
            saved={savedFile(state, file)}
            fileKey={key}
            projectId={projectId}
            update={update}
          />
          <FormatSection
            file={file}
            fileKey={key}
            memory={state.memory}
            update={update}
            advanced={!!options}
          />
        </>
      )}
      <RetainedSection
        state={state}
        maintainer={maintainer}
        projectId={projectId}
        update={update}
      />
    </div>
  );
}

function Section({
  title,
  aside,
  about,
  children,
}: {
  title: string;
  aside?: ReactNode;
  /** What this section changes in the output, in one line. */
  about?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={styles.section} aria-labelledby={id}>
      <div className={styles.sectionHeader}>
        <h2 id={id} className={styles.sectionTitle}>
          {title}
        </h2>
        {aside}
      </div>
      {about && <p className={styles.about}>{about}</p>}
      {children}
    </section>
  );
}

// File ----------------------------------------------------------------------------------------

function FileSection({
  state,
  file,
  projectId,
  fileKey: key,
  update,
  onRemoved,
  onRenamed,
}: {
  state: ProjectState;
  file: ExportFile;
  projectId: string;
  fileKey: string;
  update: Update;
  onRemoved(): void;
  onRenamed(id: string): void;
}) {
  const [draftId, setDraftId] = useState<string | null>(null);
  const saved = savedFile(state, file);
  const idValue = draftId ?? file.id;
  const taken = state.config.files.some((other) => other !== file && other.id === idValue);
  const reserved = state.saved.files.some(
    (other) => !other.uid && other !== saved && other.id === idValue,
  );
  const idProblem = !isValidId(idValue)
    ? '2–32 of a–z, 0–9, -; starts with a letter'
    : taken
      ? 'Another file has this id'
      : reserved
        ? 'The old URL belongs to a saved file'
        : null;
  // Enter keeps an invalid id on screen with its problem; leaving the field drops it, so the
  // field always ends up showing the id the config holds.
  const commitId = (leaving: boolean) => {
    if (draftId === null) return;
    if (!idProblem && draftId !== file.id) {
      update((current) => renameFile(current, key, draftId));
      onRenamed(draftId);
    }
    if (!idProblem || leaving) setDraftId(null);
  };
  const removalHelp = useId();
  return (
    <Section
      title="File"
      aside={
        <button
          type="button"
          className={`${styles.sectionAside} ${styles.button} ${styles.danger}`}
          aria-describedby={saved ? removalHelp : undefined}
          onClick={() => {
            update((current) => removeFile(current, key));
            onRemoved();
          }}
        >
          {saved ? 'Remove file' : 'Discard new file'}
        </button>
      }
    >
      <div className={styles.formGrid}>
        <label className={styles.formLabel} htmlFor={`file-id-${key}`}>
          File id
        </label>
        <div className={styles.formControl}>
          <input
            id={`file-id-${key}`}
            className={styles.field}
            value={idValue}
            maxLength={32}
            spellCheck={false}
            aria-invalid={idProblem ? true : undefined}
            aria-describedby={idProblem ? `file-id-problem-${key}` : `file-id-help-${key}`}
            onChange={(event) => setDraftId(event.target.value.toLowerCase())}
            onBlur={() => commitId(true)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commitId(false);
              if (event.key === 'Escape') setDraftId(null);
            }}
          />
          {idProblem ? (
            <span id={`file-id-problem-${key}`} className={styles.badText}>
              {idProblem}
            </span>
          ) : (
            <span id={`file-id-help-${key}`} className={styles.path}>
              {projectId}/v{file.formatVersion}/{idValue}
              {!isLegacyFile(file) && file.data.languageFiles === 'perLanguage'
                ? '/<language>'
                : ''}
              .json
            </span>
          )}
        </div>
        <label className={styles.formLabel} htmlFor={`file-style-${key}`}>
          Style
        </label>
        <div className={styles.formControl}>
          <select
            id={`file-style-${key}`}
            className={styles.select}
            value={file.preset}
            onChange={(event) =>
              update((current) => setPreset(current, key, event.target.value as Preset))
            }
          >
            <optgroup label="Format v2 styles">
              {styleNames.map((style) => (
                <option key={style} value={style}>
                  {styleLabel(style)}
                </option>
              ))}
            </optgroup>
            <optgroup label="Legacy (frozen, byte-identical)">
              {legacyPresets.map((preset) => (
                <option key={preset} value={preset}>
                  {legacyLabel(preset)}
                </option>
              ))}
            </optgroup>
          </select>
          {!isLegacyFile(file) && (
            <span className={styles.hint}>
              {/* The style's own line describes its default shape; another shape has its own line. */}
              {file.shape === styleShapes[file.preset] && `${styleAbout[file.preset]} `}
              Switching style resets the Format rows.
            </span>
          )}
        </div>
        {!isLegacyFile(file) && (
          <>
            <span className={styles.formLabel} id={`file-shape-${key}`}>
              Shape
            </span>
            <div className={styles.formControl}>
              <Segmented
                label="Shape"
                value={file.shape}
                options={[
                  { value: 'lines', label: 'Lines' },
                  { value: 'text', label: 'Text' },
                ]}
                onChange={(shape) => update((current) => setShape(current, key, shape))}
              />
              <span className={styles.hint}>
                {file.shape === 'lines'
                  ? 'Each line lists parts (text, symbols, links, and notes). Keep passes symbols and styles to your app.'
                  : 'One string per language. Choose which symbols and styles to drop or replace with text.'}
              </span>
            </div>
          </>
        )}
        {saved && (
          <p id={removalHelp} className={styles.fileFoot}>
            After you save a rename or removal, the old URL keeps updating for 3 months, then
            expires.
          </p>
        )}
      </div>
    </Section>
  );
}

const styleAbout: Record<Style, string> = {
  structured: 'Your app draws the symbols, styles, notes, and links from structured lines.',
  markdown:
    'One Markdown string with **bold**, symbols as labels like [Arc], and links as [text](<url>).',
  plain: 'One plain string: text only, with → for arrows.',
};

const styleLabel = (style: Style) =>
  ({
    structured: 'Structured (lines)',
    markdown: 'Markdown',
    plain: 'Plain text',
  })[style];

function LegacyNote({ preset }: { preset: ExportFile['preset'] }) {
  const deployed = (deployedLegacyPresets as readonly string[]).includes(preset);
  return (
    <Section title="Legacy: unchanged">
      <p className={styles.note}>
        {deployed
          ? `This file is byte-identical to ${preset}.json at the old URL; the preview shows the deployed file. `
          : 'clarityV2 has no file at the old URLs; the preview builds it from the published data. '}
        Choosing a style leaves legacy mode and makes every part of the file customisable.
      </p>
    </Section>
  );
}

// Data ----------------------------------------------------------------------------------------

function DataSection({
  options,
  file,
  saved,
  fileKey: key,
  projectId,
  update,
}: {
  options?: readonly CategoryAvailability[] | null;
  file: StyleFile;
  /** The file as last saved (none for a new file). */
  saved: ExportFile | undefined;
  fileKey: string;
  projectId: string;
  update: Update;
}) {
  const data = useDataStore((state) => state.data);
  const categories = useMemo(
    () =>
      options
        ? presentCategories(
            options.map(({ id }) => ({ id: currentCategoryKey(id), ...categoryDisplay(id) })),
          )
        : data?.categories.map((category) => ({
            ...category,
            id: currentCategoryKey(category.id),
          })),
    [data?.categories, options],
  );
  const available = useMemo(
    () =>
      options
        ? new Map(options.map((category) => [currentCategoryKey(category.id), category]))
        : null,
    [options],
  );
  const emptyCategories = useMemo(() => {
    if (options)
      return new Set(
        options.filter((category) => category.empty).map(({ id }) => currentCategoryKey(id)),
      );
    const empty = new Set(data?.categories.map((category) => currentCategoryKey(category.id)));
    if (!data) return empty;
    for (const tooltip of Object.values(data.bundle.tooltips)) {
      if (!hasTooltipText(tooltip)) continue;
      const category = itemFor(tooltip.hash, data)?.categoryId;
      if (category) empty.delete(currentCategoryKey(category));
    }
    return empty;
  }, [data, options]);
  const sandboxOnly = useMemo(
    () =>
      new Set(
        options
          ?.filter((row) => row.sandboxPerks && !row.inventoryItems)
          .map(({ id }) => currentCategoryKey(id)),
      ),
    [options],
  );
  const itemSelections = [...new Set(file.data.categories.map(currentCategoryKey))].filter(
    (id) => !sandboxOnly.has(id) && !isHistoryOnlyCategory(id),
  );
  const sandboxSelections = [
    ...new Set([
      ...file.data.sandboxPerks.map(currentCategoryKey),
      ...file.data.categories.map(currentCategoryKey).filter((id) => sandboxOnly.has(id)),
    ]),
  ].filter((id) => !isHistoryOnlyCategory(id));
  const tree = useMemo(() => {
    const known = categories ?? [];
    const groups = categoryGroups
      .map((group) => ({
        name: group as string,
        items: known.filter((category) => category.group === group),
      }))
      .concat({
        name: 'Other',
        items: known.filter(
          (category) => !(categoryGroups as readonly string[]).includes(category.group),
        ),
      })
      .filter((group, index, all) => group.items.length && all.indexOf(group) === index);
    const knownIds = new Set(known.map((category) => category.id));
    const unknown = [
      ...new Set([...file.data.categories, ...file.data.sandboxPerks].map(currentCategoryKey)),
    ].filter((id) => !knownIds.has(id) && !isHistoryOnlyCategory(id));
    if (unknown.length)
      groups.push({
        name: 'Not in the catalog',
        items: unknown.map((id) => ({ id, label: id, group: 'Unknown', order: 0 })),
      });
    return groups;
  }, [categories, file.data.categories, file.data.sandboxPerks]);
  const toggle = useCallback(
    (field: 'categories' | 'sandboxPerks', ids: string[], on: boolean) =>
      update((current) => {
        const next = toggleData(current, key, field, ids, on);
        if (field !== 'sandboxPerks' || on) return next;
        const oldItems = ids.filter((id) => sandboxOnly.has(id));
        return oldItems.length ? toggleData(next, key, 'categories', oldItems, false) : next;
      }),
    [update, key, sandboxOnly],
  );
  const chosen = itemSelections.length;
  const perLanguage = file.data.languageFiles === 'perLanguage';
  const urls = fileUrls(projectId, file).map((url) => url.path);
  const has = (itemKey: ItemKey) => file.data.keys.includes(itemKey);
  // Language URLs the saved file has that this edit removes.
  const ending =
    perLanguage && saved && !isLegacyFile(saved) && saved.data.languageFiles === 'perLanguage'
      ? fileUrls(projectId, saved).filter((url) => !file.data.languages.includes(url.languages[0]!))
      : [];
  return (
    <Section
      title="Data"
      about="Which perks the file holds, and what each one carries. A category added later stays out until you tick it."
      aside={
        chosen || sandboxSelections.length || file.data.includeShowcase ? (
          <span className={styles.meta}>
            {chosen} {chosen === 1 ? 'category' : 'categories'}, {sandboxSelections.length} with
            sandbox perks
          </span>
        ) : (
          <span className={styles.warnText}>No categories ticked: this file will be empty.</span>
        )
      }
    >
      <SkeletonBoundary
        pending={options === undefined || !categories}
        label="Loading categories…"
        shape="rows"
      >
        <table className={styles.tree}>
          <thead>
            <tr>
              <th scope="col">Category</th>
              <th scope="col" className={styles.checkCol}>
                Item hashes
              </th>
              <th scope="col" className={styles.checkCol}>
                <span className={styles.longLabel}>Sandbox perk hashes</span>
                <span className={styles.shortLabel} aria-hidden="true">
                  Sandbox
                </span>
              </th>
            </tr>
          </thead>
          {tree.map((group) => (
            <CategoryGroup
              key={group.name}
              name={group.name}
              ids={group.items.map((item) => item.id)}
              labels={group.items.map((item) => item.label)}
              emptyCategories={emptyCategories}
              available={available}
              categories={itemSelections}
              sandbox={sandboxSelections}
              onToggle={toggle}
            />
          ))}
        </table>
      </SkeletonBoundary>
      <p className={styles.about}>
        {options
          ? 'Item hashes identify inventory entries. Sandbox perk hashes identify perk definitions, including Armor Set Bonuses.'
          : 'Item hashes select entries by item hash. Sandbox perk hashes select their sandbox aliases.'}
      </p>

      <div className={styles.dataRows}>
        <div className={styles.dataRow}>
          <span className={styles.formLabel} id={`languages-${key}`}>
            Languages
          </span>
          <div className={styles.formControl}>
            <div className={styles.chips} role="group" aria-labelledby={`languages-${key}`}>
              {exportLanguages.map((language) => {
                const on = file.data.languages.includes(language);
                return (
                  <button
                    key={language}
                    type="button"
                    className={styles.chip}
                    aria-pressed={on}
                    title={languageLabel(language)}
                    disabled={on && file.data.languages.length === 1}
                    onClick={() =>
                      update((current) => toggleData(current, key, 'languages', [language], !on))
                    }
                  >
                    {language}
                  </button>
                );
              })}
            </div>
            <span className={styles.hint}>Which languages the file carries.</span>
            {ending.map((url) => (
              <span key={url.path} className={styles.warnText} role="status">
                Removing {languageLabel(url.languages[0]!)} keeps{' '}
                <span className={styles.path}>{url.path}</span> updating for 3 months after you
                save, then deletes it.
              </span>
            ))}
          </div>
        </div>
        <div className={styles.dataRow}>
          <span className={styles.formLabel} id={`language-files-${key}`}>
            Files
          </span>
          <div className={styles.formControl}>
            <Segmented
              label="Language files"
              value={file.data.languageFiles}
              options={[
                { value: 'combined', label: 'Combined' },
                { value: 'perLanguage', label: 'Per language' },
              ]}
              onChange={(mode) => update((current) => setData(current, key, 'languageFiles', mode))}
            />
            <span className={styles.hint}>
              {perLanguage ? (
                <>
                  One URL per language:{' '}
                  {urls.map((path, index) => (
                    <span key={path}>
                      {index > 0 && ', '}
                      <span className={styles.path}>
                        {index ? `…/${path.split('/').at(-1)}` : path}
                      </span>
                    </span>
                  ))}
                  . Each file is complete: a perk without a translation carries the English text.
                </>
              ) : (
                <>
                  One URL holds every chosen language:{' '}
                  <span className={styles.path}>{urls[0]}</span>. A perk without a translation
                  leaves that language out, so apps fall back to its English text.
                </>
              )}{' '}
              Switching keeps the old URLs updating for 3 months, then deletes them.
            </span>
          </div>
        </div>
        <div className={styles.dataRow}>
          <span className={styles.formLabel} id={`keys-${key}`}>
            Keys
          </span>
          <div className={styles.options} role="group" aria-labelledby={`keys-${key}`}>
            {keyRows.map((entry) => (
              <label key={entry.key} className={styles.option}>
                <input
                  type="checkbox"
                  checked={has(entry.key)}
                  onChange={(event) =>
                    update((current) =>
                      toggleData(current, key, 'keys', [entry.key], event.target.checked),
                    )
                  }
                />
                <span className={styles.optionName}>{entry.name}</span>
                <span className={styles.optionAbout}>{entry.about}</span>
              </label>
            ))}
          </div>
        </div>
        <div className={styles.dataRow}>
          <span className={styles.formLabel}>Include</span>
          <div className={styles.options}>
            <Flag
              label="Feature showcase"
              title="The feature showcase as perk -1, so your app can test its rendering"
              checked={file.data.includeShowcase ?? false}
              onChange={(value) =>
                update((current) => setData(current, key, 'includeShowcase', value))
              }
            />
          </div>
        </div>
      </div>
    </Section>
  );
}

/** The per-perk keys in the order the page lists them (defaults first), with what each holds. */
const keyRows: readonly { key: ItemKey; name: string; about: string }[] = [
  { key: 'name', name: 'name', about: 'The perk’s English display name, such as Weft Cutter.' },
  {
    key: 'edited',
    name: 'edited.<lang>.at',
    about:
      'When the text in that language was last edited. Weft Cutter’s English edit is recorded as 2026-01-18T20:26:33.529Z.',
  },
  {
    key: 'editedBy',
    name: 'edited.<lang>.by',
    about:
      'Who last edited the text in that language. Weft Cutter’s English entry names Hawkmoona.',
  },
  {
    key: 'parentHash',
    name: 'parentHash',
    about:
      'The numeric game hash of the item that carries the perk. Weft Cutter’s parent hash is 1441805468 for The Navigator.',
  },
  {
    key: 'parentItem',
    name: 'parentItem',
    about:
      'The display name of the item that carries the perk. Weft Cutter’s parent item is The Navigator.',
  },
  {
    key: 'category',
    name: 'category',
    about: 'Clarity’s category ID for the perk. Weft Cutter uses exotic-weapon-trait.',
  },
  {
    key: 'references',
    name: 'buildsOn and references',
    about:
      'Perk hashes for context and related reading in this file. In the Reference example, Envious Arsenal builds on Reconstruction (1523832109) and refers to Restoration Ritual (398661035).',
  },
];

function Flag({
  label,
  title,
  checked,
  onChange,
}: {
  label: string;
  title: string;
  checked: boolean;
  onChange(value: boolean): void;
}) {
  return (
    <label className={styles.option}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className={styles.optionName}>{label}</span>
      <span className={styles.optionAbout}>{title}</span>
    </label>
  );
}

const CategoryGroup = memo(function CategoryGroup({
  name,
  ids,
  labels,
  emptyCategories,
  available,
  categories,
  sandbox,
  onToggle,
}: {
  name: string;
  ids: string[];
  labels: string[];
  emptyCategories: ReadonlySet<string>;
  available: ReadonlyMap<string, CategoryAvailability> | null;
  categories: readonly string[];
  sandbox: readonly string[];
  onToggle(field: 'categories' | 'sandboxPerks', ids: string[], on: boolean): void;
}) {
  // Groups start closed (the Format table stays in reach); the counts say what each holds.
  const [open, setOpen] = useState(false);
  const columns = [
    { field: 'categories', label: 'Item hashes', list: categories, capability: 'inventoryItems' },
    {
      field: 'sandboxPerks',
      label: 'Sandbox perk hashes',
      list: sandbox,
      capability: 'sandboxPerks',
    },
  ] as const;
  const eligibleIds = columns.map(({ capability }) =>
    ids.filter((id) => !available || available.get(id)?.[capability]),
  );
  const columnIds = columns.map(({ list }, index) =>
    ids.filter((id) => eligibleIds[index]!.includes(id) || list.includes(id)),
  );
  const counts = columns.map(
    ({ list }, index) => columnIds[index]!.filter((id) => list.includes(id)).length,
  );
  const countColumn = columnIds[0]!.length ? 0 : 1;
  return (
    <tbody>
      <tr className={styles.groupRow}>
        <th scope="rowgroup">
          <button
            type="button"
            className={styles.disclosure}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <span aria-hidden="true">{open ? '▾' : '▸'}</span> {name}
            {columnIds[countColumn]!.length > 0 && (
              <span
                className={styles.groupCount}
                title={`${counts[0]} of ${columnIds[0]!.length} item categories chosen, ${counts[1]} of ${columnIds[1]!.length} sandbox categories chosen`}
              >
                {counts[countColumn]}/{columnIds[countColumn]!.length}
              </span>
            )}
          </button>
        </th>
        {columns.map(({ field, label }, index) => {
          const eligible = eligibleIds[index]!;
          const visible = columnIds[index]!;
          const count = counts[index]!;
          const all = count === visible.length;
          return (
            <td key={field} className={styles.checkCol}>
              {visible.length > 0 && (
                <input
                  type="checkbox"
                  aria-label={`${label}: all of ${name}`}
                  checked={all}
                  ref={(input) => {
                    if (input) input.indeterminate = !all && count > 0;
                  }}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    onToggle(field, checked ? eligible : visible, checked);
                  }}
                />
              )}
            </td>
          );
        })}
      </tr>
      {open &&
        ids.map((id, index) => (
          <tr key={id}>
            <th scope="row" className={styles.leaf} title={id}>
              {labels[index]}
              {emptyCategories.has(id) && <span className={styles.meta}> · No tooltips</span>}
            </th>
            {columns.map(({ field, label, list }, column) => {
              return (
                <td key={field} className={styles.checkCol}>
                  {columnIds[column]!.includes(id) && (
                    <input
                      type="checkbox"
                      aria-label={`${label}: ${labels[index]}`}
                      checked={list.includes(id)}
                      title={
                        eligibleIds[column]!.includes(id)
                          ? undefined
                          : 'Saved selection with no matching hashes in this build'
                      }
                      onChange={(event) => onToggle(field, [id], event.target.checked)}
                    />
                  )}
                </td>
              );
            })}
          </tr>
        ))}
    </tbody>
  );
});

// Format --------------------------------------------------------------------------------------

const symbolLabels: Record<string, string> = {
  kinetic: 'Kinetic',
  arc: 'Arc',
  solar: 'Solar',
  stasis: 'Stasis',
  void: 'Void',
  strand: 'Strand',
  prismatic: 'Prismatic',
  heavy: 'Heavy ammo',
  primary: 'Primary ammo',
  special: 'Special ammo',
  barrier: 'Barrier',
  overload: 'Overload',
  unstoppable: 'Unstoppable',
  hunter: 'Hunter',
  titan: 'Titan',
  warlock: 'Warlock',
  arrow: 'Arrow',
  enhancedArrow: 'Enhanced arrow',
  bold: 'Bold',
  exotic: 'Exotic',
  pve: 'PvE',
  pvp: 'PvP',
  elementText: 'Element text',
  titles: 'Notes',
  links: 'Links',
  elementTags: 'Element tags',
  elementSymbols: 'Tag symbols',
  spacer: 'Spacer lines',
};

function Glyph({ row }: { row: FormatRow }) {
  if (row === 'enhancedArrow') return <EnhancedArrow size="0.75rem" />;
  if (row === 'bold' || row === 'exotic' || row === 'pve' || row === 'pvp')
    return <span className={classNames([row])}>Aa</span>;
  if (row === 'elementText') return <span className={styles.glyphText}>Arc</span>;
  if ((ruleRows as readonly string[]).includes(row))
    return (
      <span className={styles.glyphText} aria-hidden="true">
        {
          {
            titles: 'N',
            links: '↗',
            elementTags: '‹›',
            elementSymbols: '◆',
            spacer: '¶',
          }[row as RuleRow]
        }
      </span>
    );
  return <span className={classNames([row])} />;
}

function FormatSection({
  file,
  fileKey: key,
  memory,
  update,
  advanced,
}: {
  file: StyleFile;
  fileKey: string;
  memory: ProjectState['memory'];
  update: Update;
  advanced: boolean;
}) {
  const symbolsChanged = changedRows(file, symbolIds);
  const iconsChanged = changedRows(file, iconRows);
  const textChanged = changedRows(file, textRows);
  const rulesChanged = changedRows(file, ruleRows);
  const bracketsChanged = advanced && pvpBracketsChanged(file);
  const totalChanged = symbolsChanged.length + rulesChanged.length + Number(bracketsChanged);
  const changedGroups =
    Number(symbolsChanged.length > 0) + Number(rulesChanged.length > 0) + Number(bracketsChanged);
  const markdown = file.preset === 'markdown';
  const onSet = useCallback(
    (row: FormatRow, mode: string) =>
      update((current) => {
        const target = current.config.files.find(
          (candidate) => (candidate.uid ?? `new:${candidate.id}`) === key,
        );
        if (!target || isLegacyFile(target)) return current;
        return setRow(current, key, row, ruleForMode(current, target, row, mode));
      }),
    [update, key],
  );
  const onValue = useCallback(
    (row: FormatRow, value: unknown) => update((current) => setRow(current, key, row, value)),
    [update, key],
  );
  const onReset = useCallback(
    (row: FormatRow) => update((current) => resetRow(current, key, row)),
    [update, key],
  );
  const reset = (rows: FormatRow[], label = `Reset ${rows.length}`) =>
    rows.length ? (
      <button
        type="button"
        className={styles.quiet}
        onClick={() => update((current) => resetRows(current, key, rows))}
      >
        {label}
      </button>
    ) : null;
  return (
    <Section
      title="Format"
      about="How each kind of formatting reaches the file. The Feature showcase has a line for every row."
      aside={
        <span className={styles.sectionAside}>
          <span className={styles.meta}>
            {totalChanged
              ? `${totalChanged} changed from ${styleLabel(file.preset)}`
              : `As ${styleLabel(file.preset)}`}
          </span>
          {changedGroups > 1 && (
            <button
              type="button"
              className={styles.quiet}
              onClick={() =>
                update((current) => {
                  const next = resetRows(current, key, [...symbolsChanged, ...rulesChanged]);
                  return bracketsChanged ? resetPvpBrackets(next, key) : next;
                })
              }
            >
              Reset all
            </button>
          )}
        </span>
      }
    >
      {!advanced && (
        <p className={styles.about}>
          Glyph replacement and PvP bracket controls need the updated data build.
        </p>
      )}
      <div className={styles.symbolTable} role="table" aria-label="Symbols and rules">
        {(
          [
            {
              title: 'Symbols',
              rows: iconRows,
              changed: iconsChanged,
              about:
                'Keep writes a symbol part such as {"symbol":"arc"}. Drop removes it. Replace inserts your text.',
            },
            {
              title: 'Text styles',
              rows: textRows,
              changed: textChanged,
              about:
                'Keep: the part lists the style, "style":["bold"] (Element text: "element":"arc"). Drop: plain text. Replace: your text before and after it.',
            },
          ] as const
        ).map((group) => (
          <div key={group.title} className={styles.symbolGroup} role="rowgroup">
            <div className={styles.groupHeading} role="row">
              <span role="columnheader">{group.title}</span>
              <span className={styles.groupAbout}>{group.about}</span>
              <span className={styles.groupActions}>{reset(group.changed)}</span>
            </div>
            {group.rows.map((row) => (
              <FormatRowView
                key={row}
                row={row}
                rule={rowValue(file.format, row, file.shape)}
                shape={file.shape}
                advanced={advanced}
                restoreReplacement={
                  (memory[`${key}:${row}`] as SymbolRule | undefined)?.mode === 'replace'
                }
                markdown={markdown}
                changed={rowChanged(file, row)}
                onSet={onSet}
                onValue={onValue}
                onReset={onReset}
              />
            ))}
          </div>
        ))}
        <div className={styles.symbolGroup} role="rowgroup">
          <div className={styles.groupHeading} role="row">
            <span role="columnheader">Notes, links, and lines</span>
            <span className={styles.groupActions}>{reset(rulesChanged)}</span>
          </div>
          {ruleRows.map((row) => (
            <FormatRowView
              key={row}
              row={row}
              rule={rowValue(file.format, row, file.shape)}
              shape={file.shape}
              advanced={advanced}
              restoreReplacement={false}
              inactive={row === 'elementSymbols' && !file.format.elementTags}
              markdown={markdown}
              changed={rowChanged(file, row)}
              onSet={onSet}
              onValue={onValue}
              onReset={onReset}
            />
          ))}
        </div>
      </div>
      {advanced && (
        <details className={styles.brackets}>
          <summary>
            PvP brackets
            {bracketsChanged && <span className={styles.meta}> · Changed</span>}
          </summary>
          <p className={styles.about}>
            Change the brackets around a PvP value such as [15%]. Clear an opening or closing
            bracket to remove it. Add text before or after the brackets.
          </p>
          <div className={styles.bracketFields}>
            {(
              [
                ['open', 'Opening bracket'],
                ['close', 'Closing bracket'],
                ['before', 'Before brackets'],
                ['after', 'After brackets'],
              ] as const
            ).map(([field, label]) => (
              <label key={field}>
                {label}
                <input
                  className={styles.smallField}
                  spellCheck={false}
                  maxLength={configLimits.string}
                  value={file.format.pvpBrackets?.[field] ?? bracketDefaults[field]}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    update((current) => setPvpBracket(current, key, field, value));
                  }}
                />
              </label>
            ))}
          </div>
          {bracketsChanged && (
            <button
              type="button"
              className={`${styles.quiet} ${styles.bracketReset}`}
              onClick={() => update((current) => resetPvpBrackets(current, key))}
            >
              Reset PvP brackets
            </button>
          )}
        </details>
      )}
    </Section>
  );
}

const textRows = ['bold', 'exotic', 'pve', 'pvp', 'elementText'] as const;
const iconRows = symbolIds.filter((row) => !(textRows as readonly string[]).includes(row));

/** What a rule row does to the output in its current mode. */
const ruleAbout: Record<RuleRow, Record<string, string>> = {
  titles: {
    keep: 'The term’s part carries its hover text as note lines.',
    drop: 'The term stays as text; its hover text goes.',
    inline: 'The hover text follows the term, wrapped in your text.',
  },
  links: {
    keep: 'The part carries the address as link.',
    drop: 'The text stays; the address goes.',
    replace: 'Text and address wrapped in your text, such as [text](<url>).',
  },
  elementTags: {
    off: 'Words tagged with an element export as its symbol and plain text.',
    on: 'Tagged words carry an element, such as "element":"arc", as set in Element text.',
  },
  elementSymbols: {
    on: 'Tagged words keep their element symbol before them, as the symbol row sets it.',
    off: 'Tinted words lose their element symbol. Standalone symbols stay.',
  },
  spacer: {
    keep: 'A blank line between paragraphs stays, as a spacer line.',
    drop: 'Blank lines between paragraphs go.',
  },
};

/**
 * What a symbol row covers, for the rows whose name alone does not say it. Element, ammo,
 * champion, and class icons need no line: the name is the icon.
 */
const symbolAbout: Partial<Record<FormatRow, string>> = {
  arrow: 'The arrow between an old and a new value, as in 30%→33%.',
  enhancedArrow: 'The mark that starts a line only Enhanced perks have.',
  bold: 'Key words, and lines that are bold from start to end.',
  exotic: 'Exotic names.',
  pve: 'Values that apply in PvE, shown beside their PvP value.',
  pvp: 'Values that apply only in PvP, such as [15%].',
  elementText: 'Words tagged with an element, such as Jolt, in its colour when Element tags is on.',
};

type ModeOption = { value: string; label: string; disabled?: boolean };

function modesOf(row: FormatRow, shape: StyleFile['shape'], advanced: boolean): ModeOption[] {
  const keep = { value: 'keep', label: 'Keep', disabled: shape === 'text' };
  if (row === 'titles')
    return [keep, { value: 'drop', label: 'Drop' }, { value: 'inline', label: 'Inline' }];
  if (row === 'elementTags' || row === 'elementSymbols')
    // The default (on) comes first, as in every other row.
    return [
      { value: 'on', label: 'On' },
      { value: 'off', label: 'Off' },
    ];
  if (row === 'spacer')
    return [
      { value: 'keep', label: 'Keep' },
      { value: 'drop', label: 'Drop' },
    ];
  return [
    keep,
    { value: 'drop', label: 'Drop' },
    { value: 'replace', label: 'Replace', disabled: isGlyphSymbol(row) && !advanced },
  ];
}

function currentMode(row: FormatRow, rule: unknown): string {
  if (row === 'elementTags' || row === 'elementSymbols') return rule ? 'on' : 'off';
  if (row === 'spacer') return String(rule);
  return (rule as { mode?: string } | undefined)?.mode ?? 'unset';
}

const FormatRowView = memo(function FormatRowView({
  row,
  rule,
  shape,
  advanced,
  restoreReplacement,
  inactive = false,
  markdown,
  changed,
  onSet,
  onValue,
  onReset,
}: {
  row: FormatRow;
  rule: unknown;
  shape: StyleFile['shape'];
  advanced: boolean;
  restoreReplacement: boolean;
  /** Greyed: the row only matters while another row is on (Tag symbols needs Element tags). */
  inactive?: boolean;
  markdown: boolean;
  changed: boolean;
  onSet(row: FormatRow, mode: string): void;
  onValue(row: FormatRow, value: unknown): void;
  onReset(row: FormatRow): void;
}) {
  const label = symbolLabels[row] ?? row;
  const mode = currentMode(row, rule);
  const glyph = isGlyphSymbol(row);
  let about = symbolAbout[row];
  if (mode === 'unset')
    about = 'Not chosen yet: the file drops it, keeps the text, and adds a notice.';
  else if (markdown && row === 'elementText')
    about = 'Wrap element-tagged words in Markdown. The preset uses italics.';
  else if (markdown && row === 'elementTags')
    about =
      mode === 'on'
        ? 'Apply the Element text wrapper to tagged words.'
        : 'Export element symbols with plain words.';
  else if (inactive) about = 'Applies while Element tags is on.';
  else if ((ruleRows as readonly string[]).includes(row)) about = ruleAbout[row as RuleRow][mode];
  const choose = (value: string) => {
    if (row === 'elementTags' || row === 'elementSymbols') onValue(row, value === 'on');
    else if (row === 'spacer') onValue(row, value);
    else onSet(row, value);
  };
  const pattern = (rule as { pattern?: string[] } | undefined)?.pattern;
  const fields: { name: string; value: string; limit?: number; set(value: string): unknown }[] = [];
  if (mode === 'replace' && glyph) {
    if (advanced) {
      const value = glyphReplacement(rule as Extract<SymbolRule, { mode: 'replace' }>);
      fields.push({
        name: 'Replace with',
        value,
        limit: 2 * configLimits.string,
        set: (text) => ({ mode: 'replace', text }),
      });
    }
  } else if (mode === 'replace' && !pattern) {
    const value = rule as Extract<SymbolRule, { mode: 'replace' }>;
    const replace = {
      mode,
      before: value.before ?? '',
      after: value.after ?? '',
    };
    fields.push(
      { name: 'Before', value: replace.before, set: (value) => ({ ...replace, before: value }) },
      { name: 'After', value: replace.after, set: (value) => ({ ...replace, after: value }) },
    );
  } else if ((mode === 'replace' || mode === 'inline') && pattern) {
    const names =
      row === 'links'
        ? ['Before text', 'After text', 'Before URL', 'After URL']
        : ['Before', 'After', 'Inner before', 'Inner after'];
    names.forEach((name, index) =>
      fields.push({
        name,
        value: pattern[index] ?? '',
        set: (value) => ({
          ...(rule as object),
          pattern: pattern.map((part, at) => (at === index ? value : part)),
        }),
      }),
    );
  }
  return (
    <div className={styles.formatRow} role="row" data-changed={changed || undefined}>
      <span className={styles.glyph} role="cell" aria-hidden="true">
        <Glyph row={row} />
      </span>
      <span className={styles.rowName} role="rowheader">
        {changed && (
          <span className={styles.changedDot} title="Changed from the style" aria-hidden="true" />
        )}
        {label}
        {changed && <span className={styles.visuallyHidden}> (changed from the style)</span>}
        {mode === 'unset' && <span className={styles.meta}> not set</span>}
      </span>
      <span className={styles.rowMode} role="cell">
        <Segmented
          label={`${label} mode`}
          value={mode === 'unset' ? 'drop' : mode}
          options={modesOf(row, shape, advanced || mode === 'replace' || restoreReplacement).map(
            (option) => (inactive ? { ...option, disabled: true } : option),
          )}
          onChange={choose}
        />
      </span>
      <span className={styles.rowState} role="cell">
        {changed ? (
          <button
            type="button"
            className={styles.reset}
            onClick={() => onReset(row)}
            aria-label={`Reset ${label} to the style's value`}
            title="Reset to the style's value"
          >
            <span aria-hidden="true">↺</span>
          </button>
        ) : null}
      </span>
      {about && (
        <span className={styles.rowAbout} role="cell">
          {about}
        </span>
      )}
      {fields.length > 0 && (
        <span
          className={styles.rowFields}
          role="cell"
          data-single={fields.length === 1 || undefined}
        >
          {fields.map((field) => (
            <input
              key={field.name}
              className={styles.smallField}
              value={field.value}
              maxLength={field.limit ?? configLimits.string}
              spellCheck={false}
              placeholder={field.name}
              aria-label={`${label}: ${field.name}`}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (value !== field.value) onValue(row, field.set(value));
              }}
            />
          ))}
        </span>
      )}
    </div>
  );
});

/** Exclusive choices as one segmented control (aria-pressed buttons), 22px inside a 28px row. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  onChange(value: T): void;
}) {
  // One tab stop per control (the pressed button); arrows move between its buttons, so Tab walks
  // the table row by row.
  const enabled = options.filter((option) => !option.disabled);
  const stop = enabled.some((option) => option.value === value) ? value : enabled[0]?.value;
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
    ];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    event.preventDefault();
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  };
  return (
    <span className={styles.segmented} role="group" aria-label={label} onKeyDown={onKeyDown}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          disabled={option.disabled || undefined}
          tabIndex={option.value === stop ? 0 : -1}
          title={option.disabled ? 'Only the lines shape keeps symbols' : undefined}
          onClick={() => value !== option.value && onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </span>
  );
}

// Retained URLs -------------------------------------------------------------------------------

export function RetainedSection({
  state,
  maintainer,
  projectId,
  update,
}: {
  state: ProjectState;
  maintainer: boolean;
  projectId: string;
  update: Update;
}) {
  const retained = state.config.retained ?? [];
  const removedNow = state.saved.files.filter(
    (file) => file.uid && !state.config.files.some((other) => other.uid === file.uid),
  );
  if (!retained.length && !removedNow.length) return null;
  const now = Date.now();
  return (
    <Section title="Old URLs">
      <p className={styles.note}>
        A renamed, removed, or switched file keeps its old URL updating for 3 months, then it is
        deleted. At the limit, saving asks you to confirm deletion of the oldest kept URLs.
      </p>
      <ul className={styles.retained}>
        {removedNow.map((file) => (
          <li key={file.uid}>
            <span className={styles.path}>
              {fileUrls(projectId, file)
                .map((url) => url.path)
                .join(', ')}
            </span>
            <span className={styles.meta}>kept for 3 months after you save</span>
          </li>
        ))}
        {retained.map((entry) => {
          const ended = Date.parse(entry.until) <= now;
          return (
            <li key={entry.path}>
              <span className={styles.path}>{entry.path}</span>
              <span className={ended ? styles.warnText : styles.meta}>
                {ended ? 'expired since ' : 'updates until '}
                <When value={entry.until} nowrap />
              </span>
              {maintainer && ended && (
                <button
                  type="button"
                  className={styles.quiet}
                  onClick={() => update((current) => removeRetained(current, entry.path))}
                >
                  Delete
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

export type { FileData };
