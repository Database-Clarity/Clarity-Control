# Review saved changes

`#/review` compares each canonical saved tooltip's core `publishableHash` with
the bundle's pushed marker. Local drafts and metadata-only edits do not count.
Categories follow registry order; enhanced tooltips with their own authored text
remain separate review items. The page is a triage like the Compendium queue (spec
`.agents/reports/review-design/spec.md`). The left column (`ReviewQueue`, a fixed-height virtual
list) groups the changes by category with counts, a checkbox per row and per group (the publish
selection), the row's word, and an editor link on every row. Migration leftovers (marker-only) are
one quiet "Show" line outside the counts and the list; shown, they are one collapsed group that
never takes part in a group tick. Find matches name, category, and hash; the kind select filters
by word, and "Include all N" ticks the publishable rows a filter shows.

Each pending global is one ordinary row (`globalsPending.ts`) with its own tick, published by id and digest. A negative number
stands in for its tooltip hash within the tab. A new global that a chosen text uses publishes along.

Some changes can only publish together. Publish then names everything that is still needed at once,
also what those changes need in turn, with one button that includes exactly those and opens the
groups they are in. A needed change that cannot be included is named with its reason instead.
Search and filters stay; if they hide included rows after that press, the same line says so.

Row words (`kinds.ts`): New, Removed, Restored, On hold, and Leftover are known locally. Text
changed, No visible change, and Links changed come from the published text (`published.ts`): it is
loaded once in the background for every published change (a few `GET /history/:hash?live=1` at a
time; never-published rows send none), kept in memory and on the device in IndexedDB keyed by hash
and pushed marker, and classified in the rendered-diff worker (Base and Enhanced). A row whose
published text failed or is still loading has no word, never a guess. For editors and maintainers
both steps also run ahead of the first visit (`readAhead.ts`): once the page has not changed for two
seconds, a few rows per idle turn, paused by any input, and ended by newer data. The page asks for
whatever is missing. Row switches need no request; only the open change asks who saved it (its line
is reserved).

The detail leads with one sentence, then only the evidence the kind needs (the changed rendered
lines, old beside new; Base and Enhanced side by side only when they differ; the plain text for new,
removed, and restored tooltips). `Evidence` lays it out, in Saved, Drafts, and Batches alike: in a wide
pane (60rem) the Compendium cell stands beside the text, in a narrower one below it. Its column stays
empty for a change without a cell, so nothing moves from one change to the next.
With changed or new English, `CompendiumCause` shows the linked Compendium cell: the published and the
saved copy compared, the saved copy alone when no older one is stored, or that both are the same (below
the text, this is one closed line). It reads only stored copies, and translators do not see it.
Raw markup (R, remembered per device) shows the changed source lines. The bar: Include (Enter or
Space; Remove when included) moves to the next change after the Compendium's auto-advance pause (Esc stays), Skip (S), Undo (U),
Redo (Y; Ctrl+Z, Ctrl+Shift+Z, and Ctrl+Y work too), which another choice ends,
and "Restore live text as draft" (a confirm; nothing is saved or published). Up/Down, the list's
own keys, and the phone's ‹ › walk the shown rows without wrapping; P publishes; / finds.

Inclusions survive navigation and reloads in the same tab for the same account with publish
access. A tick is tied to the row's saved digest and drops if that version changes or the row
leaves the queue. Only still-pending, publishable hashes outside a running publish are submitted
(`publishSelection`).
Editors and maintainers may push any number at once (the Worker reads them in batches). "Publish N"
first opens a confirmation listing every tooltip going live with its word and a count by kind (Enter confirms, Esc cancels; a held key or a
double-click cannot confirm twice). The request includes the
reviewed content digests; a newer saved version causes a 409 rather than silently
publishing unreviewed content. Successful responses update the local marker view
only; the bundle is deliberately not reloaded after a push, because bundle generation
and CDN caching lag and a reload would resurrect pre-save text. Manual refreshes also
keep this tab's saved tooltips on top of a stale fetched bundle (`stores/savedOverlay.ts`)
until it catches up or 15 minutes pass; a full page reload in a stale window still shows
the CDN copy, and the server's 409 protects live data.
Tooltips with no generator entry that are not custom are listed as unpublishable
(the Worker would 422) and cannot be selected.

For maintainers, the publish activity also names app files that did not build, one line per reason
(`outputFailures.ts`, from the Worker's `GET /outputs/status`): which files, since when, why, whether
it is tried again, and the run. It is read again every five minutes (every minute while a retry runs),
goes once the files are built, and is forgotten when the account or its role changes.

Acknowledgments and the submission lock live in review-specific tab memory, outside
the route's loading/unmount lifecycle. There is at most one acknowledged digest per
tooltip, paired with its pre-push bundle marker. It applies only while that marker
is unchanged; a caught-up or different marker, or removal of the tooltip, retires it.
Changed saved text is still compared by digest and becomes pending. A full page
reload clears this memory; no cross-session persistence is promised. The latest
success/error notice survives route remounts until the next attempt or account/role
change. Server acknowledgments remain valid across account changes. Inclusions, Undo, and Redo reset
when the account or publish access changes. An outstanding request keeps its lock until settlement.
Hashing aborts submission
if the page unmounts, identity changes, or saved data is replaced before the request.
A bundle refresh error (manual refresh) is reported by the data-loading shell, separately
from a publish failure; retrying data loading restores the acknowledged review view.

`GET /history/:hash?live=1` supplies the exact last pushed authored snapshot.
The worker commits `live/tooltips/<hash>.json` with `live/pushed.json`, using the
same immutable data version exported to the target branch. A save between export
and marker recording cannot contaminate the diff. Pre-snapshot markers are recovered
by finding a historical tooltip with the same publishable digest (up to 300 commits);
failure is explicit, never a comparison against guessed text.

The comparison is authored pushed text, before export-time translation fallback.
No live marker means no recorded live baseline, not proof that the legacy database
never contained that hash. Partial live-write failures retain the worker's explicit
error details and must not be interpreted as "nothing was published."

## Translators

A translator (managers included) sees the same page with one row per tooltip or global and assigned
language (`lanes.ts`), while the Worker offers `translationPublish` in `/me`. Without it there is no entry and
nothing changes. A bundle without `translationPublish` is only incomplete: the page says it is checking,
keeps every tick and published row, and asks for the next bundle. The rows, their blocked
reasons, and the signed facts come from the bundle; only their languages are read, so a URL, a key, or
stored state never reaches another row. A tick stands for all of a row's signed facts and belongs to
`<account>/translations`, apart from an editor's ticks. The comparison is the saved text against the
live snapshot: live English, live globals, and live imports.

A confirmed publish is a `PublishOp` with `translations` (the strict scoped body), sent in parts of
the Worker's `partRows`. Two rows of one language that change the same tooltip never go together
(`independentLanes`): the second is listed as left out and reviewed again after the first. A part that
some rows refuse is sent again without them (`resends`), once across tabs and reloads. A translator's
tab ignores whole publishes the account stored as an editor, and an editor's tab the reverse. A removal asks once more in the dialog.

Editors and maintainers fold the rows in `translationPublish.only` (nothing but translations waits)
into one "Show" line like the leftovers; their publish is unchanged. A translation on a migration
leftover is folded too, and returns to the list if its published text shows any other change
(`folds.ts`).

## Publisher mode (flag `VITE_PUBLISHER_ENABLED=1`, OFF by default)

With the flag off nothing below runs and `/push-live` behaves exactly as described above. The flag is
build-time; it is turned on only together with the Worker's `/publish` writes (design step E,
`.agents/reports/actions-publisher-design-v2.md` §2/§3).

- Confirming creates one operation `{opId (ULID), hashes, expected digests, previous markers}` and stores it
  in IndexedDB (`clarity-publisher`, separate from the drafts database) BEFORE the first request. Every
  retry (lost 202, 5xx/offline backoff, reload, another tab) re-sends the same opId and byte-identical
  body; the Worker is idempotent per opId. If the record cannot be stored, nothing is sent.
- Statuses per operation: Sending… (stored, awaiting acceptance) → Queued (202) → Published / Already
  live (`done`/`unchanged`: markers update through the same acknowledgment overlay as before) / Changed
  (`stale`: nothing went live) / Rejected / Failed. A 400 or a pending operation the Worker no longer knows
  asks `/publish/status` or re-sends the same body, never a new opId. 401 pauses until sign-in.
- Polling is one `GET /publish/status?opId=` per pending operation: 4 s for 30 s, 10 s to 3 min, 30 s to 30 min,
  then 60 s; paused while the tab is hidden; tabs share one stream (`polledAt` claims in the store).
- After 3 minutes pending the line becomes Waiting with a Retry button. Automatic recovery needs
  a fresh pending status and 5 minutes without a new bundle or part progress. It targets the first
  unfinished part with a 10-minute cooldown shared by the publish across tabs and reloads.
  Manual Retry remains available every 30 s. Requests that
  other editors queued (`bundle.publishQueue`, informational) appear as one "N publish requests waiting"
  line with Retry.
- Tooltips inside a queued operation show the word "Publishing…" and cannot be selected again. Finished operations
  stay 24 h (they rebuild the acknowledgment overlay after a reload) and can be dismissed.
- Only editors, maintainers, and translators who publish their languages see any of this; the driver
  is inert for other roles.
