# Bungie baseline

Stores today's game name and description (`bungieSnapshot`) in every saved tooltip with English
text that lacks either, so Bungie drift can notice the next change. One run, once.

Use a fresh clone of the `editor-data` branch with `core.autocrlf=false`:

```powershell
git clone --single-branch --branch editor-data -c core.autocrlf=false https://github.com/Database-Clarity/Live-Clarity-Database.git CLONE
node scripts/bungie-baseline/run.mjs --data CLONE --out NEW_DIRECTORY
```

This is a dry run: it writes only `plan.json` and prints its counts and SHA-256. Every change must
add lines inside `bungieSnapshot` and leave every other byte alone. The run also computes the
Review digests, the translation states, and every output file before and after, and stops if one
differs. A snapshot that already has a description keeps it, even when it differs from today's
(`openDrift`), so its Bungie drift row stays open; it only gains the name.

`--write` is the owner's step, after the publisher, the Worker, and the web that read names are
live (in that order). It refuses an installed publisher that does not read them:

```powershell
node scripts/bungie-baseline/run.mjs --data CLONE --write --plan plan.json --plan-sha SHA256
```

It plans again, requires the approved bytes, and makes one commit and one plain push. It checks
that nobody saved meanwhile when it starts, right before the commit, and before the push. After a
refusal, plan again from a new clone. To undo the commit, revert it.
