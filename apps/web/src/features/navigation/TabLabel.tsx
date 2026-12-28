import styles from './WorkspaceTabs.module.scss';

/** A header tab's name. The current tab is bold but as wide as before, so no tab moves. */
export function TabLabel({ children }: { children: string }) {
  return (
    <span className={styles.label} data-label={children}>
      <span>{children}</span>
    </span>
  );
}
