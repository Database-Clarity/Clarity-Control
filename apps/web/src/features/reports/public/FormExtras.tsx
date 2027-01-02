// Bungie's original text loads after the report form has painted.
import { lazy, Suspense } from 'react';
import type { ReportCatalog } from '../../../services/reports';
import type { ReportRender } from './tooltipRender';
import styles from './ReportPage.module.scss';
import extras from './FormExtras.module.scss';

const BungieText = lazy(() => import('./BungieText'));

/** Bungie's own text, always shown under the tooltip. */
export function BungieOriginal({
  viewed,
  catalog,
  lang,
}: {
  viewed: number;
  catalog: ReportCatalog;
  lang: ReportRender['seenLang'];
}) {
  return (
    <section className={extras.bungie} aria-label="Bungie’s original text">
      <h2 className={styles.heading}>Bungie’s original text</h2>
      <Suspense
        fallback={
          <p className={styles.muted} role="status">
            Loading Bungie’s text…
          </p>
        }
      >
        <BungieText viewed={viewed} catalog={catalog} lang={lang} />
      </Suspense>
    </section>
  );
}
