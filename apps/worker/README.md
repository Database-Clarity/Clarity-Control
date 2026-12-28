# Clarity editor API

Cloudflare Worker for GitHub App sign-in, permission-checked editing and publishing.
There is no database: authored data lives on a Git branch, and sessions are signed
30-day bearer tokens. Follow [OWNER-SETUP.md](./OWNER-SETUP.md) before deployment.
This package does not deploy as part of the root build.

## Endpoints

All errors are JSON `{ error, details? }`. Send `Authorization: Bearer <session>`
for protected endpoints, including Compendium refresh and status. CORS allows `SITE_ORIGIN` and
`http://localhost:5173`; other browser origins are rejected, including on writes.
Roles always come from `config/permissions.json` on the current data-branch head,
never from a request or token. Permissions are read on every request and retry
(no stale permission cache).

The Worker answers on `https://api.d2clarity.com`, `https://auth.control.d2clarity.com`, and
the earlier `https://clarity-editor-api.cboweris.workers.dev`. Sign-in runs only on an address
with a callback in `OAUTH_CALLBACK_URL` or `OAUTH_CALLBACK_URLS` (auth.control and the earlier
address) and uses that callback; `API_HOSTS` names the address without sign-in (api.). No other
Worker may share a sign-in host: a page there could read a sign-in code.

| Method / path                             | Request                                                                  | Success                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `GET /auth/login`                         | Browser navigation                                                       | 302 to GitHub; signed, browser-bound OAuth state cookie (10 minutes)                |
| `GET /auth/callback`                      | GitHub `code`, `state` query                                             | 302 to `SITE_URL#/auth/callback?session=<token>`; state cookie cleared              |
| `GET /me`                                 | Bearer token                                                             | `{ id: number, login, role: string \| null, languages: string[] }`                  |
| `GET /glossary/:lang`                    | Member token, non-English language | `{ revision, glossary }` |
| `POST /glossary/:lang`                   | `{ ops: [{ key, base, next }] }`; maintainer or translator of this language | `{ commit, revision, glossary }`; 409 `{ conflicts: [{ key, head }] }` |
| `POST /save`                              | `{ changes: [{ hash, base: Tooltip \| null, next: Tooltip }], message }` | `{ commit, tooltips: Tooltip[] }`                                                   |
| `POST /push-live`                         | `{ hashes: number[] }`                                                   | `{ commit, liveCommit, pushed: { [hash]: publishableHash }, branch }`               |
| `POST /compendium/refresh`                | Editor/maintainer token                                                  | 202 `{ requestedAt, runId }`                                                        |
| `GET /compendium/refresh/status`          | Editor/maintainer token. `?includeHistory=1` checks recent run attempts for the latest successful completion. | `{ run: { id, status, conclusion, created_at, html_url } \| null, successfulCheckAt: string \| null }` |
| `GET /generator/refresh`                  | Maintainer token. Compares Bungie's live version with the item list's.   | `{ state, checkedAt, reason?, runUrl?, retryAt? }`; `state` is `current`, `running`, `waiting`, `failed`, or `bungie-unavailable` |
| `POST /generator/refresh`                 | Maintainer token. Also starts the generator when the list is behind and no run is active. | Same as the GET                                                                     |
| `GET /outputs/status`                     | Maintainer token. The app files that are behind the published data or failed to build. | `{ failures: [{ scope, files, since, reason, runUrl, retry }] }`; empty when every file is built |
| `GET /permissions`                        | Maintainer token                                                         | `{ revision, permissions: { users: { [githubId]: { login, role, languages? } } } }` |
| `PUT /permissions`                        | `{ revision, permissions }`; maintainer only. 409 if `revision` is stale | `{ commit, revision, permissions }`                                                 |
| `GET /history/:hash?page=1`               | Authorized member token                                                  | `{ page, commits: [{ commit, author, date, message }] }`, 30 per page               |
| `GET /history/:hash?commit=<40-char SHA>` | Authorized member token                                                  | `{ commit, tooltip }`                                                               |
| `GET /history/:hash?live=1`               | Authorized member token                                                  | `{ pushedHash: string \| null, tooltip: Tooltip \| null }`                          |
| `GET /settings`                           | Authorized member token                                                  | `{ settings: SyncedSettings \| null, revision, unreadable }`                        |
| `PUT /settings`                           | `{ settings, revision: string \| null }`, at most 4096 bytes             | `{ settings, revision }`; 409 `{ error, settings, revision }`                       |

At minute 37 of each hour the minute trigger, once its own work has settled, also looks for app files
that are behind the published data (`src/outputs.ts`). With no run queued or active it starts
converter's `main.yml`, which builds only what is published already: at most once an hour and three
times per change (a publish or a config save), counted from GitHub's run history. It waits while
Bungie is down, and builds the old files again only when a build of the newest publish passed its check
and then failed. A failed check is logged and stops nothing else.

Glossaries are limited to 1,000 terms and 256 KiB of UTF-8 JSON. A save that
shrinks an existing file over the byte limit is still allowed.

History entries additionally include `login` and `avatar` (nullable); `author`
retains the git-name fallback. Push-live accepts an optional `expected` map of
reviewed publishable digests and rejects changed selections with 409 before writing.
It records each exported tooltip in `live/tooltips/<hash>.json` atomically with
its pushed marker. The live-history query validates this snapshot against its marker.
For older markers it searches up to 300 historical versions for matching publishable
content; missing history is an explicit 409, never a guessed baseline. No marker
returns nulls. The snapshot represents authored text before export-time fallbacks.

The web app must consume the session from the callback **fragment**, remove it
from browser history immediately, and use it in the bearer header. It must not
send the token in URLs or logs. OAuth user access tokens are used only to fetch
GitHub identity and are not persisted. A signed-in, unconfigured user gets
`role: null` and cannot read history or write. All data commits name the editor
as author (`login`, `<id>+<login>@users.noreply.github.com`) and the App bot as
committer. The installation token is restricted to the configured repository.

### Synced user settings

`/settings` stores one encrypted row per user in the private `clarity-settings` D1
binding `SETTINGS_DB`, with its own migrations in `migrations/settings`. The row id
is HMAC-SHA256 of the user id; AES-256-GCM authenticates that id as associated data.
Both keys retain the HKDF-SHA256 derivation from `SESSION_SECRET` with the
`clarity-user-settings-v1` domain. No padding or other users' re-encryption is needed.
Fresh role checks still read GitHub permissions; settings storage makes no GitHub
requests, commits, or branch changes. `SETTINGS_BRANCH` is no longer used.

The random revision is stored in the row and authenticated inside the ciphertext.
A stale PUT gets 409 and the stored copy; atomic conditional SQL writes prevent
concurrent overwrites. Identical settings skip writes. Unreadable rows are reported
to their owner and can be replaced using a null revision. `SESSION_SECRET` is the
stored-data key: it also derives the ids and keys of personal snippets and worklists,
and the publish account ids. Replacing it makes all those rows unreadable for good
(clients retain their local settings copy), but signs nobody out. Sessions, OAuth state,
and save parts are signed with `SIGN_IN_SECRET` alone; replacing that one only signs
everyone out. D1 starts empty: no GitHub settings are copied, and the existing browser copy
seeds the account on the next sync. The old `editor-settings` branch is untouched.
Root must replace the placeholder database id and apply the settings migration
before deploying. The web API contract, role checks, and 4096-byte limit are unchanged.

### Safe to close

A save on `/save`, `/save?phase=land`, or `/save/stage` with `note` (its id), `keys`, `more`,
and `browser` in the query gets a row in `save_notes` (`SETTINGS_DB`) and is answered as
`application/x-ndjson`: `{"safe":true}` once the whole request is here and the row is stored,
then `{"status","date"}`, then the usual JSON body. The HTTP status itself is always 200. Without
these parameters the answer is the usual one. Without the table only the `safe` line is missing.
The row has no tooltip text and is deleted when the save lands. A failed one stays until its
person dismisses it (`POST /save/seen` `{ ids }`), saves the tooltips again, or 30 days pass;
`GET /publish/mine` returns it as `saves`. A row without an outcome after three minutes, or
with an error of the server (5xx, after which GitHub may still have the write), is answered from
the publisher's record or the history of the data branch.

### Save and conflicts

Maximum 100 distinct changes per save; message length 1–500; JSON body <=2 MB.
`base: null` creates a tooltip only if its path does not exist. Hashes must agree
with their record and filenames. Deletion is not exposed.
Saving an alias hash returns 422 naming its canonical tooltip; old drafts cannot
recreate folded frame or sandbox tooltip files. Alias loading failures block
saves rather than bypassing that guard.

Maintainers, editors and trial users can edit. Translators can change only
`text[lang]` in their configured languages, not associations, snapshots, custom
fields or legacy metadata. Both the client delta and final merged delta are
checked. Core `merge3` merges concurrent language/field edits. A real conflict
returns **409** `{ conflicts: [{ hash, base, head, next, fields: string[] }] }`
without committing any of the changes. A create/delete race uses field
`"$exists"`. Resolve against `head` and resubmit it as `base`. A ref-update race
restarts permissions, reads and merging up to three times. Exhaustion returns
409 `{ error }`; clients must distinguish this from a field-conflict response.

### Push-live safety

Only editors and maintainers may push. `LIVE_BRANCH` defaults to
**`converter-v2-test`**, not production `converter`. The target branch must already
contain a copy of `liveDescriptions.json`. No endpoint creates branches.

Selected tooltips are read from one immutable data commit; generator `v2`
items/categories supply the core export catalog, including optional item facts.
Categories without a legacy type (verbs) retain their category id. Generic
`aliases.json` resolves requested frame/sandbox aliases to canonical tooltips and
deduplicates selections. Core export writes the shared text once, on the canonical
entry; every frame/sandbox alias is written as a reference stub
`{ hash, aliasOf, aliasKind, ...ownFacts }` (see `@clarity/core` `exportLegacy`), where
frame aliases keep their own manifest identity/category and sandbox aliases only the
facts the catalog has for them. Stubs are written as-is and never stamped.
**Cut-over constraint:** the converter that understands stubs must be published before
push-live targets the real `converter` branch; an older converter has no editor text on
stubs and would drop frame aliases. Pushed markers refer
only to canonical authored tooltips. Existing
unselected perks, database settings and other root fields are preserved.
Each request accepts 1–10 000 distinct selected hashes (a sanity bound, not a product
limit) before canonical deduplication; an alias selection exports its entire canonical group.
Tooltips are read in GraphQL batches of 500, so the GitHub calls barely grow with the
selection (see "Subrequest budget"). When sending `expected`, key digests by resolved canonical hash,
including for alias-only selections. Run rollout batches sequentially and inspect
each result before continuing. Unselected legacy alias copies remain intentionally
stale until their group is selected; this is different from a reference stub whose
canonical target is missing.
The target Contents API PUT checks the file SHA and retries collisions up to
three times. Then a separate Git Data commit updates `live/pushed.json` with the
**exported snapshot's** core `publishableHash` values, never a later editor save's
hashes. These hash only language text strings, associations and optional custom
identity, excluding edit/upload metadata and snapshots. Save still uses full
`contentHash` values for concurrency comparisons.

Upload stamping follows the legacy editor. Each attempt reads `live/pushed.json` at the
data head and the live file fresh. A selected tooltip whose `publishableHash` differs
from its pushed marker (or has none) is _changed_: its canonical entry gets
`lastUpload` = one timestamp for the whole push and `uploadedBy` = the pushing user's
GitHub login. An _unchanged_ tooltip keeps `lastUpload`/`uploadedBy` from the current
live entry for that hash; with no live entry the exported
(migrated) values are left. Stored tooltip files are never stamped. A malformed marker
file counts as "all changed" for stamping and is reported by the marker step.

GitHub has no atomic transaction across two branches. If the live write succeeds
but the marker cannot be recorded, an explicit error includes
`details: { liveCommit, pushedRecorded: false }`. Retry push-live to reconcile.
A competing target-branch update detected before marking also returns that
partial-push error. Avoid simultaneous push-live operations; ordinary concurrent
saves are supported. Do not equate any failed push with “nothing was written.”
If a save changed after review, retrying the old `expected` digest returns 409
without another live write: review the saved version before retrying. A retry
exports again rather than only repairing markers, so a still-pending canonical
receives the retry's time/user stamp. Earlier batches and unrelated entries are
retained. During partial failure, pushed history still describes the last recorded
snapshot, not necessarily the latest live write.
`pushed.json` has no branch namespace: use a scratch data branch/repo when testing
publishing, and rerun migration/refresh markers when cutting over to production.

Compendium parsing runs in an Action in the separate public
`Database-Clarity/Compendium-data` repository, not in the CPU-limited Worker.
The web app reads its `main/compendium.json` directly. Refresh/status require
current editor/maintainer access in the authored database; trial users and
translators cannot dispatch. An active refresh is reused instead of queued again.
The hourly trigger starts it too, unless a run is active or ended in the last 50
minutes, or that hour already started the item list's run (one start per
invocation, for the CPU limit). GitHub's own schedule stays as a backup. When the
last finished run failed, `GET /compendium/refresh/status?includeHistory=1` adds
`failure` (`refused`, `reason`, `tabs?`, `failedAt`, `runUrl`); `refused` means the importer
uploaded the `compendium-refresh-rejected` artifact, so its safety check refused the sheet.
`tabs` then names the lost tabs, from the importer's annotation on its run, if GitHub lets
the App's token read it. `successfulCheckAt` is null when GitHub does not say whether the
last check was good.
`COMPENDIUM_OWNER` defaults to `GITHUB_OWNER`, `COMPENDIUM_REPO` to
`Compendium-data`, `COMPENDIUM_REF` to `main`, and `COMPENDIUM_WORKFLOW` to
`compendium.yml`. The same organization installation must cover both repositories,
with Actions read/write granted. Data writes still request Contents-only tokens;
refresh uses a separate token restricted to the Compendium repository and
Actions read/write (read-only for status). No bearer token reaches the client.
Content-identical runs do not advance `fetchedAt`; the UI also polls run
completion and can report an unchanged successful refresh.

## Development and verification

From the repository root, install with `npm ci`. Copy
[.dev.vars.example](./.dev.vars.example) to `.dev.vars` in this directory and fill
in a separately installed test App, a scratch repository and scratch branches.
Use real GitHub OAuth locally; there is **no authentication bypass**. Add the
local callback `http://localhost:8787/auth/callback` to the test App.

```powershell
npm run dev --workspace @clarity/worker
# Browser sign-in: http://localhost:8787/auth/login
# Web app: VITE_API_URL=http://localhost:8787 (web origin http://localhost:5173)

npm run typecheck
npm run lint
npm test
npx vitest run apps/worker/test
Set-Location apps\worker
npx wrangler deploy --dry-run
```

Tests generate a temporary in-memory RSA key and mock GitHub/Google fetches. They
cover the permission matrix, signed sessions and OAuth state, CORS, merge/409
atomicity, ref and file-SHA races, permission revocation during retries, actual
author/committer payloads, catalog projection/aliases, partial publishing,
history, and multiline CSV/cache expiry. They do not require secrets, an account,
or a network connection. A dry run bundles only; it does not deploy.
`push-batches.test.ts` and `push-recovery.test.ts` exercise the real Worker and
GitHub adapter against mocked services, including both rollout orders, 101-tooltip
selections, group closure, partial failures and reviewed recovery. These offline
fixtures do not establish arbitrary batch ordering safety, real publisher adoption,
or an atomic transaction between the two branches.

Modules are organized by endpoint; `github.ts` owns installation authentication
and Git operations, `permissions.ts` owns access checks. Core owns tooltip and
permission schemas, content hashing, merging and legacy export. Upstream failures
return an explicit non-success response; unexpected failures are logged without
request tokens or private keys.

Wrangler is pinned to 4.153.0. The v2 workspace and CI use Node 24 LTS (see root
`.nvmrc`). Root `build` builds the web app and dry-run bundles the Worker; it
never deploys the Worker.

## Subrequest budget (Workers FREE plan)

The free plan allows 50 external subrequests and 10 ms CPU per request. `GitHub` counts every
outgoing fetch (`spend`, limit 48) and refuses with 503 before the platform would fail one
halfway through a write; `push.ts` also stops a retry that would not leave the 8 requests needed
to record the push. Tooltip files are read with `GitHub.blobs/files` (one GraphQL call per 500
files; refs must be full SHAs and paths plain repository paths), also in `save` and the
history fallback. Push totals: 19 + ceil(n/500) first try (25 for all ~2 500 tooltips), +5 per
live-branch retry. `push-budget.test.ts` pins these numbers.

CPU is a separate matter and is NOT met on the free plan (10 ms). Measured on Node with the real
~2 MB `liveDescriptions.json`: rewriting that file (decode, parse, stringify, encode) costs about
17-24 ms per push whatever the selection, and a push of all ~2 600 tooltips costs 150-300 ms in
total (digests ~110 ms). Native base64 codecs are used where the runtime has them. Real options:
the Workers Paid plan ($5/month, 30 s CPU) or a multi-request / text-splice redesign of push.

## Issue report API notes

`GET /reports/public?hash=<owner>&lang=<code>` returns at most 20 newest
public anchors. The covering projection contains only note number, category,
status, age, variant, revision, and offsets; it contains no quotes, note text,
identities, or links. Public reads stay within the 40-row D1 budget. Role-only
`GET /reports/list` applies Age to the oldest matching report in each
owner/locale group, while its count includes all matching reports, newer ones too.

Whole-report screenshot removal uses the root-selected files-D1 gate. In one
files-database transaction, the API inserts the content-free `files_closed`
record and deletes the report's blobs. A `BEFORE INSERT` trigger rejects further
file inserts. An in-flight upload therefore either commits before this
transaction and is deleted by it, or fails after the gate closes. There is no
report-side lease that a terminated Worker could strand.

This gate is permanent for the report. **Undoing spam restores the status only:
it does not restore deleted screenshots or the original upload capability.**
The web half must show that consequence rather than promising full restoration.
A later upload receives 409 with `Screenshots were removed from this report;
uploads are closed`; a client should surface that error, not retry automatically.
Single-attachment deletion leaves the report's upload capability open within its
original ten-minute window.

Before a Time Travel restore, export core tombstones, withdrawn ids, files-D1
`files_closed` ids, and the marker revision. Reapply the union of image gates and
image deletes atomically before redacting/deleting restored report data, and
clear restored attachment totals for fenced ids, advancing `files_epoch` in
that same core UPDATE (`files_epoch=files_epoch+1`). Every counter reset advances
this internal generation so older upload/deletion bookkeeping cannot change
the reset totals, even after spam Undo. Preserve the exported gates;
the files database must not reopen a removed report's upload capability.

`POST /reports/:id/same` remains a P2 server dependency. Do not expose the
Same issue action until that route is implemented.
