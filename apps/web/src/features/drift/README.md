# Bungie drift

The page compares each saved canonical tooltip's `bungieSnapshot` (the game's name and
description when the English was last saved or reviewed) with the current generator manifest.
A changed name means Bungie replaced or renamed the perk: those rows come first, with a link to
another entry that already has the new name in the same category. Snapshots from before names
were stored compare the description only.

Maintainers also see **Changed groups** first: grouped perks that no longer fit their
group (`groupDrift.ts`). Such a perk only leaves its own group. Nothing is saved, and its
published row keeps following the group's main entry until a maintainer takes it out of
the group or it publishes its own text.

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

Pure selectors are in `packages/core/src/status`. Run the root test command with
`packages/core/src/status/status.test.ts` and this folder's tests.
