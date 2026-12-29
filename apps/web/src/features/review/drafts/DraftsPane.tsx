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
import { More } from '../More';
import review from '../Review.module.scss';
import { DraftCounts, acceptedCount } from './DraftCounts';
import { DraftSource } from './DraftSource';
import { recordAccepted } from './decide';
import {
  groupLabels,
  isDraftUpdate,
  originalName,
  textBefore,
  withDraft,
  type DraftRow,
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
  const rejected = phone && last !== seen && last?.kind === 'rejected' ? last.rows[0] : undefined;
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
        <p className={review.counts}>
          {rows && <DraftCounts total={rows.length} accepted={accepted} />}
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
  const { data, rows, matching, shown, current, stateOf, open, setFilter } = view;
  const load = useDraftReview((state) => state.load);
  const error = useDraftReview((state) => state.error);
  const steps = useDraftReview((state) => state.steps);
  const message = useDraftReview((state) => state.message);
  const locked = useSaveState((state) => state.inFlight);
  useEffect(() => void load(), [load]);

  // A reload keeps the accepted texts, but not what the proposal archive gets once they are saved.
  useEffect(() => {
    if (rows) recordAccepted(rows.filter((row) => stateOf(row) === 'accepted').map((r) => r.draft));
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const run = {
    accept() {
      if (!current || !data || busy()) return;
      if (state === 'own') return run.edit();
      if (state === 'accepted') return useDraftReview.getState().takeBack(current, data);
      const next = nextWaiting();
      useDraftReview.getState().accept([current], data);
      goOn(next);
    },
    reject() {
      if (!current || busy() || state !== 'waiting') return;
      const next = nextWaiting() ?? shown[at - 1];
      useDraftReview.getState().reject(current);
      // Its row is gone, so there is nothing to stay on.
      if (next) show(next.hash);
    },
    skip() {
      if (!busy()) move(1);
    },
    undo() {
      if (!data || locked) return;
      stopPause();
      const hash = useDraftReview.getState().undo(data);
      if (hash !== undefined) show(hash);
    },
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
  const actions = useRef({ run, move, raw, setRaw, pause, stopPause });
  actions.current = { run, move, raw, setRaw, pause, stopPause };
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || workspaceShortcutsBlocked(event)) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest('input:not([type="checkbox"]), textarea, select, [contenteditable="true"]')
      )
        return;
      const { run, move, raw, setRaw, pause, stopPause } = actions.current;
      const focused = !!target?.closest('button, a, summary, input');
      const keys: Record<string, (() => void) | undefined> = {
        '/': () => document.querySelector<HTMLInputElement>('[data-review-find]')?.focus(),
        escape: pause && stopPause,
        // Held down, one press must not decide a row that was never looked at.
        x: event.repeat ? undefined : run.reject,
        s: run.skip,
        u: event.repeat ? undefined : run.undo,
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
  const undo = (
    <button type="button" disabled={!steps.length || locked} onClick={run.undo}>
      Undo <kbd>U</kbd>
    </button>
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
            {!rows.length ? (
              <>
                <b>No draft is waiting.</b> New ones appear here when they are written.
              </>
            ) : matching.length ? (
              'Every group is collapsed. Open one in the list.'
            ) : (
              'No draft matches.'
            )}
          </p>
          {rows.length > 0 && !matching.length && (
            <button
              type="button"
              className={review.textButton}
              onClick={() => setFilter({ query: '', group: '', category: '' })}
            >
              Clear filters
            </button>
          )}
        </section>
        {steps.length > 0 && (
          <footer className={review.bar} aria-label="Decide">
            {undo}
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
        <DraftDetail key={current.hash} row={current} data={data} own={state === 'own'} />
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
            Open your edit <kbd>E</kbd>
          </button>
        ) : (
          <button
            type="button"
            className={review.include}
            disabled={locked || !!pause}
            onClick={run.accept}
          >
            {state === 'accepted' && !pause ? 'Take back' : 'Accept'} <kbd>⏎</kbd>
          </button>
        )}
        <button
          type="button"
          disabled={locked || !!pause || state !== 'waiting'}
          onClick={run.reject}
        >
          Reject <kbd>X</kbd>
        </button>
        <button type="button" disabled={!!pause || !shown[at + 1]} onClick={run.skip}>
          Skip <kbd>S</kbd>
        </button>
        {phone ? (
          <More>
            {undo}
            <button type="button" aria-pressed={raw} onClick={() => setRaw(!raw)}>
              Raw
            </button>
          </More>
        ) : (
          undo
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

function DraftDetail({ row, data, own }: { row: DraftRow; data: EditorData; own: boolean }) {
  const { draft, hash } = row;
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
  return (
    <section aria-label="Selected draft" className={review.detail}>
      {draft.question && (
        <section aria-label="Open question" className={styles.question}>
          <p className={review.note}>Open question</p>
          <p className={review.sentence}>{draft.question}</p>
        </section>
      )}
      <p className={review.sentence}>
        {isDraftUpdate(draft)
          ? draft.mismatchNote
          : original
            ? `First text for a Prismatic copy, compared with the text of ${original}.`
            : 'First text for a tooltip that is still empty.'}
      </p>
      <p className={`${review.note} ${styles.written}`}>
        {groupLabels[row.group]}. Written <When value={draft.createdAt} nowrap />
        {manifest && ' from the in-game description'}.
      </p>
      {own && (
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
      <div className={`${review.evidence} ${review.diffBody}`}>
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
      </div>
      {!manifest && (
        <div className={styles.source}>
          <DraftSource draft={draft} link={before.compendium} />
        </div>
      )}
    </section>
  );
}
