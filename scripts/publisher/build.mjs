import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { publisherVersion } from '../../packages/core/src/publisherVersion.ts';
import { maxBuffer } from './childProcess.mjs';
// PUBLISHER_DIST lets a test build into its own directory (default: the shared dist).
const dist = process.env.PUBLISHER_DIST ?? 'scripts/publisher/dist';
await build({
  entryPoints: ['scripts/publisher/cli.ts'],
  outfile: `${dist}/publisher.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
});
const runtime = readFileSync(`${dist}/publisher.mjs`, 'utf8');
for (const marker of ['projectPublishedAssociations(', 'projectedAssociations('])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks dormant reference projection (${marker})`);
for (const marker of [
  'inspectPublishImpact(',
  'impactScope(',
  'preservePublishedConsumerData(',
  'assemblePublishSelection(',
  'checkpointImpact(',
])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks generated publish impact (${marker})`);
copyFileSync(
  'scripts/publisher/template/.publisher/verify-publication.mjs',
  `${dist}/verify-publication.mjs`,
);
// R16: a PIN declares `scheduledBatches` only for a runtime that really drains batch requests
// (the claim, the batch RECORD, and the P1 batch request schema), so the Worker's schedule
// admission (apps/worker/src/schedule) can never trust a build that would leave them pending.
for (const marker of ['Claim batch ', 'recordBatch(', 'batchPublishPayloadSchema'])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks scheduled batches (${marker}); refusing its PIN`);
// Likewise `markupBraces` only for a runtime whose exportLegacy lowers `#{d}`
// (core braces.ts lowerConsumerMarkup) and whose unloweredEntry refuses any `#{` left over, so the
// Worker's save guard (apps/worker/src/elementTags.ts) never trusts a build that would ship them.
for (const marker of ['lowerConsumerMarkup(', 'text.includes("#{")'])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks markup braces (${marker}); refusing its PIN`);
// And `prismaticTags` only for a runtime whose element-tag list holds Prismatic: a build declaring
// `elementTags` from before Prismatic joined leaves `<prismatic Text />` unlowered (text lost).
if (!/elementTagNames = \[[^\]]*"prismatic"/.test(runtime))
  throw new Error('Publisher runtime lacks Prismatic element tags; refusing its PIN');
for (const marker of ['applyInactiveLive(', 'inactiveRemovalHash(', 'config/inactive.json'])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks inactive moves (${marker})`);
for (const marker of ['movesWithDerived(', 'englishChanged'])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks cleared removals (${marker}); refusing its PIN`);
if (!runtime.includes('replaceAll("<arrow/>"'))
  throw new Error('Publisher runtime lacks arrow symbol support; refusing its PIN');
for (const marker of ['engineSupportsEnhancedSymbol(', 'readsArrow(', 'still uses e.'])
  if (!runtime.includes(marker))
    throw new Error(
      `Publisher runtime lacks native enhanced symbol support (${marker}); refusing its PIN`,
    );
if (!runtime.includes('lowerExoticMarkup('))
  throw new Error('Publisher runtime lacks Exotic tag lowering; refusing its PIN');
// Number tokens must resolve from each tooltip's English map before consumer markup lowers.
for (const marker of ['resolveNumberTokens(', 'validateNumberTooltip(', 'numberValues('])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks number tokens (${marker}); refusing its PIN`);
for (const marker of [
  'config/alias-groups.json',
  'composeAliases(',
  'Incomplete pinned alias facts',
  'Generator revision differs from frozen alias-group receipt',
  'aliasKind === "name"',
])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks alias groups (${marker}); refusing its PIN`);
for (const marker of [
  'globals/layout.json',
  'globals/live/',
  'maintainAuthored(',
  'casMany(',
  'Publication requires an active config/globals-in-place.json migration.',
  'applySave(',
])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks authored globals (${marker}); refusing its PIN`);
for (const marker of [
  'var SchedulePreparer = class',
  'matchesPreparationFence(',
  'canClaimPreparedBatch(',
  'verifyPreparedPublication(',
  'Cannot restore superseded publication',
  'Schedule preparation CAS exhausted',
  'Schedule source is not in data branch history',
  'Draft batch staging changed during preparation',
  'Signed staged-save manifest mismatch',
  'Signed acknowledgement has no matching schedule refusal',
  'schedule-saved-changes-v1:',
])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks schedule preparation (${marker}); refusing its PIN`);
if (!runtime.includes('withUnpublishedRemovals('))
  throw new Error('Publisher runtime lacks alias group removals; refusing its PIN');
for (const marker of ['drainCurrentSaves(', 'Invalid staged Current save signature'])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks staged Current saves (${marker}); refusing its PIN`);
for (const marker of [
  'config/globals-in-place.json',
  'proveInPlaceInputs(',
  'dryRunGlobalsMigration(',
])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks in-place globals (${marker}); refusing its PIN`);
for (const marker of [
  'Installed publisher does not match the running one',
  'Expected aggregate 1, 2, or 3',
])
  if (!runtime.includes(marker))
    throw new Error(`Publisher runtime lacks globals exports (${marker}); refusing its PIN`);
for (const marker of [
  'translation-publish-v1',
  'live/translation-roots.json',
  'verifyTranslationReceipt(',
  'parseScopedPublishRequestPayload(',
])
  if (!runtime.includes(marker))
    throw new Error(
      `Publisher runtime lacks translation publication (${marker}); refusing its PIN`,
    );
// `wholeSelectionV1` only for a runtime that holds failing rows of a whole-selection request,
// verifies them again at RECORD, and updates the account publish index (the Worker admits such
// requests without reading rows only while the PIN declares it).
for (const marker of [
  'wholeSelectionHeld(',
  'Receipt held rows differ from the signed selection',
  'recordAccountOutcome(',
  'publish/accounts/',
])
  if (!runtime.includes(marker))
    throw new Error(
      `Publisher runtime lacks whole-selection publishes (${marker}); refusing its PIN`,
    );
if (!runtime.includes('splitEnhancedPair('))
  throw new Error('Publisher runtime lacks enhanced-pair publication checks; refusing its PIN');
if (!runtime.includes('uploadStampHashes(') || !runtime.includes('aliasUploadStampV1'))
  throw new Error('Publisher runtime lacks alias-only upload stamp checks; refusing its PIN');
for (const marker of ['publishHoldsAt(', 'testNativeBaseEnhancedV1', 'isProductionPublishTarget('])
  if (!runtime.includes(marker))
    throw new Error(
      `Publisher runtime lacks publication hold checks (${marker}); refusing its PIN`,
    );
if (!runtime.includes('referenceUploadStampV1'))
  throw new Error('Publisher runtime lacks reference-only upload stamp checks; refusing its PIN');
if (!runtime.includes('projectShowcase(') || !runtime.includes('editableShowcaseV1'))
  throw new Error('Publisher runtime lacks editable showcase support; refusing its PIN');
if (!runtime.includes('takeNewestList('))
  throw new Error('Publisher runtime lacks the item list step; refusing its PIN');
writeFileSync(
  `${dist}/PIN`,
  JSON.stringify(
    {
      sourceSha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', maxBuffer }).trim(),
      sha256: createHash('sha256')
        .update(readFileSync(`${dist}/publisher.mjs`))
        .digest('hex'),
      verifierSha256: createHash('sha256')
        .update(readFileSync(`${dist}/verify-publication.mjs`))
        .digest('hex'),
      // The Worker and the installer read only this number (core publisherVersion.ts).
      publisherVersion,
      // What this build can do; the runtime reads these names at the data head, and so did Workers
      // and installers from before the version (apps/worker/src/elementTags.ts):
      // elementTags = exportLegacy lowers element-tagged text to today's `<solar/>Scorch`;
      // sandboxPointers = maintainer picks in config/sandbox-pointers.json join the aliases
      // (apps/worker/src/sandboxPointers.ts refuses saving picks while the PIN lacks it);
      // scheduledBatches = `batch` requests are claimed, published, and activated (scheduled
      // changes P4; the Worker refuses scheduling while the PIN lacks it, spec I6);
      // markupBraces = exportLegacy lowers `#{d}` to `#d` and carries the enhanced arrow marker
      // (the Worker refuses saving them while the PIN lacks it);
      // prismaticTags = exportLegacy lowers `<prismatic Text />` too (elementTags builds from before
      // Prismatic joined do not; the Worker refuses Prismatic tags while the PIN lacks it).
      // arrowSymbol = retain <arrow/> in the intermediate; the separately installed converter engine lowers legacy files.
      // numberTokens = validate English maps and resolve translation tokens before export.
      // clearedRemovals = a published tooltip whose English was cleared publishes as a removal
      // (the Worker refuses such a row while the PIN lacks it).
      // aliasGroupRemovals = config/alias-groups.json may carry a `removed` map (members a
      // maintainer took out of a group; the Worker refuses removeMember while the PIN lacks it).
      // wholeSelectionV1 = `selection: 'whole'` requests: every row check runs here, failing rows
      // are held with what depends on them, and the account publish index is kept (the Worker
      // admits them without reading rows only while the PIN declares it).
      capabilities: [
        'elementTags',
        'sandboxPointers',
        'scheduledBatches',
        'markupBraces',
        'prismaticTags',
        'inactiveMoves',
        'arrowSymbol',
        'numberTokens',
        'aliasGroups',
        'globalsRelease',
        'globalsExportsV1',
        // Nothing reads it any more, but the installer never drops an installed capability.
        'globalsConfigWithoutMarksV1',
        'globalsSaveV1',
        'scheduledGlobalsV1',
        'schedulePreparationV1',
        'savedChangesAcknowledgementV1',
        'draftBatchStagingV1',
        'scheduledBatchStagingV1',
        'currentSaveStagingV1',
        'exoticTags',
        'aliasGroupRemovals',
        'globalsInPlaceV1',
        'translationPublishV1',
        'clearedRemovals',
        'wholeSelectionV1',
        'enhancedSymbolV1',
        'enhancedPairPublishV1',
        'generatedPublishImpactV1',
        'stagedPublishV1',
        'aliasUploadStampV1',
        'testNativeBaseEnhancedV1',
        'dormantAssociationsV1',
        'editableShowcaseV1',
        'referenceUploadStampV1',
      ],
    },
    null,
    2,
  ) + '\n',
);
if (process.argv.includes('--template')) {
  const target = 'scripts/publisher/template/.publisher';
  mkdirSync(target, { recursive: true });
  for (const file of ['publisher.mjs', 'PIN']) copyFileSync(`${dist}/${file}`, `${target}/${file}`);
}

await build({
  entryPoints: ['scripts/publisher/parity.ts'],
  outfile: `${dist}/parity.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
});
