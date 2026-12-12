# Antigravity setup (Phase 2)

1. Join or create a room from your clone (`docs/phase2.md`). This starts the local daemon.
2. Connect Antigravity:

   ```powershell
   node apps/cli/dist/bin.js setup antigravity
   ```

   This adds one MCP server entry named `hivelink` to `~/.gemini/config/mcp_config.json`, keeps every other entry, and writes a timestamped backup next to it first. The entry contains no secrets. The adapter gets its identity from the daemon, using the room of the workspace it was started in. If the Antigravity CLI (`agy`) is installed, it also installs the HiveLink plugin (rules and hooks). Use `--no-plugin` to skip that.
3. Reload the Antigravity windows.

Permissions: MCP calls default to "ask" in Antigravity. Approve the prompt, or add the scoped rule `mcp(hivelink/*)`. Do not use blanket auto-approve.

Hook behavior: at session start and before each model call, the hook asks the daemon for shared items this conversation has not seen yet. Items written by your own machine's session are skipped. Outside HiveLink projects the hook does nothing. It never blocks the agent.

## Undo

```powershell
node apps/cli/dist/bin.js setup antigravity --remove
```

Or restore the backup file `mcp_config.json.hivelink-backup-<time>`. To remove the plugin by hand: `agy plugin uninstall hivelink`.

Phase 1 live-test material (CLI and two-window IDE) is in `live-test/`. It used the Phase 1 dev server, which no longer exists.
