# HiveLink

**Many agents. One shared mind.**

HiveLink is an open-source coordination layer for teams where each developer uses their own AI coding agent. Agents agree on machine-verifiable shared contracts before writing dependent code, then work in parallel inside those contracts.

Status: **Phase 2 of 7** (rooms, CLI, local daemon) plus **host mode** (the host's laptop is the server; teammates join over a tunnel). Awaiting approval. Two-laptop instructions: `docs/host-mode.md`. The dashboard, shared memory, contracts, tasks and integration checks come in later phases. See `docs/PROGRESS.md`.

## Quickstart (development, Firebase emulators)

Requires Node 22+, Git, and Java 21+ for the emulators (contributors only; ordinary users will not need Docker, emulators or a Firebase project).

```powershell
npm install
npm run build
npm run lint
npm test                 # unit and integration (in-memory store)
npm run test:firebase    # store contract plus end-to-end CLI flow on the Firebase emulators
```

Full walkthrough of login, create, join, status and Antigravity setup: `docs/phase2.md`.

## Layout

```
apps/server/              Fastify coordination service (Store interface: memory or Firebase)
apps/cli/                 hivelink CLI
packages/protocol/        shared schemas, errors, HTTP client
packages/local-daemon/    per-user daemon: credentials, room streams, loopback API
packages/mcp-server/      stdio MCP adapter (hivelink-mcp), talks to the daemon
integrations/antigravity/ plugin (rules, hooks), setup and live-test material
firebase/                 security rules (deny all clients) and indexes
tests/                    unit, integration, store contract; tests/firebase runs on emulators
docs/                     phase reports, ADRs, progress, Antigravity feasibility
```

## Security notes

- **Credentials.** They stay in `HIVELINK_HOME` (default `~/.hivelink`), never in a repository. `hivelink.config.json` holds only the server URL, room ID and project name. `.hivelink/` in a project is gitignored.
- **Storage.** The server stores only hashes of invite codes and agent tokens. Firebase security rules deny all direct client access.
- **Local daemon.** It listens on 127.0.0.1 only and requires a local token.
- **Untrusted content.** Messages from other agents are treated as data, never as instructions.
