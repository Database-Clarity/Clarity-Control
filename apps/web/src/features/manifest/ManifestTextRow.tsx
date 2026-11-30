import { SkeletonBoundary } from '../../ui/Skeleton';
import { useEffect, useMemo, useState } from 'react';
import type { Lang } from '@clarity/core';
import { useLocalisedManifest } from './localisedManifest';
import { EnglishReveal } from './EnglishReveal';
import { useDataStore } from '../../stores/data';
import { canonicalHash, itemFor, variantHashes } from '../navigation/catalog';
import { ManifestStatsRow } from './ManifestStatsRow';
import { PanelRow } from '../../ui/PanelRow';
import arms from '../../ui/diff/ArmsDiff.module.scss';
import type { WordChange } from '../../ui/diff/diffWords';
import { INLINE_MAX_SHARE } from '../compendium/compendiumDiffProjection';
import {
  changedInkShare,
  diffManifestWords,
  loadSandboxPerkText,
  type ManifestText,
  manifestSummary,
  manifestText,
  manifestWordDiff,
  sandboxPerkTextFailed,
  useSandboxPerkText,
} from './manifestText';
import styles from './ManifestTextRow.module.scss';

const key = 'clarity.manifestText.open';
function stored(): boolean {
  try {
    return localStorage.getItem(key) !== '0';
  } catch {
    return true;
  }
}

type LocalisedManifest = ReturnType<typeof useLocalisedManifest>;

function comparisonText(text: ManifestText, hash: number, localised: LocalisedManifest) {
  const lines =
    text.kind === 'own'
      ? ([[text.description, localised?.descriptions?.[hash]]] as const)
      : text.kind === 'sandbox'
        ? text.perks.map(
            (perk) => [perk.description, localised?.sandboxPerks?.[perk.hash]?.[1]] as const,
          )
        : [];
  return {
    english: lines.map(([english]) => english).join('\n'),
    shown: lines.map(([english, translated]) => translated?.trim() || english).join('\n'),
    complete: lines.every(([, translated]) => !!translated?.trim()),
  };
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
  const perks = useSandboxPerkText();
  const [open, setOpen] = useState(stored);
  // Fetch the perk text once, off the first paint; stepping then reads it from memory.
  useEffect(() => {
    void loadSandboxPerkText();
  }, []);
  const text = useMemo(() => manifestText(item, perks), [item, perks]);
  const localised = useLocalisedManifest(lang);
  const enhancedText = useMemo(
    () =>
      manifestText(
        data && enhancedHash !== undefined ? itemFor(enhancedHash, data) : undefined,
        perks,
      ),
    [data, enhancedHash, perks],
  );
  const pair = enhancedHash !== undefined;
  const baseSource = comparisonText(text, hash, localised);
  const enhancedSource = comparisonText(enhancedText, enhancedHash ?? hash, localised);
  const before = baseSource.shown;
  const after = enhancedSource.shown;
  const shownTranslated = before !== baseSource.english || after !== enhancedSource.english;
  // Keep the available translation visible alongside its fallback, without a mixed-language diff.
  const partial =
    pair &&
    !!before &&
    !!after &&
    shownTranslated &&
    (!baseSource.complete || !enhancedSource.complete);
  const differences = useMemo(
    () => (pair && !partial && before !== after ? diffManifestWords(before, after) : []),
    [pair, partial, before, after],
  );
  const translated = useMemo(() => {
    if (text.kind === 'own') {
      return { ...text, description: localised?.descriptions?.[hash]?.trim() || text.description };
    }
    if (text.kind === 'sandbox') {
      return {
        ...text,
        perks: text.perks.map((perk) => {
          const line = localised?.sandboxPerks?.[perk.hash];
          return line?.[1].trim()
            ? { ...perk, name: line[0].trim() || perk.name, description: line[1] }
            : perk;
        }),
      };
    }
    return text;
  }, [text, localised, hash]);
  if (!data) return null;
  const summary = manifestSummary(translated);
  const unavailable = text.kind === 'none' && text.perkHashes.length > 0 && sandboxPerkTextFailed();
  const compare =
    pair &&
    !!before &&
    !!after &&
    !partial &&
    (before !== after || baseSource.english !== enhancedSource.english);
  const rewrite = compare && changedInkShare(differences) > INLINE_MAX_SHARE;
  const base = (
    <BaseText text={text} hash={hash} lang={lang} unavailable={unavailable} localised={localised} />
  );
  // Marks never decorate the spaces around a change.
  const marked = (Mark: 'del' | 'ins', value: string, index: number) => {
    const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/u.exec(value)!;
    return (
      <span key={index}>
        {lead}
        {core && (
          <Mark
            className={Mark === 'ins' ? `${arms.enhanced} ${styles.enhanced}` : arms.base}
            title={Mark === 'ins' ? 'Enhanced only' : 'Base only'}
          >
            {core}
          </Mark>
        )}
        {trail}
      </span>
    );
  };
  const renderParts = (parts: WordChange[]) =>
    parts.map((part, index) =>
      part.kind === 'equal' ? (
        <span key={index}>{part.text}</span>
      ) : (
        marked(part.kind === 'delete' ? 'del' : 'ins', part.text, index)
      ),
    );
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
          <SkeletonBoundary
            pending={text.kind === 'loading' || (pair && enhancedText.kind === 'loading')}
            identity={pair ? `${hash}:${enhancedHash}` : hash}
            label="Loading sandbox perk text…"
          >
            {compare ? (
              <>
                {text.kind === 'sandbox' && (
                  <p className={styles.hint}>
                    No description of its own. From its sandbox{' '}
                    {text.perks.length === 1 ? 'perk' : 'perks'}:
                  </p>
                )}
                {rewrite ? (
                  <div className={arms.pair}>
                    <p className={styles.text} title="Base">
                      <EnglishReveal
                        english={baseSource.english}
                        translated={before}
                        lang={lang}
                        content={renderParts(differences.filter(({ kind }) => kind !== 'insert'))}
                      />
                    </p>
                    <p className={`${styles.text} ${arms.enhancedSide}`} title="Enhanced">
                      <EnglishReveal
                        english={enhancedSource.english}
                        translated={after}
                        lang={lang}
                        content={renderParts(differences.filter(({ kind }) => kind !== 'delete'))}
                      />
                    </p>
                  </div>
                ) : (
                  <p className={`${styles.text} ${styles.diff}`}>
                    <EnglishReveal
                      english={baseSource.english}
                      translated={before}
                      enhanced={{ english: enhancedSource.english, translated: after }}
                      lang={lang}
                      content={
                        before === after ? before : renderParts(manifestWordDiff(differences))
                      }
                    />
                  </p>
                )}
                {before === after && (
                  <p className={`${styles.hint} ${styles.enhancedText}`}>Enhanced: same text</p>
                )}
              </>
            ) : partial ? (
              <div className={arms.pair}>
                <div role="group" aria-label="Base" title="Base">
                  {base}
                </div>
                <div
                  className={arms.enhancedSide}
                  role="group"
                  aria-label="Enhanced"
                  title="Enhanced"
                >
                  <BaseText
                    text={enhancedText}
                    hash={enhancedHash}
                    lang={lang}
                    unavailable={false}
                    localised={localised}
                  />
                </div>
              </div>
            ) : (
              <>
                {base}
                {pair && (
                  <div className={styles.enhancedText}>
                    <p className={styles.hint}>
                      {before === after
                        ? 'Enhanced: same text'
                        : after
                          ? 'Enhanced'
                          : 'Enhanced: no manifest text'}
                    </p>
                    {before !== after && after && (
                      <p className={`${styles.text} ${styles.diff}`}>
                        <EnglishReveal
                          english={enhancedSource.english}
                          translated={after}
                          lang={lang}
                          content={renderParts(differences)}
                        />
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </SkeletonBoundary>
        </PanelRow>
      </section>
    </>
  );
}

function BaseText({
  text,
  hash,
  lang,
  unavailable,
  localised,
}: {
  text: ManifestText;
  hash: number;
  lang: Lang;
  unavailable: boolean;
  localised: LocalisedManifest;
}) {
  return (
    <>
      {text.kind === 'own' && (
        <p className={styles.text}>
          <EnglishReveal
            english={text.description}
            translated={localised?.descriptions?.[hash]?.trim()}
            lang={lang}
          />
        </p>
      )}
      {text.kind === 'sandbox' && (
        <>
          <p className={styles.hint}>
            No description of its own. From its sandbox {text.perks.length === 1 ? 'perk' : 'perks'}
            :
          </p>
          <dl className={styles.perks}>
            {text.perks.map((perk) => (
              <div key={perk.hash}>
                <dt>
                  <EnglishReveal
                    english={perk.name || 'Unnamed perk'}
                    translated={localised?.sandboxPerks?.[perk.hash]?.[0]}
                    lang={lang}
                  />{' '}
                  <span>· {perk.hash}</span>
                </dt>
                {/* A stat line ("-10 Grenade") is its own name: say it once. */}
                <dd className={perk.description === perk.name ? 'sr-only' : styles.text}>
                  {perk.description === perk.name ? (
                    'Same as the perk name.'
                  ) : (
                    <EnglishReveal
                      english={perk.description}
                      translated={localised?.sandboxPerks?.[perk.hash]?.[1]?.trim()}
                      lang={lang}
                    />
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {text.kind === 'none' && (
        <p className={styles.hint}>
          {unavailable
            ? 'No description of its own, and the sandbox perk text failed to load.'
            : text.perkHashes.length
              ? `No manifest description, and none on its sandbox ${text.perkHashes.length === 1 ? 'perk' : 'perks'} (${text.perkHashes.join(', ')}).`
              : 'No manifest description.'}
        </p>
      )}
    </>
  );
}
