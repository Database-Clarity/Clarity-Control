# E2 operator runbook (P1-E1; the publisher writes to production, `converter`)

Run from the Description-editor checkout. No command here enables the publisher transport.
The single release switch is `config/publisher.json` (`enabled: true` checked in since PUB-ENABLE,
2026-11-14). Since the production switch, LIVE_BRANCH and the installed publisher both name
`converter`: every publish reaches the partner apps. Before it, both named converter-v2-test (TEST).
Every later install needs `--target=production`; without it, the installer refuses.
Vite defines VITE_PUBLISHER_ENABLED from that file, overriding shell/.env values; the Worker
imports the same file. Rebuild both artifacts from the SAME commit when changing it.
OFF preserves legacy /push-live and rejects POST /publish and /publish/kick even with a key.
The fallback /push-live route requires native enhanced symbol support on its target before it
writes a LIVE document containing that symbol.
ON returns 410 for every /push-live request, before authentication/upstream I/O.
Status/key remain read-only. P1-F adds the remote publishing transport, gated OFF. Enablement
still requires its independent safety/integration reviews and every gate below. Installed
dry-run workflows continue to simulate publication; changing the shared switch alone cannot publish.
The built runtime bakes config/publisher.json in at build time (the enable build's publisher.mjs
carries `enabled: true`). Enabling remote writes therefore needed a new template build and PIN from a
commit whose config says `enabled: true`, reviewed and CI-gated on that exact tree, then a
re-install of .publisher with `publishWritesEnabled: true` (`install.mjs --apply-local`).
With an older (enabled: false) build, `publishWritesEnabled: true` in the installed
config throws "Remote publishing disabled by config", and a hand-edited publisher.mjs fails its PIN.

Signing-key rotation must wait until pending requests and landed receipts have been recorded.
Recovery verifies requester credits against the trusted public key and fingerprint; a mismatch
halts recording. Retain the original trusted verification key for operator recovery, and never
rewrite a published commit or infer author credits from an unsigned receipt field.

## Install dry-run pipeline (root operator in E2)

Before installing an `arrowSymbol` PIN, satisfy the [Arrow symbol rollout precondition](README.md#arrow-symbol-rollout-precondition).
For a `numberTokens` PIN, also satisfy the [Number tokens rollout precondition](README.md#number-tokens-rollout-precondition).
Install an `exoticTags`-capable publisher before saving Exotic text or starting the gated Yellow-to-Exotic data rewrite; older PINs refuse it.
While `config/inactive.json` is non-empty, never roll back to a PIN without `inactiveMoves`.
For `wholeSelectionV1`, install the publisher first, apply the settings D1 migration
`apps/worker/migrations/settings/0004_publish_acks.sql`, then deploy the Worker, then the web build.
Roll back web, then Worker; keep the publisher (it still drains ordinary parts). A pushed or
kicked request still needs a pipeline trigger: an unattended re-kick sweep is a separate,
owner-gated step.
For cleared removals (publisher version 1), install the publisher first, then deploy the Worker,
then the web build. Roll back web, then Worker. Keep the publisher: the installer refuses a lower
publisher version, and an
older one, like an older Worker and web, treats the translations of a cleared tooltip as an ordinary
change and would publish a row without English. Before any older stack publishes again, drain the
queue and candidates, then make sure no tooltip without English keeps translations: publish the
pending ones as removals and take the translations out, or type their English back. An older
publisher that meets a removal in the queue records it as stale and publishes nothing for it. While
an older PIN is installed the Worker refuses a clear by its own hash only: never send one by an alias.
For joined perks (publisher version 2, "Join" on Bungie drift), install the publisher first, then
deploy the Worker, then the web build. Roll back web, then Worker, then publisher, and only after
every joined perk is out of its group ("Remove from group", enhanced versions first), so that
`config/alias-groups.json` has no `joined` map; the version 1 limits are in
[README.md](README.md#publisher-version). Check the deploy in this order:

1. Publisher: `.publisher/PIN` says `publisherVersion` 2 or later with the merged source and SHA-256. The
   next unrelated publish changes only its own row.
2. Worker: `GET /alias-groups?join=A&to=B` answers 401 signed out, 403 for an editor, and for a
   maintainer a preview or 422, never "needs the updated publisher".
3. Web: the Review count and "Changed groups" are the same before and after. Reload old tabs.
4. First join: one commit with the config, the archive files, and the removed perk files. An
   unrelated publish leaves the perk's row byte-identical, and the entry's publish turns only the
   joined rows into pointers. Read the join's CPU time in the Worker logs.
5. Before a rollback: every grouped perk with its own live row has a main entry that was published.

For base/enhanced pairs and set bonuses on production (publisher version 4), first install the engine
built with `--production-publish-holds` on `converter`, then the production publisher, then deploy
the Worker with `LIVE_BRANCH` `converter`. Until all three agree, those rows are refused and nothing
is written. `bundle.json` then has `setBonusesReleased: true`, which lets Review select set bonuses.
Before the first production publish, go back by reverting the installation and the shared text switch
together, newest commit first: `editor-data` and `converter` in one atomic push. `--target=test` alone
is refused after the switch ("belongs to another LIVE branch"). After a production publish, only go
forward, and never lower the version.

For schedule preparation (version 1), install the verified runtime and serialized workflow first,
reconcile legacy in-flight operations, and never install a lower publisher version. Only then
deploy compatible Worker and web builds and enable asynchronous admission with owner approval.
Never downgrade the preparation reader or claim fence while requests or claims remain.
Before accepting globals schedules, scheduled saves, or Retry, install a verified runtime of
publisher version 1 or later. Root performs this installation in the authorized Globals go-live
sequence. Shared names absent from LIVE move affected batches to Needs attention. Publish
those definitions through Review to make them available for a fresh schedule. Claim and
atomic LIVE/RECORD both recheck the batch against the published definitions.
For the scheduled save-race fix, deploy the compatible Worker and web builds before
installing the publisher PIN. They read both preparation failures and refused claims in
Needs attention. Keep both readers in place while refused-claim records exist. Older
open tabs retain the batch in the list and need a reload to read the new detail.
The Action prepares intents, maintains authored Globals during bundle preparation, and drains
publication in the same run.
Blacksmith is the default runner; workflow_dispatch with ubuntu-latest is the manual fallback
when a job never starts. Both share editor-data-pipeline concurrency with cancellation disabled.
No installation, activation, or external data write is authorized by generating this template.

Template source PIN: `c9f7bd2832b81e089d004315ce75b04d40433709`.
Expected publisher.mjs SHA-256: `b48c422b32c5f90013d628387e60c0dd912e80bcd80f5e757fd905a02be6f2bd`.

### In-place shared text dry run

Before cut-over, drain old requests and candidates with the previously
installed runtime. Finish or unschedule any batches that can still publish.
Ordinary publication, bundle generation, and scheduled publication require an active
`config/globals-in-place.json` for the target branch. Use the migration dry run to verify
the proposed switch from pre-migration data.

Run `publisher.mjs --globals-migration-dry-run <local repository> <config.json>
<artifact directory> <migration-inputs.json>` with the proposed runtime
installed in a local source checkout. The fourth file carries the pinned
`catalog`, `inventoryItems`, and `sandboxPerks`. The command mirrors into a
local-only object store, checks manifest selection and 34 consumer files,
exercises restore, then generates a simulated commit bundle. The TEST migration
preserves every existing publish marker. Both modes preserve the upload stamps
of existing LIVE rows.

When a used shared definition has no usable translation, the affected
language publishes the English tooltip and keeps the existing fallback flag.

Ordinary Review roles apply to each shared definition. Obtain the owner's
authorization for the LIVE/DATA migration before activating the mode.
During the journal hold, admissions are paused. Restore the paired inputs and
the pre-switch bundle and runtime before the first switched publication. The
dry-run restore refuses intervening saves or publications. Later rollback
requires a forward repair that preserves those writes.

#### Exchange the TEST fence for production

Use the same dry-run command with a local public config targeting `converter` and
add `productionFence` to the migration input. Set its `data`, `live`, and `test`
properties to the full reviewed commits of `editor-data`, `converter`, and
`converter-v2-test`. Start with a mirror that includes `editor-data-bundle`.
Keep its `bundle.json` `sourceCommit` aligned with DATA. After quiescing the old
publisher, check both destinations for candidates and outstanding receipts.

The dry run recovers production's source from its legacy LIVE rows, binds
published Globals to the existing identities, and rebuilds the production
publish markers from the production aliases and sources. It keeps older
non-production snapshot files available in history and on DATA for archived
rows. A legacy fallback without its original authored source or an ambiguous
global identity requires a reviewed resolution before preparing a new proof.

Check `result.json` for `restored: true`, `error: null`, all 34 files, and
`dataHead` and `liveHead` matching `migration.record` and `migration.live`.
Inspect the paired commits, the production baseline, and the draft and Globals
rows surfaced by the simulated Review bundle. Review the first refresh separately
from activation. The simulated bundle is an artifact for inspection.

For decision 9, recheck all three remote heads, the bundle source, and the drain
under the agreed pause. Apply the reviewed fence pair with one forward-only atomic
push to DATA and production LIVE. Follow the production handoff order below.
Before a switched publication lands, a reviewed paired forward revert can restore
the previous TEST fence, source and marker blobs, and production LIVE bytes.
Rebuild the bundle under the compatible TEST runtime after restoring it.

### Install and verify the TEST runtime

Verify both against `.publisher/PIN` before installation; this v2 runtime includes the current
set-bonus, name-relink, category, alias-group, and optional export-partner schemas. Rebuild from
the pinned source in a clean checkout to reproduce the digest. A future source change requires
rebuilding and re-pinning.
The runtime also includes the current Link only guards and the set-bonus publication hold.
Its bundle pushes also write the Feedback item lists (report-items.json, report-items.worker.json).

1. Record current editor-data, editor-data-bundle and converter-v2-test SHAs. Verify Actions
   contents:write permission; forward-only/no-delete data/live rules; candidate ref permissions.
   Confirm no tooling force-pushes data/live. Drain or cancel ALL existing bundle.yml jobs;
   its old concurrency group can otherwise overwrite the new bundle. Pause incoming saves
   during this small installation window. Do not touch production converter/live or Pages.
2. Prepare a clean local editor-data checkout of Database-Clarity/Live-Clarity-Database.
   Copy config.example.json to an operator-owned public config file. Fill trusted HTTPS
   /publish/key URL, independently verified SPKI fingerprint, PIN.sourceSha, exact generator
   SHA and nonempty facts/aliases from that SHA, plus `aliasFacts` (that SHA, its items, and its
   categories.json as `categories`). No signing/session/App private key in config.
   A public key must be available before simulation; if unavailable, installation still bundles
   but fails simulation with a visible artifact. Do not claim a successful rehearsal in that case.
3. `node scripts/publisher/install.mjs <checkout> <public-config.json> --plan`
4. `node scripts/publisher/install.mjs <checkout> <public-config.json> --apply-local`
   This also writes `.publisher/installed.json` (version, configOid, and generatorSha).
   Commit it with the exact `.publisher/config.json` bytes from that same installer run;
   missing or stale metadata makes globals reads refuse until the installation is complete.
   Inspect the diff and lint both workflows. In one editor-data commit retire bundle.yml and
   scripts/build-report-items.mjs, and install `.github/workflows/pipeline.yml`,
   `.github/workflows/publisher-run.yml`, and the pinned
   `.publisher/` files with their public config and installed.json. Run the installer with
   `--verify` and the same config and target on that clean HEAD before the operator pushes.
5. Observe pipeline artifact result.json: dryRun:true, publishWritesEnabled:false, no errors.
   Check editor-data-bundle holds report-items.json and report-items.worker.json, both with the
   bundle's sourceCommit, in the bundle's own commit (a cold Worker /reports and the web Reports
   page load).
   Check real bundle sourceCommit is current data head and publishQueue contains only opId,
   requester numeric id/login, hash list and createdAt (invalid requests expose opId/invalid only).
   Confirm data/live/candidate refs have no simulated commits; requests remain pending by design.
   Request/kick/save starts catch-up; no unattended cron in P1. Resume saves.

Rollback installation by draining publisher and output jobs, then reverting the later
"Take item list" commits, newest first, and the one installation commit on editor-data via a
normal forward push. The revert restores the prior
workflow files, runtime, PIN, and public config together. Retain requests, receipts, logs, and dry-run
artifacts.
Rollback future switch release: first stop/drain any future write-capable publisher, confirm no
unrecorded candidate/receipt, restore enabled:false and rebuild/release BOTH Worker and web from
one commit before allowing legacy writes. Never overlap two writers. No rollback is executed here.

## Production handoff rehearsal and G5 installation order

Preparation does not authorize production installation or publishing. Keep native/set-bonus
holds closed until the independently reviewed S1-compatible release candidate is approved.

1. From a private pristine editor-data clone, retain its HEAD, installed config/PIN, and refs.
   Copy the public config, retain its generator/facts/aliases/key identities, and set publisherSha
   to this template's source PIN. For test, keep liveBranch=converter-v2-test. For production,
   explicitly set liveBranch=converter. Run `install.mjs <clone> <config> --plan --target=test`
   and `install.mjs <clone> <production-config> --plan --target=production`, saving both patches.
   Stdout is only the exact committed-HEAD patch; the status line goes to stderr. Baselines
   come from Git blobs, independent of working-tree line endings. Template attributes force LF.
   Neither plan contacts GitHub or changes the clone. Check both patches in a pristine LF checkout with
   `git -c core.autocrlf=false apply --check <patch>`; use --apply-local only in a disposable
   clone to compare the planned bytes. Never run --pipeline-dry-run as an offline rehearsal:
   that mode deliberately pushes the real editor-data-bundle branch.
2. Save the current converter build-outputs.yml blob identity. Review the exact prepared
   `template/build-outputs.patch` against that baseline; any drift requires a refreshed diff
   and review. The new publication input is optional, so existing legacy:boolean callers work.
   It checks out the publication's immutable converter, RECORD, and generator commits and
   verifies receipt/input/engine identities before either output build. Each receipt freezes
   the verifier SHA-256; the privileged job's inline loader checks that digest before execution.
   Ordinary non-publisher descendants need no publisher handoff. Test publication never calls it.
   Site configs are read from current editor-data under the data-site deployment slot; the
   immutable RECORD proof is checked out separately. Retry retains newer config saves.
   Test installs call the local publisher workflow without downstream outputs. The explicit
   production plan appends production-job.yml to publisher-run.yml after the G5 workflow input
   upgrade is installed. The calling pipeline job holds the publish slot through both outputs.
   The exact reusable patch intentionally converts the baseline workflow's CRLF bytes to LF;
   retain the original blob alongside the semantic review diff so this conversion is explicit.
3. G4/G5 operator gate, not execution here: pause intake, drain running pipeline jobs, and
   reconcile pending requests, candidate refs, receipts, RECORDs, and export pins. Verify
   effective no-rewind/no-delete protection on converter and live; the existing publisher
   ruleset does not cover those branches. Install the approved compatible .exports engine
   before any hold release. Retain backups and the installed publisher version.
4. Only after the owner's exact G5 approval, install the reviewed reusable-workflow diff on
   converter, together with the reviewed `main.yml` in ONE commit (main.yml passes a `retry` input
   that an older build-outputs.yml refuses; packages/export/INSTALL.md, "Automatic retries"), then
   the reviewed production plan on editor-data, while intake stays paused.
   The editor-data installer never installs build-outputs.yml on converter. Coordinate Worker
   LIVE_BRANCH=converter with installed .publisher config, verify target/PIN agreement, and
   admit only the reviewed production request. A test-signed request is never retargeted.
   BEFORE the real installation, obtain owner approval for a hosted dry validation on a
   non-production branch: a no-op workflow_dispatch exercising queue:max (without publishing
   or deployment), or GitHub's own workflow validation. All callers adopt the reviewed
   reusable workflow only after the old groups are drained. This step is not authorized here.
   actionlint 1.7.12 rejects concurrency.queue. Production plans instead parse YAML and enforce
   queue:max/cancel-in-progress:false for both groups, refusing unsupported syntax or policy.
5. Inspect result.json and the `publish` step's production_push/publication outputs. They bind
   the confirmed converter commit, receipt and request blobs, source/RECORD commits, input
   OID/SHA-256, engine PIN/SHA-256, generator SHA, and publisher source/runtime digest.
   Rejected or unresolved publication exposes no production handoff. A failed downstream
   legacy build can be retried from the durable receipt/RECORD until its export pin matches.
   For a failed site job, use Actions **Re-run failed jobs**, retaining the original handoff.
   Confirm all seven outputs, versions, export pin, and site against that immutable identity.

Both legacy-outputs and data-site use GitHub's FIFO waiting queue, capped at 100 pending jobs.
Human-push legacy callers pin the converter event SHA; publisher callers pin the receipt commit.
The existing forward-only live CAS and stale-input guard prevent an older input from replacing
newer output. An old legacy/site arrival logs a green no-op. No custom queue is used. The one
catch-up dispatch is the Worker's: if the newest publish is not built, it starts converter's
`main.yml` at the current head, at most hourly and three times per change, never while a run is
queued or active. For the old files it needs a legacy job since that publish that passed its Verify
step and then ended as `failure` or `timed_out`. A cancelled build waits for a person, unless an
earlier build of the same publish passed its check and failed; to stop that too, disable `main.yml`.
FIFO is waiting order, not source-commit order.

G8 queue audit, after each controlled publish batch and whenever cancellation is reported:
fetch every page of Actions runs for the complete reviewed time window (GitHub API
`actions/runs?created=...&per_page=100`, `gh api --paginate --slurp`), save the JSON, and run
`node .publisher/check-queue.mjs <runs.json>`. Incomplete capture or any cancelled run exits
nonzero with a G8 signal. Check the cancelled run's jobs. For any cancellation, reconcile the
original event SHA, publication artifact, and current output pin before retrying the exact input.

Stop/recover (G8): first run `gh workflow disable main.yml` for the data repo, and last
`gh workflow enable main.yml`: pausing intake does not stop the Worker's catch-up dispatch. The
pipeline's own builds do not use main.yml; a push to converter by hand builds nothing meanwhile.
Stop intake and drain/reconcile before restoring approved artifacts.
Keep receipts, request credits, and append-only export pins. Forward-revert data and workflow
changes; never reset, force-push, overwrite held refs, or lower the publisher version (one exception:
undoing the production installation before its first publish, see publisher version 4 above).

Going back to TEST is possible only before the first production publish:

1. Reconcile every production-signed request, so that none is waiting.
2. Put the Worker back: `wrangler rollback <old version>`, and revert the LIVE_BRANCH commit, or the
   next deploy points at production again.
3. On `editor-data`, revert the bot's commit "Index active translation sources", the production
   installation, and the shared text switch, newest first. On `converter`, revert the shared text
   switch. Push both branches in ONE `git push --atomic`.
4. If `main.yml` was disabled meanwhile, enable it and start it once. Otherwise `live` keeps naming the
   reverted commit; its files are the same.

Installing with `--target=test` alone does not go back: every run stays red ("belongs to another
LIVE branch"), because the shared text still belongs to production. After the first production
publish, only go forward: a revert cannot take back files that apps already have, so restore the
old texts with an owner-approved publish.

When rolling back workflow support, go back to TEST FIRST, as above (the test plan has no new
callee inputs), reconcile/drain its output jobs, and only then revert the converter workflows:
`build-outputs.yml` and `main.yml` in ONE commit. With only build-outputs.yml reverted, every push
to converter fails to start, because main.yml still passes `retry`.

## CPU preview gate (synthetic, no repository I/O)

Pinned project Wrangler 4.153.0; use local `node node_modules/wrangler/bin/wrangler.js`.
Check `whoami` and account scope first. The ONLY remote mutation allowed here is `versions upload`
to the dedicated `clarity-publisher-cpu-preview` Worker. Never use deploy, versions deploy, secret
put or production config. If the account requires initial deployment to provision this dedicated
Worker or enable version previews, stop and let the root operator resolve that gate separately.

The harness bundles the real Worker entry/auth/GitHub/publish implementations. esbuild injects an
allowlisted synthetic fetch binding into all modules, with no network fallback. Keys are freshly
generated throwaway fixtures in ignored cpu/dist; there are no real tokens, bindings or routes.
GitHub GraphQL/REST serialization/parsing, HMAC verification, RS256 JWT, Ed25519 signing and base64
run normally. Mock writes return synthetic responses only. It measures CPU, not network latency.
Installation token currently lives per GitHub instance/request: both temperatures include App JWT.

For EACH mode publish/pending/terminal/kick and size 1/100/2511:

```
node scripts/publisher/cpu/prepare.mjs publish 2511
node node_modules/wrangler/bin/wrangler.js versions upload --config scripts/publisher/cpu/dist/wrangler.json --preview-alias cpu-p1e1 --message cpu-p1e1
node node_modules/wrangler/bin/wrangler.js tail clarity-publisher-cpu-preview --config scripts/publisher/cpu/dist/wrangler.json --version-id <uploaded-uuid> --format json
node scripts/publisher/cpu/sample.mjs <immutable-version-preview-url> cold <uploaded-uuid>
node scripts/publisher/cpu/sample.mjs <immutable-version-preview-url> warm <uploaded-uuid>
```

Run tail in a second terminal and retain its output. Repeat upload+cold+warm 20 times per case,
keeping only one complete 20-request warm set for each case. Cold means the FIRST invocation on
a fresh version/isolate; warm excludes its priming request. Do not request the version URL before
the cold sample. Pending status avoids request body downloads; terminal status includes an envelope
and maximum per-hash outcomes. Phase 3 cron 0/3 claims is held and MUST be measured before P3.

Workers tail may omit cpuTime. Use Workers Logs for this dedicated preview version with full
observability sampling, export request CPU time in milliseconds, and join to console cpuSample,
isolate and invocation fields. Never substitute wallTime/duration. Normalize one JSONL record per
request to `{sampleId,cpuTime,isolate,invocation}`; retain the original Logs export and samples.jsonl
as evidence. Missing CPU telemetry, dropped samples or cold/warm isolate mismatches block the gate.
`node scripts/publisher/cpu/analyze.mjs <normalized-log.jsonl>` requires exactly 20 samples per
case/temperature and p99 <7 ms, with distinct cold isolates and one isolate per retained warm set.
On failure lower the hash cap/client split or compact validation/body; repeat all affected cases.
No CPU pass is claimed by E1; root runs the remote gate in E2. Local preview dry-run build only:
`node node_modules/wrangler/bin/wrangler.js versions upload --config scripts/publisher/cpu/dist/wrangler.json --dry-run`.

### Active-deployment gate collector (supersedes the manual loop above for E2-A)

`CLOUDFLARE_ACCOUNT_ID=<id> node scripts/publisher/cpu/gate.mjs <evidence-dir> [mode:size,...]`
Per attempt: own directory with fresh bundle/keys/token (`CPU_OUT`), one `deploy` of the
synthetic config to `clarity-publisher-cpu-preview` only, one tail with its own debug directory
confirmed ready before the first request, 400 ms pacing. Every response carries the bundle's
`X-CPU-Build` stamp: responses from the previous deployment while the new one propagates are
recorded as `stale` and never counted (run 6's HTTP 401 was such a stale isolate with the old
session secret). Workers Logs (`cf o11y telemetry query`, needs the cf CLI's observability scope;
Wrangler's OAuth token lacks it) is authoritative and polled until every sent sampleId has cpuTime,
outcome, isolate and invocation; tail is a cross-check only (it drops events). Cold must be
invocation 1, 20 warm on invocation > 1; incomplete cases retry once. Delete the Worker afterwards.

## First actual output parity (after a future write-capable release)

`npm run build:publisher`
`node scripts/publisher/dist/parity.mjs <scratch-data-repo> <exact-live-commit> <receipt-path> <public-config.json> <converter-adapters.mjs> <output-directory>`

Fetch source/parent objects read-only into a scratch clone first. The script reads the receipt's
frozen tooltip blobs/time/requester (use `.publisher/config.json` from the receipt's
`sourceCommit`, because the installed item list may have moved on since), verifies digests and
generator pin, runs exportLegacy + stampUploads + merge, and requires byte-identical liveDescriptions. Following parity-1103.md,
provide TWO pinned converter adapters (deployed and held); adapter exports `adapters` array of
`{sha,convert(input)->{filename:serializedString}}` and `production` map of seven original consumer
files. Controls on the unmodified parent input must reproduce all seven files byte-for-byte.
Adapters must be prepared in scratch, without running production conversion/deployment workflows.
Compare saved outputs and classify every change using parity-1103's text/alias/frame fold,
secondary/stats, catalog facts and upload-stamp classes (B1/B2/B3/R1 remain owner gates).
parity.json reports controls and byte parity; it does NOT automatically approve consumer diffs.
Review missing/new entries, translations, globals, ordering, and compendium/archive leakage.
No unexplained difference is acceptable; retain all inputs, pins and output files in the E2 report.

## Scheduled batches (P4; after phase-B step 4, with the enable build)

The P4 runtime changes publisher.mjs, so its template is re-pinned at the P4 merge (after
phase-B step 4) with a PIN that declares scheduled batches (today: publisher version 1)
(the source and digest at the top of this runbook). It reaches editor-data only with the enable
build (step 8) or a later re-install (owner gate G3). Before
re-installing: no batch may be `publishing`, and no claimed due.json entry may exist. While the
installed PIN is older than version 1, the Worker refuses to schedule, so no batch request can be
waiting for a runtime that cannot drain it. First real batch (G4, converter-v2-test): after its
RECORD, run parity.mjs on its receipt. Its tooltip blobs are the composed live snapshots, which
RECORD commits to editor-data under live/tooltips. Then check batch.json `result` (landedAt and
its source, recordedAt, and exportNow), that schedule/due.json is empty, and that there are no
unexpected schedule/activation-conflicts files. Rollback: as for the publisher, but first
unschedule every scheduled batch and let every `publishing` one finish. An older runtime REJECTS
any pending batch request (it fails the push schema) without returning the batch to draft,
which would leave batch.json naming a finished opId. A claimed batch with no receipt resumes only
on a runtime of version 1 or later.
