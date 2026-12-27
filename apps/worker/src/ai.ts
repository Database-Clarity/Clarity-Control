import { z } from 'zod';
import { permissionsSchema, type Permissions } from '@clarity/core';
import { aiAccessPath, aiGrantsOf, anthropicVersion, type AiGrants } from '@clarity/core/aiAccess';
import { currentPermissions } from './access.js';
import { callbackUrls, siteOrigins } from './auth.js';
import { base64url, unbase64 } from './crypto.js';
import type { GitHub, RepoFile } from './github.js';
import { body, HttpError, json } from './http.js';
import type { SettingsDatabase } from './settings.js';
import type { Env, Identity } from './types.js';

/**
 * AI keys and relay (AI spec sections 3-5, slice S1). Each person's provider keys live in D1
 * `user_ai_keys`, AES-GCM encrypted under keys derived from AI_KEY_SECRET (never SESSION_SECRET)
 * with `account_id:id` as additional data. The relay adds the stored key to a request the browser
 * built and streams the provider's reply back; it never reads either body. A key is never
 * returned, logged, or echoed in an error.
 */

const domain = 'clarity-ai-keys-v1';
const encoder = new TextEncoder();
export const aiKeyLimit = 10;
export const aiHourLimit = 300;
export const aiDayLimit = 1_500;
export const aiBodyLimit = 256 * 1024;
const anthropicBase = 'https://api.anthropic.com/v1/';
const rowId = /^[0-9a-f]{32}$/;

/**
 * The proposal archive is the owner's alone (owner answer 2026-12-03: "Only mine"). It is a named
 * GitHub id, not a role, so a second maintainer never starts archiving (owner answer 2026-12-04).
 * StardustD2; change it only with an owner decision.
 */
export const ARCHIVE_OWNER_GITHUB_ID = 117_818_418;
/**
 * Archive caps (spec 13 Q2): 8 KB of UTF-8 per text, 500 characters per note, and 2,000 rows a day,
 * which holds every waiting draft decided in one day. Each insert counts the rows of its day, so
 * the reads grow with the square: about 2 million for a full day, of D1's 5 million free ones.
 */
export const proposalTextLimit = 8 * 1024;
export const proposalNoteLimit = 500;
export const proposalDayLimit = 2_000;
const proposalBodyLimit = 64 * 1024;

// --- grants -------------------------------------------------------------------------------

const invalidGrantFile = `Invalid JSON in repository file ${aiAccessPath}`;
/** Reads that fail only because the grant file is not JSON give "no grants", never a 502. */
async function tolerant<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof HttpError && error.message === invalidGrantFile) return undefined;
    throw error;
  }
}

/** The grant file's blob SHA (null when missing or unreadable) and its grants. */
export async function grantFile(
  github: GitHub,
  head: string,
): Promise<{ sha: string | null; grants: AiGrants }> {
  const [file] = (await tolerant(() => github.files([aiAccessPath], head))) ?? [null];
  return { sha: file?.sha ?? null, grants: aiGrantsOf(file?.value) };
}

export type AiTeam = { config: Permissions; grants: AiGrants };

/** Permissions and grants at `head`, both from that commit in one read. */
export async function readTeam(github: GitHub, head: string): Promise<AiTeam> {
  const files = await tolerant(() => github.files(['config/permissions.json', aiAccessPath], head));
  const read: [RepoFile | null, RepoFile | null] = files
    ? [files[0] ?? null, files[1] ?? null]
    : [await github.requiredFile('config/permissions.json', head), null];
  if (!read[0])
    throw new HttpError(502, 'Required repository file is missing: config/permissions.json');
  return { config: permissionsSchema.parse(read[0].value), grants: aiGrantsOf(read[1]?.value) };
}

/** The same at the current head, found in that one read. */
export async function currentTeam(github: GitHub): Promise<AiTeam & { head: string }> {
  const { head, config, files } =
    (await tolerant(() => currentPermissions(github, [aiAccessPath]))) ??
    (await currentPermissions(github));
  return { head, config, grants: aiGrantsOf(files[0]?.value) };
}

// The AI routes' read of the newest head, parsed once per commit; only this one entry is kept.
let teamCache: { root: string; head: string; team: AiTeam } | undefined;
async function aiTeam(github: GitHub, head: string): Promise<AiTeam> {
  if (teamCache?.root !== github.root || teamCache.head !== head)
    teamCache = { root: github.root, head, team: await readTeam(github, head) };
  return teamCache.team;
}

/** AI spec section 3: maintainers always; anyone else on the team only when ticked. */
export function aiGrantOf(team: AiTeam, user: Identity): 'own-key' | null {
  const access = team.config.users[String(user.id)];
  if (!access) return null;
  return access.role === 'maintainer' || team.grants[String(user.id)] === 'own-key'
    ? 'own-key'
    : null;
}

/**
 * Every AI route: granted at the CURRENT head, so removing a tick or a person stops use at the
 * next call.
 */
export async function requireAi(github: GitHub, user: Identity): Promise<void> {
  if (!aiGrantOf(await aiTeam(github, await github.head()), user))
    throw new HttpError(403, 'AI access is not granted');
}

// --- key crypto ---------------------------------------------------------------------------

function secretOf(env: Env): string {
  const secret = env.AI_KEY_SECRET;
  // Never falls back to SESSION_SECRET: rotating that one must leave keys readable.
  if (!secret || secret.length < 32) throw new HttpError(503, 'AI is not set up on the server');
  return secret;
}

// Only derived CryptoKeys are cached per isolate, never a row or a decrypted key.
let derived: { secret: string; account: CryptoKey; content: CryptoKey } | undefined;
async function keysFor(secret: string) {
  if (derived?.secret === secret) return derived;
  const base = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, [
    'deriveKey',
  ]);
  const hkdf = (info: string) => ({
    name: 'HKDF',
    hash: 'SHA-256',
    salt: encoder.encode(domain),
    info: encoder.encode(`${domain}/${info}`),
  });
  const account = await crypto.subtle.deriveKey(
    hkdf('account-id'),
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign'],
  );
  const content = await crypto.subtle.deriveKey(
    hkdf('content'),
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  derived = { secret, account, content };
  return derived;
}

const hex = (bytes: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** Opaque account id for the AI tables: HMAC of the GitHub id under an AI_KEY_SECRET key. */
export async function aiAccountId(secret: string, userId: number): Promise<string> {
  const { account } = await keysFor(secret);
  return hex(await crypto.subtle.sign('HMAC', account, encoder.encode(String(userId))));
}

const storedSchema = z
  .object({
    kind: z.enum(['anthropic', 'openai']),
    label: z.string(),
    baseUrl: z.string(),
    key: z.string(),
    defaultModel: z.string(),
    /** The key's own reasoning default (item 5); an old row has none. */
    defaultEffort: z.string().optional(),
    last4: z.string(),
    createdAt: z.string(),
  })
  .strict();
type StoredKey = z.infer<typeof storedSchema>;

const aad = (account: string, id: string) => encoder.encode(`${account}:${id}`);

export async function encryptKey(secret: string, account: string, id: string, value: StoredKey) {
  const { content } = await keysFor(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad(account, id) },
    content,
    encoder.encode(JSON.stringify(value)),
  );
  return { iv: base64url(iv), ct: base64url(new Uint8Array(ct)) };
}

/** null when the row is not an authentic ciphertext for exactly this account and id. */
export async function decryptKey(
  secret: string,
  account: string,
  id: string,
  row: { iv: string; ct: string },
): Promise<StoredKey | null> {
  const { content } = await keysFor(secret);
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unbase64(row.iv), additionalData: aad(account, id) },
      content,
      unbase64(row.ct),
    );
    const parsed = storedSchema.safeParse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

// --- host rules ---------------------------------------------------------------------------

const badBaseUrl = () => new HttpError(400, 'Invalid base URL');

/**
 * An OpenAI-style base URL the relay may call (spec section 5, at save AND on every call):
 * https on the default port, a public-looking DNS name (no IP literal in any form the parser
 * normalises, no localhost, .local, .internal, single label, or trailing dot), not an address of
 * this Worker (or of its version previews, `<version>-<address>`) or a site origin, no user
 * info, query, fragment, `..`, or backslash. Returns it normalised to end with exactly one `/`,
 * so relative op paths keep its path prefix.
 */
export function normaliseBaseUrl(raw: string, env: Env, ownHost: string): string {
  const lower = raw.toLowerCase();
  if (/[\\?#@]/.test(raw) || lower.includes('..') || lower.includes('%2e') || lower.includes('%2f'))
    throw badBaseUrl();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw badBaseUrl();
  }
  const host = url.hostname;
  if (
    url.protocol !== 'https:' ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.search !== '' ||
    url.hash !== '' ||
    !/^[a-z0-9.-]+$/.test(host) ||
    !host.includes('.') ||
    host.endsWith('.') ||
    /^[0-9.]+$/.test(host) ||
    /(?:^|\.)(?:localhost|local|internal)$/.test(host)
  )
    throw badBaseUrl();
  const apiHosts = (env.API_HOSTS ?? '').split(',').map((entry) => entry.trim());
  const forbidden = [
    ownHost,
    ...apiHosts.filter(Boolean),
    ...callbackUrls(env).map((url) => url.hostname),
  ];
  for (const origin of siteOrigins(env)) forbidden.push(new URL(origin).hostname);
  for (const name of forbidden.map((entry) => entry.toLowerCase().replace(/\.$/, '')))
    if (host === name || host.endsWith(`-${name}`)) throw badBaseUrl();
  const path = url.pathname.replace(/\/+$/, '');
  if (path.includes('//')) throw badBaseUrl();
  return `${url.origin}${path}/`;
}

// --- key routes ---------------------------------------------------------------------------

const printable = (max: number, min = 0) =>
  z
    .string()
    .min(min)
    .max(max)
    .regex(/^[\x20-\x7e]*$/);
const keyInput = z
  .object({
    kind: z.enum(['anthropic', 'openai']),
    label: printable(40, 1),
    // OpenAI-style hosts only; Anthropic keys always go to api.anthropic.com.
    baseUrl: printable(200).optional(),
    key: z
      .string()
      .min(8)
      .max(512)
      .regex(/^[\x21-\x7e]+$/),
    defaultModel: printable(100),
    /** The person confirmed a monthly spend limit at the provider (spec section 7). */
    spendLimit: z.literal(true),
  })
  .strict();
const keyUpdate = z
  .object({
    label: printable(40, 1),
    defaultModel: printable(100),
    defaultEffort: printable(20).optional(),
  })
  .strict();

interface KeyRow {
  id: string;
  iv: string;
  ct: string;
  revision: string;
}
const publicKey = (id: string, value: StoredKey) => ({
  id,
  kind: value.kind,
  label: value.label,
  baseUrl: value.baseUrl,
  last4: value.last4,
  defaultModel: value.defaultModel,
  defaultEffort: value.defaultEffort ?? '',
  createdAt: value.createdAt,
});

function database(env: Env): SettingsDatabase {
  const db = env.SETTINGS_DB;
  if (!db) throw new HttpError(503, 'AI keys are unavailable');
  return db;
}

async function keyRows(db: SettingsDatabase, account: string): Promise<KeyRow[]> {
  const result = await db
    .prepare(
      "SELECT json_group_array(json_object('id', id, 'iv', iv, 'ct', ct, 'revision', revision)) AS rows FROM user_ai_keys WHERE account_id = ?",
    )
    .bind(account)
    .first<{ rows: string }>();
  return result ? (JSON.parse(result.rows) as KeyRow[]) : [];
}

async function keyRow(db: SettingsDatabase, account: string, id: string) {
  return db
    .prepare('SELECT id, iv, ct, revision FROM user_ai_keys WHERE account_id = ? AND id = ?')
    .bind(account, id)
    .first<KeyRow>();
}

/** GET/POST /ai/keys, PUT/DELETE /ai/keys/:id. */
export async function aiKeysRoute(
  request: Request,
  github: GitHub,
  user: Identity,
  rawId: string | undefined,
): Promise<Response> {
  const method = request.method;
  if (rawId !== undefined && !rowId.test(rawId)) throw new HttpError(404, 'AI key not found');
  if ((rawId === undefined) !== (method === 'GET' || method === 'POST'))
    throw new HttpError(404, 'Endpoint not found');
  const input =
    method === 'POST'
      ? await body(request, keyInput, 4096)
      : method === 'PUT'
        ? await body(request, keyUpdate, 1024)
        : null;
  await requireAi(github, user);
  const secret = secretOf(github.env);
  const db = database(github.env);
  const account = await aiAccountId(secret, user.id);
  if (method === 'GET') {
    const keys: (ReturnType<typeof publicKey> | { id: string; unreadable: true })[] = [];
    for (const row of await keyRows(db, account)) {
      const value = await decryptKey(secret, account, row.id, row);
      keys.push(value ? publicKey(row.id, value) : { id: row.id, unreadable: true });
    }
    // Oldest first (unreadable rows last), whatever order D1 returns.
    const at = (key: (typeof keys)[number]) => ('createdAt' in key ? key.createdAt : '~');
    keys.sort((a, b) => at(a).localeCompare(at(b)));
    return json({ keys });
  }
  if (method === 'POST') {
    const add = input as z.infer<typeof keyInput>;
    const baseUrl =
      add.kind === 'anthropic'
        ? anthropicBase
        : normaliseBaseUrl(add.baseUrl ?? '', github.env, new URL(request.url).hostname);
    const id = hex(crypto.getRandomValues(new Uint8Array(16)));
    const value: StoredKey = {
      kind: add.kind,
      label: add.label,
      baseUrl,
      key: add.key,
      defaultModel: add.defaultModel,
      last4: add.key.slice(-4),
      createdAt: new Date().toISOString(),
    };
    const sealed = await encryptKey(secret, account, id, value);
    // The cap sits inside the INSERT, so parallel requests cannot pass it together.
    const result = await db
      .prepare(
        'INSERT INTO user_ai_keys (account_id, id, iv, ct, revision) SELECT ?, ?, ?, ?, ? WHERE (SELECT count(*) FROM user_ai_keys WHERE account_id = ?) < ? ON CONFLICT DO NOTHING',
      )
      .bind(
        account,
        id,
        sealed.iv,
        sealed.ct,
        hex(crypto.getRandomValues(new Uint8Array(16))),
        account,
        aiKeyLimit,
      )
      .run();
    if (result.meta.changes !== 1)
      throw new HttpError(400, `You can store at most ${aiKeyLimit} AI keys`);
    return json({ key: publicKey(id, value) });
  }
  const id = rawId!;
  if (method === 'DELETE') {
    const result = await db
      .prepare('DELETE FROM user_ai_keys WHERE account_id = ? AND id = ?')
      .bind(account, id)
      .run();
    return json({ deleted: result.meta.changes === 1 });
  }
  // PUT changes the label, default model, and default effort only: the key and its host stay bound.
  // A conditional write: an edit of the same key from another tab in between gives 409.
  const change = input as z.infer<typeof keyUpdate>;
  const row = await keyRow(db, account, id);
  const value = row && (await decryptKey(secret, account, id, row));
  if (!row || !value) throw new HttpError(404, 'AI key not found');
  const next = {
    ...value,
    label: change.label,
    defaultModel: change.defaultModel,
    defaultEffort: change.defaultEffort ?? value.defaultEffort,
  };
  const sealed = await encryptKey(secret, account, id, next);
  const result = await db
    .prepare(
      'UPDATE user_ai_keys SET iv = ?, ct = ?, revision = ? WHERE account_id = ? AND id = ? AND revision = ?',
    )
    .bind(
      sealed.iv,
      sealed.ct,
      hex(crypto.getRandomValues(new Uint8Array(16))),
      account,
      id,
      row.revision,
    )
    .run();
  if (result.meta.changes !== 1)
    throw new HttpError(409, 'The AI key changed in another tab; reload and try again');
  return json({ key: publicKey(id, next) });
}

/**
 * Team save: people who lost AI access lose their stored keys. Runs after the commit; a failed
 * delete never fails the save (the relay refuses those rows anyway).
 */
export async function deleteAiKeys(env: Env, ids: readonly string[]): Promise<void> {
  if (!ids.length || !env.SETTINGS_DB || !env.AI_KEY_SECRET || env.AI_KEY_SECRET.length < 32)
    return;
  try {
    for (const id of ids)
      await env.SETTINGS_DB.prepare('DELETE FROM user_ai_keys WHERE account_id = ?')
        .bind(await aiAccountId(env.AI_KEY_SECRET, Number(id)))
        .run();
  } catch {
    // Left-over rows are harmless: every AI route checks the grant first.
  }
}

// --- relay --------------------------------------------------------------------------------

/** One atomic upsert per call; no row comes back once a cap is reached (and nothing counts). */
async function countCall(db: SettingsDatabase, account: string): Promise<void> {
  const now = Date.now();
  let row: { hour_count: number } | null;
  try {
    row = await db
      .prepare(
        `INSERT INTO ai_usage (account_id, hour, hour_count, day, day_count) VALUES (?, ?, 1, ?, 1)
        ON CONFLICT(account_id) DO UPDATE SET
          hour_count = CASE WHEN hour = excluded.hour THEN hour_count + 1 ELSE 1 END,
          day_count = CASE WHEN day = excluded.day THEN day_count + 1 ELSE 1 END,
          hour = excluded.hour,
          day = excluded.day
        WHERE (CASE WHEN hour = excluded.hour THEN hour_count ELSE 0 END) < ?
          AND (CASE WHEN day = excluded.day THEN day_count ELSE 0 END) < ?
        RETURNING hour_count`,
      )
      .bind(
        account,
        Math.floor(now / 3_600_000),
        Math.floor(now / 86_400_000),
        aiHourLimit,
        aiDayLimit,
      )
      .first<{ hour_count: number }>();
  } catch {
    throw new HttpError(503, 'AI limits are unavailable; try again later');
  }
  if (!row) throw new HttpError(429, 'AI limit reached');
}

const ops = {
  anthropic: { messages: 'messages', models: 'models?limit=1000' },
  openai: { chat: 'chat/completions', models: 'models' },
} as const;
const passedHeaders = ['retry-after', 'request-id', 'x-request-id'];
const exposed = 'retry-after, request-id, x-request-id, x-ai-relay';

/** GET /ai/relay/:keyId/models, POST /ai/relay/:keyId/messages|chat. */
export async function aiRelay(
  request: Request,
  github: GitHub,
  user: Identity,
  keyId: string,
  op: string,
): Promise<Response> {
  const post = request.method === 'POST';
  if (
    !rowId.test(keyId) ||
    post === (op === 'models') ||
    !['messages', 'chat', 'models'].includes(op)
  )
    throw new HttpError(404, 'Endpoint not found');
  await requireAi(github, user);
  const secret = secretOf(github.env);
  if (post) {
    // Checked from the header alone: the body is never read here.
    const length = request.headers.get('Content-Length');
    if (length === null || !/^\d{1,9}$/.test(length))
      throw new HttpError(411, 'Content-Length required');
    if (Number(length) > aiBodyLimit) throw new HttpError(413, 'AI request is too large');
  }
  const db = database(github.env);
  const account = await aiAccountId(secret, user.id);
  await countCall(db, account);
  const row = await keyRow(db, account, keyId);
  const stored = row && (await decryptKey(secret, account, keyId, row));
  if (!stored) throw new HttpError(404, 'AI key not found');
  const path = (ops[stored.kind] as Record<string, string>)[op];
  if (!path) throw new HttpError(400, 'This key does not support that request');
  const base =
    stored.kind === 'anthropic'
      ? anthropicBase
      : normaliseBaseUrl(stored.baseUrl, github.env, new URL(request.url).hostname);
  const target = new URL(path, base);
  if (target.origin !== new URL(base).origin || !target.pathname.startsWith(new URL(base).pathname))
    throw new HttpError(400, 'Invalid base URL');
  // Built from scratch: no session token, Origin, Referer, or other incoming header goes out.
  const headers = new Headers();
  headers.set('user-agent', 'clarity-control/1.0');
  if (post) headers.set('content-type', 'application/json');
  const accept = request.headers.get('Accept');
  if (accept === 'text/event-stream' || accept === 'application/json')
    headers.set('accept', accept);
  if (stored.kind === 'anthropic') {
    headers.set('x-api-key', stored.key);
    headers.set('anthropic-version', anthropicVersion);
  } else headers.set('authorization', `Bearer ${stored.key}`);
  // OpenCode Go asks for a per-conversation id on chat calls. The browser's query value when it
  // is well formed, otherwise a fresh one; only opencode.ai itself, never a lookalike host.
  if (post && stored.kind === 'openai' && new URL(base).hostname === 'opencode.ai') {
    const asked = new URL(request.url).searchParams.get('session');
    headers.set(
      'x-opencode-session',
      asked && /^[A-Za-z0-9-]{8,64}$/.test(asked) ? asked : crypto.randomUUID(),
    );
  }
  let upstream: Response;
  try {
    upstream = await fetch(target.href, {
      method: post ? 'POST' : 'GET',
      headers,
      redirect: 'manual',
      signal: request.signal,
      ...(post ? { body: request.body } : {}),
    });
  } catch {
    throw new HttpError(502, 'The AI provider could not be reached');
  }
  const type = upstream.headers.get('content-type') ?? '';
  const media = type.split(';')[0]!.trim().toLowerCase();
  if (
    upstream.status < 200 ||
    (upstream.status >= 300 && upstream.status < 400) ||
    (media !== 'application/json' && media !== 'text/event-stream')
  ) {
    await upstream.body?.cancel().catch(() => undefined);
    return json(
      { error: 'The AI provider sent an unexpected reply', upstreamStatus: upstream.status },
      502,
    );
  }
  const out = new Headers({
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-AI-Relay': 'upstream',
    'Access-Control-Expose-Headers': exposed,
  });
  for (const name of passedHeaders) {
    const value = upstream.headers.get(name);
    if (value !== null) out.set(name, value);
  }
  // The streamed reply passes through untouched; cancelling it ends the upstream call.
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

// --- proposal archive ----------------------------------------------------------------------

const proposalChange = z
  .object({
    // The route's own caps below return the brief's 413; these only bound one field.
    old: z.string().max(proposalBodyLimit),
    new: z.string().max(proposalBodyLimit),
    decision: z.enum(['kept', 'undone']),
    note: z.string().max(proposalBodyLimit),
  })
  .strict();
const proposalInput = z
  .object({
    hash: z.number().int().min(0).max(0xffffffff),
    model: printable(100, 1),
    guideSha: z.string().regex(/^[0-9a-f]{40}$/),
    proposed: z.string().max(proposalBodyLimit),
    saved: z.string().max(proposalBodyLimit),
    changes: z.array(proposalChange).max(1_000),
    note: z.string().max(proposalBodyLimit),
  })
  .strict();

const characters = (text: string) => [...text].length;
const bytes = (text: string) => encoder.encode(text).byteLength;

/**
 * POST /ai/proposals (spec 13 Q2, S6): one stored draft/final pair. Plain text (public-data-
 * derived), owner only, AI grant required; the same HMAC account id as user_ai_keys. Refuses over
 * a cap with 413 and over the daily row cap with 429, never cuts silently. Never part of /save.
 */
export async function aiProposalsRoute(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  await requireAi(github, user);
  if (user.id !== ARCHIVE_OWNER_GITHUB_ID)
    throw new HttpError(403, 'Only the owner can store AI drafts');
  const secret = secretOf(github.env);
  const db = database(github.env);
  const input = await body(request, proposalInput, proposalBodyLimit);
  if (bytes(input.proposed) > proposalTextLimit)
    throw new HttpError(413, 'The proposed text is over 8 KB');
  if (bytes(input.saved) > proposalTextLimit)
    throw new HttpError(413, 'The saved text is over 8 KB');
  for (const change of input.changes) {
    if (bytes(change.old) > proposalTextLimit || bytes(change.new) > proposalTextLimit)
      throw new HttpError(413, 'A change is over 8 KB');
    if (characters(change.note) > proposalNoteLimit)
      throw new HttpError(413, 'A change note is over 500 characters');
  }
  if (characters(input.note) > proposalNoteLimit)
    throw new HttpError(413, 'The draft note is over 500 characters');
  const account = await aiAccountId(secret, user.id);
  const now = Date.now();
  const dayStart = Math.floor(now / 86_400_000) * 86_400_000;
  // The day cap sits inside the INSERT, so parallel requests cannot pass it together.
  const result = await db
    .prepare(
      `INSERT INTO ai_proposals
        (account_id, entry_hash, language, model, guide_sha, proposed, saved, changes, note, created)
      SELECT ?, ?, 'en', ?, ?, ?, ?, ?, ?, ?
      WHERE (SELECT count(*) FROM ai_proposals WHERE account_id = ? AND created >= ?) < ?`,
    )
    .bind(
      account,
      input.hash,
      input.model,
      input.guideSha,
      input.proposed,
      input.saved,
      JSON.stringify(input.changes),
      input.note,
      now,
      account,
      dayStart,
      proposalDayLimit,
    )
    .run();
  if (result.meta.changes !== 1)
    throw new HttpError(429, `You can store at most ${proposalDayLimit} AI drafts per day`);
  return json({ stored: true }, 201);
}

/** The hourly cron: rows older than 180 days go (spec 13 Q2), served by the created index. */
export async function purgeAiProposals(env: Env): Promise<void> {
  const db = env.SETTINGS_DB;
  if (!db) return;
  await db
    .prepare('DELETE FROM ai_proposals WHERE created < ?')
    .bind(Date.now() - 180 * 86_400_000)
    .run();
}

// --- draft timing diagnostics -------------------------------------------------------------

/** Over a day, or 100 million tokens: a higher value is cut to this, so no run goes missing. */
const timingLimit = 100_000_000;
const timingValue = z
  .number()
  .finite()
  .min(0)
  .transform((value) => Math.min(value, timingLimit))
  .nullable();
/** One call's marks, in milliseconds, and token counts, all already computed by the browser. */
const timingCall = z
  .object({
    firstByteMs: timingValue,
    thinkingMs: timingValue,
    writingMs: timingValue,
    totalMs: timingValue,
    inputTokens: timingValue,
    outputTokens: timingValue,
    cacheReadTokens: timingValue,
    cacheWriteTokens: timingValue,
    reasoningTokens: timingValue,
  })
  .strict();
const timingInput = z
  .object({
    provider: z.enum(['anthropic', 'openai']),
    preset: printable(100),
    model: printable(100),
    effort: printable(100),
    outcome: printable(100),
    repaired: z.boolean(),
    hash: z.number().int().min(0).max(0xffffffff).optional(),
    calls: z.array(timingCall).min(1).max(8),
  })
  .strict();
const timingBodyLimit = 4 * 1024;

/**
 * POST /ai/timing: the timing line a finished draft already shows, written to the Worker log
 * only. Diagnostics: nothing is stored, it carries no draft text or key, and it never delays or
 * fails an editor action.
 */
export async function aiTimingRoute(
  request: Request,
  github: GitHub,
  user: Identity,
): Promise<Response> {
  await requireAi(github, user);
  const input = await body(request, timingInput, timingBodyLimit);
  console.log(JSON.stringify({ aiTiming: input }));
  return new Response(null, { status: 204 });
}

/** Routes under /ai/. */
export function aiRoute(
  request: Request,
  github: GitHub,
  user: Identity,
  path: string,
): Promise<Response> | undefined {
  const keys = /^\/ai\/keys(?:\/([^/]+))?$/.exec(path);
  if (keys && ['GET', 'POST', 'PUT', 'DELETE'].includes(request.method))
    return aiKeysRoute(request, github, user, keys[1]);
  if (path === '/ai/proposals' && request.method === 'POST')
    return aiProposalsRoute(request, github, user);
  if (path === '/ai/timing' && request.method === 'POST')
    return aiTimingRoute(request, github, user);
  const relay = /^\/ai\/relay\/([^/]+)\/([^/]+)$/.exec(path);
  if (relay && ['GET', 'POST'].includes(request.method))
    return aiRelay(request, github, user, relay[1]!, relay[2]!);
  return undefined;
}
