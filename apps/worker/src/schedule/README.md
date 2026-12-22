# Scheduled batches: Worker (phase P2)

The asynchronous preparation contract is implemented but inactive: `switches.preparation()`
returns false. Enabling it also requires an installed PIN of publisher version 1, which carries
the Action preparer and publisher fence. The synchronous
save and schedule routes remain live. See `admission.ts` for signed, source-bound requests,
request-ID replay/status, retry, cancellation, and one outstanding mutation per batch.

Async admission reads no member bodies, catalogs, published snapshots, or advisory index. It
stores exact request bytes and the signed intent in one CAS, returns 202 only after that CAS,
and leaves accepted members and `contentRevision` unchanged. The Action refreshes the index
when it drains requests. A queued response never includes `savedAt`.

Spec: `.agents/reports/scheduled-changes/spec.md` ("Worker API", "Permissions", "Publication
path" 1-2, "Free-plan budget"). Contracts come from `@clarity/core/schedule` (P1); this folder
is admission only: the publisher re-checks everything at the claim (I1).

## Switches (I6)

- `config/scheduled.json` OFF (the default): every `/batches` route answers 503 before
  authentication, and the per-minute cron makes no I/O. `config/publisher.json` OFF also keeps
  the cron silent and refuses schedule and kick (503).
- ON, scheduling needs `.publisher/PIN` of publisher version 1 (422 without it) and
  the enable-time `PUBLISH_SIGNING_KEY` (503 without it).

## Caps (CPU gate, root 2026-11-13 option A)

- The Action validates all members when a batch is scheduled. The Worker admits one request
  for the whole batch, and the publisher publishes it as one operation.
- Prepared draft saves can land in several requests. The batch carries a draft-only fence
  until the final part is applied. Scheduled edits upload beside the batch, and the Action
  applies the complete signed set at once if the accepted schedule has yet to come due.
- `saveChangeCap` = 15 changes per batch save request; the web chunks larger saves (P3a).
- `scheduledSaveChangeCap` = 10 changes per save into a scheduled batch (422 above it): those
  saves also compose every member against pushed.json and the live snapshots, and the gate
  failed at 15 (job 013003-28804) and passed at 10. The check stays; only the cap moved.
- Gate: `node scripts/publisher/cpu/schedule.mjs` (local, real largest tooltips, worst stored
  files). Each case's p99 must be at most the existing /publish-100 p99 in the same run; the
  remote run on a throwaway Worker is OPEN for P5.

## Routes (`routes.ts`)

| Route                                     | Roles                                              | Notes                                                     |
| ----------------------------------------- | -------------------------------------------------- | --------------------------------------------------------- |
| `GET /batches`                            | maintainer, editor, translator                     | `{head, index}`; members are read from raw at `head`      |
| `POST /batches {name}`                    | maintainer, editor                                 | ≤50 open batches (by the index: a storage bound)          |
| `POST /batches/:id/save`                  | maintainer, editor; translator on existing members | /save semantics against the stored proposals; ≤15 changes |
| `POST /batches/:id/rebase`                | maintainer, editor                                 | draft only; base = current at the head                    |
| `POST /batches/:id/remove`                | maintainer, editor                                 | draft only                                                |
| `POST /batches/:id/schedule`              | maintainer, editor                                 | draft or scheduled (reschedule)                           |
| `POST /batches/:id/unschedule`, `/cancel` | maintainer, editor                                 | unclaimed only                                            |
| `POST /batches/:id/resolve`               | maintainer, editor                                 | published batches with a conflict file                    |
| `POST /batches/:id/kick`                  | maintainer, editor                                 | overdue (> notBefore + 5 min), scheduled or publishing    |

Trials get no batch access at all (Q3). Every write reads ONE head (`readState`: permissions,
PIN, due, index, batch, and names-only listings in one GraphQL read), checks the client's
`revision`, refuses any claimed batch with 409 "Publishing started" (I2), and commits by CAS on
editor-data with 3 RefRace attempts.

- Q2 (one open batch per tooltip): an added hash is refused when another batch directory at the
  CAS head lists it under `tooltips/` and that batch's `batch.json` is open. `index.json` is
  never the guard.
- Q2 cost bound: the listing names every batch directory ever made (terminal ones are kept as
  history), so it grows by up to 15 member names per batch. The CPU gate covers 149 directories
  and 10 full-history holders; at roughly 1,000 batches (about 15,000 names) re-measure, or prune
  terminal directories (a data-model change for root).
- Every change and every scheduled member must be canonical (an aliased hash is refused with
  /save's message); a scheduled batch's translation save is refused when composition would report
  a stale member or `unpublished` fields.
- Permissions: `checkEdit(access, storedProposed, next)` before and after the merge (archive
  rules included); adds check against current; removing checks the proposal → base revert.
  Translators edit only their languages of existing members and never add, remove, or rebase.
- A scheduled batch takes translation-only saves (contentRevision unchanged, I5); anything
  else is 409 "Unschedule to edit".
- Schedule composes every member (C1-C4) and refuses: `stale` (C3), `unpublished` fields (root
  ruling after P1), a non-translation merge3 conflict or `$exists` against current (R14), a hash
  with an activation conflict file, and every manual-publish check on the composed tooltips
  (textless, base/enhanced imports and associations, element tags the PIN lowers, held set
  bonuses). Generator facts are checked by the publisher at the claim (P4).
- Reschedule, unschedule, and cancel remove the request and write its terminal log with
  `result.status: 'cancelled'` in the same commit; `/publish/status` reports `cancelled`.
- Resolve maps an existence choice that no longer applies to 409 with per-field `missing`.

## Event overflow (root ruling 2026-11-13, shared with the publisher)

`batch.json` keeps the newest 20 events. Legacy histories of up to 200 remain readable and are
compacted on their next write. A write that overflows moves the oldest events, in the
SAME commit as that batch.json write, to `schedule/batches/<id>/events/<seq>.json` with body
`{events: [...]}` oldest first, where `seq` is the zero-padded 8-digit count of events archived
before this file (the first file is `00000000.json`). Helpers: `eventArchivePath` and
`appendEvent` in `store.ts`; the count is the latest file's seq plus its event count.

## Cron (`lifecycle.ts` `scheduleTick`)

`scheduled()` dispatches by `event.cron`: `* * * * *` runs the tick, every other trigger keeps
the hourly report purge. The tick reads `schedule/due.json` (one GraphQL read) and writes at
most one kick, `publish/kicks/due-<latest due notBefore, YYYYMMDDHHMM>-<floor(epoch minute /
10)>.json`, created without a sha (a duplicate gets 422 and is ignored). Claimed entries count,
so a claimed batch whose run died is re-kicked every 10 minutes (R11). The trigger itself is
gate G1 (phase P5); wrangler.jsonc is unchanged.

The same read lists `publish/requests`, `current-saves`, and `publish/kicks` for `autoRetry.ts`: a
publish request (not a batch request in due.json) or a queued large save that has waited 5 minutes
gets up to 3 bot-committed kicks, `publish/kicks/<id>-<1..3>.json`, at least 10 minutes apart and
only while no `pipeline.yml` run is in progress or just queued. After the third, a publish stays
queued, takes no more of the 10 places a tick has, and `/publish/status` adds `stalled: true` ten
minutes later; a save's record becomes `failed`. Each write is one ref CAS from the head it read, so
overlapping ticks or a publisher run cannot both win. With the scheduled switch OFF the tick still
does this; with the publisher switch OFF it does nothing.

## /publish admission (`publish.ts`)

While the switch is ON, a names-only listing of `schedule/activation-conflicts` joins the
existing snapshot read (0 extra subrequests) and a hash with a conflict file is refused (R3).
