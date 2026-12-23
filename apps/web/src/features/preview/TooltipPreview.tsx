import { ArchiveIcon } from '../archive/ArchiveIcon';
import { languageLabel } from '../../languageLabels';
import { memo, useContext, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import {
  LivePreviewIdentity,
  previewIdentityFor,
  type PreviewIdentity,
} from './LivePreviewIdentity';
import { useSteppingActivity } from '../navigation/steppingActivity';
import { nameWidthEm } from './nameFit';
import { Link } from 'react-router-dom';
import {
  categoryMarkupType,
  markupLanguage,
  parseMarkup,
  type Lang,
  type MarkupGlobals,
  resolveAlias,
} from '@clarity/core';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { PanelRow } from '../../ui/PanelRow';
import {
  canonicalHash,
  classifiedCategory,
  itemFor,
  previewPiece,
  tooltipFor,
} from '../navigation/catalog';
import styles from './TooltipPreview.module.scss';
import { Lines, linkUrl, TitleAnchor } from './MarkupRenderer';
import { useLocalisedManifest } from '../manifest/localisedManifest';
import { EnglishReveal } from '../manifest/EnglishReveal';
import { previewNumberGlobals } from '../../services/tooltipImports';
import { weaponOwnerLabel, weaponOwners } from './weaponOwners';
import { PreviewManifest } from './PreviewManifest';
import { associationKindLabels } from '../associations/associations';
export { classNames, Lines, PreviewSpan } from './MarkupRenderer';

export interface TooltipPreviewProps {
  text: string;
  lang: Lang;
  name: string;
  /** Exotic armour: the piece carrying this perk, shown above the perk's name. */
  piece?: string;
  /** The piece's icon beside the piece row; '' leaves its box empty. */
  pieceIcon?: string;
  icon?: string;
  categoryLabel?: string;
  globals: MarkupGlobals;
  tooltipHash?: number;
  /** Route identity for the manifest target, independent of the text variant being rendered. */
  identityHash?: number;
  archiveIcon?: boolean;
  /** Content between the perk header and the description (the column's version switch). */
  bar?: ReactNode;
  /** The column variant: header and bar span the whole column and stay put while the body scrolls. */
  fill?: boolean;
  /** The live editor's width control. Other full-width headers keep their existing body measure. */
  capWidth?: boolean;
  /** Replaces the rendered description (the column's Compare view); markup issues are hidden. */
  children?: ReactNode;
}

/** A bare rendering of markup (no header), for popovers; same renderer and styles as the preview. */
export function MarkupSnippet({
  text,
  lang,
  globals,
}: {
  text: string;
  lang: Lang;
  globals: MarkupGlobals;
}) {
  // A shared text shown in English keeps English numbers, also beside a translation.
  const parsed = useMemo(() => parseMarkup(text, { ...globals, lang }), [text, globals, lang]);
  return (
    <div className={styles.snippet} lang={markupLanguage(lang)}>
      <Lines lines={parsed.lines} />
    </div>
  );
}

export function TooltipPreview({
  text,
  lang,
  name,
  piece,
  pieceIcon,
  icon,
  categoryLabel,
  globals,
  tooltipHash,
  identityHash,
  archiveIcon = false,
  bar,
  fill = false,
  capWidth,
  children,
}: TooltipPreviewProps) {
  const replaced = Boolean(children);
  const saved = useDataStore((state) =>
    lang === 'en' || globals.numberInput || tooltipHash === undefined
      ? undefined
      : state.data?.bundle.tooltips[tooltipHash],
  );
  const draft = useDraftStore((state) =>
    lang === 'en' || globals.numberInput || tooltipHash === undefined
      ? undefined
      : state.drafts[tooltipHash]?.next,
  );
  const renderGlobals = useMemo(
    () => (globals.numberInput ? globals : previewNumberGlobals(draft ?? saved, lang, globals)),
    [draft, saved, lang, globals],
  );
  // Compare supplies its already-rendered body and hides these diagnostics. Do not
  // parse the base a third time only to discard that result on every keystroke.
  const parsed = useMemo(
    () => (replaced ? null : parseMarkup(text, renderGlobals)),
    [text, renderGlobals, replaced],
  );
  return (
    <section
      className={[
        styles.preview,
        fill && styles.fill,
        capWidth === undefined ? undefined : capWidth ? styles.capped : styles.stretch,
      ]
        .filter(Boolean)
        .join(' ')}
      lang={markupLanguage(lang)}
      aria-label={`${name} preview`}
      // Which tooltip's own text this body renders (report highlights anchor per variant).
      data-preview-hash={replaced ? undefined : tooltipHash}
    >
      <div className={styles.top}>
        <PreviewHeader
          hash={identityHash ?? tooltipHash}
          identityHash={identityHash}
          variantHash={tooltipHash}
          lang={lang}
          name={name}
          piece={piece}
          pieceIcon={pieceIcon}
          icon={icon}
          categoryLabel={categoryLabel}
          archiveIcon={archiveIcon}
          live={fill}
        />
        {bar}
      </div>
      <div className={styles.description}>{children ?? <Lines lines={parsed?.lines ?? []} />}</div>
      {!children && parsed && parsed.diagnostics.length > 0 && (
        <details className={styles.diagnostics}>
          <summary>{parsed.diagnostics.length} markup issue(s)</summary>
          <ul>
            {parsed.diagnostics.map((issue, index) => (
              <li key={index}>
                {issue.severity}: {issue.message}
              </li>
            ))}
          </ul>
        </details>
      )}
      {tooltipHash !== undefined && (
        <AssociatedTooltips
          hash={tooltipHash}
          baseHash={identityHash}
          lang={lang}
          globals={globals}
        />
      )}
    </section>
  );
}

function bungieUrl(icon: string | undefined): string | undefined {
  return icon?.startsWith('/common/') ? `https://www.bungie.net${icon}` : icon;
}

// Text-only updates can reuse the header. Route, stepping, and catalog subscriptions still
// update its identity independently of the deferred preview body.
const PreviewHeader = memo(function PreviewHeader(
  props: PreviewIdentity & {
    live: boolean;
    lang: Lang;
    identityHash?: number;
    variantHash?: number;
  },
) {
  const identity = useContext(LivePreviewIdentity);
  // Only tooltip targets carry a hash; a global entry (`/globals/<id>`) keeps its own header.
  const target = useSteppingActivity((state) =>
    props.live && state.target?.startsWith('/t/') ? state.target : undefined,
  );
  const data = useDataStore((state) => (target ? state.data : null));
  const urgent = useMemo(
    () =>
      target && data
        ? previewIdentityFor(
            canonicalHash(Number(target.split('/')[2].split('?')[0]), data),
            data,
            identity?.archiveIcon,
          )
        : undefined,
    [target, data, identity?.archiveIcon],
  );
  const { hash, name, piece, pieceIcon, icon, categoryLabel, archiveIcon } =
    urgent || (props.live && identity) || props;
  const manifestHash = hash === props.identityHash ? (props.variantHash ?? hash) : hash;
  const manifestLabel =
    manifestHash !== undefined && manifestHash !== hash
      ? categoryLabel?.replace(/\d+$/, String(manifestHash))
      : categoryLabel;
  const localised = useLocalisedManifest(props.lang);
  const item = useDataStore((state) => (hash === undefined ? undefined : state.data?.items[hash]));
  const owners = useMemo(() => weaponOwners(item), [item]);
  const weaponLabel = owners && weaponOwnerLabel(owners);
  const translatedWeaponLabel =
    owners &&
    localised &&
    weaponOwnerLabel(
      owners.map((owner) => ({
        ...owner,
        name: localised.itemNames[owner.hash] || owner.name,
      })),
    );
  const officialName = hash === undefined ? undefined : localised?.names[hash];
  const setName = item?.setHash && (localised?.setNames[item.setHash] || item.setName);
  const translatedName =
    officialName && setName && item?.pieceCount
      ? `${setName} (${item.pieceCount} pc): ${officialName}`
      : officialName;
  const translatedPiece =
    item && localised && piece
      ? previewPiece({
          ...item,
          name: translatedName || name,
          itemName: (item.itemHash && localised.itemNames[item.itemHash]) || item.itemName,
          ownerNames:
            item.ownerNames &&
            Object.fromEntries(
              Object.entries(item.ownerNames).map(([owner, english]) => [
                owner,
                localised.itemNames[owner] || english,
              ]),
            ),
        })
      : undefined;
  const iconUrl = bungieUrl(icon);
  const pieceUrl = bungieUrl(pieceIcon);
  return (
    <header className={styles.header} data-weapon-owners={owners !== undefined || undefined}>
      {archiveIcon ? (
        <ArchiveIcon key={icon} icon={icon} />
      ) : (
        iconUrl &&
        linkUrl(iconUrl) && (
          // Reusing an img can keep its previous pixels visible until the new URL loads.
          <img key={iconUrl} className={styles.icon} src={iconUrl} decoding="async" alt="" />
        )
      )}
      <div className={styles.identity}>
        {owners !== undefined && (
          <div className={styles.piece} aria-hidden={!weaponLabel || undefined}>
            {owners.map((owner) => {
              const url = bungieUrl(owner.icon);
              return (
                <span key={owner.hash} className={styles.pieceIcon} aria-label={owner.name}>
                  <TitleAnchor part={{ title: [{ linesContent: [{ text: owner.name }] }] }}>
                    {url && linkUrl(url) && <img src={url} alt={owner.name} />}
                  </TitleAnchor>
                </span>
              );
            })}
            <span className={styles.pieceName}>
              <EnglishReveal
                english={weaponLabel || ''}
                translated={translatedWeaponLabel}
                lang={props.lang}
                showTranslation
              />
            </span>
          </div>
        )}
        {piece !== undefined && (
          // An empty piece row still holds its line (exotic armour whose piece the data does not name).
          <div className={styles.piece} aria-hidden={!piece || undefined}>
            {pieceIcon !== undefined && piece && (
              // Same box as the finder's: a piece missing from the icon file leaves it empty.
              <span className={styles.pieceIcon}>
                {pieceUrl && linkUrl(pieceUrl) && <img key={pieceUrl} src={pieceUrl} alt="" />}
              </span>
            )}
            <span className={styles.pieceName}>
              <EnglishReveal
                english={piece}
                translated={translatedPiece}
                lang={props.lang}
                showTranslation
              />
            </span>
          </div>
        )}
        <div
          className={styles.name}
          style={{ '--name-em': nameWidthEm(translatedName || name) } as CSSProperties}
        >
          <EnglishReveal
            english={name}
            translated={translatedName}
            lang={props.lang}
            showTranslation
          />
        </div>
        {categoryLabel && (
          <div className={styles.category}>
            {props.identityHash !== undefined && manifestHash !== undefined ? (
              <PreviewManifest hash={manifestHash} ownerHash={hash} label={manifestLabel} />
            ) : (
              <TitleAnchor
                part={{ text: categoryLabel, title: [{ linesContent: [{ text: categoryLabel }] }] }}
              />
            )}
          </div>
        )}
      </div>
    </header>
  );
});

function AssociatedTooltips({
  hash,
  baseHash = hash,
  lang,
  globals,
}: {
  hash: number;
  /** The tooltip an enhanced version belongs to: without associations of its own, its base's show. */
  baseHash?: number;
  lang: Lang;
  globals: MarkupGlobals;
}) {
  const data = useDataStore((state) => state.data);
  const membership = useDraftStore((state) => {
    const listOf = (hash: number) =>
      (state.drafts[hash]?.next ?? data?.bundle.tooltips[hash])?.associated;
    const own = listOf(hash);
    return own?.length ? own : listOf(baseHash);
  });
  const targets = useMemo(() => {
    const entries = new Map<number, 'key-context' | 'related'>();
    if (data)
      for (const entry of membership ?? []) {
        const target = resolveAlias(entry.hash, data.aliases);
        if (target !== hash && !entries.has(target)) entries.set(target, entry.kind);
      }
    return entries;
  }, [membership, hash, data]);
  // One open at a time; nothing is remembered once it leaves the list.
  const [picked, setPicked] = useState<number | null>(null);
  const open = picked !== null && targets.has(picked) ? picked : null;
  if (picked !== null && open === null) setPicked(null);
  if (!data || !targets.size) return null;
  const associated = [...targets];
  // One compact line of icons and names (wrapping only when it must); a name shows its preview
  // below the line, which links to the tooltip itself.
  return (
    <section className={styles.associated} aria-label="Associated tooltip previews">
      {(['key-context', 'related'] as const).map((kind) => {
        const group = associated.filter(([, targetKind]) => targetKind === kind);
        if (!group.length) return null;
        return (
          <ul key={kind} className={styles.associatedNames}>
            <li>{associationKindLabels[lang][kind]}:</li>
            {group.map(([target]) => {
              const item = itemFor(target, data);
              const name = item?.name ?? `Tooltip ${target}`;
              return (
                <li key={target}>
                  <button
                    type="button"
                    aria-expanded={target === open}
                    title={`${target === open ? 'Hide' : 'Show'} the ${name} preview`}
                    onClick={() => setPicked(target === open ? null : target)}
                  >
                    {item?.icon && <img src={`https://www.bungie.net${item.icon}`} alt="" />}
                    {name}
                  </button>
                </li>
              );
            })}
          </ul>
        );
      })}
      {open !== null && (
        <AssociatedTooltip key={open} target={open} data={data} lang={lang} globals={globals} />
      )}
    </section>
  );
}

const AssociatedTooltip = memo(function AssociatedTooltip({
  target,
  data,
  lang,
  globals,
}: {
  target: number;
  data: EditorData;
  lang: Lang;
  globals: MarkupGlobals;
}) {
  const tooltip = useDraftStore((state) => state.drafts[target]?.next) ?? tooltipFor(target, data);
  const value = tooltip.text[lang]?.text;
  const text = value?.trim() ? value : undefined;
  const item = itemFor(target, data);
  const name = item?.name ?? `Tooltip ${target}`;
  const category = data.categories.find((entry) => entry.id === item?.categoryId);
  const categoryLabel = classifiedCategory(item, data)?.label;
  const type = categoryMarkupType(category);
  // The numbers of the tooltip it is shown under are not its own.
  const own = useMemo(() => ({ ...globals, type, numberInput: undefined }), [globals, type]);
  const typed = useMemo(() => previewNumberGlobals(tooltip, lang, own), [tooltip, lang, own]);
  const openLink = <Link to={`/t/${canonicalHash(target, data)}`}>Open {name}</Link>;
  return (
    <div className={styles.associatedOpen} data-associated={target}>
      {text !== undefined ? (
        <TooltipPreview
          text={text}
          lang={lang}
          name={name}
          identityHash={target}
          icon={item?.icon}
          categoryLabel={categoryLabel}
          globals={typed}
        />
      ) : (
        <PanelRow
          label={`No ${languageLabel(lang)} text yet.`}
          actions={<PreviewManifest hash={target} />}
        />
      )}
      {text !== undefined && !categoryLabel ? (
        <PanelRow label={openLink} actions={<PreviewManifest hash={target} />} />
      ) : (
        openLink
      )}
    </div>
  );
});
