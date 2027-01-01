import { useState, type KeyboardEvent } from 'react';
import styles from './ReportPage.module.scss';

const guideKey = 'clarity-feedback-highlight-guide';

export function hasSeenHighlightGuide(): boolean {
  try {
    return localStorage.getItem(guideKey) === '1';
  } catch {
    return false;
  }
}

export function markHighlightGuideSeen(): void {
  try {
    localStorage.setItem(guideKey, '1');
  } catch {
    // Remembering the dismissed guide is a convenience only.
  }
}

/**
 * First-visit interactive coach for marking words in a tooltip. Plays a gentle highlight loop
 * until the visitor tries the clickable sample (and stays static under reduced motion). Dismisses
 * when closed or once the visitor marks something in the tooltip, and can be reopened anytime.
 */
export function HighlightGuide({
  id,
  touch,
  onClose,
}: {
  id: string;
  touch: boolean;
  onClose(): void;
}) {
  const [interacted, setInteracted] = useState(false);
  const [marked, setMarked] = useState(true);
  const [status, setStatus] = useState('');

  const toggleSample = () => {
    const next = !marked;
    setInteracted(true);
    setMarked(next);
    setStatus(
      next
        ? 'Marked “30% damage”. Note 1 now links to those words.'
        : 'Sample mark cleared. Press again to mark “30% damage”.',
    );
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  const animating = !interacted;

  return (
    <section
      id={id}
      className={styles.guide}
      aria-label="How to mark words"
      data-animating={animating || undefined}
      data-marked={marked || undefined}
      onKeyDown={handleKeyDown}
    >
      <div className={styles.guideHead}>
        <p className={styles.guideTitle}>
          Try the sample, or mark words directly in the tooltip below
        </p>
        <button type="button" className={styles.guideClose} onClick={onClose}>
          Got it
        </button>
      </div>
      <div className={styles.guideDemo}>
        <div className={styles.guideTooltip}>
          <span>Grants </span>
          <button
            type="button"
            className={styles.guideSample}
            aria-pressed={marked}
            onClick={toggleSample}
          >
            <span className={styles.guideBadge} aria-hidden="true">
              1
            </span>
            <span className={styles.guideSampleText}>30% damage</span>
          </button>
          <span> for 7s.</span>
        </div>
        <div className={styles.guideNote}>
          {marked ? (
            <>
              <span className={styles.guideNoteBadge} aria-hidden="true">
                1
              </span>
              <span className={styles.guideNoteBody}>
                <q>30% damage</q> → It is 25% now.
              </span>
            </>
          ) : (
            <span className={styles.muted}>
              {touch
                ? 'Tap “30% damage” to add a note for it.'
                : 'Click “30% damage” to add a note for it.'}
            </span>
          )}
        </div>
      </div>
      <p className={styles.guideCue}>
        {touch
          ? 'In the tooltip: tap a line, tap a word to narrow it, or select text.'
          : 'In the tooltip: click a line, drag over words, or Tab and press Enter (Shift+←/→ narrows).'}
      </p>
      <span className={styles.visuallyHidden} role="status" aria-live="polite">
        {status}
      </span>
    </section>
  );
}
