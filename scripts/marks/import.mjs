// Moves entry marks, mark types, and Compendium decisions between config/marks.json and the
// SETTINGS_DB rows. It never talks to D1 itself: it writes and reads files for wrangler.
//   import   --commit SHA --out FILE.sql [--force]   the file at that editor-data commit, as SQL
//   readback                                          the SELECTs for wrangler d1 execute --command
//   verify   --commit SHA --rows ROWS.json            the rows equal the file, in both directions
//   export   --rows ROWS.json --out marks.json        the rows as the file again (rollback)
// --file PATH replaces --commit for a local copy. ROWS.json is the output of
// `wrangler d1 execute clarity-settings --json --command "$(node scripts/marks/import.mjs readback)"`.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const repo = 'Database-Clarity/Live-Clarity-Database';
const path = 'config/marks.json';

export const blobSha = (text) => {
  const bytes = Buffer.from(text, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};

let schema;
/** The file's own schema, from the TypeScript core. */
async function parseFile(text) {
  if (!schema) {
    const { outputFiles } = await build({
      entryPoints: [resolve(import.meta.dirname, '../../packages/core/src/marks.ts')],
      bundle: true,
      write: false,
      platform: 'node',
      format: 'esm',
    });
    const code = Buffer.from(outputFiles[0].text).toString('base64');
    schema = (await import(`data:text/javascript;base64,${code}`)).marksFileSchema;
  }
  const value = JSON.parse(text);
  schema.parse(value);
  return value;
}

/** The file as table rows, in file order: the order `seq` keeps. */
export async function fileRows(text) {
  const { types, entries, compendium = {} } = await parseFile(text);
  return {
    types: types.map(({ id, label, colour, scope, by, at }) => ({
      id,
      label,
      label_key: label.toLowerCase(),
      colour,
      scope: scope ? JSON.stringify(scope) : null,
      by_id: by,
      at,
    })),
    marks: Object.entries(entries).flatMap(([hash, marks]) =>
      marks.map(({ type, note, by, at }) => ({
        hash: Number(hash),
        type,
        note: note ?? null,
        by_id: by,
        at,
      })),
    ),
    decisions: Object.entries(compendium).map(([hash, { kind, by, at }]) => ({
      hash: Number(hash),
      kind,
      by_id: by,
      at,
    })),
  };
}

const tables = { types: 'mark_types', marks: 'entry_marks', decisions: 'compendium_decisions' };
const literal = (value) => {
  if (value === null) return 'NULL';
  if (typeof value === 'number') return String(value);
  if (value.includes('\0')) throw new Error('A value contains a NUL character');
  return `'${value.replaceAll("'", "''")}'`;
};
const insert = (table, row) =>
  `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(literal).join(', ')});`;

/**
 * The import as SQL statements. They replace what the tables hold, so a repeated import leaves no
 * duplicates. Once people have changed marks in the database the first statement fails (a NULL
 * `at`) and D1 rolls the whole file back: their changes are newer than the file.
 */
export async function importSql(text, source, force = false) {
  const rows = await fileRows(text);
  return [
    ...(force
      ? []
      : [
          `INSERT INTO marks_log (at, by_id, by_login, action) SELECT NULL, 0, 'import', 'refused' WHERE EXISTS (SELECT 1 FROM marks_log WHERE action <> 'import');`,
        ]),
    ...Object.values(tables).map((table) => `DELETE FROM ${table};`),
    ...Object.entries(tables).flatMap(([name, table]) =>
      rows[name].map((row) => insert(table, row)),
    ),
    insert('marks_log', {
      at: new Date().toISOString(),
      by_id: 0,
      by_login: 'import',
      action: 'import',
      old: JSON.stringify({ source, blob: blobSha(text) }),
    }),
  ];
}

export const readbackSql = [
  'SELECT id, label, label_key, colour, scope, by_id, at FROM mark_types ORDER BY seq',
  'SELECT hash, type, note, by_id, at FROM entry_marks ORDER BY seq',
  'SELECT hash, kind, by_id, at FROM compendium_decisions ORDER BY hash',
].join('; ');

/** wrangler's --json output of the readback: one result per statement. */
export function databaseRows(text) {
  const results = JSON.parse(text);
  if (!Array.isArray(results) || results.length !== 3 || results.some(({ success }) => !success))
    throw new Error('Expected the three results of the readback command');
  const [types, marks, decisions] = results.map((result) => result.results);
  return { types, marks, decisions };
}

/** Every difference, named by side; none means the rows and the file are equal, order included. */
export function differences(file, database) {
  const found = [];
  for (const name of Object.keys(tables)) {
    const lines = (rows) =>
      rows.map((row) => JSON.stringify(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1))));
    const [left, right] = [lines(file[name]), lines(database[name])];
    const [leftSet, rightSet] = [new Set(left), new Set(right)];
    const lone = [
      ...left.filter((row) => !rightSet.has(row)).map((row) => `${name}: only in the file: ${row}`),
      ...right
        .filter((row) => !leftSet.has(row))
        .map((row) => `${name}: only in the database: ${row}`),
    ];
    found.push(...lone);
    if (left.length !== right.length)
      found.push(`${name}: ${left.length} in the file, ${right.length} in the database`);
    else if (!lone.length && left.some((row, index) => row !== right[index]))
      found.push(`${name}: the same rows in another order`);
  }
  return found;
}

/** The rows as config/marks.json, byte for byte as the former Worker wrote it. */
export function exportFile({ types, marks, decisions }) {
  const entries = {};
  for (const { hash, type, note, by_id, at } of marks)
    (entries[hash] ??= []).push({ type, ...(note === null ? {} : { note }), by: by_id, at });
  const value = {
    types: types.map(({ id, label, colour, scope, by_id, at }) => ({
      id,
      label,
      colour,
      ...(scope === null ? {} : { scope: JSON.parse(scope) }),
      by: by_id,
      at,
    })),
    entries,
    ...(decisions.length
      ? {
          compendium: Object.fromEntries(
            decisions.map(({ hash, kind, by_id, at }) => [hash, { kind, by: by_id, at }]),
          ),
        }
      : {}),
  };
  return JSON.stringify(value, null, 2) + '\n';
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      commit: { type: 'string' },
      file: { type: 'string' },
      rows: { type: 'string' },
      out: { type: 'string' },
      force: { type: 'boolean' },
    },
  });
  const needed = (name) => {
    if (!values[name]) throw new Error(`Missing --${name}`);
    return values[name];
  };
  const source = () => {
    if (values.file) return readFileSync(values.file, 'utf8');
    if (!/^[0-9a-f]{40}$/.test(needed('commit'))) throw new Error('--commit needs a full SHA');
    return execFileSync(
      'gh',
      [
        'api',
        '-H',
        'Accept: application/vnd.github.raw',
        `repos/${repo}/contents/${path}?ref=${values.commit}`,
      ],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
  };
  const count = ({ types, marks, decisions }) =>
    `${types.length} types, ${marks.length} marks on ${new Set(marks.map(({ hash }) => hash)).size} entries, ${decisions.length} decisions`;
  const [mode] = positionals;
  if (mode === 'readback') console.log(readbackSql);
  else if (mode === 'import') {
    const text = source();
    const statements = await importSql(text, values.commit ?? values.file, values.force);
    writeFileSync(needed('out'), statements.join('\n') + '\n');
    console.log(`Wrote ${values.out}: ${count(await fileRows(text))}; file blob ${blobSha(text)}`);
  } else if (mode === 'verify') {
    const text = source();
    const rows = databaseRows(readFileSync(needed('rows'), 'utf8'));
    const found = differences(await fileRows(text), rows);
    if (found.length) {
      console.error(found.slice(0, 50).join('\n'));
      throw new Error(`${found.length} differences between the file and the database`);
    }
    if (exportFile(rows) !== text) console.log('Equal content; the file is formatted differently');
    console.log(`Equal in both directions: ${count(rows)}; file blob ${blobSha(text)}`);
  } else if (mode === 'export') {
    const rows = databaseRows(readFileSync(needed('rows'), 'utf8'));
    const text = exportFile(rows);
    writeFileSync(needed('out'), text);
    console.log(`Wrote ${values.out}: ${count(rows)}; blob ${blobSha(text)}`);
    // The former Worker refuses a file over its old caps (1,500 marks, 700 KB).
    await parseFile(text).catch((error) => {
      console.error(`The former Worker cannot use this file: ${error.message}`);
      process.exitCode = 2;
    });
  } else throw new Error('Usage: import.mjs import|readback|verify|export (see the header)');
}

if (resolve(process.argv[1] ?? '') === import.meta.filename) await main();
