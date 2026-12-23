/**
 * The Translations tab's Upcoming view (scheduled changes; loaded only by a switch-ON build, for
 * maintainers, editors, and translators). Rows, states, and coverage come from `upcoming.ts` over
 * the editor's Upcoming loader: GET /batches when the view opens (then every minute while visible),
 * and every open batch's members at the listed head (cached per head; re-read only when a batch's
 * revision moves). A row opens the read-only batch view in this tab (`?open=<batchId>:<hash>`,
 * pushed, so Back returns to the list at the same row); editing in a batch arrives later.
 */
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { Lang } from '@clarity/core';
import { languageLabel } from '../../languageLabels';
import { useDataStore } from '../../stores/data';
import {
  ensureBatch,
  ensureOpenBatches,
  refreshBatches,
  startUpcoming,
} from '../tooltip/UpcomingSwitch.load';
import { upcomingStore, type OpenBatch, type UpcomingStore } from '../tooltip/UpcomingSwitch.store';
import { QueueList, rememberOpenedFirst, type RowState } from './QueueList';
import { TranslationsFrame, type UpcomingPageProps } from './TranslationsPage';
import {
  countUpcoming,
  filterUpcoming,
  parseUpcomingFilter,
  upcomingCategories,
  upcomingCoverage,
  upcomingRows,
  upcomingStateText,
  upcomingStateTitle,
  type LoadedBatch,
  type UpcomingFilter,
  type UpcomingFilters,
  type UpcomingRow,
} from './upcoming';
import { UpcomingDetail } from './upcomingDetail';
import styles from './TranslationsPage.module.scss';
import { newQueueId, visitState } from '../queue/model';
import { returnedState } from '../queue/WorkThroughBar';
import type { TranslationsRestore } from '../queue/sources';
import { startUpcomingQueue, upcomingItem } from '../queue/startUpcoming';
import { InlineAlert } from '../../ui/InlineAlert';
import { CountList } from '../../ui/CountList';

const noRows: readonly UpcomingRow[] = [];

/** Open batches whose members have loaded, with those still loading or failed. */
function loadedBatches(memberOf: UpcomingStore['memberOf'], loads: UpcomingStore['loads']) {
  const loaded: LoadedBatch[] = [];
  const pending: OpenBatch[] = [];
  const failed: OpenBatch[] = [];
  for (const batch of new Set(Object.values(memberOf))) {
    const load = loads[batch.id];
    if (load?.state === 'ready') loaded.push({ batch, upcoming: load.upcoming });
    else if (load?.state === 'failed') failed.push(batch);
    else pending.push(batch);
  }
  return { loaded, pending, failed };
}

const openKey = (row: Pick<UpcomingRow, 'batchId' | 'hash'>) => `${row.batchId}:${row.hash}`;

function rowState(row: UpcomingRow): RowState {
  return { text: upcomingStateText[row.state], state: row.state, title: upcomingStateTitle(row) };
}

/**
 * Upcoming's left side, in the shared filter-list layout (root ruling 30-11): the per-language
 * Ready / Changed / Stale / Needs counts it always had (`upcomingCoverage`, scoped to the chosen
 * category; maintainers and editors, as before), then this language's categories with the same
 * counts. Counts show a dash while batches load, never a false 0.
 */
function UpcomingSide({
  rowsFor,
  loading,
  languages,
  language,
  category,
  categories,
  coverage,
  onPick,
  onCategory,
}: {
  rowsFor(language: Lang): readonly UpcomingRow[];
  loading: boolean;
  languages: readonly Lang[];
  language: Lang;
  category: string | null;
  categories: readonly { id: string; label: string }[];
  /** The per-language counts (not for translators, as before). */
  coverage: boolean;
  onPick(language: Lang): void;
  onCategory(id: string | null): void;
}) {
  const captions = ['Ready', 'Changed', 'Stale', 'Needs'];
  const row = (id: string, label: string, rows: readonly UpcomingRow[], scope?: string | null) => {
    if (loading) return { id, label, counts: [], title: `${label}: not loaded yet` };
    const { ready, changed, stale, needs } = upcomingCoverage(rows, scope);
    return {
      id,
      label,
      counts: [ready, changed, stale, needs],
      title: `${label}: ${ready} ready, ${changed} current changed, ${stale} stale, ${needs} need translation`,
    };
  };
  const scope = category ? categories.find((option) => option.id === category) : undefined;
  return (
    <div
      className={styles.progress}
      style={{ ['--count-col' as string]: '3.25rem' }}
      role="group"
      aria-label="Upcoming side"
    >
      {coverage && (
        <CountList
          label={`Upcoming coverage by language, ${scope ? `${scope.label} only` : 'all categories'}`}
          columns={4}
          value={language}
          onChange={(lang) => onPick(lang as Lang)}
          sections={[
            {
              // The scope (all categories or one) is in the list's accessible name and the
              // chosen category row below; the caption stays short.
              title: 'Language',
              captions,
              rows: languages.map((lang) =>
                row(lang, languageLabel(lang), rowsFor(lang), category),
              ),
            },
          ]}
        />
      )}
      <CountList
        className={coverage ? styles.upcomingCategories : undefined}
        label={`${languageLabel(language)} upcoming categories`}
        columns={4}
        value={category ?? ''}
        onChange={(id) => onCategory(id || null)}
        sections={[
          {
            title: languageLabel(language),
            captions: coverage ? undefined : captions,
            rows: [
              row('', 'All categories', rowsFor(language)),
              ...categories.map((option) =>
                row(option.id, option.label, rowsFor(language), option.id),
              ),
            ],
          },
        ]}
      />
    </div>
  );
}

export default function UpcomingTranslations({
  language,
  available,
  onPick,
  onCategory,
  translator,
  unavailable,
  category,
  query,
  text,
  setText,
  deferredText,
  stateParam,
  opened,
  update,
  sourceSwitch,
  showSide,
  paneTabs,
  showList,
  filterField,
  onClickCapture,
  onKeyDown,
}: UpcomingPageProps) {
  const [pendingId] = useState(newQueueId);
  const data = useDataStore((state) => state.data);
  const navigate = useNavigate();
  const { pathname, search, state: routeState } = useLocation();
  const useStore = upcomingStore();
  const head = useStore((state) => state.head);
  const listFailed = useStore((state) => state.listFailed);
  const memberOf = useStore((state) => state.memberOf);
  const loads = useStore((state) => state.loads);
  const state = parseUpcomingFilter(stateParam);
  const returned = returnedState<TranslationsRestore & { upcomingState?: string | null }>(
    routeState,
  );

  // List now and every minute while visible; read every open batch's members as listings arrive.
  useEffect(() => startUpcoming(), []);
  useEffect(() => {
    if (head) ensureOpenBatches();
  }, [head, memberOf]);

  const { loaded, pending, failed } = useMemo(
    () => loadedBatches(memberOf, loads),
    [memberOf, loads],
  );
  // Rows per language, built on demand (the coverage rail asks for every language).
  const rowsFor = useMemo(() => {
    const cache = new Map<Lang, UpcomingRow[]>();
    return (lang: Lang) => {
      let rows = cache.get(lang);
      if (!rows) cache.set(lang, (rows = data ? upcomingRows(data, loaded, lang) : []));
      return rows;
    };
  }, [data, loaded]);
  const rows = language ? rowsFor(language) : noRows;
  const several = useMemo(() => new Set(rows.map((row) => row.batchId)).size > 1, [rows]);
  const categories = useMemo(() => upcomingCategories(rows), [rows]);
  const shownFilters = useMemo<UpcomingFilters>(
    () => ({ state, category, query: deferredText }),
    [state, category, deferredText],
  );
  const shown = useMemo(() => filterUpcoming(rows, shownFilters), [rows, shownFilters]);
  const counts = useMemo(
    () =>
      countUpcoming(category ? filterUpcoming(rows, { state: null, category, query: '' }) : rows),
    [rows, category],
  );

  // A row's read-only view: this page with `open`, and the typed filter committed with it so
  // Back returns to the same list.
  const openPath = useCallback(
    (row: UpcomingRow) => {
      const next = new URLSearchParams(search);
      if (text) next.set('q', text);
      else next.delete('q');
      next.set('open', openKey(row));
      return `${pathname}?${next.toString()}`;
    },
    [pathname, search, text],
  );
  const linkTo = useCallback(
    (row: UpcomingRow) => ({
      to: (upcomingItem(row, data!).detail as { path: string }).path,
      state: visitState({ id: pendingId, key: row.key }),
    }),
    [data, pendingId],
  );

  const signature = `upcoming|${language}|${state}|${category}|${deferredText}`;
  const filtered = !!(state || category || query);
  const listingReady = head !== null && !pending.length;

  // ---- The read-only batch view of one row. ----
  const openRow = opened ? rows.find((row) => openKey(row) === opened) : undefined;
  if (opened) {
    const back = () => {
      if ((routeState as { upcomingFromList?: boolean } | null)?.upcomingFromList)
        void navigate(-1);
      else update({ open: null });
    };
    const load = openRow ? loads[openRow.batchId] : undefined;
    if (openRow && load?.state === 'ready') {
      const at = shown.indexOf(openRow);
      const step = (offset: number) => {
        const target = at >= 0 ? shown[at + offset] : undefined;
        return target ? openPath(target) : undefined;
      };
      return (
        <UpcomingDetail
          key={openRow.key}
          row={openRow}
          batch={memberOf[openRow.hash]!}
          member={load.upcoming.members[openRow.hash]!}
          future={load.upcoming.overlay[openRow.hash]!.next}
          current={data?.bundle.tooltips[openRow.hash]}
          steps={{
            previous: step(-1),
            next: step(1),
            position: at >= 0 ? `${at + 1} of ${shown.length}` : undefined,
            state: routeState,
          }}
          onBack={back}
        />
      );
    }
    // Why the row is not shown: still loading, a load failed (with its Retry), or truly gone.
    const openedBatch = opened.split(':')[0];
    const failedBatch = failed.find((batch) => batch.id === openedBatch);
    const listingFailed = listFailed && head === null;
    const waiting =
      !listingFailed &&
      !failedBatch &&
      (head === null || pending.some((b) => b.id === openedBatch));
    const message = listingFailed
      ? 'Scheduled batches did not load.'
      : failedBatch
        ? `"${failedBatch.name}" did not load.`
        : waiting
          ? 'Loading the upcoming translation…'
          : 'This row is no longer upcoming: its batch closed, or current English caught up.';
    return (
      <TranslationsFrame
        rail={false}
        bar={sourceSwitch}
        summary={null}
        coverage={null}
        listing={
          <p className={styles.empty} role={listingFailed || failedBatch ? 'alert' : 'status'}>
            {message}
            {(listingFailed || failedBatch) && (
              <button
                type="button"
                onClick={() => (failedBatch ? ensureBatch(failedBatch.id) : void refreshBatches())}
              >
                Retry
              </button>
            )}
            {!waiting && (
              <button type="button" onClick={back}>
                Back to Upcoming
              </button>
            )}
          </p>
        }
      />
    );
  }

  const openFirst = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    const first = filterUpcoming(rows, { state, category, query: text })[0];
    if (!first) return;
    // Back must return to this filter, so it is in the list's URL before the view opens.
    if (text !== query) update({ q: text || null });
    rememberOpenedFirst(`upcoming|${language}|${state}|${category}|${text}`, first.key);
    if (!data) return;
    const filters = { state, category, query: text };
    const matching = filterUpcoming(rows, filters);
    const origin = new URLSearchParams(search);
    if (text) origin.set('q', text);
    else origin.delete('q');
    const target = startUpcomingQueue(first, matching, data, `${pathname}?${origin}`, filters, 0);
    void navigate(target.to, { state: target.state });
  };
  const setFilter = (value: Exclude<UpcomingFilter, null>) =>
    update({ state: state === value ? null : value });
  const field = filterField(openFirst);
  const countLine = (
    <span className={styles.count} role="status">
      {!listingReady
        ? listFailed && head === null
          ? 'Not loaded'
          : 'Loading batches…'
        : filtered
          ? `${shown.length} of ${rows.length}`
          : `${rows.length} upcoming`}
    </span>
  );

  return (
    <TranslationsFrame
      upcoming
      rail={showSide && !paneTabs}
      onClickCapture={onClickCapture}
      onKeyDown={onKeyDown}
      bar={
        <>
          {sourceSwitch}
          {paneTabs}
        </>
      }
      summary={null}
      coverage={
        showSide &&
        language && (
          <UpcomingSide
            rowsFor={rowsFor}
            loading={!listingReady}
            languages={available}
            language={language}
            category={category}
            categories={categories}
            coverage={!translator && available.length > 0}
            onPick={onPick}
            onCategory={onCategory}
          />
        )
      }
      listing={
        showList && (
          <>
            {language && (
              <div className={styles.summary} data-upcoming-head="">
                <h2 className={styles.upcomingTitle}>
                  {category
                    ? (categories.find((option) => option.id === category)?.label ??
                      'Unknown category')
                    : languageLabel(language)}
                </h2>
                <div role="group" aria-label="Show">
                  <button
                    type="button"
                    data-perf-navigation="true"
                    aria-pressed={state === 'todo'}
                    title="Needs translation, Stale, and Current changed"
                    onClick={() => setFilter('todo')}
                  >
                    To do{listingReady && ` ${counts.todo}`}
                  </button>
                  <button
                    type="button"
                    data-perf-navigation="true"
                    aria-pressed={state === 'ready'}
                    title="Translated against the batch English"
                    onClick={() => setFilter('ready')}
                  >
                    Ready{listingReady && ` ${counts.ready}`}
                  </button>
                </div>
                {field}
                {countLine}
              </div>
            )}
            {unavailable && (
              <p className={styles.empty} role="status">
                {languageLabel(unavailable)} is not one of your assigned languages. Showing{' '}
                {language ? languageLabel(language) : 'nothing'}.
              </p>
            )}
            {listFailed && head === null && (
              <InlineAlert onRetry={() => void refreshBatches()}>
                Scheduled batches did not load.
              </InlineAlert>
            )}
            {failed.length > 0 && (
              <InlineAlert
                onRetry={() => {
                  for (const batch of failed) ensureBatch(batch.id);
                }}
              >
                {failed.length === 1
                  ? `"${failed[0]!.name}" did not load.`
                  : `${failed.length} batches did not load.`}
              </InlineAlert>
            )}
            {!language ? (
              <p className={styles.empty}>
                {translator
                  ? 'You have no assigned languages, so there is nothing to translate.'
                  : 'No languages to translate.'}
              </p>
            ) : shown.length ? (
              <QueueList<UpcomingRow>
                key={signature}
                signature={signature}
                rows={shown}
                restored={
                  returned &&
                  returned.language === language &&
                  returned.upcomingState === state &&
                  returned.category === category &&
                  returned.query === query
                    ? { top: returned.top, selected: returned.selectedRow }
                    : undefined
                }
                linkTo={linkTo}
                onOpen={(row, top) => {
                  if (data)
                    startUpcomingQueue(
                      row,
                      shown,
                      data,
                      `${pathname}${search}`,
                      shownFilters,
                      top,
                      pendingId,
                    );
                }}
                secondary={(row) => (several ? `${row.batchName} · ${row.category}` : row.category)}
                rowState={rowState}
                title={(row) => `${row.name} · ${row.hash} · ${row.batchName}`}
                label={`${languageLabel(language)} upcoming translations`}
              />
            ) : !listingReady ? (
              !listFailed && (
                <p className={styles.empty} role="status">
                  Loading scheduled batches…
                </p>
              )
            ) : failed.length && !filtered && !loaded.length ? null : (
              // Beside a load error, never claim there is nothing to do: speak only for what loaded.
              <p className={styles.empty} role="status">
                {filtered
                  ? 'No upcoming translations match these filters.'
                  : failed.length
                    ? 'Nothing to translate in the batches that loaded.'
                    : 'No open batch changes English that needs translating.'}{' '}
                {filtered && (
                  <button
                    type="button"
                    className={styles.clearFilters}
                    onClick={() => {
                      setText('');
                      update({ state: null, cat: null, q: null });
                    }}
                  >
                    Clear filters
                  </button>
                )}
              </p>
            )}
          </>
        )
      }
    />
  );
}
