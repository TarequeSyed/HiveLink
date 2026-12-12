# Progress log

## Phase 1: Foundations and Antigravity feasibility

Status: complete, approved. Live-verified with the Antigravity CLI and the Antigravity IDE (two windows). Details: `docs/antigravity-feasibility.md`.

## Phase 2: Room management, CLI and local daemon

Status: implemented and tested on the Firebase emulators. Details and gate evidence: `docs/phase2.md`. Decisions: `docs/adr/0002-phase2-firebase-daemon.md`.

## Phase 2b Step 1: Host mode

Status: implemented and tested. Awaiting owner approval. Architecture: Amendment 2, `docs/adr/0003-host-mode.md`. Instructions for two laptops: `docs/host-mode.md`.

- `hivelink host`: the server runs on the host's laptop (loopback only), with durable local storage (journal), host-issued accounts, an explicit Cloudflare or ngrok tunnel or `--public-url`, and one join link.
- `hivelink join "<link>"` creates the teammate's account automatically. `hivelink reconnect --server "<new link>"` follows a changed address after a server identity check.
- Evidence: `npm test` 10 files, 84 tests, including `tests/host-e2e.test.ts` (real CLI processes: host, join by link, MCP both ways, host killed and restarted, address change, impostor server refused, leave and rejoin). `npm run test:firebase` 21 tests. Lint clean.
- Not verified: a real cloudflared or ngrok tunnel (a fake tunnel client is tested), a second physical laptop, macOS or Linux.

Next (not started): Step 2 Google sign-in (needs the owner's Firebase project); later, successor handover and takeover plus the encrypted Firebase backup.

## Architecture amendments

- Amendment 1: Firebase replaces PostgreSQL and Drizzle (Phase 2).
- Amendment 2: host mode. The host laptop is the server, with local storage, tunnels, Firebase Auth for identity later, and handover and backup later.
