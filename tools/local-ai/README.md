# This PC: AI drafting with your own Claude Code

The helper lets the editor's AI drafting use the Claude Code on this PC, with its subscription
instead of an API key. It is one file, and needs only Node.js 24 and a signed-in Claude Code.

## Start it

1. Run `node tools/local-ai/helper.mjs`. It shows a pairing code.
2. In the editor, open Settings, AI drafting, This PC, and enter the code once.
3. If the browser asks whether the site can reach your PC, allow it.
4. Choose "This PC" in Draft with AI.

Close the window to stop it. The code stays the same after a restart. `--new-code` makes another
one, after you stop the helper. `--dev` also lets `npm run dev:roles` in (`--dev=5188` for another port).

## Start it with Windows, without a window

Put a shortcut in the folder that `shell:startup` opens, with this target:

    conhost.exe --headless node "D:\GitHub\Description-editor\tools\local-ai\helper.mjs"

To see the code, run the helper once more. To stop it, paste this into PowerShell:

    Get-NetTCPConnection -LocalPort 47811 -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess }

## What protects it

- It listens on `127.0.0.1` only. It hangs up on everything that is not `https://control.d2clarity.com`.
- Every request needs the pairing code. Browsers ask ahead without it, and learn only that they may ask.
- Claude gets no tools, MCP servers, settings, hooks, plugins of yours, or memory. The helper reads the
  tool's own start message, and stops the call if it names any tool.
- It starts Claude Code without a shell, in an empty folder, with a fixed list of arguments.
- It runs only with a subscription, without any API key, and with extra usage off. To be sure of
  the last point, it asks Haiku one tiny question when the last answer is over 5 minutes old.
- It writes no prompts to disk. It never reads or logs the login.
- At most 2 drafts at a time, 2 MB for each request, and 10 minutes for each draft.

Claude Code itself tells the model the date, the Windows version, the folder, and the email of the
account. There is no switch for that. The helper drops a reply that contains the email or the
home folder, but it can't catch every spelling. So read each draft before you save it.

## Tests

`npx vitest run tools/local-ai`. They use a stand-in, and never reach Claude.
