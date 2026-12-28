import { SkeletonBoundary } from '../../ui/Skeleton';
// Partners' read-only "Tooltips" view (spec section 8): a finder and the preview pane on the
// published data (the snapshot the data site was built from), with no editor, drafts, or
// Compendium. The pick lives in the URL (`?hash=`), so Back returns to the previous tooltip.
import { languages, showcaseTooltipHash, type Lang, type MarkupGlobals } from '@clarity/core';
import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { languageLabel } from '../../languageLabels';
import { useDataStore } from '../../stores/data';
import { When } from '../../ui/When';
import { classifiedCategory, editorName, itemFor, previewPiece } from '../navigation/catalog';
import { previewPieceIcon } from '../navigation/groupIcons';
import { TooltipPreview } from '../preview';
import type { Published } from './previewCore';
import {
  recentPicks,
  rememberPick,
  sandboxOwner,
  TooltipSearch,
  unpublishedSandbox,
  usePinnedSandboxNames,
  type Pick,
} from './TooltipSearch';
import { usePreview, useSiteRefresh, useSiteStore } from './useSite';
import styles from './Exports.module.scss';
import { plainError } from '../../services/httpError';
import { InlineAlert } from '../../ui/InlineAlert';

export function TooltipsPage() {
  useSiteRefresh();
  const preview = usePreview();
  const status = useSiteStore((site) => site.status);
  const siteError = useSiteStore((site) => site.error);
  const data = useDataStore((store) => store.data);
  const [params, setParams] = useSearchParams();
  const [recent, setRecent] = useState(() => recentPicks('tooltips'));
  const lang = (languages as readonly string[]).includes(params.get('lang') ?? '')
    ? (params.get('lang') as Lang)
    : 'en';
  const requestedHash = params.get('hash');
  const hash =
    Number(requestedHash) === showcaseTooltipHash
      ? null
      : (requestedHash ?? recent[0]?.hash ?? null);
  const [published, setPublished] = useState<{ lang: Lang; value: Published } | null>(null);
  const [failed, setFailed] = useState<{ lang: Lang; error: unknown } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const client = preview.state.kind === 'ready' ? preview.state.client : null;
  useEffect(() => {
    if (!client) return;
    let live = true;
    setFailed(null);
    client.published(lang).then(
      (value) => live && setPublished({ lang, value }),
      (error: unknown) => live && setFailed({ lang, error }),
    );
    return () => {
      live = false;
    };
  }, [client, lang, attempt]);
  // A page in English imports English text, as the file does.
  const inEnglish = !!hash && published?.lang === lang && !!published.value.english[hash];
  const [english, setEnglish] = useState<Published | null>(null);
  useEffect(() => {
    if (!client || !inEnglish) return;
    let live = true;
    client.published('en').then(
      (value) => live && setEnglish(value),
      (error: unknown) => live && setFailed({ lang, error }),
    );
    return () => {
      live = false;
    };
  }, [client, inEnglish, lang, attempt]);
  const globals = useMemo<MarkupGlobals | null>(() => {
    const value = inEnglish ? english : published?.lang === lang ? published.value : null;
    return value && { variables: value.variables, titles: value.titles, imports: value.texts };
  }, [published, english, inEnglish, lang]);
  const failure = failed?.lang === lang && !globals ? failed : null;
  const choose = (pick: Pick) => {
    setRecent(rememberPick('tooltips', pick));
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set('hash', pick.hash);
      return next;
    });
  };
  const owner = data && hash ? sandboxOwner(data, hash) : undefined;
  const item = data && hash ? (itemFor(Number(hash), data) ?? owner) : undefined;
  const recentSandbox = recent.find((entry) => entry.hash === hash && entry.sandbox);
  const pinnedNames = usePinnedSandboxNames(client, !!hash && !item && !recentSandbox);
  const pinnedName = hash ? pinnedNames?.[hash] : undefined;
  const text = hash && globals ? (published?.value.texts[hash] ?? null) : null;
  // The row's own semantic type, as the export engine renders it (enhanced parts and the like).
  const typed = useMemo(
    () =>
      globals && hash
        ? {
            ...globals,
            type: published?.value.types[hash],
            lang: inEnglish ? ('en' as const) : lang,
          }
        : globals,
    [globals, hash, published, inEnglish, lang],
  );

  return (
    <section className={styles.tooltipsPage} aria-labelledby="tooltips-title">
      <div className={styles.listHeader}>
        <h1 id="tooltips-title" className={styles.pageTitle}>
          Tooltips
        </h1>
        <span className={styles.meta}>
          Published data
          {status && (
            <>
              {' · built '}
              <When value={status.builtAt} nowrap />
            </>
          )}
        </span>
        <label className={styles.inlineLabel}>
          <span className={styles.visuallyHidden}>Language</span>
          <select
            className={styles.select}
            value={lang}
            onChange={(event) =>
              setParams(
                (current) => {
                  const next = new URLSearchParams(current);
                  if (event.target.value === 'en') next.delete('lang');
                  else next.set('lang', event.target.value);
                  return next;
                },
                { replace: true },
              )
            }
          >
            {languages.map((code) => (
              <option key={code} value={code}>
                {languageLabel(code)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className={styles.tooltipsBody}>
        <div className={styles.tooltipsFinder}>
          <TooltipSearch client={client} onPick={choose} recent={recent} />
        </div>
        <div className={styles.tooltipsPreview}>
          {preview.newer && (
            <p className={styles.banner} data-tone="warn" role="status">
              A newer build is out.{' '}
              <button type="button" className={styles.linkButton} onClick={preview.adopt}>
                Reload
              </button>
            </p>
          )}
          {siteError && !client && (
            <InlineAlert>The data site cannot be read: {plainError(siteError)}</InlineAlert>
          )}
          {preview.state.kind === 'error' && (
            <InlineAlert>
              The published data cannot load: {plainError(preview.state.message)}
            </InlineAlert>
          )}
          {failure && (
            <InlineAlert onRetry={() => setAttempt((count) => count + 1)}>
              The published data cannot load: {plainError(failure.error)}
            </InlineAlert>
          )}

          <SkeletonBoundary
            pending={!globals}
            error={!!siteError || preview.state.kind === 'error' || !!failure}
            identity={hash}
            label="Loading the published data…"
          >
            {globals && !hash && (
              <p className={styles.meta}>Find a tooltip to see it as it was published.</p>
            )}
            {globals && hash && text === null && (
              <p className={styles.meta}>
                {pinnedName || recentSandbox || data?.aliases[hash]?.kind === 'sandbox'
                  ? unpublishedSandbox
                  : `Hash ${hash} is not in the published data.`}
              </p>
            )}
            {globals && hash && text !== null && (
              <TooltipPreview
                text={text}
                lang={lang}
                name={
                  item ? editorName(item) : (pinnedName ?? recentSandbox?.name ?? `Hash ${hash}`)
                }
                piece={item ? previewPiece(item) : undefined}
                pieceIcon={item ? previewPieceIcon(item) : undefined}
                icon={item?.icon}
                categoryLabel={item && data ? classifiedCategory(item, data)?.label : undefined}
                globals={typed!}
              />
            )}
          </SkeletonBoundary>
        </div>
      </div>
    </section>
  );
}
