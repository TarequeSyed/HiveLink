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

## Live test: two laptops over the internet (2026-12-12, reported by the owner)

- Setup: the owner's laptop ran `hivelink host --room "Test" --tunnel cloudflare --no-repo` (real Cloudflare quick tunnel). A friend's Windows laptop, in a different place, used the ready-built zip (`HiveLink-friend-v2.zip`). Both signed in with real Google accounts through `hivelink login` against Firebase project `hivelink01`.
- Worked (as reported by the owner): Google sign-in on both laptops; the friend joined the room with the full join link; `hivelink status` showed both members; both Antigravity IDEs exchanged a decision and messages through the HiveLink MCP tools.
- Problems found and fixed:
  1. The zipped copy could not find `config/firebase.public.json` (the lookup assumed the repository layout). Fixed: walk up from the module (commit 51449c2).
  2. `hivelink setup antigravity` on the friend's laptop: `agy plugin install` failed with "Access is denied" renaming into the plugins folder, most likely because Antigravity held the old folder open. A manual copy worked and `agy plugin list` showed the plugin. Fixed: setup now prints agy's real error and, for this error, copies the plugin into place itself.
  3. `cloudflared` was not found in a PowerShell window opened before installing it (stale PATH). Documented.
- Not verified: joining with only the code (the Firestore rules were not yet published in the console, so the registry read was refused); whether the plugin hook injected updates on the friend's laptop.

## Phase 3: Next.js dashboard and shared memory

Status: complete. The owner live-checked the dashboard, memory, an agent decision, memory.hive, and offline and reconnect on their laptop (2026-12-13). A second laptop's dashboard was not checked. Awaiting Phase 4 approval. Details and gate evidence: `docs/phase3.md`. Decisions: `docs/adr/0005-shared-memory-dashboard.md`.

- Versioned brief and decisions with conflict detection, in all three stores. MCP tools: `update_project_brief`, `get_decisions`, and structured `publish_decision`.
- `.hivelink/memory.hive` snapshot (stale-aware, no credentials). `hivelink sync`, `hivelink memory export`, `hivelink dashboard`.
- Dashboard (Next.js static export, Tailwind, shadcn style) served by the daemon on loopback: Overview, Memory, Activity; later tabs are labeled as not built yet.
- Fixed after the 2026-12-12 live test: plugin install fallback when Antigravity locks the folder; the real agy error is shown.
- Evidence: `npm test` 105 tests, `npm run test:firebase` 31 tests, lint clean, dashboard screenshots in Edge with demo data.

## Phase 4: Planning, contracts and tasks
Status: built and tested, awaiting the owner's live check and approval before Phase 5. Details and gate evidence: `docs/phase4.md`. Decisions: `docs/adr/0006-planning-contracts-tasks.md`.
- Proposals with reviews and a 3-round cap; versioned contracts with computed breaking-change detection and consumer acknowledgments; a task graph with readiness reasons, lease-based atomic claims and handoffs; resource reservations. All of these work in the memory, file and Firebase stores.
- Only a human leader approves or completes. Agent approval is refused, including from the leader's own agent.
- 15 new MCP tools, updated agent rules and hook, and real Planning, Tasks and Contracts dashboard tabs.
- Evidence: `npm test` 127 tests, `npm run test:firebase` 35 tests, lint clean, MCP two-agent demo, and a dashboard Approve click verified in Edge.
Update 2026-12-13: the owner used the Planning, Tasks and Contracts tabs on their laptop and asked to start Phase 5. Still open: a live check of the new MCP tools in Antigravity. Fixed during the check:
- the daemon's shutdown hung while a dashboard tab was open;
- plugin setup failed while Antigravity held the plugin folder open.
## Phase 5: Contract enforcement
Status: built and tested, awaiting the owner's review and approval before Phase 6. Details and gate evidence: `docs/phase5.md`. Decisions: `docs/adr/0007-contract-enforcement.md`.
- `hivelink check` uses the TypeScript compiler on bound code: comments `// @hivelink CON-n@v` or imports of the generated types. It reports exact diagnostics and exits 0, 1 or 2.
- `--offline` and `--strict` for CI, and the stale snapshot and lock are explicit.
- `hivelink contracts pull` writes the lock and generated types; `hivelink hooks install` adds a git pre-commit hook. Ajv contract tests.
- New MCP tool `validate_implementation`. Results are shared with the room. The dashboard shows code checks and "needs revalidation", and the hook adds targeted "action needed" notices.
- Evidence: `npm test` 158 tests, `npm run test:firebase` 35 tests, lint clean.
## Phase 6: Branch-aware integration
Status: built and tested, awaiting the owner's review and approval before Phase 7. Details and gate evidence: `docs/phase6.md`. Decisions: `docs/adr/0008-integration.md`.
- Branch tracking: `hivelink branch report`, and the agent tool `report_validation_result` with the validations an agent actually ran.
- `hivelink integrate` merges exact commits in a disposable worktree on the developer's laptop. Three outcomes are distinguished: a textual conflict; an interface mismatch that appears only when branches are combined; a branch that is broken on its own.
  - It also runs the contract check and, with `--allow-run`, build or test commands.
  - It records the SHAs and logs, cleans up, and verifies the developer's tree is unchanged.
- Integration dashboard tab, the `get_integration_status` MCP tool, and an optional read-only GitHub workflow (`hivelink ci init`).
- Fixed: the CLI no longer loads TypeScript for every command; the test runner is capped at 2 workers.
- Evidence: `npm test` 171 tests, `npm run test:firebase` 35 tests (one Phase 2 emulator test failed once under load and passed on rerun), lint clean.
## Release: hivelink 0.1.0 on npm (2026-12-15)
- The owner published `hivelink@0.1.0` from `release/hivelink` (built with `npm run pack:release`, Apache-2.0).
- The published shasum `7a33f48e…` matches the local tarball, and a clean install from the registry gives `hivelink --version` 0.1.0.
- The owner's account had published a placeholder `0.0.0-stage` shortly before. `latest` points to 0.1.0.
- Next releases need a new version: bump `VERSION` in `scripts/pack.mjs` and the CLI, daemon and MCP version constants.
## Architecture amendments

- Amendment 1: Firebase replaces PostgreSQL and Drizzle (Phase 2).
- Amendment 2: host mode. The host laptop is the server, with local storage, tunnels, Firebase Auth for identity later, and handover and backup later.
