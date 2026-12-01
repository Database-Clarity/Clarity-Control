import { useEffect, useState } from 'react';
import type { Lang } from '../../../../../../packages/core/src/languageCodes';
import { generatorSource, itemsSchema, type Item } from '../../../services/generator';
import { fetchJson } from '../../../services/http';
import { plainError } from '../../../services/httpError';
import type { ReportCatalog } from '../../../services/reports';
import { InlineAlert } from '../../../ui/InlineAlert';
import arms from '../../../ui/diff/ArmsDiff.module.scss';
import { ManifestTextBody, useManifestComparison } from '../../manifest/ManifestTextBody';
import styles from './ReportPage.module.scss';

type Items = Record<string, Item>;

/** The editor's generator items (Bungie's text), fetched once per page and only on request. */
let items: Promise<Items> | undefined;
function generatorItems(): Promise<Items> {
  const current = (items ??= fetchJson(`${generatorSource}/items.json`, itemsSchema).catch(
    (error: unknown) => {
      if (items === current) items = undefined;
      throw error;
    },
  ));
  return current;
}

/** Bungie's own text for a Feedback entry, merged with its enhanced version as in the editor. */
export default function BungieText({
  viewed,
  catalog,
  lang,
}: {
  viewed: number;
  catalog: ReportCatalog;
  lang: Lang;
}) {
  const [loaded, setLoaded] = useState<{ items?: Items; failed?: string }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setLoaded({});
    generatorItems().then(
      (value) => live && setLoaded({ items: value }),
      (error: unknown) => live && setLoaded({ failed: plainError(error) }),
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  if (loaded.failed)
    return (
      <InlineAlert onRetry={() => setAttempt((value) => value + 1)}>
        Bungie’s text could not load. {loaded.failed}
      </InlineAlert>
    );
  if (!loaded.items)
    return (
      <p className={styles.muted} role="status">
        Loading Bungie’s text…
      </p>
    );
  return <Comparison items={loaded.items} viewed={viewed} catalog={catalog} lang={lang} />;
}

function Comparison({
  items,
  viewed,
  catalog,
  lang,
}: {
  items: Items;
  viewed: number;
  catalog: ReportCatalog;
  lang: Lang;
}) {
  // Catalog hashes the generator does not list (aliases) read their owner's text; an enhanced
  // entry is compared with its base, as the editor does.
  const entry = catalog.items[String(viewed)];
  const own = items[viewed] ? viewed : (entry?.owner ?? viewed);
  const enhanced = !!entry && entry.variant !== 'base';
  const hash = enhanced && items[entry.owner] ? entry.owner : own;
  const item = items[hash];
  const enhancedHash =
    enhanced && items[viewed]?.baseHash === hash
      ? viewed
      : (item?.enhancedHash ?? item?.enhancedHashes?.[0]);
  const comparison = useManifestComparison(
    item,
    hash,
    enhancedHash === undefined ? undefined : items[enhancedHash],
    enhancedHash,
    lang,
  );
  return (
    <div className={arms.comparison}>
      <ManifestTextBody comparison={comparison} />
    </div>
  );
}
