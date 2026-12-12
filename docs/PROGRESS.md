# Progress log

## Phase 1: Foundations and Antigravity feasibility

Status: implemented. Live-verified with the Antigravity CLI and the Antigravity IDE (two windows). Awaiting owner approval.

Done and evidenced:
- Monorepo, shared protocol, Fastify server (in-memory `RoomStore`), stdio MCP adapter, CLI, Antigravity plugin (rules, hooks).
- `npm run build`, `npm run lint`, `npm test` pass (4 test files, 28 tests).
- Simulated: two MCP SDK clients exchange a decision and a message. Wrong-room, missing-token and invalid-token requests are rejected.
- Live (Antigravity CLI 1.5.29, 2026-12-12): two conversations with distinct identities (`sess-ada-1`, `sess-bo-1`) in one room exchanged messages in both directions through MCP. Hook injection was observed at SessionStart, on resume of an idle conversation, and mid-turn in an active conversation. Idle sessions received nothing until resumed. Details: `docs/antigravity-feasibility.md`.
- The live test found and fixed 3 hook defects: the cursor skipped pre-start messages, a truncated page skipped items, and the global plugin wrote files into unrelated workspaces. Regression tests were added and shown to fail on the old code.
- Antigravity config restored byte-identical to the backup after the test.

- IDE (2026-12-12): two windows, Ada and Bo in one room. Messages went both ways through MCP. Hook delivery was confirmed at SessionStart and on a follow-up turn, and an idle conversation received nothing. The agents' IDE replies were not collected, so the model reading the injected text is verified with the CLI only.

Carry into Phase 2:
- Key the hook cursor per conversation, or move it into the local daemon.
- Onboarding should offer a scoped `mcp(hivelink-*/*)` permission rule.
- IDE MCP config is global and has no `roots`: bind identity per workspace through the adapter `cwd` and `.hivelink/`.
- The IDE starts 3 adapter processes per server per window: share one daemon connection.
- Do not re-inject a session's own items.

## Architecture amendments

- Amendment 1: Firebase (Auth, Firestore, Realtime Database, Admin SDK) replaces PostgreSQL and Drizzle from Phase 2. Recorded in `HiveLink_MASTER_PROMPT.md`. Phase 1 is unchanged.
