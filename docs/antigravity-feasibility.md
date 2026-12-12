# Antigravity feasibility report (Phase 1)

Machine tested: Windows, Antigravity IDE 1.107.0 (commit e712547), `agy` CLI 1.5.29.

Status legend: **verified** = I observed it on this machine. **documented** = official docs say so, not yet observed. **unverified** = unknown, needs the live test.

## Capabilities

| Capability | Status | Evidence / notes |
|---|---|---|
| IDE and `agy` CLI installed | verified | `antigravity-ide --version` returned 1.107.0. `agy --version` returned 1.5.29. |
| MCP stdio servers via `mcp_config.json` (`command`, `args`, `env`) | documented | https://antigravity.google/docs/mcp/. User-level file: `~/.gemini/config/mcp_config.json` (exists, currently empty, 0 bytes). |
| MCP remote servers (`serverUrl`, Streamable HTTP) | documented | Same page. Not used in Phase 1. |
| HiveLink adapter speaks MCP correctly | verified (simulated client) | `tests/mcp-integration.test.ts` uses the official MCP SDK client over stdio. This is not Antigravity. |
| Plugin packaging (`plugin.json`, `rules/`, `hooks.json`) | verified (static) | `agy plugin validate --strict integrations/antigravity/plugin` passed: rules 1, hooks 1. One advisory: no logo. |
| Plugin install/uninstall | documented | `agy plugin install <dir>`, `agy plugin uninstall <name>`. Not run: it changes the user's environment, awaiting owner consent. |
| Plugin-level MCP config with `${PLUGIN_ROOT}` | documented | Not used yet. Phase 1 uses a user-level snippet. Revisit in Phase 2. |
| Hook events: SessionStart, PreToolUse, PostToolUse, PreInvocation, PostInvocation, Stop | documented | https://antigravity.google/docs/hooks/ |
| Hooks can inject context (`injectSteps[].systemMessage`) at SessionStart and PreInvocation | documented | Hook script emits this shape and passes a child-process contract test (`tests/hook.test.ts`). Whether the model sees it is unverified. |
| Hooks can gate tool calls (`PreToolUse` decision allow/deny/ask) | documented | Will be used for contract enforcement in Phase 5. |
| Hook relative path `./scripts/...` resolves from the plugin root, including on Windows | unverified | Docs say to use relative paths. Needs the live test. |
| Hooks receive `workspacePaths` and `conversationId` | documented | Used by the hook to find `<workspace>/.hivelink/connection.json`. |
| MCP tools called by the agent appear as `call_mcp_tool` or `mcp_<server>_<tool>` | documented | Matters for hook matchers. |

## Active vs idle sessions

- **Active** (agent loop running): hooks fire at SessionStart and before each model invocation, so a HiveLink hook can pull new shared items and inject them. The agent can also call MCP tools to pull on demand. Status: documented, unverified live.
- **Idle** (no loop running): nothing in the documented hook or MCP surface lets HiveLink start or wake a session. The `Stop` hook reports `fullyIdle`, which HiveLink can use to know when a session finished. Updates must queue on the server and be delivered at the next SessionStart or PreInvocation. Status: documented, unverified live.
- HiveLink does not scrape the UI or touch undocumented session state.

## Design consequences

1. MCP pull plus hook-based injection is the delivery path. There is no push.
2. Hooks fail open (a broken hook never blocks the agent). Enforcement beyond advisory comes from `hivelink check` and CI in Phase 5.
3. The hook polls at most once per 15 s per workspace to avoid per-invocation network cost.
4. Tokens live in files outside the repo. The MCP config and plugin reference the file path only.

## Live test status: PENDING

Blocker: installing the adapter into `~/.gemini/config/mcp_config.json` and the plugin into the Antigravity environment changes the owner's real configuration, so it needs explicit consent. The runbook is in `integrations/antigravity/SETUP.md`. Phase 1 is not live-verified until it is run and the results recorded here.

Live test checklist (fill in after running):
- [ ] Adapter shows as connected in Antigravity and its five tools are listed.
- [ ] Agent in session 1 calls `publish_decision`.
- [ ] Agent in session 2 (a second identity) calls `get_project_context` and sees it.
- [ ] Plugin installs; hook fires at SessionStart (check that injected text reaches the agent).
- [ ] Hook relative path resolves on Windows.
- [ ] Record what happens when a session is idle and a message arrives.
