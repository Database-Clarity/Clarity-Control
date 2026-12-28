import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { EditorView } from '@codemirror/view';
import { validateText, type Association, type CompendiumLink } from '@clarity/core';
import { Popover } from '../../ui/Popover';
import { When } from '../../ui/When';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, whenCopiesReady } from '../../stores/data';
import { setUnsavedWork } from '../../stores/leaveGuard';
import { useCompendiumStore } from '../compendium/store';
import { loadSandboxPerkText, useSandboxPerkText } from '../manifest/manifestText';
import { loadManifestStats, useManifestStats } from '../manifest/manifestStats';
import type { ScopedMarkupGlobals } from '../editor/markupScope';
import pageStyles from '../tooltip/TooltipPage.module.scss';
import { buildPack } from './contextPack';
import { entryInputs, stableInputs } from './gather';
import { AiIcon } from './aiIcons';
import { applyProposal, hunksOf, jumpToHunk, keepHunks, loadedText, undoHunks } from './hunks';
import {
  aiNoteLimit,
  decideFirstMessage,
  setDraftNote,
  startProposal,
  useAiHunks,
  useDraftNote,
  useModelNotes,
  useStoredDraft,
} from './hunkStore';
import { listAiKeys, listModels, type AiKey, type ModelOption } from './relay';
import { anthropicEffortOf, anthropicEfforts, effortLabels } from '../../services/ai/keys';
import {
  failureMessage,
  needsSettings,
  retryable,
  runDraft,
  type DraftFailure,
  type DraftProgress,
} from './run';
import { DraftStatus, DraftTiming, type DraftTimingInfo } from './DraftTiming';
import { postDraftTiming } from './timing';
import type { ModelNotes } from './result';
import { loadStyleGuide, type StyleGuide } from './styleGuide';
import { phoneQuery, useMedia } from '../../ui/useMedia';
import styles from './AiDraft.module.scss';

/** Who sees the AI actions: maintainers, and people a maintainer granted own-key AI (/me `ai`). */
export function hasAiAccess(
  user: { role: string | null; ai?: 'own-key' | null } | null | undefined,
): boolean {
  return !!user && (user.role === 'maintainer' || user.ai === 'own-key');
}

// The session's key list and the last choice, shared by every entry's popover.
let keysOnce: Promise<AiKey[]> | undefined;
const loadKeys = () => {
  keysOnce ??= listAiKeys();
  keysOnce.catch(() => (keysOnce = undefined));
  return keysOnce;
};
const modelLists = new Map<string, Promise<ModelOption[]>>();
const loadModels = (key: AiKey) => {
  let list = modelLists.get(key.id);
  if (!list) {
    list = listModels(key);
    modelLists.set(key.id, list);
    list.catch(() => modelLists.delete(key.id));
  }
  return list;
};
let lastChoice: { keyId: string; model: string } | null = null;

/**
 * Resolves once the Compendium and the saved copies of its cells are here, or failed to load: every
 * request says how the cell is now and how it was.
 */
async function cellsLoaded(): Promise<void> {
  const copies = whenCopiesReady().catch(() => undefined);
  if (useCompendiumStore.getState().loading)
    await new Promise<void>((resolve) => {
      const stop = useCompendiumStore.subscribe(({ loading }) => {
        if (loading) return;
        stop();
        resolve();
      });
    });
  await copies;
}

/** Tests: a fresh session (keys, model lists, and the last choice read again). */
export function resetAiDraftSession() {
  keysOnce = undefined;
  modelLists.clear();
  lastChoice = null;
}

export interface AiDraftProps {
  /** Without AI access only the changes of a loaded stored draft show. */
  canDraft?: boolean;
  hash: number;
  /** The enhanced copy whose manifest text and stats join the context, if any. */
  enhancedHash?: number;
  globals: ScopedMarkupGlobals;
  /** The draft's current associations and Compendium link. */
  associated: readonly Association[];
  compendiumLink: CompendiumLink | undefined;
  /** The Compendium link as last saved: its copy of the cell shows what changed since. */
  savedCompendiumLink: CompendiumLink | undefined;
  /** The editor holding this tooltip, when mounted. */
  editor(): EditorView | null;
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'running'; controller: AbortController; progress: DraftProgress; startedAt: number }
  | { kind: 'failed'; failure: DraftFailure }
  | { kind: 'message'; text: string; notes?: ModelNotes };

/**
 * "Draft with AI" (spec 9.1) or, while the editor holds AI changes, their count, which opens
 * Next change, the note, Keep all, and Reject all (9.4). The Draft popover picks the key and model,
 * takes an optional one-line instruction, and runs; the editor stays editable meanwhile and the
 * proposal is diffed against the text as it is when the reply arrives. Nothing is saved: the
 * changes are an ordinary unsaved draft.
 */
export function AiDraft(props: AiDraftProps) {
  const { hash } = props;
  // Stepping keeps the button. Once it holds anything of its entry (its form was opened, or changes
  // wait), the next entry gets a new one: nothing of a run, its notes, or its choices goes along.
  const [entry, setEntry] = useState({ hash, id: 0, used: false });
  if (entry.hash !== hash)
    setEntry({ hash, id: entry.used ? entry.id + 1 : entry.id, used: false });
  const onUse = useCallback(() => setEntry((now) => ({ ...now, used: true })), []);
  return <EntryDraft key={entry.id} {...props} onUse={onUse} />;
}

function EntryDraft({ onUse, ...props }: AiDraftProps & { onUse(): void }) {
  const { hash, editor, canDraft = true } = props;
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [timing, setTiming] = useState<DraftTimingInfo | null>(null);
  const count = useAiHunks((state) => state.counts[hash] ?? 0);
  const stored = useStoredDraft(hash);
  const notes = useModelNotes(hash);
  const { pathname } = useLocation();
  // A phone has a shorter button, and no Next change: each change is decided in its own row.
  const phone = useMedia(phoneQuery);

  useEffect(() => {
    if (open || count) onUse();
  }, [open, count, hash, onUse]);

  // Leaving the entry waits while changes are undecided (the route blocker shows why).
  useEffect(() => {
    if (!count) return;
    setUnsavedWork({
      what: count === 1 ? '1 undecided AI change' : `${count} undecided AI changes`,
      keeps: (to) => to === pathname,
      refusal: {
        title: 'Decide the AI changes first',
        body:
          count === 1
            ? 'Keep or reject the AI change before leaving (F8 goes to it).'
            : `Keep or reject each of the ${count} AI changes before leaving (F8 goes to the next).`,
      },
    });
    return () => setUnsavedWork(null);
  }, [count, pathname]);

  // Leaving the entry (or the page) cancels a run in flight.
  const running = phase.kind === 'running' ? phase.controller : null;
  useEffect(() => () => running?.abort(), [running]);

  const act = (run: (view: EditorView) => boolean) => {
    const view = editor();
    if (view) run(view);
  };

  const changes = count === 1 ? '1 change' : `${count} changes`;
  // The phone's button has room for two digits.
  const short = phone && count > 99;
  // While changes wait, the header holds one control, as the Draft button did: the text never
  // moves for it. A new run waits for the decisions anyway.
  if (count > 0)
    return (
      <Popover
        label="AI changes"
        className={pageStyles.ghost}
        trigger={
          // Without AI access this button stands where "Load draft…" was, and takes its room.
          <span className={styles.trigger} data-room={canDraft ? undefined : 'Load draft…'}>
            {short ? '99+' : changes}
          </span>
        }
        triggerLabel={short ? changes : undefined}
        triggerTitle="Keep or reject the AI changes"
        width={360}
      >
        {(close) => {
          const then = (run: (view: EditorView) => boolean) => () => {
            close(false);
            act(run);
          };
          return (
            <div className={styles.form}>
              <p className={styles.note}>{decideFirstMessage(count, !phone)}</p>
              <div className={styles.actions}>
                {!phone && (
                  <button
                    type="button"
                    className={styles.secondary}
                    aria-keyshortcuts="F8"
                    onClick={then((view) => jumpToHunk(view, 1))}
                  >
                    Next change
                  </button>
                )}
                <DraftNote hash={hash} editor={editor} />
                <button
                  type="button"
                  className={styles.icon}
                  aria-label="Keep all changes"
                  title="Keep all changes"
                  onClick={then(keepHunks)}
                >
                  <AiIcon name="keep" />
                </button>
                <button
                  type="button"
                  className={styles.icon}
                  aria-label="Reject all changes"
                  title="Reject all changes"
                  onClick={then(undoHunks)}
                >
                  <AiIcon name="undo" />
                </button>
              </div>
              {stored && (
                <section aria-label="Why the text changed">
                  <p className={styles.note}>Why the text changed</p>
                  <p className={styles.notes}>{stored.mismatchNote}</p>
                  <p className={styles.note}>
                    Draft written <When value={stored.createdAt} nowrap />
                  </p>
                </section>
              )}
              {notes && <NotesView notes={notes} />}
              <DraftTiming info={timing} />
            </div>
          );
        }}
      </Popover>
    );

  if (!canDraft) return null;
  return (
    <Popover
      label="Draft with AI"
      className={pageStyles.ghost}
      trigger={
        <span className={styles.trigger}>
          {phase.kind === 'running' ? 'Drafting…' : phone ? 'AI draft' : 'Draft with AI'}
        </span>
      }
      triggerLabel={phone && phase.kind !== 'running' ? 'Draft with AI' : undefined}
      triggerTitle={`${phone ? 'Draft with AI: draft' : 'Draft'} or rewrite this tooltip with your AI key; changes arrive as an unsaved draft to keep or reject`}
      width={360}
      open={open}
      onOpenChange={setOpen}
    >
      {(close) => (
        <DraftForm
          {...props}
          phase={phase}
          timing={timing}
          onTiming={setTiming}
          onPhase={setPhase}
          onDone={() => {
            close(false);
            editor()?.focus();
          }}
        />
      )}
    </Popover>
  );
}

function DraftForm({
  hash,
  enhancedHash,
  globals,
  associated,
  compendiumLink,
  savedCompendiumLink,
  editor,
  phase,
  timing,
  onTiming,
  onPhase,
  onDone,
}: AiDraftProps & {
  phase: Phase;
  timing: DraftTimingInfo | null;
  onTiming(timing: DraftTimingInfo | null): void;
  onPhase(phase: Phase): void;
  onDone(): void;
}) {
  const data = useDataStore((state) => state.data);
  const perks = useSandboxPerkText();
  const stats = useManifestStats();
  const [guide, setGuide] = useState<StyleGuide | null>(null);
  const [keys, setKeys] = useState<AiKey[] | null>(null);
  const [keyError, setKeyError] = useState<DraftFailure | null>(null);
  const [keyId, setKeyId] = useState(lastChoice?.keyId ?? '');
  const [models, setModels] = useState<ModelOption[] | null>(null);
  const [model, setModel] = useState(lastChoice?.model ?? '');
  const [effort, setEffort] = useState('');
  const [rewrite, setRewrite] = useState(false);
  const [instruction, setInstruction] = useState('');
  const input = useRef<HTMLInputElement>(null);

  // Opening the popover loads what the run needs; each piece once per session.
  useEffect(() => {
    let live = true;
    void loadSandboxPerkText();
    void loadManifestStats();
    if (!useCompendiumStore.getState().data) void useCompendiumStore.getState().load();
    // Without the style guide nothing AI is asked for, not even the key list (root Q1).
    void loadStyleGuide()
      .then((found) => {
        if (live) setGuide(found);
        return live && found.status === 'ready' ? loadKeys() : null;
      })
      .then(
        (found) => {
          if (!live || !found) return;
          setKeys(found);
          setKeyId((current) =>
            found.some((key) => key.id === current) ? current : (found[0]?.id ?? ''),
          );
        },
        (error: unknown) => {
          if (!live) return;
          setKeys([]);
          setKeyError(
            (error as { failure?: DraftFailure }).failure ?? {
              kind: 'failed',
              message: 'Could not load your AI keys.',
            },
          );
        },
      );
    return () => {
      live = false;
    };
  }, []);

  const key = keys?.find((candidate) => candidate.id === keyId);
  const option = models?.find((candidate) => candidate.id === model.trim());
  useEffect(() => {
    if (!key) return;
    let live = true;
    setModels(null);
    loadModels(key).then(
      (found) => {
        if (!live) return;
        setModels(found);
        setModel((current) =>
          found.some((option) => option.id === current) && lastChoice?.keyId === key.id
            ? current
            : found.find((option) => option.id === key.defaultModel)?.id ||
              key.defaultModel ||
              found[0]?.id ||
              '',
        );
      },
      () => {
        if (!live) return;
        // No list (a provider without one, or an error): the model name is typed.
        setModels([]);
        setModel((current) => (lastChoice?.keyId === key.id ? current : key.defaultModel));
      },
    );
    return () => {
      live = false;
    };
  }, [key]);

  // A run starts at the key's own level, or the model's own default when the list names one.
  useEffect(() => {
    if (!key) return;
    if (key.kind === 'anthropic') {
      setEffort(anthropicEffortOf(key.defaultEffort));
      return;
    }
    // OpenAI-style levels exist only when the model list reports them, never a guess.
    const efforts = option?.efforts ?? [];
    const saved = key.defaultEffort;
    setEffort(
      saved && efforts.includes(saved)
        ? saved
        : option?.defaultEffort && efforts.includes(option.defaultEffort)
          ? option.defaultEffort
          : '',
    );
  }, [key, option]);

  // A run reads these after its wait: a reload of the data meanwhile brings new ones.
  const sources = {
    hash,
    enhancedHash,
    data,
    associated,
    compendiumLink,
    savedCompendiumLink,
    perks,
    manifestStats: stats,
    instruction,
  };
  const latest = useRef(sources);
  latest.current = sources;

  const running = phase.kind === 'running';
  const hasText = /\S/.test(editor()?.state.doc.toString() ?? '');
  // A new run waits until the previous run's changes are decided, like Save.
  const undecided = useAiHunks((state) => state.counts[hash] ?? 0);
  const ready =
    guide?.status === 'ready' && !!key && !!model.trim() && !!data && !running && !undecided;
  // The levels this run offers: Anthropic's fixed set (or the model's), and what the list reports.
  const levels: readonly string[] =
    key?.kind === 'anthropic'
      ? option?.efforts?.length
        ? option.efforts
        : anthropicEfforts
      : key?.kind === 'openai'
        ? ['', ...(option?.efforts ?? [])]
        : [];
  const chosen = levels.includes(effort)
    ? effort
    : levels.includes('medium')
      ? 'medium'
      : (levels[0] ?? '');

  // Whatever goes wrong, a run never stays on "Drafting…".
  async function run() {
    try {
      await attempt();
    } catch {
      onPhase({ kind: 'message', text: 'Something went wrong while drafting. Run again.' });
    }
  }

  async function attempt() {
    if (!ready || !key || !data || guide?.status !== 'ready') return;
    const view = editor();
    if (!view || view.state.readOnly) {
      onPhase({ kind: 'message', text: 'The editor is not open for editing.' });
      return;
    }
    lastChoice = { keyId: key.id, model: model.trim() };
    const controller = new AbortController();
    const progress: DraftProgress = { repair: false, phase: 'waiting', words: 0 };
    const startedAt = performance.now();
    onTiming(null);
    onPhase({ kind: 'running', controller, progress, startedAt });
    if (compendiumLink)
      await Promise.race([
        cellsLoaded(),
        new Promise((resolve) => controller.signal.addEventListener('abort', resolve)),
      ]);
    if (controller.signal.aborted) return onPhase({ kind: 'idle' });
    // A stored draft can have come in during the wait.
    const early = hunksOf(view.state).hunks.length;
    if (early) return onPhase({ kind: 'message', text: decideFirstMessage(early) });
    const asked = loadedText(view.state);
    const pack = buildPack(
      stableInputs(guide.text, globals, data),
      entryInputs({
        ...latest.current,
        data: latest.current.data ?? data,
        english: view.state.doc.toString(),
        compendium: useCompendiumStore.getState().data,
      }),
      rewrite,
    );
    const result = await runDraft({
      key,
      model: { id: model.trim(), structured: option?.structured ?? false },
      effort: chosen,
      pack,
      validate: (text) =>
        validateText(text, 'en', globals, true, hash)
          .filter((issue) => issue.severity === 'error')
          .map((issue) => issue.message),
      signal: controller.signal,
      progress,
    });
    if (result.kind === 'cancelled') return onPhase({ kind: 'idle' });
    postDraftTiming({ key, model: model.trim(), effort: chosen, hash, result });
    onTiming({
      model: option?.label ?? model.trim(),
      effort: chosen ? (effortLabels[chosen] ?? chosen) : '',
      calls: result.timings,
      usage: result.usage,
    });
    if (result.kind === 'failed') return onPhase({ kind: 'failed', failure: result.failure });
    const { proposal } = result;
    // The text as it is now: edits made while the model worked are kept and diffed against.
    const live = editor();
    if (!live || live.state.readOnly)
      return onPhase({ kind: 'message', text: 'The editor closed before the reply arrived.' });
    if (live !== view || loadedText(live.state) !== asked)
      return onPhase({
        kind: 'message',
        text: 'The text was replaced while the model worked. Run again.',
      });
    const waiting = hunksOf(live.state).hunks.length;
    if (waiting) return onPhase({ kind: 'message', text: decideFirstMessage(waiting) });
    const { comment, doubts, associations } = proposal;
    const notesWith = (otherReasons: ModelNotes['otherReasons']): ModelNotes => ({
      comment,
      doubts,
      otherReasons,
      associations,
    });
    if (
      !applyProposal(
        live,
        proposal.english,
        (hunks, otherReasons) =>
          startProposal(hash, {
            model: model.trim(),
            guideSha: guide.sha,
            proposed: proposal.english,
            changes: hunks.map(({ id, old, next, reason }) => ({ id, old, new: next, reason })),
            notes: notesWith(otherReasons),
          }),
        [],
        proposal.reasons,
      )
    )
      return onPhase({
        kind: 'message',
        text: 'The model proposed no changes.',
        notes: notesWith(proposal.reasons),
      });
    onPhase({ kind: 'idle' });
    onDone();
  }

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void run();
  };

  if (guide?.status === 'missing')
    return (
      <p className={styles.note}>
        Style guide not set up yet. Draft with AI needs{' '}
        <code className={styles.path}>ai/style-guide.md</code> in the editor data.
      </p>
    );
  if (keys && !keys.length)
    return (
      <div className={styles.form}>
        <p className={styles.note} role="alert">
          {keyError ? failureMessage(keyError) : 'No AI key saved.'}
        </p>
        {(!keyError || needsSettings(keyError)) && (
          <Link to="/settings" className={styles.link}>
            Add a key in Settings
          </Link>
        )}
      </div>
    );
  return (
    <div className={styles.form}>
      {keys && keys.length > 1 && (
        <label className={styles.field}>
          <span>Key</span>
          <select
            value={keyId}
            disabled={running}
            onChange={(event) => setKeyId(event.target.value)}
          >
            {keys.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className={styles.field}>
        <span>Model</span>
        {models && models.length ? (
          <select
            value={model}
            disabled={running}
            onChange={(event) => setModel(event.target.value)}
          >
            {!models.some((option) => option.id === model) && model && (
              <option value={model}>{model}</option>
            )}
            {models.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        ) : (
          <input
            value={model}
            disabled={running || !models}
            placeholder={models ? 'Model name' : 'Loading models…'}
            spellCheck={false}
            onChange={(event) => setModel(event.target.value)}
            onKeyDown={onKey}
          />
        )}
      </label>
      {key && (key.kind === 'anthropic' || levels.length > 1) && (
        <label className={styles.field}>
          <span>Reasoning</span>
          <select
            value={chosen}
            disabled={running}
            onChange={(event) => setEffort(event.target.value)}
          >
            {levels.map((level) => (
              <option key={level} value={level}>
                {effortLabels[level] ?? level}
              </option>
            ))}
          </select>
        </label>
      )}
      {hasText && (
        <label className={styles.tick}>
          <input
            type="checkbox"
            checked={rewrite}
            disabled={running}
            onChange={(event) => setRewrite(event.target.checked)}
          />
          Rewrite the text
        </label>
      )}
      <label className={styles.field}>
        <span>Instruction</span>
        <input
          ref={input}
          value={instruction}
          disabled={running}
          placeholder="Optional, e.g. shorter"
          maxLength={200}
          onChange={(event) => setInstruction(event.target.value)}
          onKeyDown={onKey}
        />
      </label>
      <div className={styles.actions}>
        {running ? (
          <>
            <DraftStatus progress={phase.progress} startedAt={phase.startedAt} />
            <button
              type="button"
              className={styles.secondary}
              onClick={() => phase.controller.abort()}
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            className={styles.primary}
            disabled={!ready}
            onClick={() => void run()}
          >
            {phase.kind === 'failed' && retryable(phase.failure) ? 'Retry' : 'Run'}
          </button>
        )}
        {!guide && <span className={styles.status}>Loading the style guide…</span>}
        {guide?.status === 'failed' && (
          <span className={styles.status} role="alert">
            Could not load the style guide. Try again.
          </span>
        )}
      </div>
      {phase.kind === 'message' && (
        <p className={styles.note} role="status">
          {phase.text}
        </p>
      )}
      {phase.kind === 'message' && phase.notes && <NotesView notes={phase.notes} />}
      {phase.kind === 'failed' && <FailureView failure={phase.failure} />}
      <DraftTiming info={timing} />
    </div>
  );
}

/** The model's words about the whole draft; the reasons stand at their changes. */
function NotesView({ notes: { comment, doubts, otherReasons } }: { notes: ModelNotes }) {
  if (!comment && !doubts.length && !otherReasons.length) return null;
  const list = (title: string, lines: readonly string[]) =>
    lines.length > 0 && (
      <>
        <p className={styles.note}>{title}</p>
        <ul className={styles.lines}>
          {lines.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      </>
    );
  return (
    <section aria-label="Notes from the model" className={styles.modelNotes}>
      {comment && (
        <>
          <p className={styles.note}>Notes from the model</p>
          <p className={styles.notes}>{comment}</p>
        </>
      )}
      {list('Doubts about the source', doubts)}
      {list('Other reasons', [...new Set(otherReasons.map(({ why }) => why))])}
    </section>
  );
}

/** One note on the whole draft run (the owner's archive keeps it with the changes). */
function DraftNote({ hash, editor }: { hash: number; editor(): EditorView | null }) {
  const owner = useAuthStore((state) => state.user?.aiArchive === true);
  const note = useDraftNote(hash);
  if (!owner) return null;
  const noted = note.trim() !== '';
  const title = noted ? 'Edit the note on this draft' : 'Add a note on this draft';
  return (
    <Popover
      label="Note on this draft"
      className={styles.icon}
      trigger={
        <>
          <AiIcon name="note" />
          {noted && <span className={styles.dot} aria-hidden="true" />}
        </>
      }
      triggerLabel={title}
      triggerTitle={title}
      width={300}
      onClose={(restoredFocus) => {
        if (restoredFocus) editor()?.focus();
      }}
    >
      <label className={styles.draftNote}>
        <textarea
          autoFocus
          aria-label="Note on this draft"
          rows={2}
          maxLength={aiNoteLimit}
          value={note}
          placeholder="What went wrong with the whole draft?"
          onChange={(event) => setDraftNote(hash, event.target.value)}
        />
        <span className={styles.count}>
          {note.length} / {aiNoteLimit}
        </span>
      </label>
    </Popover>
  );
}

function FailureView({ failure }: { failure: DraftFailure }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={styles.failure} role="alert">
      <p>{failureMessage(failure)}</p>
      {failure.kind === 'invalid' && (
        <>
          <ul>
            {failure.issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
          <button
            type="button"
            className={styles.secondary}
            onClick={() =>
              void navigator.clipboard?.writeText(failure.text).then(() => setCopied(true))
            }
          >
            {copied ? 'Copied' : 'Copy text'}
          </button>
        </>
      )}
      {needsSettings(failure) && (
        <Link to="/settings" className={styles.link}>
          Open Settings
        </Link>
      )}
    </div>
  );
}
