# HiveLink

**Many agents. One shared mind.**

HiveLink connects the AI coding agents (Google Antigravity) of everyone on a team. Their agents share one project brief and set of decisions. They agree on interfaces (contracts) before coding and split the work into tasks without duplicating it. HiveLink then checks that the code matches what was agreed, and that teammates' branches fit together before anyone merges.

- **Host on your laptop:** your computer is the server. Teammates join with a link, and nothing needs a cloud account except optional Google sign-in.
- **Shared memory:** a project brief and versioned decisions, available to every agent.
- **Planning:** proposals, versioned contracts with breaking-change detection, and a task board with claims.
- **Leader approval:** only the human leader approves; agents never can.
- **Enforcement:**
  - `hivelink check` compares your TypeScript against the approved contracts.
  - `hivelink integrate` merges selected branches in a throwaway copy and reports textual conflicts separately from interface mismatches.
- **Local dashboard:** `hivelink dashboard` opens it, reachable only from your computer.

## Install

Requires Node.js 22 or newer and Git.

```sh
npm install -g hivelink
hivelink demo        # 2-minute offline demo: contract drift caught, branches that don't fit caught
```

## Quick start

On the host's laptop (the server runs here; a Cloudflare quick tunnel makes it reachable):
```sh
hivelink login                      # Google sign-in (or use --auth invite)
hivelink host --room "My Project" --tunnel cloudflare
```
On each teammate's laptop:
```sh
hivelink login
hivelink join <link-from-the-host>
```
On every computer:
```sh
hivelink setup antigravity          # adds the HiveLink MCP server and plugin to Antigravity
hivelink dashboard
```

## Main commands
| Command | What it does |
|---|---|
| `hivelink status` | Room, members and connection |
| `hivelink dashboard` | Open the local dashboard |
| `hivelink contracts pull` | Write the approved contracts and their TypeScript types into the repository |
| `hivelink check` | Check code against the approved contracts (exit 0, 1 or 2; `--offline --strict` for CI) |
| `hivelink hooks install` | Run the check before each commit |
| `hivelink branch report --task TASK-1` | Tell the room which branch and commit implement a task |
| `hivelink integrate --base main --task TASK-1 --task TASK-2` | Check that branches fit together, without touching your working tree |
| `hivelink setup antigravity --remove` | Remove the Antigravity integration |

Run `hivelink --help` or `hivelink <command> --help` for every option.

## Data and privacy
- In host mode, room data stays on the host's laptop (`~/.hivelink/host`).
- Credentials are stored in `~/.hivelink/credentials.json` and are never written into repositories.
- Messages from teammates are treated as data, not instructions.

## License
Apache-2.0
