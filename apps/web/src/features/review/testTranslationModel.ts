/**
 * A slow and simple second reading of the 90-day rule and the removed-line table, for tests only.
 * It works on what a text says, not on markup, and shares no code with the publisher, the site, or
 * `lineReaders`. It answers what a publish puts out, and what it must refuse.
 */
export type Language = 'en' | 'de' | 'fr';
export const translations = ['de', 'fr'] as const;
export type Shared = 'Beta' | 'Barrier' | 'Note';
export type Name = 'Info' | 'Own';
export type Use = { shared: Shared } | { from: number; name: Name | 'main' };
export interface Block {
  name: Name;
  hidden: boolean;
  word: string;
  uses: Use[];
}
export interface Cell {
  words: string[];
  uses: Use[];
  blocks: Block[];
  /** The English version that this text is, or was made for. */
  version: number;
}
export interface Source {
  cells: Partial<Record<Language, Cell>>;
  /** When each English version was replaced. */
  replaced: number[];
}
export interface Line {
  source: number | Shared;
  name: string;
  removedAt: number;
  kept: Partial<Record<Language, Block>>;
}
export interface State {
  tooltips: Map<number, Source>;
  /** "142 de" while the files hold that tooltip in German. */
  shown: Set<string>;
  shared: Map<Shared, Source>;
  lines: Line[];
  /** What the number 999 shows. */
  alias: number;
}
export interface Publish {
  at: number;
  tooltips: Map<number, Source>;
  /** null for a removal in English. */
  shared: Map<Shared, Source | null>;
  languages: readonly Language[];
  alias: number;
  /** Texts that are out already, and get the name of a removed one with this publish. */
  taking?: ReadonlySet<Shared>;
  /** Saved and scheduled English texts, published or not. They protect a shared text as well. */
  saved?: readonly { by: number | Shared; uses: readonly Use[] }[];
}

export type Refusal = { name: string; by: (number | string)[]; lang: Language };

const ninetyDays = 90 * 24 * 60 * 60 * 1000;
const keyOf = (line: Pick<Line, 'source' | 'name'>) =>
  typeof line.source === 'number' ? `${line.source}/${line.name}` : line.source;
const english = (source: Source | undefined) => source?.cells.en;
const blockOf = (cell: Cell | undefined, name: string) => cell?.blocks.find((block) => block.name === name);

function tooOld(source: Source, lang: Language, at: number) {
  const made = source.cells[lang]!.version;
  return lang !== 'en' && made < source.cells.en!.version && at > source.replaced[made]! + ninetyDays;
}

/** One consistent set of texts, with the removed lines that some languages still have. */
class View {
  constructor(
    readonly tooltips: ReadonlyMap<number, Source>,
    readonly shared: ReadonlyMap<Shared, Source>,
    readonly lines: readonly (Line & { only?: Language })[],
    readonly alias: number,
  ) {}
  number = (hash: number) => (hash === 999 ? this.alias : hash);
  cell = (hash: number, lang: Language) => this.tooltips.get(this.number(hash))?.cells[lang];
  /** The blocks of a tooltip as the files have them, and the words that only lost their wrapper. */
  text(hash: number, lang: Language): Cell | undefined {
    const cell = this.cell(hash, lang);
    if (!cell || lang === 'en') return cell;
    const text = { ...cell, words: [...cell.words], uses: [...cell.uses], blocks: [...cell.blocks] };
    for (const line of this.lines) {
      if (line.source !== this.number(hash) || (line.only && line.only !== lang)) continue;
      const own = blockOf(text, line.name);
      if (line.kept[lang]) {
        if (!own) text.blocks.push({ ...line.kept[lang], hidden: true });
      } else if (own) {
        text.blocks = text.blocks.filter((block) => block !== own);
        if (!own.hidden) {
          text.words.push(own.word);
          text.uses.push(...own.uses);
        }
      }
    }
    return text;
  }
  sharedText(name: Shared, lang: Language): Pick<Cell, 'words' | 'uses'> | undefined {
    const own = this.shared.get(name)?.cells[lang];
    if (own) return own;
    const kept = this.lines.find(({ source, only }) => source === name && (!only || only === lang))?.kept[lang];
    return kept && { words: [kept.word], uses: kept.uses };
  }
  /** The lines that these uses read, themselves or through what they read (`through` can end a path). */
  reads(
    uses: readonly Use[], lang: Language, raw = false, found = new Set<string>(), through: (hash: number) => boolean = () => true,
  ): Set<string> {
    for (const use of uses) {
      if ('shared' in use) {
        found.add(use.shared);
        this.reads(this.sharedText(use.shared, lang)?.uses ?? [], lang, raw, found, through);
        continue;
      }
      const text = !through(use.from) ? undefined : raw ? this.cell(use.from, lang) : this.text(use.from, lang);
      if (use.name === 'main') this.reads(allUses(text), lang, raw, found, through);
      else {
        found.add(`${this.number(use.from)}/${use.name}`);
        this.reads(blockOf(text, use.name)?.uses ?? [], lang, raw, found, through);
      }
    }
    return found;
  }
  tooltipReads = (hash: number, lang: Language, raw = false) =>
    this.reads(allUses(raw ? this.cell(hash, lang) : this.text(hash, lang)), lang, raw);
  /** Every tooltip and shared text that a tooltip is made from. */
  madeFrom(uses: readonly Use[], lang: Language, found = new Set<number | string>()) {
    for (const use of uses) {
      const id = 'shared' in use ? use.shared : this.number(use.from);
      if ('from' in use && use.from === 999) found.add('999');
      if (found.has(id)) continue;
      found.add(id);
      const next =
        'shared' in use ? (this.sharedText(use.shared, lang)?.uses ?? []) : allUses(this.cell(use.from, lang));
      this.madeFrom(next, lang, found);
    }
    return found;
  }
  /** The words on the page. A hidden block shows none, and an asked block only its own. */
  words(uses: readonly Use[], lang: Language, found: Set<string>) {
    for (const use of uses) {
      if ('shared' in use) {
        const text = this.sharedText(use.shared, lang);
        for (const word of text?.words ?? ['MISSING']) found.add(word);
        this.words(text?.uses ?? [], lang, found);
      } else if (use.name === 'main') this.page(use.from, lang, found);
      else {
        const block = blockOf(this.text(use.from, lang), use.name);
        found.add(block?.word ?? 'MISSING');
        this.words(block?.uses ?? [], lang, found);
      }
    }
  }
  page(hash: number, lang: Language, found = new Set<string>()) {
    const text = this.text(hash, lang)!;
    for (const word of text.words) found.add(word);
    this.words(text.uses, lang, found);
    for (const block of text.blocks)
      if (!block.hidden) {
        found.add(block.word);
        this.words(block.uses, lang, found);
      }
    return found;
  }
}
export const allUses = (cell: Cell | undefined): Use[] =>
  cell ? [...cell.uses, ...cell.blocks.flatMap((block) => block.uses)] : [];

export const viewOf = (state: State) => new View(state.tooltips, state.shared, state.lines, state.alias);

/** The words of a page as it is out: the language's own, or all English. */
export const pageOf = (state: State, hash: number, lang: Language) =>
  [...viewOf(state).page(hash, state.shown.has(`${hash} ${lang}`) ? lang : 'en')].sort().join(' ');

export function publish(state: State, attempt: Publish): { next: State; refusals: Refusal[]; idle: string[] } {
  const { at, tooltips, shared, languages, alias, taking = new Set<Shared>(), saved = [] } = attempt;
  const before = viewOf(state);
  const texts = new Map(state.tooltips);
  const definitions = new Map(state.shared);
  const whole = languages.includes('en');
  const part = (old: Source | undefined, next: Source): Source =>
    whole || !old
      ? next
      : { ...old, cells: { ...old.cells, ...Object.fromEntries(languages.map((lang) => [lang, next.cells[lang]])) } };
  for (const [hash, source] of tooltips) texts.set(hash, part(texts.get(hash), source));
  for (const [name, source] of shared)
    if (source) definitions.set(name, part(definitions.get(name), source));
    else definitions.delete(name);
  const number = whole && tooltips.has(alias) ? alias : state.alias;
  const scoped = translations.filter((lang) => languages.includes(lang));
  const past = (line: Line) => at > line.removedAt + ninetyDays;

  // The removed lines: those that were there, and those that this publish removes.
  type Pending = Line & { kind: 'old' | 'english' | 'translation'; only?: Language };
  const lines: Pending[] = [];
  for (const line of state.lines) {
    const back =
      typeof line.source === 'number'
        ? tooltips.has(line.source) && !!blockOf(english(texts.get(line.source)), line.name)
        : definitions.has(line.source);
    if (!back) lines.push({ ...line, kept: { ...line.kept }, kind: 'old' });
  }
  for (const [name, source] of shared) {
    const old = state.shared.get(name);
    if (!old) continue;
    for (const only of source ? scoped : [undefined]) {
      const kept: Line['kept'] = {};
      for (const lang of only ? [only] : scoped) {
        const cell = old.cells[lang];
        if (cell && !source?.cells[lang] && !tooOld(old, lang, at))
          kept[lang] = { name: 'Info', hidden: true, word: cell.words[0]!, uses: cell.uses };
      }
      if (!source) lines.push({ source: name, name, removedAt: at, kept, kind: 'english' });
      else if (kept[only!]) lines.push({ source: name, name, removedAt: at, kept, kind: 'translation', only });
    }
  }
  for (const hash of tooltips.keys())
    for (const name of ['Info', 'Own'] as const) {
      const old = state.tooltips.get(hash);
      const next = texts.get(hash)!;
      // A line that English removed before stays what it is, until English has it again.
      if (lines.some((line) => line.source === hash && line.name === name)) continue;
      const gone = !!blockOf(english(old), name) && !blockOf(english(next), name);
      for (const only of gone ? [undefined] : scoped) {
        const kept: Line['kept'] = {};
        for (const lang of only ? [only] : scoped) {
          const block = blockOf(before.text(hash, lang), name);
          if (block && (gone || !blockOf(next.cells[lang], name))) kept[lang] = block;
        }
        if (gone) lines.push({ source: hash, name, removedAt: at, kept, kind: 'english' });
        else if (kept[only!]) lines.push({ source: hash, name, removedAt: at, kept, kind: 'translation', only });
      }
    }

  const after = new View(texts, definitions, lines, number);
  const selected = (hash: number, lang: Language) => tooltips.has(hash) && languages.includes(lang);
  const isOut = (hash: number, lang: Language) =>
    !selected(hash, lang) && state.shown.has(`${hash} ${lang}`);
  const complete = (uses: readonly Use[], lang: Language, judged: boolean): boolean =>
    uses.every((use) => {
      if ('from' in use)
        return fits(use.from, lang, judged) && (use.name === 'main' || !!blockOf(after.text(use.from, lang), use.name));
      const text = after.sharedText(use.shared, lang);
      const definition = definitions.get(use.shared);
      if (!text) return false;
      if (definition?.cells[lang] && (judged || shared.has(use.shared)) && tooOld(definition, lang, at)) return false;
      return complete(text.uses, lang, judged);
    });
  /** Whether every part of a tooltip is there. `strict` for one published now: none is too old. */
  const fits = (asked: number, lang: Language, strict = false): boolean => {
    const hash = after.number(asked);
    const source = texts.get(hash);
    if (!source?.cells[lang]) return false;
    if (lang === 'en') return true;
    const judged = strict || !isOut(hash, lang);
    if (judged && tooOld(source, lang, at)) return false;
    // Who is in English does not get a line back that is past its 90 days.
    if (!isOut(hash, lang)) {
      const read = after.tooltipReads(hash, lang);
      if (lines.some((line) => past(line) && read.has(keyOf(line)))) return false;
    }
    return complete(allUses(after.text(hash, lang)), lang, judged);
  };
  const users = (view: View, key: string, lang: Language, shows: (hash: number) => boolean) => ({
    tooltips: [...view.tooltips.keys()].filter(
      (hash) => view.cell(hash, lang) && shows(hash) && view.tooltipReads(hash, lang).has(key),
    ),
    // A tooltip that is in English has no words in this language to pass on to a shared text.
    shared: [...view.shared].flatMap(([name, { cells }]) =>
      name !== key && cells[lang] && view.reads(cells[lang].uses, lang, false, undefined, (hash) => shows(view.number(hash))).has(key) ? [name] : [],
    ),
  });
  const touched = (line: Pending, lang: Language) => {
    if (typeof line.source === 'number' ? tooltips.has(line.source) : shared.has(line.source)) return true;
    const now = users(before, keyOf(line), lang, (hash) => state.shown.has(`${hash} ${lang}`));
    return now.tooltips.some((hash) => tooltips.has(hash)) || now.shared.some((name) => shared.has(name));
  };
  for (let settled = false; !settled;) {
    settled = true;
    // A block that itself lacks a part serves nobody. It goes first, so it holds nothing back.
    for (const line of lines)
      for (const lang of scoped) {
        const { source } = line;
        if (typeof source !== 'number' || !line.kept[lang]) continue;
        const block = blockOf(after.text(source, lang), line.name);
        if (!block) continue;
        const read = isOut(source, lang) ? new Set<string>() : after.reads(block.uses, lang);
        const ended = lines.some((line) => past(line) && read.has(keyOf(line)));
        if (!ended && complete(block.uses, lang, !isOut(source, lang))) continue;
        delete line.kept[lang];
        settled = false;
      }
    if (!settled) continue;
    for (const line of lines)
      for (const lang of scoped) {
        if (!line.kept[lang]) continue;
        const found = users(after, keyOf(line), lang, (hash) => fits(hash, lang));
        if (found.tooltips.length + found.shared.length && !(line.kind === 'old' && past(line) && touched(line, lang)))
          continue;
        delete line.kept[lang];
        settled = false;
      }
  }

  // What must be refused: a removal that its own language still uses, and a new use of a removed line.
  const refusals: Refusal[] = [];
  // The name of a removed text is free when this publish leaves no text that keeps it.
  for (const name of taking) {
    if (!shared.has(name)) continue;
    const others = new Map([...shared].filter(([other]) => other !== name));
    const line = publish(state, { ...attempt, shared: others, taking: undefined }).next.lines.find(({ source }) => source === name);
    for (const lang of scoped) if (line?.kept[lang]) refusals.push({ name, by: [], lang });
  }
  for (const line of lines)
    for (const lang of languages) {
      if (line.kind === 'old' || (lang === 'en' ? line.kind !== 'english' : line.only !== lang || !line.kept[lang])) continue;
      const found = users(after, keyOf(line), lang, (hash) => fits(hash, lang));
      const by = [...found.tooltips.filter((hash) => hash !== line.source), ...found.shared];
      if (lang === 'en')
        for (const text of saved)
          if (text.by !== line.source && text.uses.some((use) => 'shared' in use && use.shared === line.source)) by.push(text.by);
      if (by.length) refusals.push({ name: line.name, by, lang });
    }
  const authored = new View(texts, definitions, lines, number);
  for (const line of lines)
    if (line.kind === 'old')
      for (const lang of languages) {
        const key = keyOf(line);
        const by = [
          ...[...texts.keys()].filter(
            (hash) => authored.tooltipReads(hash, lang, true).has(key) && !before.tooltipReads(hash, lang, true).has(key),
          ),
          ...[...definitions].flatMap(([name, { cells }]) =>
            authored.reads(cells[lang]?.uses ?? [], lang, true).has(key) &&
            !before.reads(state.shared.get(name)?.cells[lang]?.uses ?? [], lang, true).has(key)
              ? [name]
              : [],
          ),
        ];
        if (by.length) refusals.push({ name: line.name, by, lang });
      }

  const shown = new Set(state.shown);
  // A new name alone changes no page.
  const changed = new Set<number | string>([...tooltips.keys(), ...[...shared.keys()].filter((name) => !taking.has(name))]);
  if (number !== state.alias) changed.add('999');
  /** In English, everything it needs is there, but nothing it reads is part of this publish. */
  const idle: string[] = [];
  for (const [hash, { cells }] of texts)
    for (const lang of scoped) {
      const id = `${hash} ${lang}`;
      if (!cells[lang] || !fits(hash, lang)) shown.delete(id);
      else if (selected(hash, lang) || shown.has(id)) shown.add(id);
      else if ([...after.madeFrom(allUses(cells[lang]), lang)].some((part) => changed.has(part))) shown.add(id);
      else idle.push(id);
    }
  const next: State = {
    tooltips: texts, shown, shared: definitions, alias: number,
    lines: lines
      .filter(({ kind }) => kind !== 'translation')
      .map(({ source, name, removedAt, kept }) => ({
        source, name, removedAt,
        // What a reader shows is the block that its tooltip has, as long as it has one.
        kept: Object.fromEntries(Object.entries(kept).map(([lang, block]) =>
          [lang, (typeof source === 'number' && blockOf(texts.get(source)?.cells[lang as Language], name)) || block])),
      })),
  };
  return { next, refusals, idle };
}
