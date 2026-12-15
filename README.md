# HiveLink

**Many agents. One shared mind.**

[![npm](https://img.shields.io/npm/v/hivelink)](https://www.npmjs.com/package/hivelink) [![CI](https://github.com/TarequeSyed/HiveLink/actions/workflows/ci.yml/badge.svg)](https://github.com/TarequeSyed/HiveLink/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

HiveLink connects your team's AI coding agents (Google Antigravity) so they share context, agree on interfaces, split the work, and check that everything fits together before merging. One teammate's laptop hosts the room, and the others join with a link.

## The problem
When several people each code with their own AI agent, the agents don't know about each other. One agent's backend returns `uid` while another agent's frontend expects `userId`. Git merges both without complaint, and the bug only shows up at the demo.

## What HiveLink does
| | |
|---|---|
| **Shared memory** | A project brief and versioned decisions that every agent reads before it works. |
| **Contracts first** | Agents propose interfaces (types, endpoints, enums). Consumers acknowledge them, and the human leader approves. HiveLink computes breaking changes itself and shows who is affected. |
| **Task board** | Dependencies, readiness ("blocked until CON-001 is approved"), atomic claims with leases, and folder reservations, so two agents never do the same work. |
| **Only people approve** | Agents can propose and review, but approval needs the leader signed in as a person. |
| **`hivelink check`** | Uses the TypeScript compiler to find code that drifts from the approved contracts, with file, line, expected and found values, and a fix. |
| **`hivelink integrate`** | Merges teammates' branches in a throwaway copy, then tells a textual conflict apart from branches that merge cleanly but don't fit together. Your branches and working tree are never touched. |
| **Local dashboard** | Overview, Memory, Activity, Planning, Tasks, Contracts and Integration, live, and reachable only from your computer. |

## Try it in 2 minutes (no team needed)
Requires Node.js 22+ and Git.
```sh
npm install -g hivelink
hivelink demo
```
The demo creates a throwaway repository and runs the real checker and integration runner on it:
1. Compatible code passes.
2. A backend that renames `userId` to `uid` and adds a role value is caught.
3. Two branches that each compile but don't fit together are caught.
4. A real merge conflict is reported separately.

Nothing in the output is pre-recorded.

## Use it with your team
```sh
# Everyone, once
hivelink login                 # Google sign-in
hivelink setup antigravity     # adds HiveLink to Antigravity; reload its windows

# Host (needs cloudflared: winget install Cloudflare.cloudflared)
hivelink host --room "My Project" --tunnel cloudflare

# Teammates
hivelink join "<link the host sent>"

# Anyone
hivelink dashboard
```
Then talk to your agent as usual. Its HiveLink rules tell it to read the shared context, use approved contracts and claim tasks. Full guide: [`docs/host-mode.md`](docs/host-mode.md).

## Commands
| Command | What it does |
|---|---|
| `hivelink status` | Room, members and connection |
| `hivelink dashboard` | Open the local dashboard |
| `hivelink contracts pull` | Write the approved contracts and their TypeScript types into the repository |
| `hivelink check` | Check code against the contracts (exit 0 pass, 1 violations, 2 could not check; `--offline --strict` for CI) |
| `hivelink hooks install` | Run the check before each commit |
| `hivelink branch report --task TASK-1` | Tell the room which branch and commit implement a task |
| `hivelink integrate --base main --task TASK-1 --task TASK-2` | Check that branches fit together |
| `hivelink ci init` | Add a read-only GitHub Actions check to your project |

## How it fits together
```
Antigravity agent --MCP--> local daemon (per laptop) --HTTPS/WebSocket--> host's server (host's laptop)
                                    |                                           |
                          dashboard on 127.0.0.1                      room data in ~/.hivelink/host
```
- **Identity:** Google sign-in through Firebase Auth. Servers verify tokens with public keys only; no admin keys anywhere.
- **Firebase also holds** a tiny registry that maps join codes to hosts, protected by strict rules with a per-account rate limit. Room data never goes to Firebase.
- **Agents** talk to the daemon through 25 MCP tools. None of them can choose a room or an identity, and none runs commands.

Architecture decisions: [`docs/adr/`](docs/adr). Phase reports: `docs/phase2.md` to `docs/phase6.md`.

## Status
Version 0.1.1, built for a hackathon. What has been tested live, and what hasn't, is listed honestly in [`docs/STATUS.md`](docs/STATUS.md).

## Development
```sh
git clone https://github.com/TarequeSyed/HiveLink.git && cd HiveLink
npm install
npm run build
npm test                 # unit and end-to-end tests
npm run test:firebase    # needs Java, for the Firebase emulators
npm run pack:release     # builds release/hivelink-<version>.tgz (never publishes)
```

## License
[Apache-2.0](LICENSE)
