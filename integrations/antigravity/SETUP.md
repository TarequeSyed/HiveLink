# Antigravity setup (Phase 1, development)

This connects an Antigravity IDE or `agy` session to a local HiveLink dev server. It edits your Antigravity configuration, so read the recovery section first.

## Prerequisites

```powershell
npm install
npm run build
```

## 1. Start the dev server

```powershell
node apps/cli/dist/bin.js dev-server --port 4777
```

On first run this creates `.hivelink/dev/` (gitignored) with three sessions:

| Session | Member | Room |
|---|---|---|
| `sess-ada-1` | Ada (frontend) | room-alpha |
| `sess-bo-1` | Bo (backend) | room-alpha |
| `sess-cy-1` | Cy (other room) | room-beta |

Token files are `.hivelink/dev/<session>.token`. They are secrets. Do not share or commit them.

## 2. Register the MCP adapter

Print the snippet for the identity you want this Antigravity install to use:

```powershell
node apps/cli/dist/bin.js mcp-config --session sess-ada-1
```

Merge the `mcpServers` entry into `~/.gemini/config/mcp_config.json` (or use Antigravity's Customizations > MCP Servers). Keep existing servers. The snippet references the token file path, never the token.

Two identities on one machine: add a second entry (`sess-bo-1`) under a different key. Two machines: run a dev server reachable by both (set `--server http://<host>:4777` in `mcp-config`; use a trusted network only, the dev server has no TLS) and give each machine its own token file.

## 3. Optional: install the plugin (rules and hooks)

```powershell
agy plugin validate --strict ./integrations/antigravity/plugin
agy plugin install ./integrations/antigravity/plugin
agy plugin list
```

The hook reads `<workspace>/.hivelink/connection.json`:

```json
{ "serverUrl": "http://127.0.0.1:4777", "tokenFile": "C:\\path\\to\\HiveLink\\.hivelink\\dev\\sess-bo-1.token" }
```

Create it in the workspace that the second session opens. `.hivelink/` is gitignored in this repo; add it to your own project's `.gitignore`.

## 4. Live test script

1. Session 1 (Ada): ask the agent, "Call get_room_status, then publish_decision with title 'IDs are strings' and body 'userId is a string everywhere'."
2. Session 2 (Bo): open a new conversation. Ask, "Call get_project_context and summarize."
3. With the plugin installed, open a new conversation in Bo's workspace and check whether the SessionStart hook text appears in the agent's context.
4. Record results in `docs/antigravity-feasibility.md`.

## Recovery and uninstall

- Remove the `hivelink-*` entries from `~/.gemini/config/mcp_config.json`. Back the file up before editing it (it was empty before HiveLink).
- `agy plugin uninstall hivelink`.
- Delete `.hivelink/` to remove dev credentials and hook state.
- Stop the dev server with Ctrl+C.
