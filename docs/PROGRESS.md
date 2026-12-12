# Progress log

## Phase 1: Foundations and Antigravity feasibility

Status: complete, approved. Live-verified with the Antigravity CLI and the Antigravity IDE (two windows). Details: `docs/antigravity-feasibility.md`.

## Phase 2: Room management, CLI and local daemon

Status: implemented and tested on the Firebase emulators. Awaiting owner approval. Details and gate evidence: `docs/phase2.md`. Decisions: `docs/adr/0002-phase2-firebase-daemon.md`.

- Firebase storage behind a `Store` interface (Firestore for durable state, Realtime Database for presence), with an in-memory implementation. Both pass one contract suite.
- Rooms, members, roles, invites (hashed, expiring, revocable, limited uses, rate-limited), agent sessions (hashed, expiring, revocable), audit log, repository identity checks.
- CLI: login (emulator), create, join, status, invite, revoke-session, remove-member, reconnect, leave, logout, daemon, setup antigravity, server.
- Local daemon: one stream per room, heartbeats, reconnect with resume by revision, loopback API with token, Host and Origin checks. The MCP adapter and hook go through it (identity per workspace, one connection, cursor per conversation, own items not re-injected).
- Evidence: `npm test` 56 tests, `npm run test:firebase` 21 tests (including the end-to-end gate with a real server restart), lint clean.

Not done or not verified (see `docs/phase2.md`): production Google sign-in; a live IDE re-test of the daemon-based adapter and hook; multi-instance server.

## Architecture amendments

- Amendment 1: Firebase (Auth, Firestore, Realtime Database, Admin SDK) replaces PostgreSQL and Drizzle from Phase 2. Recorded in `HiveLink_MASTER_PROMPT.md`.
