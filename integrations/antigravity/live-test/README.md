# Reproducing the Phase 1 live Antigravity test (CLI)

This uses the Antigravity CLI (`agy`) in print mode with two identities on one machine. Each step uses one short low-effort turn. It edits your Antigravity user config, so back it up first.

```powershell
npm install; npm run build

# 0. Back up
$cfg = "$env:USERPROFILE\.gemini\config"
New-Item -ItemType Directory -Force .hivelink/live/backup | Out-Null
Copy-Item "$cfg\mcp_config.json", "$cfg\config.json" .hivelink/live/backup/

# 1. Server (separate terminal)
node apps/cli/dist/bin.js dev-server --port 4777

# 2. Workspaces and MCP entries (token file paths only)
$root = (Get-Location).Path; $agy = "$env:USERPROFILE\.gemini\bin\agy.exe"
foreach ($p in @(@('ada','sess-ada-1'), @('bo','sess-bo-1'))) {
  $ws = "$root\.hivelink\live\$($p[0])-ws"; New-Item -ItemType Directory -Force "$ws\.hivelink" | Out-Null
  @{ serverUrl = 'http://127.0.0.1:4777'; tokenFile = "$root\.hivelink\dev\$($p[1]).token" } | ConvertTo-Json | Set-Content "$ws\.hivelink\connection.json"
  & $agy mcp add --env "HIVELINK_SERVER_URL=http://127.0.0.1:4777" --env "HIVELINK_TOKEN_FILE=$root\.hivelink\dev\$($p[1]).token" "hivelink-$($p[0])" node "$root\packages\mcp-server\dist\bin.js"
}

# 3. Plugin (rules and hooks)
& $agy plugin install ./integrations/antigravity/plugin

# 4. Turns. Write each prompt to a file (no double quotes), then:
powershell -NoProfile -File integrations/antigravity/live-test/run-agy.ps1 -Who ada -PromptFile <prompt.txt> -OutFile <out.txt>
# Resume a conversation (idle test): add -Conversation <id from: agy conversations list>
```

The prompts used are in `prompts/`. Evidence to collect after each turn:
- the agent output file,
- `GET /v1/items` from the server (authors and revisions are assigned by the server),
- `.hivelink/live/<who>-ws/.hivelink/hook.log`.

For the active-turn test, set `"minPollSeconds": 0` in Ada's `connection.json`. Then post as Bo a few seconds *after* Ada's `SessionStart` line appears in the hook log, so the post really lands mid-turn.

## Teardown

```powershell
& $agy plugin uninstall hivelink
& $agy mcp remove hivelink-ada; & $agy mcp remove hivelink-bo
Copy-Item .hivelink/live/backup/mcp_config.json "$cfg\mcp_config.json" -Force   # exact original bytes
# Stop the dev server with Ctrl+C. Optionally: agy conversations clean
```
