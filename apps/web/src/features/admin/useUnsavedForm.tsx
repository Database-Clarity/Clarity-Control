import { useEffect, useState } from 'react';
import { Dialog } from '../../ui/Dialog';
import dialogStyles from '../../ui/Dialog.module.scss';

/**
 * Asks before an action on the same page drops an open form's edits (another row's Edit, another
 * language). `what` names the edits ("unsaved changes to a new snippet"), null when there are none
 * and nothing is asked. `report` hears of them too, for whatever holds the form (the page's leave
 * guard); it must be stable.
 */
export function useUnsavedForm(what: string | null, report?: (what: string | null) => void) {
  const [asking, setAsking] = useState<{ then(): void } | null>(null);
  const [agreed, setAgreed] = useState<{ then(): void } | null>(null);
  useEffect(() => {
    report?.(what);
    return () => report?.(null);
  }, [what, report]);
  // Saved while the question was open: nothing is left to ask about.
  useEffect(() => {
    if (!what) setAsking(null);
  }, [what]);
  // Only after the dialog has closed and given focus back, so a form that opens now keeps focus.
  useEffect(() => {
    if (!agreed) return;
    setAgreed(null);
    agreed.then();
  }, [agreed]);
  return {
    ask: (then: () => void) => (what ? setAsking({ then }) : then()),
    dialog: asking && what && (
      <Dialog
        title="Discard unsaved changes?"
        onClose={() => setAsking(null)}
        compact
        footer={
          <>
            <button
              type="button"
              data-primary
              // showModal() focuses the element marked autofocus.
              ref={(button) => button?.setAttribute('autofocus', '')}
              onClick={() => setAsking(null)}
            >
              Keep editing<kbd className={dialogStyles.hint}>Enter</kbd>
            </button>
            <button
              type="button"
              onClick={() => {
                setAsking(null);
                setAgreed(asking);
              }}
            >
              Discard changes
            </button>
          </>
        }
      >
        <p>You have {what}. Continuing discards them.</p>
      </Dialog>
    ),
  };
}
