# ADR 0001: Phase 1 architecture decisions

Status: accepted (Phase 1). Date: Phase 1.

1. **Monorepo.** npm workspaces, TypeScript strict, ESM, Node 22 (>=20). Packages: `@hivelink/protocol`, `@hivelink/mcp-server`, `@hivelink/server`, `@hivelink/cli`.
2. **Server is authoritative.** Room, member and session identity come only from the bearer credential. No request field can select a room or user.
3. **Credentials.** Phase 1 uses generated dev tokens (`hl_` + 24 random bytes). The server keeps SHA-256 hashes in memory. Tokens are written to gitignored files with mode 0600 (best effort on Windows). Logging redacts the `Authorization` header. Phase 2 replaces this with Firebase-backed scoped credentials.
4. **Storage abstraction.** The server depends on the `RoomStore` interface. Phase 1 implements it in memory. Phase 2 adds Firebase (see Amendment 1 in the master prompt). A PostgreSQL implementation stays possible without rewriting the app.
5. **Revisions and idempotency.** Every room has a monotonic revision. Each stored item carries the revision at which it was written. Clients fetch `sinceRevision`. Writes carry a `requestId`, scoped per member. Replaying the same payload returns the original item. Reusing an id with a different payload is rejected.
6. **MCP adapter.** Stdio process using the official SDK. Reads `HIVELINK_SERVER_URL` and `HIVELINK_TOKEN_FILE` (or `HIVELINK_TOKEN`). No tool executes commands or accesses the filesystem. Returned shared content is wrapped with a notice that it is untrusted data.
7. **Secret redaction.** The server masks token-like strings in stored bodies and titles. This is best effort and does not replace the rule that agents must not publish secrets.
8. **Delivery model.** Pull via MCP tools plus hook injection. No push. See `docs/antigravity-feasibility.md`.
9. **Transport.** Phase 1 dev server binds to 127.0.0.1 over plain HTTP. TLS and remote exposure arrive with the deployed service in Phase 2 or later.
10. **Rate limiting.** Per credential, with a per-IP bucket for unauthenticated requests. In-memory, so single-process only.
11. **Dependencies.** Locked via `package-lock.json`. Chosen versions: Fastify 5, zod 4, MCP SDK 1.32, Commander 14, Vitest 5, TypeScript 5.9. TypeScript 7 was available but not chosen because of tooling compatibility risk.
