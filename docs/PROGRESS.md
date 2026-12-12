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

## Phase 2b Step 2: Google sign-in and join by code

Status: implemented. Emulator-tested. Production sign-in waits for the owner's Firebase config. Decisions: `docs/adr/0004-google-signin-registry.md`. Setup: `docs/firebase-setup.md`.

- `hivelink login` (browser Google sign-in, one login for all hosts). `hivelink host` verifies Google ID tokens without admin keys and publishes its address and join codes to a rules-protected Firestore registry.
- `hivelink join <code>` with only the code. `hivelink reconnect` with no arguments follows a moved host.
- Server identity is now cryptographic (Ed25519 signature over a nonce). This fixes the Step 1 check, which could be spoofed.
- Evidence: `npm test` 85 tests; `npm run test:firebase` 27 tests, including registry rules and Google host mode end to end on emulators. Lint clean.
- Not verified: the real Google popup, production token verification, a real tunnel, a second laptop.

Later: successor handover and takeover, and the encrypted Firebase backup.

## Architecture amendments

- Amendment 1: Firebase replaces PostgreSQL and Drizzle (Phase 2).
- Amendment 2: host mode. The host laptop is the server, with local storage, tunnels, Firebase Auth for identity later, and handover and backup later.
