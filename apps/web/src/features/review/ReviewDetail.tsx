import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  languages,
  parseMarkup,
  resolveAlias,
  stableStringify,
  type Lang,
  type MarkupLine,
  type Tooltip,
} from '@clarity/core';
import { associationKindLabels } from '../associations/associations';
import { languageLabel } from '../../languageLabels';
import type { HistoryCommit } from '../../services/history';
import { apiUrl } from '../../services/api';
import { versionNumberGlobals } from '../../services/tooltipImports';
import { errorMessage } from '../../services/http';
import { replaceDraft } from '../../services/save/drafts';
import { useSaveState } from '../../services/save/state';
import { useAuthStore } from '../../stores/auth';
import { useDataStore, type EditorData } from '../../stores/data';
import { useDraftStore } from '../../stores/drafts';
import { Dialog } from '../../ui/Dialog';
import { SkeletonLine, SkeletonRegion } from '../../ui/Skeleton';
import { CommitAuthor } from '../history/CommitAuthor';
import { Body, DiffView, RawBody, diffGlobals } from '../history/DiffView';
import { variantGlobals } from '../history/renderedDiff';
import { When } from '../../ui/When';
import { revertDraft } from '../history/revert';
import { CompendiumChanges, FieldChanges } from '../history/TooltipDiff';
import { itemFor, listName } from '../navigation/catalog';
import { TooltipCompendiumCause } from './CompendiumCause';
import { globalKey, publishedCell, type PendingGlobal } from './globalsPending';
import {
  classifyTooltip,
  localKind,
  reviewGlobals,
  textLanguages,
  type Classification,
} from './kinds';
import { isLane } from './lanes';
import { joinedNote, type PendingTooltip } from './model';
import { newestSave } from './newerSave';
import { LaneDetail, laneSentence } from './TranslationDetail';
import type { Published } from './published';
import { useDelayed } from './useDelayed';
import styles from './Review.module.scss';

const count = new Intl.NumberFormat('en');
const list = (words: string[]) =>
  words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')}, and ${words.at(-1)}`;

/** The text a tooltip shows when its whole English text is an import of another tooltip. */
function importedName(tooltip: Tooltip, data: EditorData | null): string | undefined {
  const match = /^import main from (\d+)\s*$/.exec(tooltip.text.en?.text ?? '');
  if (!match || !data) return undefined;
  const hash = Number(match[1]);
  return data.items[hash]?.name ?? data.bundle.tooltips[hash]?.custom?.name;
}

/** One sentence that answers "what will players see differently?" (spec §6). */
export function Sentence({
  entry,
  published,
  classification,
  onRetry,
}: {
  entry: PendingTooltip;
  published: Published | undefined;
  classification: Classification | undefined;
  onRetry(): void;
}): ReactNode {
  const data = useDataStore((state) => state.data);
  // Published text is only asked for with an API and a signed-in role.
  const compares = useAuthStore((state) => Boolean(apiUrl && state.user?.role));
  const waiting = !classification && (!published || published.status === 'loading');
  const late = useDelayed(
    compares && (waiting || (published?.status === 'ready' && !classification)),
  );
  const pending = entry.part?.pending;
  const noun = entry.part ? entry.part.kind.slice(0, -1) : 'tooltip';
  if (entry.unpublishable)
    return (
      <p className={styles.sentence} data-tone="warn">
        <b>Can&apos;t be published yet.</b> {entry.unpublishable}
      </p>
    );
  if (isLane(entry) && classification) {
    const sentence = laneSentence(entry, classification, data, published);
    if (sentence) return <p className={styles.sentence}>{sentence}</p>;
  }
  switch (classification?.kind) {
    case 'Text changed': {
      const { scope, languages = [] } = classification;
      const where =
        scope === 'both'
          ? ' on the base and the enhanced perk'
          : scope === 'enhanced'
            ? ' on the enhanced perk only'
            : scope === 'base'
              ? ' on the base perk only'
              : '';
      const langs =
        languages.length === 1 && languages[0] === 'en'
          ? ''
          : ` in ${list(languages.map((lang) => languageLabel(lang)))}`;
      return (
        <p className={styles.sentence}>
          <b>Text changed</b>
          {where}
          {langs}.{classification.numbers && ' The stored number values changed.'}
        </p>
      );
    }
    case 'No visible change':
      return (
        <p className={styles.sentence}>
          <b>No visible change.</b>{' '}
          {entry.joined ? 'Its own text stays the same.' : 'Players see the same text as now.'}
          {classification.markupLines
            ? ` Only the markup changed (${count.format(classification.markupLines)} ${classification.markupLines === 1 ? 'line' : 'lines'}).`
            : ''}
        </p>
      );
    case 'Definition changed':
      if (pending && !changesText(entry))
        return (
          <p className={styles.sentence}>
            <b>Definition changed.</b> Its text is the same.
          </p>
        );
      return (
        <p className={styles.sentence}>
          <b>Definition changed.</b> It uses other entries or tooltips, so its output may change
          with them.
        </p>
      );
    case 'New': {
      const source = importedName(entry.tooltip, data);
      return (
        <p className={styles.sentence}>
          <b>New {noun}.</b> Not published before.
          {source ? ` It shows the text of ${source}.` : ''}
        </p>
      );
    }
    case 'Links changed':
      return (
        <p className={styles.sentence}>
          <b>No text change.</b> Only links or identity differ:
        </p>
      );
    case 'Associations changed':
      return (
        <p className={styles.sentence}>
          <b>Associations changed.</b> Its text is the same.
        </p>
      );
    case 'Renamed':
      return (
        <p className={styles.sentence}>
          <b>Renamed {noun}.</b>{' '}
          {changesText(entry)
            ? 'Its text changed too.'
            : 'Tooltips that use it keep showing its text.'}
        </p>
      );
    case 'Removed':
      return (
        <p className={styles.sentence} data-tone="danger">
          <b>Removes this {noun}.</b>{' '}
          {entry.part
            ? 'Tooltips can no longer use it.'
            : entry.derived === 'removed'
              ? 'The perk is no longer in the game, and a maintainer confirmed that in Archive. It and its alias copies leave every output. The text stays saved in Archive.'
              : entry.derived
                ? 'Its English text was cleared. It and its alias copies leave every output. Saved translations stay editable.'
                : 'It and its alias copies leave every output. The saved text stays editable.'}
        </p>
      );
    case 'Restored':
      return (
        <p className={styles.sentence}>
          <b>Brings this tooltip back.</b> It returns to every output.
        </p>
      );
    case 'Leftover':
      return (
        <p className={styles.sentence}>
          <b>Available to republish.</b> Include this tooltip individually for the migration.
        </p>
      );
  }
  if (published?.status === 'error')
    return (
      <p className={styles.sentence} role="alert">
        <b>Couldn&apos;t load the published version.</b>{' '}
        <button type="button" className={styles.textButton} onClick={onRetry}>
          Retry
        </button>
      </p>
    );
  if (published?.status === 'changed')
    return (
      <p className={styles.sentence} role="alert">
        <b>Changed after this list was built.</b> Refresh to review it.
      </p>
    );
  if (published?.status === 'missing')
    return (
      <p className={styles.sentence}>
        <b>No record of the published version.</b> Showing the saved text only.
      </p>
    );
  if (!compares)
    return (
      <p className={styles.sentence}>
        <b>Not compared.</b> Sign in to compare with the published text.
      </p>
    );
  // Not known yet: the sentence's place is kept, and one skeleton line shows after real waiting.
  return (
    <div className={styles.sentence} aria-busy="true">
      {late && (
        <SkeletonRegion>
          <SkeletonLine width={40} />
        </SkeletonRegion>
      )}
    </div>
  );
}

/** A pending global's text differs in some language. */
const changesText = ({ part }: PendingTooltip) =>
  languages.some((lang) => part?.source.before[lang] !== part?.source.after[lang]);

/** Languages a global lists with equal text: a translation became, or stopped being, up to date. */
function sameTextLanguages({ change, languages: cells }: PendingGlobal) {
  return change === 'renamed'
    ? []
    : languages.filter(
        (lang) => lang !== 'en' && cells[lang] && cells[lang].before === cells[lang].after,
      );
}

/** A pending global: the published tooltips that get its new text when it publishes. */
function UpdatedTooltips({ pending }: { pending: PendingGlobal }) {
  const data = useDataStore((state) => state.data);
  const tooltips = useMemo(
    () =>
      pending.affected
        .map((hash) => {
          const item = data ? itemFor(hash, data) : undefined;
          return {
            hash,
            name:
              (item && data && listName(item, data)) ||
              data?.bundle.tooltips[hash]?.custom?.name ||
              `Tooltip ${hash}`,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    [data, pending],
  );
  const repeated = (index: number) =>
    [tooltips[index - 1], tooltips[index + 1]].some(
      (other) => other?.name === tooltips[index]!.name,
    );
  // A refused global's tooltips were not worked out.
  if (!tooltips.length && pending.refusal !== undefined) return null;
  const size = `${count.format(tooltips.length)} ${tooltips.length === 1 ? 'tooltip' : 'tooltips'}`;
  if (!tooltips.length && pending.renameOnly)
    return <p className={styles.note}>Renames it without changing published text.</p>;
  if (!tooltips.length) return <p className={styles.note}>Updates no published tooltip.</p>;
  return (
    <details className={styles.updates}>
      <summary>
        {pending.renameOnly
          ? `Renames it in ${size}; published text stays the same`
          : `Updates ${size}`}
      </summary>
      <ul>
        {tooltips.map(({ hash, name }, index) => (
          <li key={hash}>
            <Link to={`/t/${hash}`}>{name}</Link>
            {repeated(index) && <span className={styles.muted}> · {hash}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Rendered text, plain (New, Removed, Restored), 12 lines then "Show all". */
export function PlainText({
  text,
  lang,
  hash,
  side,
  selected,
  version,
}: {
  text: string;
  lang: Lang;
  hash: number;
  side: 'live' | 'next';
  selected?: ReadonlySet<number>;
  /** The tooltip `text` belongs to. */
  version?: Tooltip;
}) {
  const data = useDataStore((state) => state.data);
  const [all, setAll] = useState(false);
  const { base, enhanced } = useMemo(() => {
    const shared = data?.bundle.globalsPending
      ? reviewGlobals(data, lang, hash, side, selected)
      : diffGlobals(data, {}, lang, hash);
    const globals = versionNumberGlobals(version, lang, text, shared);
    const render = (variant: boolean) => parseMarkup(text, variantGlobals(globals, variant)).lines;
    const base = render(false),
      enhanced = render(true);
    return {
      base,
      enhanced: JSON.stringify(base) === JSON.stringify(enhanced) ? undefined : enhanced,
    };
  }, [data, lang, hash, text, side, selected, version]);
  const cut = (lines: MarkupLine[]) => (all ? lines : lines.slice(0, 12));
  const longest = Math.max(base.length, enhanced?.length ?? 0);
  return (
    <>
      <Columns lang={lang} base={cut(base)} enhanced={enhanced && cut(enhanced)} />
      {longest > 12 && !all && (
        <button type="button" className={styles.textButton} onClick={() => setAll(true)}>
          Show all {count.format(longest)} lines
        </button>
      )}
    </>
  );
}

/** One column, or Base and Enhanced side by side (stacked on a phone) when both are given. */
function Columns({
  lang,
  base,
  enhanced,
  only,
}: {
  lang: Lang;
  base?: ReactNode | MarkupLine[];
  enhanced?: ReactNode | MarkupLine[];
  /** Label a single column (only the enhanced perk changes). */
  only?: string;
}) {
  const body = (content: ReactNode | MarkupLine[]) =>
    Array.isArray(content) ? <Body lines={content as MarkupLine[]} lang={lang} /> : content;
  if (base !== undefined && enhanced !== undefined)
    return (
      <div className={styles.columns}>
        <div>
          <h4>Base</h4>
          {body(base)}
        </div>
        <div>
          <h4>Enhanced</h4>
          {body(enhanced)}
        </div>
      </div>
    );
  const single = base ?? enhanced;
  return (
    <div className={styles.single}>
      {only && <h4>{only}</h4>}
      {single !== undefined && body(single)}
    </div>
  );
}

/** A changed language: the shared diff of the live text and the saved text. */
export function TextChange({
  before,
  after,
  previousLanguage,
  currentLanguage,
  selected,
  versions,
  lang,
  hash,
  side = 'next',
  beforeLabel = 'Live now',
  afterLabel = 'Saved',
  lead,
  raw = false,
}: {
  before: string;
  after: string;
  previousLanguage: Lang;
  currentLanguage: Lang;
  selected?: ReadonlySet<number>;
  /** The tooltip each text belongs to. */
  versions?: { before: Tooltip; after: Tooltip };
  lang: Lang;
  hash: number;
  /** Kept for callers; the diff finds Base and Enhanced changes itself. */
  classification?: Classification | undefined;
  /** What the new text renders with: a translation alone goes live beside the LIVE rest. */
  side?: 'live' | 'next';
  beforeLabel?: ReactNode;
  afterLabel?: ReactNode;
  /** The kind word at the start of the label line. */
  lead?: ReactNode;
  /** The caller supplies authored strings when showing source. */
  raw?: boolean;
}) {
  const data = useDataStore((state) => state.data);
  const globals = useMemo(
    () => (raw ? undefined : reviewGlobals(data, currentLanguage, hash, side, selected)),
    [raw, data, currentLanguage, hash, side, selected],
  );
  const previous = useMemo(
    () =>
      // English beside a translation has its own numbers.
      !raw && ((data?.bundle.globalsPending && hash >= 0) || previousLanguage !== currentLanguage)
        ? reviewGlobals(data, previousLanguage, hash, 'live')
        : undefined,
    [raw, data, previousLanguage, currentLanguage, hash],
  );
  return (
    <div className={styles.diffBody}>
      <DiffView
        before={before}
        after={after}
        lang={lang}
        hash={hash}
        globals={globals}
        previous={previous}
        beforeVersion={versions?.before}
        afterVersion={versions?.after}
        beforeLabel={beforeLabel}
        afterLabel={afterLabel}
        lead={lead}
        mode={raw ? 'raw' : 'rendered'}
        toggle={false}
      />
    </div>
  );
}

/** Source lines that changed: the shared raw diff (line numbers, whole markup tokens). */
export function RawMarkup({ before, after }: { before: string; after: string }) {
  return <RawBody before={before} after={after} />;
}

/**
 * Added, removed, re-kinded, or reordered associated tooltips in the shared diff: one line per
 * entry, in order, with its name and kind ("(none)" when empty). Targets that share a name carry
 * their hash, so swapping them still shows.
 */
function AssociationChanges({
  before,
  current,
  afterLabel,
}: {
  before: Tooltip;
  current: Tooltip;
  afterLabel: ReactNode;
}) {
  const data = useDataStore((state) => state.data);
  if (JSON.stringify(before.associated) === JSON.stringify(current.associated)) return null;
  const entries = [...before.associated, ...current.associated].map(({ hash, kind }) => {
    const target = data ? resolveAlias(hash, data.aliases) : hash;
    return { target, kind, name: (data && itemFor(target, data)?.name) ?? `Tooltip ${target}` };
  });
  const lines = (side: typeof entries) =>
    side
      .map(({ target, kind, name }) => {
        const shared = entries.some((entry) => entry.name === name && entry.target !== target);
        return `${name}${shared ? ` (${target})` : ''} · ${associationKindLabels.en[kind]}`;
      })
      .join('\n') || '(none)';
  const split = before.associated.length;
  return (
    <section aria-label="Associated tooltips comparison" className={styles.diffBody}>
      <DiffView
        before={lines(entries.slice(0, split))}
        after={lines(entries.slice(split))}
        lang="en"
        hash={current.hash}
        beforeLabel="Live now"
        afterLabel={afterLabel}
        lead={<b className={styles.kind}>Associated tooltips</b>}
        mode="raw"
        toggle={false}
      />
    </section>
  );
}

/** The open change: one sentence, who saved it, and only the evidence its kind needs. */
export const ReviewDetail = memo(function ReviewDetail(props: Parameters<typeof WholeDetail>[0]) {
  const { entry } = props;
  return isLane(entry) ? <LaneDetail {...props} entry={entry} /> : <WholeDetail {...props} />;
});

function WholeDetail({
  entry,
  published,
  classification: listedClassification,
  selected,
  raw,
  onRetry,
}: {
  entry: PendingTooltip;
  published: Published | undefined;
  classification: Classification | undefined;
  selected?: ReadonlySet<number>;
  /** Raw markup on (R). */
  raw: boolean;
  onRetry(): void;
}) {
  const user = useAuthStore((state) => state.user);
  const data = useDataStore((state) => state.data);
  const [saved, setSaved] = useState<HistoryCommit | null>();
  const pending = entry.part?.pending;
  // The last saver, for the open change only. Its line is reserved, so nothing moves when it
  // arrives, and it never blocks the rest. A save newer than the text shown brings its text along:
  // the name never stands beside another text.
  const text = useMemo(() => stableStringify(entry.tooltip), [entry.tooltip]);
  useEffect(() => {
    setSaved(undefined);
    if (!user?.role || pending) return;
    const controller = new AbortController();
    void newestSave(entry.tooltip.hash, entry.name, controller.signal)
      .catch(() => null)
      .then((newest) => {
        if (!controller.signal.aborted) setSaved(newest);
      });
    return () => controller.abort();
  }, [entry.tooltip.hash, entry.name, text, pending, user]);
  const live = published?.status === 'ready' ? published.tooltip : undefined;
  const comparison = useMemo(
    () =>
      data &&
      live &&
      selected &&
      !entry.part &&
      !localKind(entry) &&
      data.bundle.globalsPending?.some(({ id, refusal }) => !refusal && selected.has(globalKey(id)))
        ? { data, live, tooltip: entry.tooltip, selected }
        : undefined,
    [data, live, selected, entry],
  );
  const [mixed, setMixed] = useState<{
    comparison: NonNullable<typeof comparison>;
    classification: Classification | undefined;
  }>();
  useEffect(() => {
    if (!comparison) return;
    let active = true;
    const { data, live, tooltip, selected } = comparison;
    void classifyTooltip(data, live, tooltip, selected).then((classification) => {
      if (active) setMixed({ comparison, classification });
    });
    return () => {
      active = false;
    };
  }, [comparison]);
  const classification = comparison
    ? mixed?.comparison === comparison
      ? mixed.classification
      : undefined
    : listedClassification;
  const kind = classification?.kind;
  const saverLine =
    user?.role && !pending ? (
      <p className={styles.savedBy}>
        {saved && (
          <>
            Saved by <CommitAuthor entry={saved} />
          </>
        )}
      </p>
    ) : null;
  // The text a reader judges when there is no comparison: the saved text, plain.
  const savedText = (tooltip: Tooltip, side: 'live' | 'next' = 'next') =>
    Object.keys(tooltip.text).length
      ? (Object.entries(tooltip.text) as [Lang, { text: string }][])
          .filter(([, value]) => value?.text)
          .map(([lang, value], _, all) => {
            const cell = data?.bundle.globalsPending
              ? publishedCell(data, tooltip, lang, side, selected)
              : { text: value.text, language: lang };
            return (
              <section key={lang} lang={lang} aria-label={`${languageLabel(lang)} comparison`}>
                {(all.length > 1 || lang !== 'en') && <h4>{languageLabel(lang)}</h4>}
                <PlainText
                  text={cell.text}
                  lang={cell.language}
                  hash={entry.tooltip.hash}
                  side={side}
                  selected={selected}
                  version={tooltip}
                />
              </section>
            );
          })
      : null;
  let evidence: ReactNode = null;
  // The diff carries its own label line, kind word, and Raw view (R replaces the rendered body).
  const diffEvidence =
    !!live &&
    (kind === 'Text changed' ||
      kind === 'Renamed' ||
      kind === 'No visible change' ||
      (kind === 'On hold' && !!pending));
  const savedLabel = saved ? (
    <>
      Saved <When value={saved.date} /> · {saved.login ?? saved.author ?? 'Unknown author'}
    </>
  ) : (
    'Saved'
  );
  const part = entry.part;
  const rawSource = (side: 'before' | 'after', lang: Lang) =>
    part
      ? (part.source[side][lang] ?? '')
      : ((side === 'before' ? live : entry.tooltip)?.text[lang]?.text ?? '');
  const sourceReady = !!part || live !== undefined;
  const rawLanguages =
    raw && sourceReady
      ? languages.filter((lang) => rawSource('before', lang) !== rawSource('after', lang))
      : [];
  const effectiveLanguages =
    classification?.languages ?? (live ? textLanguages(live, entry.tooltip) : []);
  const languageSignal = effectiveLanguages.some((lang) => lang !== 'en')
    ? ` in ${list(effectiveLanguages.map((lang) => languageLabel(lang)))}`
    : '';
  const comparisons =
    diffEvidence && live
      ? (raw ? rawLanguages : effectiveLanguages).flatMap((lang) => {
          const before = raw
            ? { text: rawSource('before', lang), language: lang }
            : publishedCell(data, live, lang, 'live');
          const after = raw
            ? { text: rawSource('after', lang), language: lang }
            : publishedCell(data, entry.tooltip, lang, 'next', selected);
          // A dormant translation is visible in Raw. Equal fallback text has no
          // rendered evidence to show for that language.
          return !raw &&
            before.language !== lang &&
            after.language !== lang &&
            before.text === after.text
            ? []
            : [{ lang, before, after }];
        })
      : [];
  const showKindInDiff = kind === 'Text changed' && comparisons.length > 0;
  const rawEvidence = raw && !diffEvidence && rawLanguages.length > 0 && (
    <div className={styles.rawBlock} aria-label="Raw markup">
      {rawLanguages.map((lang) => (
        <div key={lang}>
          {(rawLanguages.length > 1 || lang !== 'en') && <h4>{languageLabel(lang)}</h4>}
          <RawMarkup before={rawSource('before', lang)} after={rawSource('after', lang)} />
        </div>
      ))}
    </div>
  );
  if (diffEvidence) {
    evidence = comparisons.map(({ lang, before, after }, index) => {
      return (
        <section key={lang} lang={lang} aria-label={`${languageLabel(lang)} comparison`}>
          {(comparisons.length > 1 || lang !== 'en') && <h4>{languageLabel(lang)}</h4>}
          <TextChange
            before={before.text}
            after={after.text}
            previousLanguage={before.language}
            currentLanguage={after.language}
            versions={{ before: live, after: entry.tooltip }}
            selected={selected}
            lang={lang}
            hash={entry.tooltip.hash}
            afterLabel={pending ? 'Saved' : savedLabel}
            raw={raw}
            lead={
              index === 0 &&
              showKindInDiff && <b className={styles.kind}>Text changed{languageSignal}</b>
            }
          />
        </section>
      );
    });
  } else if (kind === 'Links changed' && live)
    evidence = (
      <div className={styles.links}>
        <CompendiumChanges before={live} current={entry.tooltip} />
        <FieldChanges
          before={live}
          current={entry.tooltip}
          item={data ? itemFor(entry.tooltip.hash, data) : undefined}
          associations={false}
        />
        {rawEvidence}
      </div>
    );
  else if (raw && sourceReady) evidence = rawEvidence;
  else if (kind === 'Removed') evidence = savedText(live ?? entry.tooltip, 'live');
  else if (kind === 'Definition changed') evidence = savedText(entry.tooltip);
  else if (kind === 'New' || kind === 'Restored' || kind === 'On hold' || !kind) {
    // Unknown (loading, failed, signed out): the saved text renders plain so it can be judged.
    if (kind || published?.status !== 'loading') evidence = savedText(entry.tooltip);
  }
  // English text that changed, or is new to players, shows with the Compendium cell behind it, once
  // it is known whether the published version holds a copy.
  const unrecorded = published?.status === 'missing';
  const showsCause =
    !part &&
    (live !== undefined || unrecorded) &&
    (kind === 'Text changed'
      ? !!classification?.languages?.includes('en')
      : kind === 'New' || kind === 'Restored' || kind === 'On hold' || (!kind && unrecorded));
  return (
    <section aria-label="Selected change" className={styles.detail}>
      {!showKindInDiff && (
        <Sentence
          entry={entry}
          published={published}
          classification={classification}
          onRetry={onRetry}
        />
      )}
      {showKindInDiff && classification?.numbers && (
        <p className={styles.note}>The stored number values changed.</p>
      )}
      {pending && (
        <>
          {sameTextLanguages(pending).length > 0 && (
            <p className={styles.note}>
              {list(sameTextLanguages(pending).map((lang) => languageLabel(lang)))} keeps its text,
              but tooltips may switch between it and English.
            </p>
          )}
          <UpdatedTooltips pending={pending} />
        </>
      )}
      {!diffEvidence && saverLine}
      {entry.joined && data && <p className={styles.note}>{joinedNote(entry, data)}</p>}
      {entry.inactiveAliases?.length ? (
        <p className={styles.note}>
          Publishing this also applies the saved inactive decisions for alias hashes{' '}
          {entry.inactiveAliases.join(', ')}.
        </p>
      ) : null}
      <div className={styles.evidence} data-global={pending ? '' : undefined}>
        {evidence}
        {live && kind !== 'Removed' && (
          <AssociationChanges
            before={live}
            current={entry.tooltip}
            afterLabel={pending ? 'Saved' : savedLabel}
          />
        )}
        {showsCause && <TooltipCompendiumCause before={live} current={entry.tooltip} />}
      </div>
      {raw && sourceReady && !rawLanguages.length && (
        <p className={styles.note}>Markup unchanged.</p>
      )}
    </section>
  );
}

/**
 * "Restore live text as draft": loads the published text into a local draft after a confirm.
 * Nothing is saved or published.
 */
export function RestoreLive({
  entry,
  name = entry.name,
  published,
  className,
  onDone,
}: {
  entry: PendingTooltip;
  /** The tooltip whose draft will be replaced. */
  name?: string;
  published: Published | undefined;
  className?: string;
  onDone(message: string): void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string>();
  const user = useAuthStore((state) => state.user);
  const draft = useDraftStore((state) => state.drafts[entry.tooltip.hash]);
  const hydrated = useDraftStore((state) => state.hydrated);
  const locked = useSaveState((state) => state.locked);
  const live = published?.status === 'ready' ? published.tooltip : null;
  if (!user?.role) return null;
  const canLoad =
    (user.role !== 'translator' || !!user.languages?.length) && hydrated && !locked && !!live;
  function load() {
    const currentUser = useAuthStore.getState().user;
    const state = useDraftStore.getState();
    if (
      !currentUser?.role ||
      (currentUser.role === 'translator' && !currentUser.languages?.length) ||
      !state.hydrated ||
      useSaveState.getState().locked ||
      !live
    )
      return;
    try {
      const saved = useDataStore.getState().data?.bundle.tooltips[entry.tooltip.hash];
      if (!saved) throw new Error('The saved tooltip is no longer available.');
      const existing = state.drafts[saved.hash];
      // Rebase only the fields this restore replaces; retain the old merge base
      // for any other local changes, including changes outside translator access.
      const base = revertDraft(existing?.base ?? saved, saved, currentUser);
      replaceDraft(
        base,
        revertDraft(existing?.next ?? saved, live, currentUser, undefined, true),
        true,
      );
      setConfirm(false);
      onDone(
        'Live text loaded as a local draft. Review it in the editor; nothing was saved or published.',
      );
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={!canLoad}
        title={live ? undefined : 'There is no published text to restore.'}
        onClick={() => {
          setError(undefined);
          setConfirm(true);
        }}
      >
        Restore live text as draft
      </button>
      {confirm && (
        <Dialog
          title="Restore live text as draft"
          compact
          onClose={() => setConfirm(false)}
          footer={
            <>
              <button type="button" disabled={!canLoad} onClick={load}>
                Restore as draft
              </button>
              <button type="button" onClick={() => setConfirm(false)}>
                Cancel
              </button>
            </>
          }
        >
          <p>
            This replaces {draft ? 'the existing local draft' : 'the editor content'} for {name}{' '}
            with the live text. It does not save or publish.
          </p>
          {user.role === 'translator' && (
            <p>Only your assigned translation languages will be loaded.</p>
          )}
          {error && <p role="alert">{error}</p>}
        </Dialog>
      )}
    </>
  );
}
