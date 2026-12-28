import { Fragment, type ReactNode, type RefObject } from 'react';
import type { EditorView } from '@codemirror/view';
import { When } from '../../ui/When';
import { SourceRef } from '../compendium/SourceRef';
import { Drawn } from '../editor/help/Drawn';
import { Overlay } from '../editor/StatusBar';
import { DraftTiming } from './DraftTiming';
import { goToHunk, hunksOf } from './hunks';
import { useAiHunks } from './hunkStore';
import type { AiNotes, GivenToModel, NotedReason } from './notes';
import styles from './AiNotesPanel.module.scss';

/**
 * What the model said about its draft (spec-2 section 5), over the lower part of the text. It stays
 * open while the person keeps, rejects, and types. All of it is plain text, never markup.
 */
export function AiNotesPanel({
  hash,
  notes,
  view,
  onClose,
}: {
  hash: number;
  notes: AiNotes;
  view: RefObject<EditorView | null>;
  onClose(): void;
}) {
  const { comment, doubts, reasons, otherReasons, written, given, kept } = notes;
  return (
    <Overlay
      id="editor-panel-notes"
      label="AI notes"
      heading={
        <>
          AI notes
          {kept === 'reload' && <span className={styles.quiet}> · From before the reload</span>}
        </>
      }
      low
      textFocus={() => view.current?.focus()}
      onClose={onClose}
    >
      <div className={styles.body}>
        {doubts.length > 0 && (
          <>
            <h3>Doubts about the source</h3>
            <ul className={styles.doubts}>
              {doubts.map((doubt, index) => (
                <li key={index}>
                  <span aria-hidden="true">⚠ </span>
                  {doubt}
                </li>
              ))}
            </ul>
          </>
        )}
        {written && <h3>Why the text changed</h3>}
        {notes.unchanged && <p>The model proposed no changes.</p>}
        {comment && <p className={styles.comment}>{comment}</p>}
        {written && (
          <p className={styles.quiet}>
            Draft written <When value={written} nowrap />
          </p>
        )}
        {reasons.length > 0 && (
          <>
            <h3>Changes</h3>
            {kept ? (
              <ul className={styles.lines}>
                {reasons.map((reason) => (
                  <li key={reason.why}>
                    <Reason reason={reason} />
                    {reason.old && <Line kind="old" text={reason.old} />}
                    {reason.next && <Line kind="new" text={reason.next} />}
                  </li>
                ))}
              </ul>
            ) : (
              <Changes hash={hash} reasons={reasons} view={view} />
            )}
          </>
        )}
        {otherReasons.length > 0 && (
          <>
            <h3>Other reasons</h3>
            <ul className={styles.lines}>
              {otherReasons.map((why) => (
                <li key={why}>{why}</li>
              ))}
            </ul>
          </>
        )}
        {given && <Given given={given} />}
      </div>
    </Overlay>
  );
}

function Reason({ reason: { why, count } }: { reason: NotedReason }) {
  return (
    <>
      <span className={styles.why}>{why}</span>
      {count > 1 && <span className={styles.count}> {count} changes</span>}
    </>
  );
}

/** One side of a change that is no longer in the text, drawn as the editor draws text. */
function Line({ kind, text }: { kind: 'old' | 'new'; text: string }) {
  const Tag = kind === 'old' ? 'del' : 'ins';
  return (
    <Tag className={kind === 'old' ? styles.old : styles.new}>
      <span className="sr-only">{kind === 'old' ? 'Old text: ' : 'New text: '}</span>
      <Drawn text={text.replace(/^\n+|\n+$/g, '')} raw={false} showMarkup={false} />
    </Tag>
  );
}

/** The reasons, each a way to its first change that still waits. */
function Changes({
  hash,
  reasons,
  view,
}: {
  hash: number;
  reasons: readonly NotedReason[];
  view: RefObject<EditorView | null>;
}) {
  // Says when a change was decided, or came back; which ones wait is in the editor.
  useAiHunks((state) => state.counts[hash] ?? 0);
  const waiting = new Set(
    view.current ? hunksOf(view.current.state).hunks.map(({ id }) => id) : [],
  );
  return (
    <ul className={styles.reasons}>
      {reasons.map((reason) => (
        <li key={reason.why}>
          <button
            type="button"
            disabled={!reason.ids.some((id) => waiting.has(id))}
            onClick={() => view.current && goToHunk(view.current, reason.ids)}
          >
            <Reason reason={reason} />
          </button>
        </li>
      ))}
    </ul>
  );
}

function Given({ given }: { given: GivenToModel }) {
  const { cell, gameText, stats, associated, baseExotic, guide, instruction } = given;
  const parts: ReactNode[] = [];
  if (cell)
    parts.push(
      <>
        Compendium cell <SourceRef location={cell.location} />
        {!cell.read && ' (could not be read)'}
        {cell.changed && ' and its text at the last save'}
      </>,
    );
  if (gameText || stats)
    parts.push(gameText ? `in-game text${stats ? ' and stats' : ''}` : 'in-game stats');
  if (associated)
    parts.push(`${associated} associated ${associated === 1 ? 'tooltip' : 'tooltips'}`);
  if (baseExotic) parts.push(`tooltip of ${baseExotic}`);
  parts.push(`style guide ${guide}`);
  if (instruction) parts.push(`your instruction “${instruction}”`);
  return (
    <>
      <h3>Given to the model</h3>
      <p className={styles.quiet}>
        {parts.map((part, index) => (
          <Fragment key={index}>
            {index > 0 && ' · '}
            {part}
          </Fragment>
        ))}
      </p>
      <DraftTiming info={given.timing} />
    </>
  );
}
