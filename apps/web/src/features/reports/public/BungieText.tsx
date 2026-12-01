import { useEffect, useState } from 'react';
import type { Lang } from '../../../../../../packages/core/src/languageCodes';
import { generatorSource } from '../../../services/generatorSource';
import type { Item } from '../../../services/generatorSchema';
import { plainError } from '../../../services/httpError';
import type { ReportCatalog } from '../../../services/reports';
import { InlineAlert } from '../../../ui/InlineAlert';
import arms from '../../../ui/diff/ArmsDiff.module.scss';
import {
  ManifestTextBody,
  useManifestComparison,
  type LocalisedManifest,
} from '../../manifest/ManifestTextBody';
import styles from './ReportPage.module.scss';

type Items = Record<string, Item>;

/**
 * The editor's generator items (Bungie's text), fetched once per page and only on request. Read
 * as plain JSON: only the text fields are used, and the editor's full zod schema would keep schema
 * code in the chunks the form loads before its tooltip.
 */
let items: Promise<Items> | undefined;
async function fetchItems(): Promise<Items> {
  const response = await fetch(`${generatorSource}/items.json`);
  if (!response.ok) throw new Error(`Bungie text: HTTP ${response.status}`);
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Unexpected Bungie text data');
  return value as Items;
}
/** The language's Bungie names and descriptions (the editor's names file); English needs none. */
const names = new Map<string, Promise<LocalisedManifest>>();
function namesFile(lang: Lang): Promise<LocalisedManifest> {
  if (lang === 'en') return Promise.resolve(undefined);
  let file = names.get(lang);
  if (!file) {
    // Without it the text stays English, as in the editor.
    file = fetch(`${generatorSource}/names/${lang}.json`)
      .then((response) =>
        response.ok ? (response.json() as Promise<LocalisedManifest>) : undefined,
      )
      .catch(() => undefined);
    names.set(lang, file);
  }
  return file;
}
function generatorItems(): Promise<Items> {
  const current = (items ??= fetchItems().catch((error: unknown) => {
    if (items === current) items = undefined;
    throw error;
  }));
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
  const [loaded, setLoaded] = useState<{
    items?: Items;
    localised?: LocalisedManifest;
    failed?: string;
  }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setLoaded({});
    Promise.all([generatorItems(), namesFile(lang)]).then(
      ([value, localised]) => live && setLoaded({ items: value, localised }),
      (error: unknown) => live && setLoaded({ failed: plainError(error) }),
    );
    return () => {
      live = false;
    };
  }, [attempt, lang]);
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
  return (
    <Comparison
      items={loaded.items}
      localised={loaded.localised}
      viewed={viewed}
      catalog={catalog}
      lang={lang}
    />
  );
}

function Comparison({
  items,
  localised,
  viewed,
  catalog,
  lang,
}: {
  items: Items;
  localised: LocalisedManifest;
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
    localised,
  );
  return (
    <div className={arms.comparison}>
      <ManifestTextBody comparison={comparison} />
    </div>
  );
}
