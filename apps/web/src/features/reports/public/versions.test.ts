import { describe, expect, it } from 'vitest';
import type { ReportCatalog } from '../../../services/reports';
import { counterpartOf, reportVersion } from './versions';

const entry = (owner: number, variant: string, category = 'weapon-trait') => ({
  owner,
  langs: ['en'],
  variant,
  name: 'Name',
  icon: '',
  category,
  type: 'Weapon Trait',
});
const catalog: ReportCatalog = {
  v: 1,
  sourceCommit: 'a'.repeat(40),
  items: {
    '10': entry(10, 'base'),
    '11': entry(10, 'enhanced', 'enhanced-weapon-trait'),
    '12': entry(10, 'enhanced', 'enhanced-weapon-trait'),
    '20': entry(20, 'base', 'origin-trait'),
    '21': entry(20, 'override:21', 'enhanced-origin-trait'),
    '30': entry(30, 'base', 'exotic-armor'),
    // An enhanced entry whose base is not in the catalog.
    '41': entry(40, 'override:41', 'enhanced-weapon-trait'),
  },
};

describe('enhanced pairs', () => {
  it('pairs base and enhanced (derived and override) entries both ways', () => {
    expect(counterpartOf(catalog, 10)).toBe(11);
    expect(counterpartOf(catalog, 11)).toBe(10);
    expect(counterpartOf(catalog, 12)).toBe(10);
    expect(counterpartOf(catalog, 20)).toBe(21);
    expect(counterpartOf(catalog, 21)).toBe(20);
  });

  it('has no counterpart for single entries, missing bases, or unknown hashes', () => {
    expect(counterpartOf(catalog, 30)).toBeUndefined();
    expect(counterpartOf(catalog, 41)).toBeUndefined();
    expect(counterpartOf(catalog, 99)).toBeUndefined();
  });

  it('names the version on receipts only where two versions exist', () => {
    expect(reportVersion(catalog, 10, 'base')).toBe('Base');
    expect(reportVersion(catalog, 11, 'enhanced')).toBe('Enhanced');
    expect(reportVersion(catalog, 41, 'override:41')).toBe('Enhanced');
    expect(reportVersion(catalog, 30, 'base')).toBeUndefined();
  });
});
