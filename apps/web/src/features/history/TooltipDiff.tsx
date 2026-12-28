import { SkeletonBoundary } from '../../ui/Skeleton';
import type { Item } from '../../services/generator';
import { useEffect, useState, type ReactNode } from 'react';
import { languageLabel } from '../../languageLabels';
import { numberTokens } from '@clarity/core/numbers';
import { languages, sameCell, type CompendiumLink, type Lang, type Tooltip } from '@clarity/core';
import { usesEnglishFallback } from '../../services/translationAge';
import { isPendingLink } from '../../services/pendingCopy';
import { useDataStore } from '../../stores/data';
import { CompendiumDiff } from '../compendium/CompendiumDiff';
import { CopiesPending } from '../compendium/CopiesPending';
import { SourceRef } from '../compendium/SourceRef';
import { linkLocation } from '../compendium/sourceLocation';
import { useCompendiumStore } from '../compendium/store';
import { DiffView } from './DiffView';
import {
  attachmentCategory,
  categoryLabel,
  classifyItem,
  effectCategory,
} from '../compendium/itemClassification';
import { archiveChangeLine } from '../archive/archiveFormat';
import { useSyncedSettings } from '../../stores/settings';
import { associationKindLabels } from '../associations/associations';
import styles from './History.module.scss';

const emptyCell = { plain: '', runs: [] };
const switchable = [attachmentCategory, effectCategory];
const customText = (tooltip: Tooltip | null) => JSON.stringify(tooltip?.custom) ?? '(none)';
/**
 * Identity lines for the custom field. The friendly "Category: X → Y" line is only produced when
 * the item is known (so a missing custom has a provable native category and name) and any other
 * identity change (name) is still reported alongside it, never hidden behind it.
 */
export function identityLines(
  before: Tooltip | null,
  current: Tooltip,
  item?: Pick<Item, 'name'> & Parameters<typeof classifyItem>[0],
): string[] {
  if (JSON.stringify(before?.custom) === JSON.stringify(current.custom)) return [];
  const raw = `Custom identity: ${customText(before)} → ${customText(current)}`;
  if (!item) return [raw];
  const native = classifyItem(item)?.categoryId;
  const from = before?.custom?.categoryId ?? native,
    to = current.custom?.categoryId ?? native;
  if (!from || !to || from === to || !switchable.includes(from) || !switchable.includes(to))
    return [raw];
  const lines = [`Category: ${categoryLabel(from)} → ${categoryLabel(to)}`];
  const a = before?.custom?.name ?? item.name,
    b = current.custom?.name ?? item.name;
  if (a !== b) lines.push(`Custom identity name: ${a} → ${b}`);
  return lines;
}

export function TooltipDiff({
  before,
  current,
  versions = { before, current },
  item,
  eagerLanguages = false,
  beforeLabel = 'Before',
  afterLabel = 'After',
  toggle = true,
  renderLanguage,
  compendium,
}: {
  before: Tooltip | null;
  current: Tooltip;
  /** The whole tooltips, where `before` and `current` hold only the language in view. */
  versions?: { before: Tooltip | null; current: Tooltip };
  item?: Item;
  /** Bounded published snapshots render together; offscreen layout remains contained. */
  eagerLanguages?: boolean;
  /** What each side is (R4 label line): date, author, and commit where known. */
  beforeLabel?: ReactNode;
  afterLabel?: ReactNode;
  /** The Rendered | Raw switch on each label line; false where a header carries it. */
  toggle?: boolean;
  /** A caller can retain its language comparison while sharing the other evidence. */
  renderLanguage?: (props: {
    before: string;
    after: string;
    lang: Lang;
    hash: number;
  }) => ReactNode;
  /** Shown in place of the changed Compendium source and cell. */
  compendium?: ReactNode;
  working?: boolean;
  raw?: boolean;
}) {
  const changed = languages.filter((lang) => before?.text[lang]?.text !== current.text[lang]?.text);
  const [rendered, setRendered] = useState(1);
  const busy = !eagerLanguages && rendered < changed.length;
  useEffect(() => {
    if (!busy) return;
    let timer: number | undefined;
    // Let the current language paint before activating another language's font
    // and layout. All sections remain in the DOM, and this always completes.
    const next = () => {
      timer = window.setTimeout(() => setRendered((count) => count + 1), 0);
    };
    const frame = window.requestAnimationFrame?.(next);
    if (frame === undefined) next();
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [busy, rendered]);
  return (
    <div className={styles.diff} aria-busy={busy || undefined}>
      {changed.map((lang, index) => (
        <section key={lang} lang={lang} aria-label={`${languageLabel(lang)} comparison`}>
          <SkeletonBoundary
            pending={busy && index >= rendered}
            identity={`${current.hash}:${lang}`}
            label="Preparing language comparison…"
            text={current.text[lang]?.text ?? ''}
          >
            {renderLanguage ? (
              renderLanguage({
                before: before?.text[lang]?.text ?? '',
                after: current.text[lang]?.text ?? '',
                lang,
                hash: current.hash,
              })
            ) : (
              <>
                {(changed.length > 1 || lang !== 'en') && (
                  <h4 className={styles.languageHead}>{languageLabel(lang)}</h4>
                )}
                <DiffView
                  key={`${current.hash}:${lang}`}
                  before={before?.text[lang]?.text ?? ''}
                  after={current.text[lang]?.text ?? ''}
                  beforeVersion={versions.before}
                  afterVersion={versions.current}
                  lang={lang}
                  hash={current.hash}
                  beforeLabel={beforeLabel}
                  afterLabel={afterLabel}
                  toggle={toggle}
                />
              </>
            )}
          </SkeletonBoundary>
        </section>
      ))}
      {compendium ?? <CompendiumChanges before={before} current={current} />}
      {languages
        .filter(
          (lang) =>
            lang !== 'en' &&
            current.text[lang] &&
            numberTokens(current.text[lang]!.text).some(
              ({ id }) =>
                id !== undefined && Object.hasOwn(current.text.en?.numbers?.retired ?? {}, id),
            ),
        )
        .map((lang) => (
          <p key={`numbers-${lang}`}>
            {languageLabel(lang)}: Numbers removed from English;{' '}
            {usesEnglishFallback(current, lang)
              ? 'this translation exports in English.'
              : 'tokens keep their frozen old values until removed.'}
          </p>
        ))}
      {!changed.length && <p>No language text changes.</p>}
      <FieldChanges before={before} current={current} item={item} />
    </div>
  );
}

/** The Compendium source and cell, when either changed. */
export function CompendiumChanges({
  before,
  current,
}: {
  before: Tooltip | null;
  current: Tooltip;
}) {
  const copiesReady = useDataStore((state) => state.copies === 'ready');
  const links = [before?.compendium, current.compendium];
  // One version read from history and one still waiting for its copy cannot be compared yet.
  if (!copiesReady && links[0] !== links[1] && links.some(isPendingLink)) return <CopiesPending />;
  return (
    <>
      {(before?.compendium || current.compendium) &&
        !sameSource(before?.compendium, current.compendium) && (
          <CompendiumSources before={before?.compendium} after={current.compendium} />
        )}
      {(before?.compendium || current.compendium) &&
        !sameCell(
          before?.compendium?.snapshot ?? emptyCell,
          current.compendium?.snapshot ?? emptyCell,
        ) && (
          <>
            {sameSource(before?.compendium, current.compendium) && (
              <CompendiumSources before={before?.compendium} after={current.compendium} />
            )}
            <CompendiumDiff
              before={before?.compendium?.snapshot ?? emptyCell}
              after={current.compendium?.snapshot ?? emptyCell}
            />
          </>
        )}
    </>
  );
}

/** What changed besides language text and the Compendium: associations, archive, identity. */
export function FieldChanges({
  before,
  current,
  item,
  associations = true,
}: {
  before: Tooltip | null;
  current: Tooltip;
  item?: Item;
  /** False where the caller shows the associations itself (Review). */
  associations?: boolean;
}) {
  const dateSettings = useSyncedSettings();
  return (
    <>
      {associations &&
        JSON.stringify(before?.associated ?? []) !== JSON.stringify(current.associated) && (
          <p>
            Associated tooltips:{' '}
            {before?.associated
              .map(({ hash, kind }) => `${hash} (${associationKindLabels.en[kind]})`)
              .join(', ') || '(none)'}{' '}
            →{' '}
            {current.associated
              .map(({ hash, kind }) => `${hash} (${associationKindLabels.en[kind]})`)
              .join(', ') || '(none)'}
          </p>
        )}
      {archiveChangeLine(before?.archive, current.archive, dateSettings) && (
        <p>{archiveChangeLine(before?.archive, current.archive, dateSettings)}</p>
      )}
      {identityLines(before, current, item).map((line) => (
        <p key={line}>{line}</p>
      ))}
    </>
  );
}

/** The same place in the sheet: tab, row, section, anchor, and cells (labels can coincide across tabs). */
export function sameSource(a?: CompendiumLink, b?: CompendiumLink) {
  if (!a || !b) return a === b;
  return (
    a.gid === b.gid &&
    // Legacy links have no anchor or cells: their row name is their place.
    a.rowKey === b.rowKey &&
    a.section === b.section &&
    JSON.stringify(a.sourceAnchor ?? null) === JSON.stringify(b.sourceAnchor ?? null) &&
    JSON.stringify(a.cells ?? null) === JSON.stringify(b.cells ?? null)
  );
}

/** Where each side's Compendium snapshot came from in the sheet (names from the loaded source only). */
export function CompendiumSources({
  before,
  after,
}: {
  before?: CompendiumLink;
  after?: CompendiumLink;
}) {
  const source = useCompendiumStore((state) => state.data);
  const from = before && linkLocation(before, source);
  const to = after && linkLocation(after, source);
  if (!from && !to) return null;
  return (
    <p className={styles.compendiumSource}>
      Compendium source:{' '}
      {from && to && !sameSource(before, after) ? (
        <>
          <SourceRef location={from} /> → <SourceRef location={to} />
        </>
      ) : (
        <SourceRef location={(to ?? from)!} />
      )}
      {from && !to && ' (link removed)'}
      {!from && to && ' (link added)'}
    </p>
  );
}
