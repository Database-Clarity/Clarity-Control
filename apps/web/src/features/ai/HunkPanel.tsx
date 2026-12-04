import { useReducer } from 'react';
import type { EditorView } from '@codemirror/view';
import { Overlay } from '../editor/StatusBar';
import statusStyles from '../editor/StatusBar.module.scss';
import { HunkNote } from './HunkNote';
import { hunksOf, jumpToHunk, keepHunks, undoHunks } from './hunks';

/**
 * The phone's big-button panel for one AI change (the conflict panel's shape): Keep, Undo, and,
 * while there are several, Keep all, Undo all, and Previous / Next (the phone header has room for
 * only the count). Closes itself once no change is left.
 */
export function HunkPanel({
  view,
  readOnly,
  onClose,
}: {
  view: EditorView;
  readOnly: boolean;
  onClose(): void;
}) {
  // The editor state is read at render; each action renders again.
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const { hunks, active } = hunksOf(view.state);
  const hunk = hunks[active];
  if (!hunk) return null;
  const after = () => {
    if (!hunksOf(view.state).hunks.length) onClose();
    else refresh();
  };
  return (
    <Overlay id="editor-panel-ai" label="AI change" onClose={onClose}>
      <p>
        AI change {active + 1} of {hunks.length}
      </p>
      <div className={statusStyles.conflictActions}>
        {!readOnly && (
          <>
            <button
              type="button"
              onClick={() => {
                keepHunks(view, [hunk.id]);
                after();
              }}
            >
              Keep
            </button>
            <button
              type="button"
              onClick={() => {
                undoHunks(view, [hunk.id]);
                after();
              }}
            >
              Undo
            </button>
            <HunkNote hunkId={hunk.id} />
          </>
        )}
        {hunks.length > 1 && !readOnly && (
          <>
            <button
              type="button"
              onClick={() => {
                keepHunks(view);
                onClose();
              }}
            >
              Keep all
            </button>
            <button
              type="button"
              onClick={() => {
                undoHunks(view);
                onClose();
              }}
            >
              Undo all
            </button>
          </>
        )}
        {hunks.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => {
                jumpToHunk(view, -1);
                refresh();
              }}
            >
              Previous
            </button>
            <button
              type="button"
              onClick={() => {
                jumpToHunk(view, 1);
                refresh();
              }}
            >
              Next
            </button>
          </>
        )}
      </div>
    </Overlay>
  );
}
