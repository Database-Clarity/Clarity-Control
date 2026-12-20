# Bungie drift

The page compares saved canonical tooltips against the current generator manifest.
Only tooltips with a manifest item and an existing Bungie snapshot can drift.
Manifest-backed tooltips without snapshots are counted separately; custom tooltips
without manifest facts and aliases are excluded.

Maintainers, editors and trial editors can mark a description reviewed. The save
opens the shared save review with only `bungieSnapshot` replaced, never a local
draft or new language timestamps. Shared validation and conflict resolution apply.
Unrelated local drafts are neither submitted nor cleared. Snapshot-only changes
are not publishable. Normal English edits also create snapshots; translation-only
saves do not.

For maintainers the title line also says whether the generator's item list matches Bungie's
live version (`ItemListLine.tsx`, Worker route `/generator/refresh`). The Worker checks every
hour and starts the generator's `v2-refresh.yml` when the versions differ, at most four times in
any 24 hours (the next try 1, 3, and 6 hours after the last). Refresh now ignores that limit, and
the line says when the next try is. The other game-data copies are refreshed with `npm run refresh:game-data` (scripts/release-day/refresh.mjs).

Pure selectors are in `packages/core/src/status`. Run the root test command with
`packages/core/src/status/status.test.ts` and this folder's `review.test.ts`.
