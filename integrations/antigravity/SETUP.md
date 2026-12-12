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

With the CLI you can do the same thing with `agy mcp add --env HIVELINK_SERVER_URL=... --env HIVELINK_TOKEN_FILE=... hivelink-ada node <abs path>\packages\mcp-server\dist\bin.js`.

Permissions (verified live): MCP calls default to "ask". In the IDE you approve the prompt. In headless `agy -p` runs there is no prompt, so calls are auto-denied unless you allow the server. Use a scoped rule `mcp(hivelink-ada/*)` (the `/*` is required), for example through a session-only `--settings` file. Do not use `--dangerously-skip-permissions`.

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

Hook behavior (verified live with `agy`): SessionStart injects the unread backlog and published decisions. PreInvocation injects new items at most every 15 s (`"minPollSeconds"` in `connection.json` overrides this). Resuming a conversation fires PreInvocation but not SessionStart. The hook does nothing in workspaces without `.hivelink/connection.json`, and it logs non-secret activity to `.hivelink/hook.log`.

## 4. Live test script

A scripted CLI version with evidence collection is in `live-test/README.md`. Manual IDE version:

1. Session 1 (Ada): ask the agent, "Call get_room_status, then publish_decision with title 'IDs are strings' and body 'userId is a string everywhere'."
2. Session 2 (Bo): open a new conversation. Ask, "Call get_project_context and summarize."
3. With the plugin installed, open a new conversation in Bo's workspace and check whether the SessionStart hook text appears in the agent's context.
4. Record results in `docs/antigravity-feasibility.md`.

## Recovery and uninstall

- Remove the `hivelink-*` entries from `~/.gemini/config/mcp_config.json`. Back the file up before editing it (it was empty before HiveLink).
- `agy plugin uninstall hivelink`.
- Delete `.hivelink/` to remove dev credentials and hook state.
- Stop the dev server with Ctrl+C.
