# Phase 2: Room management, CLI and local daemon

Status: implemented and tested on the Firebase emulators. Awaiting owner approval.

## Reproduce the demo

Requires Node 22 or newer, Git, and Java 21 or newer (for the emulators, contributor-only). No Firebase project is needed.

```powershell
npm install
npm run build
npm run emulators          # terminal 1: Auth, Firestore, Realtime Database emulators
npm run server:dev         # terminal 2: HiveLink server on http://127.0.0.1:4777

# Terminal 3, leader, inside a clone with an origin remote
node apps/cli/dist/bin.js login --server http://127.0.0.1:4777 --email ada@example.test --name Ada
node apps/cli/dist/bin.js create --name Marklab            # prints the invite code

# Terminal 4, teammate, as a separate identity in their own clone of the same repository
$env:HIVELINK_HOME = "$env:TEMP\bo-home"                  # a second machine in one place
node apps/cli/dist/bin.js login --server http://127.0.0.1:4777 --email bo@example.test --name Bo
node apps/cli/dist/bin.js join <code>
node apps/cli/dist/bin.js status

# Connect Antigravity (edits ~/.gemini/config/mcp_config.json with a backup; reversible)
node apps/cli/dist/bin.js setup antigravity
node apps/cli/dist/bin.js setup antigravity --remove
```

Stop the server (Ctrl+C) and start it again: `status` still shows the room, and `hivelink daemon status` goes from `reconnecting` back to `online` by itself.

Automated version of all of the above: `npm run test:firebase` (starts and stops the emulators).

## Commands

| Command | What it does |
|---|---|
| `login --server --email [--name]` | Emulator sign-in. Stores the refresh token in `HIVELINK_HOME`. |
| `create --name [--ttl] [--max-uses] [--no-repo]` | Creates the room, you become leader, prints the invite, writes `hivelink.config.json`, gitignores `.hivelink/`, creates this machine's agent session, starts the daemon. |
| `join <code> [--allow-repo-mismatch] [--force]` | Joins, checks repository identity, writes config, creates a session, starts the daemon. |
| `status [--json]` | Room, members, agent sessions with presence, this machine's connection. |
| `invite [create] / list / revoke <id>` | Leader only. |
| `revoke-session <id>`, `remove-member <uid>` | Own session, or any session or member as leader. |
| `reconnect` | Restores the connection; creates a new session if the old one was revoked. |
| `leave`, `logout` | Leave a room (revokes your sessions); sign out (revokes this machine's sessions, deletes local credentials). |
| `daemon start / stop / status / run` | Local daemon lifecycle. |
| `setup antigravity [--remove] [--no-plugin]` | One secret-free MCP entry plus the plugin, with a backup. |
| `server` | Runs the coordination server from environment variables. |

## Gate evidence

| Gate item | Test | Result |
|---|---|---|
| Reproducible create/join on independent clients | `tests/firebase/e2e-cli.test.ts`: real CLI processes, separate `HIVELINK_HOME`s and Git clones (HTTPS and SSH remotes), Firebase emulators | pass |
| Genuine persistence after server restart | same file: the server **process** is killed and restarted; room, members and decision are read back from Firestore; both daemons reconnect on their own | pass |
| Room isolation | `server.test.ts` (non-members get 404, cross-room tokens see nothing, body fields cannot pick a room), `daemon.test.ts`, Firestore and RTDB rules deny clients (`tests/firebase/store.test.ts`) | pass |
| Token revocation | `server.test.ts` (immediate, even when cached; owner or leader only; expiry), `daemon.test.ts` and e2e (machine cut off, no silent recreation, `reconnect` restores) | pass |
| Presence expiry | `server.test.ts` (unknown, then online, then offline after 60 s with an injected clock), `daemon.test.ts` (offline after the daemon stops) | pass |
| No credentials in repo files or logs | e2e scans every file in both clones and the server log for invite codes, refresh and ID tokens, and session tokens; `server.test.ts` checks logs; `setup.test.ts` checks the MCP config | pass |
| Concurrent join, wrong or expired codes, permission boundaries | `server.test.ts` and the store contract (memory and Firebase): only `maxUses` concurrent redeemers succeed; wrong, expired, revoked and exhausted codes give an identical 404; members cannot manage invites or others' sessions | pass |
| Restart/reconnect of the daemon path | `daemon.test.ts`: server restart, events written during the outage are delivered after resume without gaps | pass |

Counts: `npm test` 7 files, 56 tests. `npm run test:firebase` 2 files, 21 tests. `npm run lint` clean.

## Known limitations

- **Sign-in is emulator-only.** Production Google sign-in needs a real Firebase project and an OAuth client (owner decision). It is not implemented.
- **Single server instance.** Stream fan-out is in-process. With several instances, revocation could take up to 30 s to take effect (token cache).
- **About one write per second per room** (room revision document).
- **Not live-tested in the IDE.** The Antigravity IDE was not re-tested with the Phase 2 daemon-based adapter and hook. `setup antigravity` was tested on a temporary config directory only. The plugin install path through `agy` was tested in Phase 1, not with this version.
- **File permissions on Windows.** Credentials use mode 0600, which Windows does not enforce. They rely on the user-profile ACL.
- **One identity per machine.** Two identities on one machine need separate `HIVELINK_HOME`s and separate daemons. The global Antigravity config can only point at one.
- **No leadership transfer.** The only leader cannot leave.
- **Plugin path.** `setup antigravity` resolves the plugin from the repository checkout. Packaging is Phase 7.
- **Tooling warnings.** `firebase-tools` (dev only) carries `npm audit` findings: moderate, plus high in `tar`. Production dependencies have 0 findings. It also warns that Java 25 will be required in its next major version.
