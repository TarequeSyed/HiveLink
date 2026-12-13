# Phase 3: Next.js dashboard and shared memory

Status: complete. Live-checked by the owner on their laptop on 2026-12-13 (dashboard, memory, agent decision, memory.hive, offline and reconnect). Awaiting Phase 4 approval.

## What it does

- **Shared memory.** A versioned project brief and structured decisions (`DEC-001`, ...) with title, summary, rationale, affected parts, status (`active`, `superseded`, `retracted`), author and version.
  - Every change names the version it was based on. A stale edit is refused with `STALE_REVISION` and the current version, so two people can't silently overwrite each other.
  - Every version is kept.
  - Each version is also announced in the room feed, so the hook delivers it to agents.
- **MCP tools.**
  - `publish_decision` creates a decision, or updates one when given `decision_id` and `base_version`.
  - `update_project_brief`, `get_decisions` (with history), and `get_project_context` (room, brief, active decisions).
- **`.hivelink/memory.hive`.** A read-only YAML snapshot written into every project folder of the room.
  - It is written atomically. It is marked `stale: true` while offline and rewritten when the connection returns.
  - It contains no tokens, session ids, invite codes or emails.
- **CLI.** `hivelink sync` (fetch now and rewrite the snapshot), `hivelink memory export --out file` (sanitized copy), and `hivelink dashboard`.
- **Dashboard.** Next.js 16 (App Router, static export), Tailwind v4, shadcn-style components, served by the local daemon on `127.0.0.1:4780` (the next free port if that one is taken).
  - **Overview:** project, repository, connection, the live hive (one cell per agent session), people and their agent sessions shown separately, presence and reported status, invites (leader), recent activity.
  - **Memory:** brief editing with conflict handling, searchable and filterable decisions, version history, editing, snapshot export.
  - **Activity:** a live, filterable event timeline.
  - **Planning, Tasks, Contracts, Integration:** marked "coming in Phase 4 to 6", with no fake data.
  - **States:** loading skeletons, empty states, connecting and reconnecting banners, revoked access, and an offline view that is clearly not live (presence becomes "last seen", the hive dims, writes are disabled).
- **Security of the dashboard.**
  - It listens on 127.0.0.1 only.
  - Access is through a one-time link from the CLI (valid 2 minutes, single use) that sets an HttpOnly, SameSite=Strict cookie.
  - The Host header is checked against DNS rebinding, and state-changing requests must come from the dashboard's own origin.
  - A strict Content-Security-Policy is set, framing is denied, and static file serving refuses path traversal.
  - Closing the browser does not disconnect agents, because the daemon keeps running.
- **Daemon.**
  - It keeps a memory cache per room, persisted so it is readable offline after a restart.
  - Concurrent fetches are deduplicated, and memory is refetched only when a memory event arrives.
  - It keeps a buffer of the last 300 events for the activity feed.
  - It pushes changes to the dashboard through server-sent events.

## Try it

```powershell
cd <your project folder>     # one that is hosted or joined
hivelink dashboard           # opens the browser on this computer
hivelink sync                # writes .hivelink/memory.hive
```

Ask your agent: `Using the hivelink MCP server, call publish_decision with title "IDs are strings" and summary "userId is a string".` It appears on every teammate's dashboard and in their `memory.hive`.

## Gate evidence

| Gate item | Evidence | Result |
|---|---|---|
| A decision on one client shows on the second client's dashboard and local snapshot | `tests/memory-dashboard.test.ts` (two daemons: snapshot and dashboard API); `tests/mcp-integration.test.ts` (MCP both ways) | pass |
| Simultaneous updates and revision conflicts | store contract (memory, file, Firebase): only one of two concurrent edits wins; end-to-end STALE_REVISION through MCP and daemons | pass |
| Offline and reconnect, converging | snapshot marked stale while the server is down, last data kept, decisions written during the outage arrive after reconnect | pass |
| Memory survives restart | file store and Firebase store restart tests; daemon restart test | pass |
| Snapshot never contains credentials | snapshot and export checked against every token and session id | pass |
| Dashboard starts from the CLI, loopback only; closing the browser leaves the daemon connected | daemon-served dashboard tests (Host, Origin, one-time link, cookie); dashboard runs inside the daemon process | pass |
| Real state in both dashboards | dashboard API on two simulated machines; screenshots with demo data in Edge; **owner's live check on their laptop (2026-12-13): dashboard from the CLI, brief and decisions, an Antigravity agent's decision appearing live, memory.hive written, offline and reconnect, all reported working** | pass (single real laptop; a second real laptop's dashboard not checked) |

Counts: `npm test` 13 files, 105 tests. `npm run test:firebase` 3 files, 31 tests. `npm run lint` clean. `npm run build` builds TypeScript and the dashboard.

## Known limitations

- **One browser test only.** The dashboard was rendered with demo data (`scripts/dashboard-preview.mjs`) and checked by screenshots. There are no automated browser tests yet (Playwright tests are planned for Phase 7).
- **Dark theme only.**
- **Dashboard edits act as this computer's agent session.** The author shows the member's name and that session.
- **Leader approval of decisions is Phase 4.** Any member can record or change decisions today.
- **Memory has no pagination.** It is meant for team-sized memory (tens to hundreds of decisions).
- **The zip for teammates must be rebuilt** to include the dashboard (`apps/dashboard/out`).
