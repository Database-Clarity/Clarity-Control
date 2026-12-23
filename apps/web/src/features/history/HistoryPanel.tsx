import { LoadingSkeleton } from '../../ui/Skeleton';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Lang, Tooltip } from '@clarity/core';
import type { TranslationRevisions } from '../../../../../packages/core/src/translationRevision';
import { apiUrl } from '../../services/api';
import { type HistoryCommit } from '../../services/history';
import { errorMessage } from '../../services/http';
import { replaceDraft } from '../../services/save/drafts';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { HistoryEntry, type HistoryEntryProps } from './HistoryEntry';
import {
  SkeletonRegion,
  SkeletonRows,
  SkeletonStatus,
  useSkeletonVisible,
} from '../../ui/Skeleton';
import { PanelRow } from '../../ui/PanelRow';
import { When } from '../../ui/When';
import { lastEdit } from './lastEdit';
import { itemFor } from '../navigation/catalog';
import { useRevisionCache } from './revisions';
import { revertDraft } from './revert';
import { canEditLanguage, canRollBackUpload } from '../auth/permissions';
import { LegacyHistorySection } from './LegacyHistory';
import styles from './History.module.scss';
import {
  isRelevant,
  carriedFromTrailer,
  noImpactFromTrailer,
  stillCorrectFromTrailer,
  projectHistory,
  viewScope,
  type HistoryScope,
} from './scope';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';

/**
 * One collapsed row: "Edited <date> by <author>, n revisions". Expanding it shows the commit list
 * with compare and Restore. Metadata may prefetch; revision bodies load only while open.
 * `attribution` is the open language's own last edit and legacy upload, shown above the commits.
 */
export function HistoryPanel({
  hash,
  readOnly = false,
  suspended = false,
  attribution,
  language = 'en',
}: {
  language?: Lang;
  hash: number;
  readOnly?: boolean;
  suspended?: boolean;
  attribution?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Another member of this tooltip's accepted group, picked for viewing only. The pick ends with
  // the tooltip it was made on.
  const [picked, setPicked] = useState<{ on: number; hash: number }>();
  const data = useDataStore((state) => state.data);
  const members =
    data?.bundle.aliasGroups?.groups[hash]?.members.filter((member) => member !== hash) ?? [];
  const member = picked?.on === hash && members.includes(picked.hash) ? picked.hash : undefined;
  if (picked && member === undefined) setPicked(undefined);
  const viewed = member ?? hash;
  const viewOnly = readOnly || member !== undefined;
  // An upload rollback moves the bundle head, which remounts the list below and closes its
  // popover: the outcome is kept here, and focus moves to it.
  const [rolledBack, setRolledBack] = useState<string>();
  const rolledBackNotice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (rolledBack) rolledBackNotice.current?.focus();
  }, [rolledBack]);
  const scope = useMemo(() => viewScope(language, readOnly), [language, readOnly]);
  const user = useAuthStore((state) => state.user);
  const tooltip = data?.bundle.tooltips[hash];
  const draft = useDraftStore((state) => state.drafts[hash]);
  const editOf = (value: Tooltip | undefined) => {
    const shown = projectHistory(value ?? null, scope) ?? { hash, text: {}, associated: [] };
    return lastEdit(language === 'en' ? { ...shown, legacy: value?.legacy } : shown);
  };
  // Saved edits only: an unsaved draft is not one.
  const edit = editOf(tooltip);
  const signedIn = Boolean(apiUrl && user?.role);
  const cache = useRevisionCache(viewed);
  useEffect(() => {
    if (suspended) {
      cache.cancelPending();
      return;
    }
    if (!signedIn) return;
    void cache.page(1).catch(() => undefined);
  }, [cache, signedIn, suspended]);
  useEffect(() => () => cache.cancelPending(), [cache]);
  return (
    <PanelRow
      label="History"
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          cache.cancelPending();
          // The outcome belongs to this visit; reopening History starts clean.
          setRolledBack(undefined);
        }
        setOpen(next);
      }}
      summary={
        edit.at !== undefined ? (
          <>
            Edited <When value={edit.at} nowrap /> by {edit.by ?? 'unknown author'}
          </>
        ) : editOf(draft?.next).at !== undefined ? (
          'Not saved yet'
        ) : undefined
      }
    >
      {data && members.length > 0 && (
        <div className={styles.memberRow}>
          <select
            aria-label="Show the history of"
            value={viewed}
            onChange={(event) => {
              const next = Number(event.target.value);
              setRolledBack(undefined);
              setPicked(next === hash ? undefined : { on: hash, hash: next });
            }}
          >
            <option value={hash}>{itemFor(hash, data)?.name ?? hash} (main)</option>
            {members.map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </select>
          {member !== undefined && (
            <span>Viewing only: this entry shares the main entry's text.</span>
          )}
        </div>
      )}
      {member === undefined && attribution}
      {!signedIn ? <p>Sign in as a configured member to view v2 history.</p> : null}
      {rolledBack && (
        <p role="status" tabIndex={-1} ref={rolledBackNotice} className={styles.outcome}>
          {rolledBack}
        </p>
      )}
      {signedIn && (
        <HistoryContent
          key={`v2-${cache.identity}-${language}-${readOnly}`}
          scope={scope}
          hash={viewed}
          member={member !== undefined}
          readOnly={viewOnly}
          suspended={suspended}
          onRolledBack={setRolledBack}
        />
      )}
      {language === 'en' && (
        <LegacyHistorySection
          key={`legacy-${user?.id}-${user?.role}`}
          hash={viewed}
          readOnly={viewOnly}
        />
      )}
    </PanelRow>
  );
}

function HistoryContent({
  scope,
  hash,
  member = false,
  readOnly = false,
  suspended = false,
  onRolledBack,
}: {
  /** Shows an upload rollback outcome above the list (which the rollback remounts). */
  onRolledBack?(message: string): void;
  hash: number;
  /** Another group member's history, viewed from its main entry. */
  member?: boolean;
  readOnly?: boolean;
  suspended?: boolean;
  scope: HistoryScope;
}) {
  const user = useAuthStore((state) => state.user);
  const base = useDataStore((state) => state.data?.bundle.tooltips[hash]);
  const data = useDataStore((state) => state.data);
  const item = useMemo(() => (data ? itemFor(hash, data) : undefined), [hash, data]);
  const draft = useDraftStore((state) => state.drafts[hash]);
  const hydrated = useDraftStore((state) => state.hydrated);
  const cache = useRevisionCache(hash);
  const [commits, setCommits] = useState<HistoryCommit[]>(() => cache.peekPage(1) ?? []);
  // One viewport-sized group, plus one group ahead. API pages stay unchanged.
  const windowSize = 8;
  const [visibleCount, setVisibleCount] = useState(windowSize);
  const sentinel = useRef<HTMLLIElement>(null);
  const prefetchedWindow = useRef<number>();
  const [page, setPage] = useState(1);
  const pageStart = useRef({ page: 1, count: 0 });
  if (pageStart.current.page !== page) pageStart.current = { page, count: commits.length };
  const [loadedPage, setLoadedPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const loadingSkeleton = useSkeletonVisible(loading && !error, cache, true);
  const [notice, setNotice] = useState<string>();
  // The loaded version was saved or discarded: the notice was about that draft.
  if (notice && !draft) setNotice(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (suspended) return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void cache.page(page).then(
      (result) => {
        if (controller.signal.aborted) return;
        // Hints and completed cache entries never flash a skeleton on a new page.
        setRelevance((previous) => ({
          ...previous,
          ...Object.fromEntries(
            result.flatMap((entry) => {
              const changes = cache.peekChanges(entry);
              return changes ? [[entry.commit, isRelevant(changes, scope)]] : [];
            }),
          ),
        }));
        setCommits((previous) =>
          page === 1
            ? result
            : [
                ...previous.filter((entry) => !result.some((next) => next.commit === entry.commit)),
                ...result,
              ],
        );
        setLoadedPage(page);
        setHasMore(result.length === 30);
        setLoading(false);
      },
      (reason: unknown) => {
        if (!controller.signal.aborted) {
          setError(errorMessage(reason));
          setLoading(false);
        }
      },
    );
    return () => controller.abort();
  }, [cache, page, attempt, suspended, scope]);
  const [relevance, setRelevance] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      commits.flatMap((entry) => {
        const changes = cache.peekChanges(entry);
        return changes ? [[entry.commit, isRelevant(changes, scope)]] : [];
      }),
    ),
  );
  const [classifying, setClassifying] = useState(false);
  useEffect(() => {
    if (suspended || loading) return;
    let active = true;
    setClassifying(true);
    const limit = Math.min(commits.length, visibleCount + windowSize);
    const classifyGroup = async (start: number, end: number) => {
      let nextIndex = start;
      const run = async () => {
        while (active && nextIndex < end) {
          const index = nextIndex++;
          const changes = await cache.classify(commits, index, loadedPage, hasMore);
          if (!active) return;
          setRelevance((previous) => ({
            ...previous,
            [commits[index].commit]: isRelevant(changes, scope),
          }));
        }
      };
      await Promise.all(Array.from({ length: 4 }, run));
    };
    void (async () => {
      const visibleEnd = Math.min(visibleCount, limit);
      await classifyGroup(0, visibleEnd);
      if (active) await classifyGroup(visibleEnd, limit);
      if (active) setClassifying(false);
    })().catch((reason: unknown) => {
      if (active) {
        setError(errorMessage(reason));
        setClassifying(false);
      }
    });
    return () => {
      active = false;
    };
  }, [cache, commits, loadedPage, hasMore, scope, suspended, loading, attempt, visibleCount]);
  useEffect(() => {
    if (suspended || typeof IntersectionObserver === 'undefined' || !sentinel.current) return;
    const root = sentinel.current.closest('[data-open]')?.lastElementChild;
    if (!root) return;
    let scrolled = false;
    let nearEnd = false;
    const advance = () => {
      if (scrolled && nearEnd) {
        scrolled = false;
        setVisibleCount((count) => count + windowSize);
      }
    };
    const onScroll = () => {
      scrolled = true;
      advance();
    };
    const observer = new IntersectionObserver(
      ([entry]) => {
        nearEnd = Boolean(entry?.isIntersecting);
        advance();
      },
      { root },
    );
    root.addEventListener('scroll', onScroll, { passive: true });
    observer.observe(sentinel.current);
    return () => {
      observer.disconnect();
      root.removeEventListener('scroll', onScroll);
    };
  }, [visibleCount, commits.length, suspended]);
  useEffect(() => {
    if (
      !suspended &&
      !loading &&
      hasMore &&
      visibleCount + windowSize > commits.length &&
      prefetchedWindow.current !== visibleCount
    ) {
      prefetchedWindow.current = visibleCount;
      setPage((value) => value + 1);
    }
  }, [visibleCount, commits.length, suspended, loading, hasMore]);
  const range = commits.slice(0, visibleCount);
  const knownRange =
    range.length > 0 && range.every((entry) => relevance[entry.commit] !== undefined);
  const hidden = knownRange ? range.filter((entry) => relevance[entry.commit] === false).length : 0;
  const current = draft?.next ?? base;
  const canRestore =
    !readOnly &&
    hydrated &&
    Boolean(base) &&
    Boolean(user?.role) &&
    (user?.role !== 'translator' ||
      scope.languages.some((language) => language !== 'en' && user.languages?.includes(language)));

  const rollbackLang = readOnly
    ? undefined
    : scope.languages.find((language) => canRollBackUpload(user, language));
  const restore = useCallback(
    (version: Tooltip, commit: string) => {
      setNotice(undefined);
      if (!canRestore || !base || !current || !user || !hydrated) return;
      const next = revertDraft(current, version, user, scope, true);
      const revisions: TranslationRevisions = { ...draft?.translationRevisions };
      const original = draft?.base ?? base;
      if (/^[0-9a-f]{40}$/.test(commit))
        for (const lang of scope.languages) {
          if (lang === 'en' || !canEditLanguage(user, lang)) continue;
          delete revisions[lang];
          const entry = next.text[lang];
          const saved = original.text[lang];
          const sourceUpdatedAt = entry?.sourceUpdatedAt;
          if (
            sourceUpdatedAt &&
            saved &&
            saved.text === entry.text &&
            saved.sourceUpdatedAt !== sourceUpdatedAt
          )
            revisions[lang] = { commit, sourceUpdatedAt, restore: true };
        }
      replaceDraft(base, next, false, revisions);
      setNotice(
        'Historical version loaded as a local draft. Review it in the editor and use the normal save flow to commit it; nothing was saved or pushed automatically.',
      );
    },
    [canRestore, base, current, draft?.base, draft?.translationRevisions, user, hydrated, scope],
  );

  return (
    <section aria-label={`History for ${hash}`} className={styles.historySection}>
      {error && (
        <InlineAlert onRetry={() => setAttempt((value) => value + 1)} retryLabel="Retry history">
          {plainError(error)}
        </InlineAlert>
      )}
      {notice && <p role="status">{notice}</p>}
      {hidden > 0 && (
        <p className={styles.hiddenCount} title="Only changes relevant to this view are listed.">
          {hidden} {hidden === 1 ? 'change' : 'changes'} hidden in this view
        </p>
      )}
      {classifying && <p role="status">Checking revision scope...</p>}
      <ol
        hidden={page === 1 && !error && (loading || loadingSkeleton)}
        style={
          page === 1 && !error && (loading || loadingSkeleton) ? { display: 'none' } : undefined
        }
        className={styles.commits}
        aria-busy={
          loading ||
          commits.slice(0, visibleCount).some((entry) => relevance[entry.commit] === undefined)
        }
      >
        {commits
          .slice(
            0,
            page > 1 && (loading || loadingSkeleton)
              ? Math.min(visibleCount, pageStart.current.count)
              : visibleCount,
          )
          .map((entry, index) => (
            <ScopedHistoryEntry
              key={entry.commit}
              relevant={relevance[entry.commit]}
              scope={scope}
              entry={entry}
              index={index}
              commits={commits}
              page={loadedPage}
              hasMore={hasMore}
              cache={cache}
              current={current}
              item={item}
              translator={user?.role === 'translator'}
              carriedLanguages={carriedFromTrailer(entry.message, hash)}
              noTranslationImpact={noImpactFromTrailer(entry.message, hash)}
              stillCorrectLanguages={stillCorrectFromTrailer(entry.message, hash).filter((lang) =>
                scope.languages.includes(lang),
              )}
              canRestore={canRestore}
              onRestore={restore}
              rollbackLang={rollbackLang}
              onRolledBack={onRolledBack}
            />
          ))}
        {visibleCount < commits.length && (
          <li ref={sentinel} aria-hidden="true" data-history-more="true" />
        )}
      </ol>
      {!error && (loading || loadingSkeleton) && (
        <LoadingSkeleton label="Loading commits..." shape="rows" visible={loadingSkeleton} />
      )}

      {!loading &&
        !classifying &&
        (!commits.length || knownRange) &&
        !range.some((entry) => relevance[entry.commit]) &&
        !error && (
          <p>
            {member && !commits.length
              ? 'This entry has no saves since the migration.'
              : 'No relevant changes in these revisions.'}
          </p>
        )}
      {visibleCount < commits.length && (
        <button type="button" onClick={() => setVisibleCount((count) => count + windowSize)}>
          Show older revisions
        </button>
      )}
      {visibleCount >= commits.length && hasMore && !error && (
        <button type="button" disabled={loading} onClick={() => setPage((value) => value + 1)}>
          Load more commits
        </button>
      )}
    </section>
  );
}

function ScopedHistoryEntry({
  relevant,
  ...props
}: HistoryEntryProps & { relevant: boolean | undefined }) {
  const skeleton = useSkeletonVisible(
    relevant === undefined,
    props.entry.commit,
    relevant !== undefined,
  );
  if (skeleton)
    return (
      <li data-history-pending="true">
        <SkeletonRegion>
          <SkeletonRows count={1} columns={[65, 35]} rowHeight="3rem" />
        </SkeletonRegion>
        <SkeletonStatus>Checking revision scope</SkeletonStatus>
      </li>
    );
  return relevant ? <HistoryEntry {...props} /> : null;
}
