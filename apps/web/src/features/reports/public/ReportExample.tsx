import styles from './ReportPage.module.scss';

/**
 * What happens after an item is picked, shown to people who have not opened one here yet: the
 * wrong words marked in a tooltip, and the note about them. Plain markup; it needs no data.
 */
export function ReportExample() {
  return (
    <section>
      <h2 className={styles.heading}>Then mark the wrong words and add a note</h2>
      <div className={styles.example}>
        <div className={styles.card}>
          <div className={styles.cardHead}>
            <p className={styles.itemName}>
              <strong>Example perk</strong>
            </p>
          </div>
          <div className={styles.exampleText}>
            <p>Weapon kills grant the following for 7 seconds:</p>
            <p>• 10 Range</p>
            <p>
              •{' '}
              <mark className={styles.mark}>
                <span className={styles.badgeAnchor} aria-hidden="true">
                  <span className={styles.badge}>1</span>
                </span>
                30% increased damage
              </mark>
            </p>
          </div>
        </div>
        <div className={styles.note}>
          <span className={styles.noteBadge} aria-hidden="true">
            1
          </span>
          <div className={styles.noteBody}>
            <p className={styles.quote}>
              <q>30% increased damage</q>
            </p>
            <p>It is 25%. I tested it on a Submachine Gun in the Shooting Range, patch 9.5.0.</p>
          </div>
        </div>
      </div>
    </section>
  );
}
