import { describe, expect, it } from 'vitest';
import type { Tooltip } from '@clarity/core';
import {
  classifyRevision,
  carriedFromTrailer,
  changesFromTrailer,
  englishScope,
  isRelevant,
  noImpactFromTrailer,
  projectHistory,
  viewScope,
} from './scope';
import { revertDraft, restoreLegacyText } from './revert';

const stamp = { updatedAt: '2026-10-01T00:00:00Z', updatedBy: 'a' };
const current: Tooltip = {
  hash: 1,
  associated: [{ hash: 2, kind: 'related' as const }],
  text: {
    en: { text: 'Current', ...stamp },
    de: { text: 'Aktuell', ...stamp },
    fr: { text: 'Actuel', ...stamp },
  },
};
const old: Tooltip = {
  hash: 1,
  associated: [],
  text: {
    en: { text: 'Old', ...stamp },
    de: { text: 'Alt', ...stamp },
    fr: { text: 'Vieux', ...stamp },
  },
};
describe('history view scope', () => {
  it('classifies single-language, multilingual, shared-only, and initial/deleted revisions', () => {
    const german = { ...current, text: { ...current.text, de: old.text.de } };
    expect(classifyRevision(current, german)).toEqual({ languages: ['de'], fields: [] });
    expect(isRelevant(classifyRevision(current, german), englishScope)).toBe(false);
    expect(isRelevant(classifyRevision(current, german), viewScope('de', false))).toBe(true);
    expect(classifyRevision(current, old)).toEqual({
      languages: ['en', 'de', 'fr'],
      fields: ['associated'],
    });
    expect(classifyRevision(current, { ...current, associated: [] })).toEqual({
      languages: [],
      fields: ['associated'],
    });
    expect(isRelevant(classifyRevision(null, old), englishScope)).toBe(true);
    expect(isRelevant(classifyRevision(current, null), englishScope)).toBe(true);
  });
  it('projects both sides of comparison without hidden text or fields', () => {
    const scope = viewScope('de', true);
    const before = projectHistory(old, scope)!;
    const after = projectHistory(current, scope)!;
    expect(Object.keys(before.text)).toEqual(['en', 'de']);
    expect(Object.keys(after.text)).toEqual(['en', 'de']);
    expect(before.associated).toEqual(after.associated);
    expect(projectHistory(null, scope)).toBeNull();
  });
  it('restores English and shown fields while preserving German, French, and hidden metadata', () => {
    const result = revertDraft(current, old, { id: 1, login: 'a', role: 'editor' }, englishScope);
    expect(result.text.en).toEqual(old.text.en);
    expect(result.text.de).toEqual(current.text.de);
    expect(result.text.fr).toEqual(current.text.fr);
    expect(result.associated).toEqual(old.associated);
    expect(current.text.en?.text).toBe('Current');
  });
  it('intersects translator permissions with the shown language, always preserving English', () => {
    const result = revertDraft(
      current,
      old,
      { id: 1, login: 't', role: 'translator', languages: ['en', 'de', 'fr'] },
      viewScope('de', false),
    );
    expect(result.text.en).toEqual(current.text.en);
    expect(result.text.de).toEqual(old.text.de);
    expect(result.text.fr).toEqual(current.text.fr);
    expect(result.associated).toEqual(current.associated);
  });
  it('restores only legacy English text, preserving hidden languages and shared fields', () => {
    const result = restoreLegacyText(current, old, { id: 1, login: 'a', role: 'editor' }, true);
    expect(result.text.en).toEqual(old.text.en);
    expect(result.text.de).toEqual(current.text.de);
    expect(result.associated).toEqual(current.associated);
  });
});

it('reads the "No translation impact" audit line only from the Worker-written final block', () => {
  const saved =
    'Fix typo\n\nClarity-No-Translation-Impact: 123,77\nClarity-Changed: 123=en;77=en;8=en';
  expect(noImpactFromTrailer(saved, 123)).toBe(true);
  expect(noImpactFromTrailer(saved, 77)).toBe(true);
  expect(noImpactFromTrailer(saved, 8)).toBe(false);
  expect(noImpactFromTrailer(saved, 12)).toBe(false);
  expect(noImpactFromTrailer(saved.replace(/\n/g, '\r\n'), 123)).toBe(true);
  // A commit message's own text cannot forge it: the Worker's block follows it.
  expect(
    noImpactFromTrailer(
      'Fix\n\nClarity-No-Translation-Impact: 123\n\nClarity-Changed: 123=en',
      123,
    ),
  ).toBe(false);
  expect(noImpactFromTrailer('Clarity-No-Translation-Impact: 123', 123)).toBe(false);
  expect(noImpactFromTrailer('Fix\n\nClarity-Changed: 123=en', 123)).toBe(false);
});

it('reads only this tooltip from the last save trailer, and rejects unknown hints', () => {
  expect(
    changesFromTrailer(
      'Batch\n\nClarity-Changed: 123=fr\n\nClarity-Changed: 123=en,associations;124=de',
      123,
    ),
  ).toEqual({ languages: ['en'], fields: ['associated'] });
  expect(changesFromTrailer('Clarity-Changed: 123=en;124=de', 124)).toEqual({
    languages: ['de'],
    fields: [],
  });
  expect(changesFromTrailer('Clarity-Changed: 123=none', 123)).toEqual({
    languages: [],
    fields: [],
  });
  for (const message of [
    'Old revision',
    'Clarity-Changed: 123=en,unknown',
    'Clarity-Changed: 123=en;123=de',
    'Clarity-Changed: 456=fr',
  ])
    expect(changesFromTrailer(message, 123)).toBeUndefined();
});

it('reads per-tooltip carry hints independently of trailer order, including CRLF', () => {
  for (const lines of [
    'Clarity-Changed: 123=en,de;456=en,it\nClarity-Carried: 123=de,fr;456=it',
    'Clarity-Carried: 123=de,fr;456=it\nClarity-Changed: 123=en,de;456=en,it',
  ]) {
    const message = `Balance\n\nClarity-No-Translation-Impact: 123\n${lines}`;
    expect(carriedFromTrailer(message, 123)).toEqual(['de', 'fr']);
    expect(carriedFromTrailer(message.replaceAll('\n', '\r\n'), 456)).toEqual(['it']);
    expect(carriedFromTrailer(message, 12)).toEqual([]);
    expect(changesFromTrailer(message, 123)?.languages).toEqual(['en', 'de']);
    expect(noImpactFromTrailer(message, 123)).toBe(true);
  }
});
it('ignores absent, forged body, and malformed carry hints without errors', () => {
  for (const value of [
    '',
    'de,fr',
    '123=en',
    '123=xx',
    '123=de,de',
    '123=de;123=fr',
    '123=de;',
    '123=de;456=xx',
  ]) {
    expect(carriedFromTrailer(`Save\n\nClarity-Carried: ${value}`, 123)).toEqual([]);
  }
  expect(
    carriedFromTrailer('Clarity-Carried: 123=de\n\nSave\n\nClarity-Changed: 123=en', 123),
  ).toEqual([]);
  expect(
    carriedFromTrailer('Save\n\nClarity-Carried: 123=de\nClarity-Carried: 123=fr', 123),
  ).toEqual([]);
});
