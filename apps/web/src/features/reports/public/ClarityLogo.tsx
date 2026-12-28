import dark from '../../../assets/brand/clarity-text-dark.svg?inline';
import light from '../../../assets/brand/clarity-text-light.svg?inline';
import styles from './ReportPage.module.scss';

/**
 * Clarity's own text logo, from the partner kit (packages/export/src/site/reference/assets.json)
 * with its numbers shortened. Inlined, so the header is complete at first paint; CSS shows the one
 * for the resolved theme.
 */
export function ClarityLogo() {
  return (
    <>
      <img className={styles.logoDark} src={dark} alt="Clarity" width={92} height={30} />
      <img className={styles.logoLight} src={light} alt="Clarity" width={92} height={30} />
    </>
  );
}
