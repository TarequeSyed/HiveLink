# HiveLink Phase 1 Plan: Foundations and Antigravity Feasibility

Status: proposed, awaiting owner approval. No code has been written.

## 1. Environment findings

| Item | Finding |
|---|---|
| Repo | Empty except `HiveLink_MASTER_PROMPT.md`. Not a git repo. |
| Node / npm | v22.18.0 / 10.9.3 |
| Git | 2.50.0 |
| Docker | Not installed. Not needed in Phase 1 (PostgreSQL arrives in Phase 2). |
| Antigravity CLI on PATH | Not found. Whether the IDE/App is installed is unknown. The live IDE test may be blocked. |

Antigravity docs (read 2025, official):
- MCP: `mcp_config.json` with an `mcpServers` map. Each entry is either `command`/`args`/`env` (stdio) or `serverUrl`/`headers` (Streamable HTTP). Plugins can ship `<plugin-root>/mcp_config.json`.
- Hooks: `hooks.json` at `.agents/hooks.json` (workspace), `~/.gemini/config/hooks.json` (global) or inside a plugin. Events: `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, `Stop`. Tool matchers are regexes, and MCP tools appear as `call_mcp_tool` or `mcp_<server>_<tool>`.
- Still to read in full: the plugins page, the hook payload and stdout contract (whether a hook can inject context), and rules files.

## 2. Scope

In:
- Monorepo scaffold, shared protocol, test infrastructure.
- Fastify service with room-scoped messages and decisions, using dev/test credentials and an in-memory store.
- Local MCP adapter (stdio, official TypeScript SDK).
- Minimal CLI runner.
- Antigravity workspace configuration docs and a feasibility report.
- Tests, including a real MCP client integration test.

Out (later phases): PostgreSQL, invites, the daemon, the dashboard, the contract engine, GitHub, WebSocket presence.

## 3. Architecture decisions to record (ADRs in `docs/adr/`)

1. npm workspaces. TypeScript strict, ESM, Node 22.
2. The server is authoritative. Identity and room come from the bearer token, never from tool arguments.
3. Phase 1 auth uses static dev tokens loaded from env or a gitignored file. Tokens are stored as SHA-256 hashes in memory and compared in constant time. Tokens are never logged.
4. The MCP adapter is a stdio process. It reads `HIVELINK_SERVER_URL` and `HIVELINK_TOKEN` from env and calls the server over HTTP. This is the common shape for the Antigravity `command` transport.
5. Messages are data, not instructions. Tool descriptions state this, and the adapter wraps returned content in a clearly labelled data envelope.
6. Every mutation carries a `requestId` for idempotency. Every response carries the room `revision`.
7. Phase 1 uses no WebSockets. Active agents pull with `since_revision`.

## 4. Repository layout (Phase 1 subset)

```
package.json, tsconfig.base.json, eslint config, vitest config, .gitignore, README.md
apps/server/            Fastify service
apps/cli/               hivelink CLI (minimal)
packages/protocol/      zod schemas, types, error codes
packages/mcp-server/    stdio MCP adapter
integrations/antigravity/  mcp_config.json template, hooks.json sample, rules, SETUP.md
tests/                  cross-package integration tests
docs/                   PHASE1_PLAN.md, adr/, antigravity-feasibility.md, PROGRESS.md
```

## 5. Server API (Phase 1)

All routes require `Authorization: Bearer <token>`. The token maps to `{roomId, memberId, sessionId, displayName}`.

- `GET /v1/room/status` returns the room name, revision and the session's own identity.
- `POST /v1/messages` takes `{requestId, kind: "message"|"decision", body, title?}`. It returns the stored item and the new revision.
- `GET /v1/messages?sinceRevision=&limit=` returns items for the caller's room only. Pagination is bounded (default 50, max 200).
- Input limits: body size capped, string lengths capped, schemas validated with zod.
- Errors use one typed shape: `{code, message, revision?}`. Codes: `UNAUTHENTICATED`, `FORBIDDEN`, `INVALID_INPUT`, `STALE_REVISION`, `RATE_LIMITED`. Another room's data is never revealed. A wrong room returns not found or empty, never a hint that it exists.
- A basic per-token rate limit.
- A redaction pass that masks token-like strings in stored bodies and in logs.

## 6. MCP tools (Phase 1 only)

`get_room_status`, `send_message`, `read_messages`, `publish_decision` (a decision-kind message, with no approval workflow yet) and `get_project_context` (the latest decisions and messages, bounded). All derive identity from the token. None executes commands.

## 7. Work breakdown

1. **Scaffold.** `git init`, `.gitignore` (including `.hivelink/` and token files), workspaces, TS, ESLint, Vitest, scripts `build`, `lint`, `test`. Verify with an empty test.
2. **Protocol package.** Zod schemas, error codes, event/message types, a version constant. Unit tests.
3. **Server.** Fastify app factory with an in-memory room store, auth hook, routes, rate limit, redaction, idempotency, revisions. Unit and `inject` tests, including wrong-room, missing-token and invalid-token cases.
4. **MCP adapter.** Official `@modelcontextprotocol/sdk`, stdio transport, the five tools above, and typed errors surfaced as tool errors. Verify the SDK API against the installed version's docs.
5. **CLI.** `hivelink dev-server` (start with dev tokens), `hivelink status`, `hivelink send`, `hivelink read`. Config from env or flags. Enough to demo without an IDE.
6. **Integration test.** Start the server on an ephemeral port. Spawn two separate adapter processes with different tokens, driven by the SDK's real MCP client over stdio. Client A publishes a decision. Client B retrieves it. Also test: a client in room 2 sees nothing from room 1, a bad token is rejected, a replayed `requestId` does not duplicate, and `sinceRevision` returns only newer items. These tests prove the MCP protocol path only and are labelled as simulated clients, not an IDE test.
7. **Antigravity feasibility.**
   - Read the remaining docs (plugins, hooks payload contract, rules).
   - Check whether the Antigravity IDE/App is installed on this machine. If it is, register the adapter in `mcp_config.json` and run a live tool call. Record the exact version and evidence.
   - Draft `hooks.json` samples: `SessionStart` to fetch context and `PreInvocation` to check for new updates. Determine from the docs and a real run whether hook output can reach the model.
   - Document active vs idle behavior from observation. Anything not observed is labelled "unverified".
   - If no live install exists, the live test is recorded as **pending** with the specific blocker, and a manual runbook for two machines is written.
8. **Docs and report.** README quickstart, SETUP.md, ADRs, `PROGRESS.md`, and the gate report listing changed files, commands run, outcomes, limitations and reproduction steps.

## 8. Completion criteria (the gate)

1. `npm run build`, `npm run lint` and `npm test` all pass, and I show the actual output.
2. Two separately identified MCP clients exchange a project-scoped message and a decision through the real adapter and server.
3. Tests prove that wrong-room, missing-token and invalid-token requests are rejected.
4. Tests prove idempotent retries, bounded pagination and revision-based retrieval.
5. Antigravity setup docs exist, plus a capability report for MCP, hooks, active vs idle behavior and plugin packaging. Each claim is marked verified, documented-only or unverified.
6. The live IDE test is either performed with evidence or recorded as pending with its blocker. Phase 1 is not called live-verified without it.
7. No tokens appear in committed files or logs (checked by a test and a grep).

## 9. Risks and open questions

- Antigravity may not be installed here. The fallback is the real MCP client test plus a documented two-machine runbook.
- Hook output may not be able to inject model context. If so, `SessionStart` and `PreInvocation` hooks stay advisory, and agents rely on rule instructions to call `get_project_context`.
- The MCP SDK API differs between versions. I will pin a version and read its docs before coding.
- Docker is missing. This does not affect Phase 1, but Phase 2 will need Docker or a locally installed PostgreSQL.

## 10. Decisions I need from you

1. Is Antigravity (IDE, App or CLI) installed on this machine, or on a second machine you can use?
2. May I run `git init` in this folder? I won't add a remote or push.
3. Do you want a scoped package name such as `@hivelink/*` for the workspaces? I'll default to that.
