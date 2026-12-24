import { z } from 'zod';
import catalogSnapshot from './reportCatalogSnapshot.json';
import {
  langSchema,
  reportActionSchema,
  reportIdSchema,
  maxReportFilesBytes,
  reportFileMetadataHeader,
  stableStringify,
  publishableHash,
  tooltipSchema,
  aliasesSchema,
  pushedSchema,
  displayRevision,
  displayText,
  type Lang,
  type ReportAnchor,
  type Tooltip,
} from '@clarity/core';
import {
  reportSubmissionSchema,
  reportNoteSourceSchema,
  type ReportNoteSource,
  type ReportSubmission,
} from '@clarity/core/reports/compareSchemas';
import {
  reportLanguage,
  reportMarkupInputs,
  type ShownInEnglish,
} from '@clarity/core/reports/markupInputs';
import { showcaseTooltipHash } from '@clarity/core/markup/showcase';
import { historySchema } from './history.js';
import { reportFileUpload, reportImage, reportImageBody } from './reportsFiles.js';
import { identity, siteOrigins } from './auth.js';
import { GitHub } from './github.js';
import { body as jsonBody, hashParam, HttpError, json } from './http.js';
import { permissions, type Access } from './permissions.js';
import type { Env, Identity } from './types.js';

/** Narrow structural binding contract; no dependency on global Workers DOM types. */
export interface ReportStatement {
  bind(...values: (string | number | null | ArrayBuffer | number[])[]): ReportStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; meta?: { rows_read?: number } }>;
  run(): Promise<{ meta: { changes: number; size_after?: number } }>;
}
export interface ReportsDatabase {
  prepare(sql: string): ReportStatement;
  batch(statements: ReportStatement[]): Promise<
    {
      results: Record<string, string | number>[];
      meta: { changes: number; size_after?: number; rows_read?: number };
    }[]
  >;
  exec(sql: string): Promise<unknown>;
}
export interface ReportRow {
  public_anchors?: string;
  id: string;
  owner_hash: number;
  viewed_hash: number;
  variant: string;
  lang: string;
  category: string;
  status: string;
  version: number;
  files_epoch: number;
  files_cleanup: number;
  file_upload_keys: string;
  reporter_id: number | null;
  request_id: string;
  payload_hash: string;
  withdraw_hash: string | null;
  created_at: number;
  updated_at: number;
  fix_publishable: string | null;
  published_at: number | null;
}
const now = () => Math.floor(Date.now() / 1000);
async function body<T>(request: Request, schema: z.ZodType<T>, maxBytes: number): Promise<T> {
  const input = await jsonBody(request, z.unknown(), maxBytes);
  // These small, infrequent requests favour bounded cold parsing over eval/JIT
  // compilation. This is local to reports and does not change save validation.
  const parsed = schema.safeParse(input, { jitless: true });
  if (!parsed.success) throw new HttpError(400, 'Invalid request', parsed.error.issues);
  return parsed.data;
}
function reportLang(value: string | null) {
  const parsed = langSchema.safeParse(value);
  if (!parsed.success) throw new HttpError(400, 'Invalid report language');
  return parsed.data;
}
export async function reportDigest(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
}
export function reportDB(env: Env): ReportsDatabase {
  if (!env.REPORTS_DB) throw new HttpError(503, 'Reports are unavailable');
  return env.REPORTS_DB;
}
export const sql = (db: ReportsDatabase, text: string, ...values: (string | number | null)[]) =>
  db.prepare(text).bind(...values);
export async function reportRow(db: ReportsDatabase, id: string): Promise<ReportRow> {
  const row = await sql(db, 'SELECT * FROM reports WHERE id=?', id).first<ReportRow>();
  if (!row) throw new HttpError(404, 'Report not found');
  return row;
}
function canReviewTranslation(access: Access): boolean {
  return access.role === 'maintainer' || access.role === 'translator';
}

function reportAccess(
  access: Access | undefined,
  lang?: string,
  category?: string,
): asserts access is Access {
  if (
    !access ||
    (lang && access.role === 'translator' && !access.languages?.some((l) => l === lang)) ||
    (category === 'translation' && !canReviewTranslation(access))
  )
    throw new HttpError(403, 'Permission denied');
}

/** Also applies to aggregate queries so hidden reports never contribute to counts. */
function reportScope(access: Access): { condition: string; values: string[] } {
  if (access.role === 'maintainer') return { condition: '1', values: [] };
  if (access.role !== 'translator') return { condition: "category<>'translation'", values: [] };
  const values = [...new Set(access.languages ?? [])];
  if (!values.length) return { condition: '0', values };
  return { condition: `lang IN (${values.map(() => '?').join(',')})`, values };
}

// Counts are per report. A mixed report still has visible report-level content, while each
// translation note inside it is subject to the same language gate as a translation report.
function noteScope(access: Access): string {
  return canReviewTranslation(access) ? '' : " AND n.category<>'translation'";
}

const reportPageSize = 200;
// Match the partial index predicate in the reports migrations.
const reportHasProof =
  'files_count > 0 OR CASE WHEN json_valid(links) THEN json_array_length(links) > 0 ELSE 0 END';

function detailPage(url: URL, hash: number, lang: string) {
  const rawLimit = url.searchParams.get('limit');
  const cursor = url.searchParams.get('cursor');
  const limit = rawLimit === null ? reportPageSize : Number(rawLimit);
  if (
    rawLimit !== null &&
    (!Number.isInteger(limit) || limit < 1 || limit > reportPageSize || String(limit) !== rawLimit)
  )
    throw new HttpError(400, 'Invalid report page size');

  if (cursor === null) return { limit, paginated: rawLimit !== null, after: [] };
  if (cursor.length > 64) throw new HttpError(400, 'Invalid report cursor');
  const [version, owner, language, timestamp, id, extra] = cursor.split(':');
  const createdAt = Number(timestamp);
  if (
    version !== 'v1' ||
    owner !== String(hash) ||
    language !== lang ||
    !Number.isSafeInteger(createdAt) ||
    createdAt < 0 ||
    String(createdAt) !== timestamp ||
    id?.length !== 10 ||
    !reportIdSchema.safeParse(id).success ||
    extra !== undefined
  )
    throw new HttpError(400, 'Invalid report cursor');
  return { limit, paginated: true, after: [createdAt, id] };
}

export function reportMaintainer(access: Access | undefined): void {
  if (access?.role !== 'maintainer') throw new HttpError(403, 'Maintainer role required');
}
const catalogItemSchema = z.object({
  owner: z.number().int().min(0).max(0xffffffff),
  langs: z.array(langSchema).max(13),
  variant: z.string().regex(/^(base|enhanced|override:\d+)$/),
});

type Catalog = { sourceCommit: string; english?: ShownInEnglish } & (
  { items: Record<string, unknown> } | { text: string }
);
let catalogCache: { key: string; until: number; data: Catalog } | undefined;
/** Exact-byte snapshot only; all other producer revisions retain full validation. */
export async function parseReportCatalog(text: string): Promise<Catalog> {
  const { sha256, ...envelope }: { sha256: string } & Omit<Catalog, 'text' | 'items'> =
    catalogSnapshot;
  return (await reportDigest(text)) === sha256 ? { text, ...envelope } : parseCatalogEnvelope(text);
}
/** The same envelope checks as before, without cold schema evaluation or item traversal. */
function parseCatalogEnvelope(text: string): Catalog {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Invalid report catalog');
  const data = value as Record<string, unknown>;
  if (
    typeof data.sourceCommit !== 'string' ||
    !/^[a-f0-9]{40}$/.test(data.sourceCommit) ||
    typeof data.items !== 'object' ||
    data.items === null ||
    Array.isArray(data.items) ||
    (data.english !== undefined &&
      (typeof data.english !== 'object' ||
        data.english === null ||
        !Object.values(data.english).every(Array.isArray)))
  )
    throw new Error('Invalid report catalog');
  return {
    sourceCommit: data.sourceCommit,
    ...(data.english !== undefined && { english: data.english as ShownInEnglish }),
    items: data.items as Record<string, unknown>,
  };
}
export function reportCatalogEntry(catalog: Catalog, hash: number): unknown {
  return 'text' in catalog
    ? JSON.parse(new RegExp(`"${hash}":(\\{[^}]*\\})`).exec(catalog.text)?.[1] ?? 'null')
    : catalog.items[hash];
}
let reportPermissionsCache:
  { key: string; head: string; until: number; users: Record<string, Access> } | undefined;
async function catalog(env: Env) {
  const key = `${env.GITHUB_OWNER}/${env.GITHUB_REPO}`;
  if (catalogCache?.key === key && catalogCache.until > Date.now()) return catalogCache.data;
  try {
    const response = await fetch(
      `https://raw.githubusercontent.com/${key}/editor-data-bundle/report-items.worker.json`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (!response.ok) throw new Error('Catalog unavailable');
    const text = await response.text();
    // Only an exact producer snapshot may skip whole-catalog JSON parsing. A changed,
    // malformed, or differently serialized upstream always takes the original validator.
    const data = await parseReportCatalog(text);
    catalogCache = { key, data, until: Date.now() + 300_000 };
    return data;
  } catch {
    if (catalogCache?.key === key) return catalogCache.data;
    throw new HttpError(503, 'Reports are unavailable');
  }
}

/** The tooltip whose text a rendition shows. */
const textHash = ({ variant, owner }: { variant: string; owner: number }) =>
  variant.startsWith('override:') ? Number(variant.slice(9)) : owner;

/** On source-aware routes, use the same pinned rendition as Feedback. */
async function validateNoteAnchors(
  env: Env,
  current: Catalog,
  owner: number,
  lang: Lang,
  notes: readonly { source: ReportNoteSource; anchor: ReportAnchor }[],
) {
  const root = `https://raw.githubusercontent.com/${env.GITHUB_OWNER}/${env.GITHUB_REPO}`;
  const parsed = notes.map((note) => {
    const item = catalogItemSchema.safeParse(reportCatalogEntry(current, note.source.viewed_hash));
    if (
      !item.success ||
      item.data.owner !== owner ||
      item.data.variant !== note.source.variant ||
      !item.data.langs.includes(lang)
    )
      throw new HttpError(422, 'Invalid note rendition');
    return note;
  });
  const fetchPinned = (path: string) =>
    fetch(`${root}/${path}`, { signal: AbortSignal.timeout(5000) });
  const full = await fetchPinned('editor-data-bundle/report-items.json');
  if (!full.ok) throw new HttpError(503, 'Reports are unavailable');
  const publicCatalog = parseCatalogEnvelope(await full.text());
  if (publicCatalog.sourceCommit !== current.sourceCommit)
    throw new HttpError(409, 'Tooltip data changed; reload before sending');
  const files = new Map<number, Promise<Tooltip | undefined>>();
  const readFile = (hash: number) => {
    let pending = files.get(hash);
    if (!pending) {
      pending = (async () => {
        const response = await fetchPinned(`${current.sourceCommit}/tooltips/${hash}.json`);
        if (response.status === 404) return undefined;
        if (!response.ok) throw new HttpError(503, 'Reports are unavailable');
        return tooltipSchema.parse(await response.json());
      })();
      files.set(hash, pending);
    }
    return pending;
  };
  const renders = new Map<number, Promise<{ display: string; rev: string }>>();
  function render(source: ReportNoteSource) {
    let pending = renders.get(source.viewed_hash);
    if (!pending) {
      pending = (async () => {
        const item = catalogItemSchema
          .extend({ type: z.string() })
          .safeParse(reportCatalogEntry(publicCatalog, source.viewed_hash));
        if (!item.success || item.data.owner !== owner || item.data.variant !== source.variant)
          throw new HttpError(409, 'Tooltip data changed; reload before sending');
        const hash = textHash(item.data);
        const file = await readFile(hash);
        const text = file?.text[lang]?.text ?? '';
        if (!text.trim()) throw new HttpError(422, 'Invalid note rendition');
        if (reportLanguage(file, hash, lang, current.english) !== lang)
          throw new HttpError(409, 'Tooltip data changed; reload before sending');
        const globals = await reportMarkupInputs(
          file,
          item.data.type,
          lang,
          readFile,
          (imported) => {
            const entry = catalogItemSchema.safeParse(reportCatalogEntry(current, imported));
            return entry.success ? entry.data.owner : imported;
          },
          current.english,
        );
        const display = displayText(text, globals);
        return { display, rev: await displayRevision(display) };
      })();
      renders.set(source.viewed_hash, pending);
    }
    return pending;
  }
  await Promise.all(
    parsed.map(async ({ source, anchor }) => {
      const { display, rev } = await render(source);
      if (
        anchor.rev !== rev ||
        display.slice(anchor.start, anchor.end) !== anchor.exact ||
        display.slice(Math.max(0, anchor.start - 32), anchor.start) !== anchor.prefix ||
        display.slice(anchor.end, anchor.end + 32) !== anchor.suffix
      )
        throw new HttpError(422, 'Invalid note revision or selector');
    }),
  );
}

/** Canonicalises equivalent IPv6 spellings through the URL parser before /64 masking. */
export function reportIP(ip: string): string {
  if (!ip.includes(':')) return ip;
  let host: string;
  try {
    host = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  } catch {
    throw new HttpError(400, 'Invalid client address');
  }
  const [left, right] = host.split('::');
  const a = left ? left.split(':') : [];
  const b = right ? right.split(':') : [];
  const words =
    right !== undefined ? [...a, ...Array<string>(8 - a.length - b.length).fill('0'), ...b] : a;
  return words
    .slice(0, 4)
    .map((s) => Number.parseInt(s, 16).toString(16))
    .join(':');
}
type Limit = { key: string; cap: number; expires: number };
async function admission(
  request: Request,
  env: Env,
  db: ReportsDatabase,
  user: Identity | undefined,
  access: Access | undefined,
): Promise<{ limits: Limit[]; attempt: Limit }> {
  const time = now(),
    day = Math.floor(time / 86400),
    expires = (day + 1) * 86400;
  const settings = await db
    .prepare("SELECT key,value FROM meta WHERE key IN ('pause_all','pause_anonymous')")
    .all<{ key: string; value: string }>();
  if (settings.results.some((r) => r.value === '1' && (r.key === 'pause_all' || !user)))
    throw new HttpError(503, 'Reports are paused');
  if (
    user &&
    (await sql(db, 'SELECT reporter_id FROM blocked WHERE reporter_id=?', user.id).first())
  )
    throw new HttpError(403, 'Reporting is blocked');
  // A single salt row is replaced daily. Concurrent isolates read back the winning salt.
  await sql(
    db,
    "INSERT INTO meta(key,value) VALUES('daily_salt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE substr(meta.value,1,instr(meta.value,':')-1) <> ?",
    `${day}:${crypto.randomUUID()}`,
    String(day),
  ).run();
  const salt = await db
    .prepare("SELECT value FROM meta WHERE key='daily_salt'")
    .first<{ value: string }>();
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(salt!.value),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip) throw new HttpError(503, 'Client address unavailable');
  const hmac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(reportIP(ip)));
  const hashed = Array.from(new Uint8Array(hmac), (b) => b.toString(16).padStart(2, '0')).join('');
  const limits = [
    {
      key: `ip10m:${hashed}:${Math.floor(time / 600)}`,
      cap: 3,
      expires: (Math.floor(time / 600) + 1) * 600,
    },
    { key: `ipday:${hashed}:${day}`, cap: 20, expires },
  ];
  if (user) limits.push({ key: `acc:${user.id}:${day}`, cap: 20, expires });
  if (!access) limits.push({ key: `global:${day}`, cap: 500, expires });
  const attempt = {
    key: `attempt10m:${hashed}:${Math.floor(time / 600)}`,
    cap: 10,
    expires: (Math.floor(time / 600) + 1) * 600,
  };
  await checkLimits(db, access ? limits : [...limits, attempt]);
  return { limits, attempt };
}
async function checkLimits(db: ReportsDatabase, limits: Limit[]) {
  const rows = await sql(
    db,
    `SELECT key,count,cap FROM limits WHERE key IN (${limits.map(() => '?').join(',')})`,
    ...limits.map((l) => l.key),
  ).all<{ key: string; count: number; cap: number }>();
  const full = limits.find((l) => rows.results.some((r) => r.key === l.key && r.count >= r.cap));
  if (full)
    throw new HttpError(
      full.key.startsWith('global:') ? 503 : 429,
      full.key.startsWith('global:') ? 'Reports are paused' : 'Report limit reached',
      { key: full.key.split(':')[0], retry_after: Math.max(1, full.expires - now()) },
    );
}
function limitStatements(db: ReportsDatabase, limits: Limit[]) {
  return limits.map((l) =>
    sql(
      db,
      'INSERT INTO limits(key,count,cap,expires_at) VALUES(?,1,?,?) ON CONFLICT(key) DO UPDATE SET count=count+1',
      l.key,
      l.cap,
      l.expires,
    ),
  );
}
const turnstileResponseSchema = z.object({
  success: z.boolean(),
  hostname: z.string().optional(),
  action: z.string().optional(),
});
async function turnstile(env: Env, token: string | undefined) {
  if (!env.TURNSTILE_SECRET || !token) throw new HttpError(400, 'Human check required');
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token }),
      signal: AbortSignal.timeout(5000),
    });
    const data = turnstileResponseSchema.parse(await response.json(), { jitless: true });
    const hosts = siteOrigins(env).map((s) => new URL(s).hostname);
    if (env.REPORTS_ALLOW_LOCALHOST === 'true') hosts.push('localhost');
    if (
      !response.ok ||
      !data.success ||
      data.action !== 'report' ||
      !hosts.includes(data.hostname ?? '')
    )
      throw new Error('Failed check');
  } catch {
    throw new HttpError(400, 'Human check failed; retry');
  }
}
async function submit(
  request: Request,
  env: Env,
  db: ReportsDatabase,
  user: Identity | undefined,
  resolveAccess: () => Promise<Access | undefined>,
) {
  const input = await body(request, reportSubmissionSchema, 8192);
  const showcaseOverride = `override:${showcaseTooltipHash}`;
  if (
    input.viewed_hash === showcaseTooltipHash ||
    input.owner_hash === showcaseTooltipHash ||
    input.variant === showcaseOverride ||
    input.notes.some(
      ({ source }) =>
        source?.viewed_hash === showcaseTooltipHash || source?.variant === showcaseOverride,
    )
  )
    throw new HttpError(422, 'Unknown tooltip');
  const { turnstile: token, ...payload } = input;
  const payloadHash = await reportDigest(
    stableStringify({ ...payload, reporter_id: user?.id ?? null }),
  );
  const retry = async () => {
    const old = await sql(
      db,
      'SELECT id,status,payload_hash FROM reports WHERE request_id=?',
      input.request_id,
    ).first<{ id: string; status: string; payload_hash: string }>();
    if (!old) return null;
    if (old.payload_hash !== payloadHash)
      throw new HttpError(409, 'Request id belongs to a different report');
    return json({ id: old.id, status: old.status });
  };
  const existing = await retry();
  if (existing) return existing;
  const access = await resolveAccess();
  const { limits, attempt } = await admission(request, env, db, user, access);
  const items = await catalog(env);
  if (items.sourceCommit !== input.data_commit)
    throw new HttpError(409, 'Tooltip data changed; reload before sending');
  const selected = catalogItemSchema.safeParse(reportCatalogEntry(items, input.viewed_hash), {
    jitless: true,
  });
  if (!selected.success) throw new HttpError(422, 'Unknown tooltip');
  const item = selected.data;
  // sourceCommit alone cannot fence generator-only owner/variant remappings.
  // Never substitute a catalog identity for the one the reporter saw rendered.
  if (item.owner !== input.owner_hash || item.variant !== input.variant)
    throw new HttpError(409, 'Tooltip data changed; reload before sending');
  const lang = input.lang;
  if (!item.langs.includes(lang))
    throw new HttpError(422, 'Tooltip has no reportable text in this language');
  // Apps show English here, so the Feedback page does too: a report belongs to that text.
  if (item.langs.includes('en') && items.english?.[textHash(item)]?.includes(lang))
    throw new HttpError(409, 'Tooltip data changed; reload before sending');
  if (!access) {
    // Reserve a human-check attempt before the external call. Failed checks
    // and races cannot repeatedly consume siteverify without spending a limit.
    try {
      await db.batch(limitStatements(db, [attempt]));
    } catch (error) {
      if (String(error).includes('CHECK constraint'))
        throw new HttpError(429, 'Human check limit reached', {
          key: 'attempt10m',
          retry_after: Math.max(1, attempt.expires - now()),
        });
      throw new HttpError(503, 'Reports are unavailable');
    }
    await turnstile(env, token);
  }
  const noteAnchors = input.notes.flatMap(({ source, anchor }) =>
    source && anchor ? [{ source, anchor }] : [],
  );
  if (noteAnchors.length) await validateNoteAnchors(env, items, item.owner, lang, noteAnchors);
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  const id =
    'r-' + Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => alphabet[b & 31]).join('');
  const time = now();
  const statements = [
    ...limitStatements(db, limits),
    sql(
      db,
      `INSERT INTO reports(id,owner_hash,viewed_hash,variant,lang,seen_lang,rev,data_commit,category,note,source_url,src,reporter_id,reporter_login,trust,withdraw_hash,request_id,payload_hash,created_at,updated_at,links) VALUES(${Array(21).fill('?').join(',')})`,
      id,
      item.owner,
      input.viewed_hash,
      item.variant,
      lang,
      input.seen_lang ?? (lang !== input.lang ? input.lang : null),
      input.rev,
      input.data_commit,
      input.category,
      input.note,
      input.source_url ?? null,
      input.src ?? null,
      user?.id ?? null,
      user?.login ?? null,
      access ? 'role' : user ? 'account' : 'anonymous',
      await reportDigest(input.withdraw_secret),
      input.request_id,
      payloadHash,
      time,
      time,
      JSON.stringify(input.links),
    ),
    ...input.notes.map((n, index) => noteStatement(db, id, index + 1, n)),
    sql(
      db,
      "INSERT INTO events(report_id,at,actor_id,actor_login,action,to_status) VALUES(?,?,?,?,'submit','open')",
      id,
      time,
      user?.id ?? null,
      user?.login ?? null,
    ),
  ];
  try {
    await db.batch(statements);
  } catch (error) {
    const raced = await retry();
    if (raced) return raced;
    if (String(error).includes('CHECK constraint')) await checkLimits(db, limits);
    throw new HttpError(503, 'Reports are unavailable');
  }
  return json({ id, status: 'open' }, 201);
}
function noteStatement(
  db: ReportsDatabase,
  id: string,
  n: number,
  note: ReportSubmission['notes'][number],
) {
  const a = note.anchor;
  return sql(
    db,
    'INSERT INTO notes(report_id,n,category,text,exact,prefix,suffix,start,end,line,whole,rev,source_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id,
    n,
    note.category,
    note.text,
    a?.exact ?? null,
    a?.prefix ?? null,
    a?.suffix ?? null,
    a?.start ?? null,
    a?.end ?? null,
    a?.line ?? null,
    a ? 0 : 1,
    a?.rev ?? null,
    note.source ? JSON.stringify(note.source) : null,
  );
}
export async function reportOwn(
  row: ReportRow,
  user: Identity | undefined,
  secret: string | undefined,
) {
  if (user && user.id === row.reporter_id) return true;
  if (!row.reporter_id && secret && row.withdraw_hash) {
    const digest = await reportDigest(secret);
    // Compare fixed-size digests without an early return on differing bytes.
    let diff = 0;
    for (let i = 0; i < 64; i++) diff |= digest.charCodeAt(i) ^ row.withdraw_hash.charCodeAt(i);
    return diff === 0;
  }
  return false;
}
function noteValues<T extends { source_json?: unknown }>(row: T) {
  const { source_json, ...note } = row;
  return typeof source_json === 'string'
    ? { ...note, source: reportNoteSourceSchema.parse(JSON.parse(source_json)) }
    : note;
}
async function detail(db: ReportsDatabase, row: ReportRow, access: Access) {
  const notes = await sql(
    db,
    `SELECT n.* FROM notes n WHERE n.report_id=?${noteScope(access)} ORDER BY n.n`,
    row.id,
  ).all();
  const {
    withdraw_hash: _withdraw,
    payload_hash: _payload,
    request_id: _request,
    public_anchors: _public,
    files_epoch: _filesEpoch,
    files_cleanup: _filesCleanup,
    file_upload_keys: _fileUploadKeys,
    ...safe
  } = row;
  void _withdraw;
  void _payload;
  void _request;
  void _public;
  void _filesEpoch;
  void _filesCleanup;
  void _fileUploadKeys;
  const reporter =
    row.reporter_id === null
      ? null
      : await sql(
          db,
          'SELECT filed,accepted,rejected FROM reporters WHERE id=?',
          row.reporter_id,
        ).first();
  const events = await sql(
    db,
    'SELECT at,actor_id,actor_login,action,from_status,to_status,reason FROM events WHERE report_id=? ORDER BY at DESC,rowid DESC LIMIT 100',
    row.id,
  ).all();
  return {
    ...safe,
    reporter_id: row.status === 'withdrawn' ? null : row.reporter_id,
    notes: notes.results.map(noteValues),
    reporter_history: row.status === 'withdrawn' ? null : reporter,
    events: events.results,
    ...(await reviewContext(db, row.id)),
  };
}
const reviewFields = `
 (SELECT json_object('at',at,'from',from_status) FROM events WHERE report_id=reports.id AND action='reopen' ORDER BY at DESC,rowid DESC LIMIT 1) AS reopened_json,
 (SELECT json_object('text',reason,'by',actor_login,'at',at) FROM events WHERE report_id=reports.id AND action='respond' ORDER BY at DESC,rowid DESC LIMIT 1) AS response_json`;

function reviewValues(row: { response_json?: string | null; reopened_json?: string | null }) {
  const reopened = row.reopened_json
    ? (JSON.parse(row.reopened_json) as { at: number; from: string })
    : null;
  return {
    reopened_at: reopened?.at ?? null,
    reopened_from: reopened?.from ?? null,
    response: row.response_json ? (JSON.parse(row.response_json) as unknown) : null,
  };
}

async function reviewContext(db: ReportsDatabase, id: string) {
  const result = await sql(db, `SELECT ${reviewFields} FROM reports WHERE id=?`, id).first<{
    response_json: string | null;
    reopened_json: string | null;
  }>();
  return reviewValues(result ?? {});
}

async function reporterDetail(db: ReportsDatabase, row: ReportRow) {
  const safe = await sql(
    db,
    'SELECT id,owner_hash,viewed_hash,variant,lang,seen_lang,rev,data_commit,status,category,note,source_url,src,links,created_at,updated_at,closed_note,files_count,files_bytes FROM reports WHERE id=?',
    row.id,
  ).first();
  const notes = await sql(
    db,
    'SELECT n,category,text,exact,prefix,suffix,start,end,line,whole,rev,source_json FROM notes WHERE report_id=? ORDER BY n',
    row.id,
  ).all();
  return { ...safe, notes: notes.results.map(noteValues), ...(await reviewContext(db, row.id)) };
}

export async function reports(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url),
    path = url.pathname,
    method = request.method;
  const db = reportDB(env);
  // Public endpoints do not resolve an identity or access GitHub.
  if (method === 'GET' && path === '/reports/public') {
    const hash = hashParam(url.searchParams.get('hash') ?? '');
    const lang = reportLang(url.searchParams.get('lang'));
    if (hash === showcaseTooltipHash) return json([]);
    const page = await sql(
      db,
      "SELECT status,created_at AS age,variant,rev,public_anchors FROM reports INDEXED BY reports_public WHERE owner_hash=? AND lang=? AND status IN ('open','triaged') AND public_anchors<>'[]' ORDER BY created_at DESC,id DESC LIMIT 20",
      hash,
      lang,
    ).all<{ status: string; age: number; variant: string; rev: string; public_anchors: string }>();
    type PublicSelector = {
      n: number;
      variant?: string | null;
      viewed_hash?: number | null;
      category: string;
      rev: string | null;
      start: number | null;
      end: number | null;
    };
    return json(
      page.results
        .flatMap((report) =>
          (JSON.parse(report.public_anchors) as PublicSelector[]).map((anchor) => ({
            n: anchor.n,
            category: anchor.category,
            status: report.status,
            age: report.age,
            variant: anchor.variant ?? report.variant,
            ...(anchor.viewed_hash != null && { viewed_hash: anchor.viewed_hash }),
            rev: anchor.rev ?? report.rev,
            start: anchor.start,
            end: anchor.end,
          })),
        )
        .slice(0, 20),
    );
  }
  const receipt = /^\/reports\/r\/(r-[a-z2-7]{8})(?:\/(view|withdraw))?$/.exec(path);
  if (receipt && method === 'GET' && !receipt[2]) {
    const row = await sql(
      db,
      'SELECT status,closed_note FROM reports WHERE id=?',
      receipt[1],
    ).first();
    if (!row) throw new HttpError(404, 'Report not found');
    return json(row);
  }
  const user = request.headers.has('Authorization') ? await identity(request, env) : undefined;
  const getAccess = async (admittingReport = false) => {
    if (!user) return undefined;
    const key = `${env.GITHUB_OWNER}/${env.GITHUB_REPO}/${env.DATA_BRANCH}`;
    const id = String(user.id);
    const cached = reportPermissionsCache?.key === key ? reportPermissionsCache : undefined;
    if (admittingReport && cached && cached.until > Date.now() && !cached.users[id])
      return undefined;
    // A cached absence only affects submission trust. Reviewers are authorized against the
    // current head, so language and role revocations apply on the next request.
    const github = new GitHub(env);
    const head = await github.head();
    if (cached?.head === head && cached.until > Date.now()) return cached.users[id];
    const { users } = await permissions(github, head);
    reportPermissionsCache = { key, head, until: Date.now() + 60_000, users };
    return users[id];
  };
  if (path === '/reports' && method === 'POST')
    return submit(request, env, db, user, () => getAccess(true));
  if (receipt && method === 'POST' && receipt[2]) {
    const input = await body(
      request,
      z.object({ secret: z.string().max(128).optional() }).strict(),
      512,
    );
    const row = await reportRow(db, receipt[1]);
    const own = await reportOwn(row, user, input.secret);
    if (receipt[2] === 'view') {
      if (own) return json(await reporterDetail(db, row));
      const viewer = await getAccess();
      reportAccess(viewer, row.lang, row.category);
      return json(await detail(db, row, viewer));
    }
    if (!own) throw new HttpError(403, 'Receipt access denied');
    if (!['open', 'triaged', 'withdrawn'].includes(row.status))
      throw new HttpError(409, 'Only open reports may be withdrawn');
    const result = await db.batch([
      sql(
        db,
        "UPDATE reports SET status='withdrawn',note='',links='[]',source_url=NULL,src=NULL,reporter_login=NULL,closed_note=NULL,files_count=0,files_bytes=0,file_upload_keys='[]',files_cleanup=1,files_epoch=files_epoch+1,version=version+1,updated_at=? WHERE id=? AND status IN ('open','triaged') AND version=?",
        now(),
        row.id,
        row.version,
      ),
      sql(
        db,
        "DELETE FROM notes WHERE report_id=? AND EXISTS(SELECT 1 FROM reports WHERE id=? AND status='withdrawn')",
        row.id,
        row.id,
      ),
      sql(
        db,
        "DELETE FROM events WHERE report_id=? AND EXISTS(SELECT 1 FROM reports WHERE id=? AND status='withdrawn')",
        row.id,
        row.id,
      ),
    ]);
    if (!result[0].meta.changes && row.status !== 'withdrawn')
      throw new HttpError(409, 'Report changed; reload');
    if (result[0].meta.changes || row.files_cleanup) await finishReportFiles(env, db, row.id);
    return json({ id: row.id, status: 'withdrawn' });
  }
  if (method === 'GET' && path === '/reports/mine') {
    if (!user) throw new HttpError(401, 'Sign in required');
    return json(
      (
        await sql(
          db,
          'SELECT id,status,owner_hash,lang,created_at,updated_at,closed_note FROM reports WHERE reporter_id=? ORDER BY created_at DESC LIMIT 200',
          user.id,
        ).all()
      ).results,
    );
  }
  const attachment = /^\/reports\/(r-[a-z2-7]{8})\/files(?:\/([1-3]))?$/.exec(path);
  if (attachment) {
    if (!user) throw new HttpError(401, 'Sign in required');
    const row = await reportRow(db, attachment[1]),
      files = env.REPORTS_FILES_DB;
    if (!files) throw new HttpError(503, 'Attachments are unavailable');
    const own = row.reporter_id === user.id;
    if (method === 'GET' && attachment[2]) {
      if (!own) reportAccess(await getAccess(), row.lang, row.category);
      if (['spam', 'withdrawn'].includes(row.status))
        throw new HttpError(404, 'Screenshot unavailable');
      const file = await sql(
        files,
        'SELECT mime,hex(bytes) AS hex,name,note FROM files WHERE report_id=? AND n=?',
        row.id,
        Number(attachment[2]),
      ).first<{ mime: string; hex: string; name: string | null; note: string | null }>();
      if (!file) throw new HttpError(404, 'Screenshot unavailable');
      const nativeHex = (
        Uint8Array as typeof Uint8Array & { fromHex?: (text: string) => Uint8Array<ArrayBuffer> }
      ).fromHex;
      const bytes = nativeHex ? nativeHex(file.hex) : new Uint8Array(file.hex.length / 2);
      if (!nativeHex)
        for (let i = 0; i < bytes.length; i++)
          bytes[i] = Number.parseInt(file.hex.slice(i * 2, i * 2 + 2), 16);
      return new Response(bytes, {
        headers: {
          'Content-Type': file.mime,
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Content-Disposition': 'inline',
          Vary: 'Authorization',
          ...(file.name || file.note
            ? {
                [reportFileMetadataHeader]: encodeURIComponent(
                  JSON.stringify({ name: file.name ?? '', note: file.note ?? '' }),
                ),
                'Access-Control-Expose-Headers': reportFileMetadataHeader,
              }
            : {}),
        },
      });
    }
    if (method === 'DELETE' && attachment[2]) {
      const active = ['open', 'triaged'].includes(row.status);
      const access = own && active ? undefined : await getAccess();
      if (!own) reportMaintainer(access);
      const canDelete = active || access?.role === 'maintainer';
      const n = Number(attachment[2]);
      const token = crypto.randomUUID();
      const [, , journal] = await files.batch([
        sql(
          files,
          `INSERT OR IGNORE INTO file_deletions(report_id,n,token,upload_key,size,epoch)
           SELECT report_id,n,?,upload_key,size,? FROM files WHERE report_id=? AND n=? AND ?=1`,
          token,
          row.files_epoch,
          row.id,
          n,
          Number(canDelete),
        ),
        sql(files, 'DELETE FROM files WHERE report_id=? AND n=? AND changes()>0', row.id, n),
        sql(
          files,
          'SELECT token,upload_key,size,epoch FROM file_deletions WHERE report_id=? AND n=?',
          row.id,
          n,
        ),
      ]);
      const deleted = journal.results[0];
      if (!deleted && !canDelete) reportMaintainer(access);
      if (deleted) {
        // The file DB owns the journal until the report DB acknowledges the delta. A retry
        // cannot subtract twice, and an upload still in flight sees its removed key as settled.
        const recorded = `EXISTS(SELECT 1 FROM json_each(file_upload_keys) WHERE value=?1)`;
        const counted = `(?2 IS NULL OR EXISTS(SELECT 1 FROM json_each(file_upload_keys) WHERE value=?2))`;
        const applied = await sql(
          db,
          `UPDATE reports SET files_count=files_count-(${counted}),
             files_bytes=files_bytes-CASE WHEN ${counted} THEN ?3 ELSE 0 END,
             file_upload_keys=CASE WHEN ${counted} THEN json_insert(file_upload_keys,'$[#]',?1)
                ELSE json_insert(file_upload_keys,'$[#]',?1,'$[#]',?2) END
             WHERE id=?4 AND files_epoch=?5 AND status NOT IN ('withdrawn','spam') AND NOT ${recorded}`,
          'deleted:' + deleted.token,
          deleted.upload_key,
          deleted.size,
          row.id,
          deleted.epoch,
        ).run();
        if (applied.meta.changes) {
          await sql(
            db,
            "INSERT INTO events(report_id,at,actor_id,actor_login,action) SELECT id,?,?,?,'delete-attachment' FROM reports WHERE id=? AND status<>'withdrawn'",
            now(),
            user.id,
            user.login,
            row.id,
          ).run();
        }
        await sql(
          files,
          'DELETE FROM file_deletions WHERE report_id=? AND n=? AND token=?',
          row.id,
          n,
          deleted.token,
        ).run();
      }
      return json({ deleted: true });
    }
    if (method === 'POST' && !attachment[2]) {
      if (!own) throw new HttpError(403, 'Only the reporter may upload');
      if (['withdrawn', 'spam'].includes(row.status))
        throw new HttpError(409, 'Screenshots were removed from this report; uploads are closed');
      const upload = reportFileUpload(request.headers.get('X-Report-Request-Id'), row.request_id);
      const canInsert = ['open', 'triaged'].includes(row.status) && now() - row.created_at <= 600;
      if (!canInsert && !upload) throw new HttpError(403, 'Upload key expired or invalid');
      const accounted =
        upload && (JSON.parse(row.file_upload_keys) as string[]).includes(upload.key);
      const image = reportImage(await reportImageBody(request));
      if (request.headers.get('Content-Type') !== image.mime)
        throw new HttpError(415, 'Screenshot type does not match');
      if (canInsert && !accounted) {
        const size = await files
          .prepare("SELECT value FROM meta WHERE key='size_after'")
          .first<{ value: string }>();
        if (Number(size?.value ?? 0) > 450_000_000)
          throw new HttpError(503, 'Attachments are full; link a video instead');
      }
      const day = Math.floor(now() / 86400),
        key = `files:${user.id}:${day}`;
      const hash = await crypto.subtle.digest('SHA-256', image.bytes);
      const sha = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
      // Bind one string, then decode in SQLite: D1's byte-array binding validates
      // half a million JS numbers synchronously for a maximum-size screenshot.
      // toHex is native in the pinned workerd runtime; the fallback is bounded.
      const nativeHex = (image.bytes as Uint8Array & { toHex?: () => string }).toHex;
      const blob = nativeHex
        ? nativeHex.call(image.bytes)
        : Array.from(image.bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      let inserted = false;
      try {
        const result =
          canInsert && !accounted
            ? await files.batch([
                files
                  .prepare(
                    `INSERT INTO files(report_id,n,reporter_id,mime,size,sha256,created_at,upload_key,name,note,bytes)
               SELECT ?,COALESCE((SELECT n FROM (SELECT 1 n UNION SELECT 2 UNION SELECT 3) WHERE n NOT IN (SELECT n FROM files WHERE report_id=? UNION SELECT n FROM file_deletions WHERE report_id=?) ORDER BY n LIMIT 1),4),?,?,?,?,?,?,?,?,unhex(?)
               WHERE NOT EXISTS(SELECT 1 FROM files WHERE report_id=? AND upload_key=?)
                 AND NOT EXISTS(SELECT 1 FROM limits WHERE key=?)
                 AND ? + COALESCE((SELECT SUM(size) FROM files WHERE report_id=?),0) <= ?`,
                  )
                  .bind(
                    row.id,
                    row.id,
                    row.id,
                    user.id,
                    image.mime,
                    image.bytes.length,
                    sha,
                    now(),
                    upload?.key ?? null,
                    upload?.name ?? null,
                    upload?.note ?? null,
                    blob,
                    row.id,
                    upload?.key ?? null,
                    upload ? `removed:${row.id}:${upload.key}` : null,
                    image.bytes.length,
                    row.id,
                    maxReportFilesBytes,
                  ),
                sql(
                  files,
                  'INSERT INTO limits SELECT ?,1,30,? WHERE changes()>0 ON CONFLICT(key) DO UPDATE SET count=count+1',
                  key,
                  (day + 1) * 86400,
                ),
              ])
            : null;
        inserted = Boolean(result?.[0].meta.changes);
        if (inserted) {
          await sql(
            files,
            "UPDATE meta SET value=MAX(CAST(value AS INTEGER),?) WHERE key='size_after'",
            result?.[0].meta.size_after ?? 0,
          ).run();
        } else {
          const existing =
            upload &&
            (await sql(
              files,
              'SELECT sha256,name,note FROM files WHERE report_id=? AND upload_key=?',
              row.id,
              upload.key,
            ).first<{ sha256: string; name: string; note: string }>());
          if (!existing) {
            if (accounted) throw new HttpError(409, 'Screenshot was removed');
            if (!canInsert) throw new HttpError(403, 'Upload key expired or invalid');
            throw new HttpError(429, 'Screenshot limit reached');
          }
          if (
            existing.sha256 !== sha ||
            existing.name !== upload.name ||
            existing.note !== upload.note
          )
            throw new HttpError(409, 'Upload key belongs to a different screenshot');
        }
      } catch (error) {
        if (error instanceof HttpError) throw error;
        if (String(error).includes('REPORT_FILES_CLOSED'))
          throw new HttpError(409, 'Screenshots were removed from this report; uploads are closed');
        if (String(error).includes('CHECK constraint'))
          throw new HttpError(429, 'Screenshot limit reached');
        throw new HttpError(503, 'Attachments are unavailable');
      }
      const liveUpload = "status NOT IN ('withdrawn','spam')";
      const current = await sql(
        db,
        `UPDATE reports SET files_count=files_count+1,files_bytes=files_bytes+?${upload ? ",file_upload_keys=json_insert(file_upload_keys,'$[#]',?)" : ''}
         WHERE id=? AND files_epoch=? AND ${liveUpload}${upload ? ' AND NOT EXISTS(SELECT 1 FROM json_each(file_upload_keys) WHERE value=?)' : ''}`,
        ...(upload
          ? [image.bytes.length, upload.key, row.id, row.files_epoch, upload.key]
          : [image.bytes.length, row.id, row.files_epoch]),
      ).run();
      if (!current.meta.changes) {
        if (
          upload &&
          (await sql(
            db,
            `SELECT 1 FROM reports WHERE id=? AND files_epoch=? AND ${liveUpload} AND EXISTS(SELECT 1 FROM json_each(file_upload_keys) WHERE value=?)`,
            row.id,
            row.files_epoch,
            upload.key,
          ).first())
        )
          return json({ uploaded: true }, 201);
        throw new HttpError(409, 'Report is no longer open');
      }
      return json({ uploaded: true }, 201);
    }
  }
  const access = await getAccess();
  reportAccess(access);
  const scope = reportScope(access);
  if (method === 'GET' && path === '/reports/index') {
    const cached = await db
      .prepare("SELECT value FROM meta WHERE key='marker_rev'")
      .first<{ value: string }>();
    const scopeTag =
      access.role === 'maintainer'
        ? 'all'
        : access.role === 'translator'
          ? `assigned:${[...new Set(scope.values)].sort().join(',')}`
          : 'ordinary';
    const indexTag = async (rev: string) => `"${await reportDigest(`${rev}:${scopeTag}`)}"`;
    const headers = {
      ETag: await indexTag(String(cached!.value)),
      'Cache-Control': 'private, max-age=0',
      Vary: 'Authorization',
      'Access-Control-Expose-Headers': 'ETag',
    };
    if (request.headers.get('If-None-Match') === headers.ETag)
      return new Response(null, { status: 304, headers });
    // Snapshot revision and counts together: never label an old snapshot with a new revision.
    const result = await db.batch([
      db.prepare("SELECT value FROM meta WHERE key='marker_rev'"),
      access.role === 'maintainer'
        ? db.prepare('SELECT owner_hash,lang,n FROM open_counts WHERE n>0')
        : sql(
            db,
            `SELECT owner_hash,lang,SUM(n) AS n FROM report_rollups INDEXED BY rollups_list WHERE status IN ('open','triaged') AND ${scope.condition} GROUP BY owner_hash,lang`,
            ...scope.values,
          ),
    ]);
    // D1 batch read results have the same result shape as all().
    const rows = result;
    headers.ETag = await indexTag(String(rows[0].results[0].value));
    const open: Record<string, Record<string, number>> = {};
    for (const row of rows[1].results) (open[row.owner_hash] ??= {})[row.lang] = Number(row.n);
    return new Response(
      JSON.stringify({ v: 1, rev: headers.ETag.slice(1, -1), scope: scopeTag, open }),
      {
        headers: { ...headers, 'Content-Type': 'application/json' },
      },
    );
  }
  if (method === 'GET' && path === '/reports') {
    const hash = hashParam(url.searchParams.get('hash') ?? '');
    const lang = reportLang(url.searchParams.get('lang'));
    reportAccess(access, lang);
    const { limit, paginated, after } = detailPage(url, hash, lang);
    // The cursor only positions the read. Every statement reapplies the current access scope.
    const seek = after.length ? 'AND (created_at,id)<(?,?)' : '';
    const page = `FROM reports WHERE owner_hash=? AND lang=? AND (${scope.condition}) ${seek} ORDER BY created_at DESC,id DESC LIMIT ?`;
    const values = [hash, lang, ...scope.values, ...after];
    // Read the same page in one snapshot. The extra row only signals continuation.
    const [reportRows, notes, histories] = await db.batch([
      sql(db, `SELECT *,${reviewFields} ${page}`, ...values, paginated ? limit + 1 : limit),
      sql(
        db,
        `SELECT n.* FROM notes n WHERE n.report_id IN (SELECT id ${page})${noteScope(access)} ORDER BY n.n LIMIT 1000`,
        ...values,
        limit,
      ),
      sql(db, `SELECT * FROM reporters WHERE id IN (SELECT reporter_id ${page})`, ...values, limit),
    ]);
    const rows = reportRows.results.slice(0, limit).map((result) => {
      const row = result as typeof result &
        ReportRow & { response_json: string | null; reopened_json: string | null };
      const {
        withdraw_hash: _withdraw,
        payload_hash: _payload,
        request_id: _request,
        public_anchors: _public,
        files_epoch: _filesEpoch,
        files_cleanup: _filesCleanup,
        file_upload_keys: _fileUploadKeys,
        response_json: _responseJson,
        reopened_json: _reopenedJson,
        ...safe
      } = row;
      void _withdraw;
      void _payload;
      void _request;
      void _public;
      void _filesEpoch;
      void _filesCleanup;
      void _fileUploadKeys;
      void _responseJson;
      void _reopenedJson;
      return {
        ...safe,
        ...reviewValues(row),
        reporter_id: row.status === 'withdrawn' ? null : row.reporter_id,
        notes: notes.results.filter((n) => n.report_id === row.id).map(noteValues),
        reporter_history:
          row.status === 'withdrawn'
            ? null
            : (histories.results.find((h) => h.id === row.reporter_id) ?? null),
      };
    });
    if (!paginated) return json(rows);
    const last = rows.at(-1);
    const cursor =
      reportRows.results.length > limit && last
        ? `v1:${hash}:${lang}:${last.created_at}:${last.id}`
        : null;
    return json({ rows, cursor });
  }
  if (method === 'GET' && path === '/reports/admin') {
    reportMaintainer(access);
    if (!env.REPORTS_FILES_DB) throw new HttpError(503, 'Attachments are unavailable');
    return json({
      files: await env.REPORTS_FILES_DB.prepare(
        "SELECT value AS size_after FROM meta WHERE key='size_after'",
      ).first(),
    });
  }
  if (method === 'GET' && path === '/reports/list') {
    const conditions: string[] = [scope.condition],
      values: (string | number)[] = [...scope.values];
    for (const key of ['status', 'lang', 'category'] as const) {
      const value = url.searchParams.get(key);
      if (value) {
        conditions.push(`${key}=?`);
        values.push(value);
      }
    }
    if (!url.searchParams.has('status')) conditions.push("status IN ('open','triaged','fixed')");
    if (url.searchParams.get('signed_in') === '1') conditions.push("trust IN ('account','role')");
    const filter = conditions.join(' AND ');
    const cursor = url.searchParams.get('cursor');
    const after = [];
    if (cursor) {
      const parts = cursor.split(':');
      after.push(hashParam(parts[0]), reportLang(parts[1] ?? null));
    }
    const since = url.searchParams.get('since');
    if (since) {
      const time = Number(since);
      if (!Number.isSafeInteger(time) || time < 0) throw new HttpError(400, 'Invalid age filter');
    }
    const result = await sql(
      db,
      `WITH page AS (
         SELECT owner_hash,lang,SUM(n) AS reports,MIN(created_at) AS created_at,MAX(updated_at) AS updated_at,
           SUM(CASE WHEN status IN ('open','triaged') THEN n ELSE 0 END) AS open,
           SUM(CASE WHEN status='fixed' THEN n ELSE 0 END) AS awaiting_publish,
           MAX(trust='role') AS has_role,MAX(trust<>'anonymous') AS has_account,
           json_group_array(json_array(category,n)) AS kind_rollups
         FROM report_rollups INDEXED BY rollups_list
         WHERE ${filter} ${cursor ? 'AND (owner_hash,lang)>(?,?)' : ''}
         GROUP BY owner_hash,lang ${since ? 'HAVING MIN(created_at)>=?' : ''}
         ORDER BY owner_hash,lang LIMIT 201
       )
       SELECT page.*, EXISTS(
         SELECT 1 FROM report_rollups AS visible INDEXED BY rollups_list
         WHERE visible.owner_hash=page.owner_hash AND visible.lang=page.lang AND (${filter})
           AND EXISTS (
             SELECT 1 FROM reports INDEXED BY reports_with_proof
             WHERE (owner_hash,lang,status,category,trust)=
               (visible.owner_hash,visible.lang,visible.status,visible.category,visible.trust)
               AND (${reportHasProof})
           )
       ) AS has_proof FROM page ORDER BY owner_hash,lang`,
      ...values,
      ...after,
      ...(since ? [Number(since)] : []),
      ...values,
    ).all<{ owner_hash: number; lang: string; kind_rollups: string; has_proof: number }>();
    const rows = result.results.slice(0, 200).map(({ kind_rollups, has_proof, ...row }) => {
      const counts = new Map<string, number>();
      for (const [kind, count] of JSON.parse(kind_rollups) as [string, number][])
        counts.set(kind, (counts.get(kind) ?? 0) + count);
      let dominant_kind: string | null = null;
      let largest = 0;
      const kind_counts: Record<string, number> = Object.fromEntries(
        [...counts.keys()].sort().map((kind) => {
          const count = counts.get(kind)!;
          if (count > largest) {
            dominant_kind = kind;
            largest = count;
          }
          return [kind, count];
        }),
      );
      return { ...row, dominant_kind, kind_counts, has_proof: Boolean(has_proof) };
    });
    const last = rows.at(-1);
    const representation = {
      rows,
      cursor: result.results.length > 200 ? `${last?.owner_hash}:${last?.lang}` : null,
    };
    const etag = `"${await reportDigest(JSON.stringify(representation))}"`;
    if (request.headers.get('If-None-Match') === etag)
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': 'private, max-age=0',
          Vary: 'Authorization',
          'Access-Control-Expose-Headers': 'ETag',
        },
      });
    const response = json(representation);
    response.headers.set('ETag', etag);
    response.headers.set('Cache-Control', 'private, max-age=0');
    response.headers.set('Vary', 'Authorization');
    response.headers.set('Access-Control-Expose-Headers', 'ETag');
    return response;
  }
  if (method === 'POST' && path === '/reports/admin') {
    reportMaintainer(access);
    const input = await body(
      request,
      z.discriminatedUnion('action', [
        z
          .object({
            action: z.literal('pause'),
            scope: z.enum(['all', 'anonymous']),
            value: z.boolean(),
          })
          .strict(),
        z
          .object({ action: z.enum(['block', 'unblock']), id: z.number().int().positive() })
          .strict(),
        z.object({ action: z.literal('purge-now') }).strict(),
      ]),
      512,
    );
    if (input.action === 'pause')
      await sql(
        db,
        'UPDATE meta SET value=? WHERE key=?',
        input.value ? '1' : '0',
        `pause_${input.scope}`,
      ).run();
    else if (input.action === 'block')
      await sql(
        db,
        'INSERT OR REPLACE INTO blocked(reporter_id,by,at) VALUES(?,?,?)',
        input.id,
        user!.login,
        now(),
      ).run();
    else if (input.action === 'unblock')
      await sql(db, 'DELETE FROM blocked WHERE reporter_id=?', input.id).run();
    else await purgeReports(env);
    return json({ ok: true });
  }
  const item = /^\/reports\/(r-[a-z2-7]{8})(?:\/(action))?$/.exec(path);
  if (item) {
    const row = await reportRow(db, item[1]);
    reportAccess(access, row.lang, row.category);
    if (method === 'DELETE' && !item[2]) {
      reportMaintainer(access);
      await deleteReportFiles(env, row.id);
      await sql(db, 'DELETE FROM reports WHERE id=?', row.id).run();
      return json({ deleted: true });
    }
    if (method === 'POST' && item[2]) {
      const input = await body(request, reportActionSchema, 8192);
      if (input.expected_version !== row.version)
        throw new HttpError(409, 'Report changed; reload');
      if (row.status === 'withdrawn') throw new HttpError(409, 'Report withdrawn');
      if (row.status === 'spam') reportMaintainer(access);
      if (row.files_cleanup) await finishReportFiles(env, db, row.id);
      const fields: string[] = [],
        params: (string | number | null)[] = [];
      const set = (key: string, value: string | number | null) => {
        fields.push(`${key}=?`);
        params.push(value);
      };
      const active = ['open', 'triaged'].includes(row.status);
      let status = row.status;
      if (input.action === 'triage') {
        if (!active) throw new HttpError(409, 'Report is resolved');
        status = 'triaged';
      }
      if (input.action === 'claim') {
        if (!active) throw new HttpError(409, 'Report is resolved');
        set('claimed_by', user!.login);
        status = 'triaged';
      }
      if (input.action === 'resolve') {
        if (!active || !input.commit || !input.publishable)
          throw new HttpError(400, 'Open report, commit, and publishable hash required');
        const github = new GitHub(env),
          head = await github.head();
        const query = new URLSearchParams({
          sha: head,
          path: `tooltips/${row.owner_hash}.json`,
          per_page: '1',
        });
        const history = historySchema.parse(await github.result(`/commits?${query}`));
        const [file, aliases] = await github.files(
          [`tooltips/${row.owner_hash}.json`, 'aliases.json'],
          head,
        );
        if (
          history[0]?.sha !== input.commit ||
          !file ||
          (await publishableHash(
            tooltipSchema.parse(file.value),
            aliasesSchema.parse(aliases?.value ?? {}),
          )) !== input.publishable
        )
          throw new HttpError(409, 'Fix does not match the latest tooltip save');
        status = 'fixed';
        set('fix_commit', input.commit);
        set('fix_publishable', input.publishable);
        set('fixed_by', user!.login);
        set('fixed_at', now());
        set('published_at', null);
      }
      if (input.action === 'confirmPublished') {
        if (row.status !== 'fixed' || input.publishable !== row.fix_publishable)
          throw new HttpError(409, 'Fix evidence changed');
        const github = new GitHub(env),
          head = await github.head();
        const pushed = pushedSchema.parse(
          (await github.requiredFile('live/pushed.json', head)).value,
        );
        if (pushed[row.owner_hash] !== input.publishable)
          throw new HttpError(409, 'Fix is not published');
        if (!row.published_at) set('published_at', now());
      }
      // Undo of a triage: only by the person who triaged it, and only while that triage is still
      // the report's last change (every versioned change records an event; the expected version
      // above pins the version the triage produced).
      let undoTriage = false;
      if (input.action === 'reopen') {
        if (active) {
          const last = await sql(
            db,
            'SELECT actor_id,action,from_status,to_status FROM events WHERE report_id=? ORDER BY at DESC,rowid DESC LIMIT 1',
            row.id,
          ).first<{
            actor_id: number | null;
            action: string;
            from_status: string | null;
            to_status: string | null;
          }>();
          if (
            row.status !== 'triaged' ||
            last?.action !== 'triage' ||
            last.from_status !== 'open' ||
            last.to_status !== 'triaged' ||
            last.actor_id !== user!.id
          )
            throw new HttpError(409, 'Report already open');
          undoTriage = true;
        } else set('published_at', null);
        status = 'open';
      }
      if (input.action === 'close') status = 'closed';
      if (input.action === 'reject') {
        if (!input.reason) throw new HttpError(400, 'Reason required');
        status = 'rejected';
        set('closed_note', input.reason);
      }
      if (input.action === 'duplicate') {
        if (!input.of || input.of === row.id) throw new HttpError(400, 'Duplicate target required');
        const target = await reportRow(db, input.of);
        reportAccess(access, target.lang, target.category);
        if (
          target.owner_hash !== row.owner_hash ||
          target.lang !== row.lang ||
          ['duplicate', 'withdrawn', 'spam'].includes(target.status)
        )
          throw new HttpError(400, 'Invalid duplicate target');
        status = 'duplicate';
        set('duplicate_of', target.id);
      }
      if (input.action === 'spam') {
        reportMaintainer(access);
        set('files_count', 0);
        set('files_bytes', 0);
        set('file_upload_keys', '[]');
        set('files_cleanup', 1);
        fields.push('files_epoch=files_epoch+1');
        status = 'spam';
      }
      if (input.action === 'closedNote') {
        if (input.text === undefined) throw new HttpError(400, 'Text required');
        set('closed_note', input.text);
      }
      const responseText = input.action === 'respond' ? input.text?.trim() : undefined;
      if (input.action === 'respond' && !responseText)
        throw new HttpError(400, 'Response text required');
      const extra: ReportStatement[] = [];
      if (input.action === 'reanchor') {
        if (!input.n || !input.anchor) throw new HttpError(400, 'Note and anchor required');
        const note = await sql(
          db,
          `SELECT n.n,n.source_json FROM notes n WHERE n.report_id=? AND n.n=?${noteScope(access)}`,
          row.id,
          input.n,
        ).first();
        if (!note) throw new HttpError(404, 'Note not found');
        const a = input.anchor;
        if (typeof note.source_json === 'string') {
          const source = reportNoteSourceSchema.parse(JSON.parse(note.source_json));
          await validateNoteAnchors(env, await catalog(env), row.owner_hash, reportLang(row.lang), [
            { source, anchor: a },
          ]);
        }
        extra.push(
          sql(
            db,
            'UPDATE notes SET prev_rev=rev,prev_exact=exact,prev_prefix=prefix,prev_suffix=suffix,prev_start=start,prev_end=end,rev=?,exact=?,prefix=?,suffix=?,start=?,end=?,line=?,whole=0 WHERE report_id=? AND n=? AND changes()>0',
            a.rev,
            a.exact,
            a.prefix,
            a.suffix,
            a.start,
            a.end,
            a.line,
            row.id,
            input.n,
          ),
        );
      }
      const at = now();
      set('status', status);
      set('updated_at', at);
      const result = await db.batch([
        sql(
          db,
          `UPDATE reports SET ${fields.join(',')},version=version+1 WHERE id=? AND version=?`,
          ...params,
          row.id,
          row.version,
        ),
        ...extra,
        sql(
          db,
          'INSERT INTO events(report_id,at,actor_id,actor_login,action,from_status,to_status,reason) SELECT ?,?,?,?,?,?,?,? WHERE changes()>0',
          row.id,
          at,
          user!.id,
          user!.login,
          undoTriage ? 'untriage' : input.action,
          row.status,
          status,
          responseText ?? input.reason ?? null,
        ),
      ]);
      if (!result[0].meta.changes) throw new HttpError(409, 'Report changed; reload');
      if (input.action === 'spam') await finishReportFiles(env, db, row.id);
      return json({
        id: row.id,
        status,
        version: row.version + 1,
        ...(input.action === 'reopen' && !undoTriage
          ? { reopened_at: at, reopened_from: row.status }
          : {}),
        ...(responseText ? { response: { text: responseText, by: user!.login, at } } : {}),
      });
    }
  }
  throw new HttpError(404, 'Endpoint not found');
}
export async function deleteReportFiles(env: Env, id: string) {
  if (!env.REPORTS_FILES_DB) throw new HttpError(503, 'Attachments are unavailable');
  await env.REPORTS_FILES_DB.batch(closeReportFiles(env.REPORTS_FILES_DB, id));
}
async function finishReportFiles(env: Env, db: ReportsDatabase, id: string) {
  await deleteReportFiles(env, id);
  await sql(db, 'UPDATE reports SET files_cleanup=0 WHERE id=?', id).run();
}
function closeReportFiles(files: ReportsDatabase, id: string): ReportStatement[] {
  return [
    sql(files, 'INSERT OR IGNORE INTO files_closed(report_id) VALUES(?)', id),
    sql(files, 'DELETE FROM files WHERE report_id=?', id),
    sql(files, 'DELETE FROM file_deletions WHERE report_id=?', id),
  ];
}

/** Hourly, bounded batches: 1536 reports/day covers the public ceiling plus role holders. */
export async function purgeReports(env: Env) {
  const db = reportDB(env),
    files = env.REPORTS_FILES_DB,
    time = now();
  if (!files) throw new HttpError(503, 'Attachments are unavailable');
  const statuses = [
    'open',
    'triaged',
    'spam',
    'fixed',
    'closed',
    'rejected',
    'duplicate',
    'withdrawn',
  ];
  const [cleanup, ...pages] = await db.batch([
    db.prepare('SELECT id FROM reports WHERE files_cleanup=1 ORDER BY id LIMIT 64'),
    ...statuses.map((status) =>
      sql(
        db,
        'SELECT id,status,version,updated_at FROM reports INDEXED BY reports_purge WHERE status=? AND updated_at<? ORDER BY updated_at,id LIMIT 64',
        status,
        time - (['open', 'triaged'].includes(status) ? 365 : status === 'spam' ? 7 : 180) * 86400,
      ),
    ),
  ]);
  // At most 8 x 64 covered index entries, regardless of retained history.
  const candidates = {
    results: pages
      .flatMap((page) =>
        page.results.map((row) => ({
          id: String(row.id),
          status: String(row.status),
          version: Number(row.version),
          updated_at: Number(row.updated_at),
        })),
      )
      .sort((a, b) => a.updated_at - b.updated_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, 64),
  };
  // Stale open reports close now and retain screenshots for the terminal
  // 30-day grace. Physical report deletion is files-first and retryable.
  const pending = cleanup.results.map((row) => String(row.id));
  const deleting = new Set(pending);
  for (const row of candidates.results)
    if (!['open', 'triaged'].includes(row.status)) deleting.add(row.id);
  if (deleting.size) await files.batch([...deleting].flatMap((id) => closeReportFiles(files, id)));
  await db.batch([
    ...pending.map((id) => sql(db, 'UPDATE reports SET files_cleanup=0 WHERE id=?', id)),
    ...candidates.results.map((row) =>
      ['open', 'triaged'].includes(row.status)
        ? sql(
            db,
            "UPDATE reports SET status='closed',closed_note='stale',version=version+1,updated_at=? WHERE id=? AND version=?",
            time,
            row.id,
            row.version,
          )
        : sql(db, 'DELETE FROM reports WHERE id=? AND version=?', row.id, row.version),
    ),
    sql(
      db,
      'DELETE FROM limits WHERE key IN (SELECT key FROM limits WHERE expires_at<? ORDER BY expires_at LIMIT 1000)',
      time,
    ),
    sql(
      db,
      "DELETE FROM meta WHERE key='daily_salt' AND substr(value,1,instr(value,':')-1)<>?",
      String(Math.floor(time / 86400)),
    ),
  ]);
  const cursor = await files
    .prepare("SELECT value FROM meta WHERE key='sweep_cursor'")
    .first<{ value: string }>();
  const page = await sql(
    files,
    'SELECT DISTINCT report_id FROM files WHERE report_id>? ORDER BY report_id LIMIT 64',
    cursor?.value ?? '',
  ).all<{ report_id: string }>();
  const ids = page.results.map((r) => r.report_id);
  const rows = ids.length
    ? await sql(
        db,
        `SELECT id,status,updated_at FROM reports WHERE id IN (${ids.map(() => '?').join(',')})`,
        ...ids,
      ).all<ReportRow>()
    : { results: [] };
  const byId = new Map(rows.results.map((row) => [row.id, row]));
  const expired = ids.filter((id) => {
    const row = byId.get(id);
    return (
      !row || (!['open', 'triaged'].includes(row.status) && row.updated_at < time - 30 * 86400)
    );
  });
  await files.batch([
    ...expired.flatMap((id) => closeReportFiles(files, id)),
    sql(
      files,
      'DELETE FROM limits WHERE key IN (SELECT key FROM limits WHERE expires_at<? LIMIT 1000)',
      time,
    ),
    sql(
      files,
      "INSERT INTO meta VALUES('sweep_cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      ids.length === 64 ? ids.at(-1)! : '',
    ),
  ]);
  if (expired.length)
    await db.batch(
      expired.map((id) =>
        sql(
          db,
          'UPDATE reports SET files_count=0,files_bytes=0,files_epoch=files_epoch+1 WHERE id=?',
          id,
        ),
      ),
    );
}
