import { z } from 'zod';
import {
  currentSaveStagePaths,
  currentSaveStageRecord,
  globalIdSchema,
  publishOpIdSchema,
} from '@clarity/core';
import { errorResponse } from './errorResponse.js';
import type { GitHub, RepoFile } from './github.js';
import { body, HttpError, json } from './http.js';
import { settingsFileId, type SettingsDatabase } from './settings.js';
import type { Context, Env, Identity } from './types.js';

/**
 * "Saving, safe to close": the page asks for a note with its save (`note`, `keys`, `more`, and
 * `browser` in the query, which an older Worker ignores). The answer is then a stream: `safe` once
 * the whole request is here and the note is stored, then the status, then the usual body. The note
 * keeps the outcome for the next visit, on any device. How a save is written does not change.
 */

const noteId = z.union([z.uuid(), publishOpIdSchema]);
const isStaged = (id: string) => publishOpIdSchema.safeParse(id).success;
const askedSchema = z.object({
  note: noteId,
  keys: z
    .array(z.union([z.string().regex(/^(0|[1-9]\d{0,9})$/), globalIdSchema]))
    .min(1)
    .max(1000),
  /** The rows of a very large save that `keys` leaves out. */
  more: z.coerce.number().int().min(0).max(1_000_000),
  browser: z.uuid().nullable(),
});
const rowSchema = z.object({
  id: z.string(),
  at: z.number(),
  keys: z.array(z.string()),
  more: z.number(),
  browser: z.string().nullable(),
  ended: z.enum(['changed', 'failed', 'lost']).nullable(),
  reason: z.string().nullable(),
});
type Note = z.infer<typeof rowSchema>;
/** `null`: it may have landed all the same, so the data decides later. */
type Ended = { ended: 'saved' | Note['ended']; reason?: string };

/** The largest body a save route reads (http.ts); a larger one is refused there. */
const maxBytes = 2_000_000;
/** An account with this many notes gets no more until it has dismissed some. */
const maxNotes = 50;
/** How many notes one visit looks up on GitHub, newest first. */
const lookups = 3;
/** Cloudflare stops a Worker 30 seconds after its page has closed: no outcome comes after this. */
const patienceMs = 3 * 60_000;
/** Where the history can have a save that no publisher finished: the clocks may differ a little. */
const windowMs = 5 * 60_000;
const lifetimeMs = 30 * 86_400_000;

/** The request body, and whether that is all of it: a too large one is cut. A lost one throws. */
async function received(request: Request): Promise<{ body: Blob; whole: boolean }> {
  const reader = request.body?.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  while (reader && size <= maxBytes) {
    const { done, value } = await reader.read();
    if (done) return { body: new Blob(chunks), whole: true };
    chunks.push(value as Uint8Array<ArrayBuffer>);
    size += value.byteLength;
  }
  await reader?.cancel();
  return { body: new Blob(chunks), whole: !reader };
}

/** Why a save did not land, without any text of a tooltip (a message can quote some). */
function reasonOf(message: string): string {
  if (/^\s*[[{]/.test(message)) return 'The server had a problem';
  return message.replace(/".*"/s, '"…"').slice(0, 300);
}

function outcomeOf(status: number, text: string): Ended | undefined {
  // Queued for the publisher, whose own record has the outcome.
  if (status === 202) return undefined;
  if (status === 200) return { ended: 'saved' };
  // The texts in here can be long.
  if (text.startsWith('{"conflicts"')) return { ended: 'changed' };
  const { error = '', details } = JSON.parse(text) as {
    error?: string;
    details?: { stage?: boolean };
  };
  // GitHub can take a write and still answer with an error, or lose the connection after it.
  if (status >= 500) return { ended: null, reason: 'the server had a problem' };
  // An open page would have sent it again in another way.
  if (details?.stage)
    return {
      ended: 'failed',
      reason: 'The page closed before the save was passed on to the publisher',
    };
  if (status === 409 && / (?:moved|kept moving)\b/.test(error))
    return { ended: 'failed', reason: 'Another save came in at the same moment' };
  return { ended: 'failed', reason: reasonOf(error) };
}

async function insert(db: SettingsDatabase, account: string, note: Note): Promise<boolean> {
  const { meta } = await db
    .prepare(
      `INSERT INTO save_notes (account_id, id, at, keys, more, browser)
       SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM save_notes WHERE account_id = ?) < ?
       ON CONFLICT(account_id, id) DO NOTHING`,
    )
    .bind(
      account,
      note.id,
      note.at,
      JSON.stringify(note.keys),
      note.more,
      note.browser,
      account,
      maxNotes,
    )
    .run();
  return meta.changes === 1;
}

/**
 * Stores how a save ended. One that landed also answers older notes about the same tooltips, but
 * not of a save that may still run: that one may yet meet a conflict.
 */
async function finish(
  db: SettingsDatabase,
  account: string,
  note: Note,
  { ended, reason }: Ended,
): Promise<void> {
  if (ended !== 'saved') {
    await db
      .prepare(
        `UPDATE save_notes SET ended = ?, reason = ?
         WHERE account_id = ? AND id = ? AND ended IS NULL`,
      )
      .bind(ended, reason ?? null, account, note.id)
      .run();
    return;
  }
  const keys = JSON.stringify(note.keys);
  const over = Date.now() - patienceMs;
  await db
    .prepare(
      `DELETE FROM save_notes WHERE account_id = ? AND (id = ? OR (at < ? AND more <= ?
       AND (ended IS NOT NULL OR reason IS NOT NULL OR at < ?)
       AND NOT EXISTS (SELECT 1 FROM json_each(save_notes.keys) AS k
         WHERE k.value NOT IN (SELECT value FROM json_each(?)))))`,
    )
    .bind(account, note.id, note.at, note.more, over, keys)
    .run();
  await db
    .prepare(
      `UPDATE save_notes SET keys = (SELECT json_group_array(k.value)
         FROM json_each(save_notes.keys) AS k
         WHERE k.value NOT IN (SELECT value FROM json_each(?)))
       WHERE account_id = ? AND at < ? AND (ended IS NOT NULL OR reason IS NOT NULL OR at < ?)
       AND EXISTS (SELECT 1 FROM json_each(save_notes.keys) AS k
         WHERE k.value IN (SELECT value FROM json_each(?)))`,
    )
    .bind(keys, account, note.at, over, keys)
    .run();
}

/** Runs a save. When the page asked for a note, the answer is the stream described above. */
export async function noted(
  request: Request,
  github: GitHub,
  user: Identity,
  context: Context,
  run: (request: Request) => Promise<Response>,
): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const db = github.env.SETTINGS_DB;
  const asked = askedSchema.safeParse({
    note: query.get('note'),
    keys: query.get('keys')?.split(','),
    more: query.get('more') ?? 0,
    browser: query.get('browser'),
  });
  if (!asked.success || !db) return run(request);
  const { body: bytes, whole } = await received(request);
  const { method, headers, url } = request;
  const save = () => run(new Request(url, { method, headers, body: bytes }));
  if (!whole) return save();

  const { note: id, keys, more, browser } = asked.data;
  const note: Note = { id, keys, more, browser, at: Date.now(), ended: null, reason: null };
  const account = settingsFileId(github.env.SESSION_SECRET, user.id);
  // Side by side: the save never waits for its note.
  const answer = save().catch(errorResponse);
  const stored = account.then((owner) => insert(db, owner, note)).catch(() => false);

  let page: ReadableStreamDefaultController<Uint8Array> | undefined;
  const encoder = new TextEncoder();
  const send = (text: string) => {
    try {
      page?.enqueue(encoder.encode(text));
    } catch {
      // The page has closed. The save and its note go on.
    }
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      page = controller;
    },
    cancel() {
      page = undefined;
    },
  });
  const finished = (async () => {
    const response = await answer;
    const text = await response.text();
    // The page takes the note of a refusal back at once, so the note has to be there before.
    if (response.status >= 400) await stored;
    send(`${JSON.stringify({ status: response.status, date: new Date().toUTCString() })}\n${text}`);
    try {
      page?.close();
    } catch {
      // As above.
    }
    page = undefined;
    // Never before the note itself, so that none stays without its outcome. A save that landed
    // without a note still answers older ones.
    const outcome = outcomeOf(response.status, text);
    if (outcome && ((await stored) || outcome.ended === 'saved'))
      await finish(db, await account, note, outcome);
  })();
  // An outcome that cannot be stored is looked up on the next visit.
  context.waitUntil(finished.catch(() => undefined));
  void stored.then((done) => {
    if (done) send('{"safe":true}\n');
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      // Compressing would hold the first line back.
      'Cache-Control': 'no-store, no-transform',
    },
  });
}

async function read(db: SettingsDatabase, account: string): Promise<Note[]> {
  const row = await db
    .prepare(
      `SELECT json_group_array(json_object('id', id, 'at', at, 'keys', json(keys), 'more', more,
         'browser', browser, 'ended', ended, 'reason', reason)) AS notes
       FROM (SELECT * FROM save_notes WHERE account_id = ? ORDER BY at DESC LIMIT ?)`,
    )
    .bind(account, maxNotes)
    .first<{ notes: string }>();
  return z.array(rowSchema).parse(JSON.parse(row?.notes ?? '[]'));
}

/** The account's notes and the publisher records that hold the outcome of its large saves. */
export async function readNotes(env: Env, account: string) {
  const notes = env.SETTINGS_DB ? await read(env.SETTINGS_DB, account).catch(() => []) : [];
  const staged = notes.filter(({ id, ended }) => !ended && isStaged(id)).slice(0, lookups);
  return { notes, staged, paths: staged.map(({ id }) => currentSaveStagePaths.record(id)) };
}

const commitsSchema = z.array(
  z.object({ commit: z.object({ author: z.object({ email: z.string() }), message: z.string() }) }),
);
/** Whether the data has a save of this account with these tooltips, made after the note. */
async function landed(github: GitHub, user: Identity, { id, at, keys }: Note): Promise<boolean> {
  const query = new URLSearchParams({
    sha: github.env.DATA_BRANCH,
    // GitHub drops the milliseconds.
    since: new Date(at - 2000).toISOString(),
    // The publisher can land a large save at any later time.
    ...(isStaged(id) ? { author: user.login } : { until: new Date(at + windowMs).toISOString() }),
    per_page: '100',
  });
  const commits = commitsSchema.parse(await github.result(`/commits?${query}`));
  const saved = new Set(
    commits
      // The id stays when the login changes (github.ts writes both).
      .filter(({ commit }) => commit.author.email.startsWith(`${user.id}+`))
      .flatMap(({ commit }) => commit.message.split('\n'))
      .flatMap((line) => /^Clarity-(?:Changed|Globals): (.*)$/.exec(line)?.[1]?.split(';') ?? [])
      .map((entry) => entry.split('=', 1)[0]),
  );
  return keys.some((key) => saved.has(key));
}

/**
 * The saves of this account that did not land, for its next visit. A note without an outcome gets
 * one here: from the publisher's record (`records`, in the order of `staged`), or, once nothing
 * can come any more, from the history of the data. The publisher keeps a record for a day.
 */
export async function lateSaves(
  github: GitHub,
  user: Identity,
  account: string,
  { notes, staged }: Awaited<ReturnType<typeof readNotes>>,
  records: readonly (RepoFile | null | undefined)[],
) {
  const db = github.env.SETTINGS_DB;
  if (!db) return [];
  let asked = 0;
  let changed = false;
  for (const note of notes) {
    if (note.ended) continue;
    try {
      const record = currentSaveStageRecord.safeParse(records[staged.indexOf(note)]?.value).data;
      let outcome: Ended | undefined;
      if (record && record.status !== 'uploading' && record.requester.id === user.id) {
        if (record.status === 'saved') outcome = { ended: 'saved' };
        else if (record.status === 'conflicts') outcome = { ended: 'changed' };
        else if (record.status === 'failed')
          outcome = { ended: 'failed', reason: reasonOf(record.error) };
      } else if (
        Date.now() - note.at > patienceMs &&
        (!isStaged(note.id) || staged.includes(note)) &&
        asked++ < lookups
      )
        outcome = (await landed(github, user, note))
          ? { ended: 'saved' }
          : { ended: 'lost', reason: note.reason ?? undefined };
      if (!outcome) continue;
      await finish(db, account, note, outcome);
      changed = true;
    } catch {
      // Still unknown: the next visit asks again.
    }
  }
  return (changed ? await read(db, account) : notes).filter(({ ended }) => ended);
}

const seenSchema = z.object({ ids: z.array(noteId).min(1).max(maxNotes) }).strict();

/** POST /save/seen `{ ids }`: the person has seen these outcomes, so no device shows them again. */
export async function saveSeen(request: Request, env: Env, user: Identity): Promise<Response> {
  const { ids } = await body(request, seenSchema, 8 * 1024);
  if (!env.SETTINGS_DB) throw new HttpError(503, 'Settings are unavailable');
  await env.SETTINGS_DB.prepare(
    `DELETE FROM save_notes WHERE account_id = ? AND id IN (${ids.map(() => '?').join(', ')})`,
  )
    .bind(await settingsFileId(env.SESSION_SECRET, user.id), ...ids)
    .run();
  return json({ seen: true });
}

/** Hourly: no note outlives 30 days, also when its person never comes back. */
export async function purgeSaveNotes(env: Env): Promise<void> {
  await env.SETTINGS_DB?.prepare('DELETE FROM save_notes WHERE at < ?')
    .bind(Date.now() - lifetimeMs)
    .run();
}
