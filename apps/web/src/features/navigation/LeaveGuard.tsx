import { useContext, useEffect, useRef } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom';
import { Dialog } from '../../ui/Dialog';
import dialogStyles from '../../ui/Dialog.module.scss';
import { dropPreviewRecords, useUnsavedWork, type UnsavedWork } from '../../stores/leaveGuard';

/**
 * The router's one blocker: leaving a page with unsaved work (stores/leaveGuard.ts) asks first, or
 * waits until that work is done. Every in-app way out goes through here: links, the finder,
 * stepping, Back, and Forward. A tab close or reload gets the browser's own prompt from the page.
 */
export function LeaveGuard() {
  // The app always runs under a data router (main.tsx), which `useBlocker` requires. Only tests that
  // render the Layout under a declarative router lack one, and have nothing to register.
  return useContext(UNSAFE_DataRouterContext) ? <Blocking /> : null;
}

function Blocking() {
  const unsaved = useRef<UnsavedWork | null>(null);
  const blocker = useBlocker(({ nextLocation }) => {
    const { work, stopped } = useUnsavedWork.getState();
    if (work && !work.keeps(nextLocation.pathname)) {
      unsaved.current = work;
      useUnsavedWork.setState({ stopped: stopped + 1 });
      return true;
    }
    unsaved.current = null;
    return false;
  });

  useEffect(dropPreviewRecords, []);

  if (blocker.state !== 'blocked' || !unsaved.current) return null;
  if (unsaved.current.refusal)
    return (
      <Dialog
        title={unsaved.current.refusal.title}
        onClose={() => blocker.reset()}
        compact
        footer={
          <button
            type="button"
            data-primary
            ref={(button) => button?.setAttribute('autofocus', '')}
            onClick={() => blocker.reset()}
          >
            Stay<kbd className={dialogStyles.hint}>Enter</kbd>
          </button>
        }
      >
        <p>{unsaved.current.refusal.body}</p>
      </Dialog>
    );
  return (
    <Dialog
      title="Leave without saving?"
      onClose={() => blocker.reset()}
      compact
      footer={
        <>
          <button
            type="button"
            data-primary
            ref={(button) => button?.setAttribute('autofocus', '')}
            onClick={() => blocker.reset()}
          >
            Stay<kbd className={dialogStyles.hint}>Enter</kbd>
          </button>
          <button
            type="button"
            onClick={() => {
              useUnsavedWork.setState({ work: null });
              blocker.proceed();
            }}
          >
            Leave and discard
          </button>
        </>
      }
    >
      <p>You have {unsaved.current.what}. Leaving discards them.</p>
    </Dialog>
  );
}
