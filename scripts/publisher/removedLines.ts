import {
  activeAliases,
  exportsOf,
  globalsInPlaceLibraryText,
  isMovedInactive,
  languages,
  lineKey,
  linePast,
  lineReaders,
  removedLinesPath,
  removedLinesSchema,
  resolveAlias,
  selectedInactiveMoves,
  translationTooOld,
  withKeptDefinitions,
  withRemovedLines,
  withTranslationAge,
  type Aliases,
  type GlobalRecord,
  type GlobalsInPlaceOptions,
  type InactiveMoves,
  type Lang,
  type LineReaders,
  type LineView,
  type RemovedLine,
  type Tooltip,
} from '../../packages/core/src/index.js';
import { showcaseTooltipHash } from '../../packages/core/src/markup/showcase.js';
import type { LegacyInput } from '../../packages/export/src/index.js';
import type { Tree } from './git.js';
import type { Publisher } from './publisher.js';

/** What a publish does, and the moment that judges it, where the translation age rule is on. */
export interface AgeScope {
  at: number;
  /** The selected tooltips as this publish leaves them, without the ones it removes. */
  documents: readonly Tooltip[];
  removed?: readonly number[];
  aliases: Aliases;
  /** Only this language is published. */
  language?: Lang;
}

/** The rule's view of a publish: a tooltip that leaves the game or was cleared is `removed`. */
export function ageScope(
  {
    documents,
    aliases,
    moves,
  }: { documents: readonly Tooltip[]; aliases: Aliases; moves: InactiveMoves },
  at: number,
): AgeScope {
  const selected = selectedInactiveMoves(
    moves,
    documents.map(({ hash }) => hash),
    aliases,
  );
  const inactive = ({ hash }: Tooltip) => isMovedInactive(hash, selected);
  return {
    at,
    documents: documents.filter((document) => document.hash !== showcaseTooltipHash && !inactive(document)),
    removed: documents.filter(inactive).map(({ hash }) => hash),
    aliases: activeAliases(aliases, selected),
  };
}

/** The selected tooltips as the files get them. Their published sources stay as authored. */
export const releasedDocuments = (
  { age }: { age?: { lines: readonly RemovedLine[] } },
  documents: Tooltip[],
): Tooltip[] => (age ? documents.map((document) => withRemovedLines(document, age.lines)) : documents);

export function recordRemovedLines(pub: Publisher, tree: Tree, lines: readonly RemovedLine[]) {
  if (!lines.length && !tree[removedLinesPath]) return;
  tree[removedLinesPath] = pub.git.writeBlob(removedLinesFile(pub, lines));
}
export const removedLinesFile = (pub: Publisher, lines: readonly RemovedLine[]) =>
  `${JSON.stringify(
    removedLinesSchema.parse({ version: 1, destination: pub.options.liveBranch, lines }),
    null,
    2,
  )}\n`;

export function removedLinesAt(pub: Publisher, tree: Tree): RemovedLine[] {
  if (!tree[removedLinesPath]) return [];
  const record = removedLinesSchema.parse(pub.read(tree, removedLinesPath));
  if (record.destination !== pub.options.liveBranch)
    throw new Error('The removed lines belong to another LIVE branch.');
  return record.lines;
}

const liveCell = (live: LegacyInput, hash: number, lang: Lang) => {
  const row = live.perks[hash];
  return row && 'editor' in row ? row.editor[lang] : undefined;
};
/** Whether apps show a tooltip in its own language now. */
export const publishedIn = (live: LegacyInput, hash: number, lang: Lang) => {
  const cell = liveCell(live, hash, lang);
  return !!cell && !cell.englishFallback;
};
export const liveCanonical = (live: LegacyInput, hash: number) => {
  const row = live.perks[hash];
  return row && 'aliasOf' in row ? row.aliasOf : hash;
};

/** What a number shows after a publish: it moves only together with the tooltip it moves to. */
const releasedCanonical = (
  live: LegacyInput,
  drafts: ReadonlyMap<number, Tooltip>,
  aliases: Aliases,
  hash: number,
) => {
  const canonical = resolveAlias(hash, aliases);
  return drafts.has(canonical) || !live.perks[hash] ? canonical : liveCanonical(live, hash);
};

/** The sources of the age rule: the selected drafts, and what is published of every other one. */
export function ageOptions(
  options: GlobalsInPlaceOptions,
  live: LegacyInput,
  published: (hash: number) => Tooltip | undefined,
  lines: readonly RemovedLine[],
  scope: AgeScope,
  replaces?: (kind: keyof GlobalsInPlaceOptions['definitions'], name: string) => boolean,
  testNativeBaseEnhanced = false,
) {
  const drafts = new Map(scope.documents.map((document) => [document.hash, document]));
  const gone = new Set(scope.removed);
  const sources = new Map<number, ReturnType<Parameters<typeof withTranslationAge>[1]['source']>>();
  const released = (document: Tooltip) => withRemovedLines(document, lines);
  return withTranslationAge(
    { ...options, definitions: withKeptDefinitions(options.definitions, lines), released },
    {
      at: scope.at,
      replaces,
      exportOptions: { testNativeBaseEnhanced },
      source: (hash) => {
        if (sources.has(hash)) return sources.get(hash);
        const canonical = releasedCanonical(live, drafts, scope.aliases, hash);
        const draft = drafts.get(canonical);
        const document = draft ?? (gone.has(canonical) ? undefined : published(canonical));
        const source = document && {
          document: released(document),
          ...(!draft && { published: (lang: Lang) => publishedIn(live, canonical, lang) }),
        };
        sources.set(hash, source);
        return source;
      },
    },
  );
}

export interface LinePlanInput {
  live: LegacyInput;
  /** One published source, and all of them. Only a removed line needs them all. */
  source: (hash: number) => Tooltip | undefined;
  documents: () => readonly Tooltip[];
  scope: AgeScope;
  /** The shared texts as published, and as this publish leaves them. */
  before: GlobalsInPlaceOptions;
  after: GlobalsInPlaceOptions;
  selected: readonly GlobalRecord[];
  previous: ReadonlyMap<string, GlobalRecord>;
  current: readonly GlobalRecord[];
  lines: readonly RemovedLine[];
  /** Older published secondary text that was filled from a shared text. */
  historical: () => readonly { hash: number; lang: Lang; kind: string; name: string }[];
  testNativeBaseEnhanced?: boolean;
}
export interface LinePlan {
  lines: RemovedLine[];
  /** Lines that English has again. They hold until the selected texts replace what is out. */
  restored: RemovedLine[];
  /**
   * Tooltips, selected ones too, that read a line this publish takes from their language, and the
   * tooltip that kept it.
   */
  refill: number[];
  /** Why a selected shared text, or a selected tooltip, cannot be published. */
  sharedIssue?: string;
  tooltipIssues: Map<number, string>;
}
type Candidate = RemovedLine & {
  origin: 'pending' | 'english' | 'translation' | 'gone';
  /** Removed in some languages only: what the other ones still have. */
  others?: RemovedLine['kept'];
};

/** Rows 1 to 17 of the removed-line table, from one view of now and one of after this publish. */
export function planLines(input: LinePlanInput): LinePlan {
  const { live, scope, lines, selected, previous } = input;
  const at = new Date(scope.at).toISOString();
  const drafts = new Map(scope.documents.map((document) => [document.hash, document]));
  const gone = new Set(scope.removed);
  const scoped = scope.language ? [scope.language] : languages;
  const translations = scoped.filter((lang) => lang !== 'en');
  const label = (hash: number) =>
    live.perks[hash]?.name || drafts.get(hash)?.custom?.name || String(hash);

  const candidates: Candidate[] = [];
  const back: RemovedLine[] = [];
  const taken = new Set(
    input.current.flatMap((entry) =>
      entry.tombstone || !entry.definitions.en ? [] : [`${entry.kind}/${entry.name}`],
    ),
  );
  for (const line of lines) {
    const restored =
      line.kind === 'tooltip'
        ? Object.hasOwn(exportsOf(drafts.get(line.hash)?.text.en?.text), line.name) ||
          gone.has(line.hash)
        : taken.has(`${line.kind}/${line.name}`) ||
          input.current.some(({ id, tombstone, definitions }) =>
            id === line.id && !tombstone && !!definitions.en,
          );
    if (restored) back.push(line);
    else candidates.push({ ...line, kept: { ...line.kept }, origin: 'pending' });
  }
  const known = new Set(candidates.map(lineKey));
  for (const entry of selected) {
    const old = previous.get(entry.id);
    if (!old || old.tombstone || known.has(entry.id)) continue;
    const english = !!old.definitions.en && (!!entry.tombstone || !entry.definitions.en);
    const kept: RemovedLine['kept'] = {};
    for (const lang of translations) {
      const definition = old.definitions[lang];
      if (
        definition &&
        (english || !entry.definitions[lang]) &&
        !translationTooOld(old.definitions.en, definition.sourceUpdatedAt, scope.at)
      )
        kept[lang] = definition.body;
    }
    if (english || Object.keys(kept).length)
      candidates.push({
        kind: entry.kind, id: entry.id, name: old.name, removedAt: at, kept,
        origin: english ? 'english' : 'translation',
      });
  }
  for (const hash of [...drafts.keys(), ...gone]) {
    const source = input.source(hash);
    if (!source) continue;
    const old = withRemovedLines(source, lines);
    const draft = drafts.get(hash);
    const names = new Set(Object.values(old.text).flatMap(({ text }) => Object.keys(exportsOf(text))));
    if (!draft) names.add('main');
    for (const name of names) {
      if (known.has(`${hash}/${name}`)) continue;
      const has = (document: Tooltip | undefined, lang: Lang) =>
        Object.hasOwn(exportsOf(document?.text[lang]?.text), name);
      const english = has(old, 'en') && !has(draft, 'en');
      const kept: RemovedLine['kept'] = {};
      const others: RemovedLine['kept'] = {};
      for (const lang of translations)
        if (has(old, lang) && (!draft || english || !has(draft, lang)))
          kept[lang] = exportsOf(old.text[lang]!.text)[name];
      if (draft && !english)
        for (const lang of languages)
          if (has(draft, lang)) others[lang] = exportsOf(draft.text[lang]!.text)[name];
      if (!draft || english || Object.keys(kept).length)
        candidates.push({
          kind: 'tooltip', hash, name, removedAt: at, kept, others,
          origin: !draft ? 'gone' : english ? 'english' : 'translation',
        });
    }
  }
  if (!candidates.length) return { lines: [], restored: back, refill: [], tooltipIssues: new Map() };

  const published = new Map(input.documents().map((document) => [document.hash, document]));
  const historical = input.historical();
  const texts = candidates.map((line) => ({
    ...line,
    text: {
      ...(line.kind !== 'tooltip' && {
        en: previous.get(line.id)?.definitions.en?.body ?? 'x',
      }),
      ...line.kept,
    },
  }));
  const hashes = [...new Set([...published.keys(), ...drafts.keys()])].filter(
    (hash) => globalsInPlaceLibraryText(hash) === undefined,
  );
  const afterHashes = hashes.filter((hash) => !gone.has(hash));
  const afterCanonical = (hash: number) => releasedCanonical(live, drafts, scope.aliases, hash);
  const cell = (document: Tooltip | undefined, hash: number, lang: Lang, older: boolean) => {
    const text = document?.text[lang]?.text;
    if (text === undefined) return undefined;
    const main = text.replace(/\r/g, '');
    const row = older ? liveCell(live, hash, lang) : undefined;
    return {
      main,
      secondary:
        row && !row.englishFallback && row.secondary !== row.main ? row.secondary : main,
    };
  };
  const memo = <T>(read: (hash: number, lang: Lang) => T) => {
    const values = new Map<string, T>();
    return (hash: number, lang: Lang) => {
      const key = `${hash}/${lang}`;
      if (!values.has(key)) values.set(key, read(hash, lang));
      return values.get(key)!;
    };
  };
  const readers = (
    view: Pick<LineView, 'cell' | 'canonical' | 'hashes' | 'definitions'>,
    counts: (hash: number, lang: Lang) => boolean,
  ) => {
    const found = lineReaders({ ...view, cell: memo(view.cell) }, texts, scoped);
    // The filled older text no longer names the shared text it was filled from.
    for (const use of historical) {
      const line = texts.find(
        ({ kind, name }) => kind === use.kind && name === use.name,
      );
      if (!line || !scoped.includes(use.lang) || !counts(use.hash, use.lang)) continue;
      const entry = (found.get(lineKey(line))![use.lang] ??= { tooltips: [], shared: [] });
      if (!entry.tooltips.includes(use.hash)) entry.tooltips.push(use.hash);
    }
    return found;
  };
  const beforeDefinitions = withKeptDefinitions(input.before.definitions, lines);
  const beforeDocument = new Map(
    hashes.flatMap((hash) => {
      const document = published.get(hash);
      return document ? [[hash, withRemovedLines(document, lines)] as const] : [];
    }),
  );
  const isPublished = (hash: number, lang: Lang) => publishedIn(live, hash, lang);
  const now = readers(
    {
      hashes,
      canonical: (hash) => liveCanonical(live, hash),
      cell: (hash, lang) =>
        isPublished(hash, lang) ? cell(beforeDocument.get(hash), hash, lang, true) : undefined,
      definitions: beforeDefinitions,
    },
    isPublished,
  );

  const chosen = new Set([...drafts.keys(), ...gone]);
  const changed = new Set(selected.map(({ id }) => id));
  const changedNames = new Set(selected.flatMap(({ id, name }) => [name, previous.get(id)?.name]));
  const uses = (found: LineReaders | undefined) =>
    !!found && found.tooltips.length + found.shared.length > 0;
  /** Its source, or a published reader of it, is part of this publish. */
  const touched = (line: Candidate, lang: Lang) => {
    if (line.kind === 'tooltip' ? drafts.has(line.hash) : changed.has(line.id)) return true;
    const found = now.get(lineKey(line))?.[lang];
    return (
      !!found &&
      (found.tooltips.some((hash) => chosen.has(hash)) ||
        found.shared.some((name) => changedNames.has(name)))
    );
  };
  const replaced = new Set(selected.map((entry) => `${entry.kind}/${entry.name}`));
  /** A draft without the language at all still shows who needs its line. */
  const heldDraft = (document: Tooltip) => {
    let text = document.text;
    for (const line of candidates)
      if (line.kind === 'tooltip' && line.hash === document.hash)
        for (const lang of Object.keys(line.kept) as Lang[])
          if (!text[lang])
            text = {
              ...text,
              [lang]: { ...published.get(line.hash)!.text[lang]!, text: '', sourceUpdatedAt: document.text.en?.updatedAt },
            };
    return text === document.text ? document : { ...document, text };
  };
  let after: ReturnType<typeof readers>;
  for (;;) {
    const view = candidates.map((line) =>
      line.others ? { ...line, kept: { ...line.others, ...line.kept } } : line,
    );
    const options = ageOptions(
      input.after,
      live,
      (hash) => published.get(hash),
      view,
      { ...scope, documents: scope.documents.map(heldDraft) },
      (kind, name) => replaced.has(`${kind}/${name}`),
      input.testNativeBaseEnhanced,
    );
    const document = (hash: number) => drafts.get(hash) ?? published.get(hash);
    const translated = memo((hash, lang) =>
      lang === 'en' ? !!document(hash)?.text.en : options.translated(hash, lang),
    );
    after = readers(
      {
        hashes: afterHashes,
        canonical: afterCanonical,
        cell: (hash, lang) => {
          const source = document(hash);
          return source && translated(hash, lang)
            ? cell(withRemovedLines(heldDraft(source), view), hash, lang, !drafts.has(hash))
            : undefined;
        },
        definitions: options.definitions,
      },
      (hash, lang) => !chosen.has(hash) && isPublished(hash, lang) && translated(hash, lang),
    );
    let retired = false;
    for (const line of candidates)
      for (const lang of Object.keys(line.kept) as Lang[]) {
        if (!scoped.includes(lang)) continue;
        if (
          uses(after.get(lineKey(line))?.[lang]) &&
          !(line.origin === 'pending' && linePast(line, scope.at) && touched(line, lang))
        )
          continue;
        delete line.kept[lang];
        retired = true;
      }
    if (!retired) break;
  }

  const plan: LinePlan = { lines: [], restored: back, refill: [], tooltipIssues: new Map() };
  const refuse = (line: Candidate, issue: string) => {
    if (line.kind === 'tooltip') {
      if (!plan.tooltipIssues.has(line.hash)) plan.tooltipIssues.set(line.hash, issue);
    } else plan.sharedIssue ??= issue;
  };
  for (const line of candidates) {
    const found = after.get(lineKey(line))!;
    const name =
      line.kind !== 'tooltip'
        ? line.name
        : line.name === 'main'
          ? `tooltip ${label(line.hash)}`
          : `${line.name} of tooltip ${label(line.hash)}`;
    for (const lang of scoped) {
      const readers = found[lang];
      const held = lang === 'en' ? line.origin !== 'translation' : lang in line.kept;
      if (!readers || !held) continue;
      // A kept line needs the text of its own tooltip in that language to stand in.
      const homeless =
        line.kind === 'tooltip' &&
        lang !== 'en' &&
        chosen.has(line.hash) &&
        !drafts.get(line.hash)?.text[lang];
      if (line.origin === 'pending' && !homeless) continue;
      if (line.origin === 'english' && lang !== 'en' && !homeless) continue;
      const tooltips = readers.tooltips.filter(
        (hash) => line.kind !== 'tooltip' || hash !== line.hash,
      );
      const names = [...tooltips.map((hash) => `tooltip ${label(hash)}`), ...readers.shared];
      if (!names.length) continue;
      const list = names.slice(0, 5).join(', ') + (names.length > 5 ? `, and ${names.length - 5} more` : '');
      const language = lang === 'en' ? '' : ` in ${lang}`;
      refuse(
        line,
        `${list[0]!.toUpperCase()}${list.slice(1)} still ${names.length > 1 ? 'use' : 'uses'} ${name}${language}.`,
      );
    }
  }

  // A removed line gains no reader, whatever text or alias would bring it one.
  const pending = candidates.filter(({ origin }) => origin === 'pending');
  if (pending.length) {
    const authored = (
      document: (hash: number) => Tooltip | undefined,
      canonical: (hash: number) => number,
      among: Iterable<number>,
      definitions: GlobalsInPlaceOptions['definitions'],
      older: (hash: number) => boolean,
    ) =>
      lineReaders(
        {
          hashes: among,
          canonical,
          cell: memo((hash, lang) => cell(document(hash), hash, lang, older(hash))),
          definitions,
        },
        texts.filter(({ origin }) => origin === 'pending'),
        scoped,
      );
    const had = authored(
      (hash) => published.get(hash),
      (hash) => liveCanonical(live, hash),
      hashes,
      beforeDefinitions,
      () => true,
    );
    const has = authored(
      (hash) => drafts.get(hash) ?? published.get(hash),
      afterCanonical,
      afterHashes,
      withKeptDefinitions(input.after.definitions, pending),
      (hash) => !drafts.has(hash),
    );
    for (const line of pending)
      for (const lang of scoped) {
        const old = had.get(lineKey(line))![lang];
        const next = has.get(lineKey(line))![lang];
        const hash = next?.tooltips.find((hash) => !old?.tooltips.includes(hash));
        if (hash !== undefined)
          plan.tooltipIssues.set(
            drafts.has(hash) ? hash : [...drafts.keys()][0] ?? hash,
            `Tooltip ${label(hash)}${lang === 'en' ? '' : ` (${lang})`} uses ${line.name}, which was removed in English. Remove it from the text.`,
          );
        const shared = next?.shared.find((name) => !old?.shared.includes(name));
        if (shared !== undefined)
          plan.sharedIssue ??= `${shared}${lang === 'en' ? '' : ` (${lang})`} uses ${line.name}, which was removed in English. Remove it from the text.`;
      }
  }

  const refill = new Set<number>();
  const stored = new Set(
    lines.flatMap((line) => Object.keys(line.kept).map((lang) => `${lineKey(line)}/${lang}`)),
  );
  for (const line of candidates) {
    if (line.origin === 'translation' || line.origin === 'gone') continue;
    for (const lang of translations) {
      if (lang in line.kept) continue;
      const readers = now.get(lineKey(line))![lang]?.tooltips ?? [];
      for (const hash of readers) refill.add(hash);
      if (line.kind === 'tooltip' && stored.has(`${lineKey(line)}/${lang}`)) refill.add(line.hash);
    }
    const record: Partial<Candidate> = { ...line };
    delete record.origin;
    delete record.others;
    plan.lines.push(record as RemovedLine);
  }
  plan.refill = [...refill];
  return plan;
}
