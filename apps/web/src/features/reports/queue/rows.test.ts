import { describe, expect, it } from 'vitest';
import type { ListRow } from './listApi';
import { buildRows, listItems, renderedRows, shortAge, shownRows, type QueueRow } from './rows';

const list = (patch: Partial<ListRow> & { owner_hash: number }): ListRow => ({
  lang: 'en',
  reports: 1,
  created_at: 1000,
  has_role: false,
  has_account: false,
  ...patch,
});
const view = {
  query: '',
  kind: '',
  language: '',
  reporter: '' as const,
  order: 'most' as const,
};
const keys = (rows: QueueRow[]) => rows.map((row) => row.key);

describe('Reports list rows', () => {
  const rows = buildRows(
    [
      list({ owner_hash: 1, reports: 2, created_at: 50, kind_counts: { wording: 2 } }),
      list({
        owner_hash: 2,
        lang: 'de',
        reports: 5,
        has_account: true,
        dominant_kind: 'wrong-value',
        kind_counts: { 'wrong-value': 3, wording: 2 },
        has_proof: true,
      }),
      list({ owner_hash: 3, lang: 'fr', reports: 2, created_at: 10, has_role: true }),
    ],
    null,
    null,
  );

  it('orders by most reports, oldest first, and keeps the Worker facts when it sends them', () => {
    expect(keys(shownRows(rows, view))).toEqual(['2:de', '3:fr', '1:en']);
    expect(keys(shownRows(rows, { ...view, order: 'oldest' }))).toEqual(['3:fr', '1:en', '2:de']);
    expect(rows[1]).toMatchObject({ trust: 'account', kind: 'wrong-value', proof: true });
    // An older Worker says nothing about kinds or proof: the row says nothing either.
    expect(rows[2]).toMatchObject({ trust: 'role', kind: null, kinds: null, proof: null });
  });

  it('filters by kind membership, language, reporter, and Find over hash and language', () => {
    expect(keys(shownRows(rows, { ...view, kind: 'wording' }))).toEqual(['2:de', '1:en']);
    expect(keys(shownRows(rows, { ...view, language: 'fr' }))).toEqual(['3:fr']);
    expect(keys(shownRows(rows, { ...view, reporter: 'account' }))).toEqual(['2:de', '3:fr']);
    expect(keys(shownRows(rows, { ...view, reporter: 'role' }))).toEqual(['3:fr']);
    expect(keys(shownRows(rows, { ...view, query: 'german' }))).toEqual(['2:de']);
    expect(keys(shownRows(rows, { ...view, query: '3' }))).toEqual(['3:fr']);
  });

  it('drops languages a translator may not read, even if the Worker sent them', () => {
    expect(
      keys(buildRows([list({ owner_hash: 1 }), list({ owner_hash: 2, lang: 'de' })], null, ['de'])),
    ).toEqual(['2:de']);
  });

  it('groups By category under collapsible headings', () => {
    const grouped = rows.map((row, i) => ({ ...row, category: i < 2 ? 'Weapon Perks' : 'Mods' }));
    const items = listItems(grouped, 'category', ['Mods']);
    expect(
      items.map((item) =>
        item.type === 'header' ? `# ${item.label} ${item.count}` : item.row.key,
      ),
    ).toEqual(['# Weapon Perks 2', '1:en', '2:de', '# Mods 1']);
  });

  it('says how old the oldest report is', () => {
    const now = 1_000_000_000;
    expect(shortAge(now - 120, now)).toBe('2 min');
    expect(shortAge(now - 21 * 3600, now)).toBe('21 h');
    expect(shortAge(now - 3 * 86400, now)).toBe('3 d');
    expect(shortAge(now - 70 * 86400, now)).toBe('2 mo');
  });
});

describe('rendered rows', () => {
  it('a collapsed group contributes no rows to keys and selection', () => {
    const rows = buildRows(
      [list({ owner_hash: 1 }), list({ owner_hash: 2 }), list({ owner_hash: 3 })],
      null,
      null,
    ).map((row, i) => ({ ...row, category: i < 2 ? 'Weapon Traits' : 'Mods' }));
    const items = listItems(rows, 'category', ['Weapon Traits']);
    expect(renderedRows(items).map((row) => row.key)).toEqual(['3:en']);
  });
});
