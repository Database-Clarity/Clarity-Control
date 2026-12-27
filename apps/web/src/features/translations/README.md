# Translator queue

The Translations tab lists, for one language, every tooltip that still needs work: one dense row per
tooltip (name, category, state), opening the editor in translate mode (`/t/<hash>?lang=<language>`).
Core's `translationStateOf` classifies each translatable tooltip as `missing` (English exists, no saved
translation), `outdated` (known source revision older than the current English) or current;
`translationQueue` is the same rule over a list. Translations without a known `sourceUpdatedAt` count as
current: missing source metadata is deliberately not guessed.

`queue.ts` builds a per-data index once. Never listed: aliases, archived tooltips, tooltips without English
text, set-selector items, and items classified Inactive & Placeholder. Rows are outdated first (largest
English gap first, the same order as before), then missing in finder order (category order, then name), so
a translator works through one category at a time. Categories use the finder's labels.

Shared lines follow English, and only English: a global or an exported line is created, renamed, and
removed in English, and the Worker refuses anything else (`packages/core/src/languageLines.ts`,
`globals/plan.ts`). What is left for a translation is work in this queue (`parity.ts`). A tooltip that
still uses a global or line English removed or renamed, or misses one that English added, is outdated
with the reason `lines` and names it ("#Burn removed in English" in the list, "English no longer uses #Burn" in the banner). Where the removal is published
and the age rule runs, it adds the days left. A rename is named as one only when the published
English had the same words under the old name. An import that English itself still has is
not listed here: it is broken in English first. Globals that a language misses or has fallen behind with have rows of
their own, first in the list, and open on the global's page.

Outdated rows also show the English words added plus removed since the translation's source
revision (a replacement counts twice). Only visible rows load history, after a short scroll
debounce, with two worker jobs at most; leaving view cancels them. History parsing and the exact
word comparison run in workers. Successful counts are cached per device, keyed by hash, source
revision, and current English text; unavailable history has a retry action. `?sort=small` puts
known counts first, ascending, and unknown/missing rows last. The sort is preserved on return.
The displayed order stays fixed as counts arrive: use Refresh order to apply newly learned
sizes. Failed size cells offer their own retry without adding a toolbar row.
Category choices include fully translated categories with a zero work count. Unknown category
URLs stay scoped to zero rather than showing unrelated totals.

State is in the URL: `?lang=` (default: the first available language, never written), `?cat=` (category id),
`?q=` (name, hash, or category; typing is debounced into the URL) and `?state=outdated|missing`. Picking a
language pushes history; filters replace. Translators see only their assigned languages and no coverage;
editors and maintainers see every language plus a coverage table (translated, outdated, missing) that also
picks the language: a side rail when the page has room, otherwise a "Coverage" popover. Its totals
count only the selected category (labelled "<Category> only", otherwise "All categories"); counts are
built once per language for every category, so switching the filter is a lookup. The Outdated and
Missing counts agree with that scope. Maintainers can switch coverage to a dense category ×
language matrix showing translated / outdated / missing, with horizontal scrolling inside the
table on narrow screens. Editors keep the language view. This page does not change saved
translations; only derived counts are cached, and roles are still enforced by the Worker.

The list is virtualized (fixed rows, a bounded DOM window, one tab stop). Up and Down move the selection,
Page Up, Page Down, Home, and End jump, Enter opens it, and Enter in the filter opens the first match. Back
from the editor restores the language, filters, selection, and scroll position for that history entry.

Queue mode: a row (or Enter in the filter) starts a work-through queue of the rows shown, at that
row, on the shared model in `features/queue` (frozen membership, session storage, the queue id in
the history entry's state; the URL is unchanged, and reload, Back, and Forward keep it). The editor's
pane header then shows the shared control: "Translations" (Leave: back to the same view, at the
same row), the position ("12 of 148", a menu of every entry with Rebuild queue), and Previous/Next,
also on Alt+PageUp and Alt+PageDown. An entry is done when its saved translation is current, the
tab's own rule: a saved translation reads "Done · 147 left" at once and Next goes to what followed
it; an entry that falls behind later does not join an open queue (Rebuild queue asks again). Next
on the last entry ends the queue ("End · 2 skipped", Revisit). Previous and Next are plain links,
so the leave guard, drafts, and conflicts apply as for any navigation. Another language, the
finder, or a copied link is an ordinary visit (the control shows the queue paused, with Resume). A
row for an enhanced version with text of its own opens on its base's page with `variant=` (a plain
link would redirect to the base's text).

In translate mode one line above the editor says when the open translation needs updating
(`TranslationBanner`, `pendingState.ts`): behind English, with the changed words once counted, or
published in English. It judges the draft as it would be saved (the save's own stamping, then the
rule above), so it goes while typing and comes back on Discard or undo. The line keeps its height
without a banner and holds "Start from English" while the translation is empty. For shared lines it
says the same as the queue, and "Show" leads to the place in the text (a list when there are several).
It never edits the text: only the translator knows what the sentence needs. When the last use is
gone, the next publish ends the pending removal by itself.

A global's page has the same banner with the same "Still correct" and Undo. The mark is the draft's
`translationRevisions`, as for a tooltip, and goes with the save. The Worker takes it only from
someone who may edit that language, and only for the English that is saved: if English changed after
the page was opened, the save is refused, the data is loaded again, and the banner asks again.

On a non-English tooltip, outdated translations show English changes in the Source panel. A
single toggle switches to current English and remembers the choice locally. Translators do not
see Compendium panels. For other roles the desktop right pane shows English OR the Compendium
under two tabs in the pane's header (English first, remembered per device); the hidden one is not
rendered, so it does no work. Phones keep their one row of panel tabs; there and in the narrow toggle layout the Compendium is rendered only while it is the open view, and its tab's dot shows only then.
Canonical alias redirects preserve a valid requested language, while dropping line and variant
highlights tied to the old route.

Editable translations have an optional, initially collapsed markup toolbar above the editor.
Its open/closed preference is stored locally. Choose an inline format, icon, line style, table,
link or title and insert it at the cursor; inline formats and references wrap selected text, and
tables turn selected lines into rows. Icons and line styles are inserted at the selection's
active end without replacing text. Link URLs and title names are placeholders and must be edited.
The toolbar is absent in read-only views.
To preserve the existing markup grammar, the toolbar declines insertion inside or across existing
tokens, incomplete markup, variables and table boundaries. Link and title labels containing `[`
are also declined because the reference parser would interpret that bracket as part of the target.
Declaration and block boundaries and lines joined or affected by comments, variables or math are
conservatively protected. Plain text in title bodies remains editable with the toolbar. Line styles
are declined when the renderer cannot consume another marker on that line or table row; links are
declined in table cells because the existing renderer cannot preserve their destinations there.
Harmless resolved imports and URL variables do not block unrelated text. Unresolved or structurally
complex expansions, and expansions that change comment boundaries, prevent insertion because
their renderer effects can span other authored lines.
Edit existing markup directly when a toolbar operation is declined.

Outdated order and the red "exported in English" flag use the same strict greater-than-90-day
revision gap as core export, not wall-clock time. Exactly 90 days remains translated.

Run root tests targeting this folder and `packages/core/src/status/status.test.ts`.
For the rendered touch-target and alias regression, run the web Vite server with
`VITE_API_URL` set to a non-production dummy URL and open `/test/translator-phone.html`
at a phone width. The fixture uses synthetic in-memory data and blocks network connections;
the page displays PASS with measured heights or an explicit failure.
