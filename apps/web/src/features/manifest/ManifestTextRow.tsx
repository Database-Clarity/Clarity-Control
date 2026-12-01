import { useMemo, useState } from 'react';
import type { Lang } from '@clarity/core';
import { EnglishReveal } from './EnglishReveal';
import { useDataStore } from '../../stores/data';
import { canonicalHash, itemFor, variantHashes } from '../navigation/catalog';
import { ManifestStatsRow } from './ManifestStatsRow';
import { PanelRow } from '../../ui/PanelRow';
import arms from '../../ui/diff/ArmsDiff.module.scss';
import { manifestSummary } from './manifestText';
import { ManifestTextBody, useManifestComparison } from './ManifestTextBody';
import { useLocalisedManifest } from './localisedManifest';
import styles from './ManifestTextRow.module.scss';

const key = 'clarity.manifestText.open';
function stored(): boolean {
  try {
    return localStorage.getItem(key) !== '0';
  } catch {
    return true;
  }
}

/**
 * The manifest (in-game API) text of the entry being edited, for reference: its own description,
 * or, for entries that have none, the descriptions of its sandbox perks. A row under the preview,
 * so it never moves editor text. Open by default; the choice is remembered on this device.
 * Everything comes from the loaded catalogue plus one bundled perk-text chunk fetched once.
 */
export function ManifestTextRow({
  hash: requestedHash,
  lang = 'en',
  enhancedHash: selectedEnhancedHash,
}: {
  hash: number;
  lang?: Lang;
  enhancedHash?: number;
}) {
  const data = useDataStore((state) => state.data);
  const hash = data ? canonicalHash(requestedHash, data) : requestedHash;
  const item = data ? itemFor(hash, data) : undefined;
  const variants = data ? variantHashes(hash, data) : [];
  const enhancedHash = data
    ? requestedHash !== hash && data.items[requestedHash]?.baseHash === hash
      ? requestedHash
      : (variants.find((value) => value === selectedEnhancedHash && value !== hash) ??
        variants.find((value) => value !== hash) ??
        item?.enhancedHash ??
        item?.enhancedHashes?.[0])
    : undefined;
  const [open, setOpen] = useState(stored);
  const enhancedItem = useMemo(
    () => (data && enhancedHash !== undefined ? itemFor(enhancedHash, data) : undefined),
    [data, enhancedHash],
  );
  const localised = useLocalisedManifest(lang);
  const comparison = useManifestComparison(item, hash, enhancedItem, enhancedHash, lang, localised);
  const { text, translated } = comparison;
  if (!data) return null;
  const summary = manifestSummary(translated);
  return (
    <>
      <ManifestStatsRow hash={hash} enhancedHash={enhancedHash} lang={lang} />
      <section
        aria-label={`Manifest text for ${item?.name ? `${item.name}, ` : ''}${hash}`}
        className={`${styles.panel} ${arms.comparison}`}
      >
        <PanelRow
          label="Manifest text"
          summary={
            // Open, the preview card right above already names the entry: no second identity.
            open ? undefined : (
              <span className={styles.summary} data-empty={text.kind === 'none' || undefined}>
                <EnglishReveal
                  english={manifestSummary(text)}
                  translated={summary}
                  lang={lang}
                  showTranslation
                />
              </span>
            )
          }
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            try {
              localStorage.setItem(key, next ? '1' : '0');
            } catch {
              // Private mode: the choice lasts for this page only.
            }
          }}
        >
          <ManifestTextBody comparison={comparison} />
        </PanelRow>
      </section>
    </>
  );
}
