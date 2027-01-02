# Web app

The v2 browser app uses React 18, strict TypeScript, Vite, HashRouter, Zustand, and SCSS modules.
It loads the generator's `v2/templates/v2` catalog and the authored
`Live-Clarity-Database/editor-data-bundle/bundle.json`, validating all responses.

From the repository root, run `npm ci`, then `npm run dev`.
Open http://localhost:5173/. Run `npm run build` for a production build.
The web output is `apps/web/dist`. Vite uses relative asset URLs (`base: './'`) so it can
be hosted below a GitHub Pages repository path.

- `src/App.tsx`: routes; use router links to preserve browser back/forward history.
- `src/features/`: one folder for each feature. Empty folders reserve later work.
- `src/features/navigation/`: one compact layout with category/tooltip dropdowns at the
  top of the sidebar, name/hash search, alias resolution, and history-aware navigation.
  Categories are grouped by their registry group and order. Workspace navigation
  is a secondary dropdown. Shift+Scroll steps anywhere in the app, including
  inside editors, matching the original site. Unmodified wheel/arrow stepping
  also works on the Tooltip dropdown; ordinary page/editor scrolling is untouched.
  Stepping stays inside the selected category and stops at either end (no wrap,
  no category crossing). If the current tooltip is not in the filtered category,
  choose a tooltip explicitly before stepping.
  Explicit selections push history;
  stepping replaces immediately and commits one entry after a second idle.
  Shared exotic perks display owner names from the item catalog or the generator's
  optional `ownerNames` metadata. Older catalogs and missing or blank names fall
  back to hashes; these display-only names are never published as tooltip data.
  The sidebar shows the active workspace's tooltip, Compendium category, or pending-change
  queue. Phone Browse owns interaction until Close/Escape; workspace shortcuts are suspended,
  while native save/conflict dialogs retain their own keyboard handling.
- `src/ui/`: shared components and base styles.
- `src/services/`: generator, authored bundle, worker API, and native IndexedDB access.
- `src/stores/`: loaded data and per-tooltip `{base,next}` drafts. Draft recovery
  completes before editing. Failed recovery blocks editing; failed writes keep
  edits in memory and show a persistent retry warning. Wait for "Saving local
  drafts" to disappear before closing. Discard removes only the chosen tooltip's draft.
  Atomic compare-before-write prevents a second tab from silently overwriting
  drafts changed elsewhere; retain both tabs if that warning appears.
- `src/features/tooltip/`: selected language, base and all enhanced variants,
  editor/preview composition. Enhanced and sandbox URLs replace to the base route.
  Generic `aliases.json` also redirects same-name weapon frames to their canonical
  tooltip. Frame groups have one editor (no separate enhanced text), one navigation
  entry in the canonical member's category and a small `×N` member count.
  Imports by any alias hash use canonical text, including current drafts. Recovered
  drafts for former member hashes appear as explicit conflicts in navigation:
  open the shared tooltip, copy the text to keep, then discard the old draft.
  They are never applied automatically or silently dropped.
- `src/data/`: original SCSS theme variables and mixins, copied from legacy.
- `src/assets/`: the original DestinySymbols font.

## Editor and preview

`#/globals` lists variable/title definitions and distinct-tooltip usage counts, including
references in reusable exports and local titles. Detail links carry the language, variant,
and original line number; the editor selects and scrolls to that source line. Counts update
with local drafts. Reserved tooltips 2 and 3 also show their total usage count.

Each tooltip variant has an ordered associated-tooltip picker (name/hash search, including
verbs and alias hashes). Editors, trial editors and maintainers may add/remove/reorder
entries; these edits use the same persistent draft and save flow as text. Aliases resolve
to canonical hashes, self/duplicate additions are excluded. Previews show compact
expandable associated entries with navigation links; nested associations are not expanded
recursively.

`features/editor` exports `<ClarityEditor value lang onChange globals readOnly? />`.
`features/preview` exports `<TooltipPreview text lang name icon? categoryLabel? globals />`.
Both accept raw `text[lang].text` and the core `MarkupGlobals` shape:
`{ variables, titles, imports?, type? }`. Provide selected-language raw text for
all tooltips in `imports` (keyed by hash; hash 1 contains global exports) and
the category's `legacyType` as `type`. No component fetches data.
The core parser drives validation and rendering; title popovers work by hover
and keyboard focus. Retired weapon-specific blocks display all sections as ordinary headings.

CodeMirror has native `spellcheck="true"` and a BCP-47 `lang` on its editable
content (Chinese `zh-chs`/`zh-cht` map to `zh-Hans`/`zh-Hant`). Native underlines
require spelling enabled and the corresponding browser dictionary installed;
the application cannot install or force a dictionary. Right-click a misspelling
for native suggestions. Ctrl/Cmd+Z undoes.

Editor keys (the markup help and the status bar hints read them from
`features/editor/help/reference.ts`):

| Keys | Does |
|---|---|
| F1 | Markup help on the markup under the caret (over the Ctrl+Space menu: on its highlighted option); F1 or Esc closes |
| Ctrl/Cmd+Space | Suggest markup here; again for the next category |
| Tab, Shift+Tab | Next, previous snippet blank (a bare Tab does nothing; Esc, then Tab leaves the editor) |
| Alt+Enter | Open the caret's tag |
| Ctrl/Cmd+/ | Comment the line |
| Ctrl/Cmd+F, Ctrl/Cmd+H | Find, replace |
| F12, Ctrl/Cmd+Click | Go to definition |
| Ctrl/Cmd+K Ctrl/Cmd+I | Peek at contents |
| F8, Shift+F8 | Next, previous conflict |
| Ctrl/Cmd+Shift+. | Raw markup on, off |
| Ctrl/Cmd+. | Markup row on, off |
| Alt+P | Show the preview |
| Ctrl/Cmd+K D | Changes since the last save |

Changing to an externally supplied document clears undo history, preventing
undo from restoring a different tooltip or language.

## Draft loader

Agents write first drafts for empty tooltips from their Compendium matches, in the owner's
style. When an empty English tooltip has one, editors and maintainers (not trial editors or
translators) see **Load draft…** in the editor's pane header. Its popover renders the draft
like the preview, links its Compendium source, says when the draft was written, and says when
the source text changed after that. **Load draft** puts the text and any new references
in the editor as one undoable edit. Discard, the leave guard, and Save work as usual.
The control hides once the tooltip has text.

A **draft update** is a draft for a tooltip that already has text. The same control offers it
while the saved English is exactly the text it was written for, and its popover says why the text
changed. It loads as changes against the text as it is now, each to keep or reject as in Draft with
AI, and Save waits until all are decided. Rejecting every change also removes the associations the
draft added (ones edited since stay) and takes the entry off this account's worklist, on every
device: the browser keeps the list (`clarity-rejected-drafts:v1:<user id>` in localStorage, so it
works offline and signed out) and exchanges single additions and removals with the Worker
(`/worklists/rejected-drafts`) on load, on focus, and after each change. Decisions and notes go to
the AI proposal archive; the browser keeps them (IndexedDB, `ai-archive:user:<id>:…`) until the
Worker has them. The worklists show these entries as "Draft updates · <category>".

**Review changes → Drafts** (editors and maintainers) lists every draft at once: Numbers only,
Durations only (it adds, removes, or changes how long something lasts, such as "for 10 seconds"),
Prismatic copies (it only leaves parts of its `copyOf` text out), Small edits (up to six changed words
or signs), Larger edits, Needs your call (it has a `question`, or its note says "Owner:"), and New
texts. The group comes from the draft's two texts each time, never from a stored label. An element tag
or symbol that is only added does not count, but the row names it, and a duration never counts as
changed words. A condition, a cooldown, or an interval ("after sprinting for 2 seconds") is no duration
(`durations.ts`). **Accept**
leaves the same local draft as loading it in the editor and keeping every change, and **Reject** does
what rejecting every change does; a rejected first draft goes on the same list, and its record has one
change, the whole text (its `guideSha` is all zeros: a first draft names its style guide by version only).
**Note** (N, the archive's owner only) is the note on the whole draft, the same one as in the editor. It
stays in this browser (`draftNotes.ts`) and goes along with the draft's record: at once with a rejection,
with the save for an accepted draft. If other text is saved instead, the note goes with that text once
Drafts is open, and each change counts as kept if its lines are in there. A note written after the rejection
makes a new record of the same draft. Of the records with the same tooltip and `proposed` text, the newest
one gives the decision and the note on the draft; the notes inside `changes` count from every one of them
(the newest on each change), because a later record can lack them. Taking a rejection back sends nothing. **Rejected** in
the group filter lists what this account rejected, and takes one back into the list. Undo (U) and Redo (Y)
go over all of these steps, also after a reload. A draft whose saved
text changed since leaves the list, and one with an own unsaved edit opens in the editor. **Save N**
opens the normal save window, and Saved then offers to include the ones that were saved.

Drafts live on the `editor-drafts` branch of `Database-Clarity/Live-Clarity-Database` (no
workflow runs there), read from raw.githubusercontent.com:

- `index.json`: `{ "schemaVersion": 1, "hashes": [<tooltip hash>, ...], "updates": [...], "dates": {...} }`.
  `hashes` are the empty tooltips that have a draft. `updates` (optional) are the tooltips with
  text that have one: `{ hash, basedOnSha, createdAt }`, with the git blob SHA-1 of the draft's
  `basedOn` (UTF-8) and the draft's own `createdAt`. A tooltip is in one list only. `dates`
  (optional) has the `createdAt` of each first draft by hash. Read once per session, 1.5 s after a
  draftable tooltip opens.
- `all.json`: `{ "schemaVersion": 1, "drafts": [...] }`, a copy of every single file for Review.
  Each entry is checked against the index; where it differs or is missing, Review reads the single
  file. **After every change of a single file, run `node scripts/drafting/combine.mjs <checkout>`**
  and commit `all.json` and `index.json` with it: without that, Review makes one request per changed
  draft.
- `drafts/<hash>.json`, one per tooltip, read only when that tooltip stays open 250 ms:

  | Field | Meaning |
  | --- | --- |
  | `schemaVersion` | `1` |
  | `hash` | The tooltip hash (canonical, as in the bundle); must match the file name. |
  | `english` | The draft's English Clarity markup. |
  | `references` | Optional ordered list of `{ hash, kind }` with unique hashes. Kinds are `key-context` and `related`. Older numeric hashes or entries without a kind read as Related. |
  | `sourceCommit` | The Compendium-data commit the source was read from (provenance). |
  | `source` | `{ tab, gid, range, text }`: tab name, sheet gid, A1 range (`C12`, `C12:E14`, or several joined by `, `), and the source's text when drafted. |
  | `styleGuide` | The owner style guide's version. |
  | `createdAt` | ISO date-time with offset. |
  | `model` | The model that wrote it. |
  | `basedOn` | Draft update only: the saved English it was written for, exactly. |
  | `mismatchNote` | Draft update only: what was mismatched and why the text changed (up to 1000 characters). |
  | `styleGuideSha` | Draft update only: the git blob SHA-1 of `ai/style-guide.md`. |
  | `copyOf` | First draft only, optional: `{ hash, text }`, the normal version of a Prismatic item and its text that this draft shortens. Review compares the draft with it. |
  | `question` | Optional, on any draft: what the writer asks the owner to decide, in one plain sentence (up to 1000 characters). It is shown as written. |

  A draft update has all three of its fields, and an `english` that differs from `basedOn`. Keep
  both texts under 8 KB: the archive refuses longer ones. An enhanced version that only repeats its
  base's text has no editor of its own: draft its base instead.

`source.text` is the fingerprint: the plain text of the non-blank `compendium.json` grid cells
inside `range` on tab `gid`, row by row and left to right (a merged cell once, at its
top-left), joined by newlines. The popover compares it with the same text of the current
Compendium, ignoring whitespace differences.

An entry with no Compendium row is drafted from its in-game description: `source.tab` is
`Manifest` (`gid` `0` and `range` `A1` are placeholders), and `source.text` is that description.
The popover says so without a sheet link, and compares the text with the description the page
shows; while that is unavailable, it reports no change.

A missing or invalid file, a hash mismatch, or a failed request shows nothing. `test/fixtures/editor-drafts` is a local example;
`test/draft-loader-browser.mjs` runs the render matrix and flows against it.

## Compendium tracking

`#/compendium` lists linked tooltips whose source text or styling changed, newest
first, with a navigation count badge. The Unlinked list supports incremental linking.
The tooltip's Compendium panel suggests exact name matches, lets editors choose a
tab and row, and remembers the tab per category. Linking/unlinking is a local draft.
Tab names containing the whole word `OLD` in uppercase are excluded ("OLD Perks"); lowercase, mixed-case and
embedded names such as "GOLD" remain.

The panel preserves source run colors, font sizes, emphasis and safe links. Inline
word changes and style-only changes are distinct; hover, focus or tap a dotted style
change to inspect both styles. A toggle shows snapshot/current cells side-by-side.
Editor+ **Mark as reviewed** saves only the current snapshot through the normal
review flow; save or discard an existing draft first. English saves refresh linked
snapshots; translation-only saves do not.

Source age and manual refresh progress are shown on the Compendium page. The save
summary offers refresh when linked data is over one hour old. Refreshes are authorized
by the Worker and run in the separate public Compendium-data repository; failed runs
are explicit and unchanged successful runs finish without requiring a data commit.

`#/compendium` is the review queue: it lists only the entries that need a person
(a proposal to confirm, candidates, no candidate, or changed evidence), grouped by
category, with the detail and one action bar beside it. Confident matches are counted
and shown automatically, not listed. Confirm creates a local link draft (not a save);
Skip and Not needed stay in this browser. `#/compendium/review` redirects to the tab.
The dev-only review-guidance endpoint below still stores the owner's category guidance
that the matching decisions read; its editing UI is gone. During Vite
development, examples and comments autosave to the
gitignored `apps/web/review-guidance.json` so agents can read them without export,
including comments entered on a phone using the same server. Disk status and
conflicts are explicit; localStorage and Export backup protect local-only edits.
Disk conflicts pause disk writes, not typing; reload deliberately discards the browser
copy only after confirmation. Export first to preserve conflicting notes.
This dev-only endpoint is absent from production/preview and never saves
Tooltip data. See `features/compendium/README.md` for persistence and the later
agent-proposal/category-approval stages.

The selected entry (`hash`), `show`, `q`, and `group` live in the route: selecting replaces
history, arriving from the Editor pane pushes (Back returns to the editor), and Undo restores
the pre-decision entry. After a decision the tab pauses (default 0.6 s, set in the action bar;
Esc stays) before the next open entry; decision keys are ignored during the pause.

## Worker connection

Set `VITE_API_URL` in `apps/web/.env.local` to the worker origin before starting Vite.
Without it, the app is explicitly read-only (existing drafts remain recoverable).
Sign-in starts at `/auth/login` on `VITE_SIGN_IN_URL` when it is set, else on `VITE_API_URL`.
Production builds set `VITE_API_URL=https://api.d2clarity.com` and
`VITE_SIGN_IN_URL=https://auth.control.d2clarity.com`. The worker returns to
`#/auth/callback?session=…`. The callback immediately removes the token from the URL,
keeps it in tab-scoped sessionStorage (survives reload, not tab closure), and sends
it as `Authorization: Bearer …` on `/me` and `/save`. Sign out clears that session.
A signed-out user or an account without a role is read-only. Translators can edit only
their assigned languages; other languages remain visible but read-only. Trial users
may edit but cannot push live. Shared role helpers live in `features/auth/permissions.ts`;
server authorization remains authoritative.

## Saving and conflicts

The sidebar's **Review and save drafts** opens a modal before any `/save` request.
It lists every changed tooltip with per-language word diffs and an optional commit
message. Core validation runs against the prospective save (including simultaneous
global changes and canonicalized alias imports), not unrelated unsaved drafts.
Empty English descriptions and parser/import errors block saving; unknown
variables/titles are warnings. Declaration-only global tooltips (reserved hashes 0-3)
do not require an English description. The editor underlines issues and lists them
under Markup help; the save summary lists issues from every stored language.

Enrichers in `services/save/enrichers/` run sequentially just before the request.
Changed languages receive the signed-in login and save timestamp; changed translations
record the current English revision. English changes leave translations untouched.
Bungie/Compendium snapshots refresh only on English edits or an explicit editor+
Mark reviewed action; translation-only saves do not refresh either snapshot.
An enrichment failure stops the request and leaves all local drafts intact.

A 409 opens a field-by-field base/theirs/mine dialog. Choose either version or edit
merged text (other fields use validated JSON), then review again. Automatic merges
of other languages and association sets survive resolution. Resubmission uses the
returned head as base. Retryable branch races and API failures are explicit; drafts
are removed only after a validated successful response, never on a conflict.

Feature actions that save one tooltip without unrelated drafts call
`reviewSaveChanges([{hash, base, next}])` from `services/save/state.ts`.
The shared UI performs validation, enrichment, review, and conflict resolution and
updates the in-memory bundle on success. Existing unrelated drafts stay intact.
`replaceDraft(base, next)` in `services/save/drafts.ts` loads a full-tooltip restore
as a persisted draft while preserving its original dirty base.
`ui/diff` exports `WordDiff({before,after})` and `diffWords(before,after)` for other
feature views. `apiRequest(path, init?)` provides an authenticated raw response;
feature services must validate its body and handle non-success statuses.

Run root `npm test` for catalog/history/draft/API tests, including actual IndexedDB
transactions via fake-indexeddb. Put component styles in `*.module.scss` and shared
domain logic in `packages/core`.

## Vite config loading

Development and build use Vite's module runner for configuration loading. The local guidance
middleware shares the core Compendium link schema; `@clarity/core` exports TypeScript sources,
so the default bundled config's externalized Node import cannot resolve its `.js` source imports.
The runner transpiles linked workspace modules without duplicating the schema or emitting core files.

