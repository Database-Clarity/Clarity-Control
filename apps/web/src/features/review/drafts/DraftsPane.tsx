/**
 * Review changes → Drafts: every draft agents wrote, to accept or reject in one sitting. The left
 * column lists them (DraftsList); the main column shows the open one (`?view=drafts&draft=<hash>`).
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  manifestSourceChanged,
  manifestSourced,
  sourceChanged,
} from '../../../services/editorDrafts';
import { openDraftSaveReview } from '../../../services/save/openReview';
import { useSaveState } from '../../../services/save/state';
import type { EditorData } from '../../../stores/data';
import { useDraftStore } from '../../../stores/drafts';
import { InlineAlert } from '../../../ui/InlineAlert';
import { workspaceShortcutsBlocked } from '../../../ui/interaction';
import { When } from '../../../ui/When';
import { useAdvanceSetting } from '../../compendium/advanceSetting';
import { useCompendiumStore } from '../../compendium/store';
import { DiffView, RawSwitch, diffGlobals } from '../../history/DiffView';
import { useRawDiff } from '../../history/diffPreference';
import { FieldChanges } from '../../history/TooltipDiff';
import {
  loadSandboxPerkText,
  manifestDescription,
  manifestText,
  useSandboxPerkText,
} from '../../manifest/manifestText';
import { itemFor } from '../../navigation/catalog';
import { rejectedAt } from '../../ai/draftNotes';
import { Evidence } from '../Evidence';
import { historyKey } from '../historyKeys';
import { More } from '../More';
import review from '../Review.module.scss';
import { DraftCounts, acceptedCount } from './DraftCounts';
import { DraftNote, NoteText, useMayNote } from './DraftNote';
import { DraftSource } from './DraftSource';
import { recordAccepted, sendLateNotes } from './decide';
import {
  fitsSaved,
  groupLabels,
  isDraftUpdate,
  originalName,
  textBefore,
  withDraft,
  type DraftRow,
  type DraftState,
} from './model';
import { useDraftReview } from './store';
import { useDraftsView } from './view';
import styles from './Drafts.module.scss';

export { DraftsList } from './DraftsList';

const count = new Intl.NumberFormat('en');

// Memoised: Review's page redraws often while it reads ahead for Saved.
/** The header line: what waits, what is accepted, Refresh, and Save for the accepted ones. */
export const DraftsHeader = memo(function DraftsHeader({ phone = false }: { phone?: boolean }) {
  const { data, rows, stateOf, open } = useDraftsView();
  const accepted = rows ? acceptedCount(rows, stateOf) : 0;
  const loading = useDraftReview((state) => state.loading);
  const load = useDraftReview((state) => state.load);
  const locked = useSaveState((state) => state.locked);
  // A phone's bar has no room to say it, and a rejected row is gone at once: a slip must show.
  const last = useDraftReview((state) => state.steps.at(-1));
  const [seen, setSeen] = useState(last);
  useEffect(() => {
    if (last === seen) return;
    const timer = window.setTimeout(() => setSeen(last), 6000);
    return () => window.clearTimeout(timer);
  }, [last, seen]);
  const refusal = useDraftReview((state) => state.refusal);
  useEffect(() => {
    if (!refusal) return;
    const timer = window.setTimeout(() => useDraftReview.setState({ refusal: undefined }), 8000);
    return () => window.clearTimeout(timer);
  }, [refusal]);
  const rejected =
    phone && !refusal && last !== seen && last?.kind === 'rejected' ? last.rows[0] : undefined;
  return (
    <>
      {rejected && data ? (
        <p className={`${review.counts} ${styles.told}`}>
          <span>Rejected {rejected.name}.</span>
          <button
            type="button"
            className={review.textButton}
            onClick={() => {
              const hash = useDraftReview.getState().undo(data);
              if (hash !== undefined) open(hash);
            }}
          >
            Undo
          </button>
        </p>
      ) : (
        <p className={`${review.counts} ${styles.beside}`}>
          {refusal && <span className={styles.refusal}>{refusal.text}</span>}
          <span className={styles.counted}>
            {rows && <DraftCounts total={rows.length} accepted={accepted} />}
          </span>
        </p>
      )}
      <span className={review.summaryEnd}>
        <button type="button" disabled={loading} onClick={() => void load(true)}>
          {loading && rows ? 'Refreshing…' : 'Refresh'}
        </button>
        <button
          type="button"
          className={review.primary}
          disabled={!accepted || locked}
          onClick={openDraftSaveReview}
        >
          {accepted ? `Save ${count.format(accepted)}` : 'Save'}
        </button>
      </span>
    </>
  );
});

export const DraftsMain = memo(function DraftsMain({ phone = false }: { phone?: boolean }) {
  const view = useDraftsView();
  const { data, rows, rejected, onRejected, matching, shown, current, stateOf, open } = view;
  const load = useDraftReview((state) => state.load);
  const error = useDraftReview((state) => state.error);
  const steps = useDraftReview((state) => state.steps);
  const undone = useDraftReview((state) => state.undone);
  const all = useDraftReview((state) => state.drafts);
  const message = useDraftReview((state) => state.message);
  const locked = useSaveState((state) => state.inFlight);
  useEffect(() => void load(), [load]);

  // A reload keeps the accepted texts, but not what the proposal archive gets once they are saved.
  useEffect(() => {
    if (rows) recordAccepted(rows.filter((row) => stateOf(row) === 'accepted').map((r) => r.draft));
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

  // A note is left to be sent by a reload before its record was made, and by a save of other text.
  const mayNote = useMayNote();
  const hydrated = useDraftStore((state) => state.hydrated);
  useEffect(() => {
    if (mayNote && hydrated && all && data) sendLateNotes(all.values(), data);
  }, [mayNote, hydrated, all, data]);

  // The URL names the open draft, so a reload comes back to it.
  const { asked: named } = view;
  const settle = current && String(current.hash) !== named ? current.hash : undefined;
  const asked = useRef<number>();
  useEffect(() => {
    if (asked.current !== undefined && String(asked.current) === named) asked.current = undefined;
    if (settle === undefined || asked.current !== undefined) return;
    // Not between two letters typed in Find: the address would lose the second one.
    const timer = window.setTimeout(() => open(settle), 200);
    return () => window.clearTimeout(timer);
  });
  /** Until the address follows, another press belongs to the row that was asked for. */
  const show = (hash: number) => {
    asked.current = String(hash) === named ? undefined : hash;
    open(hash);
  };

  const advanceMs = useAdvanceSetting((state) => state.ms);
  const [pause, setPause] = useState<{ next: DraftRow; token: number }>();
  const timer = useRef<number>();
  const stopPause = useCallback(() => {
    window.clearTimeout(timer.current);
    setPause(undefined);
  }, []);
  useEffect(() => stopPause, [stopPause]);
  // Another open draft or another filter ends a pause without moving again.
  useEffect(() => stopPause, [current?.hash, view.filter, stopPause]);

  const at = current ? shown.indexOf(current) : -1;
  const state = current && stateOf(current);
  /** A rejected draft can be taken back while the saved text is the one it was written for. */
  const fits = !!current && !!data && fitsSaved(current.draft, data);
  const [noting, setNoting] = useState(false);
  useEffect(() => setNoting(false), [current?.hash]);
  const note = (open: boolean) => {
    if (open) stopPause(); // Nothing moves on while it is written.
    setNoting(open);
  };
  /** The next one that is still to be decided; decided ones are passed over. */
  const nextWaiting = () => shown.slice(at + 1).find((row) => stateOf(row) === 'waiting');
  const busy = () => locked || !!pause || asked.current !== undefined;
  const move = (step: 1 | -1) => {
    const from =
      asked.current === undefined ? at : shown.findIndex(({ hash }) => hash === asked.current);
    const row = shown[from + step];
    if (row) show(row.hash);
  };
  const goOn = (next: DraftRow | undefined) => {
    if (!next) return;
    if (!advanceMs) return show(next.hash);
    setPause({ next, token: Date.now() });
    timer.current = window.setTimeout(() => {
      setPause(undefined);
      show(next.hash);
    }, advanceMs);
  };
  const replay = (step: 'undo' | 'redo') => {
    if (!data || locked) return;
    stopPause();
    const hash = useDraftReview.getState()[step](data);
    if (hash !== undefined) show(hash);
  };
  const run = {
    accept() {
      if (!current || !data || busy()) return;
      if (state === 'own') return run.edit();
      if (state === 'accepted') return useDraftReview.getState().takeBack(current, data);
      if (state === 'rejected') {
        if (!fits) return;
        const next = shown[at + 1] ?? shown[at - 1];
        useDraftReview.getState().restore(current);
        if (next) show(next.hash);
        return;
      }
      const next = nextWaiting();
      useDraftReview.getState().accept([current], data);
      goOn(next);
    },
    reject() {
      if (!current || busy() || state !== 'waiting') return false;
      const next = nextWaiting() ?? shown[at - 1];
      useDraftReview.getState().reject(current);
      // Its row is gone, so there is nothing to stay on.
      if (next) show(next.hash);
      return true;
    },
    skip() {
      if (!busy()) move(1);
    },
    undo: () => replay('undo'),
    redo: () => replay('redo'),
    edit() {
      if (current) void navigate(current.path);
    },
    now() {
      if (!pause) return;
      stopPause();
      show(pause.next.hash);
    },
  };
  const navigate = useNavigate();
  const [raw, setRaw] = useRawDiff();
  const actions = useRef({ run, move, raw, setRaw, pause, stopPause, mayNote, note });
  actions.current = { run, move, raw, setRaw, pause, stopPause, mayNote, note };
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || workspaceShortcutsBlocked(event)) return;
      const past = historyKey(event);
      if (past) {
        event.preventDefault();
        if (!event.repeat) actions.current.run[past]();
        return;
      }
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest('input:not([type="checkbox"]), textarea, select, [contenteditable="true"]')
      )
        return;
      const { run, move, raw, setRaw, pause, stopPause, mayNote, note } = actions.current;
      const focused = !!target?.closest('button, a, summary, input');
      const keys: Record<string, (() => void) | undefined> = {
        '/': () => document.querySelector<HTMLInputElement>('[data-review-find]')?.focus(),
        escape: pause && stopPause,
        // Held down, one press must not decide a row that was never looked at.
        x: event.repeat ? undefined : run.reject,
        s: run.skip,
        u: event.repeat ? undefined : run.undo,
        y: event.repeat ? undefined : run.redo,
        n: mayNote ? () => note(true) : undefined,
        e: run.edit,
        r: () => setRaw(!raw),
        arrowdown: pause ? run.now : () => move(1),
        arrowup: () => move(-1),
        // Enter belongs to a focused control, except while the bar announces the next draft.
        enter: pause ? run.now : focused || event.repeat ? undefined : run.accept,
      };
      const action = keys[event.key.toLowerCase()];
      if (!action) return;
      event.preventDefault();
      action();
    }
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);

  if (!rows || !data)
    return error ? (
      <InlineAlert onRetry={() => void load(true)}>{error}.</InlineAlert>
    ) : (
      <p className={review.note}>Loading drafts…</p>
    );
  // The list from before still works.
  const failed = error && <InlineAlert onRetry={() => void load(true)}>{error}.</InlineAlert>;
  const past = (
    <>
      <button
        type="button"
        title="Undo (U, Ctrl+Z)"
        disabled={!steps.length || locked}
        onClick={run.undo}
      >
        Undo <kbd>U</kbd>
      </button>
      <button
        type="button"
        title="Redo (Y, Ctrl+Y, Ctrl+Shift+Z)"
        disabled={!undone.length || locked}
        onClick={run.redo}
      >
        Redo <kbd>Y</kbd>
      </button>
    </>
  );
  const said = (
    <span className="sr-only" role="status">
      {message}
    </span>
  );
  if (!current)
    return (
      <>
        {failed}
        <section className={review.empty}>
          <p>
            {onRejected && !rejected.length ? (
              'No draft is rejected.'
            ) : !rows.length && !onRejected ? (
              <>
                <b>No draft is waiting.</b> New ones appear here when they are written.
              </>
            ) : matching.length ? (
              'Every group is collapsed. Open one in the list.'
            ) : (
              'No draft matches.'
            )}
          </p>
          {(onRejected || rows.length > 0) && !matching.length && (
            <button
              type="button"
              className={review.textButton}
              onClick={() => view.setFilter({ query: '', group: '', category: '' })}
            >
              Clear filters
            </button>
          )}
        </section>
        {steps.length + undone.length > 0 && (
          <footer className={review.bar} aria-label="Decide" data-decision-bar>
            {past}
            {said}
            <span className={review.barEnd}>
              <span className={review.next}>{message}</span>
            </span>
          </footer>
        )}
      </>
    );
  const step = (by: 1 | -1) => (
    <button
      type="button"
      className={review.step}
      aria-label={by > 0 ? 'Next draft' : 'Previous draft'}
      disabled={!shown[at + by]}
      onClick={() => move(by)}
    >
      {by > 0 ? '›' : '‹'}
    </button>
  );
  return (
    <>
      {failed}
      <div className={review.identity}>
        {phone && step(-1)}
        <span className={review.identityText}>
          <span className={`${review.muted} ${review.category}`}>{current.category.label}</span>
          <span className={review.sep} aria-hidden="true">
            ·
          </span>
          <h2 title={current.name}>{current.name}</h2>
          <span className={`${review.muted} ${review.hash}`}>{current.hash}</span>
        </span>
        <span className={review.identityEnd}>
          {state === 'accepted' && <span className={review.included}>Accepted</span>}
          {state === 'rejected' && <span className={review.muted}>Rejected</span>}
          <span className={review.muted}>
            {count.format(at + 1)} / {count.format(shown.length)}
          </span>
          <a href={`#${current.path}`} title="Open in editor (E)">
            Open in editor ↗<kbd>E</kbd>
          </a>
        </span>
        {phone && step(1)}
      </div>
      <div className={review.detailHead}>
        <DraftDetail key={current.hash} row={current} data={data} state={state!} />
        {!phone && (
          <span className={review.rawToggle} title="Rendered or Raw (R)">
            <RawSwitch />
          </span>
        )}
      </div>
      <footer className={review.bar} aria-label="Decide" data-decision-bar>
        {pause && (
          <span
            key={pause.token}
            className={review.advanceLine}
            style={{ animationDuration: `${advanceMs}ms` }}
            aria-hidden="true"
          />
        )}
        {state === 'own' ? (
          <button type="button" className={review.include} onClick={run.edit}>
            {phone ? 'Open edit' : 'Open your edit'} <kbd>E</kbd>
          </button>
        ) : (
          <button
            type="button"
            className={review.include}
            disabled={locked || !!pause || (state === 'rejected' && !fits)}
            onClick={run.accept}
          >
            {(state === 'accepted' && !pause) || state === 'rejected' ? 'Take back' : 'Accept'}{' '}
            <kbd>⏎</kbd>
          </button>
        )}
        <button
          type="button"
          disabled={locked || !!pause || state !== 'waiting'}
          onClick={run.reject}
        >
          Reject <kbd>X</kbd>
        </button>
        {mayNote && (
          <DraftNote
            key={current.hash}
            phone={phone}
            draft={current.draft}
            state={state!}
            locked={locked}
            open={noting}
            onOpenChange={note}
            onReject={run.reject}
          />
        )}
        <button type="button" disabled={!!pause || !shown[at + 1]} onClick={run.skip}>
          Skip <kbd>S</kbd>
        </button>
        {phone ? (
          <More>
            {past}
            <button type="button" aria-pressed={raw} onClick={() => setRaw(!raw)}>
              Raw
            </button>
          </More>
        ) : (
          past
        )}
        {said}
        {!phone && (
          <span className={review.barEnd}>
            <span className={review.next}>
              {pause ? (
                <>
                  Accepted. Next: <strong>{pause.next.name}</strong> · Esc to stay
                </>
              ) : (
                message
              )}
            </span>
          </span>
        )}
      </footer>
    </>
  );
});

function DraftDetail({ row, data, state }: { row: DraftRow; data: EditorData; state: DraftState }) {
  const { draft, hash } = row;
  const rejected = state === 'rejected';
  const at = rejectedAt(draft);
  const original = originalName(draft, data);
  const manifest = manifestSourced(draft);
  const compendium = useCompendiumStore((state) => state.data);
  const perks = useSandboxPerkText();
  useEffect(() => {
    if (manifest) void loadSandboxPerkText();
    else if (!compendium) void useCompendiumStore.getState().load();
  }, [manifest, compendium]);
  const item = itemFor(hash, data);
  const changed = manifest
    ? manifestSourceChanged(draft, manifestDescription(manifestText(item, perks)))
    : sourceChanged(draft, compendium);
  const globals = useMemo(() => diffGlobals(data, {}, 'en', hash), [data, hash]);
  const { before, after } = useMemo(() => withDraft(draft, data), [draft, data]);
  const first = original
    ? `First text for a Prismatic copy, compared with the text of ${original}.`
    : 'First text for a tooltip that is still empty.';
  return (
    <section aria-label="Selected draft" className={review.detail}>
      <div className={styles.notes}>
        {draft.question && (
          <section aria-label="Open question" className={styles.question}>
            <b>Question for you</b>
            <p>{draft.question}</p>
          </section>
        )}
        {isDraftUpdate(draft) ? (
          <p className={styles.reason}>{draft.mismatchNote}</p>
        ) : (
          !draft.question && <p className={review.sentence}>{first}</p>
        )}
        <NoteText draft={draft} />
      </div>
      <p className={`${review.note} ${styles.written}`}>
        {draft.question && !isDraftUpdate(draft) && `${first} `}
        {groupLabels[row.group]}. Written <When value={draft.createdAt} nowrap />
        {manifest && ' from the in-game description'}.
        {rejected && at !== undefined && (
          <>
            {' '}
            Rejected <When value={at} nowrap />.
          </>
        )}
      </p>
      {rejected && !fitsSaved(draft, data) && (
        <p className={styles.warn} role="note">
          The saved text changed after this draft was written, so it cannot be taken back.
        </p>
      )}
      {state === 'own' && (
        <p className={styles.warn} role="note">
          You have an unsaved edit of this tooltip. Finish or discard it in the editor first.
        </p>
      )}
      {changed && (
        <p className={styles.warn} role="note">
          {manifest ? 'The in-game description' : 'The Compendium cell'} changed after this draft
          was written.
        </p>
      )}
      <Evidence
        plain={!textBefore(draft)}
        cell={!manifest && <DraftSource draft={draft} link={before.compendium} />}
      >
        <DiffView
          before={textBefore(draft)}
          after={draft.english}
          lang="en"
          hash={hash}
          beforeLabel={original ?? 'Saved'}
          afterLabel="Draft"
          globals={globals}
          toggle={false}
        />
        <FieldChanges before={before} current={after} item={item} />
      </Evidence>
    </section>
  );
}
