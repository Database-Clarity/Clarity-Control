# Publisher

## Cutover handoff plans (G4/G5 preparation only)

Run the installer from the editor checkout with its development dependencies installed.
`node scripts/publisher/install.mjs <checkout> <config.json> --plan --target=test`
prints the exact committed-tree installation patch on stdout (status goes to stderr).
Its baseline is Git HEAD, so LF and CRLF working checkouts produce the same patch.
Test is the default, and its config must name
`converter-v2-test`. Production requires `--target=production` and a config naming `converter`.
Unknown plans, disagreeing config, implicit rollback from production to the default test plan,
and installing a lower publisher version is refused. `--apply-local` writes the same planned bytes, without
committing or pushing. Review/apply the patch against an LF checkout of that HEAD; use
--apply-local to prepare files in a Windows checkout. Template attributes require LF bytes.
Commit `pipeline.yml`, `publisher-run.yml`, and the pinned `.publisher` files together.
After the commit, run the same installer with `--verify` and the same target and config
to check the exact installed blobs at HEAD. The installer refuses a partial workflow pair.

## Publisher version

The PIN declares one integer, `publisherVersion` (packages/core/src/publisherVersion.ts, which
says when to raise it). The Worker hands the installed publisher a request only when that version
is at least the one the request needs, and the installer refuses a lower version unless the
owner-approved `--allow-capability-drop` is given. Publisher version 1 is everything listed below,
up to editable showcase and reference upload stamps. A PIN from before the version lists feature
names only (`capabilities`); it reads as version 1 when it lists all 34 of today's names, so the
live install a7b4f31bb (runtime 2cf26961) is version 1. A version 1 PIN still lists those names:
the publisher runtime reads them for its own checks, and so do Workers and installers from before
the version. Deploy the Worker and install the publisher in either order, and roll either back one
step: every combination reads the installed PIN as version 1 (or all 34 names).

Publisher version 2 adds the optional `joined` map in `config/alias-groups.json` (perks a
maintainer put into a group by hand) and keeps a grouped perk's published row until its main entry
publishes. Older publishers and older Workers refuse a config that has the map, so install the
publisher first, then the Worker, then the site. The Worker refuses a join until the installed PIN
is version 2. After the first join, neither the publisher nor the Worker may go back to version 1
code while the map is in the file: take every joined perk out of its group first, which also
removes the map. A version 1 publisher also stops every publish ("Publish canonical ... before
grouping") while a grouped perk has its own live row and its main entry was never published:
publish or ungroup those first. If that main entry is already published, a version 1 publisher
turns the waiting perk's row into a pointer with any publish.

Publisher version 3 publishes the associated tooltips of the Feature showcase (`showcase.associated`
in `liveDescriptions.json`). A version 2 publisher and an older Worker refuse a showcase that has
them, and their message wrongly asks for a clean copy, so install the publisher first, then the
Worker, then the site. The Worker refuses to save them until the installed PIN is version 3. An
older engine ignores the list, so the engine on `converter` can follow at any time.

A publisher rolled back below version 3 keeps the published showcase, but rejects every request
that names a showcase with associated tooltips as a whole: the other tooltips in an explicit
selection, a scheduled batch, or a staged save do not go live or save either. Nothing is lost.
Before such a rollback, let the queue finish, and unschedule each batch that holds the showcase.
Afterwards, ignore the message's advice to discard the draft: that would drop the associated tooltips.

Publisher version 5 lands a large save that the page packed: the gzip of the same JSON, in parts of
64 KB, the last of which comes with the signature. The signed digest covers the packed bytes. Plain
uploads land as before. One change may be up to 2 MiB of JSON, and a packed save may unpack to 48
MiB. The Worker refuses a packed upload unless the installed PIN is version 5 or later, before it
stores anything. The page then sends plain parts, and it does the same with an older Worker, until
it is loaded again. Install the publisher first, then the Worker, then the site, and roll back in
the reverse order. Each part also works alone with older ones, but then the page can say "safe to
close" for a moment before it learns that it has to send plain parts. A save whose page closes in
that moment does not land. Its drafts are kept, and the next visit reports it. Before the publisher
goes back below version 5, let the queue finish: an older one records a waiting packed save as
failed, and its drafts are kept too.

Publisher version 6 may publish base/enhanced pairs and armor set bonuses to production
(`converter`). It does so only when the converter engine installed there was built with
`--production-publish-holds` (`productionPublishHolds` in `.exports/capabilities.json`). TEST is
unchanged: version 1 publishes base/enhanced pairs there, and set bonuses stay held. The Worker
refuses both kinds for production until the installed PIN is version 6.

The serialized pipeline exposes `production_push` and `publication` from its `publish` step.
One receipt/RECORD identity path handles publication and recovery. `result.json` retains the
latest confirmed pair, its receipt and request blob OIDs,
source/record/converter commits, input OID and SHA-256, engine PIN and SHA-256, generator SHA,
publisher source SHA, runtime digest, and receipt-bound verifier digest. Jobs check that
digest before executing the verifier with write/deploy privileges. The test branch has no installed consumer engine;
its absent engine identity is explicitly null, and it never starts legacy or site jobs.
Production refuses a missing engine. The final catch-up must succeed before job outputs appear.
The pipeline calls the local `publisher-run.yml` under the existing publish concurrency group.
Only the production plan adds `template/production-job.yml` to that file and passes the existing
output secrets through. Production outputs finish before the next publisher starts, so two
runs cannot hand off the same publication before its export pin advances.

The downstream caller passes this immutable publication to `build-outputs.yml@converter`.
The prepared replacement is `template/.github/workflows/build-outputs.yml`, and its exact
production-baseline diff is `template/build-outputs.patch`. Neither is installed by the
editor-data installer: G5 separately installs the reusable workflow on converter and verifies
its baseline before enabling the production plan. Existing callers that supply only `legacy`
retain legacy:boolean compatibility. Human-push legacy jobs pin the converter event SHA;
publisher jobs pin the confirmed receipt commit. Both output groups use queue:max with
cancellation disabled. Each build uses its exact input; the existing forward-only live CAS
and stale-deploy guard make older arrivals green no-ops. An older site's receipt also becomes
a green no-op when a verified newer deployment exists. No latest-head substitution occurs.
`verify-publication.mjs` installs with .publisher.
The site reads current `exports/` after acquiring its shared deployment slot; the pinned
RECORD proof uses a separate checkout. Publication and failed-job retries therefore preserve
newer config-only deployments while retaining immutable data, engine, and generator inputs.

Retry reconciles receipts, RECORDs, and export pins. A crash after RECORD but before job output,
or a failed legacy build, re-emits the same handoff until the output pin confirms its input,
engine, and generator. An already-built input, including a receipt-only no-op, skips the call.
An ordinary human/engine descendant needs no publication handoff and is also a green no-op.
After a site failure, use Actions **Re-run failed jobs** to retain the original successful
pipeline outputs and immutable handoff; do not substitute a latest-head build.
Queue capacity is 100 pending runs per group. G8's complete-window check-queue.mjs audit
flags cancelled runs, including overflow. For cancellations, reconcile and retry the exact
pinned input.

Production plans parse YAML and enforce the supported queue policy before producing a diff.
actionlint 1.7.12 rejects the new queue key; it cannot certify this workflow. The G5 runbook
requires owner-gated hosted dry validation before installation. The exact reusable patch
explicitly converts the baseline's CRLF to LF; its full-file line-ending delta is intentional.

G4/G5 remain owner gates: no installation, workflow activation, Worker target switch, native
or set-bonus hold release, production refresh, deploy, held-ref change, or main merge is granted
by preparing these files. Never install a lower publisher version: data already written with
number tokens, inactive moves, and arrows needs version 1. Confirm effective converter/live protections before G5; the
observed publisher ruleset covers editor-data and converter-v2-test only.

`npm run build:publisher` builds the plain Node 24 CLI and integrity PIN in `dist/`.
`node scripts/publisher/dist/publisher.mjs --dry-run <local repository> <config.json> <artifact directory>`
copies the input into a disposable bare simulator, runs the serialized pipeline, and emits a Git bundle
of would-be commits plus result.json. It never changes the source or contacts a remote.

Config supplies repo, dataBranch, liveBranch, publicKey (PEM from the independently trusted Worker key
endpoint), keyFingerprint (SHA-256 of SPKI DER, pinned independently), publisherSha, generatorSha,
facts, aliases, and runUrl. Facts and aliases must come from the pinned generator commit.
The standalone dry-run does not fetch keys or provide a write enable switch.
Publisher version 1 drains oversized Current saves in the existing pipeline.
An authenticated Worker uploads bounded parts and signs the final manifest against their immutable
source. The Action validates access and applies the complete save through one editor-data ref
update. Install the matching pipeline workflow so only the final manifest kicks the Action.
Publisher version 1 verifies Worker-signed save and schedule intents,
their exact submitted bytes, and immutable member-tree identities. Preparation runs before
the globals drain, bundle, and publisher in the same serialized pipeline. One CAS commits
all accepted members, request results, ready fences, due entries, events, and the derived
index. Unprepared batches cannot be claimed. A rejected translator save restores only the
exact accepted schedule authorized by its signed owner policy; other failures need attention
and remove the due entry. Infrastructure Retry uses the existing authenticated pipeline kick.
Version 1 permits asynchronous schedules with Globals metadata, and adds per-entry exports and the
ordered hash-1 projection.

Version 1 lets the installed runtime drain signed translator requests on an active
Globals destination. The Worker and Review negotiate `translation-publish-v1` before admitting
requests. Each part lands atomically against the verified LIVE parent. The publisher reconstructs
the language patches, rechecks the current requester and English revision at the commit fence,
and records only the selected source cells, their LIVE projections, and publication bookkeeping.
An earlier publish can leave a request unchanged or require a fresh review.
If saves keep moving the source, the publisher refuses the original signed part and continues
the queue. A scoped part has up to two proposals and 90 seconds total for rendering and proof.

The bundle carries an optional `translationPublish` member with pending rows and their effect
digests. A separate check builds it after the queue and may leave it absent when the source
moves or the check times out. DATA records publish `live/translation-roots.json` with verified active-root blob IDs
for Worker admission. The index is seeded during bundle preparation and advances with RECORD.
For a scoped receipt, pass its exact DATA RECORD commit after `outputDir` to `parity.mjs`. The
adapter configuration includes the public verification key whose fingerprint is pinned at the
frozen DATA source.
Scheduled batches use the shared definitions already published to LIVE. Preparation, claim,
and atomic landing recheck the candidate with the current resolver. A batch that reads a shared
definition absent from LIVE needs attention until the definition is published and the batch is
scheduled again. The Worker checks the installed publisher version at admission.
Ordinary publication requires an active `config/globals-in-place.json` for the selected
destination. Bundle preparation maintains projections under
`globals/layout.json`, and refreshes name and removal proofs. Review approvals select shared
definitions by stable ID and digest. Their refills, `globals/live/<destination>.json`, and RECORD
land in one atomic Git transaction. The installed publisher version remains a floor for readers of
the catalogue and proof formats.
The transport enforces forward-only LIVE and DATA refs and serialized execution. Candidate
ref swaps and deletions require exact old OIDs. Read historical receipts through the verifier.
Drain legacy candidates and complete their RECORDs with the pre-switch publisher before migration.
The local simulator deliberately fails closed on non-100644 modes; a real transport must preserve
all existing tree modes before it can be enabled. Queue ordering and receipt lookup use first-parent
Git addition history rather than enumerating historical trees.

Receipts include frozen export inputs so rebasing never revalidates content or changes the timestamp.
Terminal logs contain recordCommit:null because embedding a commit's own hash is circular; consumers
resolve the recording commit from first-parent history of the log path. Rejected/stale operations have
no liveCommit. Bundle updates use CAS and source ancestry, including on failed/empty drains.

Maintainer moves in `config/inactive.json` require publisher version 1.
Saving a move changes editor classification immediately; outputs change only when its canonical
review row publishes. A publish applies that row's decision and its alias decisions, while other
staged moves remain unpublished. Move-out markers (`inactive: false`) retain re-add intent.
The receipt's source commit freezes these decisions for retries, rebases, and parity checks.
Canonical removal also removes its live alias stubs. Every retained live importer and association
must remain valid: removal is rejected before a candidate or live write when a consumer still
reads removed text. Edit/publish that importer first, or select its edit/removal together with the
target. Selections containing a removal stay in one dependency group within the existing Worker
caps, so a previously saved importer edit and its target removal cannot split across chunks.

Clearing the English text of a published tooltip (publisher version 1) publishes the
same way: the saved text is the decision, nothing is added to `config/inactive.json`, and the
published marker is the same removal marker. Only a row whose last published version
(`live/tooltips`) has English counts, so an entry published empty stays as it is. It takes its own
row and the live stubs that point at it, including a newly grouped name member, which any publish
turns into a stub. Its saved
translations stay saved and unpublished. The bundle names the tooltips whose saved text gained or
lost its English since their publish (`englishChanged`, absent while there are none). Batches never
carry a clear, and a removed tooltip publishes again once it has English.

A perk Bungie removed (gone from the pinned item list, `aliasFacts.items`) keeps its published row
in every file until a maintainer confirms the removal in Archive and publishes it. Confirming saves
the Archive note on the tooltip, and that note is the decision: like a clear, nothing is added to
`config/inactive.json`, and the published marker is the same removal marker. The review digest is
the saved text with its note. The publish takes out the row and every pointer to it, also the
sandbox pointers of a removed group member once no perk in the item list claims them. The saved
text and its history stay, so a perk that returns is restored in Archive and published as usual.
A removal is held while a perk still in the game shows its text, or a published tooltip imports or
associates it or one of its pointers. Only that removal, and what really reads it, waits. A group
member has to be taken out of its group first. Each half of a base and enhanced pair is a perk of its
own: the generator never names a half it lacks, so a lost base or enhanced version is listed and can
leave alone. A base often waits, because its enhanced version imports its text. An entry whose text a
copy in the list still shows counts as present. The bundle names the published perks the list no
longer has (`removedPerks`, absent while there are none). Review lists a removal only when its own
item list, by the rule Archive uses, and `removedPerks` both miss the perk.

The same item list decides here and in Archive. While more than 5% of the saved perks are missing
from it, Archive is paused, the bundle names nothing, and no removal can be published. There is no
way past that on the site, on purpose. If an item list is that wrong, put the previous files back
with a new commit on the generator's v2: the Worker and the publisher both follow it. If the wrong
list added so many perks or pointers that the previous one lacks more than 5% or 20% of them, the
publisher does not go back by itself: put the previous files back on v2 first, and then accept that
list as described below. If Bungie really removed that many at once, ask the owner first.

The item list follows the generator by itself. The first step of the publish job
(`publisher.mjs --item-list .`, itemList.ts) compares the installed `generatorSha` with the head of
the generator's v2. A newer list goes into `.publisher/config.json` and `installed.json` in one bot
commit on editor-data, with a plain push, before the publisher starts. The installed list stays when
the newest commit does not follow the installed one, when the installed commit does not give back
exactly what is installed, when more than 5% of the perks or 20% of the pointers are gone, when more
than 5% of the perks have another name, when a file is broken or does not fit the alias groups, or
while a publish or batch is unfinished: a candidate or a receipt without its RECORD, a claimed batch,
a half-finished comparison, or a publish that was confirmed with the installed list. The run then
goes on as before, stays green, and its summary says why. The next run tries again. A dry-run install never changes its list. `.exports/config.json` on the live
branch stays as installed: the output jobs read the list from the newest publish receipt.

Only a person can take a list whose counts are above those three limits. First read the counts in the
summary of the run, and look at the list on v2: a wrong list is corrected there, not accepted. If
Bungie really removed or renamed that many perks, ask the owner first. Then, while no publish job
runs or waits (it would refuse its publishes, as after an install), and with push access to editor-data:

    git clone -c core.autocrlf=false --branch editor-data https://github.com/Database-Clarity/Live-Clarity-Database.git
    cd Live-Clarity-Database
    node .publisher/publisher.mjs --item-list . --accept-changes

Every other condition stays. A last line that starts with `item list` means that the list was taken;
otherwise it says why not. The workflow never passes this argument. When the reason names grouped
perks, stop and ask the developer: every publish would stop on such a list, and the site refuses to
take perks out of their groups while more than 5% of the grouped perks are missing. So
`config/alias-groups.json` has to be corrected by hand first, which nobody has tried yet.

Format v2 drops a row whose category is unknown, and only the item list has the category.
`build-site` (packages/export) therefore takes the last known item of such a row from the history of
`templates/v2/items.json` in the generator checkout, which must be a full clone (`fetch-depth: 0`).
When that item cannot be read (a shallow clone, no version with the perk, or another file layout),
the build fails and says so, and the files online stay as they are. Rows without English text need
no item.

Install order: the `.exports` build and this publisher, both before the pinned item list moves on,
then the web. The Worker needs no change. Once the pinned list misses a published perk, do not roll
back either of the first two: the older publisher drops pointers of the missing perk, and the older
build drops its row from the configured files. An older publisher cannot publish a removal that
still waits in the queue either. Rolling back the web is safe.

A whole-selection request (`selection: 'whole'`, publisher version 1) carries a
person's whole confirmed selection in one signed request. The Worker admits it without reading rows
(access, shared-text fence and contract, the publisher version, opId window, schema, the 300 KiB cap,
and at most 1,000 rows; a larger selection goes in ordinary parts) and writes the request and the account's publish index entry (`publish/accounts/<id>.json`)
in one commit. The publisher runs every row check the ordinary route runs in the Worker, one row at
a time with the Worker's own functions (`selection.ts`): a row that changed after review, has an
activation conflict, or fails a check (the Worker's row checks, then the Action's own row guards:
generator set bonuses, missing generator facts, shared-text references) is held with its reason,
and so is every selected row that depends on a held row by Review's own rules
(`publishDependencies`: the resolver's reads, associations, and a removal's live readers). The rest publishes as one publication; the receipt lists the held rows, and RECORD derives
them again at the frozen source. Nothing left to publish closes the request as `stale` (a changed
row) or `rejected`. A failure that cannot be tied to one row (export, converter, run) refuses the
whole selection as before. RECORD updates the account index entry in the same commit. Translator
publishes keep their 12-row parts.

Request creation is head-bound CAS. A caller must consult `classifyPublishIntent` at each fresh head;
creation timestamps are checked only for a new operation. No coalescing is implemented; scheduled
batches (`kind: 'batch'`) are described in "Scheduled batches (P4)" below.

## Worker request API (P1-B, writes disabled until enable-time secret)

`POST /publish` accepts only `{opId, hashes, expected}` (core schema, 3,000 hashes,
300 KiB streamed body cap). Targets and numeric requester ID come from the Worker.
`PUBLISH_SIGNING_KEY` is an Ed25519 PKCS8 PEM Worker secret; it is deliberately
absent from configuration. Tests generate ephemeral keys. Do not install the real
key until the enable gate; `/push-live` remains available during this phase.
`GET /publish/key` is public, costs zero subrequests, and returns
`{algorithm, publicKey, fingerprint}` (SPKI PEM, SHA-256 of SPKI DER). Pin that
fingerprint in the eventual job. No private material is returned or logged.

Creation reads permissions, request and tombstone through one GraphQL Commit,
then creates an inline tree on its root tree, a sole-parent commit, and updates
the ref with `force:false`. Branch no-force/no-delete rules are an enable gate.
Every create error reconciles at a fresh head. Two create attempts plus the final
read cost at most **10** subrequests (typically 5), including the installation
token. This conservative retry bound leaves the mandatory reconciliation inside
the design's <=13 budget. A 503 must be retried with the **same** opId and body.
Existing requests/results bypass the ±24-hour creation window.

`GET /publish/status?opId=<id>` accepts exactly one ID and returns only
`{operations:[{opId,status}]}`. Status is unknown, pending, done, unchanged, stale,
rejected or failed. It costs 2 subrequests including authentication to GitHub.
`POST /publish/kick {opId}` checks the same head for an uncompleted pending
request, then creates a uniquely named kick file using the Contents API (3
subrequests). A completion racing a kick makes that kick harmless. Both status
and kick require a current numeric-ID maintainer/editor permission. Metadata
that GraphQL cannot return as complete text fails closed without REST fallbacks.
Request files are queried by object ID only for status/kick; kick queries log
existence by object ID too. Status deliberately accepts only one ID (within the
design maximum of 20) because a terminal log embeds the full signed request and
up to 3,000 per-hash outcomes. Callers must poll IDs separately. The CPU gate must
include one maximum-size terminal log as well as a pending 3,000-hash request;
also assert that 20-ID status calls are rejected before upstream I/O. Do not raise
the status cap without measuring the maximum log size times the proposed cap.
All endpoints retain the shared 48-subrequest hard cap. CPU measurement and
workflow registration/enablement belong to subsequent phases.

## Pipeline template (P1-C)

`template/.github/workflows/pipeline.yml`, `template/.github/workflows/publisher-run.yml`, and
`template/.publisher/` are installation artifacts for the data repository.
Pushes changing only `exports/**`, `glossary/**`, `snippets/**`, or `config/marks.json`
do not trigger the editor-data pipeline.
The plain Node 24 runtime includes packages/core and has no runtime npm dependencies.
`npm run build:publisher -- --template` rebuilds both runtime and PIN from the committed
source HEAD. Commit source first, then build/commit the generated files so the source pin
identifies the exact implementation. Do not edit generated publisher.mjs by hand.

Current template source: `bc106a2e3d7290baa81dcf04cd6e7b84cead0f49` (production release).
Runtime SHA-256: `d35c8eb0ad2b078e370c094c48b163c3723a57a54c7e0e4c251bf9073f9a3b2b`.

Publisher version 1 lowers `<exotic … />` to the compatible
`yellow` consumer style, including comment-split keywords. While publishing is enabled,
save, publish, and scheduled-proposal validation refuse Exotic text until the publisher
installed in the data branch is version 1. Install the updated template
before saving Exotic text or running the separate gated data rewrite. The deprecated
`yellow` authoring alias retains compatibility. Format v2 uses `exotic` for its
style and configuration key; the seven legacy outputs still use `yellow`.
Exotic is literal-only authoring syntax. Variable-assembled tag names keep the base
resolver's unknown-tag behavior, with a warning; assembled `yellow` remains supported.
This includes set-bonus pieces, name relinks, armor-set-bonus categories and alias-group schemas.

Publisher version 1 accepts the optional `removed`
map in `config/alias-groups.json` (members a maintainer took out of a group). Older runtimes
reject that key, so the Worker refuses `removeMember` until the installed PIN is version 1.
A grouped perk that no longer fits its group (removed by Bungie, moved to another category, or
renamed while its sandbox perks differ from the main entry's) only leaves that group: every other publish goes on, and its published pointer stays as it is until a maintainer
takes it out of the group or it publishes its own text. A main entry that no longer fits is held
while its changed text would show on former members, also after they left the group, until they
publish their own. An item list that lacks the facts of more than 5% of the grouped perks is
refused; real renames do not count. bundle.json `pushed` leaves out the marker of a row that live
shows as a pointer. Install this publisher before the pinned generator items move on;
until then the older one rejects every publish when a grouped perk changes. The Worker can be
deployed before or after it.
Permissions accept the optional export `partners` map while retaining strict validation.
It reads the optional `name` in a tooltip's `bungieSnapshot`. Older runtimes refuse every tooltip file
that has one, so install this build before the web that writes names, and before
`scripts/bungie-baseline`. Once a name is stored, do not roll back this build, the Worker, or the web
to a version from before names.
This rebuild also includes the current Link only guards and the set-bonus publication hold.
It lowers element-tagged text (`<solar Scorch />` to `<solar/>Scorch`) in exportLegacy, rejects
an export that still holds one, and its PIN declares version 1, which the Worker's /save and
/publish require while the publisher is on (element-tags.test.ts checks the build). Version 1 also
lowers `<prismatic Text />` (an older build that lowered only the other element tags drops its text).
The current core barrel also includes unused report-schema initialization in this runtime.
bundle.json `globals` holds the globals catalogue at the bundle's sourceCommit: every entry in
catalogue page order plus the public sync header (the Worker's publicGlobalSync), or null when
the catalogue files are malformed. The editor reads every global from it.
The same commit writes `compendium-copies.json`: each distinct Compendium copy (a link's
`snapshot`) once, named by a digest of its content. bundle.json holds the rest of each link in
`compendiumLinks`, naming its copy, and its tooltips hold no `compendium`; the stored tooltip files
are unchanged. The editor shows bundle.json first and loads the copies behind it. bundle.json also
carries `dataVersion` (packages/core/src/dataVersion.ts), which says when to raise it. Install a
build that raises it, or that moves data out of bundle.json, only after the web and the Worker that
know that version are live.

Publisher version 1 lets an ordinary Save carry globals. The Worker commits edited
texts itself, together with the tooltips. A save that creates, renames, or removes a global, or
that is too large for one request, reaches the publisher through `/save/stage`: `applySave` plans
the globals, the names in every text that uses a renamed one, and the tooltips on one head, and
lands them as one commit or none. A refused row and every conflict are recorded for the browser.
The Worker refuses saves with globals until the installed PIN is version 1.

The same commit writes `global-usages.json` with a row for every live global, including globals
with no uses. The Globals workspace checks the artifact against the bundle source commit,
generator item pairing, and effective import aliases and groups. It calculates usages for the
viewed global when the artifact is missing or its inputs differ. To produce the artifact, pin
the full `aliasFacts.items`, `aliases`, and `sandboxConflicts` at the configured `generatorSha`.
It merges maintainer sandbox picks (config/sandbox-pointers.json, core mergeSandboxPointers with
the config's generator `sandboxConflicts`) into the aliases it digests and exports, carries the
picks in bundle.json, and its PIN declares version 1, which the Worker's
PUT /sandbox-pointers requires while the publisher is on. Fill `sandboxConflicts` in config.json
from the same pinned generator commit as `aliases`.
It lowers delimited variables (`#{d}` to `#d`) in exportLegacy and rejects exports that still
hold `#{`. The shared intermediate retains `<enhanced/>` through variant selection. The
converter renders the symbol directly. Install the matching converter engine before installing
this publisher build. The Worker's /save and /publish routes require publisher version 1 while
the publisher is on.
This is the enable build (PUB-ENABLE): config/publisher.json says `enabled: true`.
Its publishableHash uses the same markup fingerprint and English number map as the Worker,
so number identity changes are publish-relevant, while spelling-only markup edits keep their hash.
Publisher version 1 resolves translation tokens from each tooltip's live and frozen
English values before lowering consumer markup. Invalid maps and unknown tokens refuse export.
The shared intermediate keeps dots; decimal formatting belongs to the downstream engine.
Two consecutive builds and a clean checkout build must reproduce that digest.

At enable step E, first wait for or cancel every in-flight bundle.yml run: its old concurrency
group and force-push could overwrite the first pipeline bundle. Replace bundle.yml with pipeline.yml
and publisher-run.yml in the same commit as .publisher. Fill config.json from config.example.json with the
trusted Worker /publish/key URL and independently verified SPKI fingerprint, PIN.sourceSha,
verified generator commit and its facts/aliases. Empty example facts are not production inputs.
Set runUrl to the installed workflow run URL when preparing config. No private key belongs here.
Use `install.mjs` to write `config.json` and `.publisher/installed.json` together, and commit
both in the same installation commit. The small version-1 metadata binds `generatorSha`
to the Git blob OID of the exact installed config bytes. Globals reads verify that binding
at the current data head, and fail closed if it is missing, malformed, or stale. Re-run
the installer whenever changing the installed config; hand-editing only config invalidates it.
Only the item list step also writes both files, with the installer's own code. Start a new public
config from the installed one, because its item list has moved on since the last install.
Verify Actions permissions and branch rules before enabling publish writes in a later release:
data/live must deny force-push/deletion, candidate refs must permit create/CAS/delete. Trusted
writers control workflows and .publisher; the neighboring PIN detects corruption, not a hostile writer.

The installed command is:
`node .publisher/publisher.mjs --pipeline-dry-run . .publisher/config.json <artifact directory>`.
The workflow checks out one commit. After getting the serialized slot, the runtime fetches the
current heads and their full history. A publishing run fetches only the branches it reads: the
live branch, publish-candidate/*, and every branch whose name starts with editor-data or
export-pins. A dry run fetches every branch. It publishes the real data bundle with an explicit
lease, simulates at most 20 operations/20 minutes in a no-remote bare copy, then unconditionally
fetches again and catches the real bundle up. A publishing run asks GitHub for every head, so it
keeps its first copy for the catch-up, unless the run failed. Prior sourceCommit must be an
ancestor.
Bundle writes retry confirmed forward races twice against the winning base. Source and live branches,
candidate refs, requests, logs, and pushed markers are
NEVER pushed by this transport. The simulation's bundle is artifact-only. Public-key fetches are
HTTPS, forbid redirects, have a 15-second timeout and require the independent fingerprint.
A failed key fetch/drain still gets a real bundle catch-up and result/summary artifacts.
Bundle construction validates core tooltip, permissions and pushed schemas, canonical filenames,
matching tooltip hashes and a non-empty tooltip set before any ref update; invalid data keeps the
previous remote bundle. Simulation artifacts exclude all fetched remote history (and the real
bundle just published). would-be-commits.json lists prerequisite commits; when commits is zero,
no Git bundle is emitted. Otherwise fetch would-be-commits.bundle into a clone containing those
prerequisites to inspect the simulated heads.

The publisher owns bundle.json, compendium-copies.json, global-usages.json, and the Feedback
item lists (report-items.json and report-items.worker.json, read by the Feedback site and the
Worker's /reports) on editor-data-bundle, and writes them in one commit for one sourceCommit.
The lists come from the editor's own code (apps/web/src/features/reports/reportItems.ts): owners,
variants, and alias-group members as the editor reads them, with the generator's category ids and
`generatorCommit` = `generatorSha`. They need the generator's categories.json at `generatorSha` in
config.json as `aliasFacts.categories`, and `aliasFacts.items` with their icons (install.mjs refuses
a config without them). Without them, or if building them fails, the previous lists carry forward
unchanged, like every other file of the previous bundle, and the run shows a
`Feedback item lists not rebuilt` warning. The build is deterministic: it runs again at the next
editor-data commit. Install retires editor-data's scripts/build-report-items.mjs, which the former
`report-items` and `report-items-push` jobs ran from a pinned editor copy.

All editor-data pushes (requests, kicks, saves) start the pipeline. GITHUB_TOKEN bundle pushes
suppress downstream workflows; no workflow_dispatch/schedule is registered on production live.
The bounded in-run catch-up watchdog runs before/after drain, including empty/failed drains.
Pending count/recovery instructions appear in the job summary and result.json, and publishQueue
is visible in the real bundle. P1 recovery between runs requires the authorized client once-after-3-min
kick, maintainer/editor Retry, or another save (P1-B API and P1-D UI). There is NO unattended cron
watchdog in P1; Phase 3 owns that gate. Do not claim automatic unattended recovery after a final crash.
Dry-run intentionally leaves every remote request pending. Replaced pending Actions runs cannot
lose that durable queue; cancel-in-progress:false protects an executing job. Test-only local fixtures
prove data/live/candidate refs stay untouched, even if a save arrives during the simulation or key
verification fails. Existing P1-A fixtures cover ambiguous publication/RECORD recovery and golden parity.

## P1-E1 enable-ready release

The shared build switch is `config/publisher.json`, default OFF. It controls both the Worker's
legacy/new write routes and Vite's VITE_PUBLISHER_ENABLED constant; shell overrides cannot split
the two builds. The installed dry-run command continues to simulate even when this switch is ON.
See [E2-RUNBOOK.md](./E2-RUNBOOK.md) for local-only install preparation, preview CPU measurement,
first-output parity, and rollback. No remote measurements or installation are performed by E1.
`node scripts/publisher/cpu/smoke.mjs` verifies all 16 synthetic endpoint/size cases without a server.
`npx vitest run scripts/publisher/startup.test.ts` dry-run bundles the harness and real Worker,
then imports both without invoking handlers under a shim that rejects startup randomness,
crypto, network I/O and timers. It also checks lazy per-isolate UUID and invocation metadata.
The harness creates its isolate ID on the first request, never during Worker startup.

## CPU-bounded logical publishes

The browser saves a confirmed selection atomically as chunks of 50 hashes, each with its own
stable opId, immutable body, signature, numeric role check and CAS reconciliation. It sends the
chunks sequentially and shows one logical activity row. Success requires every chunk to finish
successfully; mixed outcomes are explicitly incomplete. Completed chunks may go live before
others, so the whole selection is no longer atomic. Retry and reload reuse the original identities.
Chunk metadata is local to this browser; repository queue entries remain individual requests.

Imported HMAC, RSA and Ed25519 keys use bounded single-entry caches keyed by the exact secret.
Only completed CryptoKeys/derived public metadata are shared; rotation or missing secrets cannot
hit another key. GitHub installation tokens are deliberately fetched per request: caching them
would mask installation/key revocation until expiry. Permissions are read from the current head
on every request and CAS retry. Full request signing, digest format and byte/schema checks remain.

Run `node scripts/publisher/cpu/local.mjs` for synthetic no-network local CPU measurements and
V8 profiles of publish, pending status, terminal status and kick at 1/50/100/2511 hashes. On Windows,
process CPU has coarse ticks: each of 30 samples is a mean of 20 requests, after 20 warmups. p95
is a percentile of batch means, **not** a per-request tail percentile. Cold values are wall time.
Set `CPU_BASELINE=1` to bundle the original hot paths from commit 30c0a5a with the same fixture.
`node scripts/publisher/cpu/profile.mjs <file.cpuprofile>` gives approximate stack attribution and
self-sampled hotspots; asynchronous native crypto may be charged to runtime/idle frames.
The fixture precomputes upstream JSON and honors OID-only projections. It excludes network
latency but includes synthetic Response construction. Node timings cannot certify Workers CPU;
real Workers tail measurements on the Free plan remain a release gate, including cold requests.
The existing preview harness accepts size 50 for that follow-up. No plan change is required.

## P1-F remote transport (disabled)

`RemoteRepository` uses a disposable bare object cache and real Git fetch/push. It implements
the simulator interface, preserves inherited executable/symlink/gitlink modes, and restricts
remote refs to editor-data, converter-v2-test, editor-data-bundle and validated candidate IDs.
The GitHub target is fixed to Database-Clarity/Live-Clarity-Database; credentials come from
GITHUB_TOKEN via process-local Git configuration, never the URL or command line. Remote
diagnostics are redacted and subprocesses have a 120-second timeout.

One request reads where data, live, and the bundle stand, and its answer serves for two seconds.
The transport asks again right before and after each of its writes, also a failed one, and after
the key fetch, so an old answer can cost a retry but never a write.

Every push uses an explicit expected-old lease (empty for create-only candidates). Data/live
and bundle commits must also descend from that old commit; unconditional force is never used.
Candidate swaps/deletion require their exact old OID. Missing per-ref acknowledgement,
disconnects and timeouts remain unresolved until fresh ref/receipt reads reconcile them.
Publisher retries the stored exact candidate, persists rebases by candidate CAS, and stops
the drain on unresolved publication or RECORD failure. Required data/live no-rewind/no-delete
rulesets remain an enablement prerequisite.

Future enablement requires all three: the shared build switch ON, installed config
`publishWritesEnabled: true`, and explicit `--pipeline-publish` invocation. The shipped example
config is false and workflow still invokes `--pipeline-dry-run`. Its token environment is ready
for the future command; this change neither installs the template nor enables writes.

The entire publisher fixture suite runs for both the simulator and local bare remotes over
file:// with real receive-pack. A separate contract compares CAS/tree/history results; faults
cover dropped responses before/after pushes and a real pre-receive timeout. Tests use no
GitHub publication calls. Run `npm test -- scripts/publisher --maxWorkers=2`.

## Scheduled batches (P4, merge held until phase-B step 4)

Spec: `.agents/reports/scheduled-changes/spec.md` (local coordination file). Contracts come only
from `@clarity/core/schedule`; `packages/core/src/publishRequest.ts` adds the request union
(`parsePublishRequestPayload`, `publishRequestIntentDigest`). `push` keeps its schema and digest
byte-identical. The batch member is loaded with a dynamic import, because core/schedule reads
publishRequest exports at load time and a static import would form a load-order cycle. esbuild
inlines it into publisher.mjs; batch.test.ts drains a batch through a freshly built runtime.

- Queue: a `batch` request drains once its notBefore is at or before the runner clock. It sits
  before the first push created at or after max(notBefore, createdAt); pushes keep their git
  addition order. A batch already claimed by its opId (its run died) drains before everything
  else. A batch that is not yet due is neither drained nor counted as pending:
  bundle.json lists it under `scheduledQueue` (key omitted while empty), and publishQueue batch
  entries add `kind`, `batchId`, and `notBefore`.
- Claim (I2): at head S, the publisher checks the signature, the key pin, and the requester's
  role. batch.json must be `scheduled` for this opId, with the signed contentRevision and
  notBefore; anything else is `superseded`. The members must equal the signed hash list, and
  approvedDigest is recomputed from them (`rejected` on a mismatch). A hash with an activation
  conflict file is rejected. Per member: non-translation merge3 against current (`stale` with
  fields, `$exists` per R14), then composition (`stale` for C3), and `unpublished` fields are
  refused as stale (root ruling). The manual content checks and the export run before ONE CAS
  commit S → S'. That commit sets status publishing and the claim, marks the due entry claimed,
  and updates the index. A race or an ambiguous CAS returns to run(), which re-reads the queue
  order and re-validates from the top. A batch this opId already claimed (a run died after the
  claim) resumes from S'. S' is found by binary search over first-parent history (the claimed
  commits are one suffix), failing closed unless the boundary is proven.
- Candidate and live write: the unchanged path, with receipt.sourceCommit = S' and the receipt
  also carrying `batchId` and `contentRevision`. Entries are the composed tooltips (English and
  the Bungie snapshot keep the stamps activation will keep, so live equals a manual publish of
  the activated tooltip; content always comes from the proposal), whose
  live/tooltips blobs are rewritten from S' at RECORD and must match the receipt OIDs (fail
  closed).
- RECORD: one commit. It writes the log (times add `landedAt`, `landedAtSource` 'cas' | 'observed',
  and `recordedAt`, all ISO), pushed.json, and the composed live snapshots. Activation runs per
  member: merge3(base@S', current@H, proposed@S') with Q4 and R14. A clean member writes
  tooltips/<hash>.json; a conflicted one keeps current and gets
  schedule/activation-conflicts/<hash>.json (never overwritten). batch.json becomes `published`
  (or a published batch with an `unchanged` result), the due entry is removed, and the index is
  updated.
- Failure without a live write (stale, rejected, superseded): the same RECORD commit returns
  the batch to draft (opId, claim, notBefore, and zone null, `result` kept), but only while
  batch.json still names this opId (R15). The opId's due entry is removed either way.
- Every manual `push` naming a hash with a conflict file is rejected before candidate creation
  ("Resolve the batch activation first", R3).
- Events past 200 move to `schedule/batches/<id>/events/<seq>.json` (seq = the 8-digit count
  already archived; root ruling), in the same commit. due.json and index.json are advisory: a
  missing or malformed file is left as it is, never a reason to stop the queue.
- Publisher version 1: build.mjs refuses to write a PIN unless the bundle contains
  the claim and batch RECORD. The template is re-pinned with it at the P4 merge (root
  2026-11-14, after phase-B step 4; "Current template source" above). `PUBLISHER_DIST` builds
  into another directory.

`npx vitest run scripts/publisher/batch.test.ts` runs every P4 publisher fixture (simulator, with
the core path also over the local bare remote).

Publisher version 1 retains <arrow/> in the shared intermediate. The separately installed converter engine lowers it to 🠚 in the seven legacy files; clarityV2 and custom exports retain the symbol, with → available as their formatting fallback.

## Arrow symbol rollout precondition

Before installing a publisher PIN of version 1 in editor-data, install the
`.exports/` converter engine built from source commit
`83da713384bb0c399209e43851e32fca5e035ca1` or a descendant that includes its arrow
lowering. Verify that its `buildLegacy` emits U+1F81A for `<arrow/>` in all seven
old-URL files, and record the installed `.exports/PIN`.

This engine installation is also required before enabling publisher writes to
the production `converter` branch. The publisher preserves `<arrow/>` in the
shared `liveDescriptions.json` intermediate; its version alone
does not update or verify the downstream converter. An older engine or the held
npm converter drops the arrow. Keep the Worker's PIN gate closed until both
components are installed. Installs and cut-over remain owner-gated.

## Number tokens rollout precondition

Before enabling number-token saves through a version 1 publisher PIN, install the matching
`.exports/` engine that formats numbers after maths per language, including English fallback.
Verify all seven legacy outputs, clarityV2, and liveDescriptions against the real editor-data
snapshot byte for byte, and keep `legacy-sha256.json` unchanged. The engine must also refuse
any unresolved `#{=`. Record `.exports/PIN`, the publisher source SHA, and its runtime digest.
The publisher PIN keeps version 1, which includes arrow symbols and inactive moves;
their installation and rollback preconditions still apply. Root installs after both independent
reviews and exact-tree CI approve. This source change performs no installation or cut-over.

## Native enhanced symbol rollout

Install the converter engine with native `<enhanced/>` support first, then install this publisher and
PIN, or install both in the same rollout. Before a LIVE write, the publisher checks that the target's
`.exports/capabilities.json` names the exact engine and PIN blobs in the candidate's parent tree.
Install the full `.exports/` directory on `converter-v2-test` before installing the test publisher
and deploying the Worker. On either target, publisher-off `/push-live` preserves the tag and checks
the same capability at the exact parent of its LIVE commit. Production preflight requires the
capability before it starts the drain or catch-up. Keep the capable engine active during rollback
until the intermediate is compatible with the older engine.

Publisher version 1 checks the exact historical `e` record against saved, published,
upcoming, and effective LIVE inputs before producing its standard head-bound removal proof.
Whole-record removal still requires maintainer access and that proof.

## References awaiting published text

Publisher version 1 records the approved ordered reference IDs in the normal published
tooltip snapshot. The publisher projects references against the final candidate. A later target
publication uses those snapshots at the exact LIVE parent to update dependent reference lists
without updating their text or upload stamps. Impact Preview checks that same candidate.

In version 1, dormant references never restamp a row by themselves. When the saved
references differ from the published snapshot, the stamp decision holds them at the snapshot
value, so a real edit still stamps. The merge then stamps a held row whose published references
change in the merged file. A change to dormant references alone keeps `lastUpload` and `uploadedBy`.

Install the compatible `.exports/` engine before enabling this publisher. The publisher checks
the installed engine and PIN blob IDs before exposing a new reference. A file that filters out a
target also omits its incoming references. The older two-branch `/push-live` writer requires the
signed publisher for a new reference whose target has no published text in the candidate.
