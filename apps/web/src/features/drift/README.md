# Bungie drift

The page compares each saved canonical tooltip's `bungieSnapshot` (the game's name and
description when the English was last saved or reviewed) with the current generator manifest.
A changed name means Bungie replaced or renamed the perk: those rows come first, with a link to
another entry that already has the new name in the same category. Snapshots from before names
were stored compare the description only.

On such a row a maintainer can **join** the renamed perk into the entry that has its name
(`GroupJoinControl.tsx`). The server answers with both texts for each pair of perks, the enhanced
versions included, and one save puts the perk in the group, archives its old file, and takes it out
of the group it was in. The entry's text wins in every language. The perk's published row stays
until the entry is published from Review, which lists it for that. "Remove from group" undoes a
join: the perk gets a copy of the entry's text, and its old text is in its History.

Maintainers also see **Changed groups** first: grouped perks that no longer fit their
group (`groupDrift.ts`), each with "Remove from group". Such a perk only leaves its own group.
Nothing is saved, and its published row keeps following the group's main entry until it publishes
its own text. A changed name or description alone does not count while the perk's full list of
sandbox perks is the same as the main entry's.

An editor entry has one row: its enhanced versions share it, and aliases and group members are
excluded. Custom tooltips without manifest facts are excluded too. Tooltips with English text
and no stored name or description are counted above the list; `scripts/bungie-baseline` fills
them in once.

Maintainers, editors and trial editors can mark a row reviewed. The save opens the shared save
review with only `bungieSnapshot` replaced on each changed tooltip of the entry, never a local
draft or new language timestamps. Shared validation and conflict resolution apply.
Unrelated local drafts are neither submitted nor cleared. Snapshot-only changes
are not publishable. Normal English edits also create snapshots; translation-only
saves do not.

For maintainers the title line also says whether the generator's item list matches Bungie's
live version (`ItemListLine.tsx`, Worker route `/generator/refresh`). The Worker checks every
hour and starts the generator's `v2-refresh.yml` when the versions differ, at most four times in
any 24 hours (the next try 1, 3, and 6 hours after the last). Refresh now ignores that limit, and
the line says when the next try is. After a run that worked, a list that is behind again waits
for that next try, and is not a failure. On Wednesday at 04:00 UTC it also starts it for an
unchanged version, because Bungie can replace an icon without a new one. The other game-data copies are refreshed with `npm run refresh:game-data` (scripts/release-day/refresh.mjs).

Pure selectors are in `packages/core/src/status`. Run the root test command with
`packages/core/src/status/status.test.ts` and this folder's tests.
