# @clarity/export

Turns the published tooltip data into the files partner apps download.

It builds two kinds of file:

- **Legacy files**: the eight formats the old converter made (`clarity`, `dim`, `crayon`,
  `foundry`, `lightGG`, `braytech`, `vaultZero`, `clarityV2`), byte for byte the same as the
  held converter, with the armour set bonus and keyword changes below and the live
  Bungie-identical row filter. The code in
  `src/converter/` is a copy of that converter (MIT, see `PROVENANCE.md` for where it came from
  and every change).
- **Format v2 files**: what a project's config asks for (which tooltips, languages, and keys, and
  how each symbol looks), in a smaller shape. See "Configurable files" below.

The package has no Node-only code, so the same engine runs in a GitHub Actions job and in a
browser Web Worker. `npm run build --workspace @clarity/export` bundles it into `dist/engine.mjs`
(the engine) and `dist/config.mjs` (the config schema, kept apart because it is large).

## Using it

```ts
import { buildAllLegacy, buildLegacy, bungieIdentical } from '@clarity/export';

const input = JSON.parse(liveDescriptionsJson); // { perks, databaseSettings }
const identical = bungieIdentical(input, manifestInventoryItems);

// One file:
const bytes = buildLegacy(input, 'dim', { identical }); // Uint8Array, write it as dim.json

// All files at the old URLs, plus versions.json:
const build = buildAllLegacy(input, JSON.parse(oldVersionsJson), { identical });
for (const file of build.files) {
  if (file.ok) write(file.name, file.bytes);
  else keepOldFileAndNotify(file.name, file.error); // the other files still update
}
write(build.versions.name, build.versions.bytes);
```

## Functions

- **`buildLegacy(input, preset, { identical })`** builds one file and returns its bytes (UTF-8).
  It throws when the preset name is unknown or the input is broken for that preset (for example
  an import of an export that does not exist, or an association to a tooltip the file leaves out).
- **`buildAllLegacy(input, previousVersions, { identical, presets })`** builds each file on its
  own. One file failing never stops the others: its result has `ok: false` and the `error`, and
  the caller keeps the old file. By default it builds the seven files that exist at the old URLs
  (`deployedLegacyPresets`); pass `presets: legacyPresets` to add `clarityV2`. It always returns
  the next `versions.json` too.
- **`nextVersions(previous)`** adds 0.0001 to `descriptions` (`2.0625` becomes `2.0626`), keeps
  any other keys, and writes the file as before (one-space indent, no newline at the end).
- **`bungieIdentical(input, inventoryItems, sandboxPerks?)`** lists the tooltips whose English
  text is exactly Bungie's own description (from the manifest's `DestinyInventoryItemDefinition`;
  for a set bonus also `DestinySandboxPerkDefinition`, when `sandboxPerks` is given). All live
  legacy and format v2 exports omit those hashes when the caller provides `identical`. Retained
  URLs use their historical preset or file selection.
- **`legacyPresets`**, **`deployedLegacyPresets`**, and **`legacyFileName(preset)`** give the
  preset names and their file names with the exact case (`lightGG.json`, `vaultZero.json`).

## Set bonuses

Armour set bonuses (owner 2026-11-11: "Set bonuses should definitely be added to legacy outputs,
the rest probably not") are tooltips keyed by their sandbox perk hash, in the generator category
`armor-set-bonus`. They have no plug, so apps look them up by the sandbox perk hash of the set's
`setPerks`. The legacy files write them like any other entry, with two differences from the held
converter, the decided cut-over exception of G-PARITY:

- their `type` is the legacy type name `Armor Set Bonus` (in the presets that write `type`);
- a set bonus whose text is Bungie's sandbox perk text counts as Bungie-identical (pass
  `sandboxPerks` to `bungieIdentical`).

Other sandbox perks stay out of the legacy files: their alias entries are skipped, as before.
Set bonuses publish only to production, and only with the production file builder and publisher
version 4 installed (`isHeldSetBonus` in core), so files built by the held converter never contain
them.

## Keywords

The seven files at the old URLs leave out Clarity's keywords, such as Devour (owner 2026-12-29):
the tooltips of the category `keyword`, which the published data calls `verbs`. A tooltip that
imports a keyword's text still shows it. `clarityV2` and format v2 files have the keywords.

## Checks

- `test/parity-*.test.ts` build every preset from three inputs (the published file, the editor
  data, and a fixture with every markup feature) and compare each file's sha256 with the held
  converter's, accounting for the Bungie-identical rows removed from the live presets.
  `test/set-bonus.test.ts` lists the set-bonus diff exactly
  (fixture and real data) and checks every other byte. If a change is meant to alter the output, it is a decision
  for the owner, and the hashes are updated in the same change with the reason.
- `test/engine.test.ts` covers one failing file next to working ones, `versions.json`, the safe
  math, and that nothing in this package runs text as code.
- `test/v2.test.ts` covers the config schema and migrations, the build steps and references,
  each style, base/enhanced pairs against the editor preview, and real data in every style
  (same bytes twice, decoder round trip, and every tooltip equal to the editor preview).

## Configurable files

A project (one partner app or site) has a config with up to three files. The config is checked
with the strict schema from `@clarity/export/config`:

```ts
import { configSchema, migrateConfig } from '@clarity/export/config';
import { compile, fileUrls } from '@clarity/export';

const config = migrateConfig(storedJson); // older schemas are brought up to date, then checked
const file = config.files[0];
const plan = compile(input, file, { catalog, identical });
// One URL, or one per language (`fileUrls` lists them in the order of `plan.outputs`; a legacy
// preset has no `outputs`, only `bytes`).
const outputs = plan.outputs ?? [{ bytes: plan.bytes }];
fileUrls(config.id, file).forEach((url, i) => write(url.path, outputs[i].bytes));
```

- **`configSchema`** refuses unknown keys everywhere, ids that are not path-safe (2 to 32 of
  a-z, 0-9, and -, starting with a letter; not `index`, `changelog`, `api`, `assets`,
  `well-known`, or `v` + digits), more than 3 files or 6 URLs per project, strings over 64
  characters or with control characters, and `keep` in the text shape.
- **`migrateConfig(stored)`** applies schema migrations, upgrades saved configurable files
  and their retained snapshots from format version 1 to 2, maps old item key choices to
  `parentHash` and `parentItem`, and discards the old frame switch before validating. The
  project schema stays at 1. Legacy presets keep format version 1 and their existing URLs.
- **`immutableChanges(previous, next)`** lists what a save may not change: the project id, file
  uids the server did not assign, and the retained old URLs.
- **`unknownCategories(config, ids)`** lists category ids the catalog does not have (a notice,
  never a failure).

### What a file can choose

- **Data**: item categories, sandbox perks per item category (a sandbox perk belongs to the
  category of the item it is a perk of), languages, and keys. Shared frame hashes are included
  when their category is selected. Active files omit tooltips equal to Bungie's own text.
  Keys include `name`, `parentHash` and `parentItem` (the game hash and display name of the
  item that carries the perk), `category` (the
  category id), `edited` (`edited.<lang>.at`, when the text was last edited), `editedBy`
  (`edited.<lang>.by`, the editor's name), and `references` (enables both association lists in
  the file). A new file has `name` and `edited`.
- **Language files** (`data.languageFiles`): `combined` (the default) writes one file with every
  chosen language at `<project>/v2/<file>.json`; `perLanguage` writes one file per language at
  `<project>/v2/<file>/<lang>.json`. A per-language file is complete: a perk without text in that
  language, or whose translation is more than 90 days behind its English text, carries the
  English text under that language and `edited.en` instead of `edited.<lang>`. A file counts
  once toward the 3 files and the 6 URL slots, whatever its languages. Removing languages keeps
  their URLs updating from data for three calendar months, then deletes them. Each removal save
  creates one retained entry, counting toward the two retained entries per file and six slots per
  project. Re-adding a language before expiry reclaims its URL. At a limit, the Worker returns
  HTTP 409 with typed `RetainedConfirmation` details naming the oldest eligible kept entries'
  URLs. Retry the same revision and config with `confirmDelete: details.deletions` to delete
  those URLs and save; cancellation writes nothing. Format-switch, rename, and file-removal
  entries follow the same update, expiry-deletion, and confirmed-eviction rule.
  A shared language folder belongs to one file uid; its active and retained subsets have distinct URLs.
  If that uid reclaims only some URLs from a format-switch, rename, or removal entry,
  the remaining URLs keep their original update deadline and are then deleted. Reclaiming one URL never ends another URL as a side effect.
- **Shape**: `lines` (parts with symbols, styles, links, and notes) or `text` (one string per
  language).
- **Symbols**: the 16 game symbols, arrow, and enhanced arrow can be kept in the lines shape, dropped,
  or replaced with one string (`text`). Bold, Exotic, PvE, PvP, and element text can keep their
  style, lose it, or wrap the underlying text with `before` and `after`. Optional
  `format.pvpBrackets` changes the opening and closing brackets of bracketed PvP text.
  Use `open` and `close` to replace the brackets, empty strings to remove them, and `before`
  and `after` to add text just outside them. A leading enhanced arrow is passed over.
  A symbol the file does not name is dropped and listed in a notice, so a symbol added later
  never appears in a file until its owner chooses it. Titles are kept, dropped, or written
  inline; links are kept, dropped, or written with a pattern such as `[text](<url>)`; blank-line
  spacers are kept or dropped.
- **Style**: `structured`, `markdown`, and `plain` seed a new file. Markdown starts with
  angle-bracketed link addresses and italic element text. Set the element-text wrapper to
  `<u>…</u>` for HTML-capable renderers or `__…__` for Discord underline. Older Discord files
  load as Markdown and keep their configured rules. Legacy presets take no choices.

### How a file is built (`compile`)

1. **Resolve** every chosen tooltip with the whole database, exactly as the editor preview
   does: imports, variables, math, titles, and base/enhanced pairs `{{base}{enhanced}}` (an
   enhanced perk shows the second part, every other perk the first). Leaving a tooltip out never
   breaks another one that imports it.
2. **Rows**: categories, sandbox perks, frame aliases, Bungie-identical text, languages. Always
   left out: hashes below 50, an empty English text, and a tooltip with nothing visible.
   A tooltip with no catalog item is left out and listed in a notice.
3. **Keys**: only the chosen ones.
4. **Associations**: `buildsOn` and `references` keep targets present in the same file, in authored order.
5. **Symbols**, as chosen above. Tables (retired, none in today's data) are not written.
6. **Encoding** (format v2, below): one output, or one per language.
7. **Bytes**: minified JSON, after checking that every reference resolves.

Legacy presets skip steps 3, 5, and 6 and build exactly as before. They refuse base/enhanced
pairs until the owner decides what the old files show for them.

### Format v2

```json
{
  "format": 2,
  "shape": "lines",
  "languages": ["en"],
  "descriptions": [
    {
      "en": [
        {
          "parts": [
            { "text": "Picking up " },
            { "symbol": "heavy" },
            { "text": " ammo grants a bonus." }
          ]
        }
      ]
    },
    { "en": [{ "parts": [{ "text": "Heavy ammo comes from purple bricks." }] }] },
    { "en": [{ "parts": [{ "text": "Picking up ammo reloads the weapon from reserves." }] }] }
  ],
  "perks": {
    "123": {
      "name": "Perk",
      "category": "exotic-weapon-trait",
      "edited": { "en": { "at": "2026-01-01T19:29:14.769Z" } },
      "buildsOn": [124],
      "references": [125],
      "description": 0
    },
    "124": { "name": "Heavy ammo", "description": 1 },
    "125": { "name": "Ammo pickup", "description": 2 }
  }
}
```

The header names the format, the shape, and the languages the file holds. Each distinct
description is stored once in `descriptions`; a perk points at its one by index `description`.
An alias, a sandbox perk, or any tooltip with the same text shares that one entry. In the lines
shape a description is a list of lines; a line is `{ "spacer": true }` or `{ "parts": [...] }`
with an optional `style`. A part is one of: `{ "symbol": "heavy" }` (the 16 game symbols, `arrow`, and
`enhancedArrow`), or `{ "text": "..." }` with an optional
`style` (`bold`, `exotic`, `pve`, `pvp`), `element` (`"solar"`, tagged element text), `link`
(a URL), or `note` (the hover explanation, itself a list of lines). To get the older per-hash
shape (`{ "123": { "hash": 123, "name": "Perk", "descriptions": { ... } } }`), copy
`decoder/decode-v2.mjs` into your app.

```js
import { decodeV2 } from './decode-v2.mjs';
const perks = decodeV2(await (await fetch(url)).json(), { source: 'published-reference' });
```

Show `buildsOn` under **Builds on:** for context and `references` under **References:** for
further reading. Render one level and keep the order of each list. For an explicitly pinned older
published file, call `decodeV2(file, { source: 'published-legacy' })` to read old symbol parts.
Its `references` list still points to further reading. The `published-reference` source option
reads either published symbol vocabulary from the response itself, so it works with live Reference
URLs that temporarily carry old bytes. Without a source option, the decoder expects current fields.

Apps can poll `/<project>/index.json` (`projectIndex`), about 1 KB, which lists one entry per URL:
`id`, `format`, `path`, `languages`, `sha256`, `bytes`, `updatedAt`, `status` (`current`;
`stale`: the last build failed and the previous bytes stay; `frozen`: a retained URL that stopped
updating), and `updatesUntil` on a retained old URL. An app finds its entry by file id and
language, taking the one without `updatesUntil` (after a switch between one combined file and one
file per language, the retained old URLs keep the same id and languages). A removed language has
only its retained entry with `updatesUntil` until it expires. The app downloads only when
that URL's sha256 changes. Languages describe the served bytes, including carried files. All kept
URL entries have `updatesUntil` while updating and disappear after expiry or confirmed
deletion. Legacy files list all 13 languages.

## Building the site and the old URLs

Two Node scripts, bundled into `dist/` and installed as `.exports/` on the `converter` branch
(`INSTALL.md`), run in the workflows in `workflows/` (spec section 3):

- **`legacy-job.mjs run`** builds the seven old-URL files from the current `converter` head, keeps
  a failed or frozen file's old bytes from `live`, bumps `versions.json`, pushes `live` (only when
  the input is newer than the last deploy and `live` did not move), and writes the publish pin to
  `export-pins` in two phases (`pending/<pinId>.json`, then `pins/<liveCommit>.json` and
  `pins/latest.json`). It promotes a landed pending pin at its start. `legacy-job.mjs vocab`
  captures the vocabulary baseline (`exports/legacy-vocab.json`) that freezes a file on a breaking
  change.
- **`build-site.mjs locate`** finds the served Pages deployment (or zero deployments: bootstrap);
  **`build-site.mjs build`** builds every project from the effective pin into a folder: each file
  in a killable child process (20 s, two at a time, 10 min budget, nothing new after 8 min, least
  recently built first), legacy-preset files copied from `live` at the pin, failed or skipped files
  carried from the served deployment (sha256-checked), plus `_headers`, `<project>/index.json`,
  `changelog.json`, and `_build/` (manifest, status, notices, and the preview snapshot). The
  workflow then deploys the folder in one Pages deployment.

`test/site/` runs every case through these scripts against local bare repositories and a
simulated Pages project (no network).

Deploy kept-language support in this order: install the matching `.exports/` engine and scripts,
run the legacy job successfully so its publish pin advances to that engine, and only then deploy
the Worker that can save kept-language entries. An older pinned config schema cannot read those
entries; that project's URLs would be carried without updating until the pin advances. See the
[kept-language rollout precondition](INSTALL.md#kept-language-rollout-precondition).

Custom style files may set `data.includeShowcase: true` to add one built-in
formatting example under the reserved item id `-1` (outside Bungie's unsigned
item-hash space). The optional field defaults to off when absent; legacy presets
never accept it. The example is English in every selected language, uses the
file's formatting rules, and carries only `name`, `buildsOn`, and `references`
among the keys (when chosen; it has no item, category, or edit history). The two
lists follow the same rules as those of any other perk. The text and the lists
are those of the published Feature showcase tooltip (`showcase` in
`liveDescriptions.json`); without one, the built-in text is used, with no lists.
The Exports preview starts with this example; its inclusion in downloaded files
is a separate opt-in. Engine changes reach production through export pins.
