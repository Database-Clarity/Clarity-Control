import { useContext, useEffect, useRef } from 'react';
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom';
import { Dialog } from '../../ui/Dialog';
import dialogStyles from '../../ui/Dialog.module.scss';
import {
  dropPreviewRecords,
  lostBySignOut,
  useUnsavedWork,
  type UnsavedWork,
} from '../../stores/leaveGuard';

/**
 * The router's one blocker: leaving a page with unsaved work (stores/leaveGuard.ts) asks first, or
 * waits until that work is done. Every in-app way out goes through here: links, the finder,
 * stepping, Back, and Forward. A tab close or reload gets the browser's own prompt from the page.
 */
export function LeaveGuard() {
  // The app always runs under a data router (main.tsx), which `useBlocker` requires. Only tests that
  // render the Layout under a declarative router lack one, and have nothing to register.
  return useContext(UNSAFE_DataRouterContext) ? (
    <>
      <Blocking />
      <SigningOut />
    </>
  ) : null;
}

/** The same question before signing out drops an open form. */
function SigningOut() {
  const { signOut, kept } = useUnsavedWork();
  const what = signOut && lostBySignOut();
  const stay = () => useUnsavedWork.setState({ signOut: null });
  // Saved while the question was open: nothing is left to ask about.
  useEffect(() => {
    if (what === '') stay();
  }, [what]);
  if (!signOut || !what) return null;
  return (
    <Question
      what={what}
      onStay={stay}
      onLeave={() => {
        stay();
        kept?.drop();
        signOut();
      }}
    />
  );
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

  // Saved while the question was open: nothing is left to ask about.
  const work = useUnsavedWork((state) => state.work);
  useEffect(() => {
    if (blocker.state !== 'blocked' || !unsaved.current) return;
    if (!work || work.keeps(blocker.location.pathname)) blocker.reset();
  }, [work, blocker]);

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
    <Question
      what={unsaved.current.what}
      onStay={() => blocker.reset()}
      onLeave={() => {
        unsaved.current = null;
        useUnsavedWork.setState({ work: null });
        blocker.proceed();
      }}
    />
  );
}

function Question({ what, onStay, onLeave }: { what: string; onStay(): void; onLeave(): void }) {
  return (
    <Dialog
      title="Leave without saving?"
      onClose={onStay}
      compact
      footer={
        <>
          <button
            type="button"
            data-primary
            ref={(button) => button?.setAttribute('autofocus', '')}
            onClick={onStay}
          >
            Stay<kbd className={dialogStyles.hint}>Enter</kbd>
          </button>
          <button type="button" onClick={onLeave}>
            Leave and discard
          </button>
        </>
      }
    >
      <p>You have {what}. Leaving discards them.</p>
    </Dialog>
  );
}
