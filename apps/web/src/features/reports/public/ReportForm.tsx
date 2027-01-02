import { SkeletonBoundary } from '../../../ui/Skeleton';
import { LoadBoundary } from '../../../ui/LoadBoundary';
import { languages } from '../../../../../../packages/core/src/languageCodes';
import type { ReportSubmission } from '../../../../../../packages/core/src/reports/compareSchemas';
import {
  maxReportFileName,
  maxReportFileNote,
} from '../../../../../../packages/core/src/reports/attachments';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { languageLabel } from '../../../languageLabels';
import { categorySpecs } from '../../../services/categoryLabels';
import {
  publicAnchors,
  ReportApiError,
  waitText,
  type PublicAnchor,
  type ReportCatalog,
} from '../../../services/reports';
import { useAuthStore } from '../../../stores/auth';
import { apiUrl } from '../../../services/apiAuth';
import { AnnotatedTooltip, type LineKey } from './AnnotatedTooltip';
import {
  anchorFor,
  browserLang,
  categoryLabels,
  defaultCategory,
  dropMarks,
  emptyDraft,
  isEmptyDraft,
  isWholeLine,
  lineMark,
  markRange,
  maxNoteLength,
  maxNotes,
  maxOverallLength,
  newCapability,
  reanchorDraft,
  readDraft,
  rememberRecent,
  rememberSecret,
  switchDraftLanguage,
  wordAt,
  wordsOf,
  writeDraft,
  type DraftNote,
  type Mark,
  type ReportCategory,
  type ReportDraft,
} from './draft';
import { ItemIdentity } from './ItemIdentity';
import { ReportIdentityButton } from './ReportIdentityMenu';
import { Dialog } from '../../../ui/Dialog';
import { mountHumanCheck, type HumanCheck } from './turnstile';
import { maxScreenshots, prepareScreenshot, ScreenshotError, type Screenshot } from './screenshots';
import {
  hasSymbol,
  lineAt,
  loadReportRender,
  type RenderLine,
  type ReportRender,
} from './tooltipRender';
import { reportCatalog, reportItemCatalog } from './catalogCache';
import { useReportBase } from './feedbackRoutes';
import styles from './ReportPage.module.scss';
import { plainError } from '../../../services/httpError';
import { InlineAlert } from '../../../ui/InlineAlert';
import { touchQuery, useMedia } from '../../../ui/useMedia';
import { counterpartOf, reportVersion } from './versions';
import { compareReportMarks, projectSharedMark } from './compareMarks';
import { feedbackCategoryLabel } from './feedbackFinderCatalog';
import { HighlightGuide, hasSeenHighlightGuide, markHighlightGuideSeen } from './HighlightGuide';
import { ReportCompare } from './ReportCompare';
import { loadSymbols, showSymbols } from '../../preview/loadSymbols';

// Bungie's original text loads after the form has painted, into its reserved space.
const loadExtras = () => import('./FormExtras');
const BungieOriginal = lazy(() => loadExtras().then((m) => ({ default: m.BungieOriginal })));

// Mount inside the skeleton boundary so optional requests wait for the real content to paint.
function AfterFormPaint({ onPaint }: { onPaint: () => void }) {
  useEffect(() => {
    let timer = 0;
    const frame = requestAnimationFrame(() => {
      timer = window.setTimeout(onPaint, 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [onPaint]);
  return null;
}

type SendClient = typeof import('./sendClient');
let sendClient: SendClient | undefined;
let sendClientLoad: Promise<SendClient> | undefined;
/** Send's schemas and calls, loaded once (a failed load is retried by the next call). */
function loadSendClient(): Promise<SendClient> {
  sendClientLoad ??= import('./sendClient').then(
    (client) => (sendClient = client),
    (error: unknown) => {
      sendClientLoad = undefined;
      throw error;
    },
  );
  return sendClientLoad;
}

type Load =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'unknown' }
  | { kind: 'ready'; render: ReportRender; catalog: ReportCatalog };
type Phase = 'refreshing' | 'idle' | 'checking' | 'check-failed' | 'sending' | 'uploading';
export interface ReceiptState {
  sent: true;
  name: string;
  lang: string;
  notes: number;
  /** An overall note was sent too. */
  overall?: boolean;
  viewed: number;
  owner: number;
  /** Base or Enhanced, for entries stored in both versions. */
  version?: string;
  uploads: string[];
}

const anonymousWeight =
  'Anonymous feedback carries less weight than feedback from signed-in community members.';
const burden =
  'The burden of proof is on you: add a screenshot or video link, where you tested, and the patch version.';
export const privacyLine =
  'Only Clarity editors can read your notes and see your screenshots. We store neither email nor IP address. If you sign in, editors also see your GitHub name.';
const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const sizeText = (size: number) => `${Math.ceil(size / 1024)} KiB`;
const hasPublishedLanguage = (render: ReportRender) =>
  !render.fallback && render.item.langs.includes(render.seenLang);
const noteRender = (note: DraftNote, primary: ReportRender, other?: ReportRender) => {
  if (!note.source) return primary;
  const { viewed_hash: hash, variant } = note.source;
  if (hash === primary.viewed && variant === primary.item.variant) return primary;
  if (hash === other?.viewed && variant === other.item.variant) return other;
};

const draftAnchors = (draft: ReportDraft, render: ReportRender, other?: ReportRender) =>
  Object.fromEntries(
    draft.notes.flatMap((note) => {
      if (!note.mark) return [];
      const source = noteRender(note, render, other);
      const anchor = source
        ? anchorFor(source.display, source.rev, source.lines, note.mark)
        : draft.anchors?.[note.id];
      return anchor ? [[note.id, anchor] as const] : [];
    }),
  );

const restoreRendition = (draft: ReportDraft, render: ReportRender) =>
  reanchorDraft(
    draft,
    render.display,
    render.rev,
    { viewed_hash: render.viewed, variant: render.item.variant },
    render.seenLang,
  );

/**
 * The form for one tooltip: mark text, write notes, add evidence, send (#/report/<hash>).
 * `onSettled` runs once the tooltip (or its error) has painted.
 */
export function ReportForm({ onSettled }: { onSettled?: () => void } = {}) {
  const base = useReportBase();
  const { hash = '' } = useParams();
  const viewed = Number(hash);
  const [params, setParams] = useSearchParams();
  const setLatestParams = useRef(setParams);
  setLatestParams.current = setParams;
  const navigate = useNavigate();
  const choice = params.get('lang') ?? browserLang();
  const requestedLang = (languages as readonly string[]).includes(choice) ? choice : 'en';
  const quote = params.get('q');
  const src = params.get('src');
  const user = useAuthStore((state) => state.user);
  const authLoading = useAuthStore((state) => state.loading);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [existing, setExisting] = useState<PublicAnchor[]>([]);
  const [draft, setDraft] = useState<ReportDraft>(
    () => readDraft(viewed) ?? emptyDraft(requestedLang),
  );
  const restored = useRef(readDraft(viewed) !== undefined);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<Phase>('idle');
  const [notice, setNotice] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [screenshots, setScreenshots] = useState<Screenshot[]>([]);
  const [preparing, setPreparing] = useState(false);
  const preparingRef = useRef(false);
  const [zoom, setZoom] = useState<string | null>(null);
  const screenshotUrls = useRef(new Set<string>());
  const [original, setOriginal] = useState<{ commit: string; render?: ReportRender }>();
  // True once the tooltip (or its error) has painted: the lazy extras mount only then.
  const [painted, setPainted] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const check = useRef<HumanCheck | null>(null);
  const checkBox = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [sourceOpen, setSourceOpen] = useState(
    () =>
      Boolean(draft.source) ||
      (typeof matchMedia === 'function' && matchMedia('(min-width: 701px)').matches),
  );
  const [guideOpen, setGuideOpen] = useState(
    () => !hasSeenHighlightGuide() && !draft.notes.some((note) => note.mark),
  );
  const guideReopened = useRef(false);
  const guideToggle = useRef<HTMLButtonElement>(null);
  const formId = useId();
  const guideId = `${formId}-guide`;
  const hasMark = draft.notes.some((note) => Boolean(note.mark));
  useEffect(() => {
    if (!hasMark || !guideOpen || guideReopened.current) return;
    markHighlightGuideSeen();
    setGuideOpen(false);
  }, [hasMark, guideOpen]);
  const closeGuide = useCallback((returnFocus = false) => {
    markHighlightGuideSeen();
    guideReopened.current = false;
    setGuideOpen(false);
    if (returnFocus)
      requestAnimationFrame(() => guideToggle.current?.focus({ preventScroll: true }));
  }, []);
  const loaded = load.kind === 'ready' ? load.render : undefined;
  const render =
    loaded?.seenLang === requestedLang && draft.lang === requestedLang ? loaded : undefined;
  const busy =
    phase === 'refreshing' || phase === 'checking' || phase === 'sending' || phase === 'uploading';
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const renderRef = useRef(render);
  renderRef.current = render;
  const languageRef = useRef(requestedLang);
  languageRef.current = requestedLang;
  const pendingLanguage = useRef<string | undefined>(undefined);
  pendingLanguage.current = draft.pending ? draft.lang : undefined;

  const [counterpartLoad, setCounterpartLoad] = useState<{
    for: ReportRender;
    render?: ReportRender;
  }>();
  const counterpart = counterpartLoad?.render;
  useEffect(() => {
    if (load.kind !== 'ready') return;
    const viewedOther = counterpartOf(load.catalog, viewed);
    if (viewedOther === undefined) return;
    let live = true;
    loadReportRender(viewedOther, load.render.seenLang, load.catalog).then(
      (other) => {
        if (!live) return;
        if (other && !other.fallback && other.lang === load.render.lang) {
          setDraft((current) => restoreRendition(current, other));
          setCounterpartLoad({ for: load.render, render: other });
        } else setCounterpartLoad({ for: load.render });
      },
      () => {
        if (live) setCounterpartLoad({ for: load.render });
      },
    );
    return () => {
      live = false;
    };
  }, [load, viewed]);

  const other =
    counterpart?.dataCommit === render?.dataCommit &&
    counterpart?.seenLang === render?.seenLang &&
    counterpart?.item.owner === render?.item.owner &&
    load.kind === 'ready' &&
    counterpart?.viewed === counterpartOf(load.catalog, viewed)
      ? counterpart
      : undefined;
  const pairBase = render && other ? (render.item.variant === 'base' ? render : other) : undefined;
  const pairEnhanced =
    render && other ? (render.item.variant === 'base' ? other : render) : undefined;
  const pairDiff = useMemo(
    () => (pairBase && pairEnhanced ? compareReportMarks(pairBase, pairEnhanced) : undefined),
    [pairBase, pairEnhanced],
  );
  const pairHasDiff = Boolean(pairDiff?.comparison.lines.some((line) => line.kind !== 'same'));
  // Capture outgoing positions before replacing the tooltip, including URL and history changes.
  useEffect(() => {
    if (!loaded || loaded.seenLang === requestedLang) return;
    setDraft((current) =>
      current.lang === loaded.seenLang
        ? { ...current, anchors: draftAnchors(current, loaded, counterpart) }
        : current,
    );
  }, [loaded, requestedLang, counterpart]);

  // Load the catalog, then the tooltip in the requested language. Until it arrives the old text is
  // not shown (nothing can be marked or sent against it).
  useEffect(() => {
    let live = true;
    setLoad((current) =>
      current.kind === 'ready' &&
      current.render.viewed === viewed &&
      current.render.seenLang === requestedLang
        ? current
        : { kind: 'loading' },
    );
    reportItemCatalog(viewed)
      .then(async (catalog) => ({
        catalog,
        next: await loadReportRender(viewed, requestedLang, catalog),
      }))
      .then(
        ({ catalog, next }) => {
          if (!live) return;
          // A preferred language with no text opens the ordinary English form. Keep the
          // original URL for an unanswered send, whose payload still includes that language.
          if (
            next &&
            !hasPublishedLanguage(next) &&
            next.seenLang !== 'en' &&
            next.item.langs.includes('en') &&
            pendingLanguage.current !== next.seenLang
          ) {
            setLatestParams.current(
              (current) => {
                const params = new URLSearchParams(current);
                params.set('lang', 'en');
                return params;
              },
              { replace: true },
            );
            return;
          }
          showSymbols();
          setLoad(next ? { kind: 'ready', render: next, catalog } : { kind: 'unknown' });
          if (next) rememberRecent(viewed);
        },
        (error: unknown) =>
          live &&
          setLoad({
            kind: 'failed',
            message: error instanceof Error ? error.message : String(error),
          }),
      );
    return () => {
      live = false;
    };
  }, [viewed, requestedLang, attempt]);

  useEffect(() => {
    if (load.kind !== 'ready' || load.render.lang === 'en') return;
    const commit = load.render.dataCommit;
    let active = true;
    loadReportRender(viewed, 'en', load.catalog).then(
      (english) => {
        if (active) setOriginal({ commit, render: english });
      },
      () => {
        if (active) setOriginal({ commit });
      },
    );
    return () => {
      active = false;
    };
  }, [viewed, load]);

  // Only entries with two versions need the counterpart slot.
  const pair = useMemo(
    () => load.kind === 'ready' && counterpartOf(load.catalog, viewed) !== undefined,
    [load, viewed],
  );
  // The form appears with its final Compare layout instead of moving the evidence fields
  // when the second rendition becomes available.
  const loadingTooltip =
    load.kind === 'loading' ||
    (load.kind === 'ready' && (!render || (pair && counterpartLoad?.for !== load.render)));
  const onPaint = useCallback(() => {
    setPainted(true);
    onSettled?.();
  }, [onSettled]);

  // On a phone or a slow line, the text comes first.
  useEffect(() => {
    if (painted && loaded && hasSymbol(loaded)) loadSymbols('after data');
  }, [painted, loaded]);

  // Open anchors from other players (optional: the form works without them).
  useEffect(() => {
    if (!render || !apiUrl) return;
    const controller = new AbortController();
    publicAnchors(render.item.owner, render.lang, controller.signal).then(
      (anchors) => {
        if (!controller.signal.aborted) setExisting(anchors);
      },
      () => {
        if (!controller.signal.aborted) setExisting([]);
      },
    );
    return () => controller.abort();
  }, [render]);

  // A restored draft re-anchors by quote once the text is here; a deep link's quote is pre-marked.
  const applied = useRef<string | null>(null);
  useEffect(() => {
    if (
      !loaded ||
      loaded.seenLang !== requestedLang ||
      applied.current === `${loaded.seenLang}:${loaded.rev}`
    )
      return;
    applied.current = `${loaded.seenLang}:${loaded.rev}`;
    const restoring = restored.current;
    restored.current = false;
    setDraft((current) => {
      if (restoring) {
        return current.lang === loaded.seenLang
          ? restoreRendition(reanchorDraft(current, loaded.display, loaded.rev), loaded)
          : restoreRendition(switchDraftLanguage(current, loaded), loaded);
      }
      if (current.lang !== loaded.seenLang)
        return restoreRendition(switchDraftLanguage(current, loaded), loaded);
      if (quote && isEmptyDraft(current)) {
        const at = loaded.display.indexOf(quote);
        if (at >= 0 && loaded.display.indexOf(quote, at + 1) < 0)
          return {
            ...current,
            notes: markRange([], { start: at, end: at + quote.length }, loaded.seenLang).notes,
          };
      }
      return current;
    });
  }, [loaded, quote, requestedLang]);

  // Keep the draft in this tab (with quote anchors) so sign-in and reloads never lose it.
  useLayoutEffect(() => {
    if (!render || applied.current !== `${render.seenLang}:${render.rev}`) return;
    writeDraft(
      viewed,
      isEmptyDraft(draft) ? undefined : { ...draft, anchors: draftAnchors(draft, render, other) },
    );
  }, [draft, render, other, viewed]);

  // The human check: anonymous and role-less accounts only, mounted once the page has painted.
  const needsCheck = Boolean(apiUrl) && !authLoading && !user?.role;
  // One mount at a time; a failed mount (script blocked, offline) is retried by the next Send.
  const mounting = useRef<Promise<HumanCheck> | null>(null);
  const checkGeneration = useRef(0);
  const ensureCheck = useCallback((): Promise<HumanCheck> => {
    if (check.current) return Promise.resolve(check.current);
    if (mounting.current) return mounting.current;
    const container = checkBox.current;
    if (!container) return Promise.reject(new Error('No human check container'));
    const generation = checkGeneration.current;
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    const attempt = mountHumanCheck(container, setInteractive, theme).then(
      (mounted) => {
        if (generation !== checkGeneration.current) {
          mounted.remove();
          throw new Error('The human check was replaced');
        }
        check.current = mounted;
        mounting.current = null;
        return mounted;
      },
      (error: unknown) => {
        if (generation === checkGeneration.current) mounting.current = null;
        throw error;
      },
    );
    mounting.current = attempt;
    return attempt;
  }, []);
  useEffect(() => {
    if (!needsCheck || !render) return;
    ensureCheck().catch(() => undefined);
    return () => {
      checkGeneration.current += 1;
      mounting.current = null;
      check.current?.remove();
      check.current = null;
    };
  }, [needsCheck, render, ensureCheck]);

  // Whether this form is still the one on screen (a late send result must not act for another).
  const alive = useRef(true);
  useEffect(() => {
    const urls = screenshotUrls.current;
    alive.current = true;
    return () => {
      alive.current = false;
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  const clearError = (key: string) =>
    setErrors((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });

  const updateNotes = useCallback(
    (change: (notes: DraftNote[]) => DraftNote[]) =>
      setDraft((current) => ({ ...current, notes: change(current.notes) })),
    [],
  );

  const added = (notes: DraftNote[], id: string | undefined) => {
    const n = notes.findIndex((note) => note.id === id) + 1;
    if (n) setAnnounce(`Note ${n} added`);
  };

  // The Re-mark note the next mark reconnects to ("Mark again"); the first one by default.
  const retarget = useRef<string | null>(null);
  const [targeted, setTargeted] = useState<string | null>(null);
  // Notes whose single-version side was explicitly picked by the visitor via the Version switch.
  const chosenVersion = useRef(new Map<string, 'base' | 'enhanced'>());
  const markAgain = (id: string) => {
    retarget.current = id;
    setTargeted(id);
    document.querySelector<HTMLElement>(`.${styles.annotatable} [data-line]`)?.focus();
  };

  // A mark on words identical in Base and Enhanced defaults to "Both" (no single-version source,
  // anchored on the primary rendition so the server and editor treat it as applying to both).
  const resolveMark = useCallback(
    (range: Mark, target?: ReportRender): { range: Mark; target?: ReportRender } => {
      if (!render || !target || !pairHasDiff || !pairBase || !pairEnhanced || !pairDiff)
        return { range, target };
      const side: 'base' | 'enhanced' = target.viewed === pairEnhanced.viewed ? 'enhanced' : 'base';
      const mapped = projectSharedMark(pairDiff.comparison, pairBase, pairEnhanced, side, range);
      if (!mapped) return { range, target };
      return {
        range: target.viewed === render.viewed ? range : mapped,
        target: undefined,
      };
    },
    [render, pairHasDiff, pairBase, pairEnhanced, pairDiff],
  );

  // Locate a note's mark on `rendition`, including shared notes whose explicit version is the other arm.
  const noteSpanOn = useCallback(
    (note: DraftNote, rendition: ReportRender): Mark | undefined => {
      if (!render || !note.mark) return undefined;
      if ((note.source?.viewed_hash ?? render.viewed) === rendition.viewed) return note.mark;
      if (!pairHasDiff || !pairBase || !pairEnhanced || !pairDiff) return undefined;
      const noteSide: 'base' | 'enhanced' =
        (note.source?.viewed_hash ?? render.viewed) === pairEnhanced.viewed ? 'enhanced' : 'base';
      const targetSide: 'base' | 'enhanced' =
        rendition.viewed === pairEnhanced.viewed ? 'enhanced' : 'base';
      if (noteSide === targetSide) return undefined;
      return projectSharedMark(pairDiff.comparison, pairBase, pairEnhanced, noteSide, note.mark);
    },
    [render, pairHasDiff, pairBase, pairEnhanced, pairDiff],
  );

  // Recompute `{ mark, source }` when an existing note's range moves (touch selection or Shift+arrows).
  // Restores an explicit Base/Enhanced pick on shared text; clears an implicit one when moving onto shared text.
  const updatedMarkFor = useCallback(
    (note: DraftNote, range: Mark, target?: ReportRender) => {
      const resolved = resolveMark(range, target);
      if (resolved.target) {
        return {
          mark: resolved.range,
          source: { viewed_hash: resolved.target.viewed, variant: resolved.target.item.variant },
        };
      }
      const chosen = chosenVersion.current.get(note.id);
      if (chosen && render && pairBase && pairEnhanced && pairDiff) {
        const chosenRender = chosen === 'base' ? pairBase : pairEnhanced;
        const source = { viewed_hash: chosenRender.viewed, variant: chosenRender.item.variant };
        if (chosenRender.viewed === render.viewed) {
          return { mark: resolved.range, source };
        }
        const primarySide: 'base' | 'enhanced' =
          render.viewed === pairEnhanced.viewed ? 'enhanced' : 'base';
        const mapped = projectSharedMark(
          pairDiff.comparison,
          pairBase,
          pairEnhanced,
          primarySide,
          resolved.range,
        );
        if (mapped) return { mark: mapped, source };
      }
      return { mark: resolved.range, source: undefined };
    },
    [resolveMark, render, pairBase, pairEnhanced, pairDiff],
  );

  const mark = useCallback(
    (rawRange: Mark, rawTarget?: ReportRender) => {
      if (!render || busyRef.current) return;
      const { range, target } = resolveMark(rawRange, rawTarget);
      const source = target && { viewed_hash: target.viewed, variant: target.item.variant };
      const viewed = target?.viewed ?? render.viewed;
      setDraft((current) => {
        if (
          current.notes.length >= maxNotes &&
          !current.notes.some((n) => !n.mark && n.remark) &&
          !current.notes.some(
            (n) =>
              (n.source?.viewed_hash ?? render.viewed) === viewed &&
              n.mark &&
              n.mark.start < range.end &&
              range.start < n.mark.end,
          )
        ) {
          setNotice('Up to 5 notes. Remove one to mark more.');
          return current;
        }
        const result = markRange(
          current.notes,
          range,
          render.seenLang,
          retarget.current ?? undefined,
          source,
          render.viewed,
        );
        if (result.added) added(result.notes, result.id);
        if (result.reconnected) {
          retarget.current = null;
          setTargeted(null);
          setAnnounce(`Note ${result.notes.findIndex((n) => n.id === result.id) + 1} marked again`);
        }
        return { ...current, notes: result.notes };
      });
    },
    [render, resolveMark],
  );

  const onTap = useCallback(
    (line: RenderLine, at: number, target?: ReportRender) => {
      if (!render || busyRef.current) return;
      const rendition = target ?? render;
      const owns = (note: DraftNote) =>
        (note.source?.viewed_hash ?? render.viewed) === rendition.viewed;
      const hit = draft.notes.find(
        (note) => owns(note) && note.mark && at >= note.mark.start && at < note.mark.end,
      );
      if (hit) {
        if (isWholeLine(rendition.display, line, hit.mark)) {
          const word = wordAt(rendition.display, line, at);
          if (word)
            updateNotes((notes) => notes.map((n) => (n.id === hit.id ? { ...n, mark: word } : n)));
        } else document.getElementById(`field-${hit.id}`)?.focus({ preventScroll: coarse() });
        return;
      }
      const whole = lineMark(rendition.display, line);
      if (whole) mark(whole, target);
    },
    [render, draft.notes, mark, updateNotes],
  );

  const onSelect = useCallback(
    (range: Mark, extend: boolean, target?: ReportRender) => {
      if (!render || busyRef.current) return;
      const rendition = target ?? render;
      const line = lineAt(rendition.lines, range.start);
      // Trim selection whitespace so a quote never starts or ends with a space.
      let { start, end } = range;
      while (start < end && /\s/.test(rendition.display[start])) start++;
      while (end > start && /\s/.test(rendition.display[end - 1])) end--;
      if (end <= start || !line) return;
      if (extend) {
        const hit = draft.notes.find((n) => {
          const span = noteSpanOn(n, rendition);
          return span !== undefined && span.start < end && start < span.end;
        });
        if (hit) {
          const next = updatedMarkFor(hit, { start, end }, target);
          updateNotes((notes) =>
            notes.map((n) =>
              n.id === hit.id ? { ...n, mark: next.mark, source: next.source } : n,
            ),
          );
          return;
        }
      }
      mark({ start, end }, target);
    },
    [render, draft.notes, mark, noteSpanOn, updatedMarkFor, updateNotes],
  );

  const onLineKey = useCallback(
    (line: RenderLine, key: LineKey, target?: ReportRender) => {
      if (!render || busyRef.current) return;
      const rendition = target ?? render;
      const whole = lineMark(rendition.display, line);
      if (!whole) return;
      const onLine = draft.notes
        .flatMap((n) => {
          const span = noteSpanOn(n, rendition);
          return span && span.start >= line.start && span.end <= line.end
            ? [{ note: n, span }]
            : [];
        })
        .at(-1);
      if (key === 'mark') {
        if (onLine && isWholeLine(rendition.display, line, onLine.span))
          setAnnounce('This line is already marked');
        else mark(whole, target);
        return;
      }
      const words = wordsOf(rendition.display, line);
      if (!words.length) return;
      if (!onLine) return mark(key === 'next' ? words[0] : words.at(-1)!, target);
      const index = words.findIndex(
        (w) => w.start === onLine.span.start && w.end === onLine.span.end,
      );
      const nextRange = isWholeLine(rendition.display, line, onLine.span)
        ? key === 'next'
          ? words[0]
          : words.at(-1)!
        : index < 0
          ? words[0]
          : words[Math.min(words.length - 1, Math.max(0, index + (key === 'next' ? 1 : -1)))];
      const next = updatedMarkFor(onLine.note, nextRange, target);
      updateNotes((notes) =>
        notes.map((n) =>
          n.id === onLine.note.id ? { ...n, mark: next.mark, source: next.source } : n,
        ),
      );
      setAnnounce(`Note marks "${rendition.display.slice(nextRange.start, nextRange.end)}"`);
    },
    [render, draft.notes, mark, noteSpanOn, updatedMarkFor, updateNotes],
  );

  const removeNote = (id: string) => {
    chosenVersion.current.delete(id);
    const n = draft.notes.findIndex((note) => note.id === id) + 1;
    updateNotes((notes) => notes.filter((note) => note.id !== id));
    setAnnounce(`Note ${n} removed`);
    setErrors((current) => {
      const { [`note-${id}`]: _removed, ...rest } = current;
      void _removed;
      return rest;
    });
  };

  const changeLang = (lang: string) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set('lang', lang);
        next.delete('q');
        return next;
      },
      { replace: true },
    );
  };

  const attach = async (list: FileList | null) => {
    if (!list || preparingRef.current || busyRef.current) return;
    preparingRef.current = true;
    setPreparing(true);
    const room = maxScreenshots - screenshots.length;
    const chosen = [...list].slice(0, room);
    const problems: string[] = [];
    if (list.length > room) problems.push(`Up to ${maxScreenshots} screenshots.`);
    const prepared: Screenshot[] = [];
    for (const file of chosen) {
      try {
        const shot = await prepareScreenshot(file);
        if (!alive.current) {
          URL.revokeObjectURL(shot.url);
          return;
        }
        screenshotUrls.current.add(shot.url);
        prepared.push(shot);
      } catch (error) {
        problems.push(
          error instanceof ScreenshotError ? error.message : `${file.name} could not be attached.`,
        );
      }
    }
    if (!alive.current) return;
    setScreenshots((current) => [...current, ...prepared]);
    setErrors((current) => ({ ...current, screenshots: problems.join(' ') }));
    preparingRef.current = false;
    setPreparing(false);
  };

  /** Field errors in screen order; the first one is focused. */
  const validate = (
    client: SendClient,
    payload: Omit<ReportSubmission, 'turnstile'>,
  ): Record<string, string> => {
    const found: Record<string, string> = {};
    if (!draft.notes.length && !draft.overall.trim())
      found.overall = 'Mark text with a note or write an overall note.';
    if (user)
      screenshots.forEach((shot, index) => {
        const checked = client.reportFileMetadataSchema.safeParse({
          name: shot.name,
          note: shot.note,
        });
        if (!checked.success)
          found[`shot-${shot.id}-${String(checked.error.issues[0].path[0])}`] =
            `Screenshot ${index + 1}: ${checked.error.issues[0].message}.`;
      });
    draft.notes.forEach((note, index) => {
      const n = index + 1;
      if (note.remark && !note.mark)
        found[`note-${note.id}`] = `Mark the text for note ${n} again, or remove the note.`;
      else if (note.mark && !note.text.trim())
        found[`note-${note.id}`] = `Add a note for mark ${n}, or remove the mark.`;
      else if (!note.mark && !note.text.trim() && !draft.overall.trim())
        found[`note-${note.id}`] = 'Describe what is missing, or write an overall note.';
    });
    draft.links.forEach((link, index) => {
      if (!link.trim()) return;
      const parsed = client.reportVideoSchema.safeParse(link.trim());
      if (!parsed.success)
        found[`link-${index}`] = /discord/i.test(link)
          ? 'Discord links expire after a day; use YouTube, Twitch clips, Streamable, or imgur.'
          : `Use a link from ${client.reportVideoHosts.join(', ')}.`;
    });
    if (draft.source.trim() && !/^https:\/\/\S+$/.test(draft.source.trim()))
      found.source = 'Use an https:// link.';
    if (Object.keys(found).length) return found;
    // The shared schema is the final word (lengths, control and bidi characters).
    const result = client.reportSubmissionSchema.safeParse(payload);
    if (!result.success)
      for (const issue of result.error.issues) {
        const [field, index] = issue.path;
        const key =
          field === 'notes' && typeof index === 'number' && draft.notes[index]
            ? `note-${draft.notes[index].id}`
            : field === 'links' && typeof index === 'number'
              ? `link-${index}`
              : field === 'source_url'
                ? 'source'
                : field === 'note'
                  ? 'overall'
                  : 'form';
        found[key] ??= issue.message;
      }
    return found;
  };

  const focusError = (found: Record<string, string>) => {
    const order = [
      ...draft.notes.map((note) => `note-${note.id}`),
      'overall',
      ...screenshots.flatMap((shot) => [`shot-${shot.id}-name`, `shot-${shot.id}-note`]),
      'screenshots',
      ...draft.links.map((_, index) => `link-${index}`),
      'source',
      'form',
    ];
    const first = order.find((key) => found[key]);
    if (first === 'source') setSourceOpen(true);
    requestAnimationFrame(() => {
      const target = first?.startsWith('note-')
        ? document.getElementById(`field-${first.slice(5)}`)
        : first
          ? document.getElementById(`${formId}-${first}`)
          : null;
      // The phone's send bar lies over the page: scroll-margin keeps the field and its error clear.
      target?.scrollIntoView?.({ block: 'nearest' });
      target?.focus({ preventScroll: true });
    });
  };

  // Refresh the live catalog before each new submission as well as first paint.
  // Keep idempotent retries on their original payload; the Worker checks them first.
  const refreshForSend = async (): Promise<boolean> => {
    if (!render) return false;
    const current = () =>
      alive.current && renderRef.current === render && languageRef.current === requestedLang;
    try {
      const latest = await reportCatalog(true);
      const next = await loadReportRender(viewed, requestedLang, latest);
      if (!current()) {
        if (alive.current) {
          setPhase('idle');
          busyRef.current = false;
        }
        return false;
      }
      if (!next) {
        setLoad({ kind: 'unknown' });
        setPhase('idle');
        busyRef.current = false;
        return false;
      }
      const otherHash = counterpartOf(latest, viewed);
      const nextOther =
        other && otherHash !== undefined
          ? await loadReportRender(otherHash, requestedLang, latest)
          : undefined;
      if (!current()) {
        if (alive.current) {
          setPhase('idle');
          busyRef.current = false;
        }
        return false;
      }
      const identityChanged =
        next.item.owner !== render.item.owner ||
        next.item.variant !== render.item.variant ||
        next.item.type !== render.item.type ||
        next.lang !== render.lang ||
        next.rev !== render.rev ||
        next.display !== render.display ||
        (other &&
          (other.viewed !== nextOther?.viewed ||
            other.rev !== nextOther.rev ||
            other.item.variant !== nextOther.item.variant));
      if (
        identityChanged ||
        next.dataCommit !== render.dataCommit ||
        JSON.stringify(next.item) !== JSON.stringify(render.item)
      ) {
        // Quotes belong to the old display, never to offsets in replacement text.
        setDraft((previous) =>
          identityChanged
            ? dropMarks(
                previous,
                render.display,
                next.seenLang,
                draftAnchors(previous, render, other),
              )
            : { ...previous, pending: undefined },
        );
        applied.current = `${next.seenLang}:${next.rev}`;
        setExisting([]);
        setLoad({ kind: 'ready', render: next, catalog: latest });
        setPhase('idle');
        busyRef.current = false;
        setNotice(
          identityChanged
            ? 'The tooltip changed. Re-mark notes, then send again.'
            : 'The tooltip data was refreshed. Review it and send again; your notes are kept.',
        );
        return false;
      }
      return true;
    } catch {
      if (current()) {
        setPhase('idle');
        busyRef.current = false;
        setNotice('Could not check the latest tooltip. Your notes are kept; try again.');
      } else if (alive.current) {
        setPhase('idle');
        busyRef.current = false;
      }
      return false;
    }
  };

  // Send's code arrives once there is something to send, before the reporter presses Send. One
  // attempt per form: if it fails (offline), Send loads it again rather than every keystroke.
  const prefetched = useRef(false);
  const hasDraft = !isEmptyDraft(draft);
  useEffect(() => {
    if (!render || !hasDraft || prefetched.current) return;
    prefetched.current = true;
    loadSendClient().catch(() => undefined);
  }, [render, hasDraft]);
  const waitingForClient = useRef(false);

  const send = async () => {
    if (!render || busyRef.current || preparingRef.current) return;
    const client = sendClient;
    if (!client) {
      // Sent before the prefetch finished (or it failed): load it, then send with the latest form.
      if (waitingForClient.current) return;
      waitingForClient.current = true;
      try {
        await loadSendClient();
      } catch {
        if (alive.current)
          setNotice('Feedback could not be sent. Check your connection and try again.');
        return;
      } finally {
        waitingForClient.current = false;
      }
      if (alive.current) await sendRef.current();
      return;
    }
    setNotice(null);

    const anchors = draftAnchors(draft, render, other);
    const body = {
      viewed_hash: viewed,
      owner_hash: render.item.owner,
      variant: render.item.variant,
      lang: render.lang,
      ...(render.fallback ? { seen_lang: render.seenLang } : {}),
      rev: render.rev,
      data_commit: render.dataCommit,
      category: draft.notes[0]?.category ?? defaultCategory(render.seenLang),
      note: draft.overall.trim(),
      notes: draft.notes.map((note) => ({
        category: note.category,
        text: note.text.trim(),
        anchor: anchors[note.id] ?? null,
        ...(note.source && anchors[note.id] && { source: note.source }),
      })),
      ...(draft.source.trim() ? { source_url: draft.source.trim() } : {}),
      ...(src ? { src: src.slice(0, 64) } : {}),
      links: draft.links.map((link) => link.trim()).filter(Boolean),
    } as const;
    // The catalog may advance while a legacy fallback request is unanswered. A stored
    // receipt is keyed by the old payload, so compare the unchanged draft at that commit.
    const pending = draft.pending;
    let retryBody = body;
    if (pending && !hasPublishedLanguage(render)) {
      try {
        const saved = JSON.parse(pending.payload);
        if (typeof saved?.data_commit === 'string')
          retryBody = { ...body, data_commit: saved.data_commit };
      } catch {
        // An unreadable draft cannot be retried.
      }
    }
    // Same payload as an unanswered attempt → same request id (a retry); otherwise a new report.
    // Older tabs may retain an unanswered request from before mapping fields existed.
    // Retry that exact payload so a stored row can return its original receipt/secret;
    // the Worker refuses missing mapping fields if the request was never stored.
    const legacyBody = { ...retryBody, owner_hash: undefined, variant: undefined };
    const legacyRetry = pending?.payload === JSON.stringify(legacyBody);
    const submissionBody = legacyRetry
      ? legacyBody
      : pending?.payload === JSON.stringify(retryBody)
        ? retryBody
        : body;
    const signature = JSON.stringify(submissionBody);
    const retry = pending?.payload === signature ? pending : undefined;
    if (!retry && draft.notes.some((note) => note.mark && !noteRender(note, render, other))) {
      setNotice('A marked version is unavailable. Remove its marks or reload and try again.');
      return;
    }
    if (!retry && !hasPublishedLanguage(render)) {
      setNotice('Choose a language with published text to send a report.');
      return;
    }
    const capability = retry ?? { ...newCapability(), payload: signature };
    const payload = {
      ...submissionBody,
      request_id: capability.requestId,
      withdraw_secret: capability.secret,
    };
    const found = validate(client, payload as Omit<ReportSubmission, 'turnstile'>);
    setErrors(found);
    if (Object.keys(found).length) return focusError(found);
    busyRef.current = true;
    if (!retry) {
      setPhase('refreshing');
      if (!(await refreshForSend())) return;
    }
    const kept = { ...draft, anchors: draftAnchors(draft, render, other), pending: capability };
    setDraft(kept);
    writeDraft(viewed, kept);
    let token: string | undefined;
    if (needsCheck) {
      setPhase('checking');
      let human: HumanCheck;
      try {
        human = await ensureCheck();
      } catch {
        setPhase('check-failed');
        setNotice('The human check could not load. Check your connection and send again.');
        return;
      }
      try {
        token = await human.token();
      } catch {
        setPhase('check-failed');
        return;
      }
    }
    setPhase('sending');
    try {
      const result = await client.submitReport({
        ...payload,
        ...(token ? { turnstile: token } : {}),
      });
      rememberSecret(result.id, capability.secret);
      const uploads: string[] = [];
      if (user && screenshots.length) {
        setPhase('uploading');
        for (const [index, shot] of screenshots.entries()) {
          try {
            const upload = () =>
              client.uploadScreenshot(result.id, capability.requestId, shot.blob, {
                key: shot.id,
                name: shot.name,
                note: shot.note,
              });
            await upload().catch((error: unknown) => {
              if (error instanceof ReportApiError && (error.status === 0 || error.status >= 500))
                return upload();
              throw error;
            });
          } catch (error) {
            uploads.push(
              `Screenshot ${index + 1}: ${error instanceof ReportApiError ? error.message : 'not uploaded'}.`,
            );
            if (error instanceof ReportApiError && [403, 409].includes(error.status)) break;
          }
        }
      }
      // The receipt can name the version even if the optional UI download has not completed.
      const catalog = load.kind === 'ready' ? load.catalog : undefined;
      const version = catalog && reportVersion(catalog, viewed, render.item.variant);
      // This form may be gone (the reporter left, maybe came back and kept writing): then only
      // the submitted draft itself is cleared; newer text stays, and the page stays where it is.
      if (!alive.current) {
        const stored = readDraft(viewed);
        if (stored?.pending?.requestId === capability.requestId)
          writeDraft(
            viewed,
            JSON.stringify(stored.notes) === JSON.stringify(kept.notes) &&
              stored.overall === kept.overall &&
              stored.source === kept.source &&
              JSON.stringify(stored.links) === JSON.stringify(kept.links)
              ? undefined
              : { ...stored, pending: undefined },
          );
        return;
      }
      writeDraft(viewed, undefined);
      const state: ReceiptState = {
        sent: true,
        name: render.item.name,
        lang: render.seenLang,
        notes: draft.notes.length,
        overall: Boolean(draft.overall.trim()),
        viewed,
        owner: render.item.owner,
        version,
        uploads,
      };
      navigate(`${base}/r/${result.id}`, { state });
    } catch (error) {
      const refused =
        error instanceof ReportApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 409;
      if (!alive.current) {
        const stored = readDraft(viewed);
        if (refused && stored?.pending?.requestId === capability.requestId)
          writeDraft(viewed, { ...stored, pending: undefined });
        return;
      }
      check.current?.reset();
      if (
        error instanceof ReportApiError &&
        error.status === 409 &&
        error.message === 'Tooltip data changed; reload before sending'
      ) {
        setDraft((previous) => ({ ...previous, pending: undefined }));
        setPhase('refreshing');
        if (await refreshForSend()) {
          setPhase('idle');
          busyRef.current = false;
          setNotice('The item list is updating. Your notes are saved. Try again shortly.');
        }
        return;
      }
      setPhase(
        error instanceof ReportApiError && error.message.startsWith('Human check')
          ? 'check-failed'
          : 'idle',
      );
      setNotice(sendFailure(error));
      // A refused report is final for this payload: the next send is a new attempt.
      if (refused) setDraft((current) => ({ ...current, pending: undefined }));
    }
  };
  const sendRef = useRef(send);
  sendRef.current = send;

  const isTouch = useMedia(touchQuery);

  const renderContent = () => {
    if (loadingTooltip) return null;
    if (load.kind === 'failed')
      return (
        <div className={styles.page}>
          <InlineAlert onRetry={() => setAttempt((value) => value + 1)}>
            The tooltip could not load: {plainError(load.message)}
          </InlineAlert>
        </div>
      );
    if (load.kind === 'unknown')
      return (
        <div className={styles.page}>
          <InlineAlert>
            Item {hash} has no Clarity tooltip. <Link to={base}>Choose a different item</Link>.
          </InlineAlert>
        </div>
      );
    if (!render) return null;
    const r = render;
    const refreshed =
      notice?.startsWith('The tooltip changed.') ||
      notice?.startsWith('The tooltip data was refreshed.');
    const sendNotice = refreshed ? errors.form : (notice ?? errors.form);
    const category = feedbackCategoryLabel(
      r.item.category,
      categorySpecs[r.item.category]?.label ?? r.item.type,
    );
    const status =
      phase === 'refreshing'
        ? 'Checking the latest tooltip…'
        : phase === 'checking'
          ? 'Checking…'
          : phase === 'check-failed'
            ? 'Check failed, retry'
            : phase === 'sending'
              ? 'Sending…'
              : phase === 'uploading'
                ? 'Uploading screenshots…'
                : needsCheck
                  ? 'Human check runs when you send'
                  : '';

    return (
      <form
        className={`${styles.page} ${styles.form}`}
        aria-label={`Feedback on ${r.item.name}`}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {/* Frozen while the check, the send, and the uploads run: what is sent is what is shown. */}
        <fieldset className={styles.frozen} disabled={busy}>
          <section className={styles.left} aria-label="Tooltip">
            <div className={styles.hintRow}>
              <p className={styles.hint}>
                <strong>Mark what is wrong.</strong>{' '}
                {existing.length > 0 ? 'Dashed text already has open feedback.' : 'Up to 5 notes.'}
              </p>
              <button
                ref={guideToggle}
                type="button"
                className={styles.guideToggle}
                aria-expanded={guideOpen}
                aria-controls={guideId}
                onClick={() => {
                  if (guideOpen) closeGuide(false);
                  else {
                    guideReopened.current = true;
                    setGuideOpen(true);
                  }
                }}
              >
                {guideOpen ? 'Hide guide' : 'How to mark?'}
              </button>
            </div>
            {guideOpen && (
              <HighlightGuide id={guideId} touch={isTouch} onClose={() => closeGuide(true)} />
            )}
            {refreshed && <InlineAlert>{notice}</InlineAlert>}
            {!hasPublishedLanguage(r) && (
              <p className={styles.fallback}>
                No {languageLabel(r.seenLang)} text is available.{' '}
                {draft.pending
                  ? 'Retry your earlier submission or choose a language with published text.'
                  : 'Choose a language with published text to send a report.'}
              </p>
            )}
            <div className={styles.card}>
              <div className={styles.cardHead}>
                <ItemIdentity item={r.item} category={category} hash={viewed} />
                <span className={styles.itemControls}>
                  <label className={styles.langField}>
                    <span className={styles.visuallyHidden}>Language</span>
                    <select
                      className={styles.select}
                      value={hasPublishedLanguage(r) ? r.seenLang : ''}
                      onChange={(event) => changeLang(event.target.value)}
                    >
                      {!hasPublishedLanguage(r) && (
                        <option value="" hidden>
                          Choose a language
                        </option>
                      )}
                      {languages
                        .filter(
                          (lang) =>
                            r.item.langs.includes(lang) && (!r.fallback || lang !== r.seenLang),
                        )
                        .map((lang) => (
                          <option key={lang} value={lang}>
                            {languageLabel(lang)}
                          </option>
                        ))}
                    </select>
                  </label>
                </span>
              </div>
              {pair ? (
                <ReportCompare
                  base={r.item.variant === 'base' ? r : other}
                  enhanced={r.item.variant === 'base' ? other : r}
                  primary={r.viewed}
                  reserved
                  catalog={load.kind === 'ready' ? load.catalog : undefined}
                  counterpartStatus={counterpartLoad?.for === r ? 'unavailable' : 'loading'}
                  notes={draft.notes}
                  existing={existing}
                  onTap={(source, line, at) => onTap(line, at, source)}
                  onSelect={(source, range, extend) => onSelect(range, extend, source)}
                  onLineKey={(source, line, key) => onLineKey(line, key, source)}
                />
              ) : (
                <AnnotatedTooltip
                  render={r}
                  notes={draft.notes.filter((note) => noteRender(note, r) === r)}
                  existing={existing.filter((anchor) => anchor.variant === r.item.variant)}
                  onTap={onTap}
                  onSelect={onSelect}
                  onLineKey={onLineKey}
                />
              )}
            </div>
            {r.lang !== 'en' && (
              <section className={styles.original} aria-label="Original English">
                <h2 className={styles.heading}>Original English</h2>
                {original?.commit === r.dataCommit ? (
                  original.render ? (
                    <AnnotatedTooltip render={original.render} />
                  ) : (
                    <p className={styles.muted}>Original English is unavailable.</p>
                  )
                ) : (
                  <p className={styles.muted} role="status">
                    Loading original English…
                  </p>
                )}
              </section>
            )}
            {load.kind === 'ready' && (
              <div className={styles.bungieSlot}>
                {painted && (
                  <LoadBoundary what="Bungie’s text">
                    <Suspense fallback={null}>
                      <BungieOriginal viewed={viewed} catalog={load.catalog} lang={r.seenLang} />
                    </Suspense>
                  </LoadBoundary>
                )}
              </div>
            )}
            <p className={`${styles.muted} ${styles.privacyWide}`}>{privacyLine}</p>
          </section>

          <section className={styles.right} aria-label="Notes">
            <h2 className={styles.heading}>Notes</h2>
            {!draft.notes.length && (
              <p className={styles.muted}>
                Words you mark get a note here. You can also write one about the whole tooltip.
              </p>
            )}
            <ol className={styles.notes}>
              {draft.notes.map((note, index) => {
                const sourceRender = noteRender(note, r, other);
                const quote = note.mark
                  ? (sourceRender?.display.slice(note.mark.start, note.mark.end) ??
                    draft.anchors?.[note.id]?.exact)
                  : undefined;
                let versionInfo:
                  | {
                      choice: 'both' | 'base' | 'enhanced';
                      shared: boolean;
                      onSwitch?: (choice: 'both' | 'base' | 'enhanced') => void;
                    }
                  | undefined;
                if (
                  pairHasDiff &&
                  pairBase &&
                  pairEnhanced &&
                  pairDiff &&
                  note.mark &&
                  sourceRender
                ) {
                  const side: 'base' | 'enhanced' =
                    sourceRender.viewed === pairEnhanced.viewed ? 'enhanced' : 'base';
                  const mapped = projectSharedMark(
                    pairDiff.comparison,
                    pairBase,
                    pairEnhanced,
                    side,
                    note.mark,
                  );
                  const shared = mapped !== undefined;
                  const choice: 'both' | 'base' | 'enhanced' =
                    shared && !note.source ? 'both' : side;
                  const markFor = (targetSide: 'base' | 'enhanced') =>
                    targetSide === side ? note.mark! : mapped!;
                  versionInfo = {
                    choice,
                    shared,
                    onSwitch: mapped
                      ? (next) => {
                          if (next === choice) return;
                          if (next === 'both') {
                            chosenVersion.current.delete(note.id);
                            const primarySide: 'base' | 'enhanced' =
                              r.viewed === pairEnhanced.viewed ? 'enhanced' : 'base';
                            updateNotes((notes) =>
                              notes.map((n) =>
                                n.id === note.id
                                  ? { ...n, mark: markFor(primarySide), source: undefined }
                                  : n,
                              ),
                            );
                            return;
                          }
                          chosenVersion.current.set(note.id, next);
                          const target = next === 'base' ? pairBase : pairEnhanced;
                          updateNotes((notes) =>
                            notes.map((n) =>
                              n.id === note.id
                                ? {
                                    ...n,
                                    mark: markFor(next),
                                    source: {
                                      viewed_hash: target.viewed,
                                      variant: target.item.variant,
                                    },
                                  }
                                : n,
                            ),
                          );
                        }
                      : undefined,
                  };
                }
                return (
                  <NoteRow
                    key={note.id}
                    n={index + 1}
                    note={note}
                    quote={quote}
                    version={versionInfo}
                    error={errors[`note-${note.id}`]}
                    onChange={(next) => {
                      clearError(`note-${note.id}`);
                      updateNotes((notes) =>
                        notes.map((n) => (n.id === note.id ? { ...n, ...next } : n)),
                      );
                    }}
                    onRemove={() => removeNote(note.id)}
                    targeted={targeted === note.id}
                    onMarkAgain={() => markAgain(note.id)}
                  />
                );
              })}
            </ol>

            <div className={styles.fieldRow}>
              <label htmlFor={`${formId}-overall`} className={styles.label}>
                Overall note
              </label>
              <textarea
                id={`${formId}-overall`}
                className={styles.textarea}
                rows={2}
                maxLength={maxOverallLength}
                value={draft.overall}
                aria-invalid={Boolean(errors.overall) || undefined}
                placeholder={
                  pairHasDiff
                    ? 'What should change (Base, Enhanced, or both), where you saw it'
                    : 'What should change, where you saw it'
                }
                onChange={(event) => {
                  clearError('overall');
                  setDraft((current) => ({ ...current, overall: event.target.value }));
                }}
              />
              {errors.overall && <p className={styles.error}>{errors.overall}</p>}
            </div>

            <h2 className={styles.heading}>Evidence</h2>
            {!user?.role && (
              <p className={styles.burden}>{user ? burden : `${anonymousWeight} ${burden}`}</p>
            )}
            <div className={styles.evidence}>
              {user ? (
                <div className={styles.shots}>
                  <button
                    type="button"
                    className={styles.button}
                    id={`${formId}-screenshots`}
                    onClick={() => files.current?.click()}
                    disabled={preparing || screenshots.length >= maxScreenshots}
                    title={screenshots.length >= maxScreenshots ? 'Up to 3 screenshots' : undefined}
                  >
                    Attach screenshots (up to 3)
                  </button>
                  <input
                    ref={files}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    multiple
                    hidden
                    onChange={(event) => {
                      void attach(event.target.files);
                      event.target.value = '';
                    }}
                  />
                  {preparing && (
                    <p className={styles.muted} role="status">
                      Compressing screenshots…
                    </p>
                  )}
                  {screenshots.length > 0 && (
                    <p className={styles.muted}>
                      {sizeText(screenshots.reduce((sum, shot) => sum + shot.blob.size, 0))} total
                      after compression
                    </p>
                  )}
                  {screenshots.map((shot, index) => {
                    const label = `Screenshot ${index + 1}`;
                    const update = (field: 'name' | 'note', value: string) => {
                      clearError(`shot-${shot.id}-${field}`);
                      setScreenshots((current) =>
                        current.map((s) => (s.id === shot.id ? { ...s, [field]: value } : s)),
                      );
                    };
                    const nameId = `shot-${shot.id}-name`;
                    const noteId = `shot-${shot.id}-note`;
                    return (
                      <div key={shot.id} className={styles.shot} role="group" aria-label={label}>
                        <div className={styles.shotActions}>
                          <button
                            type="button"
                            className={styles.thumb}
                            onClick={() => setZoom(shot.id)}
                            aria-label={`Preview ${label.toLowerCase()}`}
                          >
                            <img src={shot.url} alt="" />
                          </button>
                          <span className={styles.muted}>{sizeText(shot.blob.size)}</span>
                          <button
                            type="button"
                            className={styles.textButton}
                            aria-label={`Remove ${label.toLowerCase()}`}
                            onClick={() => {
                              URL.revokeObjectURL(shot.url);
                              screenshotUrls.current.delete(shot.url);
                              setScreenshots((current) => current.filter((s) => s.id !== shot.id));
                            }}
                          >
                            Remove
                          </button>
                        </div>
                        <label className={styles.label} htmlFor={`${formId}-${nameId}`}>
                          Name
                        </label>
                        <input
                          id={`${formId}-${nameId}`}
                          className={styles.input}
                          value={shot.name}
                          maxLength={maxReportFileName}
                          aria-invalid={Boolean(errors[nameId]) || undefined}
                          onChange={(event) => update('name', event.target.value)}
                        />
                        {errors[nameId] && <p className={styles.error}>{errors[nameId]}</p>}
                        <label className={styles.label} htmlFor={`${formId}-${noteId}`}>
                          Note
                        </label>
                        <textarea
                          id={`${formId}-${noteId}`}
                          className={styles.textarea}
                          value={shot.note}
                          rows={2}
                          maxLength={maxReportFileNote}
                          aria-invalid={Boolean(errors[noteId]) || undefined}
                          onChange={(event) => update('note', event.target.value)}
                        />
                        {errors[noteId] && <p className={styles.error}>{errors[noteId]}</p>}
                        {zoom === shot.id && (
                          <Dialog title={shot.name || label} onClose={() => setZoom(null)}>
                            <img
                              className={styles.shotFull}
                              src={shot.url}
                              alt={shot.name || label}
                            />
                            {shot.note && <p className={styles.shotNote}>{shot.note}</p>}
                          </Dialog>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className={styles.attachGate}>
                  <div className={styles.attachGateText}>
                    <p className={styles.attachGateTitle}>
                      <svg viewBox="0 0 16 16" aria-hidden="true">
                        <rect
                          x="1.5"
                          y="3"
                          width="13"
                          height="10"
                          rx="1.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.3"
                        />
                        <circle cx="5.25" cy="6.25" r="1.1" fill="currentColor" />
                        <path
                          d="M2.5 11.5 6 8l2.5 2.5 2-2 3 3"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                      Screenshots need a sign-in
                    </p>
                    <p className={styles.muted}>
                      Sign in to attach up to 3 screenshots. Your notes are kept, and video links
                      work for everyone.
                    </p>
                  </div>
                  {apiUrl && <ReportIdentityButton inForm={styles.attachSignIn} />}
                </div>
              )}
              {errors.screenshots && (
                <p className={styles.error} role="alert">
                  {errors.screenshots}
                </p>
              )}
              {draft.links.map((link, index) => (
                <div key={index} className={styles.fieldRow}>
                  <label htmlFor={`${formId}-link-${index}`} className={styles.label}>
                    Video link{' '}
                    <span className={styles.labelNote}>(YouTube, Twitch, Streamable, imgur)</span>
                  </label>
                  <input
                    id={`${formId}-link-${index}`}
                    className={styles.input}
                    type="url"
                    inputMode="url"
                    value={link}
                    aria-invalid={Boolean(errors[`link-${index}`]) || undefined}
                    placeholder="https://"
                    onChange={(event) => {
                      clearError(`link-${index}`);
                      setDraft((current) => ({
                        ...current,
                        links: current.links.map((l, i) => (i === index ? event.target.value : l)),
                      }));
                    }}
                  />
                  {errors[`link-${index}`] && (
                    <p className={styles.error} role="alert">
                      {errors[`link-${index}`]}
                    </p>
                  )}
                </div>
              ))}
              <p className={styles.muted}>Use links that will still work in a few months.</p>
              {draft.links.length < 2 && draft.links[0]?.trim() && (
                <button
                  type="button"
                  className={`${styles.textButton} ${styles.flush}`}
                  onClick={() =>
                    setDraft((current) => ({ ...current, links: [...current.links, ''] }))
                  }
                >
                  + Another video link
                </button>
              )}
            </div>

            <details
              className={styles.optional}
              open={sourceOpen}
              onToggle={(event) => setSourceOpen(event.currentTarget.open)}
            >
              <summary>Source link</summary>
              <label htmlFor={`${formId}-source`} className={styles.visuallyHidden}>
                Source link
              </label>
              <input
                id={`${formId}-source`}
                className={styles.input}
                type="url"
                inputMode="url"
                value={draft.source}
                aria-invalid={Boolean(errors.source) || undefined}
                placeholder="https://"
                onChange={(event) => {
                  clearError('source');
                  setDraft((current) => ({ ...current, source: event.target.value }));
                }}
              />
              {errors.source && <p className={styles.error}>{errors.source}</p>}
            </details>

            <div className={styles.identity}>
              {authLoading ? (
                'Checking sign-in…'
              ) : user ? (
                <>
                  Sending as <strong>{user.login}</strong>.
                </>
              ) : (
                <>
                  <p>
                    Sending as <strong>Anonymous</strong>. Sign in to use your name. Your notes are
                    kept.
                  </p>
                  {apiUrl && <ReportIdentityButton inForm={styles.formSignIn} />}
                </>
              )}
            </div>
            <p className={`${styles.muted} ${styles.privacyNarrow}`}>{privacyLine}</p>

            <div className={styles.footer} data-refreshed={refreshed || undefined}>
              <div className={styles.checkRow} data-visible={interactive || undefined}>
                <div ref={checkBox} />
              </div>
              {sendNotice && <InlineAlert>{plainError(sendNotice)}</InlineAlert>}
              <div className={styles.bar}>
                <span className={styles.barStatus} role="status">
                  {status}
                </span>
                <button
                  type="submit"
                  className={styles.primary}
                  disabled={preparing}
                  aria-disabled={busy || undefined}
                  title={busy ? status : undefined}
                >
                  {phase === 'check-failed' ? 'Retry send' : 'Send feedback'}
                </button>
              </div>
            </div>
          </section>
        </fieldset>
        <p className={styles.visuallyHidden} aria-live="polite">
          {announce}
        </p>
      </form>
    );
  };
  return (
    <SkeletonBoundary
      pending={loadingTooltip}
      error={load.kind === 'failed' || load.kind === 'unknown'}
      identity={hash}
      label="Loading the tooltip…"
    >
      {renderContent()}
      {!painted && !loadingTooltip && <AfterFormPaint onPaint={onPaint} />}
    </SkeletonBoundary>
  );
}

function sendFailure(error: unknown): string {
  if (!(error instanceof ReportApiError)) return 'Feedback could not be sent. Try again.';
  const kept = 'Your notes are kept on this device.';
  if (error.status === 0) return `Feedback is unavailable right now. ${kept}`;
  if (error.status === 429) {
    const wait = error.retryAfter ? ` Try again in ${waitText(error.retryAfter)}.` : '';
    const what =
      error.limitKey === 'ipday' || error.limitKey === 'acc'
        ? 'You have reached today’s limit for sending feedback.'
        : error.limitKey === 'attempt10m'
          ? 'Too many human checks in a short time.'
          : 'Too many submissions in a short time.';
    return `${what}${wait} ${kept}`;
  }
  if (error.status === 503)
    return `${error.message}.${error.retryAfter ? ` Try again in ${waitText(error.retryAfter)}.` : ''} ${kept}`;
  if (error.message.startsWith('Human check')) return `${error.message}. ${kept}`;
  return `${error.message}. ${kept}`;
}

function NoteRow({
  n,
  note,
  quote,
  version,
  error,
  onChange,
  onRemove,
  targeted,
  onMarkAgain,
}: {
  n: number;
  note: DraftNote;
  quote?: string;
  version?: {
    choice: 'both' | 'base' | 'enhanced';
    shared: boolean;
    onSwitch?: (choice: 'both' | 'base' | 'enhanced') => void;
  };
  error?: string;
  onChange(next: Partial<DraftNote>): void;
  onRemove(): void;
  targeted: boolean;
  onMarkAgain(): void;
}) {
  const errorId = `note-${note.id}-error`;
  return (
    <li className={styles.note} id={`note-${note.id}`}>
      <span className={styles.noteBadge} aria-hidden="true">
        {n}
      </span>
      <div className={styles.noteBody}>
        <div className={styles.noteHeader}>
          {version && !version.shared && (
            <span className={styles.versionTag} data-version={version.choice}>
              {version.choice === 'base' ? 'Base' : 'Enhanced'}
            </span>
          )}
          <p className={styles.quote}>
            {quote !== undefined ? (
              <q>{quote}</q>
            ) : note.remark ? (
              <>
                <q>{note.remark}</q>{' '}
                <span className={styles.warnText}>Mark it again to reconnect this note</span>
              </>
            ) : (
              'Whole tooltip'
            )}
          </p>
        </div>
        {version?.shared && version.onSwitch && (
          <div className={styles.versionRow} role="group" aria-label={`Version for note ${n}`}>
            <span className={styles.versionRowLabel}>Version:</span>
            {(['both', 'base', 'enhanced'] as const).map((option) => (
              <button
                key={option}
                type="button"
                className={styles.versionChoice}
                data-version={option}
                aria-pressed={version.choice === option}
                onClick={() => version.onSwitch?.(option)}
              >
                {option === 'both' ? 'Both' : option === 'base' ? 'Base' : 'Enhanced'}
              </button>
            ))}
          </div>
        )}
        <label className={styles.visuallyHidden} htmlFor={`field-${note.id}`}>
          Note {n}
        </label>
        <textarea
          id={`field-${note.id}`}
          className={styles.textarea}
          rows={2}
          maxLength={maxNoteLength}
          value={note.text}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder="What did you see, where did you test it, which patch?"
          onChange={(event) => onChange({ text: event.target.value })}
        />
        {error && (
          <p id={errorId} className={styles.error}>
            {error}
          </p>
        )}
        <div className={styles.noteActions}>
          <label className={styles.visuallyHidden} htmlFor={`category-${note.id}`}>
            Category of note {n}
          </label>
          <select
            id={`category-${note.id}`}
            className={styles.select}
            value={note.category}
            onChange={(event) => onChange({ category: event.target.value as ReportCategory })}
          >
            {Object.entries(categoryLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          {!note.mark && note.remark && (
            <button
              type="button"
              className={styles.textButton}
              aria-pressed={targeted}
              onClick={onMarkAgain}
            >
              {targeted ? 'Mark it in the tooltip' : 'Mark again'}
            </button>
          )}
          <button type="button" className={styles.removeButton} onClick={onRemove}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path
                d="M2.5 4h11M6 4V2.5h4V4M4 4l.75 9.5h6.5L12 4M6.75 6.5v4.5M9.25 6.5v4.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            Remove note
          </button>
        </div>
      </div>
    </li>
  );
}
