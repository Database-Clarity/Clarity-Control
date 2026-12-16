import type { MarkAction } from '@clarity/core/marks';
import { newMarkScope } from '@clarity/core/marks';
import { changeMarksSchema } from '@clarity/core/markRows';
import type { GitHub } from './github.js';
import { body, HttpError, json } from './http.js';
import { permissions, requireAccess } from './permissions.js';
import type { SettingsStatement } from './settings.js';
import type { Env, Identity } from './types.js';

/** A page of marks stays well under D1's 2 MB value limit and the Worker's 10 ms of CPU. */
const pageBytes = 1_000_000;

// Numbered parameters throughout: several statements of a batch read the same values.
const openScope = `coalesce(json_array_length(scope, '$.roles'), 1) > 0
  AND coalesce(json_array_length(scope, '$.languages'), 1) > 0`;
/** The types a role sees (?1). No role list means every team role; maintainers see all of them. */
const shownTypes = `SELECT id FROM mark_types WHERE ?1 = 'maintainer'
  OR json_extract(scope, '$.roles') IS NULL
  OR EXISTS (SELECT 1 FROM json_each(scope, '$.roles') WHERE value = ?1)`;
const typeJson = `CASE WHEN scope IS NULL
  THEN json_object('id', id, 'label', label, 'colour', colour, 'by', by_id, 'at', at)
  ELSE json_object('id', id, 'label', label, 'colour', colour, 'scope', json(scope), 'by', by_id, 'at', at)
  END`;
const markJson = `json_object('note', note, 'by', by_id, 'at', at)`;
const log = 'INSERT INTO marks_log (at, by_id, by_login, action, hash, type, old) SELECT';

function database(env: Env) {
  const db = env.SETTINGS_DB;
  if (!db?.batch) throw new HttpError(503, 'Marks are unavailable');
  return {
    prepare: (sql: string, ...values: (string | number | null)[]) =>
      db.prepare(sql).bind(...values),
    batch: (statements: SettingsStatement[]) => db.batch!(statements),
  };
}
type Database = ReturnType<typeof database>;

/** A response whose JSON SQLite already built: parsing and writing it again would cost CPU. */
function rawJson(fields: Record<string, unknown>) {
  const text = Object.entries(fields).map(([name, value]) => `"${name}":${String(value)}`);
  return new Response(`{${text.join()}}`, { headers: json(null).headers });
}

/** Signed-out visitors and accounts without a role: which entry has which decision, only. */
export async function publicDecisions(env: Env) {
  const row = await database(env)
    .prepare(
      `SELECT json_group_array(json_array(hash, kind)) AS decisions FROM compendium_decisions`,
    )
    .first<{ decisions: string }>();
  return rawJson({ decisions: row!.decisions });
}

async function readMarks(db: Database, role: string, after: number) {
  // Each note counts as the JSON it becomes, so no page can outgrow the limit.
  // `+type` reads in `seq` order instead of sorting what the type index finds (D1 bills per row).
  const marks = db.prepare(
    `SELECT json_group_array(json_array(hash, type, by_id, at, note)) FILTER (WHERE size <= ?3) AS marks,
      max(seq) FILTER (WHERE size <= ?3) AS last, coalesce(max(size), 0) > ?3 AS more
    FROM (SELECT *, sum(length(CAST(json_quote(note) AS BLOB)) + 120) OVER (ORDER BY seq ROWS UNBOUNDED PRECEDING) AS size
      FROM entry_marks WHERE seq > ?2 AND +type IN (${shownTypes}) ORDER BY seq)`,
    role,
    after,
    pageBytes,
  );
  const page = (row: Record<string, unknown>) => ({
    marks: row.marks,
    next: row.more ? row.last : null,
  });
  if (after) return rawJson(page((await db.batch([marks]))[0].results[0]));
  const [types, decisions, rows] = await db.batch([
    // Editors choose from every type, also one shown only to others.
    db.prepare(
      `SELECT json_group_array(json(type)) AS types FROM (SELECT ${typeJson} AS type
        FROM mark_types WHERE ?1 = 'editor' OR id IN (${shownTypes}) ORDER BY seq)`,
      role,
    ),
    db.prepare(
      `SELECT json_group_array(json_array(hash, kind, by_id, at)) AS decisions
        FROM compendium_decisions`,
    ),
    marks,
  ]);
  return rawJson({
    types: types.results[0].types,
    decisions: decisions.results[0].decisions,
    ...page(rows.results[0]),
  });
}

/**
 * Writes one change and its log rows in one batch (one transaction). Every statement carries its
 * own conditions, so nothing is written or logged for a change that is refused; the first
 * statement reads, in the same transaction, why it was.
 */
async function writeMarks(
  db: Database,
  change: MarkAction,
  onlyIfMissing: boolean,
  user: Identity,
  at: string,
) {
  const who = [at, user.id, user.login] as const;
  if (change.action === 'mark' || change.action === 'unmark') {
    const { hash, type } = change;
    const note = (change.action === 'mark' && change.note) || null;
    // The same person's identical mark is a repeated request, not somebody else's mark.
    const taken = `EXISTS (SELECT 1 FROM entry_marks AS m WHERE m.hash = ?1 AND m.type = ?2
      AND NOT (m.by_id = ?3 AND m.note IS ?4))`;
    const key = [hash, type, user.id, note] as const;
    const state = db.prepare(
      `SELECT ${openScope} AS open, ${taken} AS taken FROM mark_types WHERE id = ?2`,
      ...key,
    );
    const allowed = `FROM mark_types WHERE id = ?2 AND ${openScope}`;
    const free = onlyIfMissing ? `AND NOT ${taken}` : '';
    const [found] = await db.batch(
      change.action === 'mark'
        ? [
            state,
            db.prepare(
              `${log} ?5, ?3, ?6, 'mark', ?1, ?2,
                (SELECT ${markJson} FROM entry_marks WHERE hash = ?1 AND type = ?2) ${allowed} ${free}`,
              ...key,
              at,
              user.login,
            ),
            // Replacing gives a new seq: an edited mark moves behind the entry's others.
            db.prepare(
              `INSERT OR REPLACE INTO entry_marks (hash, type, by_id, note, at)
                SELECT ?1, ?2, ?3, ?4, ?5 ${allowed} ${free}`,
              ...key,
              at,
            ),
          ]
        : [
            state,
            db.prepare(
              `${log} ?3, ?4, ?5, 'unmark', hash, type, ${markJson} FROM entry_marks
                WHERE hash = ?1 AND type = ?2 AND EXISTS (SELECT 1 ${allowed})`,
              hash,
              type,
              ...who,
            ),
            db.prepare(
              `DELETE FROM entry_marks WHERE hash = ?1 AND type = ?2 AND EXISTS (SELECT 1 ${allowed})`,
              hash,
              type,
            ),
          ],
    );
    const row = found.results[0];
    if (!row) throw new HttpError(409, 'This mark type no longer exists; reload marks');
    if (!row.open)
      throw new HttpError(
        403,
        'Select roles and languages in Management before changing this mark.',
      );
    if (onlyIfMissing && row.taken)
      throw new HttpError(
        409,
        'This entry already has a mark of this type. Its existing mark was kept.',
      );
  } else if (change.action === 'compendium-set') {
    const hashes = JSON.stringify(change.hashes);
    await db.batch([
      db.prepare(
        `${log} DISTINCT ?1, ?2, ?3, 'compendium-set', value, ?4,
          CASE WHEN d.hash IS NOT NULL THEN json_object('kind', d.kind, 'by', d.by_id, 'at', d.at) END
          FROM json_each(?5) LEFT JOIN compendium_decisions AS d ON d.hash = value
          WHERE d.kind IS NOT ?4`,
        ...who,
        change.kind,
        hashes,
      ),
      db.prepare(
        `INSERT INTO compendium_decisions (hash, kind, by_id, at)
          SELECT DISTINCT value, ?1, ?2, ?3 FROM json_each(?4) WHERE true
          ON CONFLICT (hash) DO UPDATE SET kind = excluded.kind, by_id = excluded.by_id, at = excluded.at
          WHERE kind <> excluded.kind`,
        change.kind,
        user.id,
        at,
        hashes,
      ),
    ]);
  } else if (change.action === 'compendium-clear') {
    const hashes = JSON.stringify(change.hashes);
    await db.batch([
      db.prepare(
        `${log} ?1, ?2, ?3, 'compendium-clear', hash, kind,
          json_object('kind', kind, 'by', by_id, 'at', at)
          FROM compendium_decisions WHERE hash IN (SELECT value FROM json_each(?4))`,
        ...who,
        hashes,
      ),
      db.prepare(
        'DELETE FROM compendium_decisions WHERE hash IN (SELECT value FROM json_each(?1))',
        hashes,
      ),
    ]);
  } else if (change.action === 'create-type' || change.action === 'edit-type') {
    const { id, label, colour } = change;
    const create = change.action === 'create-type';
    const labelKey = label.toLowerCase();
    const same = 'EXISTS (SELECT 1 FROM mark_types WHERE id = ?1)';
    const duplicate = 'EXISTS (SELECT 1 FROM mark_types WHERE label_key = ?2 AND id <> ?1)';
    const state = db.prepare(`SELECT ${same} AS same, ${duplicate} AS duplicate`, id, labelKey);
    const given = change.scope;
    const scope = create
      ? JSON.stringify(newMarkScope(given))
      : given?.roles || given?.languages
        ? JSON.stringify(given)
        : null;
    const [found] = await db.batch(
      create
        ? [
            state,
            db.prepare(
              `${log} ?3, ?4, ?5, 'create-type', NULL, ?1, NULL WHERE NOT ${same} AND NOT ${duplicate}`,
              id,
              labelKey,
              ...who,
            ),
            db.prepare(
              `INSERT INTO mark_types (id, label_key, label, colour, scope, by_id, at)
                SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE NOT ${same} AND NOT ${duplicate}`,
              id,
              labelKey,
              label,
              colour,
              scope,
              user.id,
              at,
            ),
          ]
        : [
            state,
            db.prepare(
              `${log} ?3, ?4, ?5, 'edit-type', NULL, id, ${typeJson} FROM mark_types
                WHERE id = ?1 AND NOT ${duplicate}`,
              id,
              labelKey,
              ...who,
            ),
            // An omitted scope stays as it is; an empty object clears it.
            db.prepare(
              `UPDATE mark_types SET label_key = ?2, label = ?3, colour = ?4,
                scope = CASE WHEN ?5 THEN ?6 ELSE scope END WHERE id = ?1 AND NOT ${duplicate}`,
              id,
              labelKey,
              label,
              colour,
              given ? 1 : 0,
              scope,
            ),
          ],
    );
    const { same: exists, duplicate: taken } = found.results[0];
    if (create && exists) throw new HttpError(409, 'This mark type already exists; reload marks');
    if (!create && !exists)
      throw new HttpError(409, 'This mark type no longer exists; reload marks');
    if (taken) throw new HttpError(400, 'Duplicate mark type labels');
  } else {
    const { id } = change;
    const force = change.force ? 1 : 0;
    const used = 'EXISTS (SELECT 1 FROM entry_marks WHERE type = ?1)';
    const [found] = await db.batch([
      db.prepare(`SELECT ${used} AS used FROM mark_types WHERE id = ?1`, id),
      db.prepare(
        `${log} ?3, ?4, ?5, 'remove-type', NULL, id, ${typeJson} FROM mark_types
          WHERE id = ?1 AND (?2 OR NOT ${used})`,
        id,
        force,
        ...who,
      ),
      // Every mark removed with its type keeps its own row, so the log can bring it back.
      db.prepare(
        `${log} ?3, ?4, ?5, 'remove-type', hash, type, ${markJson} FROM entry_marks
          WHERE type = ?1 AND ?2 ORDER BY seq`,
        id,
        force,
        ...who,
      ),
      db.prepare('DELETE FROM entry_marks WHERE type = ?1 AND ?2', id, force),
      db.prepare(`DELETE FROM mark_types WHERE id = ?1 AND NOT ${used}`, id),
    ]);
    const row = found.results[0];
    if (!row) throw new HttpError(409, 'This mark type no longer exists; reload marks');
    if (row.used && !force)
      throw new HttpError(
        409,
        'This type is in use; confirm removal of the type and all its marks',
      );
  }
}

/** Reads what the account's role sees, or writes one change under current permissions. */
export async function marksRoute(request: Request, github: GitHub, user: Identity) {
  const config = await permissions(github, await github.head());
  if (request.method === 'GET') {
    const { role } = requireAccess(config, user, ['maintainer', 'editor', 'trial', 'translator']);
    const after = Number(new URL(request.url).searchParams.get('after') ?? 0);
    if (!Number.isSafeInteger(after) || after < 0) throw new HttpError(400, 'Invalid marks page');
    return readMarks(database(github.env), role, after);
  }
  const { role } = requireAccess(config, user, ['maintainer', 'editor']);
  // A note may be 2,000 characters of any script, and a decision 200 entries.
  const { change, onlyIfMissing } = await body(request, changeMarksSchema, 16_384);
  if (change.action === 'compendium-set' || change.action === 'compendium-clear') {
    if (role !== 'maintainer')
      throw new HttpError(403, 'Only maintainers can manage Compendium decisions');
    if (github.env.COMPENDIUM_DECISION_WRITES !== '1')
      throw new HttpError(503, 'Compendium decision writes are disabled');
  } else if (change.action.endsWith('-type') && role !== 'maintainer')
    throw new HttpError(403, 'Only maintainers can manage mark types');
  const at = new Date().toISOString();
  await writeMarks(database(github.env), change, !!onlyIfMissing, user, at);
  return json({ by: user.id, at });
}
