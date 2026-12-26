import { LoadingSkeleton, useSkeletonVisible } from '../../ui/Skeleton';
// A project page (spec section 8): header row (name, file tabs, Save, build status, copy URL),
// config on the left and the preview on the right; one column with Config | Preview tabs on
// phones and at 768. The URL holds the file tab (`file`), the preview pick (`pick`), and the
// narrow view (`view`), so Back walks through them.
import {
  configLimits,
  configSchema,
  fileUrls,
  type ExportSaveConfirmation,
} from '@clarity/export/config';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { errorMessage } from '../../services/http';
import { useAuthStore } from '../../stores/auth';
import { useDataStore } from '../../stores/data';
import { PaneDivider } from '../../ui/PaneDivider';
import { usePaneDivider } from '../../ui/usePaneDivider';
import { useMedia } from '../../ui/useMedia';
import { ExportsError, loadProject, saveProject, type SaveOutcome } from './api';
import { FileBuildStatus } from './BuildStatus';
import { KeptUrlConfirm } from './KeptUrlConfirm';
import { ConfigPanel, RetainedSection } from './ConfigPanel';
import {
  addFile,
  everyCategory,
  fileKey,
  fromConfig,
  isDirty,
  rebase,
  shownLanguage,
  urlFor,
  type ProjectState,
} from './configModel';
import { PreviewPanel, type LastOutput } from './PreviewPanel';
import { fileUrl, isFailure } from './site';
import { usePreview, useSiteRefresh, useSiteStore } from './useSite';
import styles from './Exports.module.scss';

/** Phones and 768 get one column with tabs (spec section 8). */
export const narrowQuery = '(max-width: 899px)';

const formatDocs = 'https://data.d2clarity.com/reference/';

/** Whether the person is in one of the config's text fields (a half-typed id must not be saved). */
const typingInConfig = () =>
  !!document.activeElement?.matches('#export-file-panel input:not([type="checkbox"])');

/**
 * Unsaved edits per account and project for this session, so leaving the page and coming back
 * keeps them; another account never sees them.
 */
const sessionEdits = new Map<string, ProjectState>();
const anyDirty = () => [...sessionEdits.values()].some(isDirty);

/** Saves on their way, per scope: a page that comes back while one is pending waits for it. */
const pendingSaves = new Map<string, Promise<SaveOutcome>>();

/**
 * Sends a save. Its reply always lands in the scope's cache (the page may have been left), so a
 * stored config never meets a draft that predates it; the page itself applies it if still open.
 */
function startSave(
  scope: string,
  id: string,
  state: ProjectState,
  confirmation?: ExportSaveConfirmation,
): Promise<SaveOutcome> {
  const pending = saveProject(id, state.revision, state.config, confirmation)
    .catch((error: unknown): SaveOutcome => ({ kind: 'refused', message: errorMessage(error) }))
    .then((outcome) => {
      pendingSaves.delete(scope);
      if (outcome.kind === 'saved')
        sessionEdits.set(
          scope,
          fromConfig(outcome.config, outcome.revision, sessionEdits.get(scope) ?? state),
        );
      return outcome;
    });
  pendingSaves.set(scope, pending);
  return pending;
}

type Loaded =
  { kind: 'loading' } | { kind: 'error'; message: string; status?: number } | { kind: 'ready' };

type SaveState =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | Extract<SaveOutcome, { kind: 'confirmation' }>
  | { kind: 'conflict'; message: string }
  /** Refused as too soon after the last save: the page saves by itself at `until`. */
  | { kind: 'cooldown'; until: number; confirmation?: ExportSaveConfirmation }
  | { kind: 'refused'; message: string; details?: unknown };

export function ProjectPage() {
  const { project: id = '' } = useParams();
  const userId = useAuthStore((auth) => auth.user?.id ?? null);
  // One page instance per account and project: a change of either starts afresh (and reloads),
  // and nothing still pending from the old one can reach the new one.
  const scope = `${userId ?? '-'}:${id}`;
  return <ProjectView key={scope} id={id} scope={scope} />;
}

function ProjectView({ id, scope }: { id: string; scope: string }) {
  const [params, setParams] = useSearchParams();
  const user = useAuthStore((auth) => auth.user);
  const maintainer = user?.role === 'maintainer';
  const narrow = useMedia(narrowQuery);
  useSiteRefresh();
  const manifest = useSiteStore((site) => site.manifest);
  const notices = useSiteStore((site) => site.notices);
  const siteError = useSiteStore((site) => site.error);
  const refreshSite = useSiteStore((site) => site.refresh);

  const [loaded, setLoaded] = useState<Loaded>(() =>
    sessionEdits.has(scope) ? { kind: 'ready' } : { kind: 'loading' },
  );
  const [state, setStateRaw] = useState<ProjectState | null>(() => sessionEdits.get(scope) ?? null);
  const setState = useCallback(
    (next: ProjectState | ((current: ProjectState) => ProjectState)) =>
      setStateRaw((current) => {
        if (!current) return current;
        const value = typeof next === 'function' ? next(current) : next;
        sessionEdits.set(scope, value);
        return value;
      }),
    [scope],
  );
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const saveButton = useRef<HTMLButtonElement>(null);
  // The preview's language and its last output live here: the header names the shown language's
  // URL, and the phone's Preview tab marks what changed while Config was open.
  const [language, setLanguage] = useState<string | null>(null);
  const lastOutput = useRef<LastOutput | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // Completions land only on this page instance, and only from the latest load.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const loads = useRef(0);

  const load = useCallback(
    async (keepEdits: boolean) => {
      const ticket = ++loads.current;
      // A save started since this read was sent makes it stale: the save's reply is newer.
      const latest = () => alive.current && ticket === loads.current && !pendingSaves.has(scope);
      try {
        const project = await loadProject(id);
        if (!latest()) return;
        setStateRaw((held) => {
          const next =
            keepEdits && held && isDirty(held)
              ? rebase(held, project.config, project.revision)
              : fromConfig(project.config, project.revision, held);
          sessionEdits.set(scope, next);
          return next;
        });
        setLoaded({ kind: 'ready' });
      } catch (error) {
        if (!latest()) return;
        const status = error instanceof ExportsError ? error.status : undefined;
        // Refused or gone: a cached draft must not stay editable.
        if (status === 403 || status === 404) {
          sessionEdits.delete(scope);
          setStateRaw(null);
        }
        setLoaded({ kind: 'error', message: errorMessage(error), status });
      }
    },
    [id, scope],
  );
  // A save's reply (from this page instance or an earlier one of the same scope).
  const finishSave = useCallback(
    async (pending: Promise<SaveOutcome>, confirmation?: ExportSaveConfirmation) => {
      // Reads still on their way predate this save: their replies must not replace its result.
      loads.current += 1;
      setSave({ kind: 'saving' });
      const outcome = await pending;
      if (!alive.current) return;
      if (outcome.kind === 'saved') {
        // startSave already wrote the stored config into this scope's cache.
        setStateRaw(sessionEdits.get(scope) ?? null);
        setSave({ kind: 'saved' });
        void refreshSite();
        return;
      }
      if (outcome.kind === 'conflict') {
        // Reload the stored config and keep the edits on top; the person saves again.
        await load(true);
        if (!alive.current) return;
        setSave({ kind: 'conflict', message: outcome.message });
        return;
      }
      if (outcome.kind === 'cooldown') {
        setSave({
          kind: 'cooldown',
          until: Date.now() + outcome.retryAfter * 1000,
          confirmation,
        });
        setNow(Date.now());
        return;
      }
      setSave(outcome);
    },
    [load, refreshSite, scope],
  );

  useEffect(() => {
    // Back on a project whose save is still on its way: its reply brings the stored config.
    const pending = pendingSaves.get(scope);
    if (pending) void finishSave(pending);
    // A kept session edit is rebased on the stored config, so a stale base is found at once.
    else void load(sessionEdits.has(scope));
  }, [scope, load, finishSave]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!anyDirty()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, []);

  const files = state?.config.files ?? [];
  const fileParam = params.get('file');
  // The URL names the file by id (none: the first file). When the named id is gone because the
  // shown file was just renamed (the URL update arrives in a later render), the tab stays: by
  // the file's identity (a saved file's uid), else by its place (an unsaved file's key is its id).
  const shown = useRef<{ key: string | null; index: number }>({ key: null, index: -1 });
  const file =
    fileParam === null
      ? files[0]
      : (files.find((candidate) => candidate.id === fileParam) ??
        files.find((candidate) => fileKey(candidate) === shown.current.key) ??
        (files[shown.current.index]?.uid ? undefined : files[shown.current.index]) ??
        files[0]);
  const key = file ? fileKey(file) : null;
  const index = file ? files.indexOf(file) : -1;
  useEffect(() => {
    shown.current = { key, index };
  }, [key, index]);
  const view = narrow && params.get('view') === 'preview' ? 'preview' : 'config';
  // Also without a file: the engine's category list fills the first one.
  const previewState = usePreview();
  const options =
    previewState.state.kind === 'ready'
      ? previewState.state.options
      : previewState.state.kind === 'error' || siteError
        ? null
        : undefined;

  const setParam = useCallback(
    (name: string, value: string | null, replace = false) =>
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (value === null) next.delete(name);
          else next.set(name, value);
          return next;
        },
        { replace },
      ),
    [setParams],
  );

  // A renamed file keeps its tab: the URL follows the id.
  useEffect(() => {
    if (file && fileParam !== null && fileParam !== file.id) setParam('file', file.id, true);
  }, [file, fileParam, setParam]);

  const pane = usePaneDivider({
    storeKey: 'exports:config',
    sizes: 'start',
    min: 360,
    max: 760,
    reserve: 360,
    defaultWidth: (width) => Math.round(Math.min(680, Math.max(520, width * 0.42))),
    persist: !narrow,
    // The columns mount once the project has loaded (and only on wide screens): measuring
    // resumes then, so the default width follows the real container instead of its minimum.
    paused: narrow || !state,
  });

  const dirty = state ? isDirty(state) : false;
  const validation = useMemo(
    () => (state && dirty ? configSchema.safeParse(state.config) : null),
    [state, dirty],
  );
  const invalid = validation && !validation.success ? validation.error.issues : null;
  const slots = files.length + (state?.config.retained?.length ?? 0);
  const canAdd = files.length < configLimits.files && slots < configLimits.urlSlots;
  const catalog = useDataStore((data) => data.data?.categories);
  const categoriesLoading = options === undefined;
  /** Adds a file with every category ticked and returns its id. */
  const add = () => {
    if (!state || options === undefined) return null;
    const next = addFile(state, 'structured', everyCategory(options, catalog));
    setState(next);
    return next.config.files.at(-1)!.id;
  };

  // The config is read-only while a save is on its way, so no edit can land between the request
  // and its reply (the reply's config replaces the page's).
  const saving = save.kind === 'saving' || save.kind === 'confirmation';
  const onSave = () => {
    if (
      !state ||
      !dirty ||
      invalid ||
      saving ||
      (save.kind === 'cooldown' && save.until > Date.now())
    )
      return;
    void finishSave(startSave(scope, id, state));
  };

  // The wait after a save that came too soon (429): the page counts down, then saves the newest
  // edits. A save makes the config read-only, so it waits for a text field still being typed in.
  useEffect(() => {
    if (save.kind !== 'cooldown') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [save]);
  useEffect(() => {
    if (save.kind !== 'cooldown' || now < save.until) return;
    if (!state || !dirty || invalid) setSave({ kind: 'idle' });
    else if (!typingInConfig())
      void finishSave(startSave(scope, id, state, save.confirmation), save.confirmation);
  }, [now, save, state, dirty, invalid, finishSave, scope, id]);

  const loadingSkeleton = useSkeletonVisible(!state, 'Loading project…', true);
  if (loaded.kind === 'error' && !state)
    return (
      <section className={styles.listPage}>
        <h1 className={styles.pageTitle}>{id}</h1>
        <p role="alert" className={styles.alert}>
          {loaded.status === 403
            ? 'This account cannot open this export project.'
            : loaded.status === 404
              ? 'There is no export project with this id.'
              : `Cannot load the project: ${loaded.message}`}{' '}
          {loaded.status !== 403 && loaded.status !== 404 && (
            <button type="button" className={styles.button} onClick={() => void load(false)}>
              Retry
            </button>
          )}
        </p>
        <Link to="/exports">All projects</Link>
      </section>
    );
  if (!state || loadingSkeleton)
    return <LoadingSkeleton label="Loading project…" shape="page" visible={loadingSkeleton} />;

  const waiting = save.kind === 'cooldown' && dirty && !invalid;
  const cooling = waiting ? Math.max(0, Math.ceil((save.until - now) / 1000)) : 0;
  const shownLang = file ? shownLanguage(file, language) : null;
  const perLanguage = !!file && 'data' in file && file.data.languageFiles === 'perLanguage';
  const path = file ? urlFor(id, file, shownLang) : null;
  // A file split per language: how many of its other URLs failed to build.
  const otherFailures = file
    ? fileUrls(id, file).filter(
        (url) =>
          url.path !== path &&
          notices.some((notice) => notice.path === url.path && isFailure(notice)),
      ).length
    : 0;
  const saveLabel = save.kind === 'saving' ? 'Saving…' : cooling ? `Save in ${cooling} s` : 'Save';

  const header = (
    <div className={styles.projectHeader}>
      <div className={styles.titleRow}>
        {maintainer && (
          <Link to="/exports" className={styles.crumb}>
            Exports
          </Link>
        )}
        <h1 className={styles.projectTitle} title={state.config.name}>
          {state.config.name}
        </h1>
        <span className={styles.meta}>{id}</span>
      </div>
      <div className={styles.fileTabs} role="tablist" aria-label="Files">
        {files.map((candidate) => (
          <button
            key={fileKey(candidate)}
            type="button"
            role="tab"
            id={`file-tab-${fileKey(candidate)}`}
            aria-selected={candidate === file}
            aria-controls="export-file-panel"
            className={styles.fileTab}
            onClick={() => candidate !== file && setParam('file', candidate.id)}
          >
            {candidate.id}
          </button>
        ))}
        <button
          type="button"
          className={styles.addFile}
          disabled={!canAdd || saving || categoriesLoading}
          title={
            canAdd
              ? categoriesLoading
                ? 'Loading categories…'
                : 'Add a file'
              : files.length >= configLimits.files
                ? `At most ${configLimits.files} files per project`
                : `At most ${configLimits.urlSlots} URLs per project, old URLs included`
          }
          onClick={() => {
            const added = add();
            if (added) setParam('file', added);
          }}
        >
          + File
        </button>
      </div>
      <div className={styles.headerActions}>
        <a href={formatDocs} target="_blank" rel="noreferrer" className={styles.docsLink}>
          Format documentation ↗
        </a>
        {path && file && (
          <FileBuildStatus
            manifest={manifest}
            notices={notices}
            path={path}
            formatVersion={file.formatVersion}
            language={perLanguage ? shownLang : null}
            otherFailures={otherFailures}
          />
        )}
        {path && <CopyUrl url={fileUrl(path)} />}
        <button
          ref={saveButton}
          type="button"
          className={styles.primary}
          onClick={() => void onSave()}
          aria-disabled={!dirty || !!invalid || save.kind === 'saving' || cooling > 0}
          aria-haspopup={save.kind === 'confirmation' ? 'dialog' : undefined}
          aria-expanded={save.kind === 'confirmation' ? true : undefined}
          title={invalid ? 'Fix the marked fields first' : undefined}
        >
          {saveLabel}
        </button>
        {save.kind === 'confirmation' && (
          <KeptUrlConfirm
            anchor={saveButton}
            details={save.details}
            onCancel={() => setSave({ kind: 'idle' })}
            onConfirm={() =>
              void finishSave(
                startSave(scope, id, state, { confirmDelete: save.details.deletions }),
                { confirmDelete: save.details.deletions },
              )
            }
          />
        )}
      </div>
    </div>
  );

  const banner =
    loaded.kind === 'error' ? (
      <p role="alert" className={styles.banner} data-tone="bad">
        Cannot reload the project: {loaded.message}{' '}
        <button type="button" className={styles.linkButton} onClick={() => void load(true)}>
          Retry
        </button>
      </p>
    ) : save.kind === 'conflict' ? (
      <p role="alert" className={styles.banner} data-tone="warn">
        Someone saved this project after you opened it. Your edits are still here.
        {state?.relocatedDrafts?.map(({ from, to }) => (
          <span key={from}>
            {' '}
            Draft {from} moved to {to} because the original URL is reserved.
          </span>
        ))}{' '}
        Check the changes and save again.
      </p>
    ) : waiting ? (
      <p role="status" className={styles.banner} data-tone="warn">
        {cooling
          ? `The last save was moments ago. Your changes save by themselves in ${cooling} s.`
          : 'Your changes save when you leave the text field.'}
      </p>
    ) : save.kind === 'refused' ? (
      <p role="alert" className={styles.banner} data-tone="bad">
        Not saved: {save.message}
      </p>
    ) : save.kind === 'saved' && !dirty ? (
      <p role="status" className={styles.banner} data-tone="ok">
        Saved. The data site rebuilds within minutes.
      </p>
    ) : invalid ? (
      <p role="alert" className={styles.banner} data-tone="bad">
        {invalid.length === 1 ? 'One field needs' : `${invalid.length} fields need`} fixing:{' '}
        {invalid[0]!.message}
      </p>
    ) : dirty ? (
      <p role="status" className={styles.banner}>
        Unsaved changes
      </p>
    ) : null;

  const config =
    file && key ? (
      <ConfigPanel
        options={options}
        state={state}
        file={file}
        fileKey={key}
        maintainer={maintainer}
        projectId={id}
        onChange={setState}
        onRemoved={() => setParam('file', null, true)}
        onRenamed={(renamed) => setParam('file', renamed, true)}
      />
    ) : (
      // Old URLs stay manageable with no file left (an expired one can free a slot).
      <div className={styles.config}>
        <EmptyProject canAdd={canAdd && !saving} loading={categoriesLoading} onAdd={add} />
        <RetainedSection state={state} maintainer={maintainer} projectId={id} update={setState} />
      </div>
    );
  const preview =
    file && key ? (
      <PreviewPanel
        preview={previewState}
        projectId={id}
        maintainer={maintainer}
        state={state}
        file={file}
        pick={params.get('pick')}
        onPick={(hash) => setParam('pick', hash)}
        language={language}
        onLanguage={setLanguage}
        lastOutput={lastOutput}
      />
    ) : null;

  return (
    <section className={styles.projectPage} aria-labelledby="export-project-title">
      <span id="export-project-title" className={styles.visuallyHidden}>
        Export project {state.config.name}
      </span>
      {header}
      {banner}
      {narrow ? (
        <>
          <div className={styles.viewTabs} role="tablist" aria-label="View">
            {(['config', 'preview'] as const).map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={view === name}
                className={styles.viewTab}
                onClick={() => setParam('view', name === 'config' ? null : name, true)}
              >
                {name === 'config' ? 'Config' : 'Preview'}
              </button>
            ))}
          </div>
          <div
            id="export-file-panel"
            role="tabpanel"
            aria-labelledby={file ? `file-tab-${key}` : undefined}
            className={styles.narrowBody}
            {...inertWhile(saving && view === 'config')}
          >
            {view === 'config' ? config : preview}
          </div>
        </>
      ) : (
        <div
          ref={pane.containerRef}
          className={styles.columns}
          style={{ '--config-w': `${pane.width}px` } as CSSProperties}
        >
          <div
            id="export-file-panel"
            role="tabpanel"
            aria-labelledby={file ? `file-tab-${key}` : undefined}
            className={styles.configColumn}
            {...inertWhile(saving)}
          >
            {config}
          </div>
          <PaneDivider
            {...pane.divider}
            className={styles.columnDivider}
            label="Resize config and preview"
            controls="export-file-panel"
          />
          <div className={styles.previewColumn}>{preview}</div>
        </div>
      )}
    </section>
  );
}

/** No input reaches the subtree (React 18 passes `inert` through as a plain attribute). */
const inertWhile = (on: boolean) =>
  (on ? { inert: '', 'aria-busy': true } : {}) as Record<string, unknown>;

function EmptyProject({
  canAdd,
  loading,
  onAdd,
}: {
  canAdd: boolean;
  loading: boolean;
  onAdd(): void;
}) {
  return (
    <div className={styles.emptyProject}>
      <p>This project has no files yet. Each file gets its own address for your app to download.</p>
      <button
        type="button"
        className={styles.button}
        onClick={onAdd}
        disabled={!canAdd || loading}
        title={loading ? 'Loading categories…' : undefined}
      >
        Add a file
      </button>
    </div>
  );
}

function CopyUrl({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={styles.button}
      title={url}
      onClick={() =>
        void navigator.clipboard?.writeText(url).then(
          () => setCopied(true),
          () => undefined,
        )
      }
    >
      {copied ? 'Copied' : 'Copy URL'}
    </button>
  );
}
