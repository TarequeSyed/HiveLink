# HiveLink â€” Master Project Prompt

## 1. Your role and operating instructions

You are the principal software engineer for HiveLink, an original open-source developer infrastructure project. Implement the product according to this document, not an unrelated multi-agent framework or a generic AI chat app. Treat this document as the canonical product brief; inspect existing repository contents before modifying them. If starting in an empty repository, initialize the proposed monorepo. Do not overwrite existing work or force-push.

**Build in exactly seven sequential phases.** Start with Phase 1 only. Complete its acceptance tests, report the evidence and wait for explicit authorization before moving to Phase 2. Apply the same gate to every subsequent phase. Do not implement later-phase functionality prematurely or perform big-bang rewrites. Small internal tasks are fine, but do not produce hundreds of speculative subtasks or repeatedly ask for approval of routine implementation details. Resolve reversible choices yourself; ask only about material product ambiguity, incompatible requirements, or irreversible actions.

At the start of each phase, state the scope, implementation plan and observable completion criteria. At completion, report changed files, commands actually executed, their outcomes, known limitations, and exactly how the owner can reproduce the demo. Never claim a test, integration, deployment, benchmark, or real Antigravity connection succeeded without evidence. If a phase fails, diagnose and repair within scope; do not conceal failures or inflate completion counts. Use existing tools efficiently and avoid unnecessary AI invocations. Keep README and a concise project progress log current. Do not publish packages, expose a service publicly, purchase services, push to a remote, or require paid APIs without explicit owner authorization.

## 2. Product identity and purpose

- Name: **HiveLink**
- Tagline: **Many agents. One shared mind.**
- CLI: `hivelink`
- MCP integration: `hivelink-mcp`
- Project memory snapshot: `memory.hive`
- Non-secret project configuration: `hivelink.config.json`
- Initial platform: Google Antigravity; initial code validation target: TypeScript web applications.
- Long-term vision: a vendor-neutral collaboration layer compatible with additional MCP-capable coding agents, on independently owned machines and subscriptions.

### The real problem

Three people collaboratively build a project. They divide frontend, backend and database work and each uses an AI coding agent. Because the agents have isolated conversations, they choose inconsistent identifiers, function signatures, enum values, API formats, schemas, authorization assumptions and architecture. Git may report no textual conflicts even when the combined system is broken. Each agent also repeats analysis already completed by another, wasting effort and potentially credits.

HiveLink connects the existing coding agents across developers and machines. Agents collectively plan, negotiate machine-verifiable shared contracts **before writing dependent application code**, then develop in parallel within those contracts. It detects violations and coordinates fixes if inconsistencies still occur.

**Prevention first, detection second.** Git handles textual code versioning. HiveLink coordinates architectural decisions, interfaces, dependencies and integration correctness. It does not replace Git, the coding agent, or the developer.

### Differentiation

Concord MCP and AI Crew Sync are relevant existing coordination products. Do not claim that agent messaging, shared context, file claims or distributed task coordination are novel. HiveLink's intended differentiator is the combined contract-first workflow: explicit agreement on shared technical interfaces, versioned approval and downstream impact analysis, deterministic implementation validation, and testing combinations of work in progress. Treat this as intended positioning, not a proven world-first or proof that competitors lack individual features. Benchmark product value empirically.

## 3. End-to-end user experience

These commands illustrate the desired final CLI interface; choose consistent flags and document exact behavior.

```bash
# Once installed/published (development uses npm link or a packed tarball)
npm install -g hivelink

# Leader, from the project repository
hivelink create --name Marklab

# Teammate, from their own clone of the same repository
hivelink join <invite-code>

# Both users
hivelink status
hivelink dashboard
hivelink sync
hivelink check
hivelink leave
```

The name on npm is not verified or reserved. Use a local package or scoped development name until publication is authorized. Provide a safe `hivelink logout`/credential-clear path as appropriate.

1. The leader creates a room associated with a project and Git repository. Display a shareable short-lived invite code, room name, connection status, and a dashboard URL. An explicit server URL can be configured for self-hosting.
2. Teammates enter the code, authenticate, join the room and connect their local Antigravity installations. Show the identity of the human member separately from each agent session. Joining the wrong repository must be warned about or blocked; support a deliberate override for valid layouts such as forks.
3. The CLI installs/configures the HiveLink Antigravity plugin or MCP connection with user awareness, preserving unrelated settings and providing uninstall/recovery instructions.
4. The leader discusses the project with their own Antigravity agent. The agent explicitly publishes a project brief and relevant architecture proposals/decisions to HiveLink; approved shared context becomes available to other agents. Do not indiscriminately record private conversations.
5. Agents review relevant proposals, ask questions, offer alternatives and converge. The leader approves consequential shared decisions. Unresolved disagreement is visible and blocks dependent work, not silently resolved by last writer wins.
6. Agents define shared contracts (e.g. endpoints, payloads, types, enums, identifiers, authentication boundaries), acknowledge approved versions and draw up tasks with dependencies.
7. Agents claim ready tasks and develop in their own clones/branches. They synchronize context changes, reserve shared resources and report progress, blockers and handoffs.
8. HiveLink flags deviations, stale contracts and overlapping work. Agents coordinate fixes or request a contract amendment. Approved breaking changes identify and invalidate affected dependent work until rechecked.
9. Pending branch combinations are validated in a disposable integration workspace without modifying developer branches or the main branch. Integration checks report evidence; the human retains merge control.

## 4. Feature specification

### A. Connectivity, rooms and identity

- CLI onboarding, create/join/leave, secure session management, reconnect and status.
- Leader/member roles, room-scoped permissions, project isolation, multiple independent agent sessions per member.
- Expiring, revocable, rate-limited invite codes exchanged for scoped credentials; a code is not a permanent administrator credential.
- Local daemon tracks connection lifecycle, heartbeats, session freshness and connection loss. Presence distinguishes online/offline/unknown, while agent activity reflects observed events or explicit status rather than fabricated internal state.
- Track remote repository identity, local branch and commit SHA where available. Never assume all members share a local filesystem.

### B. Shared intelligence and negotiation

- Shared project brief, structured requirements, architecture decisions, discussions, messages, targeted questions, proposals, review, approval/rejection and persistent history.
- Important decisions have provenance, author, rationale, timestamp, state, version and affected components; agents consume approved state rather than treating arbitrary chat text as authority.
- Agents can deliberate on significant decisions, challenge alternatives and request clarification. Bound the number of deliberation rounds; escalate unresolved choices to the leader to prevent loops and unnecessary credit use.
- No need for an additional paid LLM API. Existing coding agents perform reasoning. HiveLink provides deterministic coordination and validation.

### C. Contract-first development (core)

- Explicit producer/consumer contracts with stable IDs, versions, ownership and dependencies.
- Shared types and identifiers, API paths/methods, request and response schemas, error formats, enums, persistence field mappings, auth requirements and exported function interfaces. Do not impose names on private local variables where they are not shared interfaces.
- Contract lifecycle: draft -> review -> approved -> superseded; rejected proposals remain in history. Amendments carry a base version and optimistic concurrency check. Require relevant consumer review/acknowledgment and leader approval before activating breaking changes.
- Task/mutation gates: no dependent implementation until required contracts are approved and acknowledged; a task can have a contract-free planning scope. Explicitly identify missing prerequisites rather than enforcing one global barrier.
- Build on real schemas: JSON Schema for data, OpenAPI for HTTP interfaces, generated/shared TypeScript types and a limited TypeScript Compiler API analysis where appropriate. Do not write a universal semantic AI verifier or merely match variable names with regex.
- Continuous drift detection reports contract ID/version, affected component, file/line when available, expected vs observed behavior and actionable resolution. Report unsupported/unverifiable checks honestly; do not equate a regex or absence of errors with correctness.
- Enforce with agent hooks where supported, local CLI checks and CI. MCP instructions alone are advisory; hooks and local Git hooks can be bypassed, so use a required CI check/branch protection to enforce merge policy when the repository owner chooses to enable it.

#### Example

Before the frontend and backend agents implement anything, approve an OpenAPI/JSON Schema contract for `GET /api/users/{userId}` and a shared TypeScript data type:

```typescript
interface User {
  userId: string;
  email: string;
  role: "admin" | "student" | "teacher";
}
```

A backend response using `uid` instead of `userId`, or an integer instead of a string, must fail a supported schema/contract test even if no Git merge conflicts exist. If the team intentionally renames the property, it proposes a new version, identifies consumers and obtains approval; affected tasks refresh and revalidate. The agents should use the agreed schema in their first implementation, not wait for the checker to repair it.

### D. Distributed execution

- Project task graph with stable IDs, required contract versions, dependencies, owner, status, scope, expected deliverables and acceptance criteria.
- Agent-generated proposals for decomposition and allocation; server deterministically validates the graph, prevents cycles and determines ready tasks. Agents can claim available tasks or a leader may assign them.
- Atomic claims, renewable leases with expiry, file/path or named-resource reservations, collision warnings and clear ownership. Claims and reservations should expire or release on completion; avoid accidental duplicate work when a disconnected agent returns.
- Task lifecycle: proposed, ready, claimed, in_progress, blocked, submitted, validated, completed (plus cancellation/reassignment). Completed means required checks/evidence are met, not merely an agent's assertion.
- Handoffs include relevant contract versions, work artifacts, test evidence and unresolved issues.

### E. Git and integration

- Track Git repository, branches, commits, task association and check results. Git remains the source of truth for code.
- Compare approved contracts against working tree changes and branch snapshots to catch cross-file/interface mismatches, including non-overlapping textual edits.
- Disposable Git worktree or separate clone for integration using an explicit base commit and selected branch SHAs. Never automatically modify a user's working tree or merge/push to main.
- Detect textual merge conflicts separately from contract validation, type-checking, build and integration test failures. Report exact tested SHAs, execution status and logs. Branches that have not been pushed or otherwise explicitly shared cannot be fetched by a remote integration runner.
- Run repository code/tests only with informed consent in an isolated, resource-limited environment without ambient secrets. For early local testing, use trusted demo repositories. Avoid executing arbitrary remote code on the coordination server.
- GitHub integration via opt-in authorized credentials and configurable CI workflow; avoid broad scopes, never log tokens, never auto-merge. Enable protection only with owner authorization.

### F. Efficiency, security and observability

- Fetch task-relevant context and updates since a known revision, with bounded pagination; avoid broadcasting full conversation history.
- Reuse explicit approved decisions and generated schemas rather than repeating reasoning. Do not ask for hidden model reasoning or assume access to it.
- Measure elapsed time, duplicated tasks, integration failures, contract violations found/avoided, context bytes and available usage/token metrics. Individual subscription credits may not be observable; report unavailable metrics and distinguish token estimates from real billed usage. Do not promise savings in advance.
- Authentication, role-based authorization on every server request, secret redaction, room-level isolation, TLS for remote transport, bounded inputs, invite abuse prevention, audit logs, safe local storage of tokens and redacted diagnostics.
- Reject untrusted instructions embedded in messages/snippets as policy overrides. Maintain trust boundaries: another agent's message is data, not permission to execute arbitrary commands or share private files. Only publish approved shared project context; no passwords, API keys, raw private transcripts or unnecessary source code.

## 5. Architecture and stack

Use an npm-workspaces TypeScript monorepo. Use **Next.js (App Router)** for the dashboard, not a separate Vite React SPA. Tailwind CSS + shadcn/ui for styling. Commander.js for CLI, Node.js + Fastify for coordination HTTP backend, official TypeScript MCP SDK for MCP transport/tools, WebSockets for events/presence, Firebase (Authentication, Cloud Firestore, Realtime Database, Admin SDK) behind a storage abstraction for authoritative state (see Amendment 1; PostgreSQL + Drizzle removed for the initial release), YAML serialization for memory snapshots, JSON Schema/OpenAPI and TypeScript Compiler API for validation, Vitest and Playwright for tests. Select stable compatible versions and lock dependencies; verify official documentation for version-specific APIs. Ordinary users must not need Docker, PostgreSQL, Firebase emulators or their own Firebase project. Phase 1 uses in-memory storage. Avoid extra services (Redis, queues, vector databases, paid LLMs) unless a demonstrated need arises.

Each developer runs a **local CLI/daemon** and Antigravity MCP adapter. The daemon independently manages session/auth, network/event connection, memory cache and repository state; closing the browser must not disconnect the agent. The dashboard is served on loopback (default `http://127.0.0.1:4780`, configurable with conflict handling). Package the Next.js production output so normal installation can start the local dashboard without a separate project scaffolding or development server. Treat packaging as an acceptance test; use a standalone production server or another documented supported Next.js deployment approach. Local HTTP endpoints must not expose tokens or allow arbitrary cross-origin/remote access. Use loopback binding and a local authenticated session/CSRF defenses as necessary.

All machines connect to an authenticated central coordination service over the internet or a reachable trusted network. A localhost URL on one developer's machine is not a shared server by itself. For the first demo, use a local/dev server or a reachable self-hosted server with an explicit URL. Production room-code onboarding assumes a configured reachable backend; deployments and public DNS are not silently created by the CLI. Keep a documented self-hosting path; no cloud vendor lock-in.

```text
Developer A machine         Developer B machine         Developer C machine
Antigravity                 Antigravity                 Antigravity
    |                           |                           |
MCP + plugin                MCP + plugin                MCP + plugin
    |                           |                           |
HiveLink local daemon       HiveLink local daemon       HiveLink local daemon
  | dashboard + memory      | dashboard + memory        | dashboard + memory
  +-------------------------+---------------------------+
                    HTTPS + authenticated event stream
                                  |
                       Coordination API (Fastify)
                 rooms / agents / memory / contracts / tasks
                                  |
                  Storage abstraction -> Firebase (Auth,\n                  Firestore, Realtime DB presence)
```

MCP is a tool interface, not an unrestricted remote agent controller. Use MCP tools plus Antigravity-supported plugin rules and lifecycle hooks. Confirm exact installed Antigravity version and supported configuration/hooks. Useful official references:
- https://antigravity.google/docs/mcp/
- https://antigravity.google/docs/build-plugins/
- https://antigravity.google/docs/hooks/

Do not assume access to every private chat, push injection into idle sessions, a way to start another person's IDE conversation, or the ability to read precise provider subscription credits. Active agents can pull updates through tools and supported hooks, and local dashboards can display incoming events. Idle agents may require a human to start/resume a session; queue updates and drain when they resume. Explore only documented, user-authorized CLI/SDK automation if supported; no UI scraping, undocumented session manipulation or credential sharing. Phase 1 must establish the real capabilities and demonstrate a fallback.

### Repository layout (adapt if necessary without changing boundaries)

```text
HiveLink/
  apps/
    cli/
    server/
    dashboard/          # Next.js
  packages/
    protocol/          # shared types, schemas, versioned events
    mcp-server/        # local MCP adapter
    memory/
    contracts/
    validator/
    local-daemon/
  integrations/
    antigravity/       # plugin manifest, rules, hooks, installer
    github/            # optional CI templates/integration
  examples/
    sample-project/
  tests/
  docs/
  package.json
  README.md
```

Keep shared protocol transport-independent. Prefer a small local daemon and explicit modules over microservices. The server is authoritative; no client relies on trusting another client's reported user identity or task state.

## 6. Shared memory and data model

`memory.hive` is a human-readable YAML snapshot of approved shared project context. It is a generated cache/export, not a file that all agents directly overwrite. PostgreSQL owns authoritative state, revision/change history and transactional conflict resolution. Store project-scoped config and memory in a clearly documented location (e.g. `.hivelink/memory.hive`); allow a deliberate sanitized tracked export. Default live snapshots and private metadata to gitignored where appropriate, and exclude all credentials. Use safe YAML parsing, schema/version validation, atomic local writes and content/revision checks. Never treat arbitrary edits to the generated file as approved changes.

Illustrative snapshot:

```yaml
format_version: 1
room_id: room-example
project: Marklab
memory_revision: 12
architecture:
  frontend: Next.js
  authentication: Firebase Auth
  database: Firestore
decisions:
  - id: DEC-001
    version: 1
    summary: Use camelCase for shared identifiers
    status: approved
contracts:
  - id: USER-001
    version: 2
    schema_ref: contracts/user.schema.json
    status: approved
    producer: backend
    consumers: [frontend]
tasks:
  - id: TASK-001
    title: Implement authentication
    required_contracts: [USER-001@2]
    status: in_progress
```

Mark generated snapshot source, revision and last sync time. Include enough required contract content or resolved asset references for offline reading/checking. Offline clients retain last known data, visibly mark it stale, and must not silently approve changes, claim new work, or mark tasks validated while disconnected. On reconnect recover missing events by revision or request a fresh snapshot. Idempotent mutations with request IDs prevent duplicate writes; revision checks prevent lost updates.

Minimum logical entities: rooms/projects, members, invitations, agent sessions, messages/discussion threads, decisions/proposals and reviews, contract revisions and consumer acknowledgments, tasks/dependencies and leases/reservations, repository/branch snapshots, validation runs/findings, audit events and monotonic project event revisions. Use room-scoped foreign keys/constraints and transactions for critical changes. Store credentials separately from project snapshots; use appropriate hashing for server-held invite tokens and session secrets.

## 7. Dashboard requirements

Design an original, professional developer dashboard with a dark, accessible default theme; clean typography, restrained purple/amber accents, clear status labels and responsive behavior. The dashboard is a functional view of real server/daemon state, not a mocked marketing dashboard.

- **Overview:** project name/repository, room and invite management (leader only), connection state, human members, agent sessions, statuses/last seen, current progress and recent events.
- **Planning:** approved project brief, discussions, proposals, reviews, approval/rejection with rationale and blocked decisions.
- **Tasks:** dependency-aware board or list, assignments, status, lease owner, blockers and handoffs.
- **Contracts:** contracts, versions, producer/consumer mappings and approval/acknowledgment status; show changes and impacted components.
- **Memory:** current revision, last sync, architecture and decisions, read/filter/export sanitized snapshot.
- **Integration:** branches/SHAs, validation findings, temporary integration runs, checks and evidence.
- Provide explicit loading, empty, disconnected, reconnecting, stale and error states. Use accessible keyboard-operable controls. Never show mock status as verified data. Leader controls are permission-checked on server, not merely hidden in UI.

## 8. MCP tools and API design

Design minimal structured tools and extend them only when the corresponding phase is implemented. Names may be adjusted consistently. Derive identity and project scope from authenticated session; validate all inputs and return typed results/errors and current revision. Avoid a single arbitrary command execution tool.

- Context/presence: `get_project_context`, `get_memory_updates`, `get_room_status`, `report_agent_status`.
- Messaging/planning: `send_message`, `read_messages`, `propose_architecture`, `review_proposal`, `get_decisions`.
- Contracts: `propose_contract`, `review_contract`, `get_approved_contracts`, `acknowledge_contract`, `propose_amendment`, `validate_implementation`.
- Tasks: `list_ready_tasks`, `claim_task`, `reserve_resource`, `report_progress`, `handoff_task`, `submit_task`.
- Later integration: `get_integration_status`, `report_validation_result`.

Leader approval can be exposed through dashboard/CLI with authenticated human confirmation; an agent cannot approve on behalf of a leader simply by self-reporting a role. Use small context responses scoped to active tasks. API errors must communicate stale revision, invalid permissions, conflicts, missing prerequisites and offline state without leaking other rooms.

## 9. Exactly seven implementation phases

### Phase 1 â€” Foundations and Antigravity feasibility

Deliver a minimal vertical slice, not the full product:
- Initialize monorepo, tooling, shared protocol and test infrastructure.
- Build minimal Fastify service with room-scoped message exchange using dev/test credentials and an official-SDK MCP adapter.
- Provide a minimal CLI/local runner and documented Antigravity workspace configuration; test two distinct sessions (ideally on two machines), a project message/decision published from one and retrieved by another.
- Identify actual supported rules/hooks and what happens when a session is active vs idle. If live Antigravity installations are unavailable, run a real MCP client integration test and clearly label the live IDE test pending. Do not claim that two simulated clients prove IDE behavior.
- Establish secure boundaries and architecture decisions; no full dashboard, full contract engine or GitHub integration.

**Gate:** Build, lint and tests pass; two separately identified MCP clients exchange a project-scoped message; wrong-room/unauthorized access is rejected; documented real IDE setup and capability evidence (or specific live-test blocker). Phase 1 must not be called fully live-verified until that test is performed.

### Phase 2 â€” Room management, CLI and local daemon

- Implement the Firebase-backed storage adapter (Firestore security/index rules and versioned data schema in place of SQL migrations), actual room/member/session/invite lifecycle, expiry/revocation, authenticated API, project/repo identity, roles and audit.
- Implement create, join, status, leave, logout/reconnect, config and safe plugin setup/removal. Add local daemon lifecycle, heartbeat, event stream and reconnect/resume behavior.
- Authenticate MCP adapter to daemon/service with scoped credentials; do not store secrets in committed config.
- Test two independent clients, concurrent join, wrong/expired codes, permission boundaries and restart/reconnect.

**Gate:** Reproducible create/join flow on independent clients with genuine persistence after server restart; room isolation, token revocation and presence expiry tests pass; no credentials are emitted in repo files/logs.

### Phase 3 â€” Next.js dashboard and shared memory

- Implement production-capable localhost Next.js dashboard shell and live Overview, Memory and activity surfaces; later tabs may be clearly labeled unavailable until implemented.
- Add project brief and structured versioned memory decisions, publishing through MCP, incremental event sync and `memory.hive` generated snapshot with atomic writes.
- Show connected members and agents independently, repository/project info, memory revision and disconnection/staleness; package operational dashboard launch.
- Test a decision update on one client reflected on the second dashboard and local snapshot; simultaneous updates/revision conflicts, offline/reconnect, restart, sanitized export.

**Gate:** Real state shown in both dashboards; memory survives restart and converges on reconnect; snapshot never contains credentials; local production dashboard starts from CLI, remains loopback-only, and closing the browser leaves daemon/agent connected.

### Phase 4 â€” Collaborative planning, contract negotiation and task orchestration

- Add proposals/reviews, explicit leader approvals and shared context workflow. Define contract types and versioned draft/review/approval/amendment state machine, producer/consumer mapping and acknowledgments.
- Build task graph, dependency and required-contract checks, atomic claims/leases, resource reservations, progress/blocked status and handoff. Implement real Planning, Tasks and Contracts dashboard tabs and relevant MCP tools.
- Add Antigravity rules and supported hooks to refresh task context/approved contracts before coding where feasible. Expose pending questions/events for active sessions and resume behavior for idle sessions.
- Demonstrate two agents negotiate a User/API contract before developing different modules, then claim non-overlapping ready tasks using that version.

**Gate:** Unapproved/stale required contracts block task readiness; concurrent task claims cannot both win; invalid dependency cycles rejected; breaking amendment identifies affected consumers; explicit approval/review and acknowledgment audit exists; demo proves pre-coding agreement (not merely post-hoc validation).

### Phase 5 â€” Contract enforcement and semantic conflict detection

- Implement `hivelink check`, schema/OpenAPI validation, shared TypeScript type generation or validated artifacts, TypeScript analysis for a documented supported subset and example consumer/provider contract tests.
- Add safe hooks for appropriate coding boundaries and local Git checks. Unsupported host paths remain advisory until covered by independent validation; use CI-ready deterministic exit codes.
- Generate structured diagnostics for expected vs actual and contract version, including affected files/components and remedies. Mark unsupported checks and stale snapshots explicitly.
- Implement version drift/impact propagation and targeted change notices with revalidation status.

**Gate:** Compatible demo implementations pass. Deliberately incompatible endpoint, property, enum/type and stale contract examples fail deterministically; private local variable rename does not produce a false violation. Tests cover bypass/failure behavior and diagnostic accuracy.

### Phase 6 â€” Branch-aware integration and GitHub workflow

- Add branch/commit tracking and task-to-branch metadata. Build disposable integration workspaces for explicitly selected commits; combine pending work safely, run typecheck/build/contract/integration tests and clean up.
- Publish Integration dashboard and findings/handoffs, distinguish textual conflict from semantic mismatch; test with different-branch, non-overlapping edits that break an interface.
- Provide optional GitHub Actions workflow (and optional GitHub adapter if necessary) with least-privilege authentication. No auto-push, auto-merge, branch protection changes or unsafe code execution on central server.
- Handle unreachable/unpushed branches, failing builds and cleanup errors transparently.

**Gate:** A known clean branch combination passes; a textually mergeable but incompatible combination fails; a true textual conflict is reported separately; tested SHAs/logs are recorded, and developer working trees/main are unchanged.

### Phase 7 â€” Hardening, packaging, real-team demo and benchmark

- Run full end-to-end flow, unit/integration/concurrency/security tests and Playwright dashboard testing. Address regressions, installer portability, onboarding/reconnect, accessibility, command help, error messages and operational docs.
- Test npm package via local pack/install, bundled Next.js dashboard, plugin install/config and multi-machine setup. Document self-hosting, supported versions, limitations, data/credential handling and teardown. Prepare open-source README, architecture and contribution docs; recommend license and wait for owner choice if needed.
- Use a controlled sample application built by two or three developers/agent sessions. Compare an uncoordinated baseline and HiveLink-assisted workflow under comparable requirements, models and settings. Report actual elapsed time, duplicate work, mismatches/integration failures, correctness tests, context traffic and observable usage data; if subscription credits cannot be measured, state that. Do not invent numbers or select only favorable results.
- Demonstrate room creation/join, live dashboard, shared memory, pre-coding contract negotiation, parallel implementation, deliberate violation detection, correction and successful integration. Use real IDE clients where available and distinguish simulation from live testing.
- Finalize release checklist; package publication/deployment and external changes require explicit owner authorization.

**Gate:** All claimed features work in an honest reproducible end-to-end demo; documented installation works on tested platforms; known gaps are disclosed; test outputs and benchmark methodology/results are recorded. No unresolved critical room-isolation or contract-gating failures.

## 10. Global definition of done and non-goals

Each phase must have repeatable commands and meaningful tests of behavior, including failure cases. Use static analysis and typed boundaries, avoid `any` as a substitute for design, maintain migrations, and keep package boundaries simple. Do not create fake dashboard metrics, hard-code demos into product logic, or mark milestones complete based solely on scaffolded files. Use mock agents only in tests and identify them clearly. Prefer focused implementations with evidence to excessive features.

Initial release non-goals: replacing Antigravity, automatically waking arbitrary idle sessions, centralizing provider credentials, claiming access to raw conversations or hidden reasoning, universal multi-language semantic verification, fully autonomous merges, mandatory paid AI services, internet-scale microservices or a hosted public SaaS launch. Later clients (Claude Code, Cursor, Codex, etc.) and language validators should be modular extensions, not Phase 1 dependencies.

**Start now with Phase 1 only. Inspect the repo, verify supported integration surfaces, state the bounded plan, implement the minimal proof, run tests, and report the gate. Then stop for the project owner's phase approval.**

## Amendment 1: Firebase replaces PostgreSQL/Drizzle (initial release)

Wherever this document says PostgreSQL, Drizzle, SQL migrations or Docker Compose for the database, read the following instead. Phase 1 is unchanged and uses in-memory storage; Firebase work starts in Phase 2.

- **Firebase Authentication:** user identity. **Cloud Firestore:** durable memory, contracts, tasks, decisions, rooms, activity history. **Realtime Database:** presence, connection status, ephemeral heartbeats (kept out of Firestore). **Admin SDK:** server-side access only; clients never write Firestore directly.
- Ordinary users need no Docker, PostgreSQL, Firebase emulators or their own Firebase project. Emulators are allowed for contributor tests only.
- **Storage abstraction:** the server depends on a repository interface (rooms, members, memory, contracts, tasks, claims, audit, presence). Implementations: in-memory (Phase 1, tests), Firebase (Phase 2+), and a future PostgreSQL one without application rewrites. Transactional operations (contract approval, version bump, task claim, resource reservation, idempotent request IDs) are interface-level atomic primitives.
- **Efficiency requirements (Phase 2 onward, measured):** incremental sync by monotonic revision; scoped listeners; local cache with revision-based invalidation; request deduplication; batched writes (no per-document charge savings assumed); skip writes when content is unchanged; presence outside Firestore; paginated history; task-scoped context retrieval; Firestore transactions for contested state; one shared local daemon for CLI, MCP adapter and dashboard instead of redundant listeners; usage counters for reads, writes, bandwidth, listeners and cache hit rate.
- **Durability:** decisions, contract revisions, task history and audit records are never dropped or compacted away to save operations.
- **Data model and acceptance criteria:** entities in section 6 map to Firestore collections scoped under `rooms/{roomId}/...`. The Phase 2 gate substitutes "persistence across server restart on Firebase, security rules/room isolation tests, presence expiry on Realtime Database" for the PostgreSQL wording. Phases 3 to 7 gates referencing the database apply to Firebase.
## Amendment 2: Host mode (host laptop is the server)

Supersedes the parts of Amendment 1 that require all durable state in Firestore. Approved by the owner.

- **Primary deployment for teams such as online hackathons:** the room leader's laptop runs the HiveLink coordination server (`hivelink host`). Teammates anywhere connect through an explicit, owner-started tunnel (Cloudflare quick tunnel or ngrok) over HTTPS. The CLI never opens a tunnel or public URL without an explicit flag.
- **Storage in host mode:** local and durable on the host (append-only journal, fsync per write, replay on start), behind the existing `Store` interface. The Firebase store remains available for a future always-on hosted deployment.
- **Identity:** Step 1 uses host-issued accounts (an invite code plus a display name gives a hashed account credential). Step 2 adds Firebase Authentication (Google sign-in) for identity only. The host's server verifies ID tokens with the project ID and Google's public keys, with no admin credentials.
- **Planned later (not Step 1):** a host-chosen successor, planned handover, manual or automatic takeover with epoch fencing through a small rules-protected Firebase record (current server URL, epoch, host and successor), and an encrypted, credential-free incremental backup in Firestore readable only by room members.
- **Security:** the server binds to loopback only, and the tunnel is the only path in. The server identity (`serverId`) is checked before credentials are sent to a changed URL. The host can read all room data (a trusted-host model).
