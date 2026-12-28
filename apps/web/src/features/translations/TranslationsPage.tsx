import {
  cloneElement,
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { currentCategoryKey, historicalCategoryKey, type Lang } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import { canonicalHash } from '../navigation/catalog';
import { useAuthStore } from '../../stores/auth';
import { managesLanguage } from '../auth/permissions';
import { TranslatorsButton } from './TranslatorsPanel';
import {
  SnippetWords,
  useSnippetCounts,
  type SnippetCounts,
} from '../snippets/SnippetTranslations';
import { CountList, ProgressBar, type CountSection } from '../../ui/CountList';
import { categoryDisplay } from '../../services/categoryLabels';
import { useDataStore } from '../../stores/data';
import {
  SkeletonRegion,
  SkeletonRows,
  SkeletonStatus,
  useSkeletonVisible,
} from '../../ui/Skeleton';
import { LoadBoundary } from '../../ui/LoadBoundary';
import { QueueList, rememberOpenedFirst } from './QueueList';
import {
  categoryOptions,
  countRows,
  filterRows,
  globalsCategory,
  parseStateFilter,
  translationIndex,
  type Coverage,
  type QueueFilters,
  type QueueRow,
  type TranslationIndex,
} from './queue';
import { availableLanguages, entryPath, queuePath, queueSummary } from './worklist';
import { newQueueId, visitState } from '../queue/model';
import type { TranslationsRestore } from '../queue/sources';
import { setUnsavedWork } from '../../stores/leaveGuard';
import { useUnsavedForm } from '../admin/useUnsavedForm';
import { startQueue } from '../queue/start';
import { translationItem } from '../queue/translationRows';
import { returnedState } from '../queue/WorkThroughBar';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import styles from './TranslationsPage.module.scss';
import { Segmented, type SegmentedOption } from '../../ui/RightPane';
import { useLeftQueue } from '../queue/useQueue';
import { useSizeOrder, useChangeSizes, type ChangeSize } from './useChangeSizes';
import { SkeletonBlock } from '../../ui/Skeleton';
import skeletonStyles from '../../ui/Skeleton.module.scss';

const searchDelayMs = 200;
const noRows: readonly QueueRow[] = [];

export function ChangeCount({
  value,
  identity,
  name,
  onRetry,
}: {
  value: ChangeSize | undefined;
  identity: string;
  name: string;
  onRetry(): void;
}) {
  const loading = useSkeletonVisible(!value, identity, !!value);
  return (
    <span
      className={styles.changeSize}
      title={
        value && 'count' in value
          ? 'English words added plus removed since this translation'
          : value && 'error' in value
            ? value.error
            : 'Finding English changes'
      }
    >
      {loading ? (
        <span
          className={skeletonStyles.region}
          style={{ display: 'inline-block' }}
          aria-hidden="true"
        >
          <SkeletonBlock height="0.65rem" width="3.5rem" />
        </span>
      ) : value && 'count' in value ? (
        `${value.count} ${value.count === 1 ? 'word' : 'words'}`
      ) : (
        <button
          type="button"
          className={styles.retrySize}
          aria-label={`Retry English change size for ${name}`}
          onClick={(event) => {
            // The pending/result cell replaces this button. Keep keyboard navigation on its row.
            event.currentTarget
              .closest('li')
              ?.querySelector<HTMLAnchorElement>('a')
              ?.focus({ preventScroll: true });
            onRetry();
          }}
        >
          Unavailable
        </button>
      )}
    </span>
  );
}

export type TranslationsSource = 'current' | 'upcoming';

// Scheduled changes (spec "Editor UX", Translations bullet): the Upcoming view is its own lazy
// chunk, and the build-switch test sits on the import itself, so a switch-OFF build has neither
// the view nor its switch (I6: nothing renders, nothing is requested or stored).
const UpcomingTranslations = lazy(() =>
  import.meta.env.VITE_SCHEDULED_ENABLED === '1'
    ? import('./upcomingView')
    : Promise.reject(new Error('Scheduled changes are off')),
);
/** Roles that may read batches (trials get no batch access, Q3; signed-out visitors none). */
const batchRoles = new Set(['maintainer', 'editor', 'translator']);
/**
 * The tab's Current / Upcoming choice: this page's memory only (per browser tab, never stored or
 * synced, and separate from the editor's preview switch), so a reload starts on Current.
 */
let rememberedSource: TranslationsSource = 'current';

/** Tests: forget the remembered choice. */
export function resetTranslationsSource() {
  rememberedSource = 'current';
}

export function Loading() {
  return (
    <div className={styles.page}>
      <SkeletonStatus>Loading translation queue</SkeletonStatus>
      <SkeletonRegion className={styles.skeleton}>
        <SkeletonRows count={12} maxRows={20} columns={[55, 25, 12]} rowHeight="2rem" />
      </SkeletonRegion>
    </div>
  );
}

/**
 * The tab's layout, shared by the Current queue and the Upcoming view: the heading bar, the
 * summary line, and the body (an optional coverage rail beside the listing).
 */
export function TranslationsFrame({
  rail,
  bar,
  summary,
  coverage,
  listing,
  onClickCapture,
  onKeyDown,
  upcoming = false,
}: {
  rail: boolean;
  /** The Upcoming view: its rows carry longer state names. */
  upcoming?: boolean;
  bar: ReactNode;
  summary: ReactNode;
  coverage: ReactNode;
  listing: ReactNode;
  onClickCapture?(): void;
  onKeyDown?(event: KeyboardEvent): void;
}) {
  return (
    <section
      className={styles.page}
      data-rail={rail ? '' : undefined}
      aria-label="Translation queue"
      onClickCapture={onClickCapture}
      onKeyDown={onKeyDown}
    >
      <div className={styles.controls}>
        <div className={styles.bar}>
          <h1>Translations</h1>
          {bar}
        </div>
        {summary && <div className={styles.summary}>{summary}</div>}
      </div>
      <div className={styles.body}>
        {coverage}
        <div className={styles.listing} data-upcoming={upcoming ? '' : undefined}>
          {listing}
        </div>
      </div>
    </section>
  );
}

/** Current | Upcoming, beside the heading on wider screens. */
function SourceSwitch({
  source,
  onSource,
}: {
  source: TranslationsSource;
  onSource(source: TranslationsSource): void;
}) {
  return (
    <Segmented
      className={styles.sourceSwitch}
      label="Translations to show"
      value={source}
      onChange={onSource}
      options={sourceOptions}
    />
  );
}

// The perf harness treats these as navigation (data-perf-navigation).
const asNavigation = (button: ReactElement) =>
  cloneElement(button as ReactElement<Record<string, unknown>>, { 'data-perf-navigation': 'true' });
const sourceOptions = [
  {
    value: 'current',
    label: 'Current',
    title: 'Translations of the saved English',
    wrap: asNavigation,
  },
  {
    value: 'upcoming',
    label: 'Upcoming',
    title: 'Translations of English that open scheduled batches change',
    tone: 'future',
    wrap: asNavigation,
  },
] as const satisfies readonly SegmentedOption<TranslationsSource>[];

/** What the Upcoming view gets from the page: the URL state, the shared controls, and actions. */
export interface UpcomingPageProps {
  language: Lang | undefined;
  available: readonly Lang[];
  translator: boolean;
  /** The requested language is not one of the reader's (it shows the first available instead). */
  unavailable: string | null;
  category: string | null;
  query: string;
  text: string;
  setText(text: string): void;
  deferredText: string;
  stateParam: string | null;
  /** The row whose read-only batch view is open (`?open=<batchId>:<hash>`), if any. */
  opened: string | null;
  phone: boolean;
  update(changes: Record<string, string | null>, push?: boolean): void;
  onPick(language: Lang): void;
  sourceSwitch: ReactNode;
  /** Whether the left side shows (not on narrow frames while the List tab shows). */
  showSide: boolean;
  /** A category chosen on the left side (null: all categories). */
  onCategory(id: string | null): void;
  /** Narrow frames: Progress | List tabs (null on wider frames). */
  paneTabs: ReactNode;
  /** Whether the list is showing (always, except the Progress tab on narrow frames). */
  showList: boolean;
  /** The filter field, with the view's own Enter handler. */
  filterField(onKeyDown: (event: KeyboardEvent) => void): ReactNode;
  onClickCapture(): void;
  onKeyDown(event: KeyboardEvent): void;
}

/** Maintainers' full category × language table, in the list area ("Compare all ..."). */
function CoverageMatrix({
  index,
  languages,
}: {
  index: TranslationIndex;
  languages: readonly Lang[];
}) {
  return (
    <div
      className={styles.tableScroll}
      tabIndex={0}
      role="region"
      aria-label="Category and language coverage"
    >
      <table>
        <caption>Translated / outdated / missing</caption>
        <thead>
          <tr>
            <th scope="col">Category</th>
            {languages.map((lang) => (
              <th key={lang} scope="col" title={languageLabel(lang)}>
                {languageLabel(lang)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {index.categories.map((category) => (
            <tr key={category.id}>
              <th scope="row">{category.label}</th>
              {languages.map((lang) => {
                const { translated, outdated, missing } = index.coverage(lang, category.id);
                return (
                  <td
                    key={lang}
                    title={`${category.label}, ${languageLabel(lang)}: ${translated} translated, ${outdated} outdated, ${missing} missing`}
                  >
                    <span data-zero={translated ? undefined : ''}>{translated}</span> /{' '}
                    <span data-zero={outdated ? undefined : ''}>{outdated}</span> /{' '}
                    <span data-zero={missing ? undefined : ''}>{missing}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const count = new Intl.NumberFormat('en');
const words = ({ translated, outdated, missing }: Coverage) =>
  `${count.format(translated)} translated, ${count.format(outdated)} outdated, ${count.format(missing)} missing`;
const percent = ({ translated, outdated, missing }: Coverage) => {
  const total = translated + outdated + missing;
  return total ? Math.floor((translated / total) * 100) : 100;
};
const coverageRow = (id: string, label: string, coverage: Coverage) => ({
  id,
  label,
  counts: [coverage.outdated, coverage.missing],
  bar: <ProgressBar {...coverage} />,
  title: `${label}: ${words(coverage)}`,
});

/**
 * The left side (every role): the person's languages, or one language's progress and its
 * categories. One row is chosen and sets the list beside it.
 */
function ProgressSide({
  index,
  available,
  language,
  level,
  category,
  view,
  manager,
  maintainer,
  snippetWords,
  snippetCounts,
  translators,
  selfId,
  onLanguage,
  onLanguages,
  onCategory,
  onView,
}: {
  index: TranslationIndex;
  available: readonly Lang[];
  language: Lang;
  level: 'languages' | 'categories';
  category: string | null;
  view: string | null;
  manager: boolean;
  maintainer: boolean;
  snippetWords: boolean;
  snippetCounts: SnippetCounts | null | 'failed';
  translators: number;
  selfId: number | string | undefined;
  onLanguage(lang: Lang): void;
  onLanguages(): void;
  onCategory(id: string | null): void;
  onView(view: 'snippets' | 'matrix'): void;
}) {
  if (level === 'languages')
    return (
      <div className={styles.progress} aria-label="Translation progress by language" role="group">
        <div className={styles.progressHead}>
          <strong>Languages</strong>
          <span className={styles.progressNote}>
            {count.format(index.translatable.length)} texts each
          </span>
          <p>Pick a language to see its categories.</p>
        </div>
        <CountList
          label="Languages"
          columns={2}
          bar
          value={view === 'matrix' ? null : language}
          onChange={(lang) => onLanguage(lang as Lang)}
          sections={[
            {
              title: 'Language',
              captions: ['Outdated', 'Missing'],
              rows: available.map((lang) =>
                coverageRow(lang, languageLabel(lang), index.coverage(lang)),
              ),
            },
          ]}
        />
        {maintainer && (
          <button
            type="button"
            className={styles.textButton}
            aria-pressed={view === 'matrix'}
            onClick={() => onView('matrix')}
          >
            Compare all categories and languages
          </button>
        )}
      </div>
    );
  const total = index.coverage(language);
  const groups = new Map<string, { id: string; label: string }[]>();
  // Globals come first in the list, but here they stay in the finder's last group, Other.
  const railed = [
    ...index.categories.filter(({ id }) => id !== globalsCategory.id),
    ...index.categories.filter(({ id }) => id === globalsCategory.id),
  ];
  for (const entry of railed) {
    const group = categoryDisplay(entry.id).group;
    groups.set(group, [...(groups.get(group) ?? []), entry]);
  }
  const sections: CountSection[] = [
    { rows: [coverageRow('', 'All categories', total)] },
    ...[...groups].map(([group, entries], position) => ({
      title: group,
      captions: position === 0 ? ['Outdated', 'Missing'] : undefined,
      rows: entries.map((entry) =>
        coverageRow(entry.id, entry.label, index.coverage(language, entry.id)),
      ),
    })),
  ];
  if (snippetWords)
    sections.push({
      title: 'Editor',
      rows: [
        {
          id: 'snippets',
          label: snippetCounts === 'failed' ? 'Snippet words · Unavailable' : 'Snippet words',
          counts:
            snippetCounts && snippetCounts !== 'failed'
              ? [snippetCounts.outdated, snippetCounts.missing]
              : [],
          bar:
            snippetCounts && snippetCounts !== 'failed' ? (
              <ProgressBar
                translated={snippetCounts.current}
                outdated={snippetCounts.outdated}
                missing={snippetCounts.missing}
              />
            ) : undefined,
        },
      ],
    });
  return (
    <div
      className={styles.progress}
      role="group"
      aria-label={`${languageLabel(language)} progress`}
    >
      {available.length > 1 && (
        <button type="button" className={styles.textButton} onClick={onLanguages}>
          ‹ All languages
        </button>
      )}
      <div className={styles.progressHead}>
        <strong>{languageLabel(language)}</strong>
        <span className={styles.progressNote}>{percent(total)}% translated</span>
        <ProgressBar className={styles.bigBar} {...total} />
        <p>{words(total)}</p>
        {manager && selfId !== undefined && (
          <p className={styles.managers}>
            {translators} {translators === 1 ? 'translator' : 'translators'}{' '}
            <TranslatorsButton lang={language} selfId={selfId} trigger="Manage" />
          </p>
        )}
      </div>
      <CountList
        label={`${languageLabel(language)} categories`}
        columns={2}
        bar
        value={view === 'snippets' ? 'snippets' : (category ?? '')}
        onChange={(id) => (id === 'snippets' ? onView('snippets') : onCategory(id || null))}
        sections={sections}
      />
    </div>
  );
}

const tabKey = 'clarity-translations-tab:v1';
function rememberedTab(): 'progress' | 'list' {
  try {
    return localStorage.getItem(tabKey) === 'list' ? 'list' : 'progress';
  } catch {
    return 'progress';
  }
}
/** Narrow frames: the left side and the list are two tabs (Progress | List). */
const narrowQuery = '(max-width: 899px)';

export function TranslationsPage() {
  useLeftQueue();
  const data = useDataStore((state) => state.data);
  const { user, loading } = useAuthStore();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const available = useMemo(() => availableLanguages(user), [user]);
  const requested = params.get('lang');
  const language: Lang | undefined = available.find((lang) => lang === requested) ?? available[0];
  const categoryParam = params.get('cat');
  const category = categoryParam === null ? null : historicalCategoryKey(categoryParam);
  // More than one language: no `lang` or `cat` means the languages level of the left side.
  const level = available.length > 1 && !requested && !category ? 'languages' : 'categories';
  const state = parseStateFilter(params.get('state'));
  const view = params.get('view');
  const query = params.get('q') ?? '';
  const [text, setText] = useState(query);
  const deferredText = useDeferredValue(text);
  const [refreshOrder, setRefreshOrder] = useState(0);
  const phone = useMedia(phoneQuery);
  const narrow = useMedia(narrowQuery);
  // Leave from the editor's queue brings the list's position and selected row back.
  const { state: routeState, key: routeKey } = useLocation();
  const returned = returnedState<TranslationsRestore>(routeState);
  // The visit on which snippet words were typed beside the progress side: a window made narrow
  // then shows List, which holds them, whatever tab was chosen before.
  const [wordsVisit, setWordsVisit] = useState<string | null>(null);
  const chosenTab =
    params.get('tab') === 'list' || params.get('tab') === 'progress'
      ? (params.get('tab') as 'list' | 'progress')
      : rememberedTab();
  const tab = wordsVisit === routeKey ? 'list' : chosenTab;
  useEffect(() => {
    try {
      localStorage.setItem(tabKey, chosenTab);
    } catch {
      // Unavailable storage: the first visit's tab again next time.
    }
  }, [chosenTab]);
  // The queue a row opens: its id rides in the row link's state, and the queue itself starts in
  // the click, with the rows shown at that moment (frozen from then on).
  const [pendingId] = useState(newQueueId);
  // Upcoming (scheduled changes) only in a switch-ON build, for roles that may read batches.
  const batchesAllowed =
    import.meta.env.VITE_SCHEDULED_ENABLED === '1' &&
    user?.role != null &&
    batchRoles.has(user.role);
  // A link to an opened Upcoming row (reload, Back from elsewhere) shows the Upcoming view.
  const [chosenSource, setChosenSource] = useState<TranslationsSource>(() => {
    if (params.get('open') || params.get('upcoming') === '1') rememberedSource = 'upcoming';
    return rememberedSource;
  });
  const source: TranslationsSource = batchesAllowed ? chosenSource : 'current';
  const small = params.get('sort') === 'small';
  const { sizes, onVisible, retryFailed } = useChangeSizes(data, source === 'current');

  // The URL is the source of truth; typing is debounced into it so every key is not a navigation.
  useEffect(() => setText(query), [query]);
  const update = (changes: Record<string, string | null>, push = false) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    // The view that is open already: nothing to do, and nothing to ask about.
    if (String(next) === String(params)) return;
    setParams(next, { replace: !push });
  };
  const commitText = () => {
    const next = new URLSearchParams(params);
    if (text) next.set('q', text);
    else next.delete('q');
    setParams(next, { replace: true });
  };
  useEffect(() => {
    if (text === query) return;
    const timer = setTimeout(commitText, searchDelayMs);
    return () => clearTimeout(timer);
    // commitText closes over the same values as the dependencies below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, query, params, setParams]);

  const index = useMemo(() => (data ? translationIndex(data) : null), [data]);
  const rows = (index && language && index.queue(language)) || noRows;
  const ordered = useSizeOrder(rows, sizes, small, refreshOrder);
  const categories = useMemo(
    () => (index ? categoryOptions(rows, index.categories) : []),
    [rows, index],
  );
  // The same list, in the same order, that the editor's queue control steps through.
  const shownFilters = useMemo(
    () => ({ state, category, query: deferredText, sort: small ? ('small' as const) : undefined }),
    [state, category, deferredText, small],
  );
  const shown = useMemo(() => filterRows(ordered, shownFilters), [ordered, shownFilters]);
  // A row opens the editor in queue mode for this view (an override opens on its base's page).
  const linkTo = useCallback(
    (row: QueueRow) => ({
      to: entryPath(row, data ? canonicalHash(row.hash, data) : row.hash),
      state: visitState({ id: pendingId, key: row.key }),
    }),
    [data, pendingId],
  );
  const startAt = useCallback(
    (
      first: QueueRow,
      filters: QueueFilters,
      rows: readonly QueueRow[],
      top: number,
      id?: string,
    ) => {
      const view = { language: language!, ...filters };
      const categoryLabel = (id: string) =>
        index?.categories.find((entry) => entry.id === id)?.label ?? id;
      return startQueue({
        id,
        source: 'translations',
        scope: 'shown',
        items: rows.map((row) => translationItem(row, data!)),
        first: translationItem(first, data!),
        origin: {
          path: queuePath(view, user),
          restore: {
            ...view,
            top,
            selectedRow: first.key,
            summary: queueSummary(view, languageLabel, categoryLabel),
          } satisfies TranslationsRestore,
        },
      });
    },
    [language, index, data, user],
  );
  const onOpen = useCallback(
    (row: QueueRow, top: number) => startAt(row, shownFilters, shown, top, pendingId),
    [startAt, shownFilters, shown, pendingId],
  );
  // The state switch counts what the category leaves, like the left side.
  const counts = useMemo(
    () => countRows(category ? filterRows(rows, { state: null, category, query: '' }) : rows),
    [rows, category],
  );
  const manager = !!user && !!language && managesLanguage(user, language);
  // Snippet words: that language's managers and maintainers (never English).
  const snippetWords = !!language && language !== 'en' && (manager || user?.role === 'maintainer');
  const snippetCounts = useSnippetCounts(snippetWords && level === 'categories' ? language : null);
  const translators = useMemo(
    () =>
      language && data
        ? Object.values(data.bundle.permissions.users).filter(
            (access) => access.role === 'translator' && access.languages?.includes(language),
          ).length
        : 0,
    [data, language],
  );

  /** The open snippet words' unsaved edits, in words; null when there are none. */
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const { ask, dialog } = useUnsavedForm(unsaved);
  useEffect(() => {
    if (unsaved && !narrow) setWordsVisit(routeKey);
  }, [unsaved, narrow, routeKey]);
  // Every way out of the form changes the address (another page, language, category, or tab), so
  // the app's leave guard asks for all of them; a tab close or reload gets the browser's prompt.
  useEffect(() => {
    if (!unsaved) return;
    setUnsavedWork({ what: unsaved, keeps: () => false });
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      setUnsavedWork(null);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [unsaved]);

  const showSkeleton = useSkeletonVisible(loading || !index, 'queue', false);
  if (loading || !index || showSkeleton) return <Loading />;

  const translator = user?.role === 'translator';
  const signature = `${language}|${state}|${category}|${deferredText}${small ? '|small' : ''}`;
  const filtered = !!(state || query);
  const unavailable = !!requested && requested !== 'all' && requested !== language;
  const openFirst = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    // The first match of what is typed now, not of the deferred list.
    const sorted = filterRows(ordered, { state, category, query: text });
    const first = sorted[0];
    if (!first) return;
    // Back must return to this filter, so it is in the URL before the editor opens.
    if (text !== query) commitText();
    rememberOpenedFirst(
      `${language}|${state}|${category}|${text}${small ? '|small' : ''}`,
      first.key,
    );
    const filters = { state, category, query: text, sort: small ? ('small' as const) : undefined };
    const { to, state: visit } = startAt(first, filters, sorted, 0);
    void navigate(to, { state: visit });
  };
  const workThrough = () => {
    const first = shown[0];
    if (!first) return;
    if (text !== query) commitText();
    rememberOpenedFirst(signature, first.key);
    const { to, state: visit } = startAt(first, shownFilters, shown, 0);
    void navigate(to, { state: visit });
  };
  const toList: Record<string, string> = narrow ? { tab: 'list' } : {};
  const pick = (lang: Lang) => {
    update({ lang, cat: null, view: null, ...toList }, true);
  };
  const chooseSource = (next: TranslationsSource) => {
    if (next === source) return;
    // Not a change of address, so it asks here.
    ask(() => {
      setUnsavedWork(null);
      rememberedSource = next;
      setChosenSource(next);
      // Each view has its own state filter; the language, category, and text carry over.
      if (params.get('state') || params.get('open')) update({ state: null, open: null });
    });
  };

  const renderFilter = (onKeyDown: (event: KeyboardEvent) => void) => (
    <input
      type="search"
      aria-label="Filter by name or hash"
      placeholder={phone ? 'Filter' : 'Filter name or hash'}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={onKeyDown}
    />
  );
  const filterField = renderFilter(openFirst);
  const sourceSwitch = batchesAllowed ? (
    <SourceSwitch source={source} onSource={chooseSource} />
  ) : null;
  const onClickCapture = () => {
    // Opening a row inside the typing debounce must not lose the filter on Back.
    if (text !== query) commitText();
  };
  const upcoming = import.meta.env.VITE_SCHEDULED_ENABLED === '1' && source === 'upcoming';
  // Current's progress side; Upcoming builds its own side in the same layout with its own counts
  // (root ruling 30-11: Ready / Changed / Stale / Needs per language and category).
  const side = !upcoming && language && (!narrow || tab === 'progress') && (
    <ProgressSide
      index={index}
      available={available}
      language={language}
      level={level}
      category={category}
      view={view}
      manager={manager}
      maintainer={user?.role === 'maintainer'}
      snippetWords={snippetWords}
      snippetCounts={snippetCounts}
      translators={translators}
      selfId={user?.id}
      onLanguage={pick}
      onLanguages={() => update({ lang: null, cat: null, view: null }, true)}
      onCategory={(id) =>
        update({ cat: id && currentCategoryKey(id), view: null, ...toList }, true)
      }
      onView={(next) => update({ view: next, ...toList }, true)}
    />
  );
  const paneTabs = narrow && language && (
    <div className={styles.paneTabs} role="group" aria-label="Translations view">
      {(['progress', 'list'] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={tab === value}
          // The tab that is shown already may be missing from the address: nothing to open or ask.
          onClick={() => {
            if (value === tab) return;
            // Only typed snippet words hold List against this address: leaving them is no navigation.
            if (value === chosenTab) ask(() => setWordsVisit(null));
            else update({ tab: value }, true);
          }}
        >
          {value === 'progress' ? 'Progress' : 'List'}
        </button>
      ))}
    </div>
  );
  if (upcoming)
    return (
      <LoadBoundary>
        <Suspense fallback={<Loading />}>
          <UpcomingTranslations
            language={language}
            available={available}
            translator={translator}
            unavailable={unavailable ? requested : null}
            category={category}
            query={query}
            text={text}
            setText={setText}
            deferredText={deferredText}
            stateParam={params.get('state')}
            opened={params.get('open')}
            phone={phone}
            update={update}
            onPick={pick}
            sourceSwitch={sourceSwitch}
            showSide={!!language && (!narrow || tab === 'progress')}
            onCategory={(id) => update({ cat: id && currentCategoryKey(id), ...toList }, true)}
            paneTabs={paneTabs || null}
            showList={!narrow || tab === 'list'}
            filterField={renderFilter}
            onClickCapture={onClickCapture}
            onKeyDown={() => {}}
          />
        </Suspense>
      </LoadBoundary>
    );

  const categoryName = category
    ? (index.categories.find((option) => option.id === category)?.label ??
      categories.find((option) => option.id === category)?.label ??
      'Unknown category')
    : null;
  const title =
    view === 'snippets'
      ? 'Snippet words'
      : view === 'matrix'
        ? 'All categories and languages'
        : (categoryName ?? (language ? languageLabel(language) : 'Translations'));
  const total = counts.outdated + counts.missing;
  const showsList = view !== 'snippets' && view !== 'matrix';
  const sortControl = (
    <label className={styles.sort}>
      <span className="sr-only">Sort translations</span>
      <select
        aria-label="Sort translations"
        value={small ? 'small' : 'default'}
        onChange={(event) =>
          update({ sort: event.target.value === 'small' ? 'small' : null }, true)
        }
      >
        <option value="default">Oldest changes first</option>
        <option value="small">Small changes first</option>
      </select>
    </label>
  );
  const listing = (!narrow || tab === 'list') && (
    <>
      {unavailable && (
        <p className={styles.empty} role="status">
          {languageLabel(requested)} is not one of your assigned languages. Showing{' '}
          {language ? languageLabel(language) : 'nothing'}.
        </p>
      )}
      {!language ? (
        <p className={styles.empty}>
          {translator
            ? 'You have no assigned languages, so there is nothing to translate.'
            : 'No languages to translate.'}
        </p>
      ) : (
        <>
          <div className={styles.listHead}>
            <h2>{title}</h2>
            {showsList && !phone && (
              <span className={styles.count} role="status">
                {filtered ? `${shown.length} of ${total}` : `${count.format(total)} to translate`}
              </span>
            )}
            {showsList && (
              <button
                type="button"
                className={styles.workThrough}
                data-perf-navigation="true"
                disabled={!shown.length}
                title={`Opens these ${shown.length} in the editor one after another, in this order.`}
                onClick={workThrough}
              >
                Work through {count.format(shown.length)}
              </button>
            )}
          </div>
          {showsList && (
            <div className={styles.listTools}>
              <Segmented
                className={styles.stateSwitch}
                label="Show"
                value={state ?? 'all'}
                onChange={(value) => update({ state: value === 'all' ? null : value })}
                options={[
                  { value: 'all', label: `All ${count.format(total)}` },
                  { value: 'outdated', label: `Outdated ${count.format(counts.outdated)}` },
                  { value: 'missing', label: `Missing ${count.format(counts.missing)}` },
                ]}
              />
              {sortControl}
              {small && (
                <button
                  type="button"
                  className={styles.refresh}
                  title="Sort again using the change sizes learned so far"
                  onClick={() => setRefreshOrder((value) => value + 1)}
                >
                  Refresh order
                </button>
              )}
              {filterField}
            </div>
          )}
          {view === 'snippets' && snippetWords ? (
            <div className={styles.words}>
              <SnippetWords key={language} lang={language} onUnsaved={setUnsaved} />
            </div>
          ) : view === 'matrix' && user?.role === 'maintainer' ? (
            <CoverageMatrix index={index} languages={available} />
          ) : shown.length ? (
            <QueueList
              key={signature}
              signature={signature}
              rows={shown}
              linkTo={linkTo}
              onOpen={onOpen}
              onVisible={onVisible}
              secondary={category ? null : undefined}
              extra={(row) =>
                row.state === 'outdated' && !row.global && row.ageMs ? (
                  <ChangeCount
                    value={sizes.get(row.key)}
                    identity={row.key}
                    name={row.name}
                    onRetry={() => retryFailed(row.key)}
                  />
                ) : null
              }
              restored={
                returned &&
                `${returned.language}|${returned.state}|${returned.category}|${returned.query}${(returned as TranslationsRestore & { sort?: string }).sort === 'small' ? '|small' : ''}` ===
                  signature
                  ? { top: returned.top, selected: returned.selectedRow }
                  : undefined
              }
              label={`${languageLabel(language)} tooltips to translate`}
            />
          ) : (
            <p className={styles.empty} role="status">
              {filtered
                ? 'No tooltips match these filters.'
                : `Nothing to translate in ${categoryName ?? languageLabel(language)}.`}{' '}
              {filtered && (
                <button
                  type="button"
                  className={styles.clearFilters}
                  onClick={() => {
                    setText('');
                    update({ state: null, q: null });
                  }}
                >
                  Clear filters
                </button>
              )}
            </p>
          )}
        </>
      )}
    </>
  );
  return (
    <TranslationsFrame
      rail={!!side && !narrow}
      onClickCapture={onClickCapture}
      bar={
        <>
          {dialog}
          {sourceSwitch}
          {paneTabs}
        </>
      }
      summary={null}
      coverage={side}
      listing={listing}
    />
  );
}
