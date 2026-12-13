import {
  PLANNING_LIMITS,
  type Author,
  type Contract,
  type ContractVersion,
  type PlanningOp,
  type PlanningState,
  type Proposal,
  type Readiness,
  type Reservation,
  type Task,
} from "@hivelink/protocol";
import { diffSpecs } from "./schema-diff.js";

export interface Actor {
  author: Author;
  role: "leader" | "member";
  /** True only for a signed-in person (Firebase or host account), never for an agent session. */
  human: boolean;
}

export class PlanningError extends Error {
  constructor(
    readonly code: "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "STALE_REVISION" | "INVALID_INPUT",
    message: string,
    readonly currentVersion?: number,
  ) {
    super(message);
    this.name = "PlanningError";
  }
}

export const emptyPlanning = (): PlanningState => ({ proposals: [], contracts: [], tasks: [], reservations: [], checks: [], branches: [], integrations: [], counters: { proposal: 0, contract: 0, task: 0 } });

const pad = (n: number) => String(n).padStart(3, "0");
const iso = (d: Date) => d.toISOString();
const DONE = new Set(["completed", "validated", "cancelled"]);

function leaderOnly(actor: Actor, what: string) {
  if (!actor.human || actor.role !== "leader") {
    throw new PlanningError("FORBIDDEN", `Only the room leader, signed in as a person (dashboard or CLI), can ${what}. Agents cannot approve on anyone's behalf.`);
  }
}

const findProposal = (s: PlanningState, id: string) => s.proposals.find((p) => p.id === id) ?? fail("NOT_FOUND", `Proposal ${id} not found`);
const findContract = (s: PlanningState, id: string) => s.contracts.find((c) => c.id === id) ?? fail("NOT_FOUND", `Contract ${id} not found`);
const findTask = (s: PlanningState, id: string) => s.tasks.find((t) => t.id === id) ?? fail("NOT_FOUND", `Task ${id} not found`);
function fail(code: PlanningError["code"], message: string, currentVersion?: number): never {
  throw new PlanningError(code, message, currentVersion);
}
const versionOf = (c: Contract, v: number) => c.versions.find((x) => x.version === v) ?? fail("NOT_FOUND", `${c.id} has no version ${v}`);
const latestApproved = (c: Contract) => [...c.versions].reverse().find((v) => v.status === "approved");

const leaseLive = (t: Task, now: Date) => Boolean(t.claim && Date.parse(t.claim.leaseExpiresAt) > now.getTime());

/** Why a task is or is not ready to be claimed. Pure and deterministic. */
export function readiness(s: PlanningState, t: Task, now: Date): Readiness {
  const missing: string[] = [];
  if (DONE.has(t.status)) return { ready: false, missing: [`task is ${t.status}`] };
  for (const d of t.dependsOn) {
    const dep = s.tasks.find((x) => x.id === d);
    if (!dep) missing.push(`depends on ${d}, which does not exist`);
    else if (dep.status !== "completed" && dep.status !== "validated") missing.push(`${d} is not completed (${dep.status})`);
  }
  for (const p of t.requiredProposals) {
    const pr = s.proposals.find((x) => x.id === p);
    if (!pr) missing.push(`${p} does not exist`);
    else if (pr.status !== "approved") missing.push(`${p} is not approved (${pr.status})`);
  }
  if (!t.planningOnly) {
    for (const ref of t.requiredContracts) {
      const [id, vs] = ref.split("@") as [string, string];
      const c = s.contracts.find((x) => x.id === id);
      const v = c?.versions.find((x) => x.version === Number(vs));
      if (!c || !v) {
        missing.push(`${ref} does not exist`);
        continue;
      }
      if (v.status === "superseded") {
        const cur = latestApproved(c);
        missing.push(`${ref} was superseded${cur ? ` by v${cur.version}` : ""}; update the task to the current version and recheck the work`);
      } else if (v.status !== "approved") missing.push(`${ref} is not approved (${v.status})`);
      else {
        const acked = new Set(v.acks.map((a) => a.component));
        const pending = v.consumers.filter((x) => !acked.has(x));
        if (pending.length) missing.push(`${ref} not yet acknowledged by: ${pending.join(", ")}`);
      }
    }
  }
  if (leaseLive(t, now)) missing.push(`claimed by ${t.claim!.by.displayName} until ${t.claim!.leaseExpiresAt}`);
  else if (t.status !== "proposed" && t.status !== "ready") missing.push(`task is ${t.status}`);
  return { ready: missing.length === 0, missing };
}

/** The status to show: unclaimed tasks are "ready" or "proposed"; expired leases fall back. */
export function effectiveStatus(s: PlanningState, t: Task, now: Date): Task["status"] {
  const claimedStates = new Set(["claimed", "in_progress", "blocked"]);
  if (claimedStates.has(t.status) && !leaseLive(t, now)) return readiness(s, { ...t, status: "proposed", claim: undefined }, now).ready ? "ready" : "proposed";
  if (t.status === "proposed" || t.status === "ready") return readiness(s, t, now).ready ? "ready" : "proposed";
  return t.status;
}

function assertNoCycle(s: PlanningState, taskId: string, deps: string[]) {
  for (const d of deps) if (!s.tasks.some((t) => t.id === d) && d !== taskId) fail("INVALID_INPUT", `Unknown dependency ${d}`);
  const graph = new Map(s.tasks.map((t) => [t.id, t.id === taskId ? deps : t.dependsOn]));
  if (!graph.has(taskId)) graph.set(taskId, deps);
  const visiting = new Set<string>();
  const done = new Set<string>();
  const walk = (id: string, path: string[]) => {
    if (done.has(id)) return;
    if (visiting.has(id)) fail("INVALID_INPUT", `Dependency cycle: ${[...path, id].join(" -> ")}`);
    visiting.add(id);
    for (const d of graph.get(id) ?? []) walk(d, [...path, id]);
    visiting.delete(id);
    done.add(id);
  };
  walk(taskId, []);
}

const overlaps = (a: string, b: string) => {
  const na = a.replace(/\\/g, "/").replace(/\/+$/, "");
  const nb = b.replace(/\\/g, "/").replace(/\/+$/, "");
  return na === nb || na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
};

function requireClaimant(t: Task, actor: Actor, now: Date, what: string) {
  if (!t.claim || !leaseLive(t, now)) fail("CONFLICT", `${t.id} is not claimed (or its lease expired). Claim it first.`);
  const mine = t.claim.by.memberId === actor.author.memberId;
  if (!mine && !(actor.human && actor.role === "leader")) fail("FORBIDDEN", `${t.id} is claimed by ${t.claim.by.displayName}; only they (or the leader) can ${what}.`);
}

export interface OpOutcome {
  state: PlanningState;
  summary: string;
  result: Record<string, unknown>;
  /** Small, non-secret event data. */
  data: Record<string, string | number | boolean>;
}

/** Planning state is stored as one document per room (Firestore limit 1 MiB); keep headroom. */
export const PLANNING_STATE_MAX_BYTES = 900_000;

/** Applies one operation. Never mutates the input state. Throws PlanningError. */
export function applyPlanningOp(input: PlanningState, op: PlanningOp, actor: Actor, now: Date): OpOutcome {
  const out = applyOp(input, op, actor, now);
  if (Buffer.byteLength(JSON.stringify(out.state)) > PLANNING_STATE_MAX_BYTES) {
    fail("INVALID_INPUT", "This room's plan is too large to store (limit about 900 KB). Cancel or trim old contracts and tasks first.");
  }
  return out;
}

function applyOp(input: PlanningState, op: PlanningOp, actor: Actor, now: Date): OpOutcome {
  const s = structuredClone(input);
  s.checks ??= []; // plans stored before Phase 5
  s.branches ??= []; // ... and before Phase 6
  s.integrations ??= [];
  s.reservations = s.reservations.filter((r) => Date.parse(r.expiresAt) > now.getTime());
  const at = iso(now);
  const who = actor.author.displayName;
  const done = (summary: string, result: Record<string, unknown>, data: Record<string, string | number | boolean>): OpOutcome => ({ state: s, summary, result, data: { op: op.op, summary, ...data } });

  switch (op.op) {
    // ---- proposals ---------------------------------------------------------
    case "proposal.create": {
      s.counters.proposal += 1;
      const p: Proposal = { id: `PRO-${pad(s.counters.proposal)}`, version: 1, title: op.title, body: op.body, alternatives: op.alternatives ?? [], affects: op.affects ?? [], status: "open", round: 1, reviews: [], author: actor.author, createdAt: at, updatedAt: at };
      s.proposals.push(p);
      return done(`${who} proposed ${p.id}: ${p.title}`, { proposal: p }, { id: p.id });
    }
    case "proposal.review": {
      const p = findProposal(s, op.proposalId);
      if (p.status !== "open" && p.status !== "escalated") fail("CONFLICT", `${p.id} is ${p.status}; it can no longer be reviewed.`);
      p.reviews.push({ author: actor.author, verdict: op.verdict, comment: op.comment, round: p.round, at });
      p.updatedAt = at;
      return done(`${who} reviewed ${p.id} (${op.verdict})`, { proposal: p }, { id: p.id, verdict: op.verdict });
    }
    case "proposal.revise": {
      const p = findProposal(s, op.proposalId);
      if (p.author.memberId !== actor.author.memberId) fail("FORBIDDEN", "Only the proposal's author can revise it. Others can review or propose an alternative.");
      if (p.version !== op.baseVersion) fail("STALE_REVISION", `${p.id} changed (now v${p.version}).`, p.version);
      if (p.status === "escalated") fail("CONFLICT", `${p.id} reached the ${PLANNING_LIMITS.maxRounds}-round limit and is waiting for the leader's decision.`);
      if (p.status !== "open") fail("CONFLICT", `${p.id} is ${p.status}.`);
      p.version += 1;
      p.round += 1;
      p.body = op.body;
      if (op.alternatives) p.alternatives = op.alternatives;
      if (p.round >= PLANNING_LIMITS.maxRounds) p.status = "escalated";
      p.updatedAt = at;
      return done(`${who} revised ${p.id} (round ${p.round}${p.status === "escalated" ? ", now escalated to the leader" : ""})`, { proposal: p }, { id: p.id, round: p.round });
    }
    case "proposal.decide": {
      leaderOnly(actor, "approve or reject proposals");
      const p = findProposal(s, op.proposalId);
      if (p.status !== "open" && p.status !== "escalated") fail("CONFLICT", `${p.id} is already ${p.status}.`);
      p.status = op.outcome;
      p.decision = { by: actor.author, outcome: op.outcome, rationale: op.rationale, at };
      p.updatedAt = at;
      return done(`${who} ${op.outcome} ${p.id}: ${p.title}`, { proposal: p }, { id: p.id, outcome: op.outcome });
    }
    case "proposal.withdraw": {
      const p = findProposal(s, op.proposalId);
      if (p.author.memberId !== actor.author.memberId && !(actor.human && actor.role === "leader")) fail("FORBIDDEN", "Only the author or the leader can withdraw a proposal.");
      if (p.status === "approved" || p.status === "rejected") fail("CONFLICT", `${p.id} is already ${p.status}.`);
      p.status = "withdrawn";
      p.updatedAt = at;
      return done(`${who} withdrew ${p.id}`, { proposal: p }, { id: p.id });
    }

    // ---- contracts ---------------------------------------------------------
    case "contract.propose": {
      if (s.contracts.some((c) => c.name.toLowerCase() === op.name.toLowerCase())) fail("CONFLICT", `A contract named "${op.name}" already exists. Amend it instead.`);
      s.counters.contract += 1;
      const v: ContractVersion = { version: 1, status: "review", summary: op.summary, spec: op.spec, producers: op.producers, consumers: op.consumers, changes: [], breaking: false, baseVersion: 0, author: actor.author, reviews: [], acks: [], createdAt: at };
      const c: Contract = { id: `CON-${pad(s.counters.contract)}`, name: op.name, kind: op.kind, versions: [v] };
      s.contracts.push(c);
      return done(`${who} proposed contract ${c.id} (${c.name}) v1 for review`, { contract: c }, { id: c.id, version: 1 });
    }
    case "contract.amend": {
      const c = findContract(s, op.contractId);
      const latest = c.versions[c.versions.length - 1]!;
      if (latest.version !== op.baseVersion) fail("STALE_REVISION", `${c.id} changed since you read it (latest is v${latest.version}).`, latest.version);
      const base = latestApproved(c);
      const changes = base ? diffSpecs(c.kind, base.spec, op.spec) : [];
      if (base && changes.length === 0) fail("INVALID_INPUT", `The new spec is identical to the approved ${c.id}@${base.version}.`);
      const breaking = changes.some((x) => x.breaking) || op.breaking === true;
      for (const v of c.versions) if (v.status === "review") v.status = "superseded";
      const v: ContractVersion = {
        version: latest.version + 1,
        status: "review",
        summary: op.summary,
        spec: op.spec,
        producers: op.producers ?? latest.producers,
        consumers: op.consumers ?? latest.consumers,
        changes,
        breaking,
        baseVersion: base?.version ?? 0,
        author: actor.author,
        reviews: [],
        acks: [],
        createdAt: at,
      };
      c.versions.push(v);
      const affected = s.tasks.filter((t) => !DONE.has(t.status) && t.requiredContracts.some((r) => r.startsWith(`${c.id}@`))).map((t) => t.id);
      return done(`${who} proposed ${c.id} v${v.version}${breaking ? " (BREAKING)" : ""}`, { contract: c, version: v.version, breaking, changes, impact: { consumers: v.consumers, tasks: affected } }, { id: c.id, version: v.version, breaking });
    }
    case "contract.review": {
      const c = findContract(s, op.contractId);
      const v = versionOf(c, op.version);
      if (v.status !== "review") fail("CONFLICT", `${c.id}@${v.version} is ${v.status}; reviews are for versions under review.`);
      v.reviews.push({ author: actor.author, verdict: op.verdict, comment: op.comment, round: 1, at });
      return done(`${who} reviewed ${c.id}@${v.version} (${op.verdict})`, { contract: c }, { id: c.id, version: v.version, verdict: op.verdict });
    }
    case "contract.ack": {
      const c = findContract(s, op.contractId);
      const v = versionOf(c, op.version);
      if (v.status !== "review" && v.status !== "approved") fail("CONFLICT", `${c.id}@${v.version} is ${v.status}; acknowledge the current version.`);
      if (!v.consumers.includes(op.component)) fail("INVALID_INPUT", `${op.component} is not a consumer of ${c.id}@${v.version} (consumers: ${v.consumers.join(", ") || "none"}).`);
      v.acks = [...v.acks.filter((a) => a.component !== op.component), { component: op.component, by: actor.author, at }];
      return done(`${who} acknowledged ${c.id}@${v.version} for ${op.component}`, { contract: c }, { id: c.id, version: v.version, component: op.component });
    }
    case "contract.decide": {
      leaderOnly(actor, "approve or reject contracts");
      const c = findContract(s, op.contractId);
      const v = versionOf(c, op.version);
      if (v.status !== "review") fail("CONFLICT", `${c.id}@${v.version} is ${v.status}.`);
      if (op.outcome === "rejected") {
        v.status = "rejected";
        v.decision = { by: actor.author, outcome: "rejected", rationale: op.rationale, at };
        return done(`${who} rejected ${c.id}@${v.version}`, { contract: c }, { id: c.id, version: v.version, outcome: "rejected" });
      }
      if (v.breaking) {
        const acked = new Set(v.acks.map((a) => a.component));
        const pending = v.consumers.filter((x) => !acked.has(x));
        if (pending.length) fail("CONFLICT", `${c.id}@${v.version} is a breaking change; it needs acknowledgment from: ${pending.join(", ")} before approval.`);
      }
      const prev = latestApproved(c);
      if (prev) prev.status = "superseded";
      v.status = "approved";
      v.decision = { by: actor.author, outcome: "approved", rationale: op.rationale, at };
      // Impact: tasks built on an older version must be rechecked.
      const affected: string[] = [];
      for (const t of s.tasks) {
        if (DONE.has(t.status)) continue;
        const old = t.requiredContracts.find((r) => r.startsWith(`${c.id}@`) && r !== `${c.id}@${v.version}`);
        if (!old) continue;
        affected.push(t.id);
        t.notes.push({ by: actor.author, kind: "stale", text: `${old} was superseded by ${c.id}@${v.version}${v.breaking ? " (breaking)" : ""}. Update this task's contract and recheck the work.`, at });
        if (v.breaking && ["claimed", "in_progress", "submitted"].includes(t.status)) t.status = "blocked";
        t.updatedAt = at;
      }
      return done(`${who} approved ${c.id}@${v.version}${prev ? ` (supersedes v${prev.version})` : ""}`, { contract: c, affectedTasks: affected, consumers: v.consumers }, { id: c.id, version: v.version, outcome: "approved", affected: affected.length });
    }

    // ---- tasks -------------------------------------------------------------
    case "task.create": {
      for (const ref of op.requiredContracts) {
        const [id, vs] = ref.split("@") as [string, string];
        const c = s.contracts.find((x) => x.id === id);
        if (!c || !c.versions.some((x) => x.version === Number(vs))) fail("INVALID_INPUT", `Unknown contract version ${ref}`);
      }
      for (const p of op.requiredProposals) if (!s.proposals.some((x) => x.id === p)) fail("INVALID_INPUT", `Unknown proposal ${p}`);
      const id = `TASK-${pad(s.counters.task + 1)}`;
      assertNoCycle(s, id, op.dependsOn);
      s.counters.task += 1;
      const t: Task = {
        id,
        version: 1,
        title: op.title,
        description: op.description,
        ...(op.component ? { component: op.component } : {}),
        scope: op.scope,
        deliverables: op.deliverables,
        acceptance: op.acceptance,
        dependsOn: op.dependsOn,
        requiredContracts: op.requiredContracts,
        requiredProposals: op.requiredProposals,
        planningOnly: op.planningOnly,
        status: "proposed",
        notes: [],
        evidence: [],
        author: actor.author,
        createdAt: at,
        updatedAt: at,
      };
      s.tasks.push(t);
      return done(`${who} created ${t.id}: ${t.title}`, { task: t, readiness: readiness(s, t, now) }, { id: t.id });
    }
    case "task.update": {
      const t = findTask(s, op.taskId);
      if (t.version !== op.baseVersion) fail("STALE_REVISION", `${t.id} changed (now v${t.version}).`, t.version);
      if (t.author.memberId !== actor.author.memberId && !(actor.human && actor.role === "leader") && !(t.claim && t.claim.by.memberId === actor.author.memberId)) fail("FORBIDDEN", "Only the task's author, its claimant or the leader can change it.");
      if (op.dependsOn) assertNoCycle(s, t.id, op.dependsOn);
      for (const ref of op.requiredContracts ?? []) {
        const [id, vs] = ref.split("@") as [string, string];
        if (!s.contracts.find((x) => x.id === id)?.versions.some((x) => x.version === Number(vs))) fail("INVALID_INPUT", `Unknown contract version ${ref}`);
      }
      if (op.title !== undefined) t.title = op.title;
      if (op.description !== undefined) t.description = op.description;
      if (op.scope) t.scope = op.scope;
      if (op.dependsOn) t.dependsOn = op.dependsOn;
      if (op.requiredContracts) {
        t.requiredContracts = op.requiredContracts;
        if (t.status === "blocked" && readiness(s, { ...t, status: "proposed", claim: undefined }, now).missing.every((m) => !m.includes("superseded"))) t.status = t.claim ? "in_progress" : "proposed";
      }
      if (op.requiredProposals) t.requiredProposals = op.requiredProposals;
      t.version += 1;
      t.updatedAt = at;
      return done(`${who} updated ${t.id}`, { task: t, readiness: readiness(s, t, now) }, { id: t.id, version: t.version });
    }
    case "task.claim": {
      const t = findTask(s, op.taskId);
      if (leaseLive(t, now) && t.claim!.by.memberId === actor.author.memberId) {
        t.claim!.leaseExpiresAt = iso(new Date(now.getTime() + (op.leaseMinutes ?? PLANNING_LIMITS.leaseMinutesDefault) * 60_000));
        return done(`${who} renewed the claim on ${t.id}`, { task: t }, { id: t.id });
      }
      const open: Task = leaseLive(t, now) ? t : ({ ...t, status: ["claimed", "in_progress", "blocked"].includes(t.status) ? "proposed" : t.status, claim: undefined });
      const r = readiness(s, open, now);
      if (!r.ready) fail("CONFLICT", `${t.id} is not ready: ${r.missing.join("; ")}`);
      t.claim = { by: actor.author, claimedAt: at, leaseExpiresAt: iso(new Date(now.getTime() + (op.leaseMinutes ?? PLANNING_LIMITS.leaseMinutesDefault) * 60_000)) };
      t.status = "claimed";
      t.updatedAt = at;
      return done(`${who} claimed ${t.id}: ${t.title}`, { task: t }, { id: t.id });
    }
    case "task.renew": {
      const t = findTask(s, op.taskId);
      requireClaimant(t, actor, now, "renew it");
      t.claim!.leaseExpiresAt = iso(new Date(now.getTime() + (op.leaseMinutes ?? PLANNING_LIMITS.leaseMinutesDefault) * 60_000));
      return done(`${who} renewed ${t.id}`, { task: t }, { id: t.id });
    }
    case "task.release": {
      const t = findTask(s, op.taskId);
      requireClaimant(t, actor, now, "release it");
      delete t.claim;
      t.status = "proposed";
      if (op.note) t.notes.push({ by: actor.author, kind: "handoff", text: op.note, at });
      s.reservations = s.reservations.filter((r) => r.taskId !== t.id);
      t.updatedAt = at;
      return done(`${who} released ${t.id}`, { task: t }, { id: t.id });
    }
    case "task.progress": {
      const t = findTask(s, op.taskId);
      requireClaimant(t, actor, now, "report progress on it");
      t.status = op.status;
      t.notes.push({ by: actor.author, kind: op.status === "blocked" ? "blocked" : "progress", text: op.note, at });
      t.updatedAt = at;
      return done(`${who} ${op.status === "blocked" ? "is blocked on" : "is working on"} ${t.id}: ${op.note.slice(0, 80)}`, { task: t }, { id: t.id, status: op.status });
    }
    case "task.handoff": {
      const t = findTask(s, op.taskId);
      requireClaimant(t, actor, now, "hand it off");
      const contracts = t.requiredContracts.join(", ") || "none";
      t.notes.push({ by: actor.author, kind: "handoff", text: `${op.note}\nContracts: ${contracts}${op.artifacts?.length ? `\nArtifacts: ${op.artifacts.join(", ")}` : ""}`, at });
      delete t.claim;
      t.status = "proposed";
      s.reservations = s.reservations.filter((r) => r.taskId !== t.id);
      t.updatedAt = at;
      return done(`${who} handed off ${t.id}`, { task: t }, { id: t.id });
    }
    case "task.submit": {
      const t = findTask(s, op.taskId);
      requireClaimant(t, actor, now, "submit it");
      const stale = readiness(s, { ...t, status: "proposed", claim: undefined }, now).missing.filter((m) => m.includes("superseded") || m.includes("not approved"));
      if (!t.planningOnly && stale.length) fail("CONFLICT", `${t.id} cannot be submitted: ${stale.join("; ")}`);
      t.status = "submitted";
      t.evidence = op.evidence;
      t.notes.push({ by: actor.author, kind: "submit", text: op.evidence.join("\n"), at });
      t.updatedAt = at;
      return done(`${who} submitted ${t.id} for review`, { task: t }, { id: t.id });
    }
    case "task.complete": {
      leaderOnly(actor, "mark tasks completed");
      const t = findTask(s, op.taskId);
      if (t.status !== "submitted" && t.status !== "validated") fail("CONFLICT", `${t.id} is ${t.status}; only submitted work with evidence can be completed.`);
      t.status = "completed";
      delete t.claim;
      t.notes.push({ by: actor.author, kind: "complete", text: op.note, at });
      s.reservations = s.reservations.filter((r) => r.taskId !== t.id);
      t.updatedAt = at;
      return done(`${who} completed ${t.id}`, { task: t }, { id: t.id });
    }
    case "task.cancel": {
      leaderOnly(actor, "cancel tasks");
      const t = findTask(s, op.taskId);
      if (DONE.has(t.status)) fail("CONFLICT", `${t.id} is already ${t.status}.`);
      t.status = "cancelled";
      delete t.claim;
      t.notes.push({ by: actor.author, kind: "cancel", text: op.note, at });
      t.updatedAt = at;
      return done(`${who} cancelled ${t.id}`, { task: t }, { id: t.id });
    }

    // ---- reservations ----------------------------------------------------
    case "resource.reserve": {
      const clash = s.reservations.filter((r) => r.by.memberId !== actor.author.memberId && overlaps(r.resource, op.resource));
      if (clash.length) fail("CONFLICT", `"${op.resource}" overlaps ${clash.map((r) => `"${r.resource}" reserved by ${r.by.displayName} until ${r.expiresAt}`).join("; ")}. Coordinate with them or pick another area.`);
      if (op.taskId) findTask(s, op.taskId);
      s.reservations = s.reservations.filter((r) => !(r.by.memberId === actor.author.memberId && r.resource === op.resource));
      const r: Reservation = { resource: op.resource, by: actor.author, ...(op.taskId ? { taskId: op.taskId } : {}), expiresAt: iso(new Date(now.getTime() + op.minutes * 60_000)), at };
      s.reservations.push(r);
      return done(`${who} reserved ${op.resource}`, { reservation: r }, { resource: op.resource });
    }
    // ---- check results (Phase 5) ------------------------------------------
    case "check.report": {
      for (const r of op.results) {
        const [id, vs] = r.contract.split("@") as [string, string];
        if (!s.contracts.find((c) => c.id === id)?.versions.some((v) => v.version === Number(vs))) fail("INVALID_INPUT", `Unknown contract version ${r.contract}`);
      }
      const rec = { by: actor.author, ...(op.component ? { component: op.component } : {}), ...(op.commit ? { commit: op.commit } : {}), summary: op.summary, results: op.results, at };
      // Keep the latest result per member and component.
      s.checks = [...s.checks.filter((c) => !(c.by.memberId === actor.author.memberId && (c.component ?? "") === (op.component ?? ""))), rec].slice(-100);
      const failed = op.results.filter((r) => r.status === "fail").length;
      return done(`${who} ran hivelink check${op.component ? ` (${op.component})` : ""}: ${op.summary}`, { check: rec }, { failed, contracts: op.results.length });
    }

    // ---- branches and integration runs (Phase 6) ------------------------------
    case "branch.report": {
      if (op.taskId) findTask(s, op.taskId);
      const prev = s.branches.find((b) => b.by.memberId === actor.author.memberId && b.branch === op.branch);
      // Validations belong to a commit: keep them only while the commit is unchanged.
      const validations = prev && prev.commit === op.commit ? prev.validations : [];
      const rec = {
        by: actor.author,
        branch: op.branch,
        commit: op.commit,
        ...((op.taskId ?? prev?.taskId) ? { taskId: op.taskId ?? prev?.taskId } : {}),
        ...((op.component ?? prev?.component) ? { component: op.component ?? prev?.component } : {}),
        pushed: op.pushed,
        validations: op.validation ? [...validations.filter((v) => v.kind !== op.validation!.kind), { ...op.validation, at }] : validations,
        at,
      };
      s.branches = [...s.branches.filter((b) => b !== prev), rec].slice(-100);
      const what = op.validation ? `${op.validation.kind} ${op.validation.status}` : op.pushed ? "pushed" : "not pushed yet";
      return done(`${who} reported branch ${op.branch} @ ${op.commit.slice(0, 7)}${rec.taskId ? ` for ${rec.taskId}` : ""} (${what})`, { branch: rec }, { branch: op.branch, commit: op.commit.slice(0, 12) });
    }
    case "integration.report": {
      if (s.integrations.some((i) => i.runId === op.runId)) fail("CONFLICT", `Integration run ${op.runId} was already reported.`);
      const rec = { ...op, by: actor.author, at } as PlanningState["integrations"][number] & { op?: string };
      delete rec.op;
      s.integrations = [...s.integrations, rec].slice(-20);
      return done(`${who} ran an integration of ${op.branches.length} branch(es) on ${op.base.ref}: ${op.status.toUpperCase()} (${op.summary})`, { integration: rec }, { runId: op.runId, status: op.status, findings: op.findings.length });
    }

    case "resource.release": {
      const mine = s.reservations.filter((r) => r.resource === op.resource && (r.by.memberId === actor.author.memberId || (actor.human && actor.role === "leader")));
      if (!mine.length) fail("NOT_FOUND", `No reservation of "${op.resource}" you can release.`);
      s.reservations = s.reservations.filter((r) => !mine.includes(r));
      return done(`${who} released ${op.resource}`, { released: op.resource }, { resource: op.resource });
    }
  }
}

/** Read view: state plus computed readiness and effective statuses. */
export function planningView(s: PlanningState, now: Date) {
  const tasks = s.tasks.map((t) => ({ ...t, status: effectiveStatus(s, t, now), ...(t.claim && !leaseLive(t, now) ? { claim: undefined } : {}) }));
  const readinessMap = Object.fromEntries(s.tasks.map((t) => [t.id, readiness(s, leaseLive(t, now) ? t : ({ ...t, status: ["claimed", "in_progress", "blocked"].includes(t.status) ? "proposed" : t.status, claim: undefined }), now)]));
  return { ...s, checks: s.checks ?? [], branches: s.branches ?? [], integrations: s.integrations ?? [], tasks: tasks.map((t) => { const { claim, ...rest } = t; return claim ? { ...rest, claim } : rest; }), reservations: s.reservations.filter((r) => Date.parse(r.expiresAt) > now.getTime()), readiness: readinessMap };
}
