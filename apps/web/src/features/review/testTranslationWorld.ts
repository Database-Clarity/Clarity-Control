import { expect, vi } from 'vitest';
import {
  exportsOf,
  globalsInPlacePath,
  removedLinesPath,
  replacedEnglish,
  rewriteGlobalRenames,
  rewriteTooltipGlobals,
  stableStringify,
  translationPublishIntentDigest,
  translationPublishCapability,
  withReplacedEnglish,
  type Aliases,
  type GlobalRecord,
  type GlobalsPending,
  type Lang,
  type MarkupGlobals,
  type RemovedLines,
  type Tooltip,
  type TranslationPublishPayload,
  type TranslationPublishRow,
} from '@clarity/core';
import { approvedDigest, batchIntentDigest, batchSchema } from '@clarity/core/schedule';
import { globalKey, publishedCell, publishedGlobals } from './globalsPending';
import { pendingTooltips } from './model';
import { bundleSchema } from '../../services/bundleSchema';
import type { EditorData } from '../../stores/data';
import { buildLegacy, type LegacyInput } from '../../../../../packages/export/src/legacy.js';
import { paths } from '../../../../../scripts/publisher/publisher.js';
import { bundleTranslations } from '../../../../../scripts/publisher/translations.js';
import { A, D, L, formatV2Text, inPlaceFixture, now, tooltip } from '../../../../../scripts/publisher/testInPlace.js';

export type Result = {
  status: string;
  error?: string;
  /** The shared texts that stayed out while the rest was published. */
  globalRefusals?: { id: string; error: string }[];
  outcomes?: { hash: number; status: string; error?: string }[];
};
export const day = 24 * 60 * 60 * 1000;
export const iso = (at: number) => new Date(at).toISOString();
export const line = (name: string, text: string) => `export hidden ${name} (\n${text}\n)`;
export type Texts = Partial<Record<Lang, string>>;
export const markers = (text: string) => [...new Set(text.match(/\b(?:en|de|fr)[A-Z]\w*/g) ?? [])].sort();

/**
 * The publisher and Review around a store in memory, with a clock. Texts are saved as the server
 * saves them, and every publish is a real signed one, checked in both file formats.
 */
export async function world({ on = true, note = false } = {}) {
  const f = await inPlaceFixture(note ? 'title Note (\nenNote\n)' : '', true);
  let at = now;
  let sequence = 0;
  f.options.now = () => at;
  const pin = f.read('.publisher/PIN');
  pin.capabilities.push(translationPublishCapability);
  const permissions = f.read('config/permissions.json');
  permissions.users['2'].languages = ['de', 'fr'];
  f.change({
    '.publisher/PIN': pin,
    'config/permissions.json': permissions,
    ...(on && { [globalsInPlacePath]: { ...f.read(globalsInPlacePath), translationAge: true } }),
  });
  const factType = f.options.facts[140]!.type;
  const stored = (hash: number) =>
    f.current()[`tooltips/${hash}.json`] ? (f.read(`tooltips/${hash}.json`) as Tooltip) : undefined;
  /** Save texts as the server does: new English starts the clock of what it replaces. */
  const save = (hash: number, texts: Texts, { source }: { source?: string } = {}) => {
    const before = stored(hash);
    const next = structuredClone(before ?? tooltip(hash, ''));
    const stamp = { updatedAt: iso(at), updatedBy: 'alice' };
    if (texts.en !== undefined) next.text.en = { ...next.text.en, text: texts.en, ...stamp };
    for (const [lang, text] of Object.entries(texts))
      if (lang !== 'en')
        next.text[lang as Lang] = {
          text,
          ...stamp,
          sourceUpdatedAt: source ?? next.text.en!.updatedAt,
        };
    f.options.facts[hash] = { name: `T${hash}`, type: factType };
    f.change({ [`tooltips/${hash}.json`]: withReplacedEnglish(before, next, at) });
  };
  const live = () =>
    f.pub.read<LegacyInput>(f.git.tree(f.pub.head(f.options.liveBranch)), 'liveDescriptions.json')!;
  const pending = () => {
    f.pub.bundle();
    return f.pub.read<{ globalsPending: GlobalsPending }>(
      f.git.tree(f.pub.head('editor-data-bundle')),
      'bundle.json',
    )!.globalsPending;
  };
  const opAt = () => {
    const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    const time = Array.from(
      { length: 10 },
      (_, i) => alphabet[Math.floor(at / 32 ** (9 - i)) % 32],
    ).join('');
    return time + A.slice(10, -2) + String(++sequence).padStart(2, '0');
  };
  const publish = async (
    hashes: number[],
    { globals = false, names = ['Beta'] }: { globals?: boolean; names?: readonly string[] } = {},
  ) => {
    const op = opAt();
    const rows = globals
      ? pending()
          .filter(({ id, name }) => names.includes(name) || names.includes(id))
          .map(({ id, digest }) => ({ id, expected: digest }))
      : undefined;
    await f.request(hashes, op, rows);
    await f.pub.run(false);
    const { result } = f.read(paths(op).log);
    return result as Result;
  };
  /** One language only, as a translator publishes it from what Review shows. */
  const translate = async (hashes: number[], lang: 'de' | 'fr', { shared = false } = {}) => {
    const documents = Object.fromEntries(hashes.map((hash) => [hash, stored(hash)!]));
    const preview = await bundleTranslations(f.pub, f.current(), f.git.head(L)!, documents);
    const wanted = (preview.lanes[lang] ?? []).filter((row) =>
      row.kind === 'global' ? shared : hashes.includes(row.hash),
    );
    const rows: TranslationPublishRow[] = wanted.map((row) => {
      if (row.status !== 'ready') throw new Error(row.reason);
      const { expected, english, before, effects } = row;
      const common = { lang, expected, english, before, effects };
      return row.kind === 'global'
        ? { kind: 'global', id: row.id, affected: row.affected, ...common }
        : { kind: 'tooltip', hash: row.hash, ...common };
    });
    const payload: TranslationPublishPayload = {
      kind: 'push',
      opId: opAt(),
      scope: 'translations',
      rows,
      repo: f.options.repo,
      dataBranch: f.options.dataBranch,
      liveBranch: f.options.liveBranch,
      requester: { id: 2, login: 'translator' },
      createdAt: iso(at),
      intentDigest: '',
    };
    payload.intentDigest = await translationPublishIntentDigest(payload);
    const bytes = stableStringify(payload);
    f.change({ [paths(payload.opId).request]: { payload: bytes, sig: f.sign(bytes) } });
    await f.pub.run(false);
    const { result } = f.read(paths(payload.opId).log);
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'done' });
  };
  const batches: string[] = [];
  /** A scheduled publish that is due now. Its texts were written earlier, beside `base`. */
  const batch = async (members: { hash: number; base: Tooltip; proposed: Tooltip }[]) => {
    const alice = { id: 1, login: 'alice' };
    const id = `01K95H000000000000000000B${'ABCDEFGHJKMNPQRSTVWXYZ'[batches.length % 22]}`;
    batches.push(id);
    const op = opAt();
    const stamp = iso(at);
    const notBefore = new Date(Math.floor(at / 60_000) * 60_000).toISOString();
    const hashes = members.map(({ hash }) => hash);
    const record = batchSchema.parse({
      id, name: 'B', createdBy: alice, createdAt: stamp, revision: 2, contentRevision: 1,
      status: 'scheduled', notBefore, zone: 'Europe/Berlin', opId: op, scheduledContentRevision: 1,
      claim: null, result: null,
      events: [{ at: stamp, by: alice, action: 'schedule', revision: 2, contentRevision: 1 }],
    });
    const intent = {
      kind: 'batch' as const, opId: op, repo: f.options.repo, dataBranch: f.options.dataBranch,
      liveBranch: f.options.liveBranch, requester: alice, batchId: id, contentRevision: 1, notBefore,
      hashes, approvedDigest: await approvedDigest(members),
    };
    const bytes = stableStringify({
      ...intent, createdAt: stamp, intentDigest: await batchIntentDigest(intent),
    });
    f.change({
      ...Object.fromEntries(
        members.map(({ hash, base, proposed }) => [
          `schedule/batches/${id}/tooltips/${hash}.json`,
          { hash, base, proposed, baseCommit: f.git.head(D), updatedAt: stamp, updatedBy: 'alice' },
        ]),
      ),
      [`schedule/batches/${id}/batch.json`]: record,
      [paths(op).request]: { payload: bytes, sig: f.sign(bytes) },
      'schedule/due.json': { entries: [{ batchId: id, opId: op, notBefore, claimed: false }] },
      'schedule/index.json': {
        batches: [{ id, name: 'B', status: 'scheduled', notBefore, opId: op, revision: 2, hashes, updatedAt: stamp }],
      },
    });
    await f.pub.run(false);
    return f.read(paths(op).log).result as Result;
  };
  const editorData = () => {
    f.pub.bundle();
    const tree = f.git.tree(f.pub.head('editor-data-bundle'));
    const bundle = bundleSchema.parse(f.pub.read(tree, 'bundle.json'));
    // The fixture has no catalogue pages, so its bundle has no list of the shared texts.
    const entries = Object.keys(f.current())
      .filter((path) => path.startsWith('globals/entries/'))
      .map((path) => f.read(path) as GlobalRecord);
    return {
      bundle: { ...bundle, globals: { ...bundle.globals, entries } },
      aliases: f.options.aliases,
      items: {},
      categories: [],
    } as unknown as EditorData;
  };
  /** Whether Review lists the tooltip as not published yet. */
  const waiting = async (hash: number) => {
    await f.pub.publishBundle();
    const data = editorData();
    expect(data.bundle.translationPublish).toBeDefined();
    return (await pendingTooltips(data)).some((entry) => entry.tooltip.hash === hash);
  };
  /** What Review shows of a tooltip: the marker words of its text and of what it imports. */
  const review = (
    data: EditorData, hash: number, lang: Lang, side: 'live' | 'next', selected: ReadonlySet<number>,
  ) => {
    const shown = side === 'next' ? data.bundle.tooltips[hash]! : (f.read(`live/tooltips/${hash}.json`) as Tooltip);
    vi.useFakeTimers({ toFake: ['Date'], now: at });
    try {
      const cell = publishedCell(data, shown, lang, side, selected);
      const { imports } = publishedGlobals({} as MarkupGlobals, data, cell.language, side, selected);
      const shownText = (text: string) =>
        text.replace(/^export hidden \w+ \([^)]*\)$/gm, '').replace(/^export \w+ \(\n([^)]*)\n\)$/gm, '$1');
      const resolve = (text: string): string =>
        shownText(text).replace(/^import (\w+) from (\d+) *$/gm, (_all, name: string, from: string) => {
          const source = imports![from] ?? 'enMissing';
          return resolve(name === 'main' || source === 'enMissing' ? source : (exportsOf(source)[name] ?? 'enMissing'));
        });
      return markers(resolve(cell.text));
    } finally {
      vi.useRealTimers();
    }
  };
  const langs = ['en', 'de', 'fr'] as const;
  const reviewed = (hashes: readonly number[], data: EditorData, side: 'live' | 'next', selected: ReadonlySet<number>) =>
    hashes.flatMap((hash) =>
      langs.filter((lang) => data.bundle.tooltips[hash]?.text[lang]).map((lang) => [
        `${hash} ${lang} ${side}`, review(data, hash, lang, side, selected),
      ] as const),
    );
  /** Review must show what the publish makes, and then what is out. */
  const done = async (hashes: number[], options?: { globals?: boolean; names?: readonly string[] }) => {
    const before = editorData();
    const selected = new Set([
      ...hashes,
      ...(options?.globals
        ? before.bundle.globalsPending!.filter(({ id, name }) => [id, name].some((it) => (options.names ?? ['Beta']).includes(it))).map(({ id }) => globalKey(id))
        : []),
    ]);
    const next = reviewed(hashes, before, 'next', selected);
    const result = await publish(hashes, options);
    // A removal that every language still waits for changes no file.
    expect(['done', 'unchanged'], JSON.stringify(result)).toContain(result.status);
    expect(result.globalRefusals ?? []).toEqual([]);
    const after = editorData();
    const out = Object.keys(live().perks).map(Number).filter((hash) => hash >= 140 && hash < 999);
    for (const [what, shown] of [...next, ...reviewed(out, after, 'live', new Set())]) {
      const [hash, lang] = what.split(' ');
      expect(`${what}: ${shown.join(' ')}`).toBe(`${what}: ${page(Number(hash), lang as Lang)}`);
    }
  };
  const refused = async (message: string | RegExp, hashes: number[], options?: Parameters<typeof publish>[1]) => {
    const before = f.git.head(L);
    const result = await publish(hashes, options);
    expect([result.error, ...(result.globalRefusals ?? []).map(({ error }) => error)].join()).toMatch(message);
    expect(f.git.head(L)).toBe(before);
  };
  /** The page in both files. They must agree on every marker. */
  const page = (hash: number, lang: Lang) => {
    const input = live();
    const legacy = JSON.parse(Buffer.from(buildLegacy(input, 'clarity')).toString());
    const first = markers(JSON.stringify(legacy[hash].descriptions[lang] ?? ''));
    expect(markers(formatV2Text(input, hash, lang))).toEqual(first);
    return first.join(' ');
  };
  const kept = () =>
    Object.fromEntries(
      (f.current()[removedLinesPath] ? (f.read(removedLinesPath) as RemovedLines).lines : []).map(
        (entry) => [entry.name, Object.keys(entry.kept).sort().join()],
      ),
    );
  const alias = (to: number) => {
    const aliases: Aliases = { 999: { to, kind: 'sandbox' } };
    f.options.aliases = aliases;
    f.options.facts[999] = { name: 'Alias', type: factType };
  };
  const shared = (change: (entry: GlobalRecord) => void) => {
    const entry = f.read(f.entryPath) as GlobalRecord;
    change(entry);
    f.change({ [f.entryPath]: entry });
  };
  /**
   * Save a shared text by its name, as the server does; null removes it. Translations count for
   * the English beside them, or for the one named by `source`.
   */
  const entries = () => Object.keys(f.current()).filter((key) => key.startsWith('globals/entries/'));
  /** By name, or by id where a name is not enough. */
  const pathOf = (name: string, kind?: string) =>
    entries().find((key) => [f.read(key).name, f.read(key).id].includes(name) && (!kind || f.read(key).kind === kind))!;
  /** Give a shared text a new name, as the server does: every saved text follows. */
  const rename = (id: string, to: string) => {
    const path = pathOf(id);
    const entry = f.read(path) as GlobalRecord;
    const from = entry.name;
    const renames = [{ kind: entry.kind, from, to }];
    entry.nameHistory.push({ name: from, revision: entry.revision, at: iso(at), by: 'alice' } as never);
    entry.name = to;
    entry.revision = `r${++sequence}`;
    f.change({ [path]: entry });
    for (const key of entries()) {
      const other = f.read(key) as GlobalRecord;
      const body = other.definitions;
      const before = stableStringify(body);
      if (other.tombstone) continue;
      for (const [lang, definition] of Object.entries(body)) {
        const next = rewriteGlobalRenames(definition.body, renames);
        if (next !== definition.body) Object.assign(definition, { body: next, revision: `r${++sequence}${lang}` });
      }
      if (stableStringify(body) !== before) f.change({ [key]: { ...other, revision: `r${++sequence}` } });
    }
    for (const key of Object.keys(f.current()).filter((key) => /^tooltips\/\d{3}\.json$/.test(key))) {
      const doc = f.read(key) as Tooltip;
      const next = rewriteTooltipGlobals(doc, renames);
      if (next !== doc) f.change({ [key]: next });
    }
  };
  /** A new shared text with the kind of another one, and with the name of that one if it is removed. */
  const fresh = (like: string, id: string, texts: Texts, name?: string) => {
    const old = f.read(pathOf(like)) as GlobalRecord;
    const stamp = { updatedAt: iso(at), updatedBy: 'alice' };
    f.change({
      [`globals/entries/${id}.json`]: {
        version: 1, id, kind: old.kind, name: name ?? old.name, revision: `r${++sequence}`, nameHistory: [],
        definitions: Object.fromEntries(Object.entries(texts).map(([lang, body]) => [
          lang, { body, revision: `r${sequence}${lang}`, ...stamp, ...(lang !== 'en' && { sourceUpdatedAt: iso(at) }) },
        ])),
      },
    });
  };
  /** Remove a shared text in one translation only. */
  const drop = (name: string, lang: 'de' | 'fr') => {
    const path = pathOf(name);
    const entry = f.read(path) as GlobalRecord;
    delete entry.definitions[lang];
    entry.revision = `r${++sequence}`;
    f.change({ [path]: entry });
  };
  const text = (name: string, texts: Texts | null, { source, kind }: { source?: string; kind?: string } = {}) => {
    const path = pathOf(name, kind);
    const entry = f.read(path) as GlobalRecord;
    entry.revision = `r${++sequence}`;
    if (texts === null) entry.tombstone = { at: iso(at), by: 'alice' };
    else {
      delete entry.tombstone;
      const { definitions } = entry;
      for (const [key, body] of Object.entries(texts)) {
        const lang = key as Lang;
        const before = definitions[lang];
        const next = {
          ...(before ?? definitions.en!), body, updatedAt: iso(at), revision: `${entry.revision}${lang}`,
        };
        delete next.provenance;
        delete next.replaced;
        if (lang === 'en') {
          const replaced = replacedEnglish(before, next, at);
          if (replaced) next.replaced = replaced;
        } else next.sourceUpdatedAt = source ?? definitions.en!.updatedAt;
        definitions[lang] = next;
      }
    }
    f.change({ [path]: entry });
  };
  const idOf = (name: string) =>
    f.saved.entries.find((entry: GlobalRecord) => entry.name === name)?.id;
  return {
    ...f, save, text, rename, drop, fresh, idOf, batch, reviewed, stored, waiting, live, pending, editorData, review, publish, translate, done, refused, page, kept, alias, shared,
    pass: (time: number) => (at += time),
    time: () => at,
  };
}
