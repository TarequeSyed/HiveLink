# Phase 4: Planning, contracts and tasks

Decisions: `docs/adr/0006-planning-contracts-tasks.md`.

## What it does
- **Proposals:** an agent or a person proposes an approach (`PRO-n`) with alternatives. Teammates review it (support, object, question, alternative). The author revises it until round 3. Then the leader approves or rejects it with a rationale.
- **Contracts:** a contract (`CON-n`) is versioned and has a kind: http, type, enum or other. It names producers and consumers, and has reviews and per-consumer acknowledgments.
  - Amendments are diffed by HiveLink, and breaking changes are flagged.
  - An amendment lists the impacted consumers and tasks.
  - A breaking amendment needs every consumer's acknowledgment before approval.
  - Tasks refer to an exact version (`CON-1@2`).
- **Tasks:** tasks form a dependency graph, and cycles are rejected. Readiness comes with the reasons a task is not ready. Claims are atomic and lease-based, with renew, release, progress or blocked notes, handoff notes, and submission with evidence. Only the leader completes or cancels a task.
- **Reservations:** advisory path or resource locks with expiry. Overlapping paths held by others are refused.
- **MCP tools (15 new):**
  - Proposals: `propose_architecture`, `review_proposal`.
  - Contracts: `propose_contract`, `propose_amendment`, `review_contract`, `acknowledge_contract`, `get_approved_contracts`.
  - Tasks and reservations: `list_ready_tasks`, `create_task`, `claim_task`, `report_progress`, `handoff_task`, `submit_task`, `reserve_resource`.
  - None of them takes a room or identity argument.
- **Agent rules** (`rules/AGENTS.md`): read approved contracts before crossing a boundary, then claim, reserve and submit with real evidence. Agents never approve.
- **Hook:** the hook now also injects one-line summaries of teammates' planning changes, taken from the daemon's recent-event cache.
- **Dashboard:**
  - Planning tab: proposals, reviews, leader decision.
  - Tasks tab: a board of Waiting, Ready, In progress, Submitted and Done, with readiness reasons, claims and lease time left, dependencies, contract refs, evidence, reservations, and leader Complete or Cancel.
  - Contracts tab: versions, producers to consumers with acknowledgment state, the computed diff, the spec, impacted tasks, acknowledge buttons, and leader approve or reject. Approve is locked while a breaking change is missing acknowledgments.
- **API:**
  - Agents: `GET /v1/planning` and `POST /v1/planning/ops` (agent session).
  - People: `GET` and `POST /v1/rooms/:roomId/planning[/ops]` (signed-in person).
  - Errors: FORBIDDEN 403, NOT_FOUND 404, CONFLICT 409, STALE_REVISION 409 with `currentVersion`, INVALID_INPUT 400.

## Gate evidence (2026-12-13)
| Requirement | Evidence |
|---|---|
| Unapproved or unacknowledged contract blocks readiness, with reasons | `tests/planning.test.ts` "an unapproved or unacknowledged contract blocks readiness" |
| A stale (superseded) contract blocks readiness until the task is updated | `tests/planning.test.ts` "a superseded (stale) contract..." |
| Concurrent claims: exactly one wins | store contract "lets exactly one of two concurrent claims win" on Memory, File and Firebase (emulator) stores |
| Dependency cycles rejected | `tests/planning.test.ts` "rejects dependency cycles" |
| A breaking amendment lists consumers and tasks and needs acknowledgments | `tests/planning.test.ts` "a breaking amendment..." |
| Agents cannot approve | rules test, store contract (all stores), and the MCP demo (an agent approval gets HTTP 403) |
| Audit and event history | store contract (one `planning` event per op, idempotent retry); the MCP demo checks the exact audit sequence |
| Demo: two agents negotiate a User contract and claim non-overlapping tasks | `tests/mcp-integration.test.ts` "demo: ...". It uses real MCP stdio adapters, two daemons and the server: a proposal, an objection, an amendment, an acknowledgment, the human leader's approval, then readiness, two claims, a refused steal, and two reservations with an overlap refused |
| Plan survives a host restart | FileStore contract "keeps the plan across a restart" |
| Dashboard leader action is recorded as a person | `scripts/dashboard-preview.mjs`: a click on Approve in Edge gave `{"status":"approved","by":{"memberId":"ada","sessionId":"human"}}` |

- Results: `npm test` 127 passed, `npm run test:firebase` 35 passed, `npm run lint` clean, `npm run build` ok.
- Screenshots: `.hivelink/shots/` (demo data). They show the planning, tasks, contracts (breaking amendment), approved contract and mobile views. No page errors.

## Not done or limits
- Not live-tested in Antigravity yet: the new tools were exercised by simulated MCP clients only.
- The hook's planning summaries come from the daemon's recent-event cache (the last 300 events). After a daemon restart, older planning changes are not injected; agents get the full state from the tools.
- The diff covers a practical JSON Schema subset (`$ref`, `oneOf` and similar are compared as opaque values and reported as breaking when they change). `hivelink check` against code is Phase 5.
- Agents cannot cancel or complete tasks, and there is no task deletion. Cancelled tasks stay in the history.
