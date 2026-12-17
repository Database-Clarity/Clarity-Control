import { describe, expect, it } from 'vitest';
import type { Tooltip } from '../schemas.js';
import { globalLibraries, removedGlobalDocument } from './document.js';

const stamp = '2026-01-01T00:00:00Z';
const cell = (text: string) => ({ text, updatedAt: stamp, updatedBy: 'alice' });
const global = (name: string, text: string, hash = 2): Tooltip => ({
  hash,
  custom: { name, categoryId: 'globals' },
  associated: [],
  text: { en: cell(text) },
});
const saved: Record<string, Tooltip> = {
  2: {
    hash: 2,
    associated: [],
    text: { en: cell('// kept\nvar Alpha = 10\nvar Beta = 20'), de: cell('var Alpha = 11') },
  },
  3: { hash: 3, associated: [], text: { en: cell('title Info (\nUses #Alpha\n)') } },
};
const text = (libraries: Record<string, Tooltip>, hash: number, lang: 'de' | 'en' = 'en') =>
  libraries[hash]!.text[lang]?.text;

describe('globalLibraries', () => {
  it('returns the saved documents unchanged without changes', () => {
    const libraries = globalLibraries(saved, []);
    expect(libraries[2]).toEqual(saved[2]);
    expect(libraries[3]).toEqual(saved[3]);
  });

  it('applies edits, names, new globals, and removals, and keeps everything else', () => {
    const alpha = { ...global('Alpha', '10'), text: { en: cell('10'), de: cell('11') } };
    const libraries = globalLibraries(saved, [
      { base: alpha, next: { ...alpha, text: { ...alpha.text, en: cell('12') } } },
      { base: global('Beta', '20'), next: global('Renamed', '20') },
      { base: null, next: global('barrier', 'Text', 1) },
      {
        base: global('Info', 'Uses #Alpha', 3),
        next: removedGlobalDocument(global('Info', 'Uses #Alpha', 3), stamp),
      },
    ]);
    expect(text(libraries, 2)).toBe('// kept\nvar Alpha = 12\nvar Renamed = 20');
    expect(text(libraries, 2, 'de')).toBe('var Alpha = 11');
    expect(text(libraries, 1)).toContain('export barrier (\nText\n)');
    expect(text(libraries, 3)).not.toContain('Info');
  });

  it('writes a new name into every global that uses the old one', () => {
    const libraries = globalLibraries(saved, [
      { base: global('Alpha', '10'), next: global('Omega', '10') },
    ]);
    expect(text(libraries, 2)).toContain('var Omega = 10');
    expect(text(libraries, 3)).toContain('Uses #Omega');
  });

  it('keeps the saved declaration while a draft cannot be stored', () => {
    const libraries = globalLibraries(saved, [
      { base: global('Info', 'x', 3), next: global('Info', '', 3) },
      { base: global('Beta', '20'), next: global('Alpha', '21') },
      { base: null, next: global('two words', '1') },
    ]);
    expect(text(libraries, 3)).toBe(text(saved, 3));
    expect(text(libraries, 2)).toBe('// kept\nvar Alpha = 10\nvar Beta = 21');
  });
});
