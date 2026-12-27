import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from 'react-router-dom';
import {
  globalAggregateHash,
  globalAggregateKind,
  globalDocument,
  globalDocumentCategory,
  languages,
  removedGlobalDocument,
  type Lang,
  type Tooltip,
} from '@clarity/core';
import { useShallow } from 'zustand/react/shallow';
import { languageLabel } from '../../languageLabels';
import { ClarityEditor } from '../editor/ClarityEditor';
import { useMarkupRow } from '../editor/markupRow/useMarkupRow';
import {
  RightPane,
  RightPaneHeader,
  RightPaneTabsContext,
  type RightPaneTabs,
} from '../../ui/RightPane';
import { endStep, useSteppingActivity } from '../navigation/steppingActivity';
import { TooltipPreview } from '../preview/TooltipPreview';
import { ShellSlot } from '../navigation/ShellSlots';
import { useShellColumn } from '../navigation/ShellColumnContext';
import { EditorPaneHeader } from '../tooltip/EditorPaneHeader';
import { VariantWorkspace, useShowEditor } from '../tooltip/VariantWorkspace';
import { editorAccess } from '../tooltip/access';
import page from '../tooltip/TooltipPage.module.scss';
import { apiUrl } from '../../services/api';
import type { GlobalActor, GlobalEntry } from '../../services/globals';
import { newGlobalBase, newGlobalId } from '../../services/draftKeys';
import { globalKindLabel, listedGlobals, savedGlobals } from '../../services/globalDrafts';
import { useSaveState } from '../../services/save/state';
import styles from './GlobalEntryWorkspace.module.scss';
import { emptyGlobal, GlobalActions } from './GlobalActions';
import { GlobalHistory, type GlobalHistoryReader } from './GlobalHistory';
import { useAuthStore } from '../../stores/auth';
import { usePausedForOtherTab } from '../../stores/conflicts';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { importGlobals } from '../../services/tooltipImports';
import { ConflictRows } from '../conflicts/ConflictRows';
import { previewDrafts, previewText } from '../conflicts/previewDrafts';
import { tooltipTextSources } from '../editor/references';
import { definitionPath } from '../editor/definitionPath';
import { classifiedCategory, itemFor, listName } from '../navigation/catalog';
import { FinderIcon } from '../navigation/FinderIcon';
import { loadUsageArtifact } from './usageArtifact';
import { globalUsageIndex, type GlobalUsages } from './usages';

/**
 * `/globals/:id` (stable ID): a global opens in the tooltip editor's own slots. Header finder,
 * left column preview, the definition in the main editor, and Usages / Translations / History in
 * the right pane. An empty entry ID goes to the first entry's own address, which the header reads.
 *
 * Every change here is a draft like a tooltip's, saved with them by the one Save.
 */
export function GlobalEntryWorkspace({
  actor,
  entryId,
  history,
}: {
  actor: GlobalActor;
  /** Saved versions of an entry; the History tab shows only when it is supplied. */
  history?: GlobalHistoryReader;
  entryId: string;
}) {
  const data = useDataStore((state) => state.data);
  const hydrated = useDraftStore((state) => state.hydrated);
  const busy = useDataStore((state) => state.refreshing || state.status === 'loading');
  const failure = useDataStore((state) => state.error);
  const error = data
    ? data.bundle.globals
      ? null
      : 'The globals catalogue is unavailable. Refresh to try again.'
    : failure;
  if (!data || error || !hydrated)
    return (
      <section className={styles.workspace} aria-busy={busy}>
        {error && !busy ? (
          <>
            <p role="alert">{error}</p>
            <button
              onClick={() => void useDataStore.getState().load({ background: Boolean(data) })}
            >
              Retry
            </button>
          </>
        ) : (
          <p>Loading globals…</p>
        )}
      </section>
    );
  return (
    <Workspace
      key={actor ? `${actor.role}:${actor.languages.join(',')}` : 'signed-out'}
      data={data}
      actor={actor}
      entryId={entryId}
      history={history}
    />
  );
}

function Workspace({
  data,
  actor,
  entryId,
  history,
}: {
  data: EditorData;
  actor: GlobalActor;
  entryId: string;
  history?: GlobalHistoryReader;
}) {
  const [params, setParams] = useSearchParams();
  const navigateTo = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const column = useShellColumn();
  const markupRow = useMarkupRow();
  const scrollPositions = useRef(new Map<string, number>());
  const usageList = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const list = usageList.current;
    if (list && navigationType === 'POP')
      list.scrollTop = scrollPositions.current.get(location.key) ?? 0;
    const positions = scrollPositions.current;
    return () => {
      if (list) positions.set(location.key, list.scrollTop);
    };
  }, [location.key, navigationType]);
  const entries = savedGlobals(data.bundle);
  const openId = entryId || entries.find((item) => !item.tombstone)?.id || '';
  const entry = entries.find((item) => item.id === openId && !item.tombstone);
  const saved = useMemo(() => entry && globalDocument(entry), [entry]);
  const draft = useDraftStore((state) => state.drafts[openId]);
  // The other drafts: typing here never rebuilds what the rest of the page reads.
  const others = useDraftStore(
    useShallow((state) => {
      const rest = { ...state.drafts };
      delete rest[openId];
      return rest;
    }),
  );
  const global = draft?.next ?? saved;
  const base = draft?.base ?? saved;
  const lang = languages.includes(params.get('lang') as Lang)
    ? (params.get('lang') as Lang)
    : actor?.role === 'translator'
      ? (actor.languages[0] ?? 'en')
      : 'en';
  const body = global?.text[lang]?.text ?? '';
  const user = useAuthStore((state) => state.user);
  const author = user?.login ?? 'local draft';
  const saving = useSaveState((state) => state.locked && !state.visitingTooltip);
  const paused = usePausedForOtherTab();
  /** Changes this global's draft as a whole; its text goes through `write`. */
  function change(document: (current: Tooltip) => Tooltip) {
    if (base) useDraftStore.getState().updateDraftsAt([{ key: openId, base, update: document }]);
  }
  function write(text: string) {
    if (base) useDraftStore.getState().editAt(openId, base, lang, text, author);
  }
  // The finder already names another entry: this one's text goes (see TooltipPage.module.scss).
  const otherEntry = useSteppingActivity(
    ({ target }) => target !== undefined && target.split(/[/?]/)[2] !== openId,
  );
  const [actionsOpen, setActionsOpen] = useState(false);
  const [created, setCreated] = useState(emptyGlobal);
  const query = params.get('q') ?? '';
  const tab = params.get('tab') ?? (actor?.role === 'translator' ? 'translations' : 'usages');
  const shownTab =
    tab === 'translations' ? tab : tab === 'history' && history && entry ? 'history' : 'usages';
  // The loaded tooltips (the same data the tooltip editor uses) give previews, references, and
  // usages.
  const sharedGlobals = useMemo(
    () => importGlobals(data, previewDrafts(others), lang),
    [data, others, lang],
  );
  const referenceSources = useMemo(
    () => tooltipTextSources(data.bundle.tooltips, others, data.aliases),
    [data, others],
  );
  const paneBody = useRef<HTMLDivElement>(null);
  const [paneVisible, setPaneVisible] = useState(false);
  // Without an ID the page only redirects: there is no pane to watch yet.
  const hasEntry = Boolean(entryId) && global !== undefined;
  useEffect(() => {
    const pane = paneBody.current;
    if (!pane) {
      setPaneVisible(false);
      return;
    }
    if (typeof IntersectionObserver === 'undefined') return;
    // The phone and narrow layouts keep the selected Usages tab mounted behind Editor.
    const observer = new IntersectionObserver(([visible]) =>
      setPaneVisible(visible.isIntersecting),
    );
    observer.observe(pane);
    return () => observer.disconnect();
  }, [hasEntry]);
  const { uses, error: usageError } = useGlobalUsages(
    data,
    entries,
    entry?.id,
    shownTab === 'usages' && (paneVisible || typeof IntersectionObserver === 'undefined'),
  );
  const allRows = useMemo(
    () => usageRows(uses ?? noUses, data, entries, lang),
    [uses, data, entries, lang],
  );
  const paneViews: [string, string][] = [
    ['usages', uses ? `Usages ${allRows.length}` : 'Usages'],
    ['translations', 'Translations'],
    ...(history && entry ? [['history', 'History'] as [string, string]] : []),
  ];
  const category = params.get('category');
  const usageLang = params.get('usageLang') as Lang | null;
  const shownRows = allRows.filter(
    (row) =>
      `${row.name} ${row.hash ?? ''} ${row.category}`.toLowerCase().includes(query.toLowerCase()) &&
      (!category || category === row.category) &&
      (!usageLang || row.langs.includes(usageLang)),
  );
  const disabled = actionsOpen;
  const access = editorAccess({
    apiConfigured: Boolean(apiUrl),
    hydrated: true,
    saving,
    user,
    lang,
  });
  if (!access.reason && paused)
    access.reason = 'Paused: another tab changed your drafts. Answer the notice above.';
  if (!access.reason && global?.archive) access.reason = 'Read-only: this global is being removed.';
  const editable = access.reason === null;
  /** Changes the view; `entry` moves to another stable-ID path ('' is the first entry). */
  function update(values: Record<string, string>, replace = false) {
    const { entry: id, ...rest } = values;
    endStep();
    if (id === undefined) {
      setParams(
        (previous) => {
          const next = new URLSearchParams(previous);
          for (const [name, value] of Object.entries(rest)) next.set(name, value);
          return next;
        },
        { replace },
      );
      return;
    }
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(rest)) next.set(name, value);
    const search = next.toString();
    navigateTo(
      { pathname: id ? `/globals/${id}` : '/globals', search: search ? `?${search}` : '' },
      { replace },
    );
  }
  const focusTab = useRef(false);
  useLayoutEffect(() => {
    if (!focusTab.current) return;
    focusTab.current = false;
    paneBody.current?.previousElementSibling
      ?.querySelector<HTMLElement>('[data-pane-tab][aria-selected="true"]')
      ?.focus();
  }, [shownTab]);
  const paneTabs = useMemo<RightPaneTabs>(
    () => ({
      label: 'Global pane',
      tabs: paneViews.map(([id, label]) =>
        id === 'usages' && uses
          ? { id, label: 'Usages', suffix: <span data-entry-text> {allRows.length}</span> }
          : { id, label },
      ),
      active: shownTab,
      onSelect: (id) => {
        if (disabled) return;
        focusTab.current = true;
        update({ tab: id });
      },
    }),
    // `update` reads the latest params; the labels and the open tab decide the strip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paneViews.map(([, label]) => label).join('|'), shownTab, disabled, params],
  );

  const maintainer = actor?.role === 'maintainer';
  const actions = actor && !global?.archive && (
    <GlobalActions
      className={page.ghost}
      open={actionsOpen}
      disabled={saving || paused}
      onOpenChange={setActionsOpen}
      created={created}
      onCreatedChange={setCreated}
      allowed={{
        create: actor.role !== 'translator',
        // An unsaved global is this person's own: it can take any name, or go away again.
        rename: !!global && (!saved || actor.role === 'editor' || maintainer),
        remove: !!global && (!saved || maintainer),
        // Whoever edits a translation can withdraw it: tooltips then show English as a whole.
        'remove-language': !!global?.text[lang] && (lang === 'en' ? maintainer : editable),
      }}
      unsaved={!saved}
      name={global?.custom?.name}
      kind={global && globalAggregateKind(global.hash)}
      lang={lang}
      nameTaken={(kind, name, renaming) =>
        listedGlobals(data.bundle, useDraftStore.getState().drafts).some(
          (other) =>
            !(renaming && other.id === openId) && other.kind === kind && other.name === name,
        )
      }
      onCreate={(kind, name, text) => {
        const id = newGlobalId();
        const updatedAt = new Date().toISOString();
        useDraftStore.getState().updateDraftsAt([
          {
            key: id,
            base: newGlobalBase(globalAggregateHash(kind)),
            update: (document) => ({
              ...document,
              custom: { name, categoryId: globalDocumentCategory },
              text: { [lang]: { text, updatedAt, updatedBy: author } },
            }),
          },
        ]);
        update({ entry: id });
      }}
      onRename={(name) =>
        change((document) => ({ ...document, custom: { ...document.custom!, name } }))
      }
      onRemove={() => {
        if (saved) change(() => removedGlobalDocument(saved, new Date().toISOString()));
        else discard();
      }}
      onRemoveLanguage={() =>
        change((document) => {
          const text = { ...document.text };
          delete text[lang];
          return { ...document, text };
        })
      }
    />
  );
  function discard() {
    useDraftStore.getState().discard(openId);
    // A global nobody saved is gone with its draft.
    if (!saved) update({ entry: '' });
  }
  if (!entryId && openId)
    return <Navigate to={{ pathname: `/globals/${openId}`, search: location.search }} replace />;
  if (!global || !base)
    return (
      <article className={`${page.page} ${styles.workspace}`}>
        <h1 className={page.srOnly}>Globals</h1>
        <p>
          {entries.some((item) => !item.tombstone)
            ? 'Global not found. Choose another entry in the finder.'
            : 'No globals yet. Create a definition to begin.'}
        </p>
        {actions}
      </article>
    );

  const name = global.custom?.name ?? '';
  const kind = globalAggregateKind(global.hash);
  const header = (
    <EditorPaneHeader
      lang={lang}
      onLanguage={(value) => update({ lang: value })}
      draft={draft !== undefined}
      saving={saving}
      onDiscard={discard}
      reason={access.reason}
      switchTo={access.switchTo}
      onSwitch={(value) => update({ lang: value })}
      overrides={[]}
      activeOverride={undefined}
      onEditOverride={() => {}}
      onBack={() => {}}
      markup={markupRow}
      worklistControl={actions || undefined}
    />
  );
  const notices = (
    <>
      {global.archive && (
        <div className={styles.notice} data-entry-text>
          <span role="status">This global is removed when you save.</span>
          <button
            type="button"
            className={page.ghost}
            disabled={saving || paused}
            onClick={discard}
          >
            Keep it
          </button>
        </div>
      )}
      {global.text[lang] === undefined && (
        <p className={styles.notice} data-entry-text>
          No definition in this language. Saving adds it.
        </p>
      )}
      {kind === 'variables' && global.text[lang]?.text === '' && (
        <p className={styles.notice} data-entry-text>
          Explicit empty variable value.
        </p>
      )}
    </>
  );
  const editor = (
    <section aria-label={`${name} editor (${languageLabel(lang)})`} className={page.editorSection}>
      {notices}
      <div className={page.editorSlot}>
        <ClarityEditor
          key={`${openId}:${lang}`}
          value={body}
          lang={lang}
          globals={sharedGlobals}
          referenceSources={referenceSources}
          onOpenTooltip={(target) => {
            endStep();
            navigateTo(definitionPath(target, data));
          }}
          markupRow={markupRow.open}
          readOnly={!editable}
          readOnlyReason={access.reason}
          preview={column ? { collapsed: column.collapsed, onShow: column.show } : undefined}
          onChange={write}
        />
      </div>
    </section>
  );
  const left = (
    <>
      <div className={page.previewBody}>
        <TooltipPreview
          text={previewText(body)}
          lang={lang}
          name={name}
          categoryLabel={globalKindLabel(kind)}
          globals={sharedGlobals}
          fill
        />
      </div>
      <ConflictRows
        hash={openId}
        lang={lang}
        onLanguage={(value) => update({ lang: value })}
        onMoved={(id) => update({ entry: String(id) }, true)}
      />
    </>
  );
  const filterValues = {
    category: [...new Set(allRows.map((row) => row.category).filter(Boolean))],
    usageLang: [...new Set(allRows.flatMap((row) => row.langs))],
  };
  const pane = (
    <RightPaneTabsContext.Provider value={paneTabs}>
      <RightPane
        bodyRef={paneBody}
        label="Global usages and translations"
        header={<RightPaneHeader title={paneViews.find(([id]) => id === shownTab)![1]} />}
      >
        {shownTab === 'history' && history && entry ? (
          <HistoryTab
            reader={history}
            entry={entry}
            lang={lang}
            saved={entry.definitions[lang]?.body ?? ''}
            canRestore={!disabled && editable}
            onRestore={write}
          />
        ) : shownTab === 'translations' ? (
          <div className={styles.paneBody}>
            <h2>English source</h2>
            <pre data-entry-text>{global.text.en?.text ?? 'No English definition.'}</pre>
            {lang !== 'en' && <p>Previous English source unavailable.</p>}
            <ul className={styles.translations}>
              {languages.map((value) => (
                <li key={value}>
                  <button
                    disabled={disabled}
                    aria-current={value === lang || undefined}
                    onClick={() => update({ lang: value })}
                  >
                    {languageLabel(value)}
                  </button>
                  <span data-entry-text>
                    {!global.text[value]
                      ? 'Missing'
                      : global.text[value]?.text !== base.text[value]?.text
                        ? 'Unsaved'
                        : value === 'en' ||
                            entry?.definitions[value]?.sourceRevision ===
                              entry?.definitions.en?.revision
                          ? 'Current'
                          : 'Needs review'}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div className={`${styles.paneBody} ${styles.usagePane}`}>
            <label className={styles.search}>
              Filter usages{' '}
              <input
                type="search"
                disabled={disabled}
                value={query}
                onChange={(e) => update({ q: e.target.value }, true)}
              />
            </label>
            <div className={styles.filters}>
              {[
                { key: 'category', label: 'Category', values: filterValues.category },
                { key: 'usageLang', label: 'Language', values: filterValues.usageLang },
              ].map((filter) => (
                <label key={filter.key}>
                  {filter.label}
                  <select
                    disabled={disabled}
                    value={params.get(filter.key) ?? ''}
                    onChange={(e) => update({ [filter.key]: e.target.value })}
                  >
                    <option value="">All</option>
                    {filter.values.map((value) => (
                      <option key={value} value={value}>
                        {filter.key === 'usageLang' ? languageLabel(value as Lang) : value}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            {!uses ? (
              <p role="status" data-entry-text>
                {entry ? usageError || 'Finding usages…' : 'Usages show once this global is saved.'}
              </p>
            ) : (
              !shownRows.length && (
                <p data-entry-text>
                  {query || category || usageLang
                    ? 'No matching usages. Clear the filters to restore them.'
                    : 'Not used by any tooltip.'}
                </p>
              )
            )}
            <ul ref={usageList} className={styles.consumers} data-entry-text>
              {shownRows.map((row) => (
                <li key={row.key} data-global-usage={row.key}>
                  <Link
                    className={styles.usageLink}
                    tabIndex={disabled ? -1 : undefined}
                    onClick={(e) => {
                      if (disabled) e.preventDefault();
                    }}
                    to={row.to}
                  >
                    {row.hash !== undefined && <FinderIcon icon={row.icon} />}
                    {row.name}
                  </Link>
                  <div className={styles.consumerMeta}>
                    <span>
                      {[
                        row.category,
                        row.langs.map(languageLabel).join(', '),
                        row.direct
                          ? 'Direct'
                          : row.via.length
                            ? `Through ${row.via.join(', ')}`
                            : 'No current use',
                        row.members > 1 && `${row.members} items`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </RightPane>
    </RightPaneTabsContext.Provider>
  );

  return (
    <article className={`${page.page} ${styles.entry}`} data-other-entry={otherEntry || undefined}>
      <h1 className={page.srOnly}>{name}</h1>
      <VariantWorkspace
        tooltip={openId}
        header={header}
        editor={editor}
        preview={column ? null : <div className={page.inlinePreview}>{left}</div>}
        compendium={pane}
        compendiumLabel="Details"
      />
      {column && (
        <ShellSlot name="left">
          <div className={page.leftStack} data-other-entry={otherEntry || undefined}>
            {left}
          </div>
        </ShellSlot>
      )}
    </article>
  );
}

const noUses: GlobalUsages = { tooltips: [], globals: [] };

/**
 * The bundled rows or a lookup for the viewed ID, requested on Usages or during browser idle.
 */
function useGlobalUsages(
  data: EditorData,
  entries: readonly GlobalEntry[],
  id: string | undefined,
  wanted: boolean,
) {
  const sameCatalogue = entries === data.bundle.globals?.entries;
  // A change to another declaration can add or remove a transitive use. Recheck only the
  // opened ID against current inputs whenever the catalogue or artifact no longer matches.
  const input = useMemo(
    () => (id ? { data, entries, id, sameCatalogue } : undefined),
    [data, entries, id, sameCatalogue],
  );
  const [built, setBuilt] = useState<{
    input: NonNullable<typeof input>;
    uses?: GlobalUsages;
    error: string;
  }>();
  useEffect(() => {
    if (!input) return;
    let active = true;
    const start = async () => {
      try {
        const rows = input.sameCatalogue ? await loadUsageArtifact(input.data) : undefined;
        if (!active) return;
        const uses =
          rows?.[input.id] ??
          (await globalUsageIndex(input.data, input.entries, input.id)).of(input.id);
        if (active) setBuilt({ input, uses, error: '' });
      } catch (reason) {
        if (active)
          setBuilt({
            input,
            error: reason instanceof Error ? reason.message : 'Could not find usages.',
          });
      }
    };
    let cancel = () => {};
    if (wanted) void start();
    else if (typeof requestIdleCallback === 'function') {
      const idle = requestIdleCallback(() => void start());
      cancel = () => cancelIdleCallback(idle);
    }
    return () => {
      cancel();
      active = false;
    };
  }, [input, wanted]);
  const current = built?.input === input ? built : undefined;
  return { uses: current?.uses, error: current?.error ?? '' };
}

interface UsageRow {
  key: string;
  name: string;
  icon?: string;
  category: string;
  /** Canonical tooltip hash; absent for a global. */
  hash?: number;
  langs: Lang[];
  direct: boolean;
  via: string[];
  members: number;
  to: string;
}

/** One row per canonical tooltip and per global that uses the entry. */
function usageRows(
  uses: GlobalUsages,
  data: EditorData,
  entries: readonly GlobalEntry[],
  lang: Lang,
): UsageRow[] {
  const describe = (hash: number) => {
    const item = itemFor(hash, data);
    return {
      name: item ? listName(item, data) : `Tooltip ${hash}`,
      icon: item?.icon,
      category: (item && classifiedCategory(item, data)?.label) || '',
    };
  };
  // `import Perk from 42` reads as the tooltip's name, as in the finder.
  const named = (via: string) =>
    via.replace(/ from (\d+)$/, (_, hash: string) => ` from ${describe(Number(hash)).name}`);
  const languageOf = (langs: readonly Lang[]) => (langs.includes(lang) ? lang : langs[0]);
  const ordered = (langs: readonly Lang[]) => languages.filter((value) => langs.includes(value));
  const rows: UsageRow[] = uses.tooltips.map((use) => ({
    key: `t:${use.hash}`,
    ...describe(use.hash),
    hash: use.hash,
    langs: ordered(use.langs),
    direct: use.direct,
    via: use.via.map(named),
    members: use.members,
    // Member, language, and line of the same use, so the line exists where the editor opens.
    to: `/t/${use.hash}?lang=${use.open.lang}&variant=${use.open.variant}${use.open.line ? `&line=${use.open.line}` : ''}`,
  }));
  for (const use of uses.globals) {
    const entry = entries.find((item) => item.id === use.id);
    if (!entry) continue;
    rows.push({
      key: `g:${use.id}`,
      name: entry.name,
      category: `Global ${globalKindLabel(entry.kind).toLowerCase()}`,
      langs: ordered(use.langs),
      direct: use.direct,
      via: use.via.map(named),
      members: 1,
      to: `/globals/${use.id}?lang=${languageOf(use.langs)}`,
    });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

/** History in the right pane; a restore shows the editor where it is a separate view (phones). */
function HistoryTab(props: Parameters<typeof GlobalHistory>[0]) {
  const showEditor = useShowEditor();
  return (
    <GlobalHistory
      {...props}
      onRestore={(value) => {
        props.onRestore(value);
        showEditor();
      }}
    />
  );
}
