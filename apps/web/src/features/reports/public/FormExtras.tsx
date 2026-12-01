// What the report form adds once its tooltip has painted: the other stored version of an enhanced
// pair and the Original Bungie text disclosure. Loaded after first paint, so a cold item visit
// fetches nothing for them before the form is ready.
import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { languageLabel } from '../../../languageLabels';
import type { ReportCatalog } from '../../../services/reports';
import { PanelRow } from '../../../ui/PanelRow';
import { AnnotatedTooltip } from './AnnotatedTooltip';
import { useReportBase } from './feedbackRoutes';
import { loadReportRender, type ReportRender } from './tooltipRender';
import { counterpartOf, versionLabel } from './versions';
import styles from './ReportPage.module.scss';
import extras from './FormExtras.module.scss';

/** The other version of an enhanced pair, read-only, with a switch to report on it instead. */
export function OtherVersion({
  viewed,
  catalog,
  render,
}: {
  viewed: number;
  catalog: ReportCatalog;
  render: ReportRender;
}) {
  const base = useReportBase();
  const [params] = useSearchParams();
  const counterpart = counterpartOf(catalog, viewed);
  const key = `${counterpart}:${render.seenLang}:${render.dataCommit}`;
  const [other, setOther] = useState<{ key: string; render?: ReportRender }>();
  useEffect(() => {
    if (counterpart === undefined) return;
    let active = true;
    loadReportRender(counterpart, render.seenLang, catalog).then(
      (value) => active && setOther({ key, render: value }),
      () => active && setOther({ key }),
    );
    return () => {
      active = false;
    };
  }, [counterpart, render.seenLang, catalog, key]);
  if (counterpart === undefined) return null;
  const label = versionLabel(catalog.items[counterpart].variant);
  // The other version opens in the same picker scope and language; its own draft is kept per hash.
  const next = new URLSearchParams(params);
  next.delete('q');
  return (
    <>
      <p className={extras.reporting}>
        Reporting on the {versionLabel(render.item.variant)} version
      </p>
      <section className={extras.otherVersion} aria-label={`${label} version`}>
        <h2 className={extras.versionHead}>
          {label}
          <Link
            className={`${styles.linkButton} ${extras.versionSwitch}`}
            to={`${base}/${counterpart}?${next}`}
          >
            Report on this version
          </Link>
        </h2>
        <div className={extras.versionText} tabIndex={0} role="region" aria-label={`${label} text`}>
          {other?.key !== key ? (
            <p className={styles.muted} role="status">
              Loading…
            </p>
          ) : other.render ? (
            <>
              {other.render.fallback && !render.fallback && (
                <p className={styles.muted}>
                  No {languageLabel(other.render.seenLang)} text for this version. English is shown.
                </p>
              )}
              <AnnotatedTooltip render={other.render} />
            </>
          ) : (
            <p className={styles.muted}>This version could not load.</p>
          )}
        </div>
      </section>
    </>
  );
}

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
