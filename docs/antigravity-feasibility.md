# Antigravity feasibility report (Phase 1)

Machine: Windows. Antigravity IDE 1.107.0 (commit e712547) and Antigravity CLI `agy` 1.5.29 installed. Live test run on 2026-12-12, 10:09 to 10:34 UTC.

Status legend: **verified live** = observed with a real Antigravity agent on this machine. **verified (simulated)** = observed with the official MCP SDK client, not Antigravity. **documented** = official docs say so, not observed. **unverified** = unknown.

## What the live test used

- Surface: **Antigravity CLI (`agy`) in print mode**, model `gemini-4-hydrogen-low`, effort `low`. The Antigravity IDE GUI was **not** driven, because that needs a human typing into the IDE. Both surfaces read the same user config (`~/.gemini/config/mcp_config.json`, plugins under `~/.gemini/config/plugins/`), but IDE behavior is unverified. See "Remaining gap".
- Two MCP entries registered with `agy mcp add`: `hivelink-ada` (token file for `sess-ada-1`) and `hivelink-bo` (`sess-bo-1`). Both are in room `room-alpha`. Config held token file paths only, never tokens.
- Plugin `hivelink` installed with `agy plugin install` (1 rule, 1 hook set: SessionStart and PreInvocation).
- Two scratch workspaces (`.hivelink/live/ada-ws`, `.hivelink/live/bo-ws`), each with its own `.hivelink/connection.json`.
- Each turn got a session-only permission rule through `--settings` (`mcp(hivelink-ada/*)` or `mcp(hivelink-bo/*)`). No global permission change and no `--dangerously-skip-permissions`.
- Evidence sources for every claim: the agent's printed output, the server's stored items (with server-assigned author and revision), and the hook's own activity log (`.hivelink/hook.log`, records event, conversation id prefix, invocation number and outcome, never content or tokens).

## Results

| # | Test | Result | Evidence |
|---|---|---|---|
| 1 | Distinct identities, same room | **verified live** | Ada's agent: `roomId room-alpha`, `sessionId sess-ada-1`. Bo's agent: `roomId room-alpha`, `sessionId sess-bo-1`. Separate conversations `27d19358` and `d70857cc`. |
| 2 | Ada to Bo through MCP | **verified live** | Ada's agent called `publish_decision` and the server stored r1 authored by `sess-ada-1` (identity from the token). Bo's agent called `read_messages` and printed `1, sess-ada-1, IDs are strings, ... NONCE-ADA-4821`. |
| 3 | Bo to Ada through MCP | **verified live** | Bo's agent called `send_message` and the server stored r2 authored by `sess-bo-1`. Ada's agent (resumed) called `read_messages since_revision 1` and printed `2, sess-bo-1, ... NONCE-BO-7730`. Ada replied with r3. |
| 4 | Hook context injection at session start | **verified live** | Bo's hook log: `SessionStart conv=d70857cc polled since=0 injected=1`. Asked before any tool call, Bo's agent answered YES and identified a SessionStart `<SYSTEM_MESSAGE>` containing NONCE-ADA-4821. |
| 5 | Idle session receives nothing | **verified live** | Ada's conversation was idle from 10:18:30 to 10:29:04. Bo posted r2 at 10:27:36. Ada's hook log has no entries in that window. Nothing was pushed to the idle session. |
| 6 | Idle session catches up on resume | **verified live** | Resumed with `agy --conversation 27d19358...`. Hook log: `PreInvocation conv=27d19358 inv=0 polled since=0 injected=2`. Before any tool call, the agent answered YES and quoted `[message r2] Bo (backend): ... NONCE-BO-7730`. |
| 7 | Resume does not fire SessionStart | **verified live** | On resume, the first hook event was PreInvocation inv=0. There was no SessionStart. Catch-up must therefore run on PreInvocation, not only SessionStart. |
| 8 | Active session gets a mid-turn update | **verified live** (after a fix, see below) | Conversation `795a6297`. Bo posted r5 at 10:33:04.72 while Ada's turn was running. Hook log: `PreInvocation inv=2 10:33:07.47 polled since=4 injected=1 cursor=5`. The agent answered YES and said the update appeared right after its 2nd `get_room_status` call, which matches invocation 2. |
| 9 | Hook relative path `./scripts/...` resolves on Windows | **verified live** | The hook ran from the installed plugin dir on every turn (hook log entries). |
| 10 | Hook stdin includes `workspacePaths`, `conversationId`, `invocationNum` | **verified live** | Hook log tags were built from these fields. |
| 11 | Headless MCP permissions | **verified live** | Without an allow rule, print mode auto-denied MCP calls ("a tool required the mcp permission that headless mode cannot prompt for"). Rule format must be `mcp(<server>/*)`. `mcp(<server>)` did not match. |
| 12 | Plugin validation, install, uninstall | **verified live** | `agy plugin validate --strict` passed. Install reported rules 1 and hooks 1. Uninstall removed `~/.gemini/config/plugins/hivelink`. |
| 13 | PreToolUse gating (allow/deny/ask) | documented | Not tested. Planned for Phase 5 enforcement. |
| 14 | Antigravity IDE GUI with the same config | **unverified** | See "Remaining gap". |

## Defects found by the live test and fixed

1. **Cursor skipped messages posted just before SessionStart.** First active-turn attempt (conversation `ad74c2f5`): `agy` took about 7 s to start, so Bo's r4 landed before SessionStart. SessionStart fetched decisions only, but moved the read cursor to the room revision (4). Every later PreInvocation then polled `since=4`, and r4 was never injected. The agent correctly answered NO. Fix: SessionStart now delivers the unread backlog of all kinds and re-surfaces decisions separately. Only the backlog moves the cursor.
2. **Truncated page skipped items.** When a page had `hasMore`, the cursor still jumped to the room revision. Fix: the cursor advances only past the last delivered item.
3. **Global plugin wrote files in unrelated workspaces.** The hook logged "no connection" by creating `<workspace>/.hivelink/hook.log` in any workspace. A search of `C:\Tareque Files`, Documents, Desktop and `~/.gemini` found no stray files. Fix: the hook does nothing at all in workspaces without `.hivelink/connection.json`.

Regression tests: `tests/hook.test.ts`. Run against the pre-fix hook (byte-exact from commit a212557), the two cursor tests failed and the other four passed. With the fix, all pass.

## Design consequences for later phases

- Delivery is pull-based: MCP tools on demand, plus hook injection at SessionStart and every PreInvocation (throttled, default 15 s). There is no push into idle sessions. Updates queue on the server and arrive on the next turn or resume.
- Resume skips SessionStart, so any "catch-up" logic must also run on PreInvocation.
- Headless or automated agents need an explicit, server-scoped MCP allow rule. Interactive IDE users will see an approval prompt unless they add one. `hivelink` onboarding (Phase 2) should explain this and offer the scoped rule, not a blanket auto-approve.
- One cursor per workspace means two conversations in the same workspace share delivery state. The second one will not re-receive messages the first already got. Phase 2 should key the cursor by conversation id (available in the hook input) or move it into the local daemon.
- Hooks fail open. Enforcement that must hold comes from `hivelink check` and CI (Phase 5).

## Cost

Measured with `agy usage`, the only quota data Antigravity exposes. It reports whole percentages, and token counts were not observable.

| | Weekly remaining | 5-hour remaining |
|---|---|---|
| Before (10:09 UTC) | 91% | 100% |
| After (10:34 UTC) | 91% | 98% |

Turns run: 8 in total, all `gemini-4-hydrogen-low` at effort low. 5 succeeded (p1, p2, p3 resume, p4, p5). 3 were early p1 attempts where MCP was denied for permission reasons, and each still made at least one model call. One more attempt hung in the interactive first-run screen and was killed. Its hook never fired, so it most likely made no model call.

## IDE GUI test (two windows), 2026-12-12 10:57 to 11:04 UTC

Setup: Antigravity IDE 1.107.0, two windows. Window A opened `C:\Tareque Files\HiveLink-Test-A` (Ada, `hivelink-ada`, `sess-ada-1`). Window B opened `C:\Tareque Files\HiveLink-Test-B` (Bo, `hivelink-bo`, `sess-bo-1`). Both are in `room-alpha`. The owner typed the 3 prompts in `integrations/antigravity/live-test/ide-prompts.md`. Evidence comes from the server's stored items, the hook logs (`.hivelink/ide/evidence.txt`) and the agents' replies as pasted by the owner. The conversation transcripts were not read.

| # | Test | Result | Evidence |
|---|---|---|---|
| I0 | Ada's identity in the IDE | **verified live** | Ada's agent reported `roomId room-alpha`, `identity.sessionId sess-ada-1`, revision 1. |
| I1 | IDE loads HiveLink MCP servers from the global config | **verified live** | Adapter logs: client `antigravity-client v1.0.0` initialized both servers in each window at 10:57. Each window started 3 processes per server. |
| I2 | Ada to Bo through MCP | **verified live** | Server r1 at 11:00:19, decision `NONCE-IDE-A1`, author `sess-ada-1` (taken from the token). |
| I3 | Session-start injection in the IDE | **verified live** | Window B hook: `SessionStart conv=29e36425 11:00:36 polled since=0 injected=1`. Asked before any tool call, Bo's agent answered YES and quoted `[decision r1] Ada (frontend): IDs are strings - userId is a string everywhere. NONCE-IDE-A1`. It then reported `sess-bo-1` and revision 2. |
| I4 | Bo to Ada through MCP | **verified live** | Server r2 at 11:00:42, message `NONCE-IDE-B1`, author `sess-bo-1`. |
| I5 | Follow-up in an existing IDE conversation gets new items | **verified live** | Window A, same conversation `b8c8fc8e`: `PreInvocation inv=0 11:04:04 polled since=0 injected=2 cursor=2`. No SessionStart fired for the follow-up. Asked before any tool call, Ada's agent answered YES and quoted `[message r2] Bo (backend): ... NONCE-IDE-B1`. Its `read_messages since_revision 1` then returned only r2 from `sess-bo-1`, which is the correct incremental result. |
| I6 | Idle IDE conversation receives nothing | **verified live** | Window A had no hook entries from 11:00:19 to 11:04:04, although r2 arrived at 11:00:42. |
| I7 | Per-workspace hook identity | **verified live** | Each window's hook wrote only to its own folder's `.hivelink/` and used that folder's `connection.json`. |

Observations specific to the IDE:
- MCP is global. Both windows started both `hivelink-ada` and `hivelink-bo`. In Phase 1, identity separation for MCP calls relies on the prompt naming the server. The hook is per workspace.
- Adapter `cwd` is the workspace folder (verified, both windows). The client does **not** advertise MCP `roots` (`rootsSupported:false`). Phase 2 can bind one global `hivelink` server to the workspace through `cwd`/`.hivelink`, but not through roots.
- The IDE starts 3 adapter processes per server per window (12 total for 2 servers and 2 windows). The Phase 2 local daemon should share one connection instead of having each process poll.
- Window A's first turn polled before r1 existed (SessionStart items=0). The decision Ada published herself was then delivered back to her in step 3 (`injected=2`). The hook does not yet filter the caller's own items. That is harmless, but it wastes context, so filter it in Phase 2.
- Mid-turn injection was not repeated in the IDE, to save credits. It was verified with the CLI (test 8).

## Reproduce the CLI live test

See `integrations/antigravity/live-test/README.md`.

## Configuration state after the test

Restored. `~/.gemini/config/mcp_config.json` and `~/.gemini/config/config.json` are byte-identical to the backups taken before the test (`.hivelink/live/backup/`, SHA-256 compared). The `hivelink` plugin is uninstalled, and `agy mcp list` reports no servers. The dev server is stopped. The 8 test conversations remain in Antigravity's local history. They contain only the test prompts, and you can delete them with `agy conversations clean`.
