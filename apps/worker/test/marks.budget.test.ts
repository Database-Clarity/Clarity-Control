import { writeFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { GitHub } from '../src/github.js';
import { marksRoute, publicDecisions } from '../src/marks.js';
import type { SettingsDatabase } from '../src/settings.js';
import { config } from './fixture.js';
import { settingsDb } from './settingsDb.js';

afterEach(() => vi.restoreAllMocks());

/**
 * The Worker's own CPU per request, as a local proxy for the Free plan's 10 ms. SQLite runs on
 * D1's side and is left out; parsing D1's JSON answer, which the binding does in the Worker, is
 * counted. Notes have the live file's average length (about 200 characters).
 */
it('records a local CPU proxy for reads of 1,200 and 10,000 marks, and for one write', async () => {
  const rows: object[] = [];
  for (const count of [1200, 10_000]) {
    const { db, binding } = settingsDb('0007_entry_marks');
    db.exec('BEGIN');
    const scope = JSON.stringify({ roles: ['maintainer', 'editor', 'trial'], languages: ['en'] });
    for (const id of ['a', 'b', 'c'])
      db.prepare(
        "INSERT INTO mark_types (id, label, label_key, colour, scope, by_id, at) VALUES (?, ?, ?, 'red', ?, 1, ?)",
      ).run(id, id, id, scope, '2026-11-16T10:23:02.953Z');
    for (let index = 0; index < count; index++)
      db.prepare(
        'INSERT INTO entry_marks (hash, type, note, by_id, at) VALUES (?, ?, ?, 117818418, ?)',
      ).run(
        4_000_000_000 + Math.floor(index / 2),
        index % 2 ? 'a' : 'b',
        `Row ${index}: "Compendium" says 20%; `.padEnd(200, 'x'),
        '2026-11-16T10:23:02.953Z',
      );
    for (let index = 0; index < 137; index++)
      db.prepare(
        "INSERT INTO compendium_decisions (hash, kind, by_id, at) VALUES (?, 'not-needed', 117818418, ?)",
      ).run(4_000_000_000 + index, '2026-12-01T13:25:46.486Z');
    db.exec('COMMIT');

    let sqlite = 0;
    /** Runs on D1's side, then hands over its answer as the JSON text the binding parses. */
    const remote = async <T>(work: () => Promise<T>): Promise<T> => {
      const start = performance.now();
      const text = JSON.stringify(await work());
      sqlite += performance.now() - start;
      return JSON.parse(text) as T;
    };
    const github = new GitHub({
      DATA_BRANCH: 'editor-data',
      SETTINGS_DB: {
        prepare(sql) {
          const statement = binding.prepare(sql);
          const first = statement.first.bind(statement);
          statement.first = <T>() => remote(() => first<T>());
          return statement;
        },
        batch: (statements) => remote(() => binding.batch!(statements)),
      } satisfies SettingsDatabase,
    } as GitHub['env']);
    vi.spyOn(github, 'head').mockResolvedValue('a'.repeat(40));
    vi.spyOn(github, 'requiredFile').mockResolvedValue({ sha: 'b'.repeat(40), value: config });
    const user = { id: 1, login: 'alice' };
    const call = (path: string, body?: unknown) =>
      marksRoute(
        new Request(`https://api.test${path}`, {
          method: body ? 'PUT' : 'GET',
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        github,
        user,
      );
    const pages = ['/marks'];
    for (;;) {
      const { next } = (await (await call(pages.at(-1)!)).json()) as { next: number | null };
      if (!next) break;
      pages.push(`/marks?after=${next}`);
    }
    const note = 'Updated '.repeat(25).trim();
    const requests: [string, () => Promise<Response>][] = [
      ...pages.map(
        (path) => [`GET ${path}`, () => call(path)] as [string, () => Promise<Response>],
      ),
      [
        'PUT mark',
        () => call('/marks', { change: { action: 'mark', hash: 4_000_000_000, type: 'a', note } }),
      ],
      ['GET /marks/decisions', () => publicDecisions(github.env)],
    ];
    for (const [request, run] of requests) {
      const times: number[] = [];
      let bytes = 0;
      for (let index = 0; index < 25; index++) {
        sqlite = 0;
        const start = performance.now();
        const response = await run();
        bytes = (await response.arrayBuffer()).byteLength;
        times.push(performance.now() - start - sqlite);
        expect(response.status).toBe(200);
      }
      const first = times[0];
      times.sort((a, b) => a - b);
      const ms = (value: number) => Number(value.toFixed(2));
      rows.push({
        count,
        request,
        bytes,
        first: ms(first),
        p50: ms(times[12]),
        p90: ms(times[22]),
      });
    }
    db.close();
  }
  console.log('MARKS_CPU_PROXY', JSON.stringify(rows, null, 1));
  if (process.env.MARKS_CPU_OUTPUT)
    writeFileSync(process.env.MARKS_CPU_OUTPUT, JSON.stringify(rows, null, 2));
});
