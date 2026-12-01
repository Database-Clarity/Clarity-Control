// The Original Bungie disclosure loads after the report form has painted.
import { lazy, Suspense, useState } from 'react';
import type { ReportCatalog } from '../../../services/reports';
import { PanelRow } from '../../../ui/PanelRow';
import type { ReportRender } from './tooltipRender';
import styles from './ReportPage.module.scss';
import extras from './FormExtras.module.scss';

const BungieText = lazy(() => import('./BungieText'));
const bungieKey = 'clarity.feedback.bungieText.open';
function bungieOpen(): boolean {
  try {
    return localStorage.getItem(bungieKey) === '1';
  } catch {
    return false;
  }
}

/** Bungie's own text, collapsed by default; the open choice is remembered on this device. */
export function BungieDisclosure({
  viewed,
  catalog,
  lang,
}: {
  viewed: number;
  catalog: ReportCatalog;
  lang: ReportRender['seenLang'];
}) {
  const [open, setOpen] = useState(bungieOpen);
  return (
    <section className={extras.bungie} aria-label="Original Bungie text">
      <PanelRow
        label="Original Bungie text"
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          try {
            localStorage.setItem(bungieKey, next ? '1' : '0');
          } catch {
            // Private mode: the choice lasts for this page only.
          }
        }}
      >
        <Suspense
          fallback={
            <p className={styles.muted} role="status">
              Loading Bungie’s text…
            </p>
          }
        >
          <BungieText viewed={viewed} catalog={catalog} lang={lang} />
        </Suspense>
      </PanelRow>
    </section>
  );
}
