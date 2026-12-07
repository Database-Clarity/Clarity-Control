import { describe, expect, it } from 'vitest';
import { type DateSettings, exactDate, formatDate, unknownTime, zonedNotBefore } from './date';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { chosenNotBefore, defaultTime, interpret, offsetLabel, utcLabel, wallClock, zoneOptions } from './scheduleTime';

describe("date", () => {
const iso = '2023-02-12T20:12:00Z';

const settings = (
  dateFormat: DateSettings['dateFormat'],
  timeDisplay: DateSettings['timeDisplay'],
  timeZone = 'UTC',
): DateSettings => ({ dateFormat, timeDisplay, timeZone });


describe('formatDate', () => {
  it.each([
    ['dmy', 'date', 'UTC', '12 Feb 2023'],
    ['dmy', 'datetime', 'UTC', '12 Feb 2023, 20:12 UTC'],
    ['iso', 'date', 'UTC', '2023-02-12'],
    ['iso', 'datetime', 'UTC', '2023-02-12 20:12 UTC'],
    ['mdy', 'date', 'UTC', '02/12/2023'],
    ['mdy', 'datetime', 'UTC', '02/12/2023, 8:12 PM UTC'],
    // Time zones move the calendar day, not just the clock.
    ['dmy', 'datetime', 'Europe/Berlin', '12 Feb 2023, 21:12'],
    ['iso', 'datetime', 'Asia/Tokyo', '2023-02-13 05:12'],
    ['mdy', 'datetime', 'America/Los_Angeles', '02/12/2023, 12:12 PM'],
    ['dmy', 'date', 'Pacific/Kiritimati', '13 Feb 2023'],
  ] as const)('%s / %s / %s', (format, display, zone, expected) => {
    expect(formatDate(iso, settings(format, display, zone))).toBe(expected);
  });

  it('formats midnight as 00:00 and 12 AM', () => {
    const midnight = '2023-02-12T00:05:00Z';
    expect(formatDate(midnight, settings('iso', 'datetime'))).toBe('2023-02-12 00:05 UTC');
    expect(formatDate(midnight, settings('mdy', 'datetime'))).toBe('02/12/2023, 12:05 AM UTC');
  });

  it('uses Intl for auto in the given locale and zone', () => {
    const expected = new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Tokyo',
    }).format(new Date(iso));
    expect(formatDate(iso, settings('auto', 'datetime', 'Asia/Tokyo'), { locale: 'en-GB' })).toBe(
      expected,
    );
    expect(formatDate(iso, settings('auto', 'date', 'UTC'), { locale: 'en-US' })).toBe(
      'Feb 12, 2023',
    );
    // auto zone = browser zone
    expect(formatDate(iso, settings('auto', 'datetime', 'auto'))).toBe(
      new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(iso),
      ),
    );
  });

  it('formats relative times, with the exact date still available', () => {
    const now = Date.parse(iso);
    const relative = settings('dmy', 'relative');
    expect(formatDate(now - 3 * 86_400_000, relative, { now })).toBe('3 days ago');
    expect(formatDate(now - 2 * 3_600_000, relative, { now })).toBe('2 hours ago');
    expect(formatDate(now - 86_400_000, relative, { now })).toBe('yesterday');
    expect(formatDate(now - 400 * 86_400_000, relative, { now })).toBe('last year');
    expect(formatDate(now + 5 * 60_000, relative, { now })).toBe('in 5 minutes');
    expect(formatDate(now - 10_000, relative, { now })).toBe('this minute');
    expect(exactDate(now, relative)).toBe('12 Feb 2023, 20:12 UTC');
  });

  it('accepts numbers and dates, and reports invalid values', () => {
    expect(formatDate(Date.parse(iso), settings('iso', 'date'))).toBe('2023-02-12');
    expect(formatDate(new Date(iso), settings('iso', 'date'))).toBe('2023-02-12');
    for (const bad of ['not a date', '', undefined, null, NaN]) {
      expect(formatDate(bad, settings('dmy', 'datetime'))).toBe(unknownTime);
    }
  });
});


describe('zonedNotBefore', () => {
  const now = new Date('2026-11-14T00:00:00.000Z');
  it('shows the device zone, then UTC', () => {
    expect(zonedNotBefore('2026-12-03T16:00:00.000Z', now, 'Europe/Berlin')).toBe(
      'Thu 3 Dec 17:00 · 16:00 UTC',
    );
    expect(zonedNotBefore('2026-12-03T16:00:00.000Z', now, 'UTC')).toBe('Thu 3 Dec 16:00 UTC');
    expect(zonedNotBefore('2026-12-03T16:00:00.000Z', now, 'unknown')).toBe('Thu 3 Dec 16:00 UTC');
  });
  it('names the UTC day when it differs, and the year outside this one', () => {
    expect(zonedNotBefore('2026-12-03T23:30:00.000Z', now, 'Asia/Tokyo')).toBe(
      'Fri 4 Dec 08:30 · Thu 3 Dec 23:30 UTC',
    );
    expect(zonedNotBefore('2027-01-05T09:00:00.000Z', now, 'Europe/Berlin')).toBe(
      'Tue 5 Jan 2027 10:00 · 09:00 UTC',
    );
  });
});
});

describe("dateSites", () => {
const root = join(import.meta.dirname, '../..');

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$|testSupport/.test(entry.name)
      ? [path]
      : [];
  });
}

const name = (path: string) => relative(root, path).split(sep).join('/');


describe('rendered dates go through the shared formatter', () => {
  it('has no ad-hoc date formatting outside services/format and ui/When', () => {
    const offenders = sources(root)
      .filter((path) => !name(path).startsWith('services/format/') && name(path) !== 'ui/When.tsx')
      .filter((path) =>
        /toLocale(Date|Time)?String\(|Intl\.DateTimeFormat|toUTCString\(/.test(
          readFileSync(path, 'utf8'),
        ),
      )
      .map(name);
    expect(offenders).toEqual([]);
  });

  it('uses toISOString only to stamp data, never as JSX text', () => {
    const offenders = sources(root)
      .filter((path) => path.endsWith('.tsx') && name(path) !== 'ui/When.tsx')
      .filter((path) =>
        /\{[^{}]*toISOString\(\)[^{}]*\}/.test(
          readFileSync(path, 'utf8').replaceAll('new Date().toISOString()', ''),
        ),
      )
      .map(name);
    expect(offenders).toEqual([]);
  });
});
});

describe("scheduleTime", () => {
const now = Date.parse('2026-11-13T12:00:00.000Z');


describe('schedule dialog time rules', () => {
  it('turns a zoned minute into its UTC notBefore with the offset', () => {
    const choice = interpret('2026-12-03', '17:00', 'Europe/Berlin', null);
    expect(choice).toEqual({
      kind: 'exact',
      notBefore: '2026-12-03T16:00:00.000Z',
      offsetMinutes: 60,
    });
    expect(chosenNotBefore(choice, now)).toMatchObject({
      notBefore: '2026-12-03T16:00:00.000Z',
      offsetMinutes: 60,
    });
    expect(offsetLabel(60)).toBe('UTC+01:00');
    expect(offsetLabel(-210)).toBe('UTC−03:30');
    expect(offsetLabel(0)).toBe('UTC');
    expect(utcLabel('2026-12-03T16:00:00.000Z', '2026-12-03')).toBe('16:00 UTC');
  });

  it('names the UTC day when it differs from the chosen date', () => {
    const choice = interpret('2026-12-03', '20:00', 'America/Los_Angeles', null);
    expect(choice).toMatchObject({ kind: 'exact', notBefore: '2026-12-04T04:00:00.000Z' });
    expect(utcLabel('2026-12-04T04:00:00.000Z', '2026-12-03')).toBe('Fri 4 Dec 04:00 UTC');
  });

  it('refuses a time the zone skips (DST gap)', () => {
    // Berlin skips 02:00-03:00 on 28 March 2027.
    const choice = interpret('2027-03-28', '02:30', 'Europe/Berlin', null);
    expect(choice.kind).toBe('gap');
    const result = chosenNotBefore(choice, now);
    expect('error' in result && result.error).toContain('does not exist in Europe/Berlin');
  });

  it('asks which offset for a repeated hour, then takes the chosen one', () => {
    // Berlin repeats 02:00-03:00 on 31 October 2027 (CEST, then CET).
    const open = interpret('2027-10-31', '02:30', 'Europe/Berlin', null);
    expect(open).toMatchObject({
      kind: 'overlap',
      options: [
        { notBefore: '2027-10-31T00:30:00.000Z', offsetMinutes: 120 },
        { notBefore: '2027-10-31T01:30:00.000Z', offsetMinutes: 60 },
      ],
      chosen: null,
    });
    const unchosen = chosenNotBefore(open, now);
    expect('error' in unchosen && unchosen.error).toContain('happens twice');
    expect(
      chosenNotBefore(interpret('2027-10-31', '02:30', 'Europe/Berlin', 60), now),
    ).toMatchObject({
      notBefore: '2027-10-31T01:30:00.000Z',
      offsetMinutes: 60,
    });
  });

  it('applies the admission bounds: at least 3 minutes ahead, within 366 days', () => {
    const soon = chosenNotBefore(interpret('2026-11-13', '12:02', 'UTC', null), now);
    expect('error' in soon && soon.error).toBe('Pick a time at least 3 minutes ahead.');
    const far = chosenNotBefore(interpret('2027-11-15', '12:00', 'UTC', null), now);
    expect('error' in far && far.error).toBe('Pick a time within 366 days.');
    expect(chosenNotBefore(interpret('2026-11-13', '12:03', 'UTC', null), now)).toMatchObject({
      notBefore: '2026-11-13T12:03:00.000Z',
    });
  });

  it('rejects malformed input instead of guessing', () => {
    expect(interpret('', '17:00', 'UTC', null).kind).toBe('invalid');
    expect(interpret('2026-02-30', '17:00', 'UTC', null).kind).toBe('invalid');
    expect(interpret('2026-12-03', '17:00', 'Not/AZone', null).kind).toBe('invalid');
  });

  it('starts on the batch time in the zone, else the next whole hour 10+ minutes ahead', () => {
    expect(defaultTime('Europe/Berlin', '2026-12-03T16:00:00.000Z', now)).toEqual({
      date: '2026-12-03',
      time: '17:00',
    });
    expect(defaultTime('UTC', null, Date.parse('2026-11-13T12:55:00.000Z'))).toEqual({
      date: '2026-11-13',
      time: '14:00',
    });
    expect(wallClock(Date.parse('2026-11-13T23:30:00.000Z'), 'Asia/Tokyo')).toEqual({
      date: '2026-11-14',
      time: '08:30',
    });
  });

  it('lists UTC and the device zone first', () => {
    const zones = zoneOptions('Europe/Berlin');
    expect(zones.slice(0, 2)).toEqual(['UTC', 'Europe/Berlin']);
    expect(new Set(zones).size).toBe(zones.length);
  });
});
});
