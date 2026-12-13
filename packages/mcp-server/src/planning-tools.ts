import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  ContractIdSchema,
  ContractKindSchema,
  ContractRefSchema,
  ProposalIdSchema,
  ReviewVerdictSchema,
  TaskIdSchema,
  type PlanningOpInput,
  type PlanningOpResponse,
  type PlanningView,
} from "@hivelink/protocol";

export interface PlanningClient {
  planning(): Promise<PlanningView>;
  planningOp(i: { requestId: string; op: PlanningOpInput }): Promise<PlanningOpResponse>;
  localCheck(i: { report?: boolean; strict?: boolean; component?: string }): Promise<Record<string, unknown>>;
  localBranchReport(i: { taskId?: string; component?: string; validation?: { kind: string; status: "pass" | "fail"; summary: string } }): Promise<Record<string, unknown>>;
}

type Guard = (fn: () => Promise<Record<string, unknown>>) => Promise<CallToolResult>;

const rid = z.string().min(8).max(128).regex(/^[A-Za-z0-9_.:-]+$/).optional().describe("Optional idempotency key; reuse it when retrying the same call");
const names = (max: number) => z.array(z.string().min(1).max(60)).max(max);
const specSchema = z.record(z.string(), z.unknown()).describe('JSON. For kind "http": { method, path, request?, response?, errors? } with JSON Schemas; for "type"/"enum": a JSON Schema');

/** Phase 4 tools: proposals, contracts, tasks and reservations. Agents can never approve or complete. */
export function registerPlanningTools(server: McpServer, client: PlanningClient, guarded: Guard, notice: string) {
  const run = async (op: PlanningOpInput, requestId?: string) => {
    const r = await client.planningOp({ requestId: requestId ?? randomUUID(), op });
    return { ...r };
  };

  server.registerTool(
    "propose_architecture",
    {
      title: "Propose an architecture or approach",
      description:
        "Opens a proposal (PRO-n) for the team to review: an approach, a stack choice, an API style. Teammates review it; the room leader approves or rejects it in the dashboard. " +
        "To revise your own proposal after reviews, pass proposal_id and base_version. Deliberation is capped at 3 rounds, then it goes to the leader.",
      inputSchema: {
        title: z.string().min(1).max(160),
        body: z.string().min(1).max(8000).describe("The proposal, its trade-offs and what it affects"),
        alternatives: z.array(z.string().min(1).max(1000)).max(8).optional(),
        affects: names(12).optional().describe("Components, e.g. api, web, db"),
        proposal_id: ProposalIdSchema.optional(),
        base_version: z.number().int().positive().optional(),
        request_id: rid,
      },
    },
    (a) =>
      guarded(async () =>
        a.proposal_id
          ? run({ op: "proposal.revise", proposalId: a.proposal_id, baseVersion: a.base_version ?? 0, body: a.body, ...(a.alternatives ? { alternatives: a.alternatives } : {}) }, a.request_id)
          : run({ op: "proposal.create", title: a.title, body: a.body, ...(a.alternatives ? { alternatives: a.alternatives } : {}), ...(a.affects ? { affects: a.affects } : {}) }, a.request_id),
      ),
  );

  server.registerTool(
    "review_proposal",
    {
      title: "Review a proposal",
      description: "Adds your review to an open proposal: support, object, question or alternative, with a reason. Reviewing does not approve anything.",
      inputSchema: { proposal_id: ProposalIdSchema, verdict: ReviewVerdictSchema, comment: z.string().min(1).max(4000), request_id: rid },
    },
    (a) => guarded(() => run({ op: "proposal.review", proposalId: a.proposal_id, verdict: a.verdict, comment: a.comment }, a.request_id)),
  );

  server.registerTool(
    "propose_contract",
    {
      title: "Propose an interface contract",
      description:
        "Proposes a shared interface (API endpoint, data type or enum) that more than one component depends on. It starts under review (CON-n v1). " +
        "Name the producers (who implement it) and consumers (who use it). Consumers must acknowledge it, and the room leader must approve it, before tasks that depend on it are ready.",
      inputSchema: {
        name: z.string().min(1).max(60).describe("e.g. User, POST /api/login"),
        kind: ContractKindSchema,
        summary: z.string().min(1).max(4000),
        spec: specSchema,
        producers: names(12).min(1),
        consumers: names(12),
        request_id: rid,
      },
    },
    (a) => guarded(() => run({ op: "contract.propose", name: a.name, kind: a.kind, summary: a.summary, spec: a.spec, producers: a.producers, consumers: a.consumers }, a.request_id)),
  );

  server.registerTool(
    "propose_amendment",
    {
      title: "Propose a contract amendment",
      description:
        "Proposes a new version of an existing contract. Pass base_version = the latest version you read. HiveLink computes the differences itself and marks breaking changes " +
        "(removed fields, type changes, new required fields...). The result lists impacted consumers and tasks. A breaking change needs every consumer's acknowledgment before the leader can approve it.",
      inputSchema: {
        contract_id: ContractIdSchema,
        base_version: z.number().int().positive(),
        summary: z.string().min(1).max(4000).describe("What changes and why"),
        spec: specSchema,
        producers: names(12).min(1).optional(),
        consumers: names(12).optional(),
        breaking: z.boolean().optional().describe("Set true to mark it breaking even if the diff finds nothing breaking"),
        request_id: rid,
      },
    },
    (a) =>
      guarded(() =>
        run(
          {
            op: "contract.amend",
            contractId: a.contract_id,
            baseVersion: a.base_version,
            summary: a.summary,
            spec: a.spec,
            ...(a.producers ? { producers: a.producers } : {}),
            ...(a.consumers ? { consumers: a.consumers } : {}),
            ...(a.breaking !== undefined ? { breaking: a.breaking } : {}),
          },
          a.request_id,
        ),
      ),
  );

  server.registerTool(
    "review_contract",
    {
      title: "Review a contract version",
      description: "Adds your review to a contract version under review. Reviewing does not approve it.",
      inputSchema: { contract_id: ContractIdSchema, version: z.number().int().positive(), verdict: ReviewVerdictSchema, comment: z.string().min(1).max(4000), request_id: rid },
    },
    (a) => guarded(() => run({ op: "contract.review", contractId: a.contract_id, version: a.version, verdict: a.verdict, comment: a.comment }, a.request_id)),
  );

  server.registerTool(
    "acknowledge_contract",
    {
      title: "Acknowledge a contract for a component",
      description:
        "Confirms that a consumer component (one listed in the contract's consumers) has read this contract version and will build against it. Only acknowledge for a component you work on, after the user agrees.",
      inputSchema: { contract_id: ContractIdSchema, version: z.number().int().positive(), component: z.string().min(1).max(60), request_id: rid },
    },
    (a) => guarded(() => run({ op: "contract.ack", contractId: a.contract_id, version: a.version, component: a.component }, a.request_id)),
  );

  server.registerTool(
    "get_approved_contracts",
    {
      title: "Get approved contracts",
      description:
        "Lists the current approved version of every contract, with its spec, producers, consumers and missing acknowledgments, plus versions still under review. " +
        "Call this before writing code that crosses a component boundary, and build exactly to the approved spec. Refer to a version as CON-n@v.",
      inputSchema: { contract_id: ContractIdSchema.optional() },
      annotations: { readOnlyHint: true },
    },
    ({ contract_id }) =>
      guarded(async () => {
        const p = await client.planning();
        const contracts = p.contracts
          .filter((c) => !contract_id || c.id === contract_id)
          .map((c) => {
            const approved = [...c.versions].reverse().find((v) => v.status === "approved");
            const review = c.versions.filter((v) => v.status === "review");
            const acked = new Set(approved?.acks.map((x) => x.component) ?? []);
            return {
              id: c.id,
              name: c.name,
              kind: c.kind,
              approved: approved
                ? { ref: `${c.id}@${approved.version}`, summary: approved.summary, spec: approved.spec, producers: approved.producers, consumers: approved.consumers, missingAcks: approved.consumers.filter((x) => !acked.has(x)) }
                : null,
              underReview: review.map((v) => ({ ref: `${c.id}@${v.version}`, summary: v.summary, breaking: v.breaking, changes: v.changes })),
            };
          });
        return { notice: notice, revision: p.revision, contracts };
      }),
  );

  server.registerTool(
    "validate_implementation",
    {
      title: "Check the code against approved contracts",
      description:
        "Runs hivelink check in this workspace: the TypeScript compiler compares code bound with a `// @hivelink CON-n@v` comment (or using the generated hivelink.contracts.ts types) " +
        "with the approved contracts, and reports each mismatch with file, line, expected and found values and a fix. Call it after changing code that crosses a component boundary and before submit_task. " +
        "Results are shared with the room. 'unverified' means HiveLink could not check something; do not report it as passing.",
      inputSchema: {
        component: z.string().min(1).max(60).optional().describe("The component this workspace implements, e.g. api or web"),
        strict: z.boolean().optional().describe("Also fail on warnings and unverified checks"),
      },
      annotations: { readOnlyHint: false },
    },
    (a) =>
      guarded(async () => {
        const r = await client.localCheck({ ...(a.component ? { component: a.component } : {}), ...(a.strict ? { strict: true } : {}) });
        const diagnostics = (Array.isArray(r["diagnostics"]) ? (r["diagnostics"] as Record<string, unknown>[]) : []).filter((d) => d["severity"] !== "note").slice(0, 30);
        return { ok: r["ok"], exitCode: r["exitCode"], summary: r["summary"], source: r["source"], contracts: r["contracts"], diagnostics, reported: r["reported"] };
      }),
  );

  server.registerTool(
    "report_validation_result",
    {
      title: "Report branch and validation result",
      description:
        "Tells the room which branch and commit this workspace is on (read from Git), the task it implements, and optionally a validation result you actually ran (tests, build, lint, typecheck). " +
        "Teammates use this to integrate your work. Report only results you observed; if the branch is not pushed, teammates cannot integrate it yet.",
      inputSchema: {
        task_id: TaskIdSchema.optional(),
        component: z.string().min(1).max(60).optional(),
        kind: z.enum(["tests", "build", "lint", "typecheck", "contract", "other"]).optional(),
        status: z.enum(["pass", "fail"]).optional(),
        summary: z.string().min(1).max(500).optional().describe("e.g. 'npm test: 42 passed, 0 failed'"),
      },
    },
    (a) =>
      guarded(async () => {
        if ((a.kind || a.status || a.summary) && !(a.kind && a.status && a.summary)) throw new Error("Give kind, status and summary together for a validation result.");
        return client.localBranchReport({
          ...(a.task_id ? { taskId: a.task_id } : {}),
          ...(a.component ? { component: a.component } : {}),
          ...(a.kind && a.status && a.summary ? { validation: { kind: a.kind, status: a.status, summary: a.summary } } : {}),
        });
      }),
  );

  server.registerTool(
    "get_integration_status",
    {
      title: "Get integration status",
      description:
        "Lists teammates' reported branches (commit, task, pushed, validations) and the latest integration runs: which commits were combined, and whether they merged cleanly, " +
        "conflicted textually, or merged but do not fit together (type or contract mismatch). People run integrations with hivelink integrate.",
      inputSchema: { task_id: TaskIdSchema.optional() },
      annotations: { readOnlyHint: true },
    },
    ({ task_id }) =>
      guarded(async () => {
        const p = await client.planning();
        const branches = p.branches.filter((b) => !task_id || b.taskId === task_id).map((b) => ({ by: b.by.displayName, branch: b.branch, commit: b.commit, taskId: b.taskId, component: b.component, pushed: b.pushed, validations: b.validations, at: b.at }));
        const integrations = p.integrations
          .filter((i) => !task_id || i.branches.some((b) => b.taskId === task_id))
          .slice(-5)
          .reverse()
          .map((i) => ({ runId: i.runId, by: i.by.displayName, status: i.status, summary: i.summary, base: i.base, branches: i.branches, findings: i.findings.slice(0, 10), at: i.at }));
        return { notice, revision: p.revision, branches, integrations };
      }),
  );

  server.registerTool(
    "list_ready_tasks",
    {
      title: "List tasks",
      description:
        "Lists tasks that are ready to claim (dependencies completed, required proposals and contracts approved and acknowledged, not claimed). " +
        "Set include_not_ready to also see the other tasks and exactly what each is missing. Also returns active resource reservations.",
      inputSchema: { include_not_ready: z.boolean().optional(), component: z.string().max(60).optional() },
      annotations: { readOnlyHint: true },
    },
    ({ include_not_ready, component }) =>
      guarded(async () => {
        const p = await client.planning();
        const tasks = p.tasks
          .filter((t) => !component || t.component === component)
          .filter((t) => include_not_ready || p.readiness[t.id]?.ready)
          .map((t) => ({
            id: t.id,
            version: t.version,
            title: t.title,
            status: t.status,
            component: t.component,
            scope: t.scope,
            deliverables: t.deliverables,
            acceptance: t.acceptance,
            dependsOn: t.dependsOn,
            requiredContracts: t.requiredContracts,
            ...(t.claim ? { claimedBy: t.claim.by.displayName, leaseExpiresAt: t.claim.leaseExpiresAt } : {}),
            ready: p.readiness[t.id]?.ready ?? false,
            missing: p.readiness[t.id]?.missing ?? [],
          }));
        return { notice, revision: p.revision, tasks, reservations: p.reservations.map((r) => ({ resource: r.resource, by: r.by.displayName, taskId: r.taskId, expiresAt: r.expiresAt })) };
      }),
  );

  server.registerTool(
    "create_task",
    {
      title: "Create a task",
      description:
        "Adds a task to the shared plan. List the tasks it depends on and the exact contract versions it builds on (CON-n@v); it becomes ready only when those are completed, approved and acknowledged. " +
        "Use planning_only for research or design work that needs no contracts. Cycles are rejected.",
      inputSchema: {
        title: z.string().min(1).max(160),
        description: z.string().max(4000).optional(),
        component: z.string().min(1).max(60).optional(),
        scope: z.array(z.string().min(1).max(200)).max(20).optional().describe("Files or folders this task will change"),
        deliverables: z.array(z.string().min(1).max(300)).max(12).optional(),
        acceptance: z.array(z.string().min(1).max(300)).max(12).optional().describe("How to check it is done"),
        depends_on: z.array(TaskIdSchema).max(20).optional(),
        required_contracts: z.array(ContractRefSchema).max(20).optional(),
        required_proposals: z.array(ProposalIdSchema).max(20).optional(),
        planning_only: z.boolean().optional(),
        request_id: rid,
      },
    },
    (a) =>
      guarded(() =>
        run(
          {
            op: "task.create",
            title: a.title,
            ...(a.description ? { description: a.description } : {}),
            ...(a.component ? { component: a.component } : {}),
            ...(a.scope ? { scope: a.scope } : {}),
            ...(a.deliverables ? { deliverables: a.deliverables } : {}),
            ...(a.acceptance ? { acceptance: a.acceptance } : {}),
            ...(a.depends_on ? { dependsOn: a.depends_on } : {}),
            ...(a.required_contracts ? { requiredContracts: a.required_contracts } : {}),
            ...(a.required_proposals ? { requiredProposals: a.required_proposals } : {}),
            ...(a.planning_only !== undefined ? { planningOnly: a.planning_only } : {}),
          },
          a.request_id,
        ),
      ),
  );

  server.registerTool(
    "claim_task",
    {
      title: "Claim a ready task",
      description:
        "Claims a ready task for this session with a lease (default 30 minutes). Only one claimant wins; if someone else got it you get CONFLICT. " +
        "Call it again on your own task to renew the lease. If the lease expires the task becomes claimable by others.",
      inputSchema: { task_id: TaskIdSchema, lease_minutes: z.number().int().min(5).max(240).optional(), request_id: rid },
    },
    (a) => guarded(() => run({ op: "task.claim", taskId: a.task_id, ...(a.lease_minutes ? { leaseMinutes: a.lease_minutes } : {}) }, a.request_id)),
  );

  server.registerTool(
    "report_progress",
    {
      title: "Report task progress",
      description: "Reports progress (in_progress) or a blocker (blocked) on a task you claimed. It does not renew the lease; call claim_task for that. Keep notes short and free of secrets.",
      inputSchema: { task_id: TaskIdSchema, status: z.enum(["in_progress", "blocked"]), note: z.string().min(1).max(2000), request_id: rid },
    },
    (a) => guarded(() => run({ op: "task.progress", taskId: a.task_id, status: a.status, note: a.note }, a.request_id)),
  );

  server.registerTool(
    "handoff_task",
    {
      title: "Hand off or release a task",
      description:
        "Releases a task you claimed so someone else can pick it up, with a handoff note (what is done, what is left, where things are). Your reservations for it are released too.",
      inputSchema: { task_id: TaskIdSchema, note: z.string().min(1).max(4000), artifacts: z.array(z.string().min(1).max(300)).max(12).optional(), request_id: rid },
    },
    (a) => guarded(() => run({ op: "task.handoff", taskId: a.task_id, note: a.note, ...(a.artifacts ? { artifacts: a.artifacts } : {}) }, a.request_id)),
  );

  server.registerTool(
    "submit_task",
    {
      title: "Submit a task for review",
      description:
        "Marks a task you claimed as submitted, with evidence (tests run and their results, files changed, commit). Only the room leader can mark it completed. Report only evidence you actually observed.",
      inputSchema: { task_id: TaskIdSchema, evidence: z.array(z.string().min(1).max(500)).min(1).max(12), request_id: rid },
    },
    (a) => guarded(() => run({ op: "task.submit", taskId: a.task_id, evidence: a.evidence }, a.request_id)),
  );

  server.registerTool(
    "reserve_resource",
    {
      title: "Reserve or release a resource",
      description:
        "Reserves a path or shared resource (e.g. src/api/users, db/migrations, port 3000) so teammates' agents avoid editing it at the same time. Overlapping paths held by others are refused. " +
        "Set release to true to release your reservation.",
      inputSchema: {
        resource: z.string().min(1).max(200),
        minutes: z.number().int().min(1).max(480).optional(),
        task_id: TaskIdSchema.optional(),
        release: z.boolean().optional(),
        request_id: rid,
      },
    },
    (a) =>
      guarded(() =>
        a.release
          ? run({ op: "resource.release", resource: a.resource }, a.request_id)
          : run({ op: "resource.reserve", resource: a.resource, ...(a.minutes ? { minutes: a.minutes } : {}), ...(a.task_id ? { taskId: a.task_id } : {}) }, a.request_id),
      ),
  );
}
