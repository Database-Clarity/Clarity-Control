import { SkeletonBoundary } from '../../ui/Skeleton';
import { useEffect, useMemo } from 'react';
import type { Lang } from '@clarity/core';
import type { Item } from '../../services/generatorSchema';
import type { useLocalisedManifest } from './localisedManifest';
import { EnglishReveal } from './EnglishReveal';
import arms from '../../ui/diff/ArmsDiff.module.scss';
import type { WordChange } from '../../ui/diff/diffWords';
import { INLINE_MAX_SHARE } from '../compendium/compendiumDiffProjection';
import {
  changedInkShare,
  diffManifestWords,
  loadSandboxPerkText,
  type ManifestText,
  manifestText,
  manifestWordDiff,
  sandboxPerkTextFailed,
  useSandboxPerkText,
} from './manifestText';
import styles from './ManifestTextRow.module.scss';

/** The generator's names file for a non-English language, or undefined (English, loading). */
export type LocalisedManifest = ReturnType<typeof useLocalisedManifest>;
/** What the manifest text reads from a generator item. */
export type ManifestSource = Pick<Item, 'inGameDescription' | 'sandboxPerkHashes'> | undefined;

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
 * The manifest text of an entry and, when it has one, its enhanced version, compared word by word
 * in the reader's language (`localised`: that language's names file, from the caller's loader).
 * Fetches the bundled sandbox perk text once, off the first paint.
 */
export function useManifestComparison(
  item: ManifestSource,
  hash: number,
  enhancedItem: ManifestSource,
  enhancedHash: number | undefined,
  lang: Lang,
  localised: LocalisedManifest,
) {
  const perks = useSandboxPerkText();
  useEffect(() => {
    void loadSandboxPerkText();
  }, []);
  const text = useMemo(() => manifestText(item, perks), [item, perks]);
  const enhancedText = useMemo(() => manifestText(enhancedItem, perks), [enhancedItem, perks]);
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
  const unavailable = text.kind === 'none' && text.perkHashes.length > 0 && sandboxPerkTextFailed();
  const compare =
    pair &&
    !!before &&
    !!after &&
    !partial &&
    (before !== after || baseSource.english !== enhancedSource.english);
  const rewrite = compare && changedInkShare(differences) > INLINE_MAX_SHARE;
  return {
    hash,
    enhancedHash,
    lang,
    text,
    enhancedText,
    localised,
    translated,
    pair,
    baseSource,
    enhancedSource,
    before,
    after,
    partial,
    differences,
    unavailable,
    compare,
    rewrite,
  };
}

export type ManifestComparison = ReturnType<typeof useManifestComparison>;

/**
 * The manifest text itself: the base text, merged with its enhanced version as one word diff, or
 * the two side by side when the enhanced text is a rewrite (or only partly translated).
 */
export function ManifestTextBody({ comparison }: { comparison: ManifestComparison }) {
  const {
    hash,
    enhancedHash,
    lang,
    text,
    enhancedText,
    localised,
    pair,
    baseSource,
    enhancedSource,
    before,
    after,
    partial,
    differences,
    unavailable,
    compare,
    rewrite,
  } = comparison;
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
                content={before === after ? before : renderParts(manifestWordDiff(differences))}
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
          <div className={arms.enhancedSide} role="group" aria-label="Enhanced" title="Enhanced">
            <BaseText
              text={enhancedText}
              hash={enhancedHash!}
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
