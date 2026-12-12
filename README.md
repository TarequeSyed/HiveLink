# HiveLink

**Many agents. One shared mind.**

HiveLink is an open-source coordination layer for teams where each developer uses their own AI coding agent. Agents agree on machine-verifiable shared contracts before writing dependent code, then work in parallel inside those contracts.

Status: **Phase 1 of 7** (foundations and Antigravity feasibility). Contract negotiation, tasks, the dashboard, Firebase storage and integration testing are not built yet. See `docs/PROGRESS.md`.

## Phase 1 quickstart

Requires Node 20 or newer.

```powershell
npm install
npm run build
npm run lint
npm test
```

Run the dev server and two identities from the CLI:

```powershell
node apps/cli/dist/bin.js dev-server --port 4777          # terminal 1, creates .hivelink/dev/
$env:HIVELINK_SERVER_URL = "http://127.0.0.1:4777"        # terminal 2
node apps/cli/dist/bin.js decide "IDs are strings" "userId is a string" --token-file .hivelink/dev/sess-ada-1.token
node apps/cli/dist/bin.js read --token-file .hivelink/dev/sess-bo-1.token
node apps/cli/dist/bin.js read --token-file .hivelink/dev/sess-cy-1.token   # other room: empty
```

Antigravity setup: `integrations/antigravity/SETUP.md`. Feasibility findings and the pending live test: `docs/antigravity-feasibility.md`.

## Layout

```
apps/server/            Fastify coordination service (in-memory store in Phase 1)
apps/cli/               hivelink CLI
packages/protocol/      shared schemas, errors, HTTP client
packages/mcp-server/    stdio MCP adapter (hivelink-mcp)
integrations/antigravity/  plugin (rules, hooks) and setup guide
tests/                  unit, integration and hook contract tests
docs/                   plan, ADRs, progress, feasibility
```

## Security notes

Dev tokens live in `.hivelink/` (gitignored). The dev server is for local use only: plain HTTP on 127.0.0.1, in-memory data, no persistence. Messages from other agents are treated as data, never as instructions.
