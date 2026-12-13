import { z } from "zod";
import { AuthorSchema } from "./memory.js";

/**
 * Phase 4: collaborative planning, contract negotiation and tasks.
 * All state changes go through one operation endpoint so every store applies the
 * same deterministic rules atomically per room.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const name = z.string().trim().min(1).max(60).regex(/^[A-Za-z0-9 ._/:{}-]+$/, "use letters, digits, spaces and . _ / : { } -");

export const ProposalIdSchema = z.string().regex(/^PRO-\d{3,6}$/);
export const ContractIdSchema = z.string().regex(/^CON-\d{3,6}$/);
export const TaskIdSchema = z.string().regex(/^TASK-\d{3,6}$/);
/** CON-001@2 */
export const ContractRefSchema = z.string().regex(/^CON-\d{3,6}@\d{1,6}$/);

export const PLANNING_LIMITS = { maxRounds: 3, specMaxChars: 32_000, leaseMinutesDefault: 30, leaseMinutesMax: 240, reservationMinutesMax: 480 } as const;

// ---- entities ------------------------------------------------------------------

export const ReviewVerdictSchema = z.enum(["support", "object", "question", "alternative"]);
export type ReviewVerdict = z.infer<typeof ReviewVerdictSchema>;
export const ReviewSchema = z.object({ author: AuthorSchema, verdict: ReviewVerdictSchema, comment: z.string(), round: z.number().int(), at: z.string() });
export type Review = z.infer<typeof ReviewSchema>;

export const ProposalStatusSchema = z.enum(["open", "escalated", "approved", "rejected", "withdrawn"]);
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;
export const ProposalSchema = z.object({
  id: ProposalIdSchema,
  version: z.number().int().positive(),
  title: z.string(),
  body: z.string(),
  alternatives: z.array(z.string()),
  affects: z.array(z.string()),
  status: ProposalStatusSchema,
  round: z.number().int().positive(),
  reviews: z.array(ReviewSchema),
  author: AuthorSchema,
  decision: z.object({ by: AuthorSchema, outcome: z.enum(["approved", "rejected"]), rationale: z.string(), at: z.string() }).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Proposal = z.infer<typeof ProposalSchema>;

export const ContractKindSchema = z.enum(["http", "type", "enum", "other"]);
export type ContractKind = z.infer<typeof ContractKindSchema>;
export const ContractStatusSchema = z.enum(["review", "approved", "superseded", "rejected"]);
export type ContractStatus = z.infer<typeof ContractStatusSchema>;

export const ContractChangeSchema = z.object({ path: z.string(), change: z.string(), breaking: z.boolean() });
export type ContractChange = z.infer<typeof ContractChangeSchema>;

export const ContractVersionSchema = z.object({
  version: z.number().int().positive(),
  status: ContractStatusSchema,
  summary: z.string(),
  /** JSON: for "http" { method, path, request?, response?, errors? }; for "type"/"enum" a JSON Schema. */
  spec: z.unknown(),
  producers: z.array(z.string()),
  consumers: z.array(z.string()),
  /** Differences from the previous approved version, computed by HiveLink (not self-reported). */
  changes: z.array(ContractChangeSchema),
  breaking: z.boolean(),
  baseVersion: z.number().int().nonnegative(),
  author: AuthorSchema,
  reviews: z.array(ReviewSchema),
  acks: z.array(z.object({ component: z.string(), by: AuthorSchema, at: z.string() })),
  decision: z.object({ by: AuthorSchema, outcome: z.enum(["approved", "rejected"]), rationale: z.string(), at: z.string() }).optional(),
  createdAt: z.string(),
});
export type ContractVersion = z.infer<typeof ContractVersionSchema>;

export const ContractSchema = z.object({
  id: ContractIdSchema,
  name: z.string(),
  kind: ContractKindSchema,
  /** Every version ever proposed, oldest first. */
  versions: z.array(ContractVersionSchema),
});
export type Contract = z.infer<typeof ContractSchema>;

export const TaskStatusSchema = z.enum(["proposed", "ready", "claimed", "in_progress", "blocked", "submitted", "validated", "completed", "cancelled"]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskSchema = z.object({
  id: TaskIdSchema,
  version: z.number().int().positive(),
  title: z.string(),
  description: z.string(),
  component: z.string().optional(),
  scope: z.array(z.string()),
  deliverables: z.array(z.string()),
  acceptance: z.array(z.string()),
  dependsOn: z.array(TaskIdSchema),
  requiredContracts: z.array(ContractRefSchema),
  requiredProposals: z.array(ProposalIdSchema),
  /** Planning-only work (research, design) needs no approved contracts. */
  planningOnly: z.boolean(),
  /** Stored lifecycle state. "ready" is derived; see readiness. */
  status: TaskStatusSchema,
  claim: z.object({ by: AuthorSchema, leaseExpiresAt: z.string(), claimedAt: z.string() }).optional(),
  notes: z.array(z.object({ by: AuthorSchema, kind: z.enum(["progress", "blocked", "handoff", "submit", "complete", "cancel", "stale"]), text: z.string(), at: z.string() })),
  evidence: z.array(z.string()),
  author: AuthorSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof TaskSchema>;

export const ReservationSchema = z.object({ resource: z.string(), by: AuthorSchema, taskId: z.string().optional(), expiresAt: z.string(), at: z.string() });
export type Reservation = z.infer<typeof ReservationSchema>;

/** Phase 5: the latest `hivelink check` result per member and component. */
export const CheckResultSchema = z.object({
  contract: ContractRefSchema,
  status: z.enum(["pass", "fail", "unverified"]),
  errors: z.number().int().nonnegative(),
  warnings: z.number().int().nonnegative(),
});
export type CheckResult = z.infer<typeof CheckResultSchema>;
export const CheckRecordSchema = z.object({
  by: AuthorSchema,
  component: z.string().optional(),
  commit: z.string().optional(),
  summary: z.string(),
  results: z.array(CheckResultSchema),
  at: z.string(),
});
export type CheckRecord = z.infer<typeof CheckRecordSchema>;

/** Phase 6: a teammate's branch, its commit and (optionally) the task it implements. */
export const ValidationSchema = z.object({
  kind: z.enum(["tests", "build", "lint", "typecheck", "contract", "other"]),
  status: z.enum(["pass", "fail"]),
  summary: z.string(),
});
export type Validation = z.infer<typeof ValidationSchema>;
export const BranchRecordSchema = z.object({
  by: AuthorSchema,
  branch: z.string(),
  commit: z.string(),
  taskId: z.string().optional(),
  component: z.string().optional(),
  /** True when the commit is on the branch's upstream, so teammates can fetch it. */
  pushed: z.boolean(),
  validations: z.array(ValidationSchema.extend({ at: z.string() })),
  at: z.string(),
});
export type BranchRecord = z.infer<typeof BranchRecordSchema>;

export const IntegrationFindingKindSchema = z.enum([
  "unreachable_ref",
  "textual_conflict",
  "integration_type_error",
  "branch_type_error",
  "contract_violation",
  "command_failed",
  "cleanup_failed",
]);
export type IntegrationFindingKind = z.infer<typeof IntegrationFindingKindSchema>;
export const IntegrationRecordSchema = z.object({
  runId: z.string(),
  by: AuthorSchema,
  status: z.enum(["pass", "fail", "conflict", "error"]),
  base: z.object({ ref: z.string(), sha: z.string() }),
  branches: z.array(z.object({ ref: z.string(), sha: z.string(), taskId: z.string().optional() })),
  mergedSha: z.string().optional(),
  /** The runner's working tree, HEAD and branches were compared before and after the run. */
  userTreeUnchanged: z.boolean().optional(),
  steps: z.array(z.object({ name: z.string(), status: z.enum(["pass", "fail", "skipped", "error"]), ms: z.number().int().nonnegative(), detail: z.string().optional() })),
  findings: z.array(z.object({ kind: IntegrationFindingKindSchema, message: z.string(), files: z.array(z.string()).optional(), branch: z.string().optional() })),
  summary: z.string(),
  at: z.string(),
});
export type IntegrationRecord = z.infer<typeof IntegrationRecordSchema>;

export const PlanningStateSchema = z.object({
  proposals: z.array(ProposalSchema),
  contracts: z.array(ContractSchema),
  tasks: z.array(TaskSchema),
  reservations: z.array(ReservationSchema),
  /** Added in Phase 5; absent in older stored plans. */
  checks: z.array(CheckRecordSchema).default([]),
  /** Added in Phase 6. */
  branches: z.array(BranchRecordSchema).default([]),
  integrations: z.array(IntegrationRecordSchema).default([]),
  counters: z.object({ proposal: z.number().int(), contract: z.number().int(), task: z.number().int() }),
});
export type PlanningState = z.infer<typeof PlanningStateSchema>;

/** Computed by the server for each task: why it is or is not ready. */
export const ReadinessSchema = z.object({ ready: z.boolean(), missing: z.array(z.string()) });
export type Readiness = z.infer<typeof ReadinessSchema>;

export const PlanningViewSchema = PlanningStateSchema.extend({
  revision: z.number().int().nonnegative(),
  readiness: z.record(z.string(), ReadinessSchema),
});
export type PlanningView = z.infer<typeof PlanningViewSchema>;

// ---- operations ------------------------------------------------------------------

const list = (max: number, itemMax: number) => z.array(z.string().trim().min(1).max(itemMax)).max(max);
const spec = z.unknown().refine((v) => v !== null && typeof v === "object" && !Array.isArray(v), "spec must be a JSON object").refine((v) => JSON.stringify(v).length <= PLANNING_LIMITS.specMaxChars, "spec is too large");

export const PlanningOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("proposal.create"), title: text(160), body: text(8000), alternatives: list(8, 1000).optional(), affects: list(12, 60).optional() }),
  z.object({ op: z.literal("proposal.review"), proposalId: ProposalIdSchema, verdict: ReviewVerdictSchema, comment: text(4000) }),
  z.object({ op: z.literal("proposal.revise"), proposalId: ProposalIdSchema, baseVersion: z.number().int().positive(), body: text(8000), alternatives: list(8, 1000).optional() }),
  z.object({ op: z.literal("proposal.decide"), proposalId: ProposalIdSchema, outcome: z.enum(["approved", "rejected"]), rationale: text(4000) }),
  z.object({ op: z.literal("proposal.withdraw"), proposalId: ProposalIdSchema }),

  z.object({ op: z.literal("contract.propose"), name, kind: ContractKindSchema, summary: text(4000), spec, producers: list(12, 60).min(1), consumers: list(12, 60) }),
  z.object({ op: z.literal("contract.amend"), contractId: ContractIdSchema, baseVersion: z.number().int().positive(), summary: text(4000), spec, producers: list(12, 60).min(1).optional(), consumers: list(12, 60).optional(), breaking: z.boolean().optional() }),
  z.object({ op: z.literal("contract.review"), contractId: ContractIdSchema, version: z.number().int().positive(), verdict: ReviewVerdictSchema, comment: text(4000) }),
  z.object({ op: z.literal("contract.ack"), contractId: ContractIdSchema, version: z.number().int().positive(), component: z.string().trim().min(1).max(60) }),
  z.object({ op: z.literal("contract.decide"), contractId: ContractIdSchema, version: z.number().int().positive(), outcome: z.enum(["approved", "rejected"]), rationale: text(4000) }),

  z.object({
    op: z.literal("task.create"),
    title: text(160),
    description: z.string().trim().max(4000).default(""),
    component: z.string().trim().min(1).max(60).optional(),
    scope: list(20, 200).default([]),
    deliverables: list(12, 300).default([]),
    acceptance: list(12, 300).default([]),
    dependsOn: z.array(TaskIdSchema).max(20).default([]),
    requiredContracts: z.array(ContractRefSchema).max(20).default([]),
    requiredProposals: z.array(ProposalIdSchema).max(20).default([]),
    planningOnly: z.boolean().default(false),
  }),
  z.object({
    op: z.literal("task.update"),
    taskId: TaskIdSchema,
    baseVersion: z.number().int().positive(),
    title: text(160).optional(),
    description: z.string().trim().max(4000).optional(),
    scope: list(20, 200).optional(),
    dependsOn: z.array(TaskIdSchema).max(20).optional(),
    requiredContracts: z.array(ContractRefSchema).max(20).optional(),
    requiredProposals: z.array(ProposalIdSchema).max(20).optional(),
  }),
  z.object({ op: z.literal("task.claim"), taskId: TaskIdSchema, leaseMinutes: z.number().int().min(5).max(PLANNING_LIMITS.leaseMinutesMax).optional() }),
  z.object({ op: z.literal("task.renew"), taskId: TaskIdSchema, leaseMinutes: z.number().int().min(5).max(PLANNING_LIMITS.leaseMinutesMax).optional() }),
  z.object({ op: z.literal("task.release"), taskId: TaskIdSchema, note: z.string().trim().max(2000).optional() }),
  z.object({ op: z.literal("task.progress"), taskId: TaskIdSchema, status: z.enum(["in_progress", "blocked"]), note: text(2000) }),
  z.object({ op: z.literal("task.handoff"), taskId: TaskIdSchema, note: text(4000), artifacts: list(12, 300).optional() }),
  z.object({ op: z.literal("task.submit"), taskId: TaskIdSchema, evidence: list(12, 500).min(1) }),
  z.object({ op: z.literal("task.complete"), taskId: TaskIdSchema, note: text(2000) }),
  z.object({ op: z.literal("task.cancel"), taskId: TaskIdSchema, note: text(2000) }),

  z.object({ op: z.literal("resource.reserve"), resource: z.string().trim().min(1).max(200), minutes: z.number().int().min(1).max(PLANNING_LIMITS.reservationMinutesMax).default(60), taskId: TaskIdSchema.optional() }),
  z.object({ op: z.literal("resource.release"), resource: z.string().trim().min(1).max(200) }),

  z.object({
    op: z.literal("check.report"),
    component: z.string().trim().min(1).max(60).optional(),
    commit: z.string().regex(/^[0-9a-f]{7,40}$/).optional(),
    summary: z.string().trim().min(1).max(300),
    results: z.array(CheckResultSchema).max(50),
  }),

  z.object({
    op: z.literal("branch.report"),
    branch: z.string().trim().min(1).max(200),
    commit: z.string().regex(/^[0-9a-f]{40}$/),
    taskId: TaskIdSchema.optional(),
    component: z.string().trim().min(1).max(60).optional(),
    pushed: z.boolean(),
    validation: z.object({ kind: ValidationSchema.shape.kind, status: ValidationSchema.shape.status, summary: z.string().trim().min(1).max(500) }).optional(),
  }),
  z.object({
    op: z.literal("integration.report"),
    runId: z.string().regex(/^int-[A-Za-z0-9_-]{6,40}$/),
    status: z.enum(["pass", "fail", "conflict", "error"]),
    base: z.object({ ref: z.string().max(200), sha: z.string().regex(/^[0-9a-f]{40}$/) }),
    branches: z.array(z.object({ ref: z.string().max(200), sha: z.string().regex(/^[0-9a-f]{40}$|^$/), taskId: TaskIdSchema.optional() })).max(10),
    mergedSha: z.string().regex(/^[0-9a-f]{40}$/).optional(),
    userTreeUnchanged: z.boolean(),
    steps: z.array(z.object({ name: z.string().max(80), status: z.enum(["pass", "fail", "skipped", "error"]), ms: z.number().int().nonnegative(), detail: z.string().max(500).optional() })).max(30),
    findings: z.array(z.object({ kind: IntegrationFindingKindSchema, message: z.string().max(1000), files: z.array(z.string().max(300)).max(30).optional(), branch: z.string().max(200).optional() })).max(50),
    summary: z.string().trim().min(1).max(300),
  }),
]);
export type PlanningOp = z.infer<typeof PlanningOpSchema>;
export type PlanningOpInput = z.input<typeof PlanningOpSchema>;

export const PlanningOpRequestSchema = z.object({
  requestId: z.string().min(8).max(128).regex(/^[A-Za-z0-9_.:-]+$/),
  op: PlanningOpSchema,
});
export type PlanningOpRequest = z.input<typeof PlanningOpRequestSchema>;

export const PlanningOpResponseSchema = z.object({
  revision: z.number().int(),
  duplicate: z.boolean(),
  /** Short human summary of what happened. */
  summary: z.string(),
  /** The proposal, contract or task the operation touched (by id), plus op-specific details. */
  result: z.record(z.string(), z.unknown()),
});
export type PlanningOpResponse = z.infer<typeof PlanningOpResponseSchema>;
