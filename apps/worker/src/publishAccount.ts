import { z } from 'zod';
import { publishAccountPath, publishOpIdSchema, readPublishAccount } from '@clarity/core';
import type { GitHub } from './github.js';
import { body, HttpError, json } from './http.js';
import { lateSaves, readNotes } from './saveNotes.js';
import { settingsFileId } from './settings.js';
import type { Identity } from './types.js';

const ackSchema = z.object({ opId: publishOpIdSchema }).strict();

/**
 * GET /publish/mine: the signed-in account's own publish index (counts and statuses, never tooltip
 * text) and which of its publishes it acknowledged. Any signed-in account may read its own index,
 * including one whose role changed since it published. `acknowledged` is null when the settings
 * database cannot be read: the web then shows every notice the index asks for (fail open).
 * `saves` are its saves that did not land (saveNotes.ts), read here because every visit asks this.
 */
export async function publishMine(github: GitHub, user: Identity) {
  const account = await settingsFileId(github.env.SESSION_SECRET, user.id);
  const notes = await readNotes(github.env, account);
  const snapshot = await github.publishSnapshot([publishAccountPath(user.id), ...notes.paths]);
  const { entries } = readPublishAccount(snapshot.files[0]?.value);
  let acknowledged: string[] | null = null;
  try {
    const db = github.env.SETTINGS_DB;
    if (db) {
      const row = await db
        .prepare('SELECT json_group_array(op_id) AS ids FROM publish_acks WHERE account_id = ?')
        .bind(account)
        .first<{ ids: string }>();
      const ids = z.array(publishOpIdSchema).safeParse(JSON.parse(row?.ids ?? '[]'));
      if (ids.success) {
        const listed = new Set(entries.map(({ opId }) => opId));
        acknowledged = ids.data.filter((id) => listed.has(id));
      }
    }
  } catch {
    acknowledged = null;
  }
  const saves = await lateSaves(github, user, account, notes, snapshot.files.slice(1)).catch(
    () => [],
  );
  return json({ entries, acknowledged, saves });
}

/**
 * POST /publish/ack `{ opId }`: this account has seen that publish's outcome, on every device.
 * Only a publish its own index lists is written, and only acknowledgments of listed publishes are
 * kept, so the table holds at most `publishAccountLimit` rows per account.
 */
export async function publishAck(request: Request, github: GitHub, user: Identity) {
  const { opId } = await body(request, ackSchema, 1024);
  const db = github.env.SETTINGS_DB;
  if (!db) throw new HttpError(503, 'Settings are unavailable');
  const snapshot = await github.publishSnapshot([publishAccountPath(user.id)]);
  const listed = readPublishAccount(snapshot.files[0]?.value).entries.map((entry) => entry.opId);
  if (!listed.includes(opId)) throw new HttpError(404, 'This account has no such publish');
  const account = await settingsFileId(github.env.SESSION_SECRET, user.id);
  await db
    .prepare(
      `DELETE FROM publish_acks WHERE account_id = ? AND op_id NOT IN (${listed.map(() => '?').join(', ')})`,
    )
    .bind(account, ...listed)
    .run();
  await db
    .prepare(
      'INSERT INTO publish_acks (account_id, op_id, acked_at) VALUES (?, ?, ?) ON CONFLICT(account_id, op_id) DO NOTHING',
    )
    .bind(account, opId, Date.now())
    .run();
  return json({ opId, acknowledged: true });
}
