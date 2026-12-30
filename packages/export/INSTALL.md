# Installing the export build (owner-gated)

Nothing here is installed by this repository. Each step is a production change to
`Database-Clarity/Live-Clarity-Database` that needs the owner's OK (spec section 12).

## Files and where they go

| Source in this repository                                                                                 | Target branch | Target path                                                                            |
| --------------------------------------------------------------------------------------------------------- | ------------- | -------------------------------------------------------------------------------------- |
| output of `node packages/export/build.mjs --install <dir> --generator-sha <sha>`                          | `converter`   | `.exports/` (engine.mjs, config.mjs, build-site.mjs, legacy-job.mjs, config.json, PIN, capabilities.json) |
| `scripts/publisher/template/.github/workflows/build-outputs.yml`                                          | `converter`   | `.github/workflows/build-outputs.yml`                                                  |
| `packages/export/workflows/converter/.github/workflows/main.yml`                                          | `converter`   | `.github/workflows/main.yml` (replaces today's)                                        |
| `packages/export/workflows/editor-data/.github/workflows/exports.yml`                                     | `editor-data` | `.github/workflows/exports.yml`                                                        |
| explicit output of `scripts/publisher/install.mjs` (`--target=test` or owner-gated `--target=production`) | `editor-data` | `.github/workflows/pipeline.yml` and `.github/workflows/publisher-run.yml`, at publisher enable step E |

- `.exports/` is built from a committed tree (the script refuses uncommitted changes in
  packages/export and packages/core) and `PIN` names that source SHA; the script prints each file's sha256 for the
  install commit message. `config.json` holds the generator SHA used until the first publish receipt
  on `converter` names one (`--generator-sha`: the generator commit the publisher config pins).
- `build-outputs.yml` has ONE canonical source: the S2 publisher template above. Do not
  restore an older workflow during an engine-only or kept-language install. The engine build
  script writes only `.exports/`; it never installs workflows. Workflow adoption follows the
  separately approved G5 drain, hosted dry validation, and installation order in
  `scripts/publisher/E2-RUNBOOK.md`. For an initial bootstrap, install the approved engine
  and canonical reusable workflow before enabling `main.yml` (which calls it).
  The push of `main.yml` itself starts the first run: the legacy job deploys `live` and writes the
  first pin; the site job then finds zero Pages deployments and bootstraps.
- `exports.yml` can follow at any time; before the first pin, a config save builds nothing.
- Until step E, today's `bundle.yml` also runs on every editor-data push; it needs the same
  `paths-ignore: ['exports/**']` if configs are written before step E.

## After installing

- The first runs from `converter` (main.yml) and `editor-data` (exports.yml and the production
  pipeline caller) must reach the deploy step with the token (environment `data-site-deploy`,
  deployment branches `converter` and `editor-data`), and a run from any other ref must be
  refused by the environment. This could not
  be run before the install (it needs the workflows in the repository).

## Kept-language rollout precondition

Deploy the kept-language feature in this order (root ruling, 2026-11-17):

1. Install `.exports/` built from `02e745048a233b99c700a34eec75670bcdfbd222`
   or a descendant containing kept-language support.
2. Run the legacy publishing job successfully and verify that the effective publish pin names
   that installed engine and its converter commit. A failed manifest fetch does not advance the
   pin, so an installation alone does not satisfy this step.
3. Deploy the Worker containing the kept-language save and confirmation routes.

An older pin's strict config schema rejects kept-language entries (`reason: "language"` and
active/retained subsets sharing a folder). If the Worker saves one before the pin advances,
build-site marks that project invalid and carries all of its previous URLs without updating
them until a compatible pin is effective. The compatibility fallback for older pins preserves
their protected entries; it does not teach their schema the new config shape. Installs, pin
advances, and Worker deployment remain owner-gated.

## Format v2 rollout

Install the format v2 export engine, then run the legacy publishing job and verify that the
effective pin names the new engine before enabling v2 saves in the Worker and web app.
While the effective pin still names an older engine, the new build-site script leaves the
served site in place. Old preview snapshots can still open legacy files while waiting for
a v2 data build.

Before republishing, check the current editor-data export configs for any configurable
v1 URLs that partners use. Keep any such URL updating for three months before deletion.
The built-in reference moves to `/reference/v2/`. Verify the seven legacy files and
`clarityV2` byte for byte against the previous engine with the same input and manifest.

## The publish pipeline's downstream job

The explicit production installer plan appends `scripts/publisher/template/production-job.yml`,
which passes the immutable receipt/input/engine/generator identity. The test plan includes no
production call. Use that canonical job rather than reconstructing a legacy:boolean-only caller.
Install and rollback ordering, FIFO limits, and G8 recovery are in the publisher runbook.

## Behaviour that differs from today's main.yml

- The engine is pinned (`.exports/PIN`) instead of `npm i @icemourne/description-converter`.
- The deploy replaces only `descriptions/` and `versions.json` on `live`; README.md and
  `.github/` stay (today's clean deploy keeps README.md only, so it would delete the contributors
  workflow that now lives on `live`).
- `versions.json` is read from the `live` checkout, not raw.githubusercontent (stale in its cache).
- A failed or frozen file keeps its old bytes; a failed Bungie manifest fetch deploys nothing and
  writes no pin (the next publish retries); a run older than the last deploy deploys nothing.
- The deploy commit keeps today's subject and adds `Export-Converter:` and `Export-Pin:` lines.

## Arrow symbol rollout precondition

Before installing an `arrowSymbol` publisher PIN in editor-data, install the
`.exports/` converter engine built from source commit
`83da713384bb0c399209e43851e32fca5e035ca1` or a descendant that includes its arrow
lowering. Verify that its `buildLegacy` emits U+1F81A for `<arrow/>` in all seven
old-URL files, and record the installed `.exports/PIN`.

This engine installation is also required before enabling publisher writes to
the production `converter` branch. The publisher preserves `<arrow/>` in the
shared `liveDescriptions.json` intermediate; its `arrowSymbol` capability alone
does not update or verify the downstream converter. An older engine or the held
npm converter drops the arrow. Keep the Worker's PIN gate closed until both
components are installed. Installs and cut-over remain owner-gated.

## Native enhanced symbol

Install the A5 `.exports/` engine on `converter-v2-test` before activating an `enhancedSymbolV1`
test publisher and deploying the Worker. Production cut-over requires the same order on
`converter`, or installation of both as one rollout. The installer writes
`.exports/capabilities.json` with the Git blob IDs of
`engine.mjs` and `PIN`. The publisher requires those exact IDs at the target head if the candidate
intermediate contains `<enhanced/>`. The older intermediate continues to work with the A5 engine.
Keep the A5 engine in place during rollback while any stored intermediate contains the native tag.

## Element tags

The publisher keeps element tags such as `<arc Jolt />` in `liveDescriptions.json`. The engine reads
them: format v2 names the element of the words, and the legacy files get today's `<arc/>Jolt`.
Install the engine that attests `elementTags: true` first, then the publisher. That engine must also
keep Clarity's keywords out of the seven legacy files (built from commit 040764dab or later). Nothing
refuses an older one: it would write the keywords into those files without an error. The publisher
requires the attestation, bound to the engine and PIN blobs at the target head, as soon as a row of
the candidate holds a tag, so the wrong order is refused and writes nothing.

A row published before that holds `<arc/>Jolt`. It stays as it is until its tooltip is published
again. A change that only adds tags is not a pending change, because the legacy files stay the
same: publishing the row anyway writes the tags and keeps its upload date.

Going back never breaks the tags in the legacy files: every engine since 12 November 2026 lowers
them. An engine from before commit 040764dab writes Clarity's keywords into those files again.
Once a row in `liveDescriptions.json` holds a tag, two things stop publishing, and nothing wrong is
written:

- This publisher with an engine that lacks the attestation refuses every publish.
- An older publisher refuses a change to a shared text that a row with a tag uses, until that row's
  tooltip is published again. Publishing it with the older publisher writes `<arc/>Jolt` again.

So go back with the publisher first, then the engine, and publish the tooltips with tags again
before you change a shared text. An older engine also writes the symbol of a tag as a part of its
own in format v2 again, which changes what apps receive. After the first production publish, only go
forward: keep an engine with this attestation, and fix the publisher with a newer version. The
installer refuses a lower one.

## Enhanced origin variants

Install the engine that attests `enhancedOriginVariant: true` before refreshing publisher or
Worker generator facts for enhanced origins. Both held and TEST-release installations attest
this support. Publishing checks the attestation against the engine and PIN blobs on the actual
destination parent. This includes marked aliases with concrete text sources and eligible
markers already in the merged input. The prior enhanced-symbol attestation covers the arrow
only. Keep the compatible engine in place while stored descriptions depend on the variant marker.

## TEST native base/enhanced syntax

Prepare the ordinary seven-file engine installation first. After the TEST engine and publisher
gates pass, a separately approved TEST release can build the same source with
`--test-native-base-enhanced`. This adds `nativeBaseEnhanced: true` to the capability record
bound to the engine and PIN blobs. The TEST target must also have
`testNativeBaseEnhancedV1` in its installed publisher PIN.

The release applies to `Database-Clarity/Live-Clarity-Database` on `converter-v2-test`.
Keep production held through G5. During rollback, pause intake before changing the
capability and keep an engine compatible with the stored input.

## References awaiting published text

Install the engine whose `.exports/capabilities.json` declares `dormantAssociations` before
activating the `dormantAssociationsV1` publisher. It applies each output's row filters to
references as well. The publisher checks the capability against the engine and PIN blob IDs
on the candidate's parent before exposing a new reference. Keep the compatible engine
installed while the published catalogue carries those references.
