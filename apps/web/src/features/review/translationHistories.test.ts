import { appendFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stableStringify, type Tooltip } from '@clarity/core';
import { buildLegacy } from '../../../../../packages/export/src/legacy.js';
import { formatV2Text } from '../../../../../scripts/publisher/testInPlace.js';
import { globalKey } from './globalsPending';
import {
  allUses, pageOf, publish, translations,
  type Block, type Cell, type Language, type Name, type Publish, type Shared, type Source, type State, type Use,
} from './testTranslationModel';
import { day, iso, world, type Result, type Texts } from './testTranslationWorld';

/**
 * Random histories of saves and publishes. After every step the pages in both files, the refusals,
 * and Review must be what the second model (testTranslationModel) reads from the rule.
 *
 * More of them: `HISTORIES=500:40,7 npx vitest run <this file>` runs 40 from seed 500 and seed 7, and
 * `HISTORY_LOG=<file>` collects what they covered.
 */
const seeds = (process.env.HISTORIES ?? '1:4').split(',').flatMap((part) => {
  const [first, count = 1] = part.split(':').map(Number);
  return Array.from({ length: count }, (_, i) => first! + i);
});
const hashes = [140, 142, 143, 144, 145];
const languages = ['en', 'de', 'fr'] as const;
const names = ['Beta', 'Barrier', 'Note'] as const;

const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

/** The markup of a text. Shared texts have a name that can change; the model knows them by the first. */
function markupWith(called: Record<Shared, string>, { words, uses, blocks }: Pick<Cell, 'words' | 'uses' | 'blocks'>): string {
  const inline = uses.flatMap((use) =>
    'shared' in use && use.shared !== 'Barrier'
      ? [use.shared === 'Beta' ? `#${called.Beta}` : `<title see [${called.Note}] />`]
      : [],
  );
  return [
    [...words, ...inline].join(' '),
    ...uses.flatMap((use) =>
      'from' in use
        ? [`import ${use.name} from ${use.from}`]
        : use.shared === 'Barrier' ? [`import ${called.Barrier} from global`] : [],
    ),
    ...blocks.map(({ name, hidden, word, uses }) =>
      `export ${hidden ? 'hidden ' : ''}${name} (\n${markupWith(called, { words: [word], uses, blocks: [] })}\n)`),
  ].join('\n');
}

async function history(seed: number) {
  const next = random(seed);
  for (let i = 0; i < 5; i++) next();
  const chance = (part: number) => next() < part;
  const pick = <T,>(items: readonly T[]) => items[Math.floor(next() * items.length)]!;
  const w = await world({ note: true });
  const ids = Object.fromEntries(names.map((name) => [name, w.idOf(name)!])) as Record<Shared, string>;
  const called: Record<Shared, string> = { Beta: 'Beta', Barrier: 'Barrier', Note: 'Note' };
  /** The names that are out. */
  const outNames = { ...called };
  /** Every name that a message can use for a shared text. */
  const allNames = names.map((name) => [name, new Set<string>([name])] as const);
  const namesOf = (id: string) => [...(allNames.find(([name]) => name === id)?.[1] ?? [id])];
  const markup = (cell: Pick<Cell, 'words' | 'uses' | 'blocks'>) => markupWith(called, cell);
  // New texts can no longer have `export hidden`, so most histories only have plain blocks.
  const hidden = chance(0.25) ? 0.4 : 0;
  const start = w.time();
  const steps: string[] = [];
  const note = (text: string) => steps.push(`day ${((w.time() - start) / day).toFixed(4)} ${text}`);
  const covered: Record<string, number> = {};
  const cover = (what: string) => (covered[what] = (covered[what] ?? 0) + 1);
  let sequence = 0;
  /** Texts that nobody uses. They are out, and can get the name of a removed one of their kind. */
  const spares: Record<Shared, string[]> = { Beta: [], Barrier: [], Note: [] };
  const taking = new Set<Shared>();

  const drafts = new Map<number, Source>();
  const sharedDrafts = new Map<Shared, Source & { removed?: boolean }>();
  let state: State = { tooltips: new Map(), shown: new Set(), shared: new Map(), lines: [], alias: 140 };
  let alias = 140;
  /** A new name goes out with the next publish, because every saved text has it already. */
  let renamed: Shared | undefined;
  let waiting: { hash: number; base: Tooltip; proposed: Tooltip; cells: Partial<Record<Language, Cell>>; version: number } | undefined;

  /** `source` with new texts: new English starts the clock of what it replaces. */
  const edited = <T extends Source>(source: T | undefined, cells: Partial<Record<Language, Cell>>, version?: number): T => {
    const result = { ...source, cells: { ...source?.cells }, replaced: [...(source?.replaced ?? [])] } as T;
    if (cells.en) {
      const old = result.cells.en?.version ?? -1;
      if (old >= 0) result.replaced[old] = w.time();
      result.cells.en = { ...cells.en, version: old + 1 };
    }
    for (const lang of translations)
      if (cells[lang]) result.cells[lang] = { ...cells[lang], version: version ?? result.cells.en!.version };
    return result;
  };
  const text = (hash: number, lang: Language): Cell => {
    const own = ++sequence;
    const many = lang === 'en' ? 0.45 : 1;
    const lower = hashes.filter((other) => other < hash);
    const numbered = (from: number) => (hash > 142 && from === alias && chance(0.5) ? 999 : from);
    const uses: Use[] = [
      ...names.flatMap((shared) => (chance(0.22 * many) && (shared !== 'Barrier' || hash !== 140) ? [{ shared }] : [])),
      ...lower.flatMap((from) => (chance(0.2 * many) ? [{ from: numbered(from), name: 'main' as const }] : [])),
      ...lower.flatMap((from) =>
        (['Info', 'Own'] as const).flatMap((name) => (chance(0.2 * many) ? [{ from: numbered(from), name }] : [])),
      ),
    ];
    const blocks = (['Info', 'Own'] as const).flatMap((name): Block[] =>
      chance(lang === 'en' ? 0.62 : 0.72)
        ? [{
            name, hidden: chance(hidden), word: `${lang}${name}${hash}v${own}`,
            uses: [
              ...(chance(0.15 * many) ? [{ shared: 'Beta' as const }] : []),
              ...(lower.length && chance(0.15 * many) ? [{ from: pick(lower), name: pick(['Info', 'Own'] as const) }] : []),
            ],
          }]
        : [],
    );
    return { words: [`${lang}T${hash}v${own}`], uses, blocks, version: 0 };
  };
  /** English keeps its words and only takes a wrapper off, renames a block, or drops one. */
  const reshaped = (cell: Cell): Cell => {
    const blocks = [...cell.blocks];
    const at = Math.floor(next() * blocks.length);
    const [block] = blocks.splice(at, 1);
    if (!block) return cell;
    const other: Name = block.name === 'Info' ? 'Own' : 'Info';
    const how = pick(['unwrap', 'rename', 'remove']);
    cover(`${block.hidden ? 'hidden' : 'plain'} ${how}`);
    if (how === 'rename' && !blocks.some(({ name }) => name === other)) blocks.push({ ...block, name: other });
    return {
      ...cell,
      words: [`enT0v${++sequence}`, ...cell.words, ...(how === 'unwrap' ? [block.word] : [])],
      uses: how === 'unwrap' ? [...cell.uses, ...block.uses.filter((use) => !cell.uses.some((same) => stableStringify(same) === stableStringify(use)))] : cell.uses,
      blocks,
    };
  };
  const written = (cells: Partial<Record<Language, Cell>>): Texts =>
    Object.fromEntries(Object.entries(cells).map(([lang, cell]) => [lang, markup(cell)]));
  const save = (hash: number, cells: Partial<Record<Language, Cell>>) => {
    w.pass(1);
    drafts.set(hash, edited(drafts.get(hash), cells));
    w.save(hash, written(cells));
    note(`save ${hash} ${JSON.stringify(written(cells))}`);
  };
  const saveShared = (name: Shared, langs: readonly Language[], uses = true, id?: string) => {
    w.pass(1);
    const cells = Object.fromEntries(
      langs.map((lang) => [lang, {
        words: [`${lang}${name}V${++sequence}`],
        uses: [
          ...(uses && name !== 'Beta' && chance(lang === 'en' ? 0.1 : 0.3) ? [{ shared: 'Beta' as const }] : []),
          ...(uses && name === 'Barrier' && chance(lang === 'en' ? 0.1 : 0.35) ? [{ from: 140, name: pick(['Info', 'Own', 'main'] as const) }] : []),
        ],
        blocks: [], version: 0,
      } satisfies Cell]),
    );
    const draft = edited(id ? undefined : sharedDrafts.get(name), cells);
    delete draft.removed;
    sharedDrafts.set(name, draft);
    if (id) {
      w.fresh(ids[name], id, written(cells));
      ids[name] = id;
      note(`a new text has the name of ${name}`);
      cover('new text with the name of a removed one');
    } else w.text(ids[name], written(cells));
    note(`shared ${name} ${JSON.stringify(written(cells))}`);
  };

  const fail = (message: string): never => {
    throw new Error(`seed ${seed}: ${message}\n  ${steps.join('\n  ')}\n  lines ${JSON.stringify(state.lines)}\n  stored ${JSON.stringify(w.kept())}`);
  };
  const check = (what: string, got: string, expected: string) => {
    if (got !== expected) fail(`${what}\n    is     ${got}\n    wanted ${expected}`);
  };
  /** Both files, and the raw markup that must never reach them. */
  const checkFiles = () => {
    const live = w.live();
    const file = JSON.parse(Buffer.from(buildLegacy(live, 'clarity')).toString());
    for (const [hash, { cells }] of state.tooltips)
      for (const lang of languages) {
        if (!cells[lang]) continue;
        const page = pageOf(state, hash, lang);
        check(`page ${hash} ${lang}`, w.page(hash, lang), page);
        const row = live.perks[hash]!;
        const english = 'editor' in row && !!row.editor[lang]!.englishFallback;
        if (lang !== 'en') check(`mark ${hash} ${lang}`, english ? 'English' : 'own', state.shown.has(`${hash} ${lang}`) ? 'own' : 'English');
        if (english) cover('page in English');
        for (const text of [formatV2Text(live, hash, lang), JSON.stringify(file[hash].descriptions[lang])])
          if (/import |#Beta|Barrier from|export |undefined|\[Note/.test(text)) fail(`raw markup in ${hash} ${lang}: ${text}`);
      }
    if (/"replaced"|removedAt|"kept"|translationAge/.test(stableStringify(live))) fail('a record is in the live file');
  };
  /** In English for another reason, so nobody refused the name. The same with the rule off. */
  const early = new Set<number>();
  const checkReview = (pages: readonly (readonly [string, readonly string[]])[], from: State) => {
    for (const [what, shown] of pages) {
      const [hash, lang] = what.split(' ');
      // A translation that was never published has no page yet.
      if (!from.tooltips.get(Number(hash))?.cells[lang as Language]) continue;
      // Review shows the raw text of a tooltip that went out with a name that is not out itself.
      if (early.has(Number(hash))) continue;
      check(`Review ${what}`, shown.join(' '), pageOf(from, Number(hash), lang as Language));
    }
  };
  const recordEarly = (tooltips: ReadonlyMap<number, Source>) => {
    for (const [hash, { cells }] of tooltips) {
      early.delete(hash);
      if (languages.some((lang) => allUses(cells[lang]).some((use) => 'shared' in use && called[use.shared] !== outNames[use.shared]))) early.add(hash);
    }
  };
  type Attempt = Omit<Publish, 'at' | 'alias' | 'saved'>;
  /** A scheduled publish that was refused stays where it is until someone takes it back. */
  const stuck: { by: number; uses: Use[] }[] = [];
  const savedEnglish = () => [
    ...stuck,
    ...[...drafts].map(([by, { cells }]) => ({ by, uses: allUses(cells.en) })),
    ...[...sharedDrafts].flatMap(([by, { cells, removed }]) => (removed ? [] : [{ by, uses: allUses(cells.en) }])),
  ];
  /**
   * A removed text with a new name that is only saved is an unpublished text to the publisher. Its
   * reader is refused for that, or is in English when it lacks something else as well.
   */
  const known = (refusals: ReturnType<typeof publish>['refusals']) =>
    refusals.filter(({ name }) => !(name in called) || called[name as Shared] === outNames[name as Shared]);
  /**
   * A text in English that has the name of a removed one is complete again when another text gets
   * that name. It comes back when something else fills its page, so the page says if it did.
   */
  const comeBack = ({ next, idle }: ReturnType<typeof publish>, shared: Iterable<Shared>) => {
    if (![...shared].some((name) => taking.has(name))) return;
    const { perks } = w.live();
    for (const id of idle) {
      const [hash, lang] = id.split(' ') as [string, Language];
      const row = perks[Number(hash)]!;
      if (!('editor' in row) || row.editor[lang]!.englishFallback) continue;
      next.shown.add(id);
      cover('back with a taken name');
    }
  };
  const settle = (attempt: Attempt, result: Result) => {
    const said = [
      result.error,
      ...(result.globalRefusals ?? []).map(({ error }) => error),
      ...(result.outcomes ?? []).map(({ error }) => error),
    ].filter(Boolean).join(' | ');
    note(`  ${result.status} ${said}`);
    const at = w.time();
    const saved = savedEnglish();
    const all = publish(state, { ...attempt, at, alias, saved, taking });
    // A shared text waits for another one that is saved (again) and not published yet.
    for (const [by, source] of attempt.shared)
      for (const lang of languages)
        for (const use of allUses(source?.cells[lang]))
          if ('shared' in use && !state.shared.has(use.shared) && !attempt.shared.has(use.shared) && !sharedDrafts.get(use.shared)!.removed)
            all.refusals.push({ name: use.shared, by: [by], lang });
    // A text in English can hold a name that is not out yet, also with the rule off. That name is
    // then refused until its tooltip has another text.
    if (said.includes('Choose a different name'))
      for (const name of attempt.shared.keys())
        if (called[name] !== outNames[name]) all.refusals.push({ name: 'Choose a different name', by: [name], lang: 'en' });
    // A removed text that came back, got a new name, and was removed again, all without a publish:
    // the new name is refused for an old reader as well.
    for (const name of names)
      if (called[name] !== outNames[name] && said.includes(`${called[name]} was removed in English.`))
        all.refusals.push({ name: `${called[name]} was removed in English.`, by: [], lang: 'en' });
    // A name is not free either while a text that is in English for another reason has it, a kept
    // text whose last reader goes with this publish, or a line that this publish ends after 90 days.
    const holds = (name: Shared, { cells }: Pick<Source, 'cells'>, among: readonly Language[] = translations) =>
      among.some((lang) => allUses(cells[lang]).some((use) => 'shared' in use && use.shared === name));
    for (const name of taking) {
      if (!attempt.shared.has(name)) continue;
      const held = [...state.tooltips.values(), ...state.shared.values()].some((source) => holds(name, source)) ||
        state.lines.some(({ kept }) => Object.values(kept).some(({ uses }) => uses.some((use) => 'shared' in use && use.shared === name)));
      // Nor when the old text of its last reader, which goes with this publish, also changes for
      // another reason: the new name goes out with the next publish.
      if (held && said.includes("in a way that can't be published")) {
        cover('taken name waits');
        all.refusals.push({ name: "in a way that can't be published", by: [], lang: 'de' });
      }
      // A shared text of this publish that uses the name waits with it.
      const behind = [name, ...[...attempt.shared].flatMap(([other, source]) => (source && holds(name, source, languages) ? [other] : []))];
      for (const one of behind)
        if (held && [`${called[one]}, which was removed in English.`, `declares ${called[one]}. Choose`, `shared change for ${called[one]} first.`].some((part) => said.includes(part))) {
          cover('taken name refused');
          all.refusals.push({ name: one, by: [], lang: 'de' });
        }
    }
    // Shared texts go out before tooltips, also with the rule off: one that needs an English block
    // which its tooltip only gets in this publish waits for the next one.
    if (said.includes("in a way that can't be published"))
      for (const [by, source] of attempt.shared)
        for (const use of allUses(source?.cells.en))
          if ('from' in use && use.name !== 'main' && attempt.tooltips.has(use.from) && !state.tooltips.get(use.from)?.cells.en?.blocks.some(({ name }) => name === use.name)) {
            cover('shared text before its block');
            all.refusals.push({ name: "in a way that can't be published", by: [by], lang: 'en' });
          }
    for (const id of all.idle) note(`  ${id} could be back`);
    if (!said) {
      const wanted = known(all.refusals);
      if (wanted.length) fail(`published, but wanted a refusal: ${JSON.stringify(wanted)}`);
      comeBack(all, attempt.shared.keys());
      state = all.next;
      for (const name of attempt.shared.keys()) {
        outNames[name] = called[name];
        if (taking.delete(name)) cover('name of a removed one taken');
      }
      recordEarly(attempt.tooltips);
      return true;
    }
    cover('refusal');
    if (!all.refusals.length) fail(`refused, but the rule allows it: ${said}`);
    // Without a shared text that has to stay out, the rest can have another reason. The publisher
    // tries them one by one, so any part of them can be what it went on with.
    const parts = [...attempt.shared].reduce<[Shared, Source | null][][]>((sets, one) => [...sets, ...sets.map((set) => [...set, one])], [[]]);
    const later = parts.flatMap((part) => publish(state, { ...attempt, at, alias, saved, taking, shared: new Map(part) }).refusals);
    // Or a shared text of this publish waits for the refused one, and its reader waits for it.
    const waits = [...attempt.shared.keys()].some((name) => said.includes(`Publish the shared change for ${called[name]} first.`));
    if (!waits && ![...all.refusals, ...later].some(({ name, by }) => namesOf(name).some((name) => said.includes(name)) || by.some((id) => said.includes(`T${id} `)))) fail(`refused for another reason than ${JSON.stringify(all.refusals)}`);
    if (['done', 'unchanged'].includes(result.status)) {
      // The rest of the publish went on without what was refused.
      const out = new Set((result.globalRefusals ?? []).map(({ id }) => id));
      const refused = new Set((result.outcomes ?? []).filter(({ error }) => error).map(({ hash }) => hash));
      const rest = {
        ...attempt,
        tooltips: new Map([...attempt.tooltips].filter(([hash]) => !refused.has(hash))),
        shared: new Map([...attempt.shared].filter(([name]) => !out.has(ids[name]))),
      };
      const some = publish(state, { ...rest, at, alias, saved, taking });
      comeBack(some, rest.shared.keys());
      for (const name of rest.shared.keys()) {
        outNames[name] = called[name];
        if (taking.delete(name)) cover('name of a removed one taken');
      }
      recordEarly(rest.tooltips);
      // A translation with a name that is not out is in English, so it is nobody's reader yet.
      const unseen = (id: number | string, lang: Language) =>
        typeof id === 'number' && allUses(rest.tooltips.get(id)?.cells[lang])
          .some((use) => 'shared' in use && called[use.shared] !== outNames[use.shared]);
      const wanted = known(some.refusals).filter(({ by, lang }) => {
        if (lang === 'en' || !by.length || !by.every((id) => unseen(id, lang))) return true;
        for (const id of by) some.next.shown.delete(`${id} ${lang}`);
        cover('reader with a name that is not out');
        return false;
      });
      if (wanted.length) fail(`published in part, but wanted a refusal: ${JSON.stringify(wanted)}`);
      cover('publish in part');
      state = some.next;
    }
    return false;
  };

  w.alias(140);
  w.save(141, { en: 'enP', de: 'deP' });
  // The first English of a shared text uses nothing, so that the first publish cannot be refused.
  for (const name of names) saveShared(name, languages, false);
  for (const hash of hashes)
    save(hash, Object.fromEntries(
      languages.filter((lang) => lang === 'en' || chance(0.9)).map((lang) => {
        const cell = text(hash, lang);
        if (lang !== 'en') return [lang, cell];
        const blocks = (['Info', 'Own'] as const).map((name) => ({ name, hidden: chance(hidden), word: `en${name}${hash}v${sequence}`, uses: [] }));
        return [lang, { ...cell, uses: [], blocks }];
      }),
    ));
  const everything = (): Attempt => ({
    tooltips: new Map(drafts), shared: new Map([...sharedDrafts].map(([name, source]) => [name, source])), languages,
  });
  for (const name of names)
    for (const which of [1, 2]) {
      const id = `g_fixture${8000 + ++sequence}`;
      w.fresh(ids[name], id, { en: `en${name}S${sequence}`, de: `de${name}S${sequence}`, fr: `fr${name}S${sequence}` }, `Spare${name}${which}`);
      spares[name].push(id);
    }
  settle(everything(), await w.publish([...hashes, 141], { globals: true, names: [...names, ...Object.values(spares).flat()] }));
  checkFiles();

  const dirty = new Set<number | Shared>();
  for (let step = 0; step < 14; step++) {
    w.pass(Math.floor(next() * 32 * day) + 1);
    for (let i = Math.floor(next() * 3); i >= 0; i--) {
      const hash = pick(hashes);
      const lang = pick(languages);
      const old = drafts.get(hash)!.cells[lang];
      if (lang === 'en' && chance(0.45)) save(hash, { en: reshaped(old!) });
      // The same words again: the translation is confirmed.
      else if (lang !== 'en' && old && chance(0.2)) save(hash, { [lang]: old });
      else if (chance(0.15)) save(hash, { en: text(hash, 'en'), de: text(hash, 'de') });
      else save(hash, { [lang]: text(hash, lang) });
      dirty.add(hash);
    }
    if (chance(0.4)) {
      const name = pick(names);
      const removed = sharedDrafts.get(name)!.removed;
      const free = removed && !state.shared.has(name) && called[name] === outNames[name];
      if (taking.has(name)) {
        // It waits for its new name first.
      } else if (free && spares[name].length && chance(0.5)) {
        const id = spares[name].pop()!;
        const number = id.slice('g_fixture'.length);
        w.pass(1);
        w.rename(id, called[name]);
        ids[name] = id;
        taking.add(name);
        sharedDrafts.set(name, {
          cells: Object.fromEntries(languages.map((lang) => [lang, { words: [`${lang}${name}S${Number(number) - 8000}`], uses: [], blocks: [], version: 0 }])),
          replaced: [],
        });
        note(`another text gets the name of ${name}`);
      } else if (!removed && chance(0.45)) {
        sharedDrafts.get(name)!.removed = true;
        w.text(ids[name], null);
        note(`remove ${name}`);
      } else if (free && chance(0.5))
        // Somebody writes a new text instead, sometimes without every language.
        saveShared(name, languages.filter((lang) => lang === 'en' || chance(0.6)), true, `g_fixture${9000 + ++sequence}`);
      else saveShared(name, removed ? languages : pick<readonly Language[]>([['en'], ['de'], ['fr'], ['en', 'de']]));
      dirty.add(name);
    }
    if (chance(0.25)) {
      const name = pick(names);
      const draft = sharedDrafts.get(name)!;
      const lang = pick(translations);
      const used = [...drafts.values(), ...sharedDrafts.values()].some(({ cells }) =>
        allUses(cells[lang]).some((use) => 'shared' in use && use.shared === name));
      // The save refuses to remove a translation that saved texts of its language use.
      if (!draft.removed && draft.cells[lang] && !used && !taking.has(name)) {
        w.pass(1);
        const cells = { ...draft.cells };
        delete cells[lang];
        sharedDrafts.set(name, { ...draft, cells });
        w.drop(ids[name], lang);
        note(`drop ${lang} of ${name}`);
        cover('shared text removed in one language');
        dirty.add(name);
      }
    }
    if (!renamed && chance(0.15)) {
      const name = pick(names);
      const held = stuck.some(({ uses }) => uses.some((use) => 'shared' in use && use.shared === name));
      // A new text only takes the place of the removed one while it has its name.
      const waits = !state.shared.has(name) && ids[name] !== w.idOf(name);
      if (!sharedDrafts.get(name)!.removed && !held && !waits) {
        // An export can have the name of a variable or a title.
        const to = name === 'Barrier' && chance(0.5) ? pick([called.Beta, called.Note]) : `${name}N${++sequence}`;
        if (to !== called.Barrier) {
          w.pass(1);
          w.rename(ids[name], to);
          called[name] = to;
          allNames.find(([id]) => id === name)![1].add(to);
          note(`${name} is called ${to}`);
          cover('new name');
          if (called.Barrier === called.Beta || called.Barrier === called.Note) cover('two texts with one name');
          waiting = undefined;
          renamed = name;
          dirty.add(name);
        }
      }
    }
    if (chance(0.15)) {
      alias = pick([140, 142]);
      w.alias(alias);
      note(`999 shows ${alias}`);
      if (chance(0.7)) dirty.add(alias);
    }
    const settled = hashes.filter((hash) => stableStringify(w.stored(hash)!.text) === stableStringify(w.read(`live/tooltips/${hash}.json`).text));
    // A tooltip with saved changes that wait refuses a scheduled publish.
    if (!waiting && settled.length && chance(0.3)) {
      const hash = pick(settled);
      const lang = pick(languages);
      const base = w.stored(hash)!;
      const cells = { [lang]: text(hash, lang) };
      const stamp = { updatedAt: iso(w.time()), updatedBy: 'alice' };
      const proposed = structuredClone(base);
      proposed.text[lang] = {
        text: markup(cells[lang]!), ...stamp,
        ...(lang !== 'en' && { sourceUpdatedAt: base.text.en!.updatedAt }),
      };
      waiting = { hash, base, proposed, cells, version: drafts.get(hash)!.cells.en!.version };
      note(`schedule ${hash} ${JSON.stringify(written(cells))}`);
    }
    // Often exactly at the end of some 90 days, or a moment later.
    const ends = [
      ...state.lines.map(({ removedAt }) => removedAt),
      ...[...state.tooltips.values(), ...state.shared.values()].flatMap(({ replaced }) => replaced),
    ].flatMap((at) => (at ? [at + 90 * day, at + 90 * day + 1] : [])).filter((at) => at > w.time());
    if (ends.length && chance(0.5)) w.pass(pick(ends) - w.time());
    // Some rows wait, so a removal can meet texts that were saved but never published.
    const chosen = [...dirty].filter((id) => chance(0.65) || id === renamed);
    const kind = next();
    if (waiting && kind < 0.35 && !renamed) {
      const { hash, base, proposed, cells, version } = waiting;
      waiting = undefined;
      if (stableStringify(w.stored(hash)) !== stableStringify(base)) continue;
      const source = edited(drafts.get(hash), cells, version);
      // A schedule stores the text that it replaces too.
      const before = allUses(drafts.get(hash)!.cells.en);
      // Only the scheduled texts replace what is out, beside what is saved.
      note(`scheduled publish of ${hash}`);
      cover('scheduled publish');
      const out = state.tooltips.get(hash)!;
      const live = { ...source, cells: { ...out.cells, ...Object.fromEntries(Object.keys(cells).map((lang) => [lang, source.cells[lang as Language]])) } };
      if (settle({ tooltips: new Map([[hash, live]]), shared: new Map(), languages }, await w.batch([{ hash, base, proposed }]))) {
        drafts.set(hash, source);
      } else stuck.push({ by: hash, uses: [...allUses(source.cells.en), ...before] });
      if (drafts.get(hash) !== source && w.stored(hash)!.text.en!.updatedAt !== base.text.en!.updatedAt) drafts.set(hash, source);
      checkFiles();
      continue;
    }
    // A translator cannot publish the retired `export hidden`.
    if (kind > 0.75 && !hidden && !renamed) {
      const lang = pick(translations);
      const hash = pick(hashes);
      const draft = drafts.get(hash)!;
      const out = state.tooltips.get(hash)!;
      // A translator publishes beside the English that is out.
      if (draft.cells.en!.version !== out.cells.en!.version || !draft.cells[lang] || JSON.stringify(draft.cells[lang]) === JSON.stringify(out.cells[lang])) continue;
      note(`translator publishes ${lang} of ${hash}`);
      cover('publish in one language');
      let result: Result = { status: 'done' };
      try {
        await w.translate([hash], lang);
      } catch (error) {
        result = { status: 'rejected', error: (error as Error).message };
      }
      // Its marker counts the numbers that lead to it, so after one moved an editor publishes first.
      if (result.error?.includes('could not be verified')) continue;
      settle({ tooltips: new Map([[hash, draft]]), shared: new Map(), languages: [lang] }, result);
      checkFiles();
      continue;
    }
    if (!chosen.length) continue;
    const data = w.editorData();
    const pending = data.bundle.globalsPending!.filter(({ id }) => chosen.some((name) => ids[name as Shared] === id));
    const nameOf = (id: string) => names.find((name) => ids[name] === id)!;
    const said = (source: Source) => JSON.stringify(Object.entries(source.cells).map(([lang, { words, uses, blocks }]) => [lang, words, uses, blocks]).sort());
    // A tooltip with nothing but the new name is not published again: its text follows by itself.
    const rows = chosen.filter((id): id is number =>
      typeof id === 'number' && !(renamed && said(drafts.get(id)!) === said(state.tooltips.get(id)!)));
    const attempt: Attempt = {
      tooltips: new Map(rows.map((hash) => [hash, drafts.get(hash)!])),
      shared: new Map(pending.map(({ id }) => {
        const draft = sharedDrafts.get(nameOf(id))!;
        return [nameOf(id), draft.removed ? null : draft];
      })),
      languages,
    };
    if (!rows.length && !pending.length) continue;
    note(`publish ${[...rows, ...pending.map(({ id }) => nameOf(id))].join(', ')}`);
    const selected = new Set([...rows, ...pending.map(({ id }) => globalKey(id))]);
    checkReview(w.reviewed([...state.tooltips.keys()], data, 'live', new Set()), state);
    // Review does not offer a shared text that cannot be published on its own.
    const offered = pending.every(({ refusal }) => !refusal);
    const pages = offered ? w.reviewed(rows, data, 'next', selected) : [];
    const complete = settle(attempt, await w.publish(rows, { globals: pending.length > 0, names: pending.map(({ id }) => id) }));
    if (renamed && !w.pending().some(({ id }) => id === ids[renamed!])) renamed = undefined;
    checkFiles();
    if (complete) {
      cover('publish');
      checkReview(pages, state);
      for (const id of chosen) dirty.delete(id);
    } else if (chance(0.7))
      // Someone repairs what was refused.
      for (const hash of rows) {
        const cells = Object.entries(drafts.get(hash)!.cells).filter(([lang]) => lang === 'en' || chance(0.4));
        save(hash, Object.fromEntries(cells.map(([lang]) => [lang, {
          words: [`${lang}T${hash}v${++sequence}`], uses: [], version: 0,
          blocks: (['Info', 'Own'] as const).map((name) => ({ name, hidden: false, word: `${lang}${name}${hash}v${sequence}`, uses: [] })),
        }])));
      }
    for (const line of state.lines) {
      if (Object.keys(line.kept).length) cover('kept line');
      if (w.time() > line.removedAt + 90 * day) cover('line past 90 days');
    }
  }
  return covered;
}

describe('random histories', () => {
  it.each(seeds)('seed %i', async (seed) => {
    const log = (text: string) => process.env.HISTORY_LOG && appendFileSync(process.env.HISTORY_LOG, `${text}\n`);
    try {
      const covered = await history(seed);
      log(`seed ${seed} ok ${JSON.stringify(covered)}`);
      expect(Object.keys(covered).length).toBeGreaterThan(0);
    } catch (error) {
      log(`seed ${seed} FAIL ${(error as Error).stack}`);
      throw error;
    }
  }, 60_000);
});
