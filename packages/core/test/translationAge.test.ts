import { describe, expect, it } from 'vitest';
import {
  exportLegacy,
  firstEnglishChange,
  publishableHash,
  replacedEnglish,
  translationMaxAge,
  translationStateOf,
  translationTooOld,
  usesEnglishFallback,
  withReplacedEnglish,
  type Tooltip,
} from '../src/index.js';
import { changedFields } from '../src/schedule/fields.js';

const day = 24 * 60 * 60 * 1000;
const start = Date.parse('2026-01-01T00:00:00Z');
const iso = (days: number) => new Date(start + days * day).toISOString();
const english = (updatedAt: string, replaced?: Record<string, string>) => ({
  text: 'text',
  updatedAt,
  updatedBy: 'alice',
  ...(replaced && { replaced }),
});

describe('the first English change after a translation', () => {
  it('is when its English was replaced, not when that English was written', () => {
    // A batch written on day 5 goes live on day 20.
    expect(firstEnglishChange(english(iso(5), { [iso(0)]: iso(20) }), iso(0))).toBe(
      Date.parse(iso(20)),
    );
  });

  it('is never for the current English, and for a source without English', () => {
    expect(firstEnglishChange(english(iso(5)), iso(5))).toBeUndefined();
    expect(firstEnglishChange(english(iso(5)), undefined)).toBeUndefined();
    expect(firstEnglishChange(undefined, iso(5))).toBeUndefined();
  });

  it('is the first later revision for a source that the record does not hold', () => {
    const en = english(iso(50), { [iso(10)]: iso(30), [iso(30)]: iso(50) });
    expect(firstEnglishChange(en, iso(5))).toBe(Date.parse(iso(10)));
    expect(firstEnglishChange(en, iso(40))).toBe(Date.parse(iso(50)));
  });

  it('is not hidden by a batch that was written before a later change', () => {
    // "A", changed on day 55 and back on day 60. The batch of day 50 goes live on day 200, when
    // the entry for day 0 has left the record.
    let tooltip = { text: { en: english(iso(0)), de: { ...english(iso(0)), sourceUpdatedAt: iso(0) } } };
    for (const [written, live] of [[55, 55], [60, 60], [50, 200]] as const)
      tooltip = withReplacedEnglish(
        tooltip,
        { text: { ...tooltip.text, en: english(iso(written)) } },
        start + live * day,
      );
    expect(tooltip.text.en).not.toHaveProperty(['replaced', iso(0)]);
    expect(firstEnglishChange(tooltip.text.en, iso(0))).toBe(Date.parse(iso(55)));
  });

  describe('for a translation marked outdated on purpose, 1 ms before an English', () => {
    const before = (days: number) => new Date(Date.parse(iso(days)) - 1).toISOString();
    const saved = (en: ReturnType<typeof english>, source: string) => ({
      text: { en, de: { ...english(iso(0)), sourceUpdatedAt: source } },
    });

    it('is when that English went live, however early it was written', () => {
      // Written on day 5, live on day 200; replaced on day 230.
      const live = english(iso(5), { [iso(0)]: iso(200) });
      expect(firstEnglishChange(live, before(5))).toBe(Date.parse(iso(200)));
      const { en } = withReplacedEnglish(
        saved(live, before(5)),
        saved(english(iso(230)), before(5)),
        start + 230 * day,
      ).text;
      expect(firstEnglishChange(en, before(5))).toBe(Date.parse(iso(200)));
      expect(firstEnglishChange(en, iso(5))).toBe(Date.parse(iso(230)));
      expect(firstEnglishChange(en, iso(3))).toBe(Date.parse(iso(200)));
    });

    it('is the same for batch English that is older than the English it replaces', () => {
      const { en } = withReplacedEnglish(
        saved(english(iso(100)), iso(100)),
        saved(english(iso(5)), before(5)),
        start + 200 * day,
      ).text;
      expect(firstEnglishChange(en, before(5))).toBe(Date.parse(iso(200)));
    });

    it('is when that English was replaced, for a mark made after that', () => {
      // A number typed out in a translation of the English of day 0 (schedule/validation.ts).
      const en = english(iso(180), { [iso(0)]: iso(180) });
      expect(firstEnglishChange(en, before(0))).toBe(Date.parse(iso(180)));
    });

    it.each([0, 100])('keeps its answer while old entries leave the record: %s', (replaced) => {
      let tooltip = saved(english(iso(5), { [iso(replaced)]: iso(200) }), before(5));
      for (const at of [230, 260, 295, 330, 400, 500]) {
        tooltip = withReplacedEnglish(
          tooltip,
          saved(english(iso(at)), before(5)),
          start + at * day,
        );
        expect(translationTooOld(tooltip.text.en, before(5), start + at * day)).toBe(at > 290);
      }
    });
  });

  it('ends the translation strictly past 90 days', () => {
    const en = english(iso(5), { [iso(0)]: iso(5) });
    const end = Date.parse(iso(5)) + translationMaxAge;
    expect(translationTooOld(en, iso(0), end)).toBe(false);
    expect(translationTooOld(en, iso(0), end + 1)).toBe(true);
  });
});

it('calls a translation outdated exactly when its clock runs', () => {
  const state = (en: ReturnType<typeof english>, source: number) =>
    translationStateOf(
      {
        hash: 140,
        associated: [],
        text: { en, de: { ...english(iso(0)), sourceUpdatedAt: iso(source) } },
      },
      'de',
      start + 300 * day,
    );
  // Newer English that an older batch English replaced on day 200.
  const en = english(iso(5), { [iso(100)]: iso(200) });
  expect(state(en, 100)).toMatchObject({
    state: 'outdated',
    ageMs: 100 * day,
    exportedInEnglish: true,
  });
  expect(state(en, 5)).toEqual({ state: 'current' });
});

describe('the record of replaced English', () => {
  const edits = (count: number, gap: number) => {
    let en = english(iso(0));
    for (let i = 1; i <= count; i++) {
      const next = english(iso(i * gap));
      const replaced = replacedEnglish(en, next, start + i * gap * day);
      en = english(next.updatedAt, replaced);
    }
    return en;
  };

  it('drops what no translation needs any more', () => {
    expect(replacedEnglish(english(iso(0)), english(iso(0)), start + day)).toBeUndefined();
    const weekly = edits(100, 7);
    // 90 days of weekly edits, and the newest older one.
    expect(Object.keys(weekly.replaced!)).toHaveLength(14);
    expect(translationTooOld(weekly, iso(0), start + 700 * day)).toBe(true);
  });

  it('gives every translation the same answer as the whole record', () => {
    const whole: Record<string, string> = {};
    for (let i = 0; i < 100; i++) whole[iso(i * 7)] = iso((i + 1) * 7);
    const [short, full] = [edits(100, 7), english(iso(700), whole)];
    for (let i = 0; i <= 100; i++)
      expect(translationTooOld(short, iso(i * 7), start + 700 * day)).toBe(
        translationTooOld(full, iso(i * 7), start + 700 * day),
      );
  });

  it('is never what a tab sent', () => {
    const before = { text: { en: english(iso(0)) } };
    const sent = { text: { en: english(iso(1), { [iso(0)]: iso(-300) }) } };
    expect(withReplacedEnglish(before, sent, start + day).text.en.replaced).toEqual({
      [iso(0)]: iso(1),
    });
    expect(withReplacedEnglish(before, sent, undefined).text.en.replaced).toBeUndefined();
  });

  it('reaches no file, no publish hash, and no list of changed fields', async () => {
    const tooltip = (replaced?: Record<string, string>): Tooltip => ({
      hash: 140,
      associated: [],
      text: {
        en: english(iso(1), replaced),
        de: { ...english(iso(0)), text: 'Text', sourceUpdatedAt: iso(0) },
      },
    });
    const [plain, recorded] = [tooltip(), tooltip({ [iso(0)]: iso(1) })];
    expect(exportLegacy([recorded], start)).toEqual(exportLegacy([plain], start));
    expect(await publishableHash(recorded)).toBe(await publishableHash(plain));
    expect(changedFields(plain, recorded)).toEqual([]);
  });
});

it('keeps the older rule without a time', () => {
  const tooltip: Tooltip = {
    hash: 140,
    associated: [],
    text: {
      en: english(iso(200), { [iso(0)]: iso(200) }),
      de: { ...english(iso(0)), sourceUpdatedAt: iso(0) },
    },
  };
  expect(usesEnglishFallback(tooltip, 'de')).toBe(true);
  expect(usesEnglishFallback(tooltip, 'de', start + 200 * day)).toBe(false);
});
